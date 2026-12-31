-- Allow a failed scheduled generation attempt to be retried on the next cron tick.
-- This reverses the most recently claimed slot for the current UTC day.
create or replace function public.release_story_generation_slot()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.story_generation_control
     set generated_today = greatest(generated_today - 1, 0),
         updated_at = now()
   where id = true
     and utc_day = timezone('utc', now())::date
     and generated_today > 0;
end;
$$;

revoke all on function public.release_story_generation_slot() from public, anon, authenticated;
grant execute on function public.release_story_generation_slot() to service_role;
