# GDOF Story Engine

Impact stories for the Global Development and Opportunity Foundation: a public story site, an editorial workflow for staff, AI-assisted drafting from verified information, and delivery of published stories to partner websites.

## Architecture

| Part | Where | Role |
|---|---|---|
| Frontend | `src/` (React 19, Vite, Tailwind) | Public stories and story pages; staff screens for review, writing, media, administration and users. Built into `dist/` and served by the Worker (`[assets]` in `wrangler.toml`), so the site and the API share one address. |
| API | `worker/` (Cloudflare Worker, `wrangler.toml`) | Admin and editor actions, AI generation and captions, media upload and serving, partner API, delivery cron (every 5 minutes) |
| Database | `supabase/migrations/` (Supabase Postgres, Auth, Storage) | Stories, review history, media, chapters, integrations, delivery queues, rate limits. Every permission is enforced here. |
| Shared | `shared/categories.js` | The seven programme categories, used by the Worker and the frontend |

Stories are never public until an editor approves **and** publishes them. AI only creates drafts (`PENDING_APPROVAL`); hand-written stories start as `DRAFT`.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Frontend dev server (forwards `/api` to a local Worker on port 8787) |
| `npm run build` | Production frontend build into `dist/` |
| `npm run lint` | ESLint over frontend, Worker, shared code, tests and scripts |
| `npm test` | Unit and Worker route tests (Vitest, no network) |
| `npm run test:db` | pgTAP database tests against the **local** Supabase in Docker |
| `npm run test:e2e` | End-to-end test: the Worker running in Node against the local stack, with mock OpenAI and partner servers |
| `npm run check:worker` | Bundles the Worker without deploying (`wrangler deploy --dry-run`) |
| `npm run check` | lint + test + build + check:worker |
| `npm run deploy` | `check`, then `wrangler deploy` (Worker and website). **Production only, by the owner** |

`test:db` and `test:e2e` refuse to run against anything but `127.0.0.1`/`localhost`.

## Worker configuration

Names only; see `.dev.vars.example`. In production, secrets are set with `wrangler secret put`; never put them in `wrangler.toml` or in `VITE_*` variables.

| Variable | Required | Purpose |
|---|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | yes | Database and storage access (server-side only) |
| `OPENAI_API_KEY` | for AI features | Story generation and image caption suggestions |
| `OPENAI_MODEL` | yes (`wrangler.toml` `[vars]`) | OpenAI model name |
| `RELIEFWEB_APPNAME` | for research mode | ReliefWeb API application name |
| `API_KEY_ENCRYPTION_SECRET` | for website integrations | Encrypts stored website delivery keys |
| `ALLOWED_ORIGIN` | only if the staff site is hosted elsewhere | Browser origins allowed on admin and editor routes. Not needed when the Worker serves the site (the default). |
| `CORS_ORIGIN` | optional (`[vars]`) | Browser origins allowed on public routes (default `*`) |
| `PUBLIC_API_BASE_URL` | recommended | Public Worker URL, used to turn media paths in delivered stories into absolute URLs |
| `ADMIN_SECRET` | optional | Shared secret for scripts (`x-admin-secret`); signed-in admins do not need it |
| `MAIN_SITE_INGEST_URL`, `MAIN_SITE_INGEST_SECRET` | optional | Legacy main-site delivery, only once that endpoint exists |

