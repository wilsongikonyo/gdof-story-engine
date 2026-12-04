-- GDOF Story Engine: partner API access and webhook registrations.
-- Apply after the initial story-engine schema migration.

create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  client_name text not null,
  key_hash text not null unique,
  key_prefix text not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists api_keys_hash_active_idx
  on public.api_keys (key_hash)
  where revoked_at is null;

create table if not exists public.partner_webhooks (
  id uuid primary key default gen_random_uuid(),
  target_url text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.api_keys enable row level security;
alter table public.partner_webhooks enable row level security;

-- The Worker uses the Supabase service-role key, stored only as a
-- Cloudflare Worker secret. No browser client receives these credentials.
-- No direct anon/authenticated policies are intentionally created.
