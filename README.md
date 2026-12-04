# GDOF Story Engine API

Cloudflare Worker backend for the GDOF Impact Stories application.

## Architecture

- ReliefWeb API: source research
- OpenAI Responses API: evidence-grounded draft generation
- Supabase: stories, categories, API keys, webhooks and delivery queue
- GDOF main website: editorial review and publication

Generated stories are always inserted with \`status = PENDING_APPROVAL\`. The Worker never publishes them.

## 1. Apply the Supabase migration

Run \`supabase/migrations/202612050001_partner_api_and_webhooks.sql\` in the Supabase SQL Editor after the initial schema migration.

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
# Add these later, after the main website ingestion endpoint is ready:
# npx wrangler secret put MAIN_SITE_INGEST_URL
# npx wrangler secret put MAIN_SITE_INGEST_SECRET
\`\`\`

For local development, create \`.dev.vars\` (never commit it):

\`\`\`dotenv
OPENAI_API_KEY=...
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
ADMIN_SECRET=...
RELIEFWEB_APPNAME=...
# Configure only after the main website ingestion endpoint has been implemented:
# MAIN_SITE_INGEST_URL=https://YOUR-MAIN-SITE/api/story-ingest
# MAIN_SITE_INGEST_SECRET=...
\`\`\`

Deploy:

\`\`\`bash
npx wrangler deploy
\`\`\`

## 3. Endpoints

- \`GET /api/v1/health\`: health check
- \`GET /api/v1/stories?limit=5\`: published stories; requires partner \`x-api-key\`
- \`POST /api/v1/manage\`: admin actions \`generate_now\`, \`create_key\`, \`add_webhook\`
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

## Delivery integration contract

The main website must expose a server-side HTTPS endpoint at \`MAIN_SITE_INGEST_URL\` that accepts a JSON story payload and validates \`x-gdof-delivery-secret\`. It should create a pending editorial-review record and return JSON such as \`{"story_id":"...","status":"PENDING_APPROVAL"}\`.

The Worker marks the delivery queue item as DELIVERED when the endpoint returns a 2xx response. A 2xx response means accepted for editorial review, not published.


## 5. Connect the React admin interface

After deployment, set the Worker base URL in the frontend project's local \`.env.local\` file:

\`\`\`dotenv
VITE_API_BASE_URL=https://YOUR-WORKER-SUBDOMAIN.workers.dev
\`\`\`

In \`src/App.jsx\`, define:

\`\`\`js
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
\`\`\`

Change the admin fetch URL from:

\`\`\`js
fetch('/api/v1/manage', {
\`\`\`

to:

\`\`\`js
fetch(\`\${API_BASE_URL}/api/v1/manage\`, {
\`\`\`

The API example shown in the admin interface should also use \`\${API_BASE_URL}/api/v1/stories?limit=5\` instead of \`window.location.origin\`.

Restart the Vite development server after changing \`.env.local\`. Never put \`OPENAI_API_KEY\`, \`SUPABASE_SERVICE_ROLE_KEY\`, or \`ADMIN_SECRET\` in a \`VITE_*\` variable.

The main GDOF website still needs its own authenticated story-ingestion endpoint before delivery can be enabled. Configure \`MAIN_SITE_INGEST_URL\` and \`MAIN_SITE_INGEST_SECRET\` only after that endpoint is implemented and tested.
