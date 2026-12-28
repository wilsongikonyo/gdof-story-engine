-- Featured re-delivery (20261227000001) and privilege hardening
-- (20261227000002). LOCAL only; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(26);

create schema if not exists tests5;
create or replace function tests5.make_user(p_email text, p_role text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid := gen_random_uuid();
begin
    insert into auth.users (id, email, aud, role) values (v_id, p_email, 'authenticated', 'authenticated');
    update public.profiles set role = p_role where id = v_id;
    return v_id;
end; $$;
create or replace function tests5.act_as(p_id uuid) returns void language plpgsql as $$
begin
    perform set_config('request.jwt.claims', json_build_object('sub', p_id, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
end; $$;
grant usage on schema tests5 to anon, authenticated, service_role;
grant execute on all functions in schema tests5 to anon, authenticated, service_role;

select tests5.make_user('editor5@test.local', 'editor') as editor_id \gset

insert into public.website_integrations (id, site_name, endpoint_url, api_key_hash, api_key_prefix, api_key_encrypted)
values ('aaaaaaaa-0000-4000-8000-000000000051', 'Main site', 'https://main.example.org/api/story-ingest', 'h51', 'p51', 'enc');

-- A published story (inserted directly as the owner, then published).
insert into public.stories (id, category_slug, title, summary, full_story, status, consent_confirmed, source_notes, verification_notes, consent_notes)
values ('cccccccc-0000-4000-8000-000000000051', 'education-bursaries', 'Featured test', 'Summary', 'Body', 'APPROVED', true,
        'INTERNAL SOURCE', 'INTERNAL VERIFICATION', 'INTERNAL CONSENT');
update public.stories set status = 'PUBLISHED', published_at = now() where id = 'cccccccc-0000-4000-8000-000000000051';

select is((select event_type || ':' || revision || ':' || delivery_status from public.website_delivery_queue
            where story_id = 'cccccccc-0000-4000-8000-000000000051'), 'story.published:1:PENDING', 'publishing queues revision 1');

-- Pretend revision 1 was delivered.
update public.website_delivery_queue set delivery_status = 'DELIVERED', delivered_at = now(), attempt_count = 1
 where story_id = 'cccccccc-0000-4000-8000-000000000051';

-- 1. Featuring re-queues a newer revision --------------------------------------
select tests5.act_as(:'editor_id');
select is(public.set_story_featured('cccccccc-0000-4000-8000-000000000051', true), true, 'editor features the story');
reset role;
select is((select event_type || ':' || revision || ':' || delivery_status || ':' || attempt_count from public.website_delivery_queue
            where story_id = 'cccccccc-0000-4000-8000-000000000051'), 'story.published:2:PENDING:0', 'featuring queues revision 2');
select is((select (payload ->> 'is_featured')::boolean from public.website_delivery_queue
            where story_id = 'cccccccc-0000-4000-8000-000000000051'), true, 'the payload says featured');
select ok((select payload ->> 'featured_at' is not null from public.website_delivery_queue
            where story_id = 'cccccccc-0000-4000-8000-000000000051'), 'the payload carries featured_at');
select ok((select not (payload ? 'source_notes') and not (payload ? 'verification_notes') and not (payload ? 'consent_notes')
                  and not (payload ? 'consent_confirmed') and not (payload ? 'created_by') and not (payload ? 'generation_mode')
                  and not (payload ? 'reviewed_by') and not (payload ? 'approved_by')
                  and position('INTERNAL' in payload::text) = 0
             from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'),
          'no internal field or internal text is in the payload');
select is((select count(*)::int from public.story_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'
             and delivery_status = 'PENDING'), 1, 'the legacy queue is not re-queued by featuring (still the one publish row)');

-- 2. Featuring again with the same value changes nothing -----------------------
select tests5.act_as(:'editor_id');
select is(public.set_story_featured('cccccccc-0000-4000-8000-000000000051', true), true, 'featuring twice is allowed');
reset role;
select is((select revision from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'), 2,
          'no new revision when the featured flag did not change');

-- 3. Unfeaturing ---------------------------------------------------------------
select tests5.act_as(:'editor_id');
select is(public.set_story_featured('cccccccc-0000-4000-8000-000000000051', false), false, 'editor unfeatures the story');
reset role;
select is((select event_type || ':' || revision || ':' || (payload ->> 'is_featured')
             from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'),
          'story.published:3:false', 'unfeaturing queues revision 3');

-- 4. Other edits to a published story do not queue anything ---------------------
update public.stories set updated_at = now() where id = 'cccccccc-0000-4000-8000-000000000051';
select is((select revision from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'), 3,
          'unrelated updates do not queue a delivery');

-- 5. Unpublishing still wins over the featured change in the same update ---------
update public.stories set is_featured = true, featured_at = now() where id = 'cccccccc-0000-4000-8000-000000000051';
update public.stories set status = 'APPROVED', is_featured = false, featured_at = null where id = 'cccccccc-0000-4000-8000-000000000051';
select is((select event_type || ':' || revision from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'),
          'story.unpublished:5', 'unpublish (with unfeature in the same update) sends story.unpublished');
select is((select payload from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'),
          jsonb_build_object('id', 'cccccccc-0000-4000-8000-000000000051'::uuid, 'status', 'APPROVED'), 'the unpublish payload holds only id and status');

-- 6. Featuring an unpublished story is still refused ----------------------------
select tests5.act_as(:'editor_id');
select throws_ok($$ select public.set_story_featured('cccccccc-0000-4000-8000-000000000051', true) $$, '23514', null,
                 'unpublished stories cannot be featured');
reset role;

-- 7. "Send all published stories" revives DEAD deliveries only ------------------
update public.stories set status = 'PUBLISHED' where id = 'cccccccc-0000-4000-8000-000000000051';
update public.website_delivery_queue set delivery_status = 'DEAD', attempt_count = 8, last_error = 'Destination responded 503.'
 where story_id = 'cccccccc-0000-4000-8000-000000000051';
select is((select revision from public.website_delivery_queue where story_id = 'cccccccc-0000-4000-8000-000000000051'), 6, 'republished as revision 6, then it died');
set local role service_role;
select ok(public.admin_queue_published_stories('aaaaaaaa-0000-4000-8000-000000000051', '{"actor_type":"admin_secret"}') >= 1, 'the admin button re-queues the dead delivery');
reset role;
select is((select delivery_status || ':' || revision || ':' || attempt_count || ':' || coalesce(last_error, '-') from public.website_delivery_queue
            where story_id = 'cccccccc-0000-4000-8000-000000000051'), 'PENDING:7:0:-', 'it is pending again as revision 7');
update public.website_delivery_queue set delivery_status = 'DELIVERED' where integration_id = 'aaaaaaaa-0000-4000-8000-000000000051';
set local role service_role;
select is(public.admin_queue_published_stories('aaaaaaaa-0000-4000-8000-000000000051', '{"actor_type":"admin_secret"}'), 0, 'delivered stories are not sent again');
reset role;

-- 8. Privilege hardening ----------------------------------------------------------
select ok(not has_table_privilege('anon', 'public.stories', 'TRUNCATE')
          and not has_table_privilege('authenticated', 'public.stories', 'TRUNCATE'), 'nobody but the owner can truncate stories');
select ok(not has_table_privilege('anon', 'public.story_categories', 'INSERT')
          and not has_table_privilege('anon', 'public.story_categories', 'UPDATE')
          and not has_table_privilege('anon', 'public.story_categories', 'DELETE'), 'visitors cannot write categories');
select ok(has_table_privilege('anon', 'public.story_categories', 'SELECT'), 'visitors can still read categories');
select ok(not has_table_privilege('anon', 'public.profiles', 'SELECT'), 'visitors have no access to profiles');
select ok(not has_function_privilege('anon', 'public.handle_new_story_user()', 'EXECUTE')
          and not has_function_privilege('anon', 'public.set_updated_at()', 'EXECUTE')
          and not has_function_privilege('anon', 'public.is_story_admin()', 'EXECUTE'), 'visitors cannot call helper functions');
select ok(has_function_privilege('authenticated', 'public.is_story_admin()', 'EXECUTE'), 'signed-in users keep the admin check used by policies');
select ok(has_function_privilege('anon', 'public.search_public_stories(text, text, boolean, integer, integer)', 'EXECUTE')
          and has_function_privilege('anon', 'public.get_public_story(uuid)', 'EXECUTE'), 'public read functions still work for visitors');

select * from finish();
rollback;
