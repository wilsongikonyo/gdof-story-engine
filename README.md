# GDOF Story Engine API

Cloudflare Worker backend for the GDOF Impact Stories application.

## Architecture

- ReliefWeb API: source research
- OpenAI Responses API: evidence-grounded draft generation
- Supabase: stories, website integrations, encrypted credentials and per-website delivery queue
- GDOF main website: editorial review and publication

Generated stories are always inserted with \`status = PENDING_APPROVAL\`. The Worker never publishes them.

## 1. Apply the Supabase migration

Run \`supabase/migrations/202612050001_partner_api_and_webhooks.sql\` and then \`supabase/migrations/202612110001_multi_website_integrations.sql\` in the Supabase SQL Editor after the initial stories schema migration.

The existing schema must contain:
- \`stories(category_slug, generation_mode, title, summary, full_story, media, external_reference_url, status, created_at)\`
- \`story_delivery_queue(story_id, payload, delivery_status, attempt_count, last_error, main_site_story_id, delivered_at)\`

The existing trigger should enqueue every inserted story for delivery.

## 2. Configure Cloudflare

Install Wrangler if needed:

\`\`\`bash
npm install --save-dev wrangler
npx wrangler login
\`\`\`

Set secrets (do not put secret values in wrangler.toml or frontend .env files):

\`\`\`bash
npx wrangler secret put OPENAI_API_KEY
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put RELIEFWEB_APPNAME
npx wrangler secret put API_KEY_ENCRYPTION_SECRET
\`\`\`

For local development, create \`.dev.vars\` (never commit it):

\`\`\`dotenv
OPENAI_API_KEY=...
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
ADMIN_SECRET=...
RELIEFWEB_APPNAME=...
API_KEY_ENCRYPTION_SECRET=...
\`\`\`

Deploy:

\`\`\`bash
npx wrangler deploy
\`\`\`

## 3. Endpoints

- \`GET /api/v1/health\`: health check
- \`GET /api/v1/stories?limit=5\`: published stories; requires partner \`x-api-key\`
- \`POST /api/v1/manage\`: admin actions \`generate_now\`, \`create_key\`, \`create_integration\`, \`list_integrations\`, \`check_integrations\`, \`revoke_integration\`, \`deliver_websites\`, \`list_keys\`, \`revoke_key\` (\`add_webhook\` is deprecated and returns 410)
- \`POST /api/v1/generate\`: generate a draft from ReliefWeb research
- \`POST /api/v1/deliver\`: manually retry pending delivery queue entries

Admin endpoints require \`x-admin-secret\`. Partner API keys are returned once and stored as SHA-256 hashes.

## 4. Test

\`\`\`bash
curl https://YOUR-WORKER-DOMAIN/api/v1/health
\`\`\`

Generate a draft:

\`\`\`bash
curl -X POST https://YOUR-WORKER-DOMAIN/api/v1/manage \\
  -H "content-type: application/json" \\
  -H "x-admin-secret: YOUR_ADMIN_SECRET" \\
  -d '{"action":"generate_now"}'
\`\`\`

List published stories:

\`\`\`bash
curl https://YOUR-WORKER-DOMAIN/api/v1/stories?limit=5 \\
  -H "x-api-key: YOUR_PARTNER_API_KEY"
\`\`\`

## Independent website integrations

1. Apply the multi-website migration above.
2. Set `API_KEY_ENCRYPTION_SECRET` as a Cloudflare Worker secret before creating integrations. Generate a strong random value (for example, `openssl rand -hex 32`) and keep it private. It encrypts API credentials that Story Engine needs for outbound delivery.
3. In the Story Engine Admin tab, register each destination website with its name and HTTPS story-ingestion endpoint.
4. Copy the API key shown once and configure it as a server-side secret on that destination website. Never put it in browser JavaScript or a public frontend variable.
5. The destination endpoint must accept `POST` JSON with `x-api-key`, `x-gdof-event: story.created`, and `idempotency-key` headers. It should authenticate the key, save the story as pending editorial review, and return a 2xx response such as `{"story_id":"...","status":"PENDING_APPROVAL"}`.
6. The queue delivers independently to each active website every five minutes. Delivery records are tracked separately. Revoking an integration disables future delivery.

### Delivery statuses and retries

| Status | Meaning |
|---|---|
| `PENDING` | Waiting for its first attempt |
| `SENDING` | Claimed by a Worker run. If a run dies, the row is reclaimed after 15 minutes. |
| `DELIVERED` | The destination returned 2xx |
| `FAILED` | Will be retried at `next_attempt_at`: 5 min, then 10, 20, ... up to 6 hours apart |
| `DEAD` | Failed 8 times; no more retries. Reset it to `PENDING` with `attempt_count = 0` to try again. |

The Worker claims rows through the `claim_website_deliveries()` database function, which only returns rows for active, non-revoked integrations and locks them so two runs never send the same row.

Example event body:

```json
{
  "event": "story.created",
  "delivery_id": "unique-delivery-id",
  "story": {
    "id": "story-id",
    "title": "Story title",
    "summary": "Story summary",
    "full_story": "Full story text",
    "status": "PENDING_APPROVAL"
  }
}
```

The actual `story` object contains the Story Engine story record, except the internal `source_notes` and `verification_notes` fields, which are never sent to websites. A successful delivery means the destination accepted it for review; it does not mean the destination published it.

The existing `GET /api/v1/stories` endpoint and its read-only partner keys remain separate from website delivery credentials.

## 5. Connect the React admin interface

After deployment, set the Worker base URL in the frontend project's local \`.env.local\` file:

\`\`\`dotenv
VITE_API_BASE_URL=https://YOUR-WORKER-SUBDOMAIN.workers.dev
\`\`\`

\`src/App.jsx\` reads this value as \`API_BASE_URL\` and uses it for the admin calls and the API example. When it is empty, requests go to the same origin, and the Vite dev server forwards \`/api\` to the local Worker.

Restart the Vite development server after changing \`.env.local\`. Never put \`OPENAI_API_KEY\`, \`SUPABASE_SERVICE_ROLE_KEY\`, or \`ADMIN_SECRET\` in a \`VITE_*\` variable.

The main GDOF website still needs its own authenticated story-ingestion endpoint before delivery can be enabled. Configure \`MAIN_SITE_INGEST_URL\` and \`MAIN_SITE_INGEST_SECRET\` only after that endpoint is implemented and tested.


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
- Reviewing does not change website delivery: websites still receive each new story once, when it is created.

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

**Where images live.** Files are stored in a **private** Supabase Storage bucket, `story-media` (JPEG, PNG or WebP, up to 5 MB), created by the Stage 3 migration. The bucket has **no storage policies**: browsers cannot read or write it. Only the Worker, using the service role, touches the files:

| Route | Who | What it does |
|---|---|---|
| `POST /api/v1/media/upload` | Editor (Supabase sign-in token) | Checks the file's real type from its bytes and the 5 MB limit, stores it, registers it as `PENDING` |
| `POST /api/v1/media/suggest` | Editor | Sends **that one image** to OpenAI and stores the result as a **suggestion** only |
| `POST /api/v1/media/preview-url` | Editor | A signed link to the file that expires after 5 minutes |
| `GET /api/v1/media/:id` | Anyone | The image, **only** if it is `APPROVED` and its story is `PUBLISHED`; otherwise 404 |

The editor routes call database functions with the editor's own access token, so PostgreSQL decides who may act. Browsers send the token in an `authorization` header, so CORS now allows that header.

**Rules (enforced in PostgreSQL):**

- Images and chapters can only change while the story is `PENDING_APPROVAL` or `REJECTED`. A change to a `REJECTED` story sends it back to `PENDING_APPROVAL` and is recorded in `story_reviews`.
- An image is approved only after an editor has saved a caption **and** alt text. AI suggestions are stored separately and never approve anything. Changing an approved image's text sends it back to `PENDING`.
- Rejecting an image requires a comment of at least 5 characters.
- A story cannot be approved or published while any of its chapter images is not approved.
- Every image action (upload, text edit, AI suggestion, approve, reject) is recorded in the append-only `media_reviews` table.
- Chapters are optional. If a story has chapters, the public page shows them (with approved images, captions and alt text) instead of `full_story`. `full_story` is unchanged.
- Partner websites and the partner API do **not** receive images or chapters yet. Website payloads are unchanged.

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

**Remaining DNS limit:** the Worker checks DNS, then `fetch` resolves the name again. A destination that changes its DNS in the instant between the two (DNS rebinding) is not detected; Workers cannot pin `fetch` to a checked address. Only admins can register endpoints.

**Check URLs** (admin tab, action `check_integrations`) re-checks every active website's URL and DNS without sending anything, and shows recent failed or stopped deliveries, so endpoints affected by these rules are visible instead of failing quietly.

**Errors.** Public routes return generic error messages; details go to the Worker log. Admin routes keep detailed errors.

**Partner webhooks are deprecated.** Nothing was ever delivered to them. `add_webhook` now returns `410 Gone`, and `partner_webhooks` is read-only for every role. Existing rows are kept. Use website integrations instead. The table will be dropped in a later stage once production data is confirmed empty or exported.

**Local test mode.** `LOCAL_TEST_MODE=true` lets deliveries go to `http://127.0.0.1`/`localhost` for local tests. It is ignored unless `SUPABASE_URL` itself is local. Never set it in production.

**Not covered yet:** platform rate limiting (Cloudflare bindings or firewall rules) and disabling open sign-up (an Auth setting). New accounts get the `researcher` role, which sees only what the public sees.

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
