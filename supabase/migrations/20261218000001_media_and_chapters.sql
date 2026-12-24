-- =========================================================
-- GDOF STORY ENGINE: Stage 3
-- Story images (private storage, AI caption suggestions, editor approval)
-- and optional story chapters.
--
-- * Images live in a PRIVATE bucket with NO storage policies. Only the
--   Worker (service role) reads or writes files. The public sees an image
--   only through the Worker, and only when the image is APPROVED and its
--   story is PUBLISHED.
-- * All editor actions go through SECURITY DEFINER functions that check the
--   caller's role inside PostgreSQL. Media changes are allowed only while
--   the story is PENDING_APPROVAL or REJECTED (same rule as story edits).
-- * media_reviews is append-only.
-- * The stories table is NOT altered: website payloads and the partner API
--   are unchanged.
-- * review_story() now also refuses to approve or publish a story whose
--   chapters use an image that is not APPROVED.
-- Rollback: supabase/rollback/20261218000001_down.sql
-- =========================================================

-- 1. PRIVATE BUCKET (no storage policies)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('story-media', 'story-media', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- 2. MEDIA RECORDS
create table if not exists public.story_media (
    id uuid primary key default gen_random_uuid(),
    -- No cascade: a story with media cannot be deleted.
    story_id uuid not null references public.stories(id),
    storage_path text not null unique,
    mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
    size_bytes integer not null check (size_bytes > 0 and size_bytes <= 5242880),
    caption text,
    alt_text text,
    ai_caption_suggestion text,
    ai_alt_text_suggestion text,
    ai_suggested_at timestamptz,
    status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
    uploaded_by uuid,
    approved_by uuid,
    approved_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists story_media_story_idx on public.story_media (story_id);

drop trigger if exists story_media_set_updated_at on public.story_media;
create trigger story_media_set_updated_at
before update on public.story_media
for each row execute function public.set_updated_at();

alter table public.story_media enable row level security;
-- No policies: browsers use the functions below; the Worker uses service_role.
revoke all on public.story_media from anon, authenticated;

-- 3. CHAPTERS
create table if not exists public.story_chapters (
    id uuid primary key default gen_random_uuid(),
    story_id uuid not null references public.stories(id) on delete cascade,
    position integer not null check (position >= 1),
    heading text,
    body text not null,
    media_id uuid references public.story_media(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (story_id, position)
);

create index if not exists story_chapters_media_idx on public.story_chapters (media_id);

drop trigger if exists story_chapters_set_updated_at on public.story_chapters;
create trigger story_chapters_set_updated_at
before update on public.story_chapters
for each row execute function public.set_updated_at();

alter table public.story_chapters enable row level security;
-- No policies: public reads go through get_public_story_chapters().
revoke all on public.story_chapters from anon, authenticated;

-- 4. MEDIA HISTORY (append-only)
create table if not exists public.media_reviews (
    id bigint generated always as identity primary key,
    media_id uuid not null references public.story_media(id),
    story_id uuid not null references public.stories(id),
    actor_id uuid,
    actor_email text,
    action text not null check (action in ('upload', 'edit_text', 'ai_suggest', 'approve', 'reject')),
    from_status text,
    to_status text not null,
    comment text,
    created_at timestamptz not null default now()
);

create index if not exists media_reviews_media_idx on public.media_reviews (media_id, id desc);

create or replace function public.media_reviews_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    raise exception 'media_reviews is append-only: % is not allowed', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists media_reviews_no_update_delete on public.media_reviews;
create trigger media_reviews_no_update_delete
before update or delete on public.media_reviews
for each row execute function public.media_reviews_append_only();

drop trigger if exists media_reviews_no_truncate on public.media_reviews;
create trigger media_reviews_no_truncate
before truncate on public.media_reviews
for each statement execute function public.media_reviews_append_only();

alter table public.media_reviews enable row level security;

drop policy if exists "Editors read media history" on public.media_reviews;
create policy "Editors read media history"
on public.media_reviews
for select
to authenticated
using (public.is_story_editor());

revoke all on public.media_reviews from anon, authenticated, service_role;
grant select on public.media_reviews to authenticated;

-- 5. INTERNAL HELPERS (not callable by API users)

-- Lock a story and require it to be editable. Returns its status.
create or replace function public.lock_editable_story(p_story_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status text;
begin
    select s.status into v_status from public.stories s where s.id = p_story_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;
    if v_status not in ('PENDING_APPROVAL', 'REJECTED') then
        raise exception 'Images and chapters can only change while the story is PENDING_APPROVAL or REJECTED (this one is %).', v_status
            using errcode = 'check_violation';
    end if;
    return v_status;
end;
$$;

-- A content change to a REJECTED story sends it back to PENDING_APPROVAL
-- and is recorded in story_reviews (same rule as update_story_draft).
create or replace function public.record_story_content_edit(p_story_id uuid, p_status text, p_comment text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
begin
    if p_status = 'REJECTED' then
        update public.stories set status = 'PENDING_APPROVAL' where id = p_story_id;
    end if;
    insert into public.story_reviews (story_id, actor_id, actor_email, action, from_status, to_status, comment)
    values (p_story_id, v_uid, (select u.email from auth.users u where u.id = v_uid), 'edit', p_status, 'PENDING_APPROVAL', p_comment);
end;
$$;

create or replace function public.record_media_action(
    p_media_id uuid, p_story_id uuid, p_action text, p_from text, p_to text, p_comment text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
begin
    insert into public.media_reviews (media_id, story_id, actor_id, actor_email, action, from_status, to_status, comment)
    values (p_media_id, p_story_id, v_uid, (select u.email from auth.users u where u.id = v_uid), p_action, p_from, p_to, p_comment);
end;
$$;

create or replace function public.require_story_editor()
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can manage story images and chapters.'
            using errcode = 'insufficient_privilege';
    end if;
    return auth.uid();
end;
$$;

-- 6. EDITOR FUNCTIONS

-- Called by the Worker (with the editor's own token) after it stores a file.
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

-- Used by the Worker before AI suggestions and previews.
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

-- Caption and alt text written or accepted by an editor.
-- Changing an APPROVED image's text sends it back to PENDING.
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

-- AI draft stored as a SUGGESTION only. Never changes caption, alt text or status.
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

-- approve: PENDING -> APPROVED (caption and alt text required)
-- reject:  PENDING or APPROVED -> REJECTED (comment required)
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

-- Everything the review screen needs about a story's images.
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
    where m.story_id = p_story_id
    order by m.created_at;
end;
$$;

-- Chapters for the review screen (all images, any status).
create or replace function public.get_story_chapters(p_story_id uuid)
returns table (chapter_number integer, heading text, body text, media_id uuid)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    perform public.require_story_editor();
    return query
    select c.position, c.heading, c.body, c.media_id
    from public.story_chapters c
    where c.story_id = p_story_id
    order by c.position;
end;
$$;

-- Replace a story's chapters. p_chapters: [{"heading": "...", "body": "...", "media_id": "uuid or null"}, ...]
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

-- 7. PUBLIC FUNCTIONS

-- Chapters of a PUBLISHED story. Image fields only for APPROVED images.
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

-- For the Worker's public image route: the file only if the image is
-- APPROVED and its story is PUBLISHED.
create or replace function public.get_public_media(p_media_id uuid)
returns table (storage_path text, mime_type text)
language sql
stable
security definer
set search_path = ''
as $$
    select m.storage_path, m.mime_type
    from public.story_media m
    join public.stories s on s.id = m.story_id
    where m.id = p_media_id
      and m.status = 'APPROVED'
      and s.status = 'PUBLISHED';
$$;

-- 8. review_story(): Stage 2 rules plus the chapter-image check on approve and publish.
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

    if p_action in ('approve', 'publish') and exists (
        select 1 from public.story_chapters c
        join public.story_media m on m.id = c.media_id
        where c.story_id = p_id and m.status <> 'APPROVED'
    ) then
        raise exception 'Every chapter image must be approved first.'
            using errcode = 'check_violation';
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

-- 9. FUNCTION PERMISSIONS
-- Internal helpers: nobody calls them through the API.
revoke execute on function public.lock_editable_story(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.record_story_content_edit(uuid, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.record_media_action(uuid, uuid, text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.require_story_editor() from public, anon, authenticated, service_role;
revoke execute on function public.media_reviews_append_only() from public, anon, authenticated;

-- Editor functions: signed-in users (role checked inside).
revoke execute on function public.register_story_media(uuid, text, text, integer) from public, anon;
revoke execute on function public.get_media_file(uuid) from public, anon;
revoke execute on function public.update_media_text(uuid, text, text) from public, anon;
revoke execute on function public.save_media_ai_suggestion(uuid, text, text) from public, anon;
revoke execute on function public.review_media(uuid, text, text) from public, anon;
revoke execute on function public.get_story_media(uuid) from public, anon;
revoke execute on function public.get_story_chapters(uuid) from public, anon;
revoke execute on function public.save_story_chapters(uuid, jsonb) from public, anon;
grant execute on function public.register_story_media(uuid, text, text, integer) to authenticated;
grant execute on function public.get_media_file(uuid) to authenticated;
grant execute on function public.update_media_text(uuid, text, text) to authenticated;
grant execute on function public.save_media_ai_suggestion(uuid, text, text) to authenticated;
grant execute on function public.review_media(uuid, text, text) to authenticated;
grant execute on function public.get_story_media(uuid) to authenticated;
grant execute on function public.get_story_chapters(uuid) to authenticated;
grant execute on function public.save_story_chapters(uuid, jsonb) to authenticated;

-- Public chapters: anyone. Public media lookup: Worker only.
grant execute on function public.get_public_story_chapters(uuid) to anon, authenticated;
revoke execute on function public.get_public_media(uuid) from public, anon, authenticated;
grant execute on function public.get_public_media(uuid) to service_role;
