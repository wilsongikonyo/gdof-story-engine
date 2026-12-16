-- =========================================================
-- GDOF STORY ENGINE: Stage 4 security review fixes
--
-- * Partner key and website integration changes happen inside PostgreSQL
--   functions that write the change and its audit row in ONE transaction.
--   Revoking an unknown or already-revoked ID is refused (404 / 409).
-- * Admin sign-in checks that the Supabase session still exists, so a
--   token stops working as soon as the admin signs out.
-- * Role changes (set_user_role), story generation and delivery runs are
--   audited. Every audit row now goes through a function.
-- * Failed ADMIN_SECRET attempts are counted and throttled.
-- * anon / authenticated lose all table privileges on service-only tables.
-- Rollback: supabase/rollback/20261220000001_down.sql
-- =========================================================

-- 0. The session check below reads auth.sessions. Fail loudly now if the
--    migration owner cannot, rather than silently refusing every admin later.
do $$
begin
    perform 1 from auth.sessions limit 1;
end;
$$;

-- 1. AUDIT LOG: wider action list; writes only through functions
alter table public.admin_audit_log drop constraint admin_audit_log_action_check;
alter table public.admin_audit_log add constraint admin_audit_log_action_check check (action in (
    'create_key', 'revoke_key',
    'create_integration', 'revoke_integration',
    'add_webhook_refused',
    'set_user_role', 'generate_story', 'deliver_websites', 'deliver_legacy'
));

revoke insert on public.admin_audit_log from service_role;

