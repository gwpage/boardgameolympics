# Cloudflare Setup Guide

This guide walks you through signing up for Cloudflare and hosting the Board Game Olympics static site there.

**How the site is hosted:** as a Cloudflare **Worker with static assets**, not on Cloudflare Pages. Since late 2026 the dashboard no longer offers a way to create a Pages project. Cloudflare is merging Pages into Workers ([ADR-030](./DECISIONS.md)). The Worker serves the files in `public/`, and requests for static files are free and unlimited. It also runs one small script, the API proxy (`worker/api-proxy.js`), for addresses under `/api/` only. The browser sends every Supabase request there, and the script forwards it to Supabase, so ad blockers that strip the sign-in token from requests to another site have nothing to strip ([ADR-026](./DECISIONS.md)).

**Where the settings live:** most of them are in [`wrangler.jsonc`](../wrangler.jsonc) at the repo root, which is commented line by line. The dashboard holds only the few settings below.

> Cloudflare renames dashboard buttons often. If a label here doesn't match what you see, look for the setting with the same meaning. The values are what matter.

---

## Step 1: Create a Cloudflare Account

1. Go to [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up).
2. Sign up with your email and a password. No credit card required.
3. Verify your email address.

---

## Step 2: Connect Your Custom Domain

Since you already have a domain reserved, you'll need to add it to Cloudflare so it can manage DNS.

1. From the Cloudflare dashboard, click **"Add a domain"** (older dashboards: **"Add a site"**).
2. Enter your domain name and select the **Free plan**.
3. Cloudflare will scan your existing DNS records. Review them and confirm.
4. Cloudflare will give you two **nameservers** (e.g., `ada.ns.cloudflare.com`, `bob.ns.cloudflare.com`).
5. Go to your domain registrar (wherever you purchased the domain) and **update the nameservers** to the ones Cloudflare provided.
6. Wait for DNS propagation (can take a few minutes to 24 hours, usually under an hour).
7. Once active, Cloudflare will manage DNS and automatically provision a free SSL certificate for your domain.

---

## Step 3: Create the Worker from GitHub

**Before you start:** `wrangler.jsonc` must already be on `master` (it arrived with ISSUE-034). Without it the first build fails.

1. In the Cloudflare dashboard, go to **Workers & Pages** in the left sidebar.
2. Click **"Create application"**, then choose **GitHub** (it may say "Import a repository" or "Continue with GitHub").
3. Authorize Cloudflare's GitHub app. When GitHub asks which repositories it may see, choose **only** the Board Game Olympics repository.
4. Select the repository.
5. Fill in **"Configure your project"**:

   | Field | Value | Why |
   |-------|-------|-----|
   | Project name (Worker name) | `boardgameolympics` | Must match `name` in `wrangler.jsonc`, or every build fails. |
   | Build command | `sh scripts/write-config.sh` | Writes `public/config.js` and `public/_headers` from the build variables (Step 4). |
   | Deploy command | `npx wrangler deploy` *(the default)* | Cloudflare's own tool, run on Cloudflare's machine. It reads `wrangler.jsonc` and uploads `public/`. Nothing gets installed in the repo. |
   | Preview command, or "non-production branch deploy command" | *(leave the default)* | Uploads a preview of other branches without touching the live site. |
   | Root directory, or "Path" | *(blank, or `/`)* | `wrangler.jsonc` is at the repo root. |
   | Build variables | `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` | The production Supabase project's values (Step 4). Without them the build stops and says which is missing. The URL must also be in `wrangler.jsonc` (Step 4). |

6. Click **"Save and Deploy"**. The first build takes a minute or two. You can watch it on the Worker's **Deployments** (or **Builds**) tab.
7. Open the Worker's **Settings → Build**:
   - **Branch control:** the production branch must be **`master`**. That's this repo's default branch, but some forms suggest `main`, which doesn't exist here.
   - **Enable Preview Builds** (optional): when on, every pushed branch gets its own public preview address. That's handy for checking a branch before merging (Step 4, "Check a deploy").

### Check it worked

1. The Worker's overview page shows its address: `https://boardgameolympics.<your-subdomain>.workers.dev`. Open it.
   - **If it says "Board Game Olympics can't start"**, the page is served but `config.js` wasn't generated: the build command is blank. Do Step 4.
