-- =========================================================
-- GDOF STORY ENGINE: Stage 5
-- Complete story lifecycle and publish-driven delivery.
--
-- * New DRAFT status: editors write stories by hand (create_story_draft),
--   save them as drafts and submit them for review (submit_story).
-- * Consent: a story can only be approved, scheduled or published after an
--   editor records that consent and privacy were checked (set_story_consent).
--   Withdrawing consent takes a published story offline immediately.
-- * Unpublish (PUBLISHED -> APPROVED, comment required), featured stories,
--   scheduled publication (publish_at, run by the Worker's cron through
--   publish_due_stories()).
-- * Public search, story pages and related stories through functions that
--   only ever return PUBLISHED stories and public columns.
-- * WEBSITE DELIVERY NOW STARTS AT PUBLICATION, NOT AT CREATION.
--   Before this migration every new draft was queued for every partner
--   website. Now:
--     - nothing is queued when a story is created;
--     - publishing queues a 'story.published' event (fresh payload);
--     - unpublishing turns that row into a 'story.unpublished' event;
--     - queue rows from the old behaviour ('story.created') are never sent
--       unless their story is PUBLISHED, in which case they are refreshed
--       into 'story.published' events by this migration.
--   The legacy main-site queue gets the same rules plus retries/backoff.
-- * Delivery payloads are built from an explicit column list (no internal
--   columns such as notes, consent notes, generation_mode or created_by).
-- Rollback: supabase/rollback/20261221000001_down.sql
-- =========================================================

