-- =========================================================
-- ROLLBACK for supabase/migrations/20261219000001_integrations_security.sql
--
-- !! WARNING: this DROPS admin_audit_log. All audit history is permanently
-- !! deleted. Export it first if you need it.
--
-- partner_webhooks becomes writable again (its rows were never changed).
-- Roll back the Stage 4 Worker and frontend first.
-- Run this BEFORE any Stage 3, 2 or 1 rollback script.
-- This file is not in migrations/, so it never runs automatically.
-- =========================================================

begin;

-- 2. Audit log (DESTROYS DATA). DROP TABLE is not blocked by the
--    append-only row/truncate triggers.
drop table if exists public.admin_audit_log;
drop function if exists public.admin_audit_log_append_only();

-- 1. Partner webhooks: writable again
comment on table public.partner_webhooks is null;
drop trigger if exists partner_webhooks_no_truncate on public.partner_webhooks;
drop trigger if exists partner_webhooks_no_writes on public.partner_webhooks;
drop function if exists public.partner_webhooks_read_only();

commit;
