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

-- Stage 2 workflow states.
insert into public.stories (
    id, category_slug, generation_mode, title, summary, full_story,
    status, source_notes, verification_notes
) values
(
    '00000000-0000-4000-8000-000000000003',
    'youth-entrepreneurship',
    'manual',
    'Seed: approved story awaiting publication',
    'A locally seeded approved story.',
    'This approved story is test data.',
    'APPROVED',
    'SEED APPROVED SOURCE NOTE',
    'SEED APPROVED VERIFICATION NOTE'
),
(
    '00000000-0000-4000-8000-000000000004',
    'animal-rescue-welfare',
    'ai',
    'Seed: rejected story',
    'A locally seeded rejected story.',
    'This rejected story is test data.',
    'REJECTED',
    'SEED REJECTED SOURCE NOTE',
    'SEED REJECTED VERIFICATION NOTE'
)
on conflict (id) do nothing;

-- Review history for the seeded states (seed rows have no actor).
-- Guarded so the seed still loads if the Stage 2 migration is not present.
do $$
begin
    if to_regclass('public.story_reviews') is not null then
        insert into public.story_reviews (story_id, action, from_status, to_status, comment)
        values
            ('00000000-0000-4000-8000-000000000003', 'approve', 'PENDING_APPROVAL', 'APPROVED', 'Seed approval'),
            ('00000000-0000-4000-8000-000000000004', 'reject', 'PENDING_APPROVAL', 'REJECTED', 'Seed rejection: needs sources');
    end if;
end;
$$;