Frontend (`.env.example`): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_API_BASE_URL`.

## Endpoints

| Route | Access | Purpose |
|---|---|---|
| `GET /api/v1/health` | public | Health and API version |
| `GET /api/v1/stories` | partner `x-api-key` | Published stories. `limit` (1-50), `offset`, `category`, `featured=true`, `q` (full-text), `include=chapters` (limit ≤ 10) |
| `GET/HEAD /api/v1/media/:id` | public | An approved photo or video of a published story (supports Range requests); otherwise 404 |
| `POST /api/v1/manage` | admin | Actions: `generate_now`, `create_key`, `list_keys`, `revoke_key`, `create_integration`, `list_integrations`, `check_integrations`, `revoke_integration`, `queue_published`, `deliver_websites`, `publish_due` (`add_webhook` returns 410) |
| `POST /api/v1/generate` | admin | Generate a draft from ReliefWeb research |
| `POST /api/v1/deliver` | admin | Run website (and legacy) deliveries now |
| `POST /api/v1/media/upload`, `/suggest`, `/preview-url`, `/remove` | editor | Media management |

Admin routes accept a signed-in admin's Supabase token (`authorization: Bearer …`) or `x-admin-secret`. Editor routes need an editor or admin token. Unknown routes return 404, wrong methods 405.

Production rollout steps are in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md); partner guidance is in [PARTNER_INTEGRATION.md](PARTNER_INTEGRATION.md). The sections below record each stage; where a later stage changed a rule, the earlier section says so.

## Independent website integrations

> **Changed in Stage 5:** websites now receive `story.published` and `story.unpublished` events when stories are published or unpublished, never on creation. See "Publishing and delivery" under Stage 5.

1. Set `API_KEY_ENCRYPTION_SECRET` as a Cloudflare Worker secret before creating integrations. Generate a strong random value (for example, `openssl rand -hex 32`) and keep it private. It encrypts API credentials that Story Engine needs for outbound delivery.
2. In **Admin → Partner websites**, register each destination website with its name and HTTPS story-ingestion endpoint.
3. Copy the API key shown once and configure it as a server-side secret on that destination website. Never put it in browser JavaScript or a public frontend variable.
4. The destination endpoint must accept `POST` JSON with `x-api-key`, `x-gdof-event` and `idempotency-key` headers, authenticate the key, and return 2xx. See the Stage 5 event format below.
5. The queue delivers independently to each active website every five minutes. Revoking an integration stops future deliveries. **Send all published stories** (`queue_published`) queues every currently published story for one website, for example a newly added one.

### Delivery statuses and retries

| Status | Meaning |
|---|---|
| `PENDING` | Waiting for its first attempt |
| `SENDING` | Claimed by a Worker run. If a run dies, the row is reclaimed after 15 minutes. |
| `DELIVERED` | The destination returned 2xx |
| `FAILED` | Will be retried at `next_attempt_at`: 5 min, then 10, 20, ... up to 6 hours apart |
| `DEAD` | Failed 8 times; no more retries. Reset it to `PENDING` with `attempt_count = 0` to try again. |

The Worker claims rows through the `claim_website_deliveries()` database function, which only returns rows for active, non-revoked integrations and locks them so two runs never send the same row.

The event format is described under Stage 5, "Publishing and delivery". `source_notes`, `verification_notes`, consent notes and other internal fields are never sent.

The existing `GET /api/v1/stories` endpoint and its read-only partner keys remain separate from website delivery credentials.

## Local development & testing (no production access)

Everything below runs on your machine. None of it touches the hosted Supabase project or Cloudflare.

**Requirements:** Docker Desktop running, and `npm install` done.

1. **Start a local Supabase** (only the services this app needs, to save memory; `storage-api` is needed for story images):

   ```bash
   npx supabase start -x realtime,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
   npx supabase status   # local URLs and local-only demo keys
   ```

   `supabase start` and `supabase db reset` apply `supabase/migrations/` and `supabase/seed.sql` to the **local** database only.
   Never add `--remote`, and never run `supabase db push` or `supabase link` as part of local testing.
   If the repo is linked to a hosted project, `supabase/.temp/rest-version` pins that project's PostgREST version. If the image download fails, move that file aside while starting and put it back afterwards.

2. **Run the Worker locally** with a separate config and vars file that point at the local Supabase, so the production `.dev.vars` is never loaded. For example, keep `wrangler.local.toml` (with `main = "worker/index.js"` and no `[triggers]`) and its own `.dev.vars` in a folder outside the repo, then:

   ```bash
   npx wrangler dev --config /path/outside/repo/wrangler.local.toml
   ```

   `OPENAI_BASE_URL` and `RELIEFWEB_BASE_URL` can point at local mock servers. See `.dev.vars.example` for every variable name.

3. **Run the frontend** against the local services. Variables set in the shell override `.env.local`:

   ```bash
   VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=<local anon key> npm run dev
   ```

   The Vite dev server forwards `/api` to the local Worker at `http://127.0.0.1:8787`. In production, set `VITE_API_BASE_URL` to the Worker URL (see `.env.example`).

