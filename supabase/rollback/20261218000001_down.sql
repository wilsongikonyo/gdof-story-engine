-- =========================================================
-- ROLLBACK for supabase/migrations/20261218000001_media_and_chapters.sql
--
-- !! WARNING: this DROPS story_media, story_chapters and media_reviews.
-- !! Image records, captions, chapters and image history are permanently
-- !! deleted. Export them first if you need them.
--
-- Image FILES are not deleted by SQL. Before running this script, delete
-- every object in the 'story-media' bucket through the Storage API (or the
-- dashboard). If the bucket still holds files, this script stops and
-- changes nothing.
--
-- Roll back the Stage 3 frontend and Worker first: they call what this
-- script removes. Run this BEFORE any Stage 2 or Stage 1 rollback script.
-- This file is not in migrations/, so it never runs automatically.
-- =========================================================

begin;

-- 0. Refuse to continue while image files remain.
do $$
begin
    if exists (select 1 from storage.objects where bucket_id = 'story-media') then
        raise exception 'The story-media bucket still contains files. Delete them through the Storage API first.';
    end if;
end;
$$;

-- 8. Restore the Stage 2 review_story() (without the chapter-image check).
create or replace function public.review_story(
    p_id uuid,
    p_action text,
    p_comment text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_status text;
    v_new_status text;
    v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
    v_last_action text;
begin
    if v_uid is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can review stories.'
            using errcode = 'insufficient_privilege';
    end if;

    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;

    if p_action = 'approve' then
        if v_status <> 'PENDING_APPROVAL' then
            raise exception 'Only PENDING_APPROVAL stories can be approved (this one is %).', v_status
                using errcode = 'check_violation';
        end if;
        v_new_status := 'APPROVED';
    elsif p_action = 'reject' then
        if v_status not in ('PENDING_APPROVAL', 'APPROVED') then
            raise exception 'Only PENDING_APPROVAL or APPROVED stories can be rejected (this one is %).', v_status
                using errcode = 'check_violation';
        end if;
        if v_comment is null or length(v_comment) < 5 then
            raise exception 'A rejection comment of at least 5 characters is required.'
                using errcode = 'invalid_parameter_value';
        end if;
        v_new_status := 'REJECTED';
    elsif p_action = 'publish' then
        if v_status <> 'APPROVED' then
            raise exception 'Only APPROVED stories can be published (this one is %).', v_status
                using errcode = 'check_violation';
        end if;
        select r.action into v_last_action
          from public.story_reviews r
         where r.story_id = p_id
         order by r.id desc
         limit 1;
        if v_last_action is distinct from 'approve' then
            raise exception 'This story has no recorded approval. Reject and re-approve it before publishing.'
                using errcode = 'check_violation';
        end if;
        v_new_status := 'PUBLISHED';
    else
        raise exception 'Unknown action: %', p_action using errcode = 'invalid_parameter_value';
    end if;

    update public.stories s set status = v_new_status where s.id = p_id;

    insert into public.story_reviews (story_id, actor_id, actor_email, action, from_status, to_status, comment)
    values (p_id, v_uid, (select u.email from auth.users u where u.id = v_uid), p_action, v_status, v_new_status, v_comment);

    return v_new_status;
end;
$$;

-- 7/6. Functions
drop function if exists public.get_public_media(uuid);
drop function if exists public.get_public_story_chapters(uuid);
drop function if exists public.save_story_chapters(uuid, jsonb);
drop function if exists public.get_story_chapters(uuid);
drop function if exists public.get_story_media(uuid);
drop function if exists public.review_media(uuid, text, text);
drop function if exists public.save_media_ai_suggestion(uuid, text, text);
drop function if exists public.update_media_text(uuid, text, text);
drop function if exists public.get_media_file(uuid);
drop function if exists public.register_story_media(uuid, text, text, integer);

-- 5. Internal helpers
drop function if exists public.require_story_editor();
drop function if exists public.record_media_action(uuid, uuid, text, text, text, text);
drop function if exists public.record_story_content_edit(uuid, text, text);
drop function if exists public.lock_editable_story(uuid);

-- 4/3/2. Tables (DESTROYS DATA). DROP TABLE is not blocked by the
--        append-only row/truncate triggers.
drop table if exists public.media_reviews;
drop function if exists public.media_reviews_append_only();
drop table if exists public.story_chapters;
drop table if exists public.story_media;

-- 1. Bucket (empty, checked above). Storage blocks direct deletes unless
--    this setting is on for the current transaction.
set local storage.allow_delete_query = 'true';
delete from storage.buckets where id = 'story-media';

commit;
