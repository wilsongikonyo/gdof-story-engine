-- Rollback for 20261224000001_delivery_compatibility.sql.
-- Run BEFORE the other Stage 5 rollbacks. Deletes no rows.
-- The event_format column is kept (older code ignores it). SKIPPED queue rows
-- become DEAD so the older status check accepts them; audit rows using
-- 'set_integration_format' are kept, so that action stays allowed.
begin;

drop function if exists public.admin_set_integration_format(uuid, text, jsonb);

update public.website_delivery_queue set delivery_status = 'DEAD' where delivery_status = 'SKIPPED';
alter table public.website_delivery_queue drop constraint if exists website_delivery_queue_delivery_status_check;
alter table public.website_delivery_queue add constraint website_delivery_queue_delivery_status_check
    check (delivery_status in ('PENDING', 'SENDING', 'DELIVERED', 'FAILED', 'DEAD'));

do $$
begin
    if not exists (select 1 from public.admin_audit_log where action = 'set_integration_format') then
        alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
        alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
            'create_key', 'revoke_key',
            'create_integration', 'revoke_integration',
            'add_webhook_refused',
            'set_user_role', 'generate_story', 'deliver_websites', 'deliver_legacy',
            'queue_published'
        ));
    end if;
end;
$$;

commit;
