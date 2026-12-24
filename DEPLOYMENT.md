# Deploying Stage 5 to production

Do these steps yourself. Nothing here has been run against production. All Stage 5 work was tested only against a local Supabase in Docker.

**Branch:** `fix/stage-5-completion` (local commits, not pushed).

**Migrations to apply, in order:**

1. `supabase/migrations/20261221000001_story_lifecycle.sql`
2. `supabase/migrations/20261221000002_media_library.sql`
3. `supabase/migrations/20261221000003_rate_limits.sql`

Stages 1–4 (`20261216*` to `20261220*`) must already be applied. If they are not, apply those first, in filename order.

## 0. Before you start

- [ ] `npm ci && npm run check` passes on the commit you will deploy (lint, unit tests, build, Worker bundle).
- [ ] With Docker running: `npm run test:db` and `npm run test:e2e` pass against the local stack.
- [ ] **Back up the production database** (Supabase dashboard → Database → Backups, or `pg_dump`). The migrations do not delete data, but take a backup anyway.
- [ ] Choose a quiet time. The database and the Worker must be updated **together**:
  - The old Worker cannot upload media against the new database.
  - The new Worker cannot deliver stories against the old database.
  - Plan to deploy the Worker within a few minutes of the migration.

## 1. Tell partner websites first

Delivery changes in this release:

| Before | After |
|---|---|
| A story was sent when it was **created**, as `x-gdof-event: story.created`, even before review | A story is sent only when it is **published** (`story.published`), and again when it is **unpublished** (`story.unpublished`) |
| No revision | Body has `revision`; `idempotency-key` is `<delivery id>:<revision>` |
| No media | `cover_image_path` and `chapters[].media_path` are absolute media URLs |

Each partner endpoint must:

- accept `story.published` (create or update by `story.id`) and `story.unpublished` (hide or delete by `story.id`);
- ignore a revision lower than one it has already applied.

Payload details are in README.md, Stage 5, "Publishing and delivery".

**Earlier drafts.** Under the old behaviour, partners received every story when it was created, including stories that were never approved. Ask them to remove any copy of a story they have not received as `story.published` after this release.

**One-time re-send.** Right after the migration, existing queue rows for stories that are currently published become `story.published` events. The next delivery run sends each of them once to each website, even if the website already had that story.

## 2. Apply the migrations

Pick one method:

- **Supabase CLI** (from a machine linked to the production project):
  ```bash
  npx supabase db push --dry-run    # confirm only the three 20261221* files are listed
  npx supabase db push
  ```
- **SQL editor:** run the three files in order, each as a whole.

Then check them:

```sql
select status, count(*), count(published_at) from public.stories group by 1;   -- published_at filled for PUBLISHED
select event_type, delivery_status, count(*) from public.website_delivery_queue group by 1, 2;
select tgname from pg_trigger where tgrelid = 'public.stories'::regclass and not tgisinternal;
-- expect trg_queue_story_publication_events; no trg_enqueue_story_for_websites / on_story_created_queue_delivery
```

The migration also sets the `story-media` bucket's size limit to 25 MB and allows `video/mp4` and `video/webm`. It adds no storage policies; the bucket stays private.

## 3. Worker settings

Use `npx wrangler secret put <NAME>` for secrets. Never print or commit their values.

| Name | Action |
|---|---|
| `PUBLIC_API_BASE_URL` | **New, recommended.** The Worker's public URL, for example `https://api.example.org`. Without it, media links in delivered stories are relative paths. |
| `ALLOWED_ORIGIN` | **Required** if the staff site is on a different origin from the Worker: the staff site's origin, for example `https://stories.example.org`. Without it, editor and admin routes work same-origin only. |
| `API_KEY_ENCRYPTION_SECRET` | Must already be set if websites are registered. Do **not** change it: existing website keys could no longer be decrypted. |
| `OPENAI_MODEL` (`wrangler.toml` `[vars]`) | Confirm the configured model name exists for your OpenAI account and supports the Responses API with structured output and image input. |
| `OPENAI_API_KEY`, `RELIEFWEB_APPNAME`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Unchanged |
| `LOCAL_TEST_MODE` | Must **not** be set in production |

The cron trigger (`*/5 * * * *`) is unchanged. It now also publishes scheduled stories.

## 4. Deploy the Worker

```bash
npm run check:worker     # dry run: bundles without deploying
npx wrangler deploy
curl https://YOUR-WORKER/api/v1/health    # expect "version":"1.1.0"
```

## 5. Deploy the frontend

```bash
npm ci
npm run build            # uses VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY, VITE_API_BASE_URL from the environment / .env.local
```

Upload the new `dist/` to your static host. **Do not upload an old `dist/`.** The copy built on 12 December still contains the removed `x-admin-secret` admin flow.

## 6. Supabase Auth settings (dashboard)

These settings are outside the code:

- [ ] **Turn off open sign-up** (Authentication → Sign In / Providers → "Allow new users to sign up"). Invite staff instead. New accounts only get the `researcher` role, which sees what the public sees, but closing sign-up removes the need for that safeguard.
- [ ] **Minimum password length** of at least 12 characters, and leaked-password protection if your plan has it.
- [ ] Confirm the site URL and redirect URLs point to the production frontend.

## 7. Smoke test (production)

1. **Signed out:** the public page lists only published stories; a draft's `#/story/<id>` link shows "Story not found".
2. **As an editor:** write a draft, submit it, record consent, approve it, then schedule it 10 minutes ahead. Within 5 minutes of that time it should appear publicly.
3. **Media:** upload an image and a short MP4, caption and approve them, and place them in a chapter. They should show on the public page once the story is published.
4. **Delivery:** Admin → Partner websites → **Check URLs** shows no stopped deliveries. Once the cron has run, the new story shows as delivered.
5. **Unpublish** the test story with a reason. It should disappear publicly, and websites should receive `story.unpublished`.
6. **Partner API:** `GET /api/v1/stories?limit=1&include=chapters` with a partner key.

## 8. Stories published before this release

They stay published, but no consent is recorded for them; the consent rule applies only to new approvals and publications. Review them in **Review → Published** and record consent for each one. Unpublish any story without consent.

## Rolling back

1. Redeploy the previous Worker and frontend.
2. Run, in order:
   1. `supabase/rollback/20261221000003_down.sql`
   2. `supabase/rollback/20261221000002_down.sql`
   3. `supabase/rollback/20261221000001_down.sql`

The rollbacks keep every column, story, review and media history row, and queue row. They restore the Stage 4 functions and the create-time delivery triggers.
