-- =========================================================
-- Stage 5 release: delivery compatibility for existing partner websites
-- =========================================================
-- Websites registered before this release were built for the original
-- event ('x-gdof-event: story.created'). Each website now has an event
-- format:
--   * 'legacy' - stories are still sent only when PUBLISHED, but labelled
--                'story.created' as before. Unpublish notices are not sent
--                (that format has no such event); they are marked SKIPPED.
--   * 'v2'     - 'story.published' and 'story.unpublished'.
-- Websites that exist when this migration runs get 'legacy'; websites
-- registered afterwards get 'v2'. An admin switches a website to 'v2' once
-- it handles the new events (action set_integration_format, audited).
-- No rows are deleted. Rollback: supabase/rollback/20261224000001_down.sql
-- =========================================================

-- Existing rows get 'legacy' (the column default while it is added), new rows 'v2'.
alter table public.website_integrations
    add column if not exists event_format text not null default 'legacy';
alter table public.website_integrations alter column event_format set default 'v2';
alter table public.website_integrations drop constraint if exists website_integrations_event_format_check;
alter table public.website_integrations add constraint website_integrations_event_format_check
    check (event_format in ('legacy', 'v2'));

-- SKIPPED: an unpublish notice that a legacy-format website cannot receive.
alter table public.website_delivery_queue drop constraint if exists website_delivery_queue_delivery_status_check;
alter table public.website_delivery_queue add constraint website_delivery_queue_delivery_status_check
    check (delivery_status in ('PENDING', 'SENDING', 'DELIVERED', 'FAILED', 'DEAD', 'SKIPPED'));

alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
    'create_key', 'revoke_key',
    'create_integration', 'revoke_integration',
    'add_webhook_refused',
    'set_user_role', 'generate_story', 'deliver_websites', 'deliver_legacy',
    'queue_published', 'set_integration_format'
));

-- Admin action (service role only, called by the Worker after its admin check).
create or replace function public.admin_set_integration_format(p_id uuid, p_format text, p_actor jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_old text;
begin
    if p_format is null or p_format not in ('legacy', 'v2') then
        raise exception 'event_format must be legacy or v2.' using errcode = 'PT400';
    end if;
    select event_format into v_old from public.website_integrations where id = p_id for update;
    if not found then
        raise exception 'Integration not found.' using errcode = 'PT404';
    end if;
    if v_old = p_format then
        return jsonb_build_object('id', p_id, 'event_format', p_format, 'changed', false);
    end if;
    update public.website_integrations set event_format = p_format where id = p_id;
    perform public.admin_audit_insert(p_actor, 'set_integration_format', p_id::text,
        jsonb_build_object('from', v_old, 'to', p_format));
    return jsonb_build_object('id', p_id, 'event_format', p_format, 'changed', true);
end;
$$;

revoke execute on function public.admin_set_integration_format(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_set_integration_format(uuid, text, jsonb) to service_role;
