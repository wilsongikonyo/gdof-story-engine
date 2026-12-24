-- =========================================================
-- ROLLBACK for supabase/migrations/20261221000002_media_library.sql
--
-- Nothing is deleted. Media rows (including REMOVED ones and videos) and
-- the append-only media_reviews history are kept; the wider status, type,
-- size and action checks are KEPT so existing rows stay valid. Files in
-- storage are not touched.
-- * Stage 3 function versions are restored (image-only, no remove/replace,
--   no library). REMOVED media stays hidden because Stage 3 get_story_media
--   is restored with a filter added for status <> 'REMOVED'.
-- * Bucket limits go back to 5 MB images only (existing objects stay).
--
-- Order: roll back the Stage 5 Worker and frontend first, then run this
-- script, then supabase/rollback/20261221000001_down.sql. Never runs
-- automatically.
-- =========================================================

begin;

drop function if exists public.remove_story_media(uuid, text);
drop function if exists public.replace_story_media(uuid, uuid);
drop function if exists public.list_media_library(text, text, text, integer, integer);
drop function if exists public.register_story_media(uuid, text, text, integer, text);
drop function if exists public.get_story_media(uuid);
drop function if exists public.get_public_story_chapters(uuid);

create or replace function public.register_story_media(
    p_story_id uuid,
    p_storage_path text,
    p_mime_type text,
    p_size_bytes integer
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := public.require_story_editor();
    v_status text := public.lock_editable_story(p_story_id);
    v_id uuid;
begin
    if p_storage_path is null or p_storage_path not like p_story_id::text || '/%' then
        raise exception 'Invalid storage path.' using errcode = 'invalid_parameter_value';
    end if;

    insert into public.story_media (story_id, storage_path, mime_type, size_bytes, uploaded_by)
    values (p_story_id, p_storage_path, p_mime_type, p_size_bytes, v_uid)
    returning id into v_id;

    perform public.record_media_action(v_id, p_story_id, 'upload', null, 'PENDING', null);
    perform public.record_story_content_edit(p_story_id, v_status, 'Image uploaded');
    return v_id;
end;
$$;

create or replace function public.get_story_media(p_story_id uuid)
returns table (
    id uuid,
    mime_type text,
    size_bytes integer,
    caption text,
    alt_text text,
    ai_caption_suggestion text,
    ai_alt_text_suggestion text,
    ai_suggested_at timestamptz,
    status text,
    approved_at timestamptz,
    created_at timestamptz,
    history jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    perform public.require_story_editor();
    return query
    select m.id, m.mime_type, m.size_bytes, m.caption, m.alt_text,
           m.ai_caption_suggestion, m.ai_alt_text_suggestion, m.ai_suggested_at,
           m.status, m.approved_at, m.created_at,
           coalesce((
               select jsonb_agg(jsonb_build_object(
                          'id', r.id, 'action', r.action, 'from_status', r.from_status,
                          'to_status', r.to_status, 'comment', r.comment,
                          'actor_email', r.actor_email, 'created_at', r.created_at
                      ) order by r.id)
               from public.media_reviews r where r.media_id = m.id
           ), '[]'::jsonb)
    from public.story_media m
    where m.story_id = p_story_id and m.status <> 'REMOVED'
    order by m.created_at;
end;
$$;

create or replace function public.get_public_story_chapters(p_story_id uuid)
returns table (chapter_number integer, heading text, body text, image_url text, caption text, alt_text text)
language sql
stable
security definer
set search_path = ''
as $$
    select c.position,
           c.heading,
           c.body,
           case when m.status = 'APPROVED' then '/api/v1/media/' || m.id::text end,
           case when m.status = 'APPROVED' then m.caption end,
           case when m.status = 'APPROVED' then m.alt_text end
    from public.story_chapters c
    join public.stories s on s.id = c.story_id and s.status = 'PUBLISHED'
    left join public.story_media m on m.id = c.media_id
    where c.story_id = p_story_id
    order by c.position;
$$;

create or replace function public.save_story_chapters(p_story_id uuid, p_chapters jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status text;
    v_count integer;
    v_item jsonb;
    v_media uuid;
begin
    perform public.require_story_editor();
    v_status := public.lock_editable_story(p_story_id);

    if p_chapters is null or jsonb_typeof(p_chapters) <> 'array' then
        raise exception 'Chapters must be a JSON array.' using errcode = 'invalid_parameter_value';
    end if;
    v_count := jsonb_array_length(p_chapters);
    if v_count > 50 then
        raise exception 'A story can have at most 50 chapters.' using errcode = 'invalid_parameter_value';
    end if;

    for v_item in select value from jsonb_array_elements(p_chapters) loop
        if jsonb_typeof(v_item) <> 'object' or coalesce(btrim(v_item ->> 'body'), '') = '' then
            raise exception 'Every chapter needs text.' using errcode = 'invalid_parameter_value';
        end if;
        v_media := nullif(v_item ->> 'media_id', '')::uuid;
        if v_media is not null and not exists (
            select 1 from public.story_media m
            where m.id = v_media and m.story_id = p_story_id and m.status <> 'REJECTED'
        ) then
            raise exception 'A chapter image must belong to this story and must not be rejected.'
                using errcode = 'check_violation';
        end if;
    end loop;

    delete from public.story_chapters where story_id = p_story_id;

    insert into public.story_chapters (story_id, position, heading, body, media_id)
    select p_story_id,
           e.ordinality::integer,
           nullif(btrim(coalesce(e.value ->> 'heading', '')), ''),
           e.value ->> 'body',
           nullif(e.value ->> 'media_id', '')::uuid
    from jsonb_array_elements(p_chapters) with ordinality as e(value, ordinality);

    perform public.record_story_content_edit(p_story_id, v_status, 'Chapters updated (' || v_count || ')');
    return v_count;
end;
$$;

create or replace function public.save_media_ai_suggestion(p_media_id uuid, p_caption text, p_alt_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_story uuid;
    v_media_status text;
begin
    perform public.require_story_editor();
    select m.story_id, m.status into v_story, v_media_status from public.story_media m where m.id = p_media_id;
    if not found then
        raise exception 'Image not found.' using errcode = 'no_data_found';
    end if;
    perform public.lock_editable_story(v_story);

    update public.story_media
       set ai_caption_suggestion = left(p_caption, 1000),
           ai_alt_text_suggestion = left(p_alt_text, 1000),
           ai_suggested_at = now()
     where id = p_media_id;

    perform public.record_media_action(p_media_id, v_story, 'ai_suggest', v_media_status, v_media_status, null);
end;
$$;

create or replace function public.update_media_text(p_media_id uuid, p_caption text, p_alt_text text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_story uuid;
    v_story_status text;
    v_media_status text;
begin
    perform public.require_story_editor();
    select m.story_id into v_story from public.story_media m where m.id = p_media_id;
    if not found then
        raise exception 'Image not found.' using errcode = 'no_data_found';
    end if;
    v_story_status := public.lock_editable_story(v_story);
    select m.status into v_media_status from public.story_media m where m.id = p_media_id for update;

    update public.story_media
       set caption = nullif(btrim(coalesce(p_caption, '')), ''),
           alt_text = nullif(btrim(coalesce(p_alt_text, '')), ''),
           status = 'PENDING',
           approved_by = null,
           approved_at = null
     where id = p_media_id;

    perform public.record_media_action(p_media_id, v_story, 'edit_text', v_media_status, 'PENDING', null);
    perform public.record_story_content_edit(v_story, v_story_status, 'Image text edited');
    return 'PENDING';
end;
$$;

create or replace function public.get_media_file(p_media_id uuid)
returns table (story_id uuid, storage_path text, mime_type text, media_status text, story_status text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    perform public.require_story_editor();
    return query
    select m.story_id, m.storage_path, m.mime_type, m.status, s.status
    from public.story_media m
    join public.stories s on s.id = m.story_id
    where m.id = p_media_id;
end;
$$;

create or replace function public.review_media(p_media_id uuid, p_action text, p_comment text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := public.require_story_editor();
    v_story uuid;
    v_media public.story_media%rowtype;
    v_new text;
    v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
begin
    select m.story_id into v_story from public.story_media m where m.id = p_media_id;
    if not found then
        raise exception 'Image not found.' using errcode = 'no_data_found';
    end if;
    perform public.lock_editable_story(v_story);
    select * into v_media from public.story_media m where m.id = p_media_id for update;

    if p_action = 'approve' then
        if v_media.status <> 'PENDING' then
            raise exception 'Only PENDING images can be approved (this one is %).', v_media.status
                using errcode = 'check_violation';
        end if;
        if coalesce(btrim(v_media.caption), '') = '' or coalesce(btrim(v_media.alt_text), '') = '' then
            raise exception 'An approved image needs a caption and alt text written or accepted by an editor.'
                using errcode = 'check_violation';
        end if;
        v_new := 'APPROVED';
        update public.story_media set status = v_new, approved_by = v_uid, approved_at = now() where id = p_media_id;
    elsif p_action = 'reject' then
        if v_media.status not in ('PENDING', 'APPROVED') then
            raise exception 'Only PENDING or APPROVED images can be rejected (this one is %).', v_media.status
                using errcode = 'check_violation';
        end if;
        if v_comment is null or length(v_comment) < 5 then
            raise exception 'A rejection comment of at least 5 characters is required.'
                using errcode = 'invalid_parameter_value';
        end if;
        v_new := 'REJECTED';
        update public.story_media set status = v_new, approved_by = null, approved_at = null where id = p_media_id;
    else
        raise exception 'Unknown action: %', p_action using errcode = 'invalid_parameter_value';
    end if;

    perform public.record_media_action(p_media_id, v_story, p_action, v_media.status, v_new, v_comment);
    return v_new;
end;
$$;

update storage.buckets
   set file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'story-media';

revoke execute on function public.register_story_media(uuid, text, text, integer) from public, anon;
revoke execute on function public.get_story_media(uuid) from public, anon;
grant execute on function public.register_story_media(uuid, text, text, integer) to authenticated;
grant execute on function public.get_story_media(uuid) to authenticated;
grant execute on function public.get_public_story_chapters(uuid) to anon, authenticated;

commit;
