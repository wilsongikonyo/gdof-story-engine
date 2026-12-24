-- =========================================================
-- GDOF STORY ENGINE: Stage 5
-- Media library: videos, removal, replacement and a library view.
--
-- * story_media accepts MP4 and WebM videos (up to 25 MB) besides JPEG,
--   PNG and WebP images (up to 5 MB; the Worker enforces the per-type limit).
--   The private story-media bucket limits are widened to match. No storage
--   policies are added: files stay reachable only through the Worker.
-- * remove_story_media(): soft delete (status REMOVED, history kept); the
--   Worker then deletes the file. Chapters using it lose their media.
-- * replace_story_media(): a new upload takes the old one's place in every
--   chapter, keeps its caption and alt text as a starting point, and must be
--   approved again.
-- * list_media_library(): every editor can browse media across stories.
-- * All changes still require an editable story (DRAFT, PENDING_APPROVAL or
--   REJECTED) and are recorded in the append-only media_reviews.
-- Rollback: supabase/rollback/20261221000002_down.sql
-- =========================================================

-- 1. TABLE RULES -------------------------------------------------------------
alter table public.story_media drop constraint if exists story_media_mime_type_check;
alter table public.story_media add constraint story_media_mime_type_check
    check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'));

alter table public.story_media drop constraint if exists story_media_size_bytes_check;
alter table public.story_media add constraint story_media_size_bytes_check
    check (size_bytes > 0 and size_bytes <= case when mime_type like 'video/%' then 26214400 else 5242880 end);

alter table public.story_media drop constraint if exists story_media_status_check;
alter table public.story_media add constraint story_media_status_check
    check (status in ('PENDING', 'APPROVED', 'REJECTED', 'REMOVED'));

alter table public.story_media
    add column if not exists original_filename text,
    add column if not exists removed_at timestamptz;

alter table public.media_reviews drop constraint if exists media_reviews_action_check;
alter table public.media_reviews add constraint media_reviews_action_check
    check (action in ('upload', 'edit_text', 'ai_suggest', 'approve', 'reject', 'remove', 'replace'));

update storage.buckets
   set file_size_limit = 26214400,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']
 where id = 'story-media';

