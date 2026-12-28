-- Rollback for 20261227000002_privilege_hardening.sql.
-- Restores the Supabase default privileges that migration removed.
-- Deletes no rows.
begin;

-- Only the three tables that still had these privileges before the
-- migration get them back (earlier migrations had already removed them
-- from every other table).
grant truncate, references, trigger on public.stories, public.profiles, public.story_categories to anon, authenticated;
grant insert, update, delete on public.story_categories to anon;
grant select on public.profiles to anon;

grant execute on function public.enqueue_story_for_delivery() to public;
grant execute on function public.enqueue_story_for_websites() to public;
grant execute on function public.handle_new_story_user() to public;
grant execute on function public.set_updated_at() to public;
grant execute on function public.is_story_admin() to public;

commit;
