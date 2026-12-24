-- Access rules from Stages 1-4 that must keep holding. LOCAL only; rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set search_path = public, extensions;

select plan(14);

-- Anonymous visitors
set local role anon;
select throws_ok($$ select * from public.stories $$, '42501', null, 'select * is refused (internal columns are not granted)');
select lives_ok($$ select id, title, is_featured, published_at from public.stories $$, 'public columns are readable');
select is((select count(*)::int from public.stories where status <> 'PUBLISHED'), 0, 'only PUBLISHED rows are visible');
select throws_ok($$ insert into public.stories (category_slug, title, full_story) values ('emergency-relief', 'x', 'y') $$, '42501', null, 'no direct inserts');
select throws_ok($$ select * from public.api_keys $$, '42501', null, 'api_keys is service-only');
select throws_ok($$ select * from public.website_delivery_queue $$, '42501', null, 'delivery queue is service-only');
select throws_ok($$ select * from public.rate_limit_counters $$, '42501', null, 'rate limit counters are service-only');
select throws_ok($$ select * from public.get_review_queue('PENDING_APPROVAL') $$, '42501', null, 'anon cannot open the review queue');
select throws_ok($$ select public.claim_website_deliveries(1, 1) $$, '42501', null, 'anon cannot claim deliveries');
select throws_ok($$ select public.rate_limit_hit('x:0123456789abcdef', 1, 60) $$, '42501', null, 'anon cannot touch rate limits');
select throws_ok($$ select public.create_story_draft('T', 'S', 'B', 'emergency-relief') $$, '42501', null, 'anon cannot create stories');
reset role;

-- Service role (the Worker) cannot bypass the append-only audit log.
set local role service_role;
select throws_ok($$ insert into public.admin_audit_log (actor_type, action) values ('admin_secret', 'create_key') $$, '42501', null, 'audit rows only through functions');
select throws_ok($$ select public.rate_limit_hit('Bad Bucket', 1, 60) $$, 'PT400', null, 'rate limit buckets are validated');
reset role;

select throws_ok($$ truncate public.media_reviews $$, '42501', null, 'media history is append-only');

select * from finish();
rollback;