-- Internal: validate the actor and append one audit row.
create or replace function public.admin_audit_insert(p_actor jsonb, p_action text, p_target text, p_detail jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_type text := p_actor ->> 'actor_type';
begin
    if v_type is null or v_type not in ('admin_user', 'admin_secret') then
        raise exception 'A valid audit actor is required.' using errcode = 'invalid_parameter_value';
    end if;
    insert into public.admin_audit_log (actor_type, actor_id, actor_email, action, target_id, detail)
    values (
        v_type,
        nullif(p_actor ->> 'actor_id', '')::uuid,
        nullif(p_actor ->> 'actor_email', ''),
        p_action,
        p_target,
        coalesce(p_detail, '{}'::jsonb)
    );
end;
$$;

-- 2. PARTNER KEYS (service role only; change + audit are atomic)
create or replace function public.admin_create_api_key(p_client_name text, p_key_hash text, p_key_prefix text, p_actor jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.api_keys;
begin
    if coalesce(btrim(p_client_name), '') = '' then
        raise exception 'client_name is required.' using errcode = 'PT400';
    end if;
    insert into public.api_keys (client_name, key_hash, key_prefix)
    values (left(btrim(p_client_name), 120), p_key_hash, p_key_prefix)
    returning * into v_row;
    perform public.admin_audit_insert(p_actor, 'create_key', v_row.id::text,
        jsonb_build_object('client_name', v_row.client_name, 'key_prefix', v_row.key_prefix));
    return jsonb_build_object('id', v_row.id, 'client_name', v_row.client_name,
        'key_prefix', v_row.key_prefix, 'created_at', v_row.created_at);
end;
$$;

create or replace function public.admin_revoke_api_key(p_id uuid, p_actor jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.api_keys set revoked_at = now() where id = p_id and revoked_at is null;
    if not found then
        if exists (select 1 from public.api_keys where id = p_id) then
            raise exception 'This key is already revoked.' using errcode = 'PT409';
        end if;
        raise exception 'Key not found.' using errcode = 'PT404';
    end if;
    perform public.admin_audit_insert(p_actor, 'revoke_key', p_id::text, '{}'::jsonb);
    return jsonb_build_object('id', p_id, 'revoked', true);
end;
$$;

-- 3. WEBSITE INTEGRATIONS (service role only; change + audit are atomic)
create or replace function public.admin_create_integration(
    p_site_name text, p_endpoint_url text, p_key_hash text, p_key_prefix text, p_key_encrypted text, p_actor jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_row public.website_integrations;
begin
    if coalesce(btrim(p_site_name), '') = '' then
        raise exception 'site_name is required.' using errcode = 'PT400';
    end if;
    insert into public.website_integrations (site_name, endpoint_url, api_key_hash, api_key_prefix, api_key_encrypted)
    values (left(btrim(p_site_name), 120), p_endpoint_url, p_key_hash, p_key_prefix, p_key_encrypted)
    returning * into v_row;
    perform public.admin_audit_insert(p_actor, 'create_integration', v_row.id::text,
        jsonb_build_object('site_name', v_row.site_name, 'endpoint_url', v_row.endpoint_url));
    return jsonb_build_object('id', v_row.id, 'site_name', v_row.site_name, 'endpoint_url', v_row.endpoint_url,
        'api_key_prefix', v_row.api_key_prefix, 'is_active', v_row.is_active, 'created_at', v_row.created_at);
end;
$$;

create or replace function public.admin_revoke_integration(p_id uuid, p_actor jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    update public.website_integrations
    set is_active = false, revoked_at = now()
    where id = p_id and revoked_at is null;
    if not found then
        if exists (select 1 from public.website_integrations where id = p_id) then
            raise exception 'This integration is already revoked.' using errcode = 'PT409';
        end if;
        raise exception 'Integration not found.' using errcode = 'PT404';
    end if;
    update public.website_delivery_queue
    set delivery_status = 'FAILED', last_error = 'Integration revoked.'
    where integration_id = p_id and delivery_status in ('PENDING', 'FAILED');
    perform public.admin_audit_insert(p_actor, 'revoke_integration', p_id::text, '{}'::jsonb);
    return jsonb_build_object('id', p_id, 'revoked', true);
end;
$$;

-- 4. OTHER AUDITED WORKER ACTIONS (generate, deliver, refused webhook)
create or replace function public.admin_record_action(p_actor jsonb, p_action text, p_target text, p_detail jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
    if p_action is null or p_action not in ('generate_story', 'deliver_websites', 'deliver_legacy', 'add_webhook_refused') then
        raise exception 'This action cannot be recorded separately.' using errcode = 'PT400';
    end if;
    perform public.admin_audit_insert(p_actor, p_action, p_target, p_detail);
end;
$$;

-- 5. ADMIN SESSION CHECK: admin role AND the sign-in session still exists
create or replace function public.admin_session_status()
returns text
language sql
stable
security definer
set search_path = ''
as $$
    select case
        when auth.uid() is null then 'no_session'
        when not exists (
            select 1 from auth.sessions s
            where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
              and s.user_id = auth.uid()
              and (s.not_after is null or s.not_after > now())
        ) then 'no_session'
        when not public.is_story_admin() then 'not_admin'
        else 'ok'
    end;
$$;

-- 6. ROLE CHANGES ARE AUDITED (same rules as Stage 2, plus the audit row)
create or replace function public.set_user_role(p_user_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_old text;
begin
    if auth.uid() is null or not public.is_story_admin() then
        raise exception 'Only admins can change user roles.' using errcode = 'insufficient_privilege';
    end if;
    if p_role is null or p_role not in ('researcher', 'editor', 'admin') then
        raise exception 'Unknown role: %', p_role using errcode = 'invalid_parameter_value';
    end if;

    select role into v_old from public.profiles where id = p_user_id;
    -- The profiles_protect_last_admin trigger refuses demoting the last admin.
    update public.profiles set role = p_role where id = p_user_id;
    if not found then
        raise exception 'User not found.' using errcode = 'no_data_found';
    end if;
    perform public.admin_audit_insert(
        jsonb_build_object('actor_type', 'admin_user', 'actor_id', auth.uid(), 'actor_email', auth.jwt() ->> 'email'),
        'set_user_role', p_user_id::text,
        jsonb_build_object('from_role', v_old, 'to_role', p_role));
    return p_role;
end;
$$;

-- 7. ADMIN_SECRET THROTTLING
-- One row per client (sha256 of its IP) per minute, plus '*' for all clients.
-- Rows are counters, not history: old buckets are deleted automatically.
create table if not exists public.admin_secret_failures (
    bucket_start timestamptz not null,
    client_key text not null,
    failures integer not null default 0,
    primary key (bucket_start, client_key)
);
alter table public.admin_secret_failures enable row level security;
revoke all on public.admin_secret_failures from anon, authenticated, service_role;

-- Allowed unless this client failed 10 times, or all clients 100 times, in 15 minutes.
create or replace function public.admin_secret_allowed(p_client_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(sum(failures) filter (where client_key = p_client_key), 0) < 10
       and coalesce(sum(failures) filter (where client_key = '*'), 0) < 100
    from public.admin_secret_failures
    where bucket_start > now() - interval '15 minutes';
$$;

create or replace function public.admin_secret_failed(p_client_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_bucket timestamptz := date_trunc('minute', now());
begin
    if p_client_key is null or p_client_key !~ '^[0-9a-f]{64}$' then
        raise exception 'Invalid client key.' using errcode = 'PT400';
    end if;
    insert into public.admin_secret_failures (bucket_start, client_key, failures)
    values (v_bucket, p_client_key, 1), (v_bucket, '*', 1)
    on conflict (bucket_start, client_key) do update set failures = public.admin_secret_failures.failures + 1;
    delete from public.admin_secret_failures where bucket_start < now() - interval '1 day';
end;
$$;

-- 8. SERVICE-ONLY TABLES: no privileges for anon / authenticated.
--    (Row-level security already hid the rows, but TRUNCATE ignores RLS.)
revoke all on table public.api_keys, public.website_integrations, public.website_delivery_queue,
    public.story_delivery_queue, public.partner_webhooks
from anon, authenticated;

-- 9. FUNCTION PRIVILEGES
revoke execute on function public.admin_audit_insert(jsonb, text, text, jsonb) from public, anon, authenticated, service_role;
revoke execute on function public.admin_create_api_key(text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_revoke_api_key(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_create_integration(text, text, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_revoke_integration(uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_record_action(jsonb, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_secret_allowed(text) from public, anon, authenticated;
revoke execute on function public.admin_secret_failed(text) from public, anon, authenticated;
revoke execute on function public.admin_session_status() from public, anon;

grant execute on function public.admin_create_api_key(text, text, text, jsonb) to service_role;
grant execute on function public.admin_revoke_api_key(uuid, jsonb) to service_role;
grant execute on function public.admin_create_integration(text, text, text, text, text, jsonb) to service_role;
grant execute on function public.admin_revoke_integration(uuid, jsonb) to service_role;
grant execute on function public.admin_record_action(jsonb, text, text, jsonb) to service_role;
grant execute on function public.admin_secret_allowed(text) to service_role;
grant execute on function public.admin_secret_failed(text) to service_role;
grant execute on function public.admin_session_status() to authenticated;