4. **Stop:** `npx supabase stop` (keeps local data) or `npx supabase stop --no-backup` (deletes local data).

### Public data access

Anonymous and signed-in users can read only `PUBLISHED` stories, and only these columns: `id, category_slug, title, summary, full_story, media, external_reference_url, status, created_at, updated_at`. Queries must list columns explicitly (`select('*')` is rejected). Users with `role = 'admin'` in `profiles` can also read drafts. `source_notes`, `verification_notes`, `generation_mode` and `created_by` are only readable by the Worker (service role).

### Rolling back the Stage 1 database changes

Scripts in `supabase/rollback/` undo the Stage 1 migrations. They never run automatically. Deploy the previous Worker code first, then run, in this order:

1. `supabase/rollback/20261216000002_down.sql`
2. `supabase/rollback/20261216000001_down.sql` (**deletes all `source_notes` / `verification_notes` data**, so take a backup first)

Then remove the two `20261216*` migration files.

## Editorial workflow (Stage 2)

Editors and admins review stories in the **Review** tab after signing in with email and password (Supabase Auth).

```
PENDING_APPROVAL --approve--> APPROVED --publish--> PUBLISHED
       |                          |
       +---------reject-----------+--> REJECTED --edit--> PENDING_APPROVAL
```

| Role | Can do |
|---|---|
| Public / not signed in | Read `PUBLISHED` stories (public columns only) |
| `researcher` (default for new accounts) | Same as the public |
| `editor` | Everything a researcher can, plus: see the review queue with internal notes and history, edit `PENDING_APPROVAL` / `REJECTED` stories, approve, reject, publish |
| `admin` | Everything an editor can, plus: list users and change roles (**Users** tab) |

Rules, all enforced inside PostgreSQL (functions and RLS), not only in the UI:

- Reject requires a comment of at least 5 characters.
- Publish requires the story to be `APPROVED` and its latest review action to be `approve`.
- Published and approved stories cannot be edited. Editing a rejected story sends it back to `PENDING_APPROVAL`.
- Browsers cannot write to `stories` or `profiles` directly. All changes go through `update_story_draft`, `review_story` and `set_user_role`. The Worker (service role) is unaffected.
- Every edit, approval, rejection and publication is recorded in `story_reviews` (actor, action, time, previous and new status, comment). That table is append-only: UPDATE, DELETE and TRUNCATE are refused for every role. A story with review history cannot be deleted.
- The last admin cannot be demoted or deleted.
- `source_notes` and `verification_notes` are only visible to editors and admins through `get_review_queue`. They are never in public API responses or website delivery payloads.
- ~~Reviewing does not change website delivery.~~ **Changed in Stage 5:** websites receive stories only when they are published.

### Creating the first admin

New accounts get the `researcher` role. To create the first admin, sign up once, then run this as the database owner (for example in the SQL editor), replacing the email:

```sql
update public.profiles
   set role = 'admin'
 where id = (select id from auth.users where email = 'you@example.org');
```

After that, admins promote other users from the **Users** tab.

### Rolling back the Stage 2 database changes

Roll back the Stage 2 frontend first, then run `supabase/rollback/20261217000001_down.sql`. It **deletes all review history** (export `story_reviews` first if you need it). Story statuses are kept. Then remove `supabase/migrations/20261217000001_editorial_workflow.sql`. Run this before any Stage 1 rollback script.

## Story images and chapters (Stage 3)

Editors add images and optional chapters to a story in the **Review** tab.

**Where images live.** Files are stored in a **private** Supabase Storage bucket, `story-media` (JPEG, PNG or WebP, up to 5 MB; Stage 5 adds MP4 and WebM video up to 25 MB), created by the Stage 3 migration. The bucket has **no storage policies**: browsers cannot read or write it. Only the Worker, using the service role, touches the files:

| Route | Who | What it does |
|---|---|---|
| `POST /api/v1/media/upload` | Editor (Supabase sign-in token) | Checks the file's real type from its bytes and the 5 MB limit, stores it, registers it as `PENDING` |
| `POST /api/v1/media/suggest` | Editor | Sends **that one image** to OpenAI and stores the result as a **suggestion** only |
| `POST /api/v1/media/preview-url` | Editor | A signed link to the file that expires after 5 minutes |
| `GET /api/v1/media/:id` | Anyone | The image, **only** if it is `APPROVED` and its story is `PUBLISHED`; otherwise 404 |

