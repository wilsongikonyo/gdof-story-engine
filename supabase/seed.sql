-- LOCAL TEST DATA ONLY.
-- Loaded by `supabase db reset` against the local Docker database.
-- It is never applied to a hosted project by `db push`.

insert into public.stories (
    id, category_slug, generation_mode, title, summary, full_story,
    status, source_notes, verification_notes
) values
(
    '00000000-0000-4000-8000-000000000001',
    'education-bursaries',
    'manual',
    'Seed: published bursary story',
    'A locally seeded published story used for access tests.',
    'This story is test data for the local development database.',
    'PUBLISHED',
    'SEED SOURCE NOTE - must never be public',
    'SEED VERIFICATION NOTE - must never be public'
),
(
    '00000000-0000-4000-8000-000000000002',
    'emergency-relief',
    'ai',
    'Seed: draft awaiting approval',
    'A locally seeded draft used for access tests.',
    'This draft is test data and must not be visible to the public.',
    'PENDING_APPROVAL',
    'SEED DRAFT SOURCE NOTE',
    'SEED DRAFT VERIFICATION NOTE'
)
on conflict (id) do nothing;
