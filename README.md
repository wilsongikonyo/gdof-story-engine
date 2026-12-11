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
- \`POST /api/v1/manage\`: admin actions \`generate_now\`, \`create_key\`, \`create_integration\`, \`list_integrations\`, \`revoke_integration\`, \`deliver_websites\`, \`add_webhook\`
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
6. The queue delivers independently to each active website every five minutes. Delivery records are tracked separately; failed deliveries are retried. Revoking an integration disables future delivery.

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

The actual `story` object contains the complete Story Engine story record. A successful delivery means the destination accepted it for review; it does not mean the destination published it.

The existing `GET /api/v1/stories` endpoint and its read-only partner keys remain separate from website delivery credentials.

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
