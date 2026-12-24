-- =========================================================
-- ROLLBACK for supabase/migrations/20261221000003_rate_limits.sql
-- rate_limit_counters holds short-lived counters only (no history), so it
-- is dropped. Roll back the Stage 5 Worker first. Never runs automatically.
-- =========================================================
begin;
drop function if exists public.rate_limit_hit(text, integer, integer);
drop table if exists public.rate_limit_counters;
commit;
