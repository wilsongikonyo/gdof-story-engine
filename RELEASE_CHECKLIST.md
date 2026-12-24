# Production release checklist

The production release has **not** been done. Follow these steps in order. Every command runs in **PowerShell**, in the project folder:

```powershell
cd C:\Users\Wilson\gdof-story-engine
```

## What this release changes in production

- **Database:** 10 migration files, applied in filename order:
  `20261216000001`, `20261216000002`, `20261217000001`, `20261218000001`, `20261219000001`, `20261220000001`, `20261221000001`, `20261221000002`, `20261221000003`, `20261224000001`.
  - They add tables, columns and functions, and replace old triggers.
  - They delete no stories, users, keys, websites or delivery records. This was rehearsed locally on a copy shaped like production: every original row was unchanged afterwards.
- **Cloudflare Worker** `gdof-story-engine-api`: new code. It now also serves the website, from the same address as the API.
- **Partner websites:** stories are sent when published, never as drafts. Existing websites keep receiving the old `story.created` event (legacy format). See [PARTNER_INTEGRATION.md](PARTNER_INTEGRATION.md).
- **Short outage of the public story list.** The site that is live now reads stories in a way the new security rules block. It shows no stories from the database update (step 13) until the new site goes live (step 14), normally a few minutes. Do steps 12–15 together, at a quiet time.

---

## Part A — Preparation (production is not changed)

1. **Review and merge the code.**
   - Open https://github.com/wilsongikonyo/gdof-story-engine/compare/main...fix/stage-5-completion and click **Create pull request**.
   - Wait until the **CI** checks show green ticks. If any is red, stop and ask.
   - Merge only when you are satisfied. Then run:
     ```powershell
     git checkout main
     git pull
     npm ci
     ```

2. **(Optional, takes days) Request a ReliefWeb application name.** Research mode needs one; manual briefs work without it.
   - Fill in ReliefWeb's form, linked from https://apidoc.reliefweb.int/ ("Request one with this short form").
   - Use a name such as `gdof-stories-<random letters>`.
   - Store the approved name in step 7.

3. **Run the read-only production check.**
   - Open the Supabase dashboard → your project → **SQL Editor** → **New query**.
   - Paste the whole of `scripts/production-preflight.sql` and click **Run**. It changes nothing.
   - Expected results:
     - Row 3 = `yes`.
     - Rows 6, 7, 8, 9 and 10 = `no`.
     - Row 2 is either `(none)` or exactly `202612040001, 202612050001, 202612110001`.
   - **If anything else appears, stop** and send the result table to your developer.
   - Note rows 1, 12 and 17. Later steps depend on them.

4. **If row 12 is more than 0, tell the partner websites** at least a few days before the release. Send them `PARTNER_INTEGRATION.md`. Their current code keeps working, but they should match stories on `story.id` and remove old drafts.

5. **Sign in to the tools** (each opens a browser window):
   ```powershell
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   npx wrangler login
   ```
   - `YOUR_PROJECT_REF` is the code in your Supabase dashboard address: `https://supabase.com/dashboard/project/YOUR_PROJECT_REF`.
   - `link` asks for the database password: Dashboard → Project Settings → Database. Reset it there if you don't know it.

6. **Find the Worker's address.**
   - Cloudflare dashboard → **Workers & Pages** → `gdof-story-engine-api` → **Settings** → **Domains & Routes**.
   - Copy the address, for example `https://gdof-story-engine-api.YOURNAME.workers.dev`. This is `WORKER_URL` below.

