# AI providers

The Story Engine can use **OpenAI**, **Anthropic Claude**, **Google Gemini** or a
**self-hosted open-source model** through any OpenAI-compatible endpoint (Ollama,
vLLM, LM Studio). This is Phase 1: providers are chosen with Worker settings.
Phase 2 will add a screen in Admin for the same choices.

**Nothing changes until you configure it.** With no new settings, every task
uses OpenAI and `OPENAI_MODEL`, exactly as before.

## The four tasks

Each task has its own list of approved providers. A task **only ever uses the
providers in its own list**, so material is never sent to a provider you have
not approved for that kind of material.

| Task | Setting | What is sent to the provider |
|---|---|---|
| Story drafting (manual briefs) | `AI_DRAFTING_PROVIDERS` | Briefs, source material and **testimonies** |
| Research and document analysis | `AI_RESEARCH_PROVIDERS` | ReliefWeb reports |
| Image captioning | `AI_CAPTIONING_PROVIDERS` | Story **photographs** |
| Editorial refinement | `AI_REFINEMENT_PROVIDERS` | Reserved for the refinement feature |

The value is an ordered list of `provider:model`. The first entry is the
primary, and the others are the only fallbacks that task may use.

```toml
# wrangler.toml, under [vars] (plain settings, not secrets)
AI_DRAFTING_PROVIDERS   = "openai:gpt-6.2-sol"
AI_RESEARCH_PROVIDERS   = "openai:gpt-6.2-sol, anthropic:claude-sonnet-5-6, gemini:<model>"
AI_CAPTIONING_PROVIDERS = "openai:gpt-6.2-sol"
```

- **Provider names:** `openai`, `anthropic`, `gemini` and `compatible` (self-hosted).
- **The text after the first colon is the model.** Ollama tags work, for example `compatible:llama3.1:8b`.
- **An empty value (`""`) turns AI off for that task.**
- **Put these in `wrangler.toml`.** `wrangler deploy` removes plain settings that were added only in the Cloudflare dashboard.

## Credentials: Worker secrets only

Keys are never stored in the database, never sent to the browser, and never
written to logs. Admin shows only whether each provider is configured.

| Provider | Secrets |
|---|---|
| OpenAI | `OPENAI_API_KEY` |
| Anthropic Claude | `ANTHROPIC_API_KEY` |
| Google Gemini | `GEMINI_API_KEY` (sent in a header, never in the URL) |
| Self-hosted | The `AI_COMPAT_VPC` binding plus `AI_COMPAT_VPC_BASE_URL` (see below), and optionally `AI_COMPAT_API_KEY` |

Add a secret with `npx.cmd wrangler secret put NAME --name gdof-story-engine-api`.

**In production, the other providers always use their official addresses.**
The `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` and `GEMINI_BASE_URL` overrides
are ignored in production. They work only for a local test server, and only in
local test mode, which itself requires a local Supabase.

## Self-hosted models: only through a Cloudflare binding

A Cloudflare Worker cannot fix a connection to an IP address it has checked.
`fetch()` always looks the name up again when it connects. So for a model
server at a public address, a DNS change could send testimonies, photographs
and the endpoint key to a different server, and nothing inside the Worker
could reliably prevent it.

For that reason:

- **In production, a self-hosted model is reached only through a Workers VPC
  binding named `AI_COMPAT_VPC`.** The binding sends traffic through a
  Cloudflare Tunnel to the one service registered for it. There is no public
  DNS lookup and no public endpoint.
- **A public `AI_COMPAT_BASE_URL` is ignored in production.** Admin → Check AI
  services says so. It is used only in local test mode, and only for
  `http://127.0.0.1` or `localhost`.
- **Redirects are never followed by any provider,** and answers larger than 2 MB are refused.

Setting it up (Workers VPC is in **beta** at Cloudflare):

1. Run `cloudflared` on the model server's network, and create a Cloudflare Tunnel.
2. In Cloudflare, register the model server (for example `http://ollama.internal:11434`) as a **VPC Service** on that tunnel.
3. Add the binding to `wrangler.toml` and set the path that requests use:
   ```toml
   [[vpc_services]]
   binding = "AI_COMPAT_VPC"
   service_id = "<the VPC service id>"

   [vars]
   AI_COMPAT_VPC_BASE_URL = "http://ollama.internal:11434/v1"
   ```
4. Optional: `AI_COMPAT_API_KEY`, if the model server checks a key.
5. Approve it for tasks, for example `AI_RESEARCH_PROVIDERS = "compatible:llama3.1:8b"`.

Other self-hosted options:
- `AI_COMPAT_JSON_MODE`:
  - `json_schema` (default) needs a server with structured outputs.
  - `json_object` and `none` describe the format in the instructions instead.
- `AI_COMPAT_VISION = "true"` only if the model can read images. Photographs are never sent to a self-hosted model without it.

## Fallback

The next approved provider is tried only when the current one fails for a
reason unrelated to the material:
- refused credentials
- quota or billing limit
- rate limit (after retries)
- outage or timeout
- model not available
- an answer that was cut off or in the wrong shape

**A refusal or a rejected request stops at once.** Another provider is never
used to get around it.

The whole attempt has a time limit of 150 seconds (`AI_TOTAL_TIMEOUT_MS`).

Every answer is checked against the expected format, whichever provider wrote it.
Every draft is still saved as `PENDING_APPROVAL`, and the editorial review,
consent and approval steps are unchanged.

## Records

- **Logs:** each provider attempt writes one log line (`"event":"ai_call"`) with:
  - task, provider and model
  - result and error type
  - whether it was a fallback
  - time taken and token counts

  It never includes prompts, story text, images or keys. View the lines with
  `npx.cmd wrangler tail gdof-story-engine-api` or in Cloudflare's Workers Logs.
- **The admin audit log** records the provider, the model and whether a fallback
  was used for each generated draft. None of this appears in public APIs or in
  stories delivered to websites.
- **Admin → Check AI services** lists each provider, whether it is configured,
  which tasks approve it, and whether each approved model is available.

Phase 2 adds a usage table and cost reports, using prices that an administrator
enters (prices are never hardcoded).
