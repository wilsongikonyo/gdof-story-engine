-- =====================================================================
-- GDOF STORY ENGINE: REMOVE STAGING DEMONSTRATION CONTENT.
-- Deletes ONLY the nine records added by supabase/staging/demo-content.sql
-- (fixed IDs starting de000000-), and their chapters. It touches nothing
-- else, in any database. Run it explicitly, after approval, with:
--   npx supabase db query --remote=ijhqcezyjdqovplzqaiz --yes -f supabase/staging/remove-demo-content.sql
-- If a demonstration story has since gained review history (for example an
-- editor reviewed it), the delete is refused and nothing is removed.
-- =====================================================================
delete from public.stories
where id in (
    'de000000-0000-4000-8000-000000000001', 'de000000-0000-4000-8000-000000000002',
    'de000000-0000-4000-8000-000000000003', 'de000000-0000-4000-8000-000000000004',
    'de000000-0000-4000-8000-000000000005', 'de000000-0000-4000-8000-000000000011',
    'de000000-0000-4000-8000-000000000012', 'de000000-0000-4000-8000-000000000013',
    'de000000-0000-4000-8000-000000000014'
);