-- 1. STORY COLUMNS -------------------------------------------------------
alter table public.stories drop constraint if exists stories_status_check;
alter table public.stories add constraint stories_status_check
    check (status in ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PUBLISHED'));

alter table public.stories drop constraint if exists stories_generation_mode_check;
alter table public.stories add constraint stories_generation_mode_check
    check (generation_mode in ('ai', 'manual', 'hybrid', 'editor'));

alter table public.stories
    add column if not exists is_featured boolean not null default false,
    add column if not exists featured_at timestamptz,
    add column if not exists publish_at timestamptz,
    add column if not exists published_at timestamptz,
    add column if not exists consent_confirmed boolean not null default false,
    add column if not exists consent_notes text,
    add column if not exists consent_confirmed_by uuid,
    add column if not exists consent_confirmed_at timestamptz;

alter table public.stories
    add column if not exists search_vector tsvector generated always as (
        setweight(to_tsvector('english'::regconfig, coalesce(title, '')), 'A')
        || setweight(to_tsvector('english'::regconfig, coalesce(summary, '')), 'B')
        || setweight(to_tsvector('english'::regconfig, coalesce(full_story, '')), 'C')
    ) stored;

-- Existing published stories: publication time from the review history,
-- otherwise the last update. Consent is NOT assumed for them (see README).
update public.stories s
   set published_at = coalesce(
        (select max(r.created_at) from public.story_reviews r where r.story_id = s.id and r.action = 'publish'),
        s.updated_at)
 where s.status = 'PUBLISHED' and s.published_at is null;

create index if not exists stories_search_idx on public.stories using gin (search_vector);
create index if not exists stories_published_idx on public.stories (published_at desc) where status = 'PUBLISHED';
create index if not exists stories_featured_idx on public.stories (featured_at desc) where status = 'PUBLISHED' and is_featured;
create index if not exists stories_publish_due_idx on public.stories (publish_at) where status = 'APPROVED' and publish_at is not null;

-- Public columns: the Stage 1 grant plus is_featured and published_at.
grant select (is_featured, published_at) on public.stories to anon, authenticated;

-- 2. REVIEW HISTORY ACTIONS ---------------------------------------------
alter table public.story_reviews drop constraint if exists story_reviews_action_check;
alter table public.story_reviews add constraint story_reviews_action_check check (action in (
    'create', 'edit', 'submit', 'approve', 'reject', 'publish', 'unpublish',
    'schedule', 'unschedule', 'feature', 'unfeature', 'consent', 'consent_withdrawn'
));

-- Internal: append a history row as the current user (or the scheduler).
create or replace function public.record_story_action(
    p_story_id uuid, p_action text, p_from text, p_to text, p_comment text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
begin
    insert into public.story_reviews (story_id, actor_id, actor_email, action, from_status, to_status, comment)
    values (p_story_id, v_uid, (select u.email from auth.users u where u.id = v_uid),
            p_action, p_from, p_to, p_comment);
end;
$$;

-- Internal: validated story text (shared by create and edit).
create or replace function public.check_story_text(
    p_title text, p_summary text, p_full_story text, p_category_slug text, p_url text
)
returns void
language plpgsql
stable
set search_path = ''
as $$
begin
    if coalesce(btrim(p_title), '') = '' or coalesce(btrim(p_full_story), '') = '' then
        raise exception 'Title and full story are required.' using errcode = 'invalid_parameter_value';
    end if;
    if length(p_title) > 300 then
        raise exception 'The title must be 300 characters or fewer.' using errcode = 'invalid_parameter_value';
    end if;
    if length(coalesce(p_summary, '')) > 2000 then
        raise exception 'The summary must be 2,000 characters or fewer.' using errcode = 'invalid_parameter_value';
    end if;
    if length(p_full_story) > 100000 then
        raise exception 'The story must be 100,000 characters or fewer.' using errcode = 'invalid_parameter_value';
    end if;
    if not exists (select 1 from public.story_categories c where c.slug = p_category_slug) then
        raise exception 'Unknown category: %', p_category_slug using errcode = 'invalid_parameter_value';
    end if;
    if nullif(btrim(coalesce(p_url, '')), '') is not null
       and (btrim(p_url) !~* '^https?://[^\s/]+' or length(p_url) > 2000) then
        raise exception 'The reference URL must start with http:// or https://.' using errcode = 'invalid_parameter_value';
    end if;
end;
$$;

-- 3. EDITABLE STATES NOW INCLUDE DRAFT -----------------------------------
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
    if v_status not in ('DRAFT', 'PENDING_APPROVAL', 'REJECTED') then
        raise exception 'This story can only change while it is DRAFT, PENDING_APPROVAL or REJECTED (this one is %).', v_status
            using errcode = 'check_violation';
    end if;
    return v_status;
end;
$$;

-- A content change keeps a DRAFT a draft and sends a REJECTED story back
-- to PENDING_APPROVAL.
create or replace function public.record_story_content_edit(p_story_id uuid, p_status text, p_comment text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_new text := case when p_status = 'DRAFT' then 'DRAFT' else 'PENDING_APPROVAL' end;
begin
    if p_status = 'REJECTED' then
        update public.stories set status = 'PENDING_APPROVAL' where id = p_story_id;
    end if;
    perform public.record_story_action(p_story_id, 'edit', p_status, v_new, p_comment);
end;
$$;

-- 4. CREATE, EDIT, SUBMIT -------------------------------------------------
create or replace function public.create_story_draft(
    p_title text,
    p_summary text,
    p_full_story text,
    p_category_slug text,
    p_external_reference_url text default null,
    p_submit boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_status text := case when coalesce(p_submit, false) then 'PENDING_APPROVAL' else 'DRAFT' end;
    v_id uuid;
begin
    if v_uid is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can create stories.' using errcode = 'insufficient_privilege';
    end if;
    perform public.check_story_text(p_title, p_summary, p_full_story, p_category_slug, p_external_reference_url);

    insert into public.stories (category_slug, generation_mode, title, summary, full_story,
                                external_reference_url, status, created_by)
    values (p_category_slug, 'editor', btrim(p_title), nullif(btrim(coalesce(p_summary, '')), ''), p_full_story,
            nullif(btrim(coalesce(p_external_reference_url, '')), ''), v_status,
            (select p.id from public.profiles p where p.id = v_uid))
    returning id into v_id;

    perform public.record_story_action(v_id, 'create', 'NEW', v_status, null);
    return v_id;
end;
$$;

create or replace function public.update_story_draft(
    p_id uuid,
    p_title text,
    p_summary text,
    p_full_story text,
    p_category_slug text,
    p_external_reference_url text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status text;
    v_new_status text;
begin
    if auth.uid() is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can edit stories.' using errcode = 'insufficient_privilege';
    end if;
    v_status := public.lock_editable_story(p_id);
    perform public.check_story_text(p_title, p_summary, p_full_story, p_category_slug, p_external_reference_url);
    v_new_status := case when v_status = 'DRAFT' then 'DRAFT' else 'PENDING_APPROVAL' end;

    update public.stories s
       set title = btrim(p_title),
           summary = nullif(btrim(coalesce(p_summary, '')), ''),
           full_story = p_full_story,
           category_slug = p_category_slug,
           external_reference_url = nullif(btrim(coalesce(p_external_reference_url, '')), ''),
           status = v_new_status
     where s.id = p_id;

    perform public.record_story_action(p_id, 'edit', v_status, v_new_status, null);
    return v_new_status;
end;
$$;

create or replace function public.submit_story(p_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status text;
begin
    if auth.uid() is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can submit stories.' using errcode = 'insufficient_privilege';
    end if;
    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;
    if v_status <> 'DRAFT' then
        raise exception 'Only DRAFT stories can be submitted (this one is %).', v_status using errcode = 'check_violation';
    end if;
    update public.stories set status = 'PENDING_APPROVAL' where id = p_id;
    perform public.record_story_action(p_id, 'submit', 'DRAFT', 'PENDING_APPROVAL', null);
    return 'PENDING_APPROVAL';
end;
$$;

-- 5. CONSENT --------------------------------------------------------------
-- Confirming is allowed before publication (DRAFT .. APPROVED) and needs a
-- note on how consent was obtained. Withdrawing is allowed at any time and
-- takes a PUBLISHED story offline (back to APPROVED, unfeatured, unscheduled).
create or replace function public.set_story_consent(p_id uuid, p_confirmed boolean, p_notes text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_uid uuid := auth.uid();
    v_status text;
    v_new text;
    v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
begin
    if v_uid is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can record consent.' using errcode = 'insufficient_privilege';
    end if;
    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;
    v_new := v_status;

    if coalesce(p_confirmed, false) then
        if v_status = 'PUBLISHED' then
            raise exception 'Consent must be recorded before publication.' using errcode = 'check_violation';
        end if;
        if v_notes is null or length(v_notes) < 10 then
            raise exception 'Describe how consent was obtained (at least 10 characters).' using errcode = 'invalid_parameter_value';
        end if;
        update public.stories
           set consent_confirmed = true, consent_notes = left(v_notes, 4000),
               consent_confirmed_by = v_uid, consent_confirmed_at = now()
         where id = p_id;
        perform public.record_story_action(p_id, 'consent', v_status, v_status, left(v_notes, 4000));
    else
        if v_notes is null or length(v_notes) < 5 then
            raise exception 'Give a reason for withdrawing consent (at least 5 characters).' using errcode = 'invalid_parameter_value';
        end if;
        if v_status = 'PUBLISHED' then
            v_new := 'APPROVED';
        end if;
        update public.stories
           set consent_confirmed = false, consent_confirmed_by = null, consent_confirmed_at = null,
               consent_notes = left(v_notes, 4000),
               status = v_new, publish_at = null,
               is_featured = false, featured_at = null
         where id = p_id;
        perform public.record_story_action(p_id, 'consent_withdrawn', v_status, v_new, left(v_notes, 4000));
    end if;
    return v_new;
end;
$$;

-- 6. PUBLICATION RULES -----------------------------------------------------
-- Internal: why a story cannot be approved / published right now (null = ok).
create or replace function public.story_publish_blocker(p_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select case
        when not s.consent_confirmed then 'Record consent and privacy checks before approval or publication.'
        when exists (
            select 1 from public.story_chapters c
            join public.story_media m on m.id = c.media_id
            where c.story_id = s.id and m.status <> 'APPROVED'
        ) then 'Every chapter image must be approved first.'
        else null
    end
    from public.stories s where s.id = p_id;
$$;

-- Internal: the latest content/decision action must be an approval (or an
-- unpublish, which keeps the approved content) for the story to go public.
create or replace function public.story_has_current_approval(p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce((
        select r.action in ('approve', 'unpublish')
        from public.story_reviews r
        where r.story_id = p_id
          and r.action in ('create', 'edit', 'submit', 'approve', 'reject', 'publish', 'unpublish')
        order by r.id desc
        limit 1
    ), false);
$$;

-- Approve, reject, publish or unpublish.
--   approve:   PENDING_APPROVAL -> APPROVED (consent recorded, chapter images approved)
--   reject:    PENDING_APPROVAL or APPROVED -> REJECTED (comment required)
--   publish:   APPROVED -> PUBLISHED (current approval, consent, chapter images)
--   unpublish: PUBLISHED -> APPROVED (comment required)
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
    v_blocker text;
begin
    if v_uid is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can review stories.' using errcode = 'insufficient_privilege';
    end if;

    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;

    if p_action in ('approve', 'publish') then
        v_blocker := public.story_publish_blocker(p_id);
        if v_blocker is not null then
            raise exception '%', v_blocker using errcode = 'check_violation';
        end if;
    end if;

    if p_action = 'approve' then
        if v_status <> 'PENDING_APPROVAL' then
            raise exception 'Only PENDING_APPROVAL stories can be approved (this one is %).', v_status using errcode = 'check_violation';
        end if;
        v_new_status := 'APPROVED';
        update public.stories s set status = v_new_status where s.id = p_id;
    elsif p_action = 'reject' then
        if v_status not in ('PENDING_APPROVAL', 'APPROVED') then
            raise exception 'Only PENDING_APPROVAL or APPROVED stories can be rejected (this one is %).', v_status using errcode = 'check_violation';
        end if;
        if v_comment is null or length(v_comment) < 5 then
            raise exception 'A rejection comment of at least 5 characters is required.' using errcode = 'invalid_parameter_value';
        end if;
        v_new_status := 'REJECTED';
        update public.stories s set status = v_new_status, publish_at = null where s.id = p_id;
    elsif p_action = 'publish' then
        if v_status <> 'APPROVED' then
            raise exception 'Only APPROVED stories can be published (this one is %).', v_status using errcode = 'check_violation';
        end if;
        if not public.story_has_current_approval(p_id) then
            raise exception 'This story has no current approval. Reject and re-approve it before publishing.' using errcode = 'check_violation';
        end if;
        v_new_status := 'PUBLISHED';
        update public.stories s set status = v_new_status, publish_at = null, published_at = now() where s.id = p_id;
    elsif p_action = 'unpublish' then
        if v_status <> 'PUBLISHED' then
            raise exception 'Only PUBLISHED stories can be unpublished (this one is %).', v_status using errcode = 'check_violation';
        end if;
        if v_comment is null or length(v_comment) < 5 then
            raise exception 'An unpublish reason of at least 5 characters is required.' using errcode = 'invalid_parameter_value';
        end if;
        v_new_status := 'APPROVED';
        update public.stories s set status = v_new_status, is_featured = false, featured_at = null where s.id = p_id;
    else
        raise exception 'Unknown action: %', p_action using errcode = 'invalid_parameter_value';
    end if;

    perform public.record_story_action(p_id, p_action, v_status, v_new_status, v_comment);
    return v_new_status;
end;
$$;

-- 7. SCHEDULING AND FEATURING -----------------------------------------------
-- p_publish_at null cancels the schedule.
create or replace function public.schedule_story(p_id uuid, p_publish_at timestamptz)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status text;
    v_blocker text;
begin
    if auth.uid() is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can schedule stories.' using errcode = 'insufficient_privilege';
    end if;
    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;
    if v_status <> 'APPROVED' then
        raise exception 'Only APPROVED stories can be scheduled (this one is %).', v_status using errcode = 'check_violation';
    end if;

    if p_publish_at is null then
        update public.stories set publish_at = null where id = p_id;
        perform public.record_story_action(p_id, 'unschedule', v_status, v_status, null);
        return null;
    end if;

    if p_publish_at <= now() + interval '1 minute' or p_publish_at > now() + interval '1 year' then
        raise exception 'Choose a publication time between now and one year ahead.' using errcode = 'invalid_parameter_value';
    end if;
    v_blocker := public.story_publish_blocker(p_id);
    if v_blocker is not null then
        raise exception '%', v_blocker using errcode = 'check_violation';
    end if;
    if not public.story_has_current_approval(p_id) then
        raise exception 'This story has no current approval. Reject and re-approve it before scheduling.' using errcode = 'check_violation';
    end if;

    update public.stories set publish_at = p_publish_at where id = p_id;
    perform public.record_story_action(p_id, 'schedule', v_status, v_status,
        'Scheduled for ' || to_char(p_publish_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC');
    return p_publish_at;
end;
$$;

-- Worker cron (service role). Publishes due stories that still pass every
-- rule; stories that no longer do are unscheduled with the reason recorded.
create or replace function public.publish_due_stories(p_limit integer default 20)
returns table (story_id uuid, result text)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_story record;
    v_blocker text;
begin
    for v_story in
        select s.id from public.stories s
        where s.status = 'APPROVED' and s.publish_at is not null and s.publish_at <= now()
        order by s.publish_at
        limit least(greatest(coalesce(p_limit, 20), 1), 100)
        for update skip locked
    loop
        v_blocker := public.story_publish_blocker(v_story.id);
        if v_blocker is null and not public.story_has_current_approval(v_story.id) then
            v_blocker := 'No current approval.';
        end if;
        if v_blocker is null then
            update public.stories set status = 'PUBLISHED', publish_at = null, published_at = now() where id = v_story.id;
            perform public.record_story_action(v_story.id, 'publish', 'APPROVED', 'PUBLISHED', 'Scheduled publication');
            story_id := v_story.id; result := 'PUBLISHED';
        else
            update public.stories set publish_at = null where id = v_story.id;
            perform public.record_story_action(v_story.id, 'unschedule', 'APPROVED', 'APPROVED', 'Scheduled publication skipped: ' || v_blocker);
            story_id := v_story.id; result := 'SKIPPED: ' || v_blocker;
        end if;
        return next;
    end loop;
end;
$$;

create or replace function public.set_story_featured(p_id uuid, p_featured boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status text;
begin
    if auth.uid() is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can feature stories.' using errcode = 'insufficient_privilege';
    end if;
    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;
    if coalesce(p_featured, false) and v_status <> 'PUBLISHED' then
        raise exception 'Only PUBLISHED stories can be featured.' using errcode = 'check_violation';
    end if;
    update public.stories
       set is_featured = coalesce(p_featured, false),
           featured_at = case when coalesce(p_featured, false) then now() else null end
     where id = p_id;
    perform public.record_story_action(p_id, case when p_featured then 'feature' else 'unfeature' end, v_status, v_status, null);
    return coalesce(p_featured, false);
end;
$$;

-- 8. REVIEW QUEUE (new columns, DRAFT status, optional text search) ---------
drop function if exists public.get_review_queue(text);
create function public.get_review_queue(p_status text, p_query text default null)
returns table (
    id uuid,
    category_slug text,
    generation_mode text,
    title text,
    summary text,
    full_story text,
    media jsonb,
    external_reference_url text,
    status text,
    source_notes text,
    verification_notes text,
    is_featured boolean,
    publish_at timestamptz,
    published_at timestamptz,
    consent_confirmed boolean,
    consent_notes text,
    consent_confirmed_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz,
    history jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_query text := nullif(btrim(coalesce(p_query, '')), '');
begin
    if not public.is_story_editor() then
        raise exception 'Only editors and admins can view the review queue.' using errcode = 'insufficient_privilege';
    end if;
    if p_status is null or p_status not in ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PUBLISHED') then
        raise exception 'Unknown status: %', p_status using errcode = 'invalid_parameter_value';
    end if;

    return query
    select s.id, s.category_slug, s.generation_mode, s.title, s.summary, s.full_story,
           s.media, s.external_reference_url, s.status, s.source_notes, s.verification_notes,
           s.is_featured, s.publish_at, s.published_at, s.consent_confirmed, s.consent_notes,
           s.consent_confirmed_at, s.created_at, s.updated_at,
           coalesce((
               select jsonb_agg(jsonb_build_object(
                          'id', r.id, 'action', r.action, 'from_status', r.from_status,
                          'to_status', r.to_status, 'comment', r.comment, 'actor_id', r.actor_id,
                          'actor_email', r.actor_email, 'created_at', r.created_at
                      ) order by r.id)
               from public.story_reviews r
               where r.story_id = s.id
           ), '[]'::jsonb)
    from public.stories s
    where s.status = p_status
      and (v_query is null or s.search_vector @@ websearch_to_tsquery('english'::regconfig, v_query)
           or s.title ilike '%' || replace(replace(v_query, '%', '\%'), '_', '\_') || '%')
    order by s.updated_at desc
    limit 200;
end;
$$;

-- 9. PUBLIC READ FUNCTIONS (PUBLISHED stories, public columns only) ---------
-- Cover image: the first chapter image that is APPROVED.
create or replace function public.story_cover_path(p_story_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select '/api/v1/media/' || m.id::text
    from public.story_chapters c
    join public.story_media m on m.id = c.media_id
    where c.story_id = p_story_id and m.status = 'APPROVED' and m.mime_type like 'image/%'
    order by c.position
    limit 1;
$$;

create or replace function public.search_public_stories(
    p_query text default null,
    p_category text default null,
    p_featured_only boolean default false,
    p_limit integer default 12,
    p_offset integer default 0
)
returns table (
    id uuid,
    category_slug text,
    title text,
    summary text,
    is_featured boolean,
    published_at timestamptz,
    created_at timestamptz,
    cover_image_path text,
    total_count bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_query text := nullif(btrim(left(coalesce(p_query, ''), 200)), '');
    v_tsq tsquery := case when v_query is null then null else websearch_to_tsquery('english'::regconfig, v_query) end;
begin
    return query
    select s.id, s.category_slug, s.title, s.summary, s.is_featured, s.published_at, s.created_at,
           public.story_cover_path(s.id),
           count(*) over ()
    from public.stories s
    where s.status = 'PUBLISHED'
      and (p_category is null or p_category = '' or s.category_slug = p_category)
      and (not coalesce(p_featured_only, false) or s.is_featured)
      and (v_tsq is null or s.search_vector @@ v_tsq)
    order by
      case when v_tsq is null then 0 else ts_rank(s.search_vector, v_tsq) end desc,
      case when coalesce(p_featured_only, false) then s.featured_at end desc nulls last,
      coalesce(s.published_at, s.created_at) desc
    limit least(greatest(coalesce(p_limit, 12), 1), 50)
    offset least(greatest(coalesce(p_offset, 0), 0), 10000);
end;
$$;

create or replace function public.get_public_story(p_id uuid)
returns table (
    id uuid,
    category_slug text,
    title text,
    summary text,
    full_story text,
    media jsonb,
    external_reference_url text,
    is_featured boolean,
    published_at timestamptz,
    created_at timestamptz,
    updated_at timestamptz,
    cover_image_path text
)
language sql
stable
security definer
set search_path = ''
as $$
    select s.id, s.category_slug, s.title, s.summary, s.full_story, s.media, s.external_reference_url,
           s.is_featured, s.published_at, s.created_at, s.updated_at, public.story_cover_path(s.id)
    from public.stories s
    where s.id = p_id and s.status = 'PUBLISHED';
$$;

-- Same category first, then the most recent other stories.
create or replace function public.get_related_stories(p_id uuid, p_limit integer default 3)
returns table (
    id uuid,
    category_slug text,
    title text,
    summary text,
    published_at timestamptz,
    cover_image_path text
)
language sql
stable
security definer
set search_path = ''
as $$
    select s.id, s.category_slug, s.title, s.summary, s.published_at, public.story_cover_path(s.id)
    from public.stories s
    left join public.stories base on base.id = p_id
    where s.status = 'PUBLISHED' and s.id <> p_id
    order by (s.category_slug = base.category_slug) desc nulls last,
             coalesce(s.published_at, s.created_at) desc
    limit least(greatest(coalesce(p_limit, 3), 1), 12);
$$;

-- 10. DELIVERY PAYLOAD -------------------------------------------------------
-- Explicit public fields only. Chapters carry APPROVED media only, with a
-- path relative to the Worker (prefix it with the Worker's public URL).
create or replace function public.story_public_payload(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'id', s.id,
        'category_slug', s.category_slug,
        'title', s.title,
        'summary', s.summary,
        'full_story', s.full_story,
        'media', s.media,
        'external_reference_url', s.external_reference_url,
        'status', s.status,
        'is_featured', s.is_featured,
        'published_at', s.published_at,
        'created_at', s.created_at,
        'updated_at', s.updated_at,
        'cover_image_path', public.story_cover_path(s.id),
        'chapters', coalesce((
            select jsonb_agg(jsonb_build_object(
                'chapter_number', c.position,
                'heading', c.heading,
                'body', c.body,
                'media_path', case when m.status = 'APPROVED' then '/api/v1/media/' || m.id::text end,
                'media_type', case when m.status = 'APPROVED' then m.mime_type end,
                'caption', case when m.status = 'APPROVED' then m.caption end,
                'alt_text', case when m.status = 'APPROVED' then m.alt_text end
            ) order by c.position)
            from public.story_chapters c
            left join public.story_media m on m.id = c.media_id
            where c.story_id = s.id
        ), '[]'::jsonb)
    )
    from public.stories s where s.id = p_id;
$$;

-- 11. WEBSITE DELIVERY QUEUE: events and revisions ----------------------------
alter table public.website_delivery_queue
    add column if not exists event_type text not null default 'story.created',
    add column if not exists revision integer not null default 1;

alter table public.website_delivery_queue drop constraint if exists website_delivery_queue_event_type_check;
alter table public.website_delivery_queue add constraint website_delivery_queue_event_type_check
    check (event_type in ('story.created', 'story.published', 'story.unpublished'));

-- 12. LEGACY MAIN-SITE QUEUE: retries, stuck jobs, DEAD / CANCELLED --------------
alter table public.story_delivery_queue
    add column if not exists next_attempt_at timestamptz not null default now(),
    add column if not exists locked_at timestamptz;

alter table public.story_delivery_queue drop constraint if exists story_delivery_queue_delivery_status_check;
alter table public.story_delivery_queue add constraint story_delivery_queue_delivery_status_check
    check (delivery_status in ('PENDING', 'SENDING', 'DELIVERED', 'FAILED', 'DEAD', 'CANCELLED'));

create index if not exists story_delivery_due_idx
    on public.story_delivery_queue (next_attempt_at)
    where delivery_status in ('PENDING', 'FAILED');

-- 13. TRIGGERS: queue on publication, not on creation ----------------------------
drop trigger if exists trg_enqueue_story_for_websites on public.stories;
drop trigger if exists on_story_created_queue_delivery on public.stories;

create or replace function public.queue_story_publication_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_payload jsonb;
begin
    if new.status = 'PUBLISHED' and old.status is distinct from 'PUBLISHED' then
        v_payload := public.story_public_payload(new.id);

        insert into public.website_delivery_queue (story_id, integration_id, payload, event_type)
        select new.id, wi.id, v_payload, 'story.published'
        from public.website_integrations wi
        where wi.is_active = true and wi.revoked_at is null
        on conflict (story_id, integration_id) do update
           set payload = excluded.payload,
               event_type = 'story.published',
               revision = public.website_delivery_queue.revision + 1,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null;

        insert into public.story_delivery_queue (story_id, payload)
        values (new.id, v_payload)
        on conflict (story_id) do update
           set payload = excluded.payload,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null
         where public.story_delivery_queue.delivery_status <> 'DELIVERED';

    elsif old.status = 'PUBLISHED' and new.status is distinct from 'PUBLISHED' then
        -- Only websites that already have a row for this story are told.
        update public.website_delivery_queue q
           set payload = jsonb_build_object('id', new.id, 'status', new.status),
               event_type = 'story.unpublished',
               revision = q.revision + 1,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null
         where q.story_id = new.id;

        -- The legacy main-site protocol has no "unpublish" message: cancel
        -- anything not yet sent.
        update public.story_delivery_queue
           set delivery_status = 'CANCELLED', locked_at = null,
               last_error = 'Story unpublished before delivery.'
         where story_id = new.id and delivery_status in ('PENDING', 'FAILED', 'SENDING');
    end if;
    return new;
end;
$$;

drop trigger if exists trg_queue_story_publication_events on public.stories;
create trigger trg_queue_story_publication_events
after update of status on public.stories
for each row execute function public.queue_story_publication_events();

-- 14. EXISTING QUEUE ROWS ------------------------------------------------------------
-- Rows queued at creation for stories that are PUBLISHED now: refresh them
-- into 'story.published' events (sent once by the next delivery run).
update public.website_delivery_queue q
   set payload = public.story_public_payload(q.story_id),
       event_type = 'story.published',
       revision = q.revision + 1,
       delivery_status = 'PENDING',
       attempt_count = 0,
       next_attempt_at = now(),
       locked_at = null,
       last_error = null,
       delivered_at = null
  from public.stories s
 where s.id = q.story_id and s.status = 'PUBLISHED' and q.event_type = 'story.created';

update public.story_delivery_queue q
   set payload = public.story_public_payload(q.story_id)
  from public.stories s
 where s.id = q.story_id and s.status = 'PUBLISHED' and q.delivery_status <> 'DELIVERED';

-- 15. CLAIM FUNCTIONS -----------------------------------------------------------------
-- Website deliveries: only 'story.published' rows whose story is still
-- PUBLISHED, and 'story.unpublished' rows. Old 'story.created' rows (drafts)
-- are never claimed.
drop function if exists public.claim_website_deliveries(integer, integer);
create function public.claim_website_deliveries(
    p_limit integer default 10,
    p_max_attempts integer default 8
)
returns table (
    id uuid,
    story_id uuid,
    integration_id uuid,
    payload jsonb,
    attempt_count integer,
    event_type text,
    revision integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
    v_max integer := greatest(coalesce(p_max_attempts, 8), 1);
begin
    update public.website_delivery_queue q
       set delivery_status = 'FAILED',
           locked_at = null,
           last_error = coalesce(q.last_error, 'Delivery interrupted; reclaimed after timeout.')
     where q.delivery_status = 'SENDING'
       and (q.locked_at is null or q.locked_at < now() - interval '15 minutes');

    update public.website_delivery_queue q
       set delivery_status = 'DEAD'
     where q.delivery_status = 'FAILED'
       and q.attempt_count >= v_max;

    return query
    with due as (
        select q.id
          from public.website_delivery_queue q
          join public.website_integrations wi on wi.id = q.integration_id
          join public.stories s on s.id = q.story_id
         where q.delivery_status in ('PENDING', 'FAILED')
           and q.next_attempt_at <= now()
           and q.attempt_count < v_max
           and wi.is_active = true
           and wi.revoked_at is null
           and ((q.event_type = 'story.published' and s.status = 'PUBLISHED')
                or q.event_type = 'story.unpublished')
         order by q.next_attempt_at, q.created_at
         limit v_limit
         for update of q skip locked
    )
    update public.website_delivery_queue q
       set delivery_status = 'SENDING',
           locked_at = now(),
           attempt_count = q.attempt_count + 1,
           last_error = null
      from due
     where q.id = due.id
    returning q.id, q.story_id, q.integration_id, q.payload, q.attempt_count, q.event_type, q.revision;
end;
$$;

-- Legacy main-site deliveries: PUBLISHED stories only.
create or replace function public.claim_legacy_deliveries(
    p_limit integer default 10,
    p_max_attempts integer default 8
)
returns table (id uuid, story_id uuid, payload jsonb, attempt_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
    v_max integer := greatest(coalesce(p_max_attempts, 8), 1);
begin
    update public.story_delivery_queue q
       set delivery_status = 'FAILED', locked_at = null,
           last_error = coalesce(q.last_error, 'Delivery interrupted; reclaimed after timeout.')
     where q.delivery_status = 'SENDING'
       and (q.locked_at is null or q.locked_at < now() - interval '15 minutes');

    update public.story_delivery_queue q
       set delivery_status = 'DEAD'
     where q.delivery_status = 'FAILED' and q.attempt_count >= v_max;

    return query
    with due as (
        select q.id
          from public.story_delivery_queue q
          join public.stories s on s.id = q.story_id
         where q.delivery_status in ('PENDING', 'FAILED')
           and q.next_attempt_at <= now()
           and q.attempt_count < v_max
           and s.status = 'PUBLISHED'
         order by q.next_attempt_at, q.created_at
         limit v_limit
         for update of q skip locked
    )
    update public.story_delivery_queue q
       set delivery_status = 'SENDING', locked_at = now(),
           attempt_count = q.attempt_count + 1, last_error = null
      from due
     where q.id = due.id
    returning q.id, q.story_id, q.payload, q.attempt_count;
end;
$$;

-- Queue every PUBLISHED story for one integration (e.g. a newly added
-- website). Existing rows are left alone. Audited.
create or replace function public.admin_queue_published_stories(p_integration_id uuid, p_actor jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_count integer;
begin
    if not exists (select 1 from public.website_integrations wi
                   where wi.id = p_integration_id and wi.is_active and wi.revoked_at is null) then
        raise exception 'Active integration not found.' using errcode = 'PT404';
    end if;
    insert into public.website_delivery_queue (story_id, integration_id, payload, event_type)
    select s.id, p_integration_id, public.story_public_payload(s.id), 'story.published'
    from public.stories s
    where s.status = 'PUBLISHED'
    on conflict (story_id, integration_id) do nothing;
    get diagnostics v_count = row_count;
    perform public.admin_audit_insert(p_actor, 'queue_published', p_integration_id::text,
        jsonb_build_object('queued', v_count));
    return v_count;
end;
$$;

alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
    'create_key', 'revoke_key',
    'create_integration', 'revoke_integration',
    'add_webhook_refused',
    'set_user_role', 'generate_story', 'deliver_websites', 'deliver_legacy',
    'queue_published'
));

-- 16. FUNCTION PRIVILEGES ---------------------------------------------------------------
-- Internal helpers.
revoke execute on function public.record_story_action(uuid, text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.check_story_text(text, text, text, text, text) from public, anon, authenticated, service_role;
revoke execute on function public.story_publish_blocker(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.story_has_current_approval(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.story_public_payload(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.story_cover_path(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.queue_story_publication_events() from public, anon, authenticated, service_role;
revoke execute on function public.lock_editable_story(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.record_story_content_edit(uuid, text, text) from public, anon, authenticated, service_role;

-- Editors (role checked inside).
revoke execute on function public.create_story_draft(text, text, text, text, text, boolean) from public, anon;
revoke execute on function public.update_story_draft(uuid, text, text, text, text, text) from public, anon;
revoke execute on function public.submit_story(uuid) from public, anon;
revoke execute on function public.set_story_consent(uuid, boolean, text) from public, anon;
revoke execute on function public.review_story(uuid, text, text) from public, anon;
revoke execute on function public.schedule_story(uuid, timestamptz) from public, anon;
revoke execute on function public.set_story_featured(uuid, boolean) from public, anon;
revoke execute on function public.get_review_queue(text, text) from public, anon;
grant execute on function public.create_story_draft(text, text, text, text, text, boolean) to authenticated;
grant execute on function public.update_story_draft(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.submit_story(uuid) to authenticated;
grant execute on function public.set_story_consent(uuid, boolean, text) to authenticated;
grant execute on function public.review_story(uuid, text, text) to authenticated;
grant execute on function public.schedule_story(uuid, timestamptz) to authenticated;
grant execute on function public.set_story_featured(uuid, boolean) to authenticated;
grant execute on function public.get_review_queue(text, text) to authenticated;

-- Public read functions.
revoke execute on function public.search_public_stories(text, text, boolean, integer, integer) from public;
revoke execute on function public.get_public_story(uuid) from public;
revoke execute on function public.get_related_stories(uuid, integer) from public;
grant execute on function public.search_public_stories(text, text, boolean, integer, integer) to anon, authenticated, service_role;
grant execute on function public.get_public_story(uuid) to anon, authenticated, service_role;
grant execute on function public.get_related_stories(uuid, integer) to anon, authenticated, service_role;

-- Worker only.
revoke execute on function public.publish_due_stories(integer) from public, anon, authenticated;
revoke execute on function public.claim_website_deliveries(integer, integer) from public, anon, authenticated;
revoke execute on function public.claim_legacy_deliveries(integer, integer) from public, anon, authenticated;
revoke execute on function public.admin_queue_published_stories(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.publish_due_stories(integer) to service_role;
grant execute on function public.claim_website_deliveries(integer, integer) to service_role;
grant execute on function public.claim_legacy_deliveries(integer, integer) to service_role;
grant execute on function public.admin_queue_published_stories(uuid, jsonb) to service_role;
