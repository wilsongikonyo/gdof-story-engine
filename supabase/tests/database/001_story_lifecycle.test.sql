-- Story lifecycle, permissions, publication-driven delivery.
-- Runs against the LOCAL database only (npm run test:db); everything is
-- rolled back at the end.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(52);

-- Helpers -------------------------------------------------------------------
create schema if not exists tests;
create or replace function tests.make_user(p_email text, p_role text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := gen_random_uuid();
begin
    insert into auth.users (id, email, aud, role) values (v_id, p_email, 'authenticated', 'authenticated');
    update public.profiles set role = p_role where id = v_id;
    return v_id;
end; $$;

create or replace function tests.act_as(p_id uuid)
returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
end; $$;

create or replace function tests.act_as_anon()
returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    perform set_config('role', 'anon', true);
end; $$;

grant usage on schema tests to anon, authenticated, service_role;
grant execute on all functions in schema tests to anon, authenticated, service_role;

select tests.make_user('editor@test.local', 'editor') as editor_id \gset
select tests.make_user('researcher@test.local', 'researcher') as researcher_id \gset

-- A partner website (service data, created as the owner).
insert into public.website_integrations (id, site_name, endpoint_url, api_key_hash, api_key_prefix, api_key_encrypted)
values ('aaaaaaaa-0000-4000-8000-000000000001', 'Partner', 'https://partner.example.org/ingest', 'h1', 'p1', 'enc');

-- 1. Creating drafts ------------------------------------------------------------
select tests.act_as(:'researcher_id');
select throws_ok(
    $$ select public.create_story_draft('T', 'S', 'Body', 'education-bursaries') $$,
    '42501', null, 'researchers cannot create stories');

select tests.act_as(:'editor_id');
select throws_ok(
    $$ select public.create_story_draft('', 'S', 'Body', 'education-bursaries') $$,
    '22023', null, 'a title is required');
select throws_ok(
    $$ select public.create_story_draft('T', 'S', 'Body', 'not-a-category') $$,
    '22023', null, 'the category must exist');
select throws_ok(
    $$ select public.create_story_draft('T', 'S', 'Body', 'education-bursaries', 'javascript:alert(1)') $$,
    '22023', null, 'reference URLs must be http(s)');

select public.create_story_draft('Water for Lakeside School', 'Summary.', 'A verified story body.', 'community-development', 'https://example.org/report') as story_id \gset
reset role;
select is((select status from public.stories where id = :'story_id'), 'DRAFT', 'new stories start as DRAFT');
select is((select generation_mode from public.stories where id = :'story_id'), 'editor', 'hand-written stories are marked editor');
select is((select count(*)::int from public.website_delivery_queue where story_id = :'story_id'), 0, 'creating a story queues nothing for websites');
select is((select count(*)::int from public.story_delivery_queue where story_id = :'story_id'), 0, 'creating a story queues nothing for the main site');

-- 2. Drafts are private ------------------------------------------------------------
select tests.act_as_anon();
select is((select count(*)::int from public.stories where id = :'story_id'), 0, 'the public cannot read drafts');
select is((select count(*)::int from public.get_public_story(:'story_id')), 0, 'get_public_story hides drafts');
select is((select count(*)::int from public.search_public_stories('Lakeside') s where s.id = :'story_id'), 0, 'search hides drafts');

-- 3. Editing, submitting, consent, approval ------------------------------------------
select tests.act_as(:'editor_id');
select is(public.update_story_draft(:'story_id', 'Water for Lakeside School', 'Summary.', 'Edited body.', 'community-development', null), 'DRAFT', 'editing a draft keeps it a draft');
select throws_ok(format($$ select public.review_story(%L, 'approve') $$, :'story_id'), '23514', null, 'drafts cannot be approved');
select is(public.submit_story(:'story_id'), 'PENDING_APPROVAL', 'submitting moves a draft to review');
select throws_ok(format($$ select public.submit_story(%L) $$, :'story_id'), '23514', null, 'only drafts can be submitted');

select throws_ok(format($$ select public.review_story(%L, 'approve') $$, :'story_id'), '23514',
    'Record consent and privacy checks before approval or publication.', 'approval needs recorded consent');
select throws_ok(format($$ select public.set_story_consent(%L, true, 'short') $$, :'story_id'), '22023', null, 'consent needs a description');
select is(public.set_story_consent(:'story_id', true, 'Signed consent forms from the school board, 2026-11-02.'), 'PENDING_APPROVAL', 'consent recorded');
select is(public.review_story(:'story_id', 'approve'), 'APPROVED', 'approve');

select tests.act_as_anon();
select is((select count(*)::int from public.stories where id = :'story_id'), 0, 'approved but unpublished stories stay private');

-- 4. Scheduling ------------------------------------------------------------------------
select tests.act_as(:'editor_id');
select throws_ok(format($$ select public.schedule_story(%L, now() - interval '1 hour') $$, :'story_id'), '22023', null, 'cannot schedule in the past');
select lives_ok(format($$ select public.schedule_story(%L, now() + interval '2 days') $$, :'story_id'), 'schedule in the future');
select throws_ok(format($$ select public.set_story_featured(%L, true) $$, :'story_id'), '23514', null, 'only published stories can be featured');

-- Make the schedule due (as the owner), then run the cron function as the Worker.
reset role;
update public.stories set publish_at = now() - interval '1 minute' where id = :'story_id';
set local role service_role;
select is((select result from public.publish_due_stories(10) where story_id = :'story_id'), 'PUBLISHED', 'scheduled story is published by the cron');
reset role;

select is((select status from public.stories where id = :'story_id'), 'PUBLISHED', 'status is PUBLISHED');
select ok((select published_at is not null and publish_at is null from public.stories where id = :'story_id'), 'published_at set, schedule cleared');

-- 5. Publication queues delivery with a clean payload ----------------------------------------
select is((select event_type || ':' || delivery_status || ':' || revision from public.website_delivery_queue where story_id = :'story_id'),
    'story.published:PENDING:1', 'publishing queues a story.published event');
select ok((select not (payload ? 'source_notes') and not (payload ? 'verification_notes') and not (payload ? 'consent_notes')
                  and not (payload ? 'created_by') and not (payload ? 'generation_mode') and payload ? 'chapters'
           from public.website_delivery_queue where story_id = :'story_id'), 'payload has no internal fields');
select is((select delivery_status from public.story_delivery_queue where story_id = :'story_id'), 'PENDING', 'main-site row queued at publication');

-- 6. Public reads ---------------------------------------------------------------------------
select tests.act_as_anon();
select is((select count(*)::int from public.stories where id = :'story_id'), 1, 'the public can read published stories');
select throws_ok($$ select consent_notes from public.stories limit 1 $$, '42501', null, 'consent notes are not readable by the public');
select throws_ok($$ select source_notes from public.stories limit 1 $$, '42501', null, 'source notes are not readable by the public');
select is((select title from public.get_public_story(:'story_id')), 'Water for Lakeside School', 'public story page');
select ok(exists(select 1 from public.search_public_stories('lakeside water') s where s.id = :'story_id'), 'full-text search finds it');
select is((select count(*)::int from public.search_public_stories(null, 'education-bursaries') where id = :'story_id'), 0, 'category filter');
select ok(not exists (select 1 from public.get_related_stories(:'story_id', 5) where id = :'story_id'), 'related stories exclude the story itself');
select throws_ok($$ select public.publish_due_stories(1) $$, '42501', null, 'the public cannot run the scheduler');

-- 7. Featuring, editing rules, unpublishing ----------------------------------------------------
select tests.act_as(:'editor_id');
select is(public.set_story_featured(:'story_id', true), true, 'feature a published story');
select throws_ok(format($$ select public.update_story_draft(%L, 'X', 'S', 'B', 'community-development', null) $$, :'story_id'), '23514', null, 'published stories cannot be edited');
select throws_ok(format($$ select public.review_story(%L, 'unpublish') $$, :'story_id'), '22023', null, 'unpublishing needs a reason');
select is(public.review_story(:'story_id', 'unpublish', 'Correction needed in paragraph two.'), 'APPROVED', 'unpublish');
reset role;
select is((select is_featured from public.stories where id = :'story_id'), false, 'unpublishing removes the featured flag');
select is((select event_type || ':' || revision from public.website_delivery_queue where story_id = :'story_id'), 'story.unpublished:3', 'websites are told about the unpublish (after the featured update, revision 2)');
select is((select delivery_status from public.story_delivery_queue where story_id = :'story_id'), 'CANCELLED', 'unsent main-site delivery is cancelled');

select tests.act_as(:'editor_id');
select is(public.review_story(:'story_id', 'publish'), 'PUBLISHED', 'republishing keeps the earlier approval');
reset role;
select is((select event_type || ':' || revision from public.website_delivery_queue where story_id = :'story_id'), 'story.published:4', 'republish queues a new revision');

-- 8. Withdrawing consent takes the story offline ------------------------------------------------
select tests.act_as(:'editor_id');
select is(public.set_story_consent(:'story_id', false, 'Family withdrew consent.'), 'APPROVED', 'withdrawing consent unpublishes');
select throws_ok(format($$ select public.review_story(%L, 'publish') $$, :'story_id'), '23514', null, 'cannot republish without consent');

-- 9. Old draft-delivery rows are never sent ------------------------------------------------------
reset role;
insert into public.stories (id, category_slug, title, full_story, status)
values ('bbbbbbbb-0000-4000-8000-000000000001', 'emergency-relief', 'Old draft', 'Body', 'PENDING_APPROVAL');
insert into public.website_delivery_queue (story_id, integration_id, payload, event_type)
values ('bbbbbbbb-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', '{}', 'story.created');
set local role service_role;
select is((select count(*)::int from public.claim_website_deliveries(25, 8) where story_id = 'bbbbbbbb-0000-4000-8000-000000000001'), 0,
    'legacy story.created rows for unpublished stories are never claimed');
reset role;

-- 10. History is append-only and complete ---------------------------------------------------------
select throws_ok($$ delete from public.story_reviews $$, '42501', null, 'review history cannot be deleted');
select is((select array_agg(action order by id) from public.story_reviews where story_id = :'story_id'),
    array['create','edit','submit','consent','approve','schedule','publish','feature','unpublish','publish','consent_withdrawn'],
    'every step is recorded in order');

-- 11. Rate limiter -----------------------------------------------------------------------------
set local role service_role;
select is(array[public.rate_limit_hit('test:0123456789abcdef', 2, 60), public.rate_limit_hit('test:0123456789abcdef', 2, 60), public.rate_limit_hit('test:0123456789abcdef', 2, 60)],
    array[true, true, false], 'rate limit allows two hits then refuses');
reset role;

select * from finish();
rollback;