The editor routes call database functions with the editor's own access token, so PostgreSQL decides who may act. Browsers send the token in an `authorization` header, so CORS now allows that header.

**Rules (enforced in PostgreSQL):**

- Images and chapters can only change while the story is `PENDING_APPROVAL` or `REJECTED` (Stage 5: also `DRAFT`). A change to a `REJECTED` story sends it back to `PENDING_APPROVAL` and is recorded in `story_reviews`.
- An image is approved only after an editor has saved a caption **and** alt text. AI suggestions are stored separately and never approve anything. Changing an approved image's text sends it back to `PENDING`.
- Rejecting an image requires a comment of at least 5 characters.
- A story cannot be approved or published while any of its chapter images is not approved.
- Every image action (upload, text edit, AI suggestion, approve, reject) is recorded in the append-only `media_reviews` table.
- Chapters are optional. If a story has chapters, the public page shows them (with approved images, captions and alt text) instead of `full_story`. `full_story` is unchanged.
- **Changed in Stage 5:** website deliveries include chapters with approved media URLs, and the partner API returns them with `include=chapters`.

**What goes to OpenAI:** an image is sent only when an editor clicks **Suggest caption** for it. Nothing is sent automatically.

**Production setup (later, with approval):** the migration creates the private `story-media` bucket in that project's Storage. No storage policies are added.

### Rolling back the Stage 3 database changes

Roll back the Stage 3 frontend and Worker first. Delete every file in the `story-media` bucket through the Storage API or dashboard, then run `supabase/rollback/20261218000001_down.sql`. It stops without changing anything if files remain. It **deletes image records, captions, chapters and image history**, restores the Stage 2 `review_story()`, and removes the empty bucket. Then remove `supabase/migrations/20261218000001_media_and_chapters.sql`. Run it before any Stage 2 or Stage 1 rollback script.

## Integrations and security (Stage 4)

**Admin access.** Admin routes (`/api/v1/manage`, `/api/v1/generate`, `/api/v1/deliver`) accept either:

- a signed-in Supabase user whose `profiles.role` is `admin` (`authorization: Bearer <access token>`). PostgreSQL checks the role. The **API & Admin** tab uses this; it no longer asks for the admin secret.
- the shared `x-admin-secret` header, kept for scripts. It is compared in constant time.

New admin actions: `list_keys` and `revoke_key` (partner read keys). A revoked key stops working immediately.

**Audit log.** Partner key and website integration changes (create and revoke), and refused webhook registrations, are recorded in `admin_audit_log` with the actor (admin user or `admin_secret`), action, target and time. It is append-only; only admins can read it.

**CORS.**

| Routes | Browser access |
|---|---|
| Public: `GET /api/v1/health`, `GET /api/v1/stories`, `GET /api/v1/media/:id` | Origins in `CORS_ORIGIN` (default `*`) |
| Admin and editor: `/api/v1/manage`, `/generate`, `/deliver`, `/api/v1/media/upload`, `/suggest`, `/preview-url` | Only origins listed in `ALLOWED_ORIGIN`. If it is not set, same-origin only. |

Before deploying, set `ALLOWED_ORIGIN` on the Worker to the admin site's origin (for example `https://stories.example.org`), unless the admin site is served from the Worker's own origin.

**Outbound URL rules (SSRF protection).** Website integration endpoints must:

- use `https` on the standard port, with no username or password in the URL;
- use a public domain name: IP addresses, `localhost`, and `.local`, `.localhost`, `.internal`, `.home.arpa`, `.lan`, `.intranet` names are refused.

- not use wildcard-DNS services (`nip.io`, `sslip.io`, `localtest.me`, `lvh.me`, `rbndr.us` and similar);
- resolve, over DNS-over-HTTPS, only to public addresses. Every A and AAAA record is checked; private, loopback, link-local, carrier-grade NAT, benchmarking, documentation, multicast, reserved, IPv4-mapped, NAT64, 6to4 and Teredo addresses are refused. A lookup error or timeout refuses the URL (fails closed).

