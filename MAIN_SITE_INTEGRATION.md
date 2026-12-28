# Story Engine → GDOF main website

How published stories reach https://globaldevelopmentopportunityfoundation.org.
The main website's copy of this contract is in its repository
(`docs/STORY_ENGINE_INTEGRATION.md`). Both must stay the same.

## Who does what

- **Story Engine** (this repository) is the only place stories are written,
  reviewed, approved, published, featured and unpublished.
- **Main website** (`gdof-foundation-website`) receives published stories and
  shows them on its program pages. It never edits them.

## Connection

| Setting | Value |
|---|---|
| Endpoint | `POST https://globaldevelopmentopportunityfoundation.org/api/story-ingest` |
| Registered in | Story Engine → Admin → Partner websites, event format **v2** |
| Key | Generated there once. Stored encrypted in the Story Engine, and as the secret `GDOF_STORY_ENGINE_API_KEY` on the main website. |
| Sent by | The Story Engine Worker's 5-minute schedule |

`MAIN_SITE_INGEST_URL` and `MAIN_SITE_INGEST_SECRET` (the older single-site
delivery) must **not** be set in production: the main website is a partner
website now, and setting both would send every story twice.

## Request

Headers:

| Header | Value |
|---|---|
| `content-type` | `application/json` |
| `x-api-key` | the shared key |
| `x-gdof-event` | `story.published` or `story.unpublished` |
| `idempotency-key` | `<delivery id>:<revision>`, the same for a repeated delivery |

Body:

```json
{
  "event": "story.published",
  "delivery_id": "uuid of the queue row (one per story and website)",
  "revision": 3,
  "story": { }
}
```

`revision` starts at 1 and goes up by one for every change sent about that
story (publish, feature, unfeature, unpublish, republish). **The receiver keeps
only the highest revision it has seen** and ignores anything older or equal.

### `story.published`: `story` fields (all public)

| Field | Notes |
|---|---|
| `id` | Story Engine story id (UUID). The receiver's unique key. |
| `category_slug` | One of the 7 GDOF program slugs |
| `title`, `summary`, `full_story` | Plain text. `full_story` paragraphs are separated by blank lines. |
| `is_featured`, `featured_at` | Featured flag and when it was set (null when not featured) |
| `published_at`, `created_at`, `updated_at` | ISO 8601 times |
| `cover_image_path` | Absolute `https://engine.globaldevelopmentopportunityfoundation.org/api/v1/media/<id>` URL, or null |
| `chapters[]` | `chapter_number`, `heading`, `body`, `media_path` (absolute URL, **approved media only**, otherwise null), `media_type`, `caption`, `alt_text` |
| `media`, `external_reference_url`, `status` | Legacy public fields; the main website does not need them |

Never present, by design: source notes, verification notes, consent records,
review history and comments, creator or reviewer identities, generation mode,
keys. The payload comes from the database function `story_public_payload`,
which lists its fields explicitly; `tests/unit/deliveryContract.test.js` and
`supabase/tests/database/005_featured_and_privileges.test.sql` fail if that
changes.

### `story.unpublished`

`story` is only `{ "id": "...", "status": "APPROVED" }`. The receiver hides the
story and deletes its copy of the text. Sent when a story is unpublished or
its consent is withdrawn.

## Response

- Any `2xx` means "received". A repeat or an older revision should also get
  `200` (for example `{"ok": true, "duplicate": true}`), so it is not retried.
- Anything else is retried after 5, 10, 20, 40 … minutes (at most 6 hours
  apart). After 8 failed attempts the delivery is marked **DEAD** in Admin →
  Partner websites, where it can be queued again.
- Redirects are not followed. Response bodies are never stored.

## When messages are sent

| Action in the Story Engine | Message |
|---|---|
| Publish (now or at the scheduled time) | `story.published`, revision + 1 |
| Feature or unfeature a published story | `story.published`, revision + 1 |
| Unpublish (reason required) or consent withdrawn | `story.unpublished`, revision + 1 |
| Republish after editing | `story.published`, revision + 1 |

Published stories cannot be edited in place: editors unpublish, edit, get the
story approved again and republish.

## Switching it off

- Story Engine → Admin → Partner websites → **Revoke** the main website: no
  more deliveries.
- Or delete the main website's `GDOF_STORY_ENGINE_API_KEY` secret: its
  endpoint answers 503 and deliveries wait and retry.