2. From the repo, run:
   ```sh
   tests/deploy/test_034_workers_site.sh https://boardgameolympics.<your-subdomain>.workers.dev
   ```
   It should end with `PASS`. It checks that the page is served and that `wrangler.jsonc`, `documentation/`, `db/`, `tests/` and the other repo-only files are **not**. Once Step 4 is done, use `tests/deploy/test_030_deploy.sh` instead: it runs these checks and more.

From now on, every push to `master` redeploys automatically.

### If something goes wrong

- **There's no Pages option.** That's expected. Use the Workers form above (ADR-030).
- **The build fails and mentions the Worker's name.** The name in the dashboard and `name` in `wrangler.jsonc` differ. At this stage, the simplest fix is to delete the Worker and do Step 3 again with `boardgameolympics`.
- **`WorkerResource.getWorkerResult: response missing default_environment.script`.** Seen on 2026-12-05 during the first attempt, before `wrangler.jsonc` existed. The cause isn't confirmed. If you see it: check that `wrangler.jsonc` is on `master`, delete any half-created Worker under Workers & Pages, and start Step 3 again. Note here what fixed it.
- **A build that used to work fails at the deploy step after months idle.** A newer Wrangler may have changed something. Pin the major version by setting the deploy command to `npx wrangler@4 deploy` (ADR-030).
- **The `*.workers.dev` address.** `workers_dev` in `wrangler.jsonc` turns it on or off. Don't use the dashboard switch: the next deploy undoes it.

---

## Step 4: Set the Build Command, the Build Variables and the Worker's SUPABASE_URL

On every push, Cloudflare runs the build command before it uploads `public/` and the Worker script. The command, `sh scripts/write-config.sh`, writes two files that are never committed (ADR-003, ADR-044, ADR-026):

- `public/config.js`: where the browser sends Supabase requests, which is always `'/api'`, the site's own address, and the publishable key;
- `public/_headers`: the security headers, a copy of `scripts/_headers.template`. Cloudflare reads this file as settings and never serves it.

The Supabase Project URL is set in three places, and they must all match:

| Where | What it does |
|-------|--------------|
| `vars.SUPABASE_URL` in `wrangler.jsonc`, in the repo | Where the API proxy sends requests on the live site. It's the Worker's runtime variable: a running Worker can't see build variables. |
| `previews.vars.SUPABASE_URL` in `wrangler.jsonc`, in the repo | The same, for previews. Cloudflare's Worker Previews don't inherit `vars`, and Wrangler stops a preview build that has no `previews` block. |
| The build variable `SUPABASE_URL`, in the dashboard | Set beside the key, so the build can check they all belong together. |

The key in `config.js` only works with its own project, so the build stops if the URLs differ, or if `wrangler.jsonc` still holds the placeholder `https://your-project.supabase.co`. That's how it's committed until you set it.

**Before you start:** the Supabase project must exist (SETUP_SUPABASE.md). Its **Connect** button shows the Project URL and the publishable key. Before launch, use dev's values, so a preview can be tested. At launch, switch all three settings to prod's.

1. In `wrangler.jsonc`, set both `"SUPABASE_URL"` lines, the one in `vars` and the one in `previews.vars`, to the Project URL, `https://<ref>.supabase.co`, with nothing after it. For example:
   ```
   "SUPABASE_URL": "https://abcdefghijklmnopqrst.supabase.co"
   ```
   Keep each on its own line: the build script reads them without a JSON parser. Commit and push.

2. Go to **Workers & Pages** → **boardgameolympics** → **Settings → Build**.
3. Under **Build configuration**, set **Build command** to:
   ```
   sh scripts/write-config.sh
   ```
   Leave the deploy command as `npx wrangler deploy`.
