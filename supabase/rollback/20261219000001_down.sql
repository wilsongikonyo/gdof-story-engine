-- =========================================================
-- ROLLBACK for supabase/migrations/20261219000001_integrations_security.sql
--
-- AUDIT HISTORY IS PRESERVED, NEVER DROPPED.
-- admin_audit_log (with its rows, indexes, sequence and append-only
-- triggers) is moved into the private schema `audit_archive` and renamed
-- with a UTC timestamp, e.g. audit_archive.admin_audit_log_20261220_101500.
-- The API cannot reach that schema (only `public` is exposed) and API roles
-- have no privileges on it. Repeated rollbacks create separate archives.
-- A NOTICE reports the archive name and row count.
--
-- partner_webhooks becomes writable again (its rows were never changed).
--
-- Order: roll back the Stage 4 Worker and frontend first, then run
-- supabase/rollback/20261220000001_down.sql (if that migration was applied),
-- then this script, before any Stage 3, 2 or 1 rollback script.
-- This file is not in migrations/, so it never runs automatically.
--
-- To read archived history later (as the database owner):
--   select * from audit_archive.admin_audit_log_<timestamp> order by id;
-- =========================================================

begin;

do $$
begin
    if to_regprocedure('public.admin_create_api_key(text, text, text, jsonb)') is not null then
        raise exception 'Run supabase/rollback/20261220000001_down.sql first (the Stage 4 review fixes are still applied).';
    end if;
end;
$$;

-- 2. Audit log: archive (never drop)
create schema if not exists audit_archive;
revoke all on schema audit_archive from public, anon, authenticated, service_role;

do $$
declare
    v_suffix text := to_char(clock_timestamp() at time zone 'UTC', 'YYYYMMDD"_"HH24MISSMS');
    v_rows bigint;
    v_seq text;
begin
    if to_regclass('public.admin_audit_log') is null then
        raise notice 'public.admin_audit_log does not exist; nothing to archive.';
        return;
    end if;
    select count(*) into v_rows from public.admin_audit_log;
    v_seq := pg_get_serial_sequence('public.admin_audit_log', 'id');

    drop policy if exists "Admins read audit log" on public.admin_audit_log;
    revoke all on public.admin_audit_log from anon, authenticated, service_role;

    -- Unique names first, so later archives never collide inside audit_archive.
    execute format('alter index public.admin_audit_log_pkey rename to %I', 'admin_audit_log_pkey_' || v_suffix);
    execute format('alter index if exists public.admin_audit_log_created_idx rename to %I', 'admin_audit_log_created_idx_' || v_suffix);
    if v_seq is not null then
        execute format('alter sequence %s rename to %I', v_seq, 'admin_audit_log_id_seq_' || v_suffix);
    end if;
    execute format('alter function public.admin_audit_log_append_only() rename to %I', 'admin_audit_log_append_only_' || v_suffix);
    execute format('alter function public.%I() set schema audit_archive', 'admin_audit_log_append_only_' || v_suffix);
    execute format('alter table public.admin_audit_log rename to %I', 'admin_audit_log_' || v_suffix);
    -- Moves the table with its indexes, owned sequence, constraints and triggers.
    execute format('alter table public.%I set schema audit_archive', 'admin_audit_log_' || v_suffix);

    raise notice 'Audit history preserved: % row(s) archived as audit_archive.admin_audit_log_%. Nothing was deleted.', v_rows, v_suffix;
end;
$$;

-- 1. Partner webhooks: writable again
comment on table public.partner_webhooks is null;
drop trigger if exists partner_webhooks_no_truncate on public.partner_webhooks;
drop trigger if exists partner_webhooks_no_writes on public.partner_webhooks;
drop function if exists public.partner_webhooks_read_only();

commit;
