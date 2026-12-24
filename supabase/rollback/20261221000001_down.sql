-- =========================================================
-- ROLLBACK for supabase/migrations/20261221000001_story_lifecycle.sql
--
-- REVIEW HISTORY AND STORY DATA ARE NEVER DELETED.
-- * New columns (featured, schedule, published_at, consent, search_vector)
--   and the wider status / generation_mode / review-action / queue checks
--   are KEPT, so every existing row and history entry stays valid.
-- * Stage 2-4 function versions are restored and the Stage 5 functions are
--   dropped.
-- * WARNING: this restores the OLD delivery behaviour, in which every NEW
--   story is queued for partner websites when it is created (before
--   approval). The restored payload also strips the Stage 5 internal columns
--   (consent notes and consent reviewer).
-- * DRAFT stories stay in the table but are not listed by the Stage 2 review
--   queue; move them to PENDING_APPROVAL first if they must stay visible:
--     update public.stories set status = 'PENDING_APPROVAL' where status = 'DRAFT';
--
-- Order: roll back the Stage 5 Worker and frontend first, then
-- supabase/rollback/20261221000003_down.sql and 20261221000002_down.sql,
-- then this script. Never runs automatically.
-- =========================================================

begin;

do $$
begin
    if to_regprocedure('public.list_media_library(text, text, text, integer, integer)') is not null then
        raise exception 'Run supabase/rollback/20261221000002_down.sql first.';
    end if;
end;
$$;

-- 1. Triggers: back to queue-on-insert.
drop trigger if exists trg_queue_story_publication_events on public.stories;
drop function if exists public.queue_story_publication_events();

create or replace function public.enqueue_story_for_websites()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.website_delivery_queue (story_id, integration_id, payload)
  select new.id, wi.id, to_jsonb(new) - 'source_notes' - 'verification_notes' - 'consent_notes' - 'consent_confirmed_by' - 'search_vector'
  from public.website_integrations wi
  where wi.is_active = true and wi.revoked_at is null
  on conflict (story_id, integration_id) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_enqueue_story_for_websites on public.stories;
create trigger trg_enqueue_story_for_websites
after insert on public.stories
for each row execute function public.enqueue_story_for_websites();

create or replace function public.enqueue_story_for_delivery()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.story_delivery_queue (
        story_id,
        payload
    )
    values (
        new.id,
        jsonb_build_object(
            'story_id', new.id,
            'category_slug', new.category_slug,
            'generation_mode', new.generation_mode,
            'title', new.title,
            'summary', new.summary,
            'full_story', new.full_story,
            'media', new.media,
            'external_reference_url', new.external_reference_url,
            'status', 'PENDING_APPROVAL',
            'created_at', new.created_at
        )
    );

    return new;
end;
$$;

drop trigger if exists on_story_created_queue_delivery on public.stories;
create trigger on_story_created_queue_delivery
after insert on public.stories
for each row execute procedure public.enqueue_story_for_delivery();

-- 2. Drop Stage 5 functions.
drop function if exists public.create_story_draft(text, text, text, text, text, boolean);
drop function if exists public.submit_story(uuid);
drop function if exists public.set_story_consent(uuid, boolean, text);
drop function if exists public.schedule_story(uuid, timestamptz);
drop function if exists public.publish_due_stories(integer);
drop function if exists public.set_story_featured(uuid, boolean);
drop function if exists public.search_public_stories(text, text, boolean, integer, integer);
drop function if exists public.get_public_story(uuid);
drop function if exists public.get_related_stories(uuid, integer);
drop function if exists public.claim_legacy_deliveries(integer, integer);
drop function if exists public.admin_queue_published_stories(uuid, jsonb);
drop function if exists public.get_review_queue(text, text);
drop function if exists public.claim_website_deliveries(integer, integer);

-- 3. Restore Stage 1-3 versions.
create or replace function public.get_review_queue(p_status text)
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
    created_at timestamptz,
    updated_at timestamptz,
    history jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if not public.is_story_editor() then
        raise exception 'Only editors and admins can view the review queue.'
            using errcode = 'insufficient_privilege';
    end if;
    if p_status is null or p_status not in ('PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PUBLISHED') then
        raise exception 'Unknown status: %', p_status using errcode = 'invalid_parameter_value';
    end if;

    return query
    select s.id, s.category_slug, s.generation_mode, s.title, s.summary, s.full_story,
           s.media, s.external_reference_url, s.status, s.source_notes, s.verification_notes,
           s.created_at, s.updated_at,
           coalesce((
               select jsonb_agg(jsonb_build_object(
                          'id', r.id,
                          'action', r.action,
                          'from_status', r.from_status,
                          'to_status', r.to_status,
                          'comment', r.comment,
                          'actor_id', r.actor_id,
                          'actor_email', r.actor_email,
                          'created_at', r.created_at
                      ) order by r.id)
               from public.story_reviews r
               where r.story_id = s.id
           ), '[]'::jsonb)
    from public.stories s
    where s.status = p_status
    order by s.created_at desc
    limit 200;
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
    v_uid uuid := auth.uid();
    v_status text;
    v_new_status text;
