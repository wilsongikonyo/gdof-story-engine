# Read-only public preview (no cron)

`wrangler.preview.toml` deploys the public site as a **separate** Worker,
`gdof-story-engine-preview`. It is not the production release
(see RELEASE_CHECKLIST.md for that) and leaves `wrangler.toml` untouched.

| Safeguard | How |
|---|---|
| Cannot replace production | Different Worker name |
| No scheduled publishing or delivery | `[triggers] crons = []`; `PUBLIC_SITE_ONLY="true"` also makes the scheduled handler do nothing |
| No staff, generation, media or delivery actions | `PUBLIC_SITE_ONLY="true"`: every non-GET `/api/*` request gets 503 |
| No staff sign-in on the site | Built with `npm run build:preview` (`VITE_PUBLIC_SITE_ONLY=true`, from `.env.public-preview`) |
| Not on the public domain | No routes or custom domains; only the `*.workers.dev` address |
| No secrets | Give this Worker no secrets at all |

## Variables

Build time (public, end up in the browser), from `.env.local`:

- `VITE_SUPABASE_URL`: required.
- `VITE_SUPABASE_ANON_KEY`: required (the public anon key, never the service-role key).
- `VITE_PUBLIC_SITE_ONLY=true`: set by `.env.public-preview`.
- `VITE_API_BASE_URL`: leave empty (site and Worker share one address).

Worker (`wrangler.preview.toml` `[vars]`, not secret): `PUBLIC_SITE_ONLY`, `CORS_ORIGIN`.
Worker secrets: **none**.

## Database requirement

The public pages call the Supabase functions `search_public_stories`,
`get_public_story`, `get_related_stories` (migration 20261221000001) and
`get_public_story_chapters` (20261218000001 / 20261221000002). Until those
migrations are applied to the Supabase project the site points at, the
home page loads but shows an error instead of stories. Nothing is written.

## Commands (owner only, after approval)

```
npm run check:preview      # local build + dry run, uploads nothing
npm run deploy:preview     # deploys gdof-story-engine-preview
npx wrangler delete --name gdof-story-engine-preview   # removes only the preview Worker
```
