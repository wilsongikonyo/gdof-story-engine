# Production release checklist

**State on 28 December 2026:**
- **Parts A and B (steps 1–7) are done.**
- **Step 8 and Parts C–G are still to do.**

Follow the remaining parts in order, and do not start a part until the one before
it is checked. Every command runs in **PowerShell**, in the project folder:

```powershell
cd C:\Users\Wilson\gdof-story-engine
```

## The two Supabase projects

| Project | Reference | Use |
|---|---|---|
| `gdof-story-engine` | `jirziwgkpmzijzmnalgz` | **Production** |
| `gdof-story-engine-staging` | `ijhqcezyjdqovplzqaiz` | Staging and the public preview only |

The Supabase tool on this computer is linked to **staging**. Every production
command below names production explicitly with `--remote=jirziwgkpmzijzmnalgz`.
Never run a production command without it.

## Pushing to `main` changes production straight away

Pushing to `main` does more than store code: it changes production immediately, with no confirmation.

- **This repository:** Supabase's GitHub integration applies any new file in `supabase/migrations/` to the **production** database. This shows as the "Supabase Preview" check.
  - Never push a migration to `main` that has not been through Part B's review.
  - Put new migrations on a branch and merge them only when you mean to release them.
- **Main website repository:** Cloudflare builds and **deploys the live website** after each push to its `main`.

## Production today (checked read-only on 28 December 2026)

- **Migrations:** all 15 are applied.
  - The 12 new ones were applied at 13:31 UTC on 28 December by the GitHub integration, when the reviewed branches were merged into `main`.
  - The result matches the local rehearsal exactly. `db push --dry-run` reports "Remote database is up to date".
- **Data:** unchanged.
  - 4 stories waiting for approval, 7 categories.
  - No users, no partner websites and no deliveries.
  - The private `story-media` bucket now exists.
- **Unused extras that nothing reads:** they're left alone.
  - the `partner_api_keys` table (row security on, no rules, so the public cannot read it)
  - 3 extra columns on `partner_webhooks`
  - Supabase's automatic security event trigger
- **No Story Engine Worker exists yet,** so nothing reads or delivers from this database.
- **Backups taken just after the update** are in `C:\Users\Wilson\gdof-backups\2026-12-28\story-engine-production\` (`schema.sql`, `data.sql`, `roles.sql`).
  - They hold private data: never upload them or copy them into a project folder.

## What this release changes

- **Database:** 12 migration files, applied in filename order:
  - `20261216000001`, `20261216000002`, `20261217000001`, `20261218000001`, `20261219000001`, `20261220000001`, `20261221000001`, `20261221000002`, `20261221000003`, `20261224000001`, `20261227000001`, `20261227000002`.
  - They add tables, columns and functions, replace triggers and remove unused default privileges.
  - They delete no stories, users or delivery records.
  - This was rehearsed locally on a copy with the same structure as production: every original row was unchanged.
- **New Cloudflare Worker `gdof-story-engine-api`:**
  - It serves the editors' site, the public stories site and the API at `https://engine.globaldevelopmentopportunityfoundation.org`.
  - It runs a schedule every 5 minutes for scheduled publishing and deliveries.
- **Main website:** receives published stories. See [MAIN_SITE_INTEGRATION.md](MAIN_SITE_INTEGRATION.md). Its own release steps are in its repository (`docs/STORY_ENGINE_RELEASE.md`).

---

## Part A — Preparation (production is not changed)

1. **Merge the reviewed code.**
   - On GitHub, merge the pull requests for `fix/worker-entry-exports` and then `feat/main-site-sync`, only after the CI checks show green ticks.
   - Then:
     ```powershell
     git checkout main
     git pull
     npm ci
     ```

2. **Check that everything builds and passes.** Start **Docker Desktop** first.
   ```powershell
   npm run check
   npm run test:db
   npm run test:e2e
   ```
   All three must end without errors. They use only this computer.

3. **Sign in to the tools.** Each opens a browser window.
   ```powershell
   npx supabase login
   npx wrangler login
   npx wrangler whoami
   ```
   - `whoami` must show the account that owns `globaldevelopmentopportunityfoundation.org`.
   - Do **not** run `supabase link`: production is named in each command instead.

## Part B — Production database

