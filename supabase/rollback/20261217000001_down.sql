-- =========================================================
-- ROLLBACK for supabase/migrations/20261217000001_editorial_workflow.sql
--
-- !! WARNING: this DROPS story_reviews. All review history is permanently
-- !! deleted. Export it first if you need it.
--
-- Story statuses set during review (APPROVED, REJECTED, PUBLISHED) are kept.
-- Roll back the Stage 2 frontend first: it calls the functions removed here.
-- This file is not in migrations/, so it never runs automatically.
-- Run it BEFORE any Stage 1 rollback script.
-- =========================================================

begin;

-- 6/5. Functions
drop function if exists public.set_user_role(uuid, text);
drop function if exists public.list_story_users();
drop function if exists public.review_story(uuid, text, text);
drop function if exists public.update_story_draft(uuid, text, text, text, text, text);
drop function if exists public.get_review_queue(text);

-- 4. Profiles: remove last-admin trigger, restore direct writes
drop trigger if exists profiles_protect_last_admin on public.profiles;
drop function if exists public.protect_last_admin();
grant insert, update, delete on public.profiles to anon, authenticated;

-- 3. Stories: restore direct writes (still limited by the original RLS policies)
grant insert, update, delete on public.stories to anon, authenticated;

-- 2. Review history (DESTROYS DATA). DROP TABLE is not blocked by the
--    append-only row/truncate triggers.
drop table if exists public.story_reviews;
drop function if exists public.story_reviews_append_only();

-- 1. Role check
drop function if exists public.is_story_editor();

commit;
