-- =========================================================
-- ROLLBACK for supabase/migrations/20261216000001_story_notes_and_public_read.sql
--
-- !! WARNING: this DROPS the source_notes and verification_notes columns.
-- !! All note data is permanently deleted. Take a backup first.
--
-- Run AFTER supabase/rollback/20261216000002_down.sql.
-- This file is not in migrations/, so it never runs automatically.
-- =========================================================

begin;

-- 6. Restore the original website payload (full row).
create or replace function public.enqueue_story_for_websites()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.website_delivery_queue (story_id, integration_id, payload)
  select new.id, wi.id, to_jsonb(new)
  from public.website_integrations wi
  where wi.is_active = true and wi.revoked_at is null
  on conflict (story_id, integration_id) do nothing;
  return new;
end;
$$;

-- 5. Categories: remove anonymous read.
drop policy if exists "Public reads categories" on public.story_categories;

-- 4. Columns: restore table-level SELECT. Revoking table-level SELECT
--    first also clears the column-level grants.
revoke select on public.stories from anon, authenticated;
grant select on public.stories to anon, authenticated;

-- 3. Rows: restore the original read policy.
drop policy if exists "Public reads published stories" on public.stories;
drop policy if exists "Super Admin reads all stories" on public.stories;
drop policy if exists "Authenticated users read stories" on public.stories;
create policy "Authenticated users read stories"
on public.stories
for select
to authenticated
using (true);

-- 2. updated_at triggers.
drop trigger if exists stories_set_updated_at on public.stories;
drop trigger if exists profiles_set_updated_at on public.profiles;
drop function if exists public.set_updated_at();

-- 1. Notes columns (DESTROYS DATA).
alter table public.stories
    drop column if exists source_notes,
    drop column if exists verification_notes;

commit;