-- 2. REGISTER (now with the original file name) -----------------------------------
drop function if exists public.register_story_media(uuid, text, text, integer);
create function public.register_story_media(
    p_story_id uuid,
    p_storage_path text,
    p_mime_type text,
    p_size_bytes integer,
    p_original_filename text default null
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
    if (select count(*) from public.story_media m where m.story_id = p_story_id and m.status <> 'REMOVED') >= 40 then
        raise exception 'A story can have at most 40 media files.' using errcode = 'check_violation';
    end if;

    insert into public.story_media (story_id, storage_path, mime_type, size_bytes, uploaded_by, original_filename)
    values (p_story_id, p_storage_path, p_mime_type, p_size_bytes, v_uid,
            nullif(left(regexp_replace(coalesce(p_original_filename, ''), '[^A-Za-z0-9 ._()-]', '_', 'g'), 200), ''))
    returning id into v_id;

    perform public.record_media_action(v_id, p_story_id, 'upload', null, 'PENDING', null);
    perform public.record_story_content_edit(p_story_id, v_status, 'Media uploaded');
    return v_id;
end;
$$;

-- 3. REMOVE AND REPLACE --------------------------------------------------------------
-- Returns the storage path so the Worker can delete the file.
create or replace function public.remove_story_media(p_media_id uuid, p_comment text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_story uuid;
    v_story_status text;
    v_media public.story_media%rowtype;
    v_cleared integer;
begin
    perform public.require_story_editor();
    select m.story_id into v_story from public.story_media m where m.id = p_media_id;
    if not found then
        raise exception 'Media not found.' using errcode = 'no_data_found';
    end if;
    v_story_status := public.lock_editable_story(v_story);
    select * into v_media from public.story_media m where m.id = p_media_id for update;
    if v_media.status = 'REMOVED' then
        raise exception 'This media file was already removed.' using errcode = 'check_violation';
    end if;

    update public.story_chapters set media_id = null where media_id = p_media_id;
    get diagnostics v_cleared = row_count;

    update public.story_media
       set status = 'REMOVED', approved_by = null, approved_at = null, removed_at = now()
     where id = p_media_id;

    perform public.record_media_action(p_media_id, v_story, 'remove', v_media.status, 'REMOVED',
        nullif(btrim(coalesce(p_comment, '')), ''));
    perform public.record_story_content_edit(v_story, v_story_status,
        'Media removed' || case when v_cleared > 0 then ' (taken out of ' || v_cleared || ' chapter(s))' else '' end);
    return v_media.storage_path;
end;
$$;

-- p_new_id must be a PENDING upload of the same story. Returns the old file's
-- storage path so the Worker can delete it.
create or replace function public.replace_story_media(p_old_id uuid, p_new_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_story uuid;
    v_story_status text;
    v_old public.story_media%rowtype;
    v_new public.story_media%rowtype;
begin
    perform public.require_story_editor();
    select m.story_id into v_story from public.story_media m where m.id = p_old_id;
    if not found then
        raise exception 'Media not found.' using errcode = 'no_data_found';
    end if;
    v_story_status := public.lock_editable_story(v_story);
    select * into v_old from public.story_media m where m.id = p_old_id for update;
    select * into v_new from public.story_media m where m.id = p_new_id for update;
    if v_new.id is null or v_new.story_id <> v_story or v_new.status <> 'PENDING' or v_new.id = v_old.id then
        raise exception 'The replacement must be a new pending upload of the same story.' using errcode = 'check_violation';
    end if;
    if v_old.status = 'REMOVED' then
        raise exception 'This media file was already removed.' using errcode = 'check_violation';
    end if;

    update public.story_chapters set media_id = p_new_id where media_id = p_old_id;
    update public.story_media
       set caption = coalesce(v_new.caption, v_old.caption),
           alt_text = coalesce(v_new.alt_text, v_old.alt_text)
     where id = p_new_id;
    update public.story_media
       set status = 'REMOVED', approved_by = null, approved_at = null, removed_at = now()
     where id = p_old_id;

    perform public.record_media_action(p_old_id, v_story, 'replace', v_old.status, 'REMOVED', 'Replaced by ' || p_new_id::text);
    perform public.record_media_action(p_new_id, v_story, 'replace', 'PENDING', 'PENDING', 'Replaces ' || p_old_id::text);
    perform public.record_story_content_edit(v_story, v_story_status, 'Media replaced');
    return v_old.storage_path;
end;
$$;

-- 4. READ FUNCTIONS -------------------------------------------------------------------
drop function if exists public.get_story_media(uuid);
create function public.get_story_media(p_story_id uuid)
returns table (
    id uuid,
    mime_type text,
    size_bytes integer,
    original_filename text,
    caption text,
    alt_text text,
    ai_caption_suggestion text,
    ai_alt_text_suggestion text,
    ai_suggested_at timestamptz,
    status text,
    approved_at timestamptz,
    created_at timestamptz,
    used_in_chapters integer,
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
    select m.id, m.mime_type, m.size_bytes, m.original_filename, m.caption, m.alt_text,
           m.ai_caption_suggestion, m.ai_alt_text_suggestion, m.ai_suggested_at,
           m.status, m.approved_at, m.created_at,
           (select count(*)::integer from public.story_chapters c where c.media_id = m.id),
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

create or replace function public.list_media_library(
    p_status text default null,
    p_kind text default null,
    p_query text default null,
    p_limit integer default 48,
    p_offset integer default 0
)
returns table (
    id uuid,
    story_id uuid,
    story_title text,
    story_status text,
    mime_type text,
    size_bytes integer,
    original_filename text,
    caption text,
    alt_text text,
    status text,
    created_at timestamptz,
    total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_query text := nullif(btrim(left(coalesce(p_query, ''), 200)), '');
begin
    perform public.require_story_editor();
    if p_status is not null and p_status not in ('PENDING', 'APPROVED', 'REJECTED') then
        raise exception 'Unknown media status: %', p_status using errcode = 'invalid_parameter_value';
    end if;
    if p_kind is not null and p_kind not in ('image', 'video') then
        raise exception 'Unknown media kind: %', p_kind using errcode = 'invalid_parameter_value';
    end if;
    return query
    select m.id, m.story_id, s.title, s.status, m.mime_type, m.size_bytes, m.original_filename,
           m.caption, m.alt_text, m.status, m.created_at, count(*) over ()
    from public.story_media m
    join public.stories s on s.id = m.story_id
    where m.status <> 'REMOVED'
      and (p_status is null or m.status = p_status)
      and (p_kind is null or m.mime_type like p_kind || '/%')
      and (v_query is null
           or s.title ilike '%' || replace(replace(v_query, '%', '\%'), '_', '\_') || '%'
           or m.caption ilike '%' || replace(replace(v_query, '%', '\%'), '_', '\_') || '%'
           or m.original_filename ilike '%' || replace(replace(v_query, '%', '\%'), '_', '\_') || '%')
    order by m.created_at desc
    limit least(greatest(coalesce(p_limit, 48), 1), 100)
    offset least(greatest(coalesce(p_offset, 0), 0), 10000);
end;
$$;

-- Public chapters now say what kind of media they carry.
drop function if exists public.get_public_story_chapters(uuid);
create function public.get_public_story_chapters(p_story_id uuid)
returns table (
    chapter_number integer, heading text, body text,
    image_url text, media_type text, caption text, alt_text text
)
language sql
stable
security definer
set search_path = ''
as $$
    select c.position,
           c.heading,
           c.body,
           case when m.status = 'APPROVED' then '/api/v1/media/' || m.id::text end,
           case when m.status = 'APPROVED' then m.mime_type end,
           case when m.status = 'APPROVED' then m.caption end,
           case when m.status = 'APPROVED' then m.alt_text end
    from public.story_chapters c
    join public.stories s on s.id = c.story_id and s.status = 'PUBLISHED'
    left join public.story_media m on m.id = c.media_id
    where c.story_id = p_story_id
    order by c.position;
$$;

-- 5. EXISTING FUNCTIONS: removed media is never usable ------------------------------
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
        if length(v_item ->> 'body') > 50000 or length(coalesce(v_item ->> 'heading', '')) > 300 then
            raise exception 'A chapter is too long (heading 300, text 50,000 characters).' using errcode = 'invalid_parameter_value';
        end if;
        v_media := nullif(v_item ->> 'media_id', '')::uuid;
        if v_media is not null and not exists (
            select 1 from public.story_media m
            where m.id = v_media and m.story_id = p_story_id and m.status not in ('REJECTED', 'REMOVED')
        ) then
            raise exception 'A chapter image must belong to this story and must not be rejected or removed.'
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

-- AI suggestions are for images only; removed media is refused.
create or replace function public.save_media_ai_suggestion(p_media_id uuid, p_caption text, p_alt_text text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_story uuid;
    v_media_status text;
    v_mime text;
begin
    perform public.require_story_editor();
    select m.story_id, m.status, m.mime_type into v_story, v_media_status, v_mime
    from public.story_media m where m.id = p_media_id;
    if not found or v_media_status = 'REMOVED' then
        raise exception 'Media not found.' using errcode = 'no_data_found';
    end if;
    if v_mime not like 'image/%' then
        raise exception 'AI suggestions are only available for images.' using errcode = 'check_violation';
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
        raise exception 'Media not found.' using errcode = 'no_data_found';
    end if;
    v_story_status := public.lock_editable_story(v_story);
    select m.status into v_media_status from public.story_media m where m.id = p_media_id for update;
    if v_media_status = 'REMOVED' then
        raise exception 'This media file was removed.' using errcode = 'check_violation';
    end if;
    if length(coalesce(p_caption, '')) > 1000 or length(coalesce(p_alt_text, '')) > 1000 then
        raise exception 'Caption and alt text must be 1,000 characters or fewer.' using errcode = 'invalid_parameter_value';
    end if;

    update public.story_media
       set caption = nullif(btrim(coalesce(p_caption, '')), ''),
           alt_text = nullif(btrim(coalesce(p_alt_text, '')), ''),
           status = 'PENDING',
           approved_by = null,
           approved_at = null
     where id = p_media_id;

    perform public.record_media_action(p_media_id, v_story, 'edit_text', v_media_status, 'PENDING', null);
    perform public.record_story_content_edit(v_story, v_story_status, 'Media text edited');
    return 'PENDING';
end;
$$;

-- get_media_file: removed media is not found.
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
    where m.id = p_media_id and m.status <> 'REMOVED';
end;
$$;

-- review_media: removed media cannot be approved or rejected.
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
        raise exception 'Media not found.' using errcode = 'no_data_found';
    end if;
    perform public.lock_editable_story(v_story);
    select * into v_media from public.story_media m where m.id = p_media_id for update;

    if p_action = 'approve' then
        if v_media.status <> 'PENDING' then
            raise exception 'Only PENDING media can be approved (this one is %).', v_media.status using errcode = 'check_violation';
        end if;
        if coalesce(btrim(v_media.caption), '') = '' or coalesce(btrim(v_media.alt_text), '') = '' then
            raise exception 'Approved media needs a caption and alt text (description) written or accepted by an editor.'
                using errcode = 'check_violation';
        end if;
        v_new := 'APPROVED';
        update public.story_media set status = v_new, approved_by = v_uid, approved_at = now() where id = p_media_id;
    elsif p_action = 'reject' then
        if v_media.status not in ('PENDING', 'APPROVED') then
            raise exception 'Only PENDING or APPROVED media can be rejected (this one is %).', v_media.status using errcode = 'check_violation';
        end if;
        if v_comment is null or length(v_comment) < 5 then
            raise exception 'A rejection comment of at least 5 characters is required.' using errcode = 'invalid_parameter_value';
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

-- 6. PRIVILEGES -------------------------------------------------------------------------
revoke execute on function public.register_story_media(uuid, text, text, integer, text) from public, anon;
revoke execute on function public.remove_story_media(uuid, text) from public, anon;
revoke execute on function public.replace_story_media(uuid, uuid) from public, anon;
revoke execute on function public.get_story_media(uuid) from public, anon;
revoke execute on function public.list_media_library(text, text, text, integer, integer) from public, anon;
grant execute on function public.register_story_media(uuid, text, text, integer, text) to authenticated;
grant execute on function public.remove_story_media(uuid, text) to authenticated;
grant execute on function public.replace_story_media(uuid, uuid) to authenticated;
grant execute on function public.get_story_media(uuid) to authenticated;
grant execute on function public.list_media_library(text, text, text, integer, integer) to authenticated;

revoke execute on function public.get_public_story_chapters(uuid) from public;
grant execute on function public.get_public_story_chapters(uuid) to anon, authenticated, service_role;
