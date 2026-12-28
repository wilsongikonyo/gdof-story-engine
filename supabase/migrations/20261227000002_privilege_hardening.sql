-- Remove leftover default privileges that no feature uses.
--
-- Supabase grants broad table and function privileges to the anon and
-- authenticated roles by default. Row-level security already blocks every
-- one of the privileges below, so nothing changes for visitors or staff;
-- this removes a second layer of risk (for example a future policy mistake).
--   * TRUNCATE, REFERENCES and TRIGGER on public tables: never used by the app
--     (TRUNCATE also bypasses row-level security).
--   * Visitors writing categories or reading profiles: never allowed by RLS.
--   * Trigger and helper functions that visitors could call directly.
-- Kept: every public read function, signed-in staff access through RLS
-- (admins still manage categories), and is_story_admin() for signed-in users
-- (row-level security policies call it).
-- Rollback: supabase/rollback/20261227000002_down.sql

revoke truncate, references, trigger on all tables in schema public from anon, authenticated;

revoke insert, update, delete on public.story_categories from anon;
revoke all on public.profiles from anon;

revoke execute on function public.enqueue_story_for_delivery() from public, anon, authenticated;
revoke execute on function public.enqueue_story_for_websites() from public, anon, authenticated;
revoke execute on function public.handle_new_story_user() from public, anon, authenticated;
revoke execute on function public.set_updated_at() from public, anon, authenticated;
revoke execute on function public.is_story_admin() from public, anon;
grant execute on function public.is_story_admin() to authenticated, service_role;