7. **Check the Worker secrets** (this lists names only, never values):
   ```powershell
   npx wrangler secret list
   ```
   The list must contain:

   | Name | If it is missing |
   |---|---|
   | `SUPABASE_URL` | Dashboard → Project Settings → API → Project URL |
   | `SUPABASE_SERVICE_ROLE_KEY` | Dashboard → Project Settings → API → `service_role` key |
   | `OPENAI_API_KEY` | Your OpenAI account → API keys |
   | `API_KEY_ENCRYPTION_SECRET` | Generate one: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`. If this name **is** in the list, never change it: registered websites would stop receiving stories. |
   | `PUBLIC_API_BASE_URL` | New: paste `WORKER_URL` from step 6 |
   | `RELIEFWEB_APPNAME` | Only when ReliefWeb has approved your name (step 2) |

   To add one, run `npx wrangler secret put NAME` and paste the value when asked.
   - `ALLOWED_ORIGIN` is **not** needed, because the website and the API now share one address.
   - `ADMIN_SECRET` is optional (scripts only). Leave it as it is.
   - **Never set `LOCAL_TEST_MODE` in production.**

8. **Confirm the website settings file.** `.env.local` must contain `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` for the production project. It already does on this computer. Do not add `VITE_API_BASE_URL`.

9. **Check that everything builds and passes:**
   ```powershell
   npm run check
   ```
   It must end without errors. It runs the code checks, 65 tests, the website build and a test bundle of the Worker. It does not contact production.

10. **Back up the production database.** Start **Docker Desktop** first, then:
    ```powershell
    mkdir "$HOME\Documents\gdof-backup-before-release"
    npx supabase db dump --remote -f "$HOME\Documents\gdof-backup-before-release\schema.sql"
    npx supabase db dump --remote --data-only -f "$HOME\Documents\gdof-backup-before-release\data.sql"
    ```
    - Both files must exist and must not be empty.
    - They contain private data. Keep them out of the project folder and never upload them.
    - On a paid Supabase plan, also check Dashboard → **Database → Backups** that a recent backup exists.

11. **Preview the database update.** This changes nothing:
    - If row 1 of step 3 was `no`, first record that the three original migrations are already in place:
      ```powershell
      npx supabase migration repair --remote --status applied 202612040001 202612050001 202612110001
      ```
    - Then:
      ```powershell
      npx supabase db push --remote --dry-run
      ```
    - It must list **exactly the 10 files** named at the top of this page, and nothing else.
    - If it lists others, or says remote migrations are missing locally, stop and ask.

## Part B — Release (about 15 minutes, at a quiet time)

12. Tell staff not to edit stories for the next 15 minutes.

13. **Update the database:**
    ```powershell
    npx supabase db push --remote
    ```
    - Answer `Y`.
    - It must finish with no `ERROR` line. If it stops with an error, go to "If something goes wrong" below.

14. **Publish the new Worker and website** (runs all checks again first):
    ```powershell
    npm run deploy
    ```
    It ends by printing the Worker address.

15. **Check that it is live:**
    - Open `WORKER_URL/api/v1/health`. It should show `"version":"1.1.0"`.
    - Open `WORKER_URL/`. The GDOF Impact Stories page should list the published stories.
    - Run the check from step 3 again. Rows 6–10 should now be `yes`.

## Part C — After the release

16. **If row 17 of step 3 was `no`, create the first admin:**
    - Supabase dashboard → **Authentication → Users → Add user → Create new user**. Enter your email and a strong password, and tick **Auto Confirm User**.
    - Then in **SQL Editor**, run (with your email):
      ```sql
      update public.profiles set role = 'admin'
       where id = (select id from auth.users where email = 'you@example.org');
      ```

17. **Close open sign-up.** Supabase dashboard → **Authentication**:
    - **Sign In / Providers**: turn **off** "Allow new users to sign up". Add staff from **Users → Add user** instead, then give them a role in the site's **Users** page.
    - **Passwords** (or Policies): minimum length **12**. Turn on leaked-password protection if your plan has it.
    - **URL Configuration**: Site URL = `WORKER_URL`.

18. **Check the AI services.**
    - Sign in at `WORKER_URL/#/signin` → **Admin** → **Check AI services**.
    - OpenAI should be ✓. If it says the model is not available, ask your developer to change `OPENAI_MODEL` in `wrangler.toml`.
    - ReliefWeb shows ✗ until step 2 is done. That's expected; manual briefs still work.

19. **Smoke test.**
    - **Write:** write a test story, submit it, record consent, approve it, and publish it. It should appear on the public page.
    - **Media:** upload a photo, add a caption and description, and approve it.
    - **Unpublish:** unpublish the story with a reason. It should disappear from the public page.
    - **Websites** (if row 12 > 0): **Admin → Partner websites → Check URLs** should show no stopped deliveries after 10 minutes.

20. **Record consent for stories published before this release.** They stay public, but no consent is on record for them yet.
    - Open **Review → Published** and open each story.
    - Record how consent was obtained, or unpublish the story if there was none.

21. **When each partner confirms they are ready**, click **Switch to v2 events** for that website in **Admin → Partner websites**.

22. **Old copies of the site.** If an earlier version of the stories site was put online somewhere other than `WORKER_URL`, that copy now fails to load stories. Take it down, or point that address at `WORKER_URL`: Cloudflare → the Worker → Settings → Domains & Routes → **Add custom domain**.

---

## If something goes wrong

- **Step 13 stops with an error.**
  - The tool stops at the failing file. The files before it stay applied.
  - Do not retry blindly. Copy the full message and ask your developer. The old site keeps working until a file has applied, and stops listing stories once one has.
- **Step 14 fails.**
  - The database is already updated. Fix the reported problem, then run `npm run deploy` again.
  - The public story list is down until it succeeds.
- **The new Worker misbehaves after step 14:**
  ```powershell
  npx wrangler rollback
  ```
  This restores the previous Worker version. The old code does not fully work with the new database: use it only as a stopgap while the problem is fixed.
- **A full return to the state before the release** means restoring the database backup from step 10.
  - With a paid plan: Dashboard → Database → Backups → **Restore**.
  - With the dump files: ask your developer.
  - Then run `npx wrangler rollback`.
  - Anything created after the backup is lost.

The rollback scripts in `supabase/rollback/` undo database stages one at a time for developers. They are not needed for the steps above.
