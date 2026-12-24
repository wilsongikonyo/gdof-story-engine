-- Media library: uploads, videos, removal, replacement, chapters, approval,
-- public access. LOCAL database only; rolled back at the end.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(23);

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
grant usage on schema tests to anon, authenticated, service_role;
grant execute on all functions in schema tests to anon, authenticated, service_role;

select tests.make_user('media-editor@test.local', 'editor') as editor_id \gset
select tests.make_user('media-researcher@test.local', 'researcher') as researcher_id \gset

select tests.act_as(:'editor_id');
select public.create_story_draft('Media story', 'S', 'Body', 'education-bursaries') as story_id \gset

-- 1. Registering files ---------------------------------------------------------------
select throws_ok(format($$ select public.register_story_media(%L, 'other/x.jpg', 'image/jpeg', 100) $$, :'story_id'),
    '22023', null, 'storage path must be inside the story folder');
select public.register_story_media(:'story_id', :'story_id' || '/a.jpg', 'image/jpeg', 1000, 'beach<script>.jpg') as img_a \gset
select public.register_story_media(:'story_id', :'story_id' || '/v.mp4', 'video/mp4', 20000000, 'clip.mp4') as vid \gset
select throws_ok(format($$ select public.register_story_media(%L, %L, 'image/png', 6000000) $$, :'story_id', :'story_id' || '/big.png'),
    '23514', null, 'images over 5 MB are refused by the database');
select throws_ok(format($$ select public.register_story_media(%L, %L, 'video/mp4', 30000000) $$, :'story_id', :'story_id' || '/big.mp4'),
    '23514', null, 'videos over 25 MB are refused by the database');
select throws_ok(format($$ select public.register_story_media(%L, %L, 'image/svg+xml', 100) $$, :'story_id', :'story_id' || '/x.svg'),
    '23514', null, 'other file types are refused');
select is((select original_filename from public.get_story_media(:'story_id') where id = :'img_a'), 'beach_script_.jpg', 'file names are sanitised');
select is((select count(*)::int from public.get_story_media(:'story_id')), 2, 'both files listed');

select tests.act_as(:'researcher_id');
select throws_ok(format($$ select public.get_story_media(%L) $$, :'story_id'), '42501', null, 'researchers cannot see media');
select throws_ok($$ select * from public.list_media_library() $$, '42501', null, 'researchers cannot open the library');

-- 2. Captions, AI suggestions, approval ---------------------------------------------------
select tests.act_as(:'editor_id');
select throws_ok(format($$ select public.save_media_ai_suggestion(%L, 'c', 'a') $$, :'vid'), '23514', null, 'AI suggestions are images only');
select lives_ok(format($$ select public.save_media_ai_suggestion(%L, 'AI caption', 'AI alt') $$, :'img_a'), 'AI suggestion saved for an image');
select is((select caption from public.get_story_media(:'story_id') where id = :'img_a'), null, 'an AI suggestion never fills the caption by itself');
select throws_ok(format($$ select public.review_media(%L, 'approve') $$, :'img_a'), '23514', null, 'approval needs caption and alt text');
select is(public.update_media_text(:'img_a', 'Students at the library', 'Three students reading at a table'), 'PENDING', 'editor writes text');
select is(public.review_media(:'img_a', 'approve'), 'APPROVED', 'image approved');

-- 3. Chapters ----------------------------------------------------------------------------
select is(public.save_story_chapters(:'story_id', jsonb_build_array(
    jsonb_build_object('heading', 'One', 'body', 'First', 'media_id', :'img_a'),
    jsonb_build_object('heading', 'Two', 'body', 'Second', 'media_id', :'vid'))), 2, 'chapters with an image and a video');

-- 4. Replace and remove ----------------------------------------------------------------------
select public.register_story_media(:'story_id', :'story_id' || '/b.jpg', 'image/jpeg', 2000) as img_b \gset
select is(public.replace_story_media(:'img_a', :'img_b'), :'story_id' || '/a.jpg', 'replace returns the old file path for deletion');
select is((select media_id from public.get_story_chapters(:'story_id') where chapter_number = 1), :'img_b'::uuid, 'chapter now uses the replacement');
select is((select caption from public.get_story_media(:'story_id') where id = :'img_b'), 'Students at the library', 'replacement keeps the caption as a starting point');
select is((select status from public.get_story_media(:'story_id') where id = :'img_b'), 'PENDING', 'replacement must be approved again');
select is(public.remove_story_media(:'vid', 'Not needed'), :'story_id' || '/v.mp4', 'remove returns the file path');
select is((select media_id from public.get_story_chapters(:'story_id') where chapter_number = 2), null, 'removed media is taken out of chapters');
select ok(not exists (select 1 from public.list_media_library() where id = :'vid'), 'removed media leaves the library');

-- 5. Removed media keeps its history; publication rules -----------------------------------------
reset role;
select is((select array_agg(action order by id) from public.media_reviews where media_id = :'vid'), array['upload', 'remove'], 'removal is recorded, history kept');

select * from finish();
rollback;
