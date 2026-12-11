-- Independent website integrations: each destination gets its own credential and delivery queue.
create table if not exists public.website_integrations (
  id uuid primary key default gen_random_uuid(),
  site_name text not null,
  endpoint_url text not null,
  api_key_hash text not null unique,
  api_key_prefix text not null,
  api_key_encrypted text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

create index if not exists website_integrations_active_idx
  on public.website_integrations (is_active) where revoked_at is null;

create table if not exists public.website_delivery_queue (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.stories(id) on delete cascade,
  integration_id uuid not null references public.website_integrations(id) on delete cascade,
  payload jsonb not null,
  delivery_status text not null default 'PENDING'
    check (delivery_status in ('PENDING','SENDING','DELIVERED','FAILED')),
  attempt_count integer not null default 0,
  last_error text,
  destination_story_id text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  unique (story_id, integration_id)
);

create index if not exists website_delivery_pending_idx
  on public.website_delivery_queue (created_at)
  where delivery_status in ('PENDING','FAILED');

alter table public.website_integrations enable row level security;
alter table public.website_delivery_queue enable row level security;

-- New stories are queued for every active website. Each website gets its own delivery record.
create or replace function public.enqueue_story_for_websites()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.website_delivery_queue (story_id, integration_id, payload)
  select new.id, wi.id, to_jsonb(new)
  from public.website_integrations wi
  where wi.is_active = true and wi.revoked_at is null
  on conflict (story_id, integration_id) do nothing;
  return new;
end;
$$;

drop trigger if exists trg_enqueue_story_for_websites on public.stories;
create trigger trg_enqueue_story_for_websites
after insert on public.stories
for each row execute function public.enqueue_story_for_websites();
