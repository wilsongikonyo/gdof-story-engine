-- Delivery event format per website (20261224000001). LOCAL only; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(10);

select has_column('public', 'website_integrations', 'event_format', 'integrations have an event format');
select is((select column_default from information_schema.columns
            where table_schema = 'public' and table_name = 'website_integrations' and column_name = 'event_format'),
          '''v2''::text', 'websites registered after the release default to v2');

insert into public.website_integrations (id, site_name, endpoint_url, api_key_hash, api_key_prefix, api_key_encrypted)
values ('aaaaaaaa-0000-4000-8000-00000000000a', 'Compat test', 'https://partner.example.org/ingest', 'hash-compat-test', 'gdof_site_test', 'x');
select is((select event_format from public.website_integrations where id = 'aaaaaaaa-0000-4000-8000-00000000000a'), 'v2', 'a new website gets v2');

select throws_ok($$ update public.website_integrations set event_format = 'v3' where id = 'aaaaaaaa-0000-4000-8000-00000000000a' $$,
    '23514', null, 'only legacy and v2 are allowed');

-- Only the service role may switch, and every change is audited.
set local role authenticated;
select throws_ok($$ select public.admin_set_integration_format('aaaaaaaa-0000-4000-8000-00000000000a', 'legacy', '{"actor_type":"admin_secret"}') $$,
    '42501', null, 'signed-in users cannot call the admin function');
reset role;
set local role service_role;
select is((public.admin_set_integration_format('aaaaaaaa-0000-4000-8000-00000000000a', 'legacy', '{"actor_type":"admin_secret"}') ->> 'changed')::boolean,
    true, 'the Worker can switch a website to legacy');
select throws_ok($$ select public.admin_set_integration_format('aaaaaaaa-0000-4000-8000-00000000000a', 'v9', '{"actor_type":"admin_secret"}') $$,
    'PT400', null, 'unknown formats are refused');
select throws_ok($$ select public.admin_set_integration_format('bbbbbbbb-0000-4000-8000-00000000000b', 'v2', '{"actor_type":"admin_secret"}') $$,
    'PT404', null, 'unknown websites are refused');
reset role;
select is((select count(*)::int from public.admin_audit_log
            where action = 'set_integration_format' and target_id = 'aaaaaaaa-0000-4000-8000-00000000000a'
              and detail ->> 'to' = 'legacy'), 1, 'the switch is in the audit log');

-- SKIPPED is a valid final delivery status.
insert into public.stories (id, category_slug, title, summary, full_story, status)
values ('aaaaaaaa-0000-4000-8000-0000000000c1', 'emergency-relief', 'Compat story', 'S', 'B', 'APPROVED');
select lives_ok($$ insert into public.website_delivery_queue (story_id, integration_id, payload, event_type, delivery_status)
    values ('aaaaaaaa-0000-4000-8000-0000000000c1', 'aaaaaaaa-0000-4000-8000-00000000000a', '{}', 'story.unpublished', 'SKIPPED') $$,
    'SKIPPED queue rows are accepted');

select * from finish();
rollback;
