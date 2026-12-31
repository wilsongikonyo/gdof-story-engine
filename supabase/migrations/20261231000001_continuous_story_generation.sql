-- Continuous, rate-limited automatic story drafting.
create table if not exists public.story_generation_control (
  id boolean primary key default true check (id),
  utc_day date not null default (timezone('utc', now())::date),
  generated_today integer not null default 0 check (generated_today between 0 and 12),
  updated_at timestamptz not null default now()
);
insert into public.story_generation_control(id) values (true) on conflict (id) do nothing;

create or replace function public.claim_story_generation_slot()
returns table(category_slug text, slot_number integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_day date := timezone('utc', now())::date;
  v_count integer;
  v_started timestamptz;
  v_categories text[] := array[
    'food-security-family-support',
    'education-bursaries',
    'youth-entrepreneurship',
    'employment-livelihoods',
    'community-development',
    'emergency-relief',
    'animal-rescue-welfare'
  ];
begin
  insert into public.story_generation_control(id, utc_day, generated_today)
  values (true, v_day, 0) on conflict (id) do nothing;
  select c.generated_today, c.updated_at
    into v_count, v_started
    from public.story_generation_control c
   where c.id = true
   for update;

  if (v_count >= 12) then
    if (v_day <= (select utc_day from public.story_generation_control where id = true)) then
      return;
    end if;
  end if;

  update public.story_generation_control
     set utc_day = v_day, generated_today = 0, updated_at = now()
   where id = true and utc_day <> v_day;
  select generated_today into v_count from public.story_generation_control where id = true;

  -- Spread twelve slots over the UTC day, one slot every two hours.
  if v_count >= 12 or extract(epoch from (timezone('utc', now()) - date_trunc('day', timezone('utc', now())))) < (v_count * 7200) then
    return;
  end if;

  update public.story_generation_control
     set generated_today = generated_today + 1, updated_at = now()
   where id = true
   returning generated_today into v_count;

  category_slug := v_categories[((v_count - 1) % array_length(v_categories, 1)) + 1];
  slot_number := v_count;
  return next;
end;
$$;

revoke all on function public.claim_story_generation_slot() from public, anon, authenticated;
grant execute on function public.claim_story_generation_slot() to service_role;
