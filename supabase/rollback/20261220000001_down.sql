-- =========================================================
-- ROLLBACK for supabase/migrations/20261220000001_stage4_review.sql
--
-- Audit history is NEVER deleted by this script.
-- * If the audit log already holds rows with the new actions (role changes,
--   generation, deliveries), the wider action check is KEPT so those rows
--   stay valid; a NOTICE says so. Otherwise the Stage 4 check is restored.
-- * admin_secret_failures is dropped: it holds short-lived throttling
--   counters only (no history).
-- * anon / authenticated get back the Supabase default table privileges on
--   the service-only tables (row-level security still hides the rows).
--
-- Roll back the matching Worker and frontend first. Run this BEFORE
-- supabase/rollback/20261219000001_down.sql. Never runs automatically.
-- =========================================================

begin;

-- 6. set_user_role exactly as in Stage 2 (no audit row)
create or replace function public.set_user_role(p_user_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
    if auth.uid() is null or not public.is_story_admin() then
        raise exception 'Only admins can change user roles.' using errcode = 'insufficient_privilege';
    end if;
    if p_role is null or p_role not in ('researcher', 'editor', 'admin') then
        raise exception 'Unknown role: %', p_role using errcode = 'invalid_parameter_value';
    end if;

    -- The profiles_protect_last_admin trigger refuses demoting the last admin.
    update public.profiles set role = p_role where id = p_user_id;
    if not found then
        raise exception 'User not found.' using errcode = 'no_data_found';
    end if;
    return p_role;
end;
$$;

-- 7. Throttling (counters only)
drop function if exists public.admin_secret_failed(text);
drop function if exists public.admin_secret_allowed(text);
drop table if exists public.admin_secret_failures;

-- 2-5. Functions
drop function if exists public.admin_session_status();
drop function if exists public.admin_record_action(jsonb, text, text, jsonb);
drop function if exists public.admin_revoke_integration(uuid, jsonb);
drop function if exists public.admin_create_integration(text, text, text, text, text, jsonb);
drop function if exists public.admin_revoke_api_key(uuid, jsonb);
drop function if exists public.admin_create_api_key(text, text, text, jsonb);
drop function if exists public.admin_audit_insert(jsonb, text, text, jsonb);

-- 1. Audit log: the Stage 4 Worker inserts directly again
grant insert on public.admin_audit_log to service_role;

do $$
declare
    v_new bigint;
begin
    select count(*) into v_new from public.admin_audit_log
    where action not in ('create_key', 'revoke_key', 'create_integration', 'revoke_integration', 'add_webhook_refused');
    if v_new = 0 then
        alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
        alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
            'create_key', 'revoke_key',
            'create_integration', 'revoke_integration',
            'add_webhook_refused'
        ));
    else
        raise notice 'Kept the wider admin_audit_log action check: % audit row(s) use the newer actions and are preserved.', v_new;
    end if;
end;
$$;

-- 8. Supabase default privileges on the service-only tables, re-granted in
--    the original order (anon, authenticated, service_role) so the access
--    lists match Stage 4 exactly. service_role keeps ALL throughout this
--    transaction's outcome.
revoke all on table public.api_keys, public.website_integrations, public.website_delivery_queue,
    public.story_delivery_queue, public.partner_webhooks
from service_role;
grant all on table public.api_keys, public.website_integrations, public.website_delivery_queue,
    public.story_delivery_queue, public.partner_webhooks
to anon;
grant all on table public.api_keys, public.website_integrations, public.website_delivery_queue,
    public.story_delivery_queue, public.partner_webhooks
to authenticated;
grant all on table public.api_keys, public.website_integrations, public.website_delivery_queue,
    public.story_delivery_queue, public.partner_webhooks
to service_role;

commit;