begin
    if v_uid is null or not public.is_story_editor() then
        raise exception 'Only editors and admins can edit stories.'
            using errcode = 'insufficient_privilege';
    end if;

    select s.status into v_status from public.stories s where s.id = p_id for update;
    if not found then
        raise exception 'Story not found.' using errcode = 'no_data_found';
    end if;
    if v_status not in ('PENDING_APPROVAL', 'REJECTED') then
        raise exception 'Only PENDING_APPROVAL or REJECTED stories can be edited (this one is %).', v_status
            using errcode = 'check_violation';
    end if;
    if coalesce(btrim(p_title), '') = '' or coalesce(btrim(p_full_story), '') = '' then
        raise exception 'Title and full story are required.' using errcode = 'invalid_parameter_value';
    end if;
    if not exists (select 1 from public.story_categories c where c.slug = p_category_slug) then
        raise exception 'Unknown category: %', p_category_slug using errcode = 'invalid_parameter_value';
    end if;

    v_new_status := 'PENDING_APPROVAL';

    update public.stories s
       set title = btrim(p_title),
           summary = nullif(btrim(coalesce(p_summary, '')), ''),
           full_story = p_full_story,
           category_slug = p_category_slug,
           external_reference_url = nullif(btrim(coalesce(p_external_reference_url, '')), ''),
           status = v_new_status
     where s.id = p_id;

    insert into public.story_reviews (story_id, actor_id, actor_email, action, from_status, to_status, comment)
    values (p_id, v_uid, (select u.email from auth.users u where u.id = v_uid), 'edit', v_status, v_new_status, null);

    return v_new_status;
end;
$$;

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

create or replace function public.claim_website_deliveries(
    p_limit integer default 10,
    p_max_attempts integer default 8
)
returns table (
    id uuid,
    story_id uuid,
    integration_id uuid,
    payload jsonb,
    attempt_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
    v_max integer := greatest(coalesce(p_max_attempts, 8), 1);
begin
    -- (a) Reclaim jobs stuck in SENDING.
    update public.website_delivery_queue q
       set delivery_status = 'FAILED',
           locked_at = null,
           last_error = coalesce(q.last_error, 'Delivery interrupted; reclaimed after timeout.')
     where q.delivery_status = 'SENDING'
       and (q.locked_at is null or q.locked_at < now() - interval '15 minutes');

    -- (b) Stop retrying deliveries that have used every attempt.
    update public.website_delivery_queue q
       set delivery_status = 'DEAD'
     where q.delivery_status = 'FAILED'
       and q.attempt_count >= v_max;

    -- (c) + (d) Claim due rows for active integrations only.
    return query
    with due as (
        select q.id
          from public.website_delivery_queue q
          join public.website_integrations wi on wi.id = q.integration_id
         where q.delivery_status in ('PENDING', 'FAILED')
           and q.next_attempt_at <= now()
           and q.attempt_count < v_max
           and wi.is_active = true
           and wi.revoked_at is null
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
    returning q.id, q.story_id, q.integration_id, q.payload, q.attempt_count;
end;
$$;

-- Helpers used only by Stage 5 (dropped after the functions above no longer use them).
drop function if exists public.story_public_payload(uuid);
drop function if exists public.story_cover_path(uuid);
drop function if exists public.story_publish_blocker(uuid);
drop function if exists public.story_has_current_approval(uuid);
drop function if exists public.check_story_text(text, text, text, text, text);
drop function if exists public.record_story_action(uuid, text, text, text, text);

revoke execute on function public.get_review_queue(text) from public, anon;
grant execute on function public.get_review_queue(text) to authenticated;
revoke execute on function public.claim_website_deliveries(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_website_deliveries(integer, integer) to service_role;
revoke execute on function public.lock_editable_story(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.record_story_content_edit(uuid, text, text) from public, anon, authenticated, service_role;

commit;
