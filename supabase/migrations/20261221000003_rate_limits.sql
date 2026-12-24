-- =========================================================
-- GDOF STORY ENGINE: Stage 5
-- Fixed-window rate limiting for Worker routes.
--
-- The Worker calls rate_limit_hit(key, limit, window) before expensive or
-- public work (partner story API, public media cache misses, AI calls,
-- uploads, story generation). Keys are hashes chosen by the Worker (for
-- example sha256 of an API key or client IP), never raw secrets or IPs.
-- Rows are counters, not history: old windows are deleted automatically.
-- Rollback: supabase/rollback/20261221000003_down.sql
-- =========================================================

create table if not exists public.rate_limit_counters (
    bucket text not null,
    window_start timestamptz not null,
    hits integer not null default 0,
    primary key (bucket, window_start)
);

alter table public.rate_limit_counters enable row level security;
revoke all on public.rate_limit_counters from anon, authenticated, service_role;

-- Counts one hit and returns true while the caller is within the limit.
create or replace function public.rate_limit_hit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_window integer := least(greatest(coalesce(p_window_seconds, 60), 1), 86400);
    v_start timestamptz := to_timestamp(floor(extract(epoch from now()) / v_window) * v_window);
    v_hits integer;
begin
    if p_bucket is null or length(p_bucket) > 200 or p_bucket !~ '^[a-z_]+:[0-9a-f]{16,64}$' then
        raise exception 'Invalid rate limit bucket.' using errcode = 'PT400';
    end if;
    insert into public.rate_limit_counters (bucket, window_start, hits)
    values (p_bucket, v_start, 1)
    on conflict (bucket, window_start) do update set hits = public.rate_limit_counters.hits + 1
    returning hits into v_hits;

    -- Housekeeping: a small share of calls clears windows older than a day.
    if random() < 0.01 then
        delete from public.rate_limit_counters where window_start < now() - interval '1 day';
    end if;
    return v_hits <= greatest(coalesce(p_limit, 1), 1);
end;
$$;

revoke execute on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_limit_hit(text, integer, integer) to service_role;
