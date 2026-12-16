-- =========================================================
-- GDOF STORY ENGINE: Stage 2
-- Editorial workflow: review history, review functions and role management.
--
-- * Editors and admins review stories through SECURITY DEFINER functions
--   that check the caller's role inside PostgreSQL.
-- * Signed-in users can no longer write to stories or profiles directly;
--   every change goes through a function and is recorded.
-- * story_reviews is append-only: UPDATE, DELETE and TRUNCATE are refused.
-- * The last admin can never be demoted or deleted.
-- * The stories table is NOT altered, so website delivery payloads and the
--   Worker are unchanged.
-- Rollback: supabase/rollback/20261217000001_down.sql
-- =========================================================

-- 1. ROLE CHECK
create or replace function public.is_story_editor()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.profiles
        where id = (select auth.uid())
          and role in ('editor', 'admin')
    );
$$;

-- 2. REVIEW HISTORY (append-only)
create table if not exists public.story_reviews (
    id bigint generated always as identity primary key,
    -- No cascade: a story with review history cannot be deleted.
    story_id uuid not null references public.stories(id),
    -- No foreign key, so history survives if a user account is removed.
    actor_id uuid,
    actor_email text,
    action text not null check (action in ('edit', 'approve', 'reject', 'publish')),
    from_status text not null,
    to_status text not null,
    comment text,
    created_at timestamptz not null default now()
);

create index if not exists story_reviews_story_idx
    on public.story_reviews (story_id, id desc);

create or replace function public.story_reviews_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    raise exception 'story_reviews is append-only: % is not allowed', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists story_reviews_no_update_delete on public.story_reviews;
create trigger story_reviews_no_update_delete
before update or delete on public.story_reviews
for each row execute function public.story_reviews_append_only();

drop trigger if exists story_reviews_no_truncate on public.story_reviews;
create trigger story_reviews_no_truncate
before truncate on public.story_reviews
for each statement execute function public.story_reviews_append_only();

alter table public.story_reviews enable row level security;

drop policy if exists "Editors read review history" on public.story_reviews;
create policy "Editors read review history"
on public.story_reviews
for select
to authenticated
using (public.is_story_editor());

-- Only the review functions (owner postgres) write history.
revoke all on public.story_reviews from anon, authenticated, service_role;
grant select on public.story_reviews to authenticated;

-- 3. NO DIRECT STORY WRITES FROM THE BROWSER
-- The Worker uses service_role, which keeps its access.
revoke insert, update, delete on public.stories from anon, authenticated;

-- 4. PROFILES: roles change only through set_user_role()
revoke insert, update, delete on public.profiles from anon, authenticated;

create or replace function public.protect_last_admin()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    if old.role = 'admin' and (tg_op = 'DELETE' or new.role is distinct from 'admin') then
        -- Lock admin rows so two concurrent demotions cannot both succeed.
        perform 1 from public.profiles where role = 'admin' for update;
        if not exists (
            select 1 from public.profiles
            where role = 'admin' and id <> old.id
        ) then
            raise exception 'Cannot remove or demote the last admin.'
                using errcode = 'check_violation';
        end if;
    end if;
    if tg_op = 'DELETE' then
        return old;
    end if;
    return new;
end;
$$;

drop trigger if exists profiles_protect_last_admin on public.profiles;
create trigger profiles_protect_last_admin
before update or delete on public.profiles
for each row execute function public.protect_last_admin();

-- 5. REVIEW FUNCTIONS

-- Stories in one status, with internal notes and review history.
-- The only way for a signed-in user to read notes.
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

-- Edit a draft. Allowed only for PENDING_APPROVAL or REJECTED stories.
-- Editing a REJECTED story sends it back to PENDING_APPROVAL.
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

-- Approve, reject or publish.
--   approve: PENDING_APPROVAL -> APPROVED
--   reject:  PENDING_APPROVAL or APPROVED -> REJECTED (comment required)
--   publish: APPROVED -> PUBLISHED, only if the latest review action is 'approve'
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

-- 6. ROLE MANAGEMENT (admins only)
create or replace function public.list_story_users()
returns table (
    id uuid,
    email text,
    full_name text,
    role text,
    created_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    if not public.is_story_admin() then
        raise exception 'Only admins can list users.' using errcode = 'insufficient_privilege';
    end if;
    return query
    select p.id, u.email::text, p.full_name, p.role, p.created_at
    from public.profiles p
    left join auth.users u on u.id = p.id
    order by p.created_at;
end;
$$;

create or replace function public.set_user_role(p_user_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null or not public.is_story_admin() then
        raise exception 'Only admins can change user roles.' using errcode = 'insufficient_privilege';
    end if;
    if p_role is null or p_role not in ('researcher', 'editor', 'admin') then
        raise exception 'Unknown role: %', p_role using errcode = 'invalid_parameter_value';
    end if;

    -- The profiles_protect_last_admin trigger refuses demoting the last admin.
    update public.profiles set role = p_role where id = p_user_id;
    if not found then
        raise exception 'User not found.' using errcode = 'no_data_found';
    end if;
    return p_role;
end;
$$;

-- 7. FUNCTION PERMISSIONS: signed-in users only (role checked inside).
revoke execute on function public.is_story_editor() from public, anon;
revoke execute on function public.get_review_queue(text) from public, anon;
revoke execute on function public.update_story_draft(uuid, text, text, text, text, text) from public, anon;
revoke execute on function public.review_story(uuid, text, text) from public, anon;
revoke execute on function public.list_story_users() from public, anon;
revoke execute on function public.set_user_role(uuid, text) from public, anon;
revoke execute on function public.story_reviews_append_only() from public, anon, authenticated;
revoke execute on function public.protect_last_admin() from public, anon, authenticated;

grant execute on function public.is_story_editor() to authenticated;
grant execute on function public.get_review_queue(text) to authenticated;
grant execute on function public.update_story_draft(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.review_story(uuid, text, text) to authenticated;
grant execute on function public.list_story_users() to authenticated;
grant execute on function public.set_user_role(uuid, text) to authenticated;
