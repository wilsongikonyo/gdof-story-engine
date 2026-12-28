-- Partner websites learn when a published story is featured or unfeatured.
--
-- Until now only status changes (publish, unpublish) queued a delivery, so a
-- partner website never heard that a story had been featured. This migration:
--   1. adds featured_at to the public delivery payload (a public value);
--   2. re-queues a published story, as a newer revision, when is_featured
--      changes while it stays PUBLISHED;
--   3. fires the trigger on changes to status OR is_featured;
--   4. lets Admin -> Partner websites -> "Send all published stories" also
--      re-send deliveries that gave up (DEAD), as a newer revision.
--      Delivered, pending and failed-but-retrying rows are left alone.
-- No table or row is changed. Internal fields stay out of the payload.
-- Rollback: supabase/rollback/20261227000001_down.sql

create or replace function public.story_public_payload(p_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
    select jsonb_build_object(
        'id', s.id,
        'category_slug', s.category_slug,
        'title', s.title,
        'summary', s.summary,
        'full_story', s.full_story,
        'media', s.media,
        'external_reference_url', s.external_reference_url,
        'status', s.status,
        'is_featured', s.is_featured,
        'published_at', s.published_at,
        'featured_at', s.featured_at,
        'created_at', s.created_at,
        'updated_at', s.updated_at,
        'cover_image_path', public.story_cover_path(s.id),
        'chapters', coalesce((
            select jsonb_agg(jsonb_build_object(
                'chapter_number', c.position,
                'heading', c.heading,
                'body', c.body,
                'media_path', case when m.status = 'APPROVED' then '/api/v1/media/' || m.id::text end,
                'media_type', case when m.status = 'APPROVED' then m.mime_type end,
                'caption', case when m.status = 'APPROVED' then m.caption end,
                'alt_text', case when m.status = 'APPROVED' then m.alt_text end
            ) order by c.position)
            from public.story_chapters c
            left join public.story_media m on m.id = c.media_id
            where c.story_id = s.id
        ), '[]'::jsonb)
    )
    from public.stories s where s.id = p_id;
$$;

create or replace function public.queue_story_publication_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_payload jsonb;
begin
    if new.status = 'PUBLISHED' and old.status is distinct from 'PUBLISHED' then
        v_payload := public.story_public_payload(new.id);

        insert into public.website_delivery_queue (story_id, integration_id, payload, event_type)
        select new.id, wi.id, v_payload, 'story.published'
        from public.website_integrations wi
        where wi.is_active = true and wi.revoked_at is null
        on conflict (story_id, integration_id) do update
           set payload = excluded.payload,
               event_type = 'story.published',
               revision = public.website_delivery_queue.revision + 1,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null;

        insert into public.story_delivery_queue (story_id, payload)
        values (new.id, v_payload)
        on conflict (story_id) do update
           set payload = excluded.payload,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null
         where public.story_delivery_queue.delivery_status <> 'DELIVERED';

    elsif old.status = 'PUBLISHED' and new.status is distinct from 'PUBLISHED' then
        -- Only websites that already have a row for this story are told.
        update public.website_delivery_queue q
           set payload = jsonb_build_object('id', new.id, 'status', new.status),
               event_type = 'story.unpublished',
               revision = q.revision + 1,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null
         where q.story_id = new.id;

        -- The legacy main-site protocol has no "unpublish" message: cancel
        -- anything not yet sent.
        update public.story_delivery_queue
           set delivery_status = 'CANCELLED', locked_at = null,
               last_error = 'Story unpublished before delivery.'
         where story_id = new.id and delivery_status in ('PENDING', 'FAILED', 'SENDING');

    elsif new.status = 'PUBLISHED' and old.status = 'PUBLISHED'
          and new.is_featured is distinct from old.is_featured then
        -- Featured or unfeatured while published: send the new state to every
        -- active partner website as a newer revision. The legacy main-site
        -- queue is not involved (it only ever sends a story once).
        v_payload := public.story_public_payload(new.id);

        insert into public.website_delivery_queue (story_id, integration_id, payload, event_type)
        select new.id, wi.id, v_payload, 'story.published'
        from public.website_integrations wi
        where wi.is_active = true and wi.revoked_at is null
        on conflict (story_id, integration_id) do update
           set payload = excluded.payload,
               event_type = 'story.published',
               revision = public.website_delivery_queue.revision + 1,
               delivery_status = 'PENDING',
               attempt_count = 0,
               next_attempt_at = now(),
               locked_at = null,
               last_error = null,
               delivered_at = null;
    end if;
    return new;
end;
$$;

drop trigger if exists trg_queue_story_publication_events on public.stories;
create trigger trg_queue_story_publication_events
after update of status, is_featured on public.stories
for each row execute function public.queue_story_publication_events();

revoke execute on function public.story_public_payload(uuid) from public, anon, authenticated, service_role;
revoke execute on function public.queue_story_publication_events() from public, anon, authenticated, service_role;

-- 4. Re-send DEAD deliveries of published stories from the admin button.
create or replace function public.admin_queue_published_stories(p_integration_id uuid, p_actor jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_count integer;
begin
    if not exists (select 1 from public.website_integrations wi
                   where wi.id = p_integration_id and wi.is_active and wi.revoked_at is null) then
        raise exception 'Active integration not found.' using errcode = 'PT404';
    end if;
    insert into public.website_delivery_queue (story_id, integration_id, payload, event_type)
    select s.id, p_integration_id, public.story_public_payload(s.id), 'story.published'
    from public.stories s
    where s.status = 'PUBLISHED'
    on conflict (story_id, integration_id) do update
       set payload = excluded.payload,
           event_type = 'story.published',
           revision = public.website_delivery_queue.revision + 1,
           delivery_status = 'PENDING',
           attempt_count = 0,
           next_attempt_at = now(),
           locked_at = null,
           last_error = null,
           delivered_at = null
     where public.website_delivery_queue.delivery_status = 'DEAD';
    get diagnostics v_count = row_count;
    perform public.admin_audit_insert(p_actor, 'queue_published', p_integration_id::text,
        jsonb_build_object('queued', v_count));
    return v_count;
end;
$$;

revoke execute on function public.admin_queue_published_stories(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.admin_queue_published_stories(uuid, jsonb) to service_role;
