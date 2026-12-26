-- =====================================================================
-- GDOF STORY ENGINE: STAGING DEMONSTRATION CONTENT. NOT FOR PRODUCTION.
--
-- Target: staging project gdof-story-engine-staging (ijhqcezyjdqovplzqaiz)
-- only. Run it explicitly, after approval, with:
--   npx supabase db query --remote=ijhqcezyjdqovplzqaiz --yes -f supabase/staging/demo-content.sql
--
-- * This file is NOT a seed file: it is outside the seed paths in
--   supabase/config.jsonc, so `db reset`, `db push` and `--include-seed`
--   never load it. Nothing in the repository runs it.
-- * It refuses to run (and changes nothing) if the database already holds
--   any story that is not one of the records below, or any user account.
--   Production has both, so it stops there.
-- * Everything runs as one statement: all records are added, or none.
-- * The five public stories are fictional illustrations that say so in
--   their title, summary and first chapter. They describe no real people,
--   events, figures, partners or GDOF activities.
-- * To remove all nine records: supabase/staging/remove-demo-content.sql
-- =====================================================================
do $demo$
declare
    v_ids uuid[] := array[
        'de000000-0000-4000-8000-000000000001', 'de000000-0000-4000-8000-000000000002',
        'de000000-0000-4000-8000-000000000003', 'de000000-0000-4000-8000-000000000004',
        'de000000-0000-4000-8000-000000000005', 'de000000-0000-4000-8000-000000000011',
        'de000000-0000-4000-8000-000000000012', 'de000000-0000-4000-8000-000000000013',
        'de000000-0000-4000-8000-000000000014'
    ]::uuid[];
    v_notice constant text := 'DEMONSTRATION CONTENT: This is a fictional, illustrative story created to test the GDOF Story Engine website. It does not describe real people, real events or a verified GDOF activity. On the live website, this space will hold real stories that have been verified and approved, with consent from the people involved.';
