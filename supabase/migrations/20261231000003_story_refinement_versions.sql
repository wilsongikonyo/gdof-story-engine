-- Preserve source material and every AI refinement as an immutable editorial version.
create table if not exists public.story_refinement_versions (
  id uuid primary key default gen_random_uuid(),
  story_id uuid not null references public.stories(id) on delete cascade,
  created_by uuid not null references auth.users(id),
  original_brief text not null,
  source_material text not null,
  writing_intention text not null default '',
  media_ids uuid[] not null default '{}',
  ai_result jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.story_refinement_versions enable row level security;
revoke all on public.story_refinement_versions from public, anon, authenticated, service_role;
grant select on public.story_refinement_versions to authenticated;

create policy story_refinement_versions_editor_read
on public.story_refinement_versions for select to authenticated
using (public.is_story_editor());

create or replace function public.save_story_refinement_version(
  p_story_id uuid,
  p_original_brief text,
  p_source_material text,
  p_writing_intention text,
  p_media_ids uuid[],
  p_ai_result jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_status text;
begin
  if auth.uid() is null or not public.is_story_editor() then
    raise exception 'Only editors and admins can refine stories.' using errcode = 'insufficient_privilege';
  end if;
  select s.status into v_status
    from public.stories s where s.id = p_story_id for update;
  if not found then
    raise exception 'Story not found.' using errcode = 'no_data_found';
  end if;
  if v_status not in ('DRAFT', 'PENDING_APPROVAL', 'REJECTED') then
    raise exception 'Only editable stories can be refined.' using errcode = 'check_violation';
  end if;
  if length(btrim(coalesce(p_original_brief, ''))) < 10
     or length(btrim(coalesce(p_source_material, ''))) < 20
     or p_ai_result is null or jsonb_typeof(p_ai_result) <> 'object' then
    raise exception 'Original brief, verification evidence and AI result are required.' using errcode = 'invalid_parameter_value';
  end if;
  insert into public.story_refinement_versions
    (story_id, created_by, original_brief, source_material, writing_intention, media_ids, ai_result)
  values
    (p_story_id, auth.uid(), left(p_original_brief, 20000), left(p_source_material, 30000),
     left(coalesce(p_writing_intention, ''), 3000), coalesce(p_media_ids, '{}'), p_ai_result)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.save_story_refinement_version(uuid,text,text,text,uuid[],jsonb) from public, anon, authenticated;
grant execute on function public.save_story_refinement_version(uuid,text,text,text,uuid[],jsonb) to authenticated;
