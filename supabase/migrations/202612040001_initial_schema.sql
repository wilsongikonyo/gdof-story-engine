
-- =========================================================
-- GDOF STORY ENGINE
-- Initial database schema
-- Stories are submitted to the MAIN GDOF WEBSITE
-- for administrator approval before public publication.
-- =========================================================

create extension if not exists pgcrypto;

-- 1. USER PROFILES AND ROLES
create table if not exists public.profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    full_name text,
    role text not null default 'researcher'
        check (role in ('researcher', 'editor', 'admin')),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

-- Admin represents the authorized GDOF Super Admin.
-- New users cannot assign themselves admin privileges.

create or replace function public.is_story_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.profiles
        where id = (select auth.uid())
          and role = 'admin'
    );
$$;

-- 2. AUTOMATIC PROFILE CREATION
create or replace function public.handle_new_story_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.profiles (id, full_name, role)
    values (
        new.id,
        coalesce(
            new.raw_user_meta_data ->> 'full_name',
            new.raw_user_meta_data ->> 'name'
        ),
        'researcher'
    )
    on conflict (id) do nothing;

    return new;
end;
$$;

drop trigger if exists on_story_user_created on auth.users;

create trigger on_story_user_created
after insert on auth.users
for each row execute procedure public.handle_new_story_user();

-- 3. GDOF PROGRAMME CATEGORIES
create table if not exists public.story_categories (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    slug text not null unique,
    description text,
    created_at timestamptz not null default now()
);

insert into public.story_categories (name, slug, description)
values
(
    'Food Security & Family Support',
    'food-security-family-support',
    'Food assistance, family welfare and essential support.'
),
(
    'Education & Bursaries',
    'education-bursaries',
    'Educational opportunities, scholarships and bursaries.'
),
(
    'Youth Entrepreneurship',
    'youth-entrepreneurship',
    'Youth enterprise, business development and grants.'
),
(
    'Employment & Livelihoods',
    'employment-livelihoods',
    'Employment, skills development and sustainable livelihoods.'
),
(
    'Animal Rescue & Welfare',
    'animal-rescue-welfare',
    'Animal protection, rescue and welfare initiatives.'
),
(
    'Community Development',
    'community-development',
    'Community empowerment and development programmes.'
),
(
    'Emergency Relief',
    'emergency-relief',
    'Humanitarian assistance and emergency interventions.'
)
on conflict (slug) do nothing;

-- 4. GENERATED STORIES
create table if not exists public.stories (
    id uuid primary key default gen_random_uuid(),

    category_slug text not null
        references public.story_categories(slug),

    generation_mode text not null default 'ai'
        check (generation_mode in ('ai', 'manual', 'hybrid')),

    title text not null,
    summary text,
    full_story text not null,

    media jsonb not null default '[]'::jsonb,
    external_reference_url text,

    status text not null default 'PENDING_APPROVAL'
        check (
            status in (
                'PENDING_APPROVAL',
                'APPROVED',
                'REJECTED',
                'PUBLISHED'
            )
        ),

    created_by uuid references public.profiles(id),

    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index if not exists stories_category_idx
on public.stories(category_slug);

create index if not exists stories_status_idx
on public.stories(status);

create index if not exists stories_created_at_idx
on public.stories(created_at desc);

-- 5. MAIN WEBSITE DELIVERY QUEUE
-- The Story Engine submits stories to the main website.
-- The main website handles the approval process.

create table if not exists public.story_delivery_queue (
    id uuid primary key default gen_random_uuid(),

    story_id uuid not null unique
        references public.stories(id) on delete cascade,

    destination text not null default 'GDOF_MAIN_WEBSITE',

    delivery_status text not null default 'PENDING'
        check (
            delivery_status in (
                'PENDING',
                'SENDING',
                'DELIVERED',
                'FAILED'
            )
        ),

    payload jsonb not null default '{}'::jsonb,

    main_site_story_id text,

    attempt_count integer not null default 0,

    last_error text,

    created_at timestamptz not null default now(),
    delivered_at timestamptz
);

create index if not exists story_delivery_status_idx
on public.story_delivery_queue(delivery_status);

-- 6. AUTOMATIC SUBMISSION TO DELIVERY QUEUE
-- Every new story is automatically queued for submission.
-- It is NOT automatically published.

create or replace function public.enqueue_story_for_delivery()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    insert into public.story_delivery_queue (
        story_id,
        payload
    )
    values (
        new.id,
        jsonb_build_object(
            'story_id', new.id,
            'category_slug', new.category_slug,
            'generation_mode', new.generation_mode,
            'title', new.title,
            'summary', new.summary,
            'full_story', new.full_story,
            'media', new.media,
            'external_reference_url', new.external_reference_url,
            'status', 'PENDING_APPROVAL',
            'created_at', new.created_at
        )
    );

    return new;
end;
$$;

drop trigger if exists on_story_created_queue_delivery
on public.stories;

create trigger on_story_created_queue_delivery
after insert on public.stories
for each row
execute procedure public.enqueue_story_for_delivery();

-- 7. ENABLE ROW LEVEL SECURITY
alter table public.profiles enable row level security;
alter table public.story_categories enable row level security;
alter table public.stories enable row level security;
alter table public.story_delivery_queue enable row level security;

-- 8. PROFILE SECURITY
drop policy if exists "Users read own profile"
on public.profiles;

create policy "Users read own profile"
on public.profiles
for select
to authenticated
using (id = (select auth.uid()));

drop policy if exists "Super Admin manages profiles"
on public.profiles;

create policy "Super Admin manages profiles"
on public.profiles
for all
to authenticated
using (public.is_story_admin())
with check (public.is_story_admin());

-- 9. CATEGORY SECURITY
drop policy if exists "Authenticated users read categories"
on public.story_categories;

create policy "Authenticated users read categories"
on public.story_categories
for select
to authenticated
using (true);

drop policy if exists "Super Admin manages categories"
on public.story_categories;

create policy "Super Admin manages categories"
on public.story_categories
for all
to authenticated
using (public.is_story_admin())
with check (public.is_story_admin());

-- 10. STORY SECURITY
drop policy if exists "Authenticated users read stories"
on public.stories;

create policy "Authenticated users read stories"
on public.stories
for select
to authenticated
using (true);

drop policy if exists "Super Admin creates stories"
on public.stories;

create policy "Super Admin creates stories"
on public.stories
for insert
to authenticated
with check (public.is_story_admin());

drop policy if exists "Super Admin updates stories"
on public.stories;

create policy "Super Admin updates stories"
on public.stories
for update
to authenticated
using (public.is_story_admin())
with check (public.is_story_admin());

drop policy if exists "Super Admin deletes stories"
on public.stories;

create policy "Super Admin deletes stories"
on public.stories
for delete
to authenticated
using (public.is_story_admin());

-- 11. DELIVERY QUEUE SECURITY
drop policy if exists "Super Admin views delivery queue"
on public.story_delivery_queue;

create policy "Super Admin views delivery queue"
on public.story_delivery_queue
for select
to authenticated
using (public.is_story_admin());

-- Delivery updates will be performed by a trusted
-- server-side Edge Function using its service role.
-- Never expose the service role key in the browser.

-- =========================================================
-- END OF INITIAL GDOF STORY ENGINE MIGRATION
-- =========================================================