The URL and its DNS are checked when an integration is created **and again before every delivery**, so older stored URLs and names whose DNS changes later are covered. Deliveries do not follow redirects (a redirect counts as a failed attempt) and time out after 15 seconds. Only the destination's status code is stored for a failed delivery, never its response text, and at most 64 KB of a response is read. The legacy main-site delivery uses the same redirect, timeout and response rules.

**DNS rebinding:** the Worker checks DNS, then `fetch` resolves the name again, and Workers cannot pin `fetch` to a checked address. A name that switches to an internal address in between still cannot reach it: Cloudflare refuses Worker requests to private, loopback and link-local ranges (error 1016), and to IP literals (error 1003), on every deployed Worker. Since Stage 5 the Worker also sets the `global_fetch_strictly_public` compatibility flag, so all its requests go over the public internet. What remains possible is a name switching to a *different public* server, which only an admin-registered endpoint could do.

**Check URLs** (admin tab, action `check_integrations`) re-checks every active website's URL and DNS without sending anything, and shows recent failed or stopped deliveries, so endpoints affected by these rules are visible instead of failing quietly.

**Errors.** Public routes return generic error messages; details go to the Worker log. Admin routes keep detailed errors.

**Partner webhooks are deprecated.** Nothing was ever delivered to them. `add_webhook` now returns `410 Gone`, and `partner_webhooks` is read-only for every role. Existing rows are kept. Use website integrations instead. The table will be dropped in a later stage once production data is confirmed empty or exported.

**Local test mode.** `LOCAL_TEST_MODE=true` lets deliveries go to `http://127.0.0.1`/`localhost` for local tests. It is ignored unless `SUPABASE_URL` itself is local. Never set it in production.

**Open sign-up** is an Auth dashboard setting; RELEASE_CHECKLIST.md step 17 turns it off. Stage 5 adds application rate limits. New accounts get the `researcher` role, which sees only what the public sees.

### Stage 4 review fixes

- **Atomic audit:** partner key and website integration create/revoke run in PostgreSQL functions (`admin_create_api_key`, `admin_revoke_api_key`, `admin_create_integration`, `admin_revoke_integration`; service role only) that make the change and write its audit row in one transaction. If either fails, neither happens. The Worker can no longer insert audit rows directly.
- **Revokes:** an unknown ID returns 404, an already-revoked one 409; neither writes an audit row.
- **Signed-out sessions:** the admin check (`admin_session_status()`) requires the Supabase session to still exist, so a token stops working as soon as the admin signs out (401 "session has ended"). Demotions still apply immediately.
- **More audit coverage:** role changes (`set_user_role`, with old and new role), story generation (`/generate`, `generate_now`) and delivery runs (`deliver_websites`, `/deliver`) are recorded. Failed admin logins are written to the Worker log only, so they cannot flood the append-only table.
- **ADMIN_SECRET throttling:** after 10 failed attempts from one client (by `cf-connecting-ip`) or 100 from all clients within 15 minutes, the secret is refused with 429 (`retry-after: 900`) without even being compared, including the correct secret. Signed-in admins are never throttled. Counters live in `admin_secret_failures` and are deleted after a day. An attacker can therefore lock the secret path for 15 minutes; admins can still sign in.
- **Admin check unavailable:** if Supabase cannot be reached during the admin check, the answer is 503, not 401.
- **Service-only tables:** `anon` and `authenticated` have no privileges on `api_keys`, `website_integrations`, `website_delivery_queue`, `story_delivery_queue` and `partner_webhooks` (row-level security does not cover TRUNCATE).

Rollback: `supabase/rollback/20261220000001_down.sql` (run before the Stage 4 rollback). It never deletes audit rows: if any use the newer actions, the wider action check is kept.

### Rolling back the Stage 4 database changes

Roll back the Stage 4 Worker and frontend first. Run `supabase/rollback/20261220000001_down.sql` (review fixes), then `supabase/rollback/20261219000001_down.sql`; the second refuses to run while the review fixes are still applied. It **preserves the admin audit log**: the table, with all rows, indexes and append-only triggers, moves into the private schema `audit_archive` under a timestamped name (for example `audit_archive.admin_audit_log_20261220_101500123`), which the API cannot reach. Nothing is deleted; repeated rollbacks create separate archives. It also makes `partner_webhooks` writable again (its rows were never changed). Then remove the two migration files. Run these before any Stage 3, 2 or 1 rollback script.