> **Steps 4–7 are done** (28 December 2026, see "Production today"). Start at step 8.
> Keep steps 4–7 as the procedure for any future migration.

4. **Back up production.** It asks for the production database password (Dashboard → Project Settings → Database).
   ```powershell
   mkdir "$HOME\Documents\gdof-backup-before-release"
   npx supabase db dump --remote=jirziwgkpmzijzmnalgz -f "$HOME\Documents\gdof-backup-before-release\schema.sql"
   npx supabase db dump --remote=jirziwgkpmzijzmnalgz --data-only -f "$HOME\Documents\gdof-backup-before-release\data.sql"
   ```
   - Both files must exist and must not be empty.
   - They contain private data: keep them out of the project folder and never upload them.

5. **Preview the database update.** This changes nothing.
   ```powershell
   npx supabase db push --remote=jirziwgkpmzijzmnalgz --dry-run
   ```
   - It must list **exactly the 12 files** named above, and nothing else.
   - **Never** add `--include-all` or `--include-seed`.
   - Never run `migration repair` for `20261216000001`: it is only partly there and must run in full.

6. **Update the database.**
   ```powershell
   npx supabase db push --remote=jirziwgkpmzijzmnalgz
   ```
   - Answer `Y`.
   - It must finish with no `ERROR` line. If it stops, go to "If something goes wrong".

7. **Check the result.** All read-only.
   ```powershell
   npx supabase migration list --remote=jirziwgkpmzijzmnalgz
   npx supabase db query --remote=jirziwgkpmzijzmnalgz --read-only -f scripts/production-preflight.sql
   ```
   - All 15 migrations show on both sides.
   - Rows 6–10 are `yes`.
   - There are still 4 stories `PENDING_APPROVAL`, 0 users and 0 deliveries.

8. **Close open sign-up and set password rules.** In the production Supabase dashboard → **Authentication**:
   - **Sign In / Providers:** turn **off** "Allow new users to sign up".
   - **Passwords:** minimum length **12**. Turn on leaked-password protection if your plan has it.
   - **URL Configuration:**
     - Site URL = `https://engine.globaldevelopmentopportunityfoundation.org`
     - Add the same address under Redirect URLs.

## Part C — Story Engine Worker (workers.dev address first)

9. **Confirm the website settings file.**
   - `.env.local` must contain `VITE_SUPABASE_URL=https://jirziwgkpmzijzmnalgz.supabase.co` and production's **publishable** (anon) key.
   - Never put the service-role key there.
   - Then publish:
     ```powershell
     npm run deploy
     ```
   - It runs all the checks again first and ends by printing the `workers.dev` address.
   - Until step 10 is done, the API answers "not configured", but it changes nothing.

10. **Add the Worker's secrets.** You type each value yourself; nobody else needs to see it.
    ```powershell
    npx wrangler secret put SUPABASE_URL
    npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
    npx wrangler secret put API_KEY_ENCRYPTION_SECRET
    npx wrangler secret put OPENAI_API_KEY
    npx wrangler secret list
    ```

    | Name | Where the value comes from |
    |---|---|
    | `SUPABASE_URL` | `https://jirziwgkpmzijzmnalgz.supabase.co` |
    | `SUPABASE_SERVICE_ROLE_KEY` | Production dashboard → Project Settings → API keys → secret / `service_role` key |
    | `API_KEY_ENCRYPTION_SECRET` | Run `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` and paste the result. **Never change it afterwards**: partner websites would stop receiving stories. Keep a copy in your password manager. |
    | `OPENAI_API_KEY` | Your OpenAI account → API keys |

    - `secret list` shows names only, never values.
    - Optional: `RELIEFWEB_APPNAME`, once ReliefWeb approves a name.
    - Optional: `ADMIN_SECRET`, for scripts only.
    - **Never set any of these:**
      - `LOCAL_TEST_MODE`
      - `ALLOWED_ORIGIN`: the site and API share one address.
      - `MAIN_SITE_INGEST_URL` and `MAIN_SITE_INGEST_SECRET`: the main website is connected as a partner website. Setting these as well would send every story twice.
    - `PUBLIC_API_BASE_URL` is already in `wrangler.toml`. Do not add it as a secret.

11. **Check it.**
    - `https://gdof-story-engine-api.<your-subdomain>.workers.dev/api/v1/health` should show `"ok":true`.
    - The home page loads. It shows no stories yet, because none is published.