4. Under **Variables and secrets** (it may say "Build variables and secrets"), add two variables:

   | Name | Value |
   |------|-------|
   | `SUPABASE_URL` | The Project URL, `https://<ref>.supabase.co`, with nothing after it: the same as in `wrangler.jsonc` |
   | `SUPABASE_PUBLISHABLE_KEY` | The **publishable** key, `sb_publishable_…` |

   - Plain text is fine for both: they end up in `config.js`, which anyone can read. Choosing "Secret" only hides them in the dashboard.
   - **Never** the secret key (`sb_secret_…`) or a legacy `anon`/`service_role` key. The build refuses them. If you pasted a secret key, revoke it in Supabase (Project Settings → API Keys), because it has been in Cloudflare's settings.
   - These are **build** variables, read only while building. The Worker's runtime variables (Settings → Variables and Secrets, outside Build) come from `wrangler.jsonc`'s `vars`. Don't add any in the dashboard: every deploy replaces that list with the file's.
5. **Preview builds** run the same command, with the same build variables, and send requests to the project in `previews.vars`. The build checks that it's the same project as `vars`, so previews use the same project as production. If Cloudflare offers separate build variables for previews, give them the same values, or preview builds stop with the "name different projects" message. Once production uses the prod project, so do previews, and they write to the production database: test there with care.
6. Push any commit to `master`, or retry the latest build from the **Deployments** (or **Builds**) tab, so the new settings are used.

In the build log, the build step should print one line:
```
write-config: wrote config.js and _headers in /…/public for https://<ref>.supabase.co
```

### If the build fails at the build step

It printed a line starting `write-config:` that says what's wrong, and nothing was deployed: the previous version is still live.

| Message mentions | Fix |
|------------------|-----|
| `… is not set` | Add that variable (step 4), then retry the build. |
| `SECRET key` | Replace it with the publishable key, then **revoke** the secret key in Supabase. |
| `legacy anon or service_role key`, or `isn't a publishable key` | Use the key that starts with `sb_publishable_`. |
| `must be just the Project URL` or `must start with https://` | Use exactly `https://<ref>.supabase.co`, with no path such as `/rest/v1`. |
| `a space or a line break` | Paste the value again, with nothing around it. |
| `wrangler.jsonc's SUPABASE_URL on line … is still the placeholder` | Set both `SUPABASE_URL` lines in `wrangler.jsonc` (step 1), commit and push. |
| `SUPABASE_URL is … but wrangler.jsonc's SUPABASE_URL on line … is …` | The build variable and that line of `wrangler.jsonc` name different projects. Make all three the same Project URL, and check the key is that project's. |
| `wrangler.jsonc must set "SUPABASE_URL"` or `wrangler.jsonc isn't beside scripts/` | A repo problem: one of the two `"SUPABASE_URL": "…"` lines, in `vars` and `previews.vars`, was removed, split over lines, or doubled. Run `tests/run.sh` locally; `test_034_hosting_config.js` says what's wrong. |
| `_headers.template` | A repo problem, not a setting: someone changed the template. Run `tests/deploy/test_030_deploy.sh` locally. |

### If a preview fails at the deploy step

**`Your Wrangler configuration is missing a previews block`**, followed by the variables it expects (found 2026-12-12): Cloudflare's Worker Previews don't inherit `vars` or bindings, so every variable in `vars` needs a copy in `previews.vars`. `wrangler.jsonc` has one. This message means the block was removed, or a variable was added to `vars` without a copy. Add it under `previews` with the same value (`tests/run.sh` checks the two match), commit and push.

### Check a deploy

From the repo, run test_030 in URL mode against the address you want to check: a preview first, when you change anything about the build, then the live site.
```sh
tests/deploy/test_030_deploy.sh https://<preview address>.workers.dev
tests/deploy/test_030_deploy.sh https://boardgameolympics.net
```
It should end with `PASS`. It runs `test_034_workers_site.sh`, then checks that:
- `/config.js` is served, holds a publishable key and `'/api'`, and holds no secret key, legacy key or placeholder;
- `/` has the security headers, and its Content-Security-Policy allows the deployed page's inline script, and requests and pictures from the site itself only;
- `/_headers` isn't served.

It also warns, without failing, while placeholder copy is still deployed (README § Placeholder content).

