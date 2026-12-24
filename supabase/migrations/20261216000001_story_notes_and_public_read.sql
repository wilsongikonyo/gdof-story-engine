-- =========================================================
-- GDOF STORY ENGINE: Stage 1
-- Story notes columns, updated_at triggers, and public read access.
--
-- * Adds source_notes / verification_notes (written by the Worker).
-- * Anonymous and signed-in users can read only PUBLISHED stories, and
--   only the public columns. Super Admins can read every row (public
--   columns only through the API). The Worker uses the service role and
--   is unaffected.
-- * The website delivery payload never contains the notes columns.
-- Rollback: supabase/rollback/20261216000001_down.sql
-- =========================================================

-- 1. NOTES COLUMNS
alter table public.stories
    add column if not exists source_notes text,
    add column if not exists verification_notes text;

-- 2. KEEP updated_at CURRENT
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists stories_set_updated_at on public.stories;
create trigger stories_set_updated_at
before update on public.stories
for each row execute function public.set_updated_at();

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

-- 3. STORY ROW ACCESS
drop policy if exists "Authenticated users read stories" on public.stories;

drop policy if exists "Public reads published stories" on public.stories;
create policy "Public reads published stories"
on public.stories
for select
to anon, authenticated
using (status = 'PUBLISHED');

drop policy if exists "Super Admin reads all stories" on public.stories;
create policy "Super Admin reads all stories"
on public.stories
for select
to authenticated
using (public.is_story_admin());

-- 4. STORY COLUMN ACCESS
-- Internal columns (source_notes, verification_notes, generation_mode,
-- created_by) are never readable through the public API.
revoke select on public.stories from anon, authenticated;
grant select (
    id,
    category_slug,
    title,
    summary,
    full_story,
    media,
    external_reference_url,
    status,
    created_at,
    updated_at
) on public.stories to anon, authenticated;

-- 5. CATEGORIES ARE PUBLIC
drop policy if exists "Public reads categories" on public.story_categories;
create policy "Public reads categories"
on public.story_categories
for select
to anon
using (true);

-- 6. WEBSITE DELIVERY PAYLOAD WITHOUT NOTES
-- Same payload shape as before; the notes keys are removed.
create or replace function public.enqueue_story_for_websites()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.website_delivery_queue (story_id, integration_id, payload)
  select new.id, wi.id, to_jsonb(new) - 'source_notes' - 'verification_notes'
  from public.website_integrations wi
  where wi.is_active = true and wi.revoked_at is null
  on conflict (story_id, integration_id) do nothing;
  return new;
end;
$$;