begin
    -- SAFETY GUARDS ---------------------------------------------------------
    if exists (select 1 from public.stories where id <> all (v_ids)) then
        raise exception 'STOPPED: this database already contains stories that are not demonstration records. This file is only for the empty staging project. Nothing was changed.';
    end if;
    if exists (select 1 from auth.users) then
        raise exception 'STOPPED: this database has user accounts. This file is only for the empty staging project. Nothing was changed.';
    end if;

    -- FIVE PUBLIC DEMONSTRATION STORIES ---------------------------------------
    insert into public.stories (
        id, category_slug, generation_mode, title, summary, full_story, status,
        is_featured, featured_at, published_at,
        source_notes, verification_notes, consent_notes
    ) values
    (
        'de000000-0000-4000-8000-000000000001', 'education-bursaries', 'manual',
        'Demonstration: A Bursary That Keeps a Student in School',
        'Demonstration content (fictional example, not a verified GDOF activity). An illustrative story of how a bursary can help a promising student stay in secondary school when school fees are out of reach.',
        v_notice || E'\n\n' ||
        $t$In this illustrative scenario, a student who has worked hard through the first years of secondary school faces the start of a new term with fees the family cannot pay. Without help, leaving school to look for casual work seems like the only option.$t$ || E'\n\n' ||
        $t$A bursary covers tuition and essential learning materials, so the student can return to class. The family no longer has to choose between school fees and everyday household needs.$t$ || E'\n\n' ||
        $t$Real stories like this one show how education support can open the way to further study and work. They will appear here once they have been verified and approved.$t$,
        'PUBLISHED', true, now(), now() - interval '1 day',
        'DEMO INTERNAL SOURCE NOTE: must never be public',
        'DEMO INTERNAL VERIFICATION NOTE: must never be public',
        'DEMO INTERNAL CONSENT NOTE: fictional story, no real people; must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000002', 'youth-entrepreneurship', 'manual',
        'Demonstration: From Business Idea to First Customers',
        'Demonstration content (fictional example, not a verified GDOF activity). An illustrative story of how mentorship and a simple business plan can help a young person turn a skill into a small enterprise.',
        v_notice || E'\n\n' ||
        $t$In this illustrative scenario, a young person with a practical skill, repairing mobile phones, wants to earn a living but does not know where to begin. Friends and neighbours already bring their phones for help, but there is no plan, no record keeping and no steady income.$t$ || E'\n\n' ||
        $t$Through mentorship sessions, the young entrepreneur learns to write a simple business plan, set fair prices and keep track of money coming in and going out. A mentor helps them think through risks and plan the first steps.$t$ || E'\n\n' ||
        $t$With a clear plan, the small repair business begins to serve its first regular customers. Real youth enterprise stories will appear here once they have been verified and approved.$t$,
        'PUBLISHED', false, null, now() - interval '2 days',
        'DEMO INTERNAL SOURCE NOTE: must never be public',
        'DEMO INTERNAL VERIFICATION NOTE: must never be public',
        'DEMO INTERNAL CONSENT NOTE: fictional story, no real people; must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000003', 'food-security-family-support', 'manual',
        'Demonstration: A Community Kitchen Garden Takes Root',
        'Demonstration content (fictional example, not a verified GDOF activity). An illustrative story of how a shared kitchen garden can improve household nutrition and bring neighbours together.',
        v_notice || E'\n\n' ||
        $t$In this illustrative scenario, several families in a small community struggle to put enough fresh vegetables on the table, especially in the weeks before harvest when food prices rise.$t$ || E'\n\n' ||
        $t$Neighbours agree to share a plot of land for a community kitchen garden. They learn simple techniques for preparing soil, saving seeds and watering efficiently, and they share the work and the harvest.$t$ || E'\n\n' ||
        $t$Over time, the garden becomes a meeting place as well as a source of food. Real food security stories will appear here once they have been verified and approved.$t$,
        'PUBLISHED', false, null, now() - interval '3 days',
        'DEMO INTERNAL SOURCE NOTE: must never be public',
        'DEMO INTERNAL VERIFICATION NOTE: must never be public',
        'DEMO INTERNAL CONSENT NOTE: fictional story, no real people; must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000004', 'animal-rescue-welfare', 'manual',
        'Demonstration: A Rescued Dog''s Road to Recovery',
        'Demonstration content (fictional example, not a verified GDOF activity). An illustrative story of how rescue, veterinary care and adoption can give an abandoned animal a second chance.',
        v_notice || E'\n\n' ||
        $t$In this illustrative scenario, an injured and underweight dog is found wandering near a busy market. Local volunteers notice that the dog is limping and cannot find food on its own.$t$ || E'\n\n' ||
        $t$The dog is taken to a veterinary clinic for treatment and then cared for at a temporary shelter, where it regains its strength and learns to trust people again.$t$ || E'\n\n' ||
        $t$Once healthy, the dog is ready for adoption by a caring family. Real animal welfare stories will appear here once they have been verified and approved.$t$,
        'PUBLISHED', false, null, now() - interval '4 days',
        'DEMO INTERNAL SOURCE NOTE: must never be public',
        'DEMO INTERNAL VERIFICATION NOTE: must never be public',
        'DEMO INTERNAL CONSENT NOTE: fictional story, no real people; must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000005', 'emergency-relief', 'manual',
        'Demonstration: Responding When Floods Reach a Village',
        'Demonstration content (fictional example, not a verified GDOF activity). An illustrative story of how emergency relief, from clean water to temporary shelter, helps families through the first days after a flood.',
        v_notice || E'\n\n' ||
        $t$In this illustrative scenario, heavy rains cause a river to overflow, and flood water reaches homes in a low-lying village. Families have to leave quickly, and many lose food stores and household items.$t$ || E'\n\n' ||
        $t$In the first days, the most urgent needs are clean water, emergency shelter and basic relief kits with food and hygiene items. Coordinated relief helps families get through this difficult period safely.$t$ || E'\n\n' ||
        $t$As the water recedes, attention turns to recovery and to preparing for future floods. Real emergency relief stories will appear here once they have been verified and approved.$t$,
        'PUBLISHED', false, null, now() - interval '5 days',
        'DEMO INTERNAL SOURCE NOTE: must never be public',
        'DEMO INTERNAL VERIFICATION NOTE: must never be public',
        'DEMO INTERNAL CONSENT NOTE: fictional story, no real people; must never be public'
    )
    on conflict (id) do nothing;

    -- CHAPTERS OF THE PUBLIC STORIES ----------------------------------------
    insert into public.story_chapters (story_id, position, heading, body) values
    ('de000000-0000-4000-8000-000000000001', 1, 'About this story', v_notice),
    ('de000000-0000-4000-8000-000000000001', 2, 'When school fees fall due',
        $t$In this illustrative scenario, a student who has worked hard through the first years of secondary school faces the start of a new term with fees the family cannot pay. Without help, leaving school to look for casual work seems like the only option.$t$),
    ('de000000-0000-4000-8000-000000000001', 3, 'How a bursary helps',
        $t$A bursary covers tuition and essential learning materials, so the student can return to class. The family no longer has to choose between school fees and everyday household needs.$t$),
    ('de000000-0000-4000-8000-000000000001', 4, 'Looking ahead',
        $t$Real stories like this one show how education support can open the way to further study and work. They will appear here once they have been verified and approved.$t$),

    ('de000000-0000-4000-8000-000000000002', 1, 'About this story', v_notice),
    ('de000000-0000-4000-8000-000000000002', 2, 'A skill without a plan',
        $t$In this illustrative scenario, a young person with a practical skill, repairing mobile phones, wants to earn a living but does not know where to begin. Friends and neighbours already bring their phones for help, but there is no plan, no record keeping and no steady income.$t$),
    ('de000000-0000-4000-8000-000000000002', 3, 'Learning through mentorship',
        $t$Through mentorship sessions, the young entrepreneur learns to write a simple business plan, set fair prices and keep track of money coming in and going out. A mentor helps them think through risks and plan the first steps.$t$),
    ('de000000-0000-4000-8000-000000000002', 4, 'The first customers',
        $t$With a clear plan, the small repair business begins to serve its first regular customers. Real youth enterprise stories will appear here once they have been verified and approved.$t$),

    ('de000000-0000-4000-8000-000000000003', 1, 'About this story', v_notice),
    ('de000000-0000-4000-8000-000000000003', 2, 'The hungry weeks before harvest',
        $t$In this illustrative scenario, several families in a small community struggle to put enough fresh vegetables on the table, especially in the weeks before harvest when food prices rise.$t$),
    ('de000000-0000-4000-8000-000000000003', 3, 'Planting together',
        $t$Neighbours agree to share a plot of land for a community kitchen garden. They learn simple techniques for preparing soil, saving seeds and watering efficiently, and they share the work and the harvest.$t$),
    ('de000000-0000-4000-8000-000000000003', 4, 'More than a garden',
        $t$Over time, the garden becomes a meeting place as well as a source of food. Real food security stories will appear here once they have been verified and approved.$t$),

    ('de000000-0000-4000-8000-000000000004', 1, 'About this story', v_notice),
    ('de000000-0000-4000-8000-000000000004', 2, 'Found near the market',
        $t$In this illustrative scenario, an injured and underweight dog is found wandering near a busy market. Local volunteers notice that the dog is limping and cannot find food on its own.$t$),
    ('de000000-0000-4000-8000-000000000004', 3, 'Treatment and care',
        $t$The dog is taken to a veterinary clinic for treatment and then cared for at a temporary shelter, where it regains its strength and learns to trust people again.$t$),
    ('de000000-0000-4000-8000-000000000004', 4, 'A new home',
        $t$Once healthy, the dog is ready for adoption by a caring family. Real animal welfare stories will appear here once they have been verified and approved.$t$),

    ('de000000-0000-4000-8000-000000000005', 1, 'About this story', v_notice),
    ('de000000-0000-4000-8000-000000000005', 2, 'When the river overflows',
        $t$In this illustrative scenario, heavy rains cause a river to overflow, and flood water reaches homes in a low-lying village. Families have to leave quickly, and many lose food stores and household items.$t$),
    ('de000000-0000-4000-8000-000000000005', 3, 'The first days',
        $t$In the first days, the most urgent needs are clean water, emergency shelter and basic relief kits with food and hygiene items. Coordinated relief helps families get through this difficult period safely.$t$),
    ('de000000-0000-4000-8000-000000000005', 4, 'Towards recovery',
        $t$As the water recedes, attention turns to recovery and to preparing for future floods. Real emergency relief stories will appear here once they have been verified and approved.$t$)
    on conflict (story_id, position) do nothing;

    -- FOUR HIDDEN SECURITY-TEST RECORDS (never public) -------------------------
    -- They share categories and search words with the public stories, so a leak
    -- would show up in search, category filters or related stories.
    insert into public.stories (
        id, category_slug, generation_mode, title, summary, full_story, status, publish_at,
        source_notes, verification_notes, consent_notes
    ) values
    (
        'de000000-0000-4000-8000-000000000011', 'education-bursaries', 'editor',
        'Security test record: DRAFT bursary story (must never be public)',
        'Hidden security test record. It contains the words bursary and school fees so that a search leak would be visible.',
        'Security test record. If you can read this on the public website, report it immediately.',
        'DRAFT', null,
        'SECURITY TEST SOURCE NOTE: must never be public',
        'SECURITY TEST VERIFICATION NOTE: must never be public',
        'SECURITY TEST CONSENT NOTE: must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000012', 'youth-entrepreneurship', 'manual',
        'Security test record: PENDING APPROVAL mentorship story (must never be public)',
        'Hidden security test record. It contains the words mentorship and business plan so that a search leak would be visible.',
        'Security test record. If you can read this on the public website, report it immediately.',
        'PENDING_APPROVAL', null,
        'SECURITY TEST SOURCE NOTE: must never be public',
        'SECURITY TEST VERIFICATION NOTE: must never be public',
        'SECURITY TEST CONSENT NOTE: must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000013', 'emergency-relief', 'manual',
        'Security test record: APPROVED but unpublished flood story (must never be public)',
        'Hidden security test record. It contains the words flood and clean water so that a search leak would be visible.',
        'Security test record. If you can read this on the public website, report it immediately.',
        'APPROVED', null,
        'SECURITY TEST SOURCE NOTE: must never be public',
        'SECURITY TEST VERIFICATION NOTE: must never be public',
        'SECURITY TEST CONSENT NOTE: must never be public'
    ),
    (
        'de000000-0000-4000-8000-000000000014', 'animal-rescue-welfare', 'manual',
        'Security test record: REJECTED veterinary story (must never be public)',
        'Hidden security test record. It contains the words veterinary and adoption so that a search leak would be visible.',
        'Security test record. If you can read this on the public website, report it immediately.',
        'REJECTED', null,
        'SECURITY TEST SOURCE NOTE: must never be public',
        'SECURITY TEST VERIFICATION NOTE: must never be public',
        'SECURITY TEST CONSENT NOTE: must never be public'
    )
    on conflict (id) do nothing;

    -- A chapter on the APPROVED (unpublished) record: it must never be returned
    -- by the public chapter function.
    insert into public.story_chapters (story_id, position, heading, body) values
    ('de000000-0000-4000-8000-000000000013', 1, 'Hidden chapter (security test)',
        'Security test chapter. If you can read this on the public website, report it immediately.')
    on conflict (story_id, position) do nothing;

    raise notice 'Demonstration content ready: 5 public stories (1 featured), 4 hidden security-test records.';
end;
$demo$;
