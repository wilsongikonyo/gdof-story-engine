-- =========================================================
-- ROLLBACK for supabase/migrations/20261216000002_delivery_reliability.sql
--
-- Run BEFORE supabase/rollback/20261216000001_down.sql.
-- DEAD and SENDING rows become FAILED (the original code retries FAILED
-- rows). Retry timing (next_attempt_at) and lock times are discarded.
-- This file is not in migrations/, so it never runs automatically.
-- Deploy the previous Worker code first: the new Worker calls
-- claim_website_deliveries(), which this script removes.
-- =========================================================

begin;

drop function if exists public.claim_website_deliveries(integer, integer);

drop index if exists public.website_delivery_due_idx;

update public.website_delivery_queue
   set delivery_status = 'FAILED'
 where delivery_status in ('DEAD', 'SENDING');

alter table public.website_delivery_queue
    drop constraint if exists website_delivery_queue_delivery_status_check;

alter table public.website_delivery_queue
    add constraint website_delivery_queue_delivery_status_check
    check (delivery_status in ('PENDING','SENDING','DELIVERED','FAILED'));

alter table public.website_delivery_queue
    drop column if exists next_attempt_at,
    drop column if exists locked_at;

commit;
