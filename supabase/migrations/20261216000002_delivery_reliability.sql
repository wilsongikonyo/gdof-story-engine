-- =========================================================
-- GDOF STORY ENGINE: Stage 1
-- Website delivery reliability.
--
-- * next_attempt_at: retries wait (backoff is set by the Worker).
-- * locked_at: jobs stuck in SENDING are reclaimed after 15 minutes.
-- * DEAD: deliveries that keep failing stop retrying.
-- * claim_website_deliveries(): claims only rows for active, non-revoked
--   integrations, so dead integrations can no longer starve the queue.
--   Rows are locked with SKIP LOCKED, so two runs never claim the same row.
-- Rollback: supabase/rollback/20261216000002_down.sql
-- =========================================================

-- 1. NEW COLUMNS AND STATUS
alter table public.website_delivery_queue
    add column if not exists next_attempt_at timestamptz not null default now(),
    add column if not exists locked_at timestamptz;

alter table public.website_delivery_queue
    drop constraint if exists website_delivery_queue_delivery_status_check;

alter table public.website_delivery_queue
    add constraint website_delivery_queue_delivery_status_check
    check (delivery_status in ('PENDING','SENDING','DELIVERED','FAILED','DEAD'));

create index if not exists website_delivery_due_idx
    on public.website_delivery_queue (next_attempt_at)
    where delivery_status in ('PENDING','FAILED');

-- 2. CLAIM FUNCTION (Worker / service role only)
create or replace function public.claim_website_deliveries(
    p_limit integer default 10,
    p_max_attempts integer default 8
)
returns table (
    id uuid,
    story_id uuid,
    integration_id uuid,
    payload jsonb,
    attempt_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 25);
    v_max integer := greatest(coalesce(p_max_attempts, 8), 1);
begin
    -- (a) Reclaim jobs stuck in SENDING.
    update public.website_delivery_queue q
       set delivery_status = 'FAILED',
           locked_at = null,
           last_error = coalesce(q.last_error, 'Delivery interrupted; reclaimed after timeout.')
     where q.delivery_status = 'SENDING'
       and (q.locked_at is null or q.locked_at < now() - interval '15 minutes');

    -- (b) Stop retrying deliveries that have used every attempt.
    update public.website_delivery_queue q
       set delivery_status = 'DEAD'
     where q.delivery_status = 'FAILED'
       and q.attempt_count >= v_max;

    -- (c) + (d) Claim due rows for active integrations only.
    return query
    with due as (
        select q.id
          from public.website_delivery_queue q
          join public.website_integrations wi on wi.id = q.integration_id
         where q.delivery_status in ('PENDING', 'FAILED')
           and q.next_attempt_at <= now()
           and q.attempt_count < v_max
           and wi.is_active = true
           and wi.revoked_at is null
         order by q.next_attempt_at, q.created_at
         limit v_limit
         for update of q skip locked
    )
    update public.website_delivery_queue q
       set delivery_status = 'SENDING',
           locked_at = now(),
           attempt_count = q.attempt_count + 1,
           last_error = null
      from due
     where q.id = due.id
    returning q.id, q.story_id, q.integration_id, q.payload, q.attempt_count;
end;
$$;

revoke execute on function public.claim_website_deliveries(integer, integer) from public, anon, authenticated;
grant execute on function public.claim_website_deliveries(integer, integer) to service_role;