Then check the API proxy, which talks to the Supabase project behind the site:
```sh
tests/deploy/test_033_api_proxy.sh https://<preview address>.workers.dev
```
It should end with `PASS`. It checks that each of the four Supabase paths reaches Supabase through `/api`, that OAuth's redirect to Google comes back untouched, that anything else under `/api/` gets the proxy's own 404, that `worker/api-proxy.js` isn't served, and that no response sets a cookie. A 500 that names `SUPABASE_URL` means `vars.SUPABASE_URL` in `wrangler.jsonc` isn't set. `tests/deploy/test_033_api_proxy.sh --self-test` checks the script itself, offline.

### The API proxy's limits and logs

- **Requests.** Every `/api` request runs the script, and the Workers Free plan allows 100,000 a day (the count resets at midnight UTC). A page load makes about five, and each flag picture a browser hasn't cached is one more. ADR-026 has the sums: even a busy event day stays far below the limit. Past it, `/api/*` answers 429 until midnight UTC: pages load, but members see "Can't reach Board Game Olympics". Workers Paid ($5 a month) lifts it. The Worker's **Metrics** tab shows the daily count.
- **Logs.** Workers Logs is switched off in `wrangler.jsonc` (`observability`), because its logs would record each request's address and headers, and OAuth's address carries the invite token. The script itself logs only "couldn't reach Supabase". Leave it off.
- **Rate limits.** Supabase may see Cloudflare's address for every guest. Raise prod's per-IP Auth limits before launch (SETUP_SUPABASE.md Step 4, Rate limits).
- **Abuse.** If someone ever uses up the daily allowance on purpose, the Free plan includes one rate-limiting rule for the custom domain (**Security → WAF → Rate limiting rules**), for example per IP on `/api/*`.

Then open the site with the browser's developer console showing, sign in, and visit each page. A line saying something was blocked by the Content Security Policy means the CSP needs a change (`scripts/_headers.template`, ADR-044). No automated test covers the signed-in pages under the CSP.

---

## Step 5: Attach Your Custom Domain

Consider waiting until Step 4 is done and checked on the `workers.dev` address. Until then the domain would show the "can't start" page to anyone who visits.

1. Go to **Workers & Pages** → select **boardgameolympics**.
2. Open **Settings → Domains & Routes**, click **"Add"**, then **"Custom Domain"**.
3. Enter your domain: `boardgameolympics.net` (the link-preview tags in `public/index.html` expect it). Click **"Add Custom Domain"**.
4. Cloudflare creates the DNS record and the SSL certificate for you, because it already manages the domain.
   - It can't add the domain while a CNAME record exists for that exact name. If it complains about an existing record, delete that record under **DNS** and try again.
5. Check it, once the certificate is active (usually a few minutes):
   ```sh
   tests/deploy/test_030_deploy.sh https://boardgameolympics.net
   ```

`www.boardgameolympics.net` isn't set up. Only the bare domain is.

---

## What Lives Where

| Setting | Where |
|---------|-------|
| What gets served (`public/` only), the Worker's name, the `*.workers.dev` address | `wrangler.jsonc` in the repo |
| The API proxy: its script, the paths it runs for (`/api/*`), where it forwards (`vars.SUPABASE_URL`, and `previews.vars.SUPABASE_URL` for previews), Workers Logs off | `wrangler.jsonc` and `worker/api-proxy.js` in the repo |
| Build command (`sh scripts/write-config.sh`), build variables (`SUPABASE_URL` must match `wrangler.jsonc`), production branch, preview builds | Dashboard: Worker → **Settings → Build** |
| Custom domain | Dashboard: Worker → **Settings → Domains & Routes** |
| Security headers | `scripts/_headers.template` in the repo. The build copies it to `public/_headers` (ADR-044). Edit the template, never `public/_headers`. Cloudflare doesn't add them to `/api` answers, which are Supabase's. |

---

## Useful Links

- [Workers static assets](https://developers.cloudflare.com/workers/static-assets/)
- [Running a Worker script before assets (`run_worker_first`)](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/)
- [Worker variables (`vars`)](https://developers.cloudflare.com/workers/configuration/environment-variables/)
- [Workers limits and pricing](https://developers.cloudflare.com/workers/platform/limits/)
- [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)
- [Custom domains for Workers](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- [Static assets billing and limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
- [`_headers` files on Workers](https://developers.cloudflare.com/workers/static-assets/headers/)