## Story lifecycle, media library and delivery (Stage 5)

Migrations `20261221000001_story_lifecycle.sql`, `20261221000002_media_library.sql`, `20261221000003_rate_limits.sql` and `20261224000001_delivery_compatibility.sql`.

### Lifecycle

```
DRAFT --submit--> PENDING_APPROVAL --approve--> APPROVED --publish (now or scheduled)--> PUBLISHED
                        |   ^                       |                                        |
                        |   +------edit-------------+--reject--> REJECTED --edit--> PENDING   |
                        +--reject--> REJECTED                                                 |
PUBLISHED --unpublish (comment required)--> APPROVED <----------------------------------------+
```

- **Write** (`#/new`): editors write a story by hand; it is saved as `DRAFT` (or submitted straight to review). Drafts are visible to editors only.
- **AI generation** (Admin → Story Generation Studio) creates `PENDING_APPROVAL` drafts from either a factual brief, source material and optional testimonies, or ReliefWeb research. The model is instructed to use only the information supplied: no invented people, names, quotes, numbers, dates or outcomes. Testimonies are quoted verbatim only when the admin confirms that the people quoted consented (`testimony_consent`); otherwise they are summarised without names. Generation retries temporary OpenAI failures (rate limits, 5xx, timeouts) with backoff and returns a clear error if it still fails.
- **Consent.** A story cannot be approved, scheduled or published until an editor records how consent was obtained (`set_story_consent`, at least 10 characters). Withdrawing consent from a published or scheduled story unpublishes it at once. Consent notes are internal and never public or delivered. Stories that were already published before this migration are not unpublished; record their consent from the Published tab.
- **Scheduling.** An approved story can be given a future publication time (`schedule_story`). The cron publishes due stories every 5 minutes (`publish_due_stories`), so a story goes live within 5 minutes of its time, and only if it is still approved, still has consent and its media is still approved. Clearing the time cancels the schedule.
- **Featured.** Editors can feature a published story; featured stories lead the public page and can be requested with `featured=true`.
- **Unpublish** returns a story to `APPROVED` (comment required) and removes it from the public site at once.
- **History.** Every create, edit, submit, approve, reject, publish, unpublish, schedule, feature and consent action is recorded in the append-only `story_reviews`.

All of this is enforced in PostgreSQL functions (`create_story_draft`, `update_story_draft`, `submit_story`, `review_story`, `schedule_story`, `set_story_featured`, `set_story_consent`); the frontend only shows what the database allows.

### Public site

- `#/`: featured stories, full-text search (`search_public_stories`, English stemming, `websearch` syntax), category filters, paging.
- `#/story/:id`: one story (`get_public_story`) with chapters, approved photos and videos, captions, a link to its source if it is a normal web link, and up to three related stories (`get_related_stories`, same category first).
- Only `PUBLISHED` stories are returned by any public function or the partner API. Drafts, pending, approved-but-unpublished and rejected stories return nothing, also by direct link.

### Media

- Images: JPEG, PNG or WebP up to 5 MB. Video: MP4 or WebM up to 25 MB. The type is detected from the file's bytes, not its name or the browser's claim. At most 40 files per story.
- Editors upload several files at once, preview them (signed links that expire after 5 minutes), caption them, approve or reject them, **replace** a file (the new file keeps the caption, takes over its chapter placements, and must be approved again) and **remove** a file (soft delete: status `REMOVED`, taken out of chapters, the stored object is deleted; history is kept).
- Every photo or video needs a caption and a text description before approval. AI caption suggestions are available for images only, and are suggestions until an editor saves them.
- **Media library** (`#/media`): every file across stories, filterable by status, type and text.
- Public files are served by `GET /api/v1/media/:id` only when the file is approved and its story published, with Range support for video, `x-content-type-options: nosniff` and a restrictive content security policy.

### Publishing and delivery

Websites are sent events when a story is **published** or **unpublished**, never when it is created or edited:

| Header | Value |
|---|---|
| `x-api-key` | the website's key |
| `x-gdof-event` | `story.published` or `story.unpublished` |
| `idempotency-key` | `<delivery id>:<revision>`; the same value is sent on every retry of one event |

