# Partner websites: what changes in this release

Share this page with the people who run each partner website that receives GDOF stories.

## Summary

| | Before this release | After this release |
|---|---|---|
| When a story is sent | As soon as it was **created**, before any review | Only when GDOF **publishes** it |
| Drafts sent | Yes (status `PENDING_APPROVAL`) | **Never** |
| Unpublished stories | Not reported | Reported (v2 format only) |
| Photos and videos | Not included | Included as public links |

Nothing is required from partners on release day. Every website registered before the release keeps the **legacy** format, which their current code already accepts. Each partner moves to **v2** when ready, and a GDOF admin switches it on.

## Legacy format (default for existing websites)

A website set to legacy receives the same request it always has. The only difference is when it arrives: when a story is published.

```
POST <your endpoint>
x-api-key: <your key>
x-gdof-event: story.created
idempotency-key: <delivery id>:<revision>
content-type: application/json

{ "event": "story.created", "delivery_id": "…", "revision": 2, "story": { …story fields… } }
```

- `story.status` is now `"PUBLISHED"` (it used to be `"PENDING_APPROVAL"`).
- New fields are added (`is_featured`, `published_at`, `cover_image_path`, `chapters`, `revision`). Existing fields keep their names and meaning. If your code ignores unknown fields, nothing breaks.
- When GDOF unpublishes a story, **legacy websites are not told**. Remove it by hand if GDOF asks, or move to v2.

## v2 format (new websites, and partners who have upgraded)

Two events, distinguished by the `x-gdof-event` header and the `event` field:

| Event | What the website should do |
|---|---|
| `story.published` | Create the story, or update it if `story.id` already exists |
| `story.unpublished` | Hide or delete the story with that `story.id` |

```json
{
  "event": "story.published",
  "delivery_id": "…",
  "revision": 3,
  "story": {
    "id": "…", "category_slug": "education-bursaries", "title": "…", "summary": "…",
    "full_story": "…", "external_reference_url": "https://…", "status": "PUBLISHED",
    "is_featured": false, "published_at": "…", "created_at": "…", "updated_at": "…",
    "media": [],
    "cover_image_path": "https://<story engine>/api/v1/media/<id>",
    "chapters": [{ "chapter_number": 1, "heading": "…", "body": "…", "media_path": "https://…", "media_type": "image/jpeg", "caption": "…", "alt_text": "…" }]
  }
}
```

`story.unpublished` carries `{ "id": "…", "status": "APPROVED" }` as `story`.

## Rules for every partner endpoint

1. **Check `x-api-key`** against the key GDOF gave you. Keep it on your server only, never in browser code.
2. **Identify stories by `story.id`**, not by `delivery_id`. The same story can arrive again with a higher `revision` after GDOF edits and republishes it.
3. **Ignore older revisions.** If you already applied revision 3 of a story, ignore revision 2.
4. **Repeated messages are normal.** If your server does not answer with a 2xx status within 15 seconds, GDOF retries the same message (same `idempotency-key`) for up to about a day: 5, 10, 20 minutes and so on, up to 6 hours apart, 8 attempts in total.
5. **Answer 2xx** once the story is saved. You may return `{"story_id": "<your id>"}`; GDOF records it.
6. **Do not redirect.** Redirects count as failures. Use the final HTTPS address.
7. **Images and videos** are public links to GDOF's media server. You may show them directly or copy them. Always show the caption, and use `alt_text` as the image's alt attribute.

## One-time effects of the release

- **Drafts you received before.** Under the old behaviour you received every story at creation, including stories GDOF never approved. Please **remove any story you have not received as published**, or keep such stories unpublished. GDOF can tell you which story IDs are currently published, or you can check with the partner API below.
- **Published stories are sent once more.** Right after the release, every story that is already published is sent to your website once. Legacy websites get it as `story.created`, v2 websites as `story.published`. If your code creates a new record for every message instead of matching on `story.id`, you may get duplicates: match on `story.id`.

## Moving to v2

1. Update your endpoint to handle both events as described above. While you change it, legacy messages keep arriving.
2. Tell the GDOF admin. In **Admin → Partner websites** they click **Switch to v2 events** for your website. It takes effect on the next delivery, within 5 minutes.
3. If something goes wrong, the admin can switch you back to legacy at any time.

## Reading stories instead of receiving them

The read-only partner API is unchanged and backward compatible. It returns every field it returned before, plus new ones.

```
GET https://<story engine>/api/v1/stories?limit=5
x-api-key: <your partner API key>
```

Options: `limit` (1-50), `offset`, `category`, `featured=true`, `q` (search), `include=chapters` (with `limit` up to 10). Only published stories are ever returned. The service allows 120 requests per minute per key.
