-- =========================================================
-- GDOF STORY ENGINE: Stage 4
-- Integrations and security.
--
-- * partner_webhooks is DEPRECATED and becomes read-only. Nothing was ever
--   delivered to these URLs; website integrations replace them. Existing
--   rows are kept untouched. Drop the table in a later stage once
--   production is confirmed empty or exported.
-- * admin_audit_log records partner key and integration changes made
--   through the Worker. It is append-only and readable by admins only.
-- * No changes to stories, payloads, Auth settings or secrets.
-- Rollback: supabase/rollback/20261219000001_down.sql
-- =========================================================

-- 1. PARTNER WEBHOOKS: read-only for every role
create or replace function public.partner_webhooks_read_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    raise exception 'partner_webhooks is deprecated and read-only (% refused). Use website integrations instead.', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists partner_webhooks_no_writes on public.partner_webhooks;
create trigger partner_webhooks_no_writes
before insert or update or delete on public.partner_webhooks
for each row execute function public.partner_webhooks_read_only();

drop trigger if exists partner_webhooks_no_truncate on public.partner_webhooks;
create trigger partner_webhooks_no_truncate
before truncate on public.partner_webhooks
for each statement execute function public.partner_webhooks_read_only();

comment on table public.partner_webhooks is
    'DEPRECATED (Stage 4): read-only. Never used for delivery. Replaced by website_integrations. Drop after export.';

-- 2. ADMIN AUDIT LOG (append-only)
create table if not exists public.admin_audit_log (
    id bigint generated always as identity primary key,
    -- 'admin_secret' for the shared secret, otherwise the admin's user id.
    actor_type text not null check (actor_type in ('admin_user', 'admin_secret')),
    actor_id uuid,
    actor_email text,
    action text not null check (action in (
        'create_key', 'revoke_key',
        'create_integration', 'revoke_integration',
        'add_webhook_refused'
    )),
    target_id text,
    detail jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists admin_audit_log_created_idx on public.admin_audit_log (created_at desc);

create or replace function public.admin_audit_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
    raise exception 'admin_audit_log is append-only: % is not allowed', tg_op
        using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists admin_audit_log_no_update_delete on public.admin_audit_log;
create trigger admin_audit_log_no_update_delete
before update or delete on public.admin_audit_log
for each row execute function public.admin_audit_log_append_only();

drop trigger if exists admin_audit_log_no_truncate on public.admin_audit_log;
create trigger admin_audit_log_no_truncate
before truncate on public.admin_audit_log
for each statement execute function public.admin_audit_log_append_only();

alter table public.admin_audit_log enable row level security;

drop policy if exists "Admins read audit log" on public.admin_audit_log;
create policy "Admins read audit log"
on public.admin_audit_log
for select
to authenticated
using (public.is_story_admin());

-- The Worker (service role) may only INSERT and SELECT. Admins may only read.
revoke all on public.admin_audit_log from anon, authenticated, service_role;
grant select on public.admin_audit_log to authenticated;
grant select, insert on public.admin_audit_log to service_role;

revoke execute on function public.partner_webhooks_read_only() from public, anon, authenticated;
revoke execute on function public.admin_audit_log_append_only() from public, anon, authenticated;