```json
{
  "event": "story.published",
  "delivery_id": "…",
  "revision": 2,
  "story": {
    "id": "…", "category_slug": "education-bursaries", "title": "…", "summary": "…",
    "full_story": "…", "external_reference_url": "https://…", "status": "PUBLISHED",
    "is_featured": false, "published_at": "…", "created_at": "…", "updated_at": "…",
    "cover_image_path": "https://WORKER/api/v1/media/…",
    "chapters": [{ "chapter_number": 1, "heading": "…", "body": "…", "media_path": "https://WORKER/api/v1/media/…", "media_type": "image/jpeg", "caption": "…", "alt_text": "…" }]
  }
}
```

- One queue row per story and website. Publishing again (after an unpublish) reuses the row with a higher `revision`, so a website never receives duplicates of the same version and can ignore older revisions.
- `story.unpublished` carries the story `id`; the website should hide or delete its copy.
- **Event format per website** (`website_integrations.event_format`): websites registered before this release are `legacy`. They receive published stories labelled `story.created`, as before, and no unpublish notices (those rows become `SKIPPED`). New websites are `v2`. Admins switch a website in **Admin → Partner websites** (`set_integration_format`, audited). See PARTNER_INTEGRATION.md.
- Media paths become absolute URLs when `PUBLIC_API_BASE_URL` is set; otherwise they are paths relative to the Worker.
- Retries: 5 minutes, then doubling up to 6 hours between attempts; after 8 failures the row is `DEAD`. Admin → Check URLs shows waiting, retrying and stopped deliveries for each website.
- A delivery row is only sent if its story is still published when it is claimed; rows queued under the old behaviour (`story.created`) are never sent.
- **One-time effect of the migration:** existing queue rows whose story is currently published are turned into `story.published` events and sent once by the next delivery run, even if the website already received that story as `story.created`.

### Rate limits

Counted per key in PostgreSQL (`rate_limit_hit`, fixed windows). Over the limit returns 429 with `retry-after`. If the counter cannot be reached the request is allowed and the failure is logged.

| Bucket | Limit |
|---|---|
| Partner API, per key | 120 per minute |
| Public media, per client IP | 600 per minute |
| AI caption suggestions, per editor | 20 per 10 minutes |
| Media uploads, per editor | 60 per 10 minutes |
| Story generation, per admin | 30 per hour |

### Tests

- `npm test`: 65 unit and route tests (validation, crypto, SSRF rules, OpenAI retries, media sniffing, delivery payloads, CORS, every route's auth and errors).
- `npm run test:db`: 99 pgTAP assertions (lifecycle rules, consent, scheduling, privacy of drafts, delivery events and revisions, media rules, grants and RLS regressions).
- `npm run test:e2e`: a full run through the Worker: create, submit, approve, consent, upload, publish, deliver to a mock website, unpublish, scheduled publish, partner API.
- **Admin → Check AI services** (`check_ai_services`) confirms the OpenAI key and model (`GET /v1/models/<model>`) and the ReliefWeb application name, without generating anything. ReliefWeb only accepts application names it has approved (HTTP 403 otherwise).
- Partner API: an unknown `category` returns an empty list, as before Stage 5.
- CI (`.github/workflows/ci.yml`) runs lint, unit tests, build and the Worker bundle, and in a second job the database and end-to-end tests against a local Supabase.

### Rolling back the Stage 5 database changes

Roll back the Stage 5 Worker and frontend first, then run in this order:

1. `supabase/rollback/20261224000001_down.sql` (delivery compatibility)
2. `supabase/rollback/20261221000003_down.sql` (rate limits)
3. `supabase/rollback/20261221000002_down.sql` (media library)
4. `supabase/rollback/20261221000001_down.sql` (lifecycle)

Then mark them as not applied, so they can be applied again later: `npx supabase migration repair --status reverted 20261224000001 20261221000003 20261221000002 20261221000001` (add `--remote` for production). This sequence, including re-applying, was rehearsed locally on production-shaped data with no change to existing rows.

They restore the Stage 4 functions and the old create-time delivery triggers. They **keep** all added columns, widened status checks, review and media history, and queue rows, so no data is lost; `DRAFT` stories and `REMOVED` media stay in the table but the older code ignores them. Run them before any Stage 4 rollback script.
