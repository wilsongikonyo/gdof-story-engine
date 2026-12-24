-- GDOF Story Engine: production pre-release check. READ-ONLY.
-- Paste the whole file into Supabase Dashboard -> SQL Editor -> Run.
-- It changes nothing and shows no keys, URLs, notes or story text: only
-- yes/no answers and counts. Copy the result table back to the release notes.
-- Lookups on tables that may not exist run through query_to_xml(), so a
-- missing table gives "(table missing)" instead of an error.
select * from (values
    (1, 'Migration history table exists (CLI was used before)',
        case when to_regclass('supabase_migrations.schema_migrations') is not null then 'yes' else 'no' end),
    (2, 'Migrations recorded in history',
        case when to_regclass('supabase_migrations.schema_migrations') is null then '(none)'
             else coalesce((xpath('/row/v/text()', query_to_xml(
                  $q$select string_agg(version, ', ' order by version) as v from supabase_migrations.schema_migrations$q$, false, true, '')))[1]::text, '(none)') end),
    (3, 'Base tables exist (stories, story_delivery_queue)',
        case when to_regclass('public.stories') is not null and to_regclass('public.story_delivery_queue') is not null then 'yes' else 'NO - stop and ask' end),
    (4, 'Partner API tables exist (api_keys, partner_webhooks)',
        case when to_regclass('public.api_keys') is not null and to_regclass('public.partner_webhooks') is not null then 'yes' else 'no' end),
    (5, 'Website integration tables exist',
        case when to_regclass('public.website_integrations') is not null and to_regclass('public.website_delivery_queue') is not null then 'yes' else 'no' end),
    (6, 'Stage 1 already applied (stories.source_notes)',
        case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stories' and column_name = 'source_notes') then 'yes' else 'no' end),
    (7, 'Stage 2 already applied (story_reviews)',
        case when to_regclass('public.story_reviews') is not null then 'yes' else 'no' end),
    (8, 'Stage 3 already applied (story_media)',
        case when to_regclass('public.story_media') is not null then 'yes' else 'no' end),
    (9, 'Stage 4 already applied (admin_audit_log)',
        case when to_regclass('public.admin_audit_log') is not null then 'yes' else 'no' end),
    (10, 'Stage 5 already applied (stories.consent_confirmed)',
        case when exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stories' and column_name = 'consent_confirmed') then 'yes' else 'no' end),
    (11, 'Stories by status',
        case when to_regclass('public.stories') is null then '(table missing)'
             else coalesce((xpath('/row/v/text()', query_to_xml(
                  $q$select string_agg(status || ': ' || n, ', ' order by status) as v from (select status, count(*) n from public.stories group by status) x$q$, false, true, '')))[1]::text, '(none)') end),
    (12, 'Active partner websites',
        case when to_regclass('public.website_integrations') is null then '(table missing)'
             else (xpath('/row/v/text()', query_to_xml(
                  $q$select count(*) as v from public.website_integrations where is_active and revoked_at is null$q$, false, true, '')))[1]::text end),
    (13, 'Website deliveries by status',
        case when to_regclass('public.website_delivery_queue') is null then '(table missing)'
             else coalesce((xpath('/row/v/text()', query_to_xml(
                  $q$select string_agg(delivery_status || ': ' || n, ', ' order by delivery_status) as v from (select delivery_status, count(*) n from public.website_delivery_queue group by delivery_status) x$q$, false, true, '')))[1]::text, '(none)') end),
    (14, 'Active partner API keys',
        case when to_regclass('public.api_keys') is null then '(table missing)'
             else (xpath('/row/v/text()', query_to_xml(
                  $q$select count(*) as v from public.api_keys where revoked_at is null$q$, false, true, '')))[1]::text end),
    (15, 'Partner webhooks registered (deprecated feature)',
        case when to_regclass('public.partner_webhooks') is null then '(table missing)'
             else (xpath('/row/v/text()', query_to_xml(
                  $q$select count(*) as v from public.partner_webhooks$q$, false, true, '')))[1]::text end),
    (16, 'User accounts by role',
        case when to_regclass('public.profiles') is null then '(table missing)'
             else coalesce((xpath('/row/v/text()', query_to_xml(
                  $q$select string_agg(role || ': ' || n, ', ' order by role) as v from (select role, count(*) n from public.profiles group by role) x$q$, false, true, '')))[1]::text, '(none)') end),
    (17, 'At least one admin account exists',
        case when to_regclass('public.profiles') is null then '(table missing)'
             when (xpath('/row/v/text()', query_to_xml(
                  $q$select count(*) as v from public.profiles where role = 'admin'$q$, false, true, '')))[1]::text <> '0' then 'yes'
             else 'no - create one after the release (see checklist)' end),
    (18, 'Storage bucket story-media exists',
        case when exists (select 1 from storage.buckets where id = 'story-media') then 'yes' else 'no (the release creates it)' end),
    (19, 'Postgres version', current_setting('server_version'))
) as checks(step, check_name, result)
order by step;