12. **Create the first admin.**
    - Supabase dashboard → **Authentication → Users → Add user → Create new user**. Use your email and a strong password, and tick **Auto Confirm User**.
    - Then in **SQL Editor**, run this with your email:
      ```sql
      update public.profiles set role = 'admin'
       where id = (select id from auth.users where email = 'you@example.org');
      ```
    - Sign in at the workers.dev address → **Admin → Check AI services**. OpenAI should be ✓.

## Part D — Engine address

13. **Attach the address.** Cloudflare → **Workers & Pages** → `gdof-story-engine-api` → **Settings** → **Domains & Routes** → **Add** → **Custom domain** → `engine.globaldevelopmentopportunityfoundation.org`.
    - Cloudflare creates the DNS record and certificate itself.
    - Nothing else in DNS changes.
    - The main website is not affected.

14. Open `https://engine.globaldevelopmentopportunityfoundation.org/api/v1/health` and the home page. Both should work, with a valid padlock.

## Part E — Main website

15. Follow `docs/STORY_ENGINE_RELEASE.md` in the **`gdof-foundation-website`** repository.
    - **Already done on 28 December 2026:**
      - **The code is deployed.** Cloudflare deployed it automatically when it was merged into `main`; it's version `7e40246a`, and the earlier one was `ae1771c9`.
      - **It was checked live:**
        - the 7 program pages and the 4 existing stories are unchanged
        - the Grants Radar list is no longer public
        - all 7 secrets are kept, with the same database and media bindings
      - **The database is backed up.**
        - The export is in `C:\Users\Wilson\gdof-backups\2026-12-28\main-site-d1\`.
        - The Time Travel bookmark before any change is `00000175-00000000-0000514f-e6d972008d01972686a1c2888113ea06`.
    - **Still to do:** add the `engine_stories` table. Until then the site simply shows no Story Engine stories.

    Its story endpoint stays switched off (it answers 503) until Part F.

## Part F — Connect the two

16. **Register the main website.** Story Engine **Admin → Partner websites**:
    - Name: `GDOF main website`
    - Endpoint: `https://globaldevelopmentopportunityfoundation.org/api/story-ingest`
    - **Copy the key it shows**: it is shown only once.
    - Check that its event format says **v2**.

17. **Give the key to the main website.** In the `gdof-foundation-website` folder:
    ```powershell
    npx wrangler secret put GDOF_STORY_ENGINE_API_KEY
    ```
    Paste the key when asked. Then clear your clipboard.

18. **First story.**
    1. Review, record consent for, approve and publish one real story.
    2. Within about 5 minutes it appears on its program page on the main website.
    3. Feature it, then check that it shows as featured.
    4. Unfeature it.
    5. If you like, unpublish it (with a reason) and check that it disappears, then republish it.
    - **Admin → Partner websites** should show no failed deliveries.

19. **The 4 waiting stories** are reviewed like any other: approve, record consent and publish only the ones that are ready.

---

## If something goes wrong

- **Step 6 stops with an error.**
  - The files before the failing one stay applied, and nothing public depends on them yet.
  - Do not retry blindly. Copy the full message and ask your developer.
  - The rollback files in `supabase/rollback/` undo one migration at a time, newest first. They delete no data.
- **The Worker misbehaves (Part C or D):**
  - Run `npx wrangler rollback`.
  - Or, before Part F, delete the Worker. Its address simply stops answering; no other site depends on it yet.
  - To stop only the 5-minute schedule, remove the cron in Cloudflare → the Worker → **Settings → Triggers**.
- **Stop deliveries to the main website at once:**
  - Story Engine **Admin → Partner websites → Revoke**.
  - Or, in the main website folder, run `npx wrangler secret delete GDOF_STORY_ENGINE_API_KEY`. Its endpoint then answers 503, and deliveries wait and retry.
- **A delivery gave up (DEAD):** fix the cause, then **Admin → Partner websites → Send all published stories**. It sends dead deliveries again as a newer version.
- **Full return to before the release:**
  - The 28 December backups were taken just **after** the database update.
  - To undo the update itself, run the files in `supabase/rollback/` newest first (ask your developer). They delete no stories or audit records.
  - Then delete the Worker.
  - Restoring the backup files brings the database back to how it was on 28 December. Anything created after that is lost.
