# Cloudflare Setup Guide

This guide walks you through signing up for Cloudflare and hosting the Board Game Olympics static site there.

**How the site is hosted:** as a Cloudflare **Worker with static assets**, not on Cloudflare Pages. Since late 2026 the dashboard no longer offers a way to create a Pages project. Cloudflare is merging Pages into Workers ([ADR-030](./DECISIONS.md)). The Worker runs no code. It only serves the files in `public/`, and requests for static files are free and unlimited.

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
   | Build command | *(leave blank)* | Nothing to build yet. ISSUE-030 sets it to `sh scripts/write-config.sh`. |
   | Deploy command | `npx wrangler deploy` *(the default)* | Cloudflare's own tool, run on Cloudflare's machine. It reads `wrangler.jsonc` and uploads `public/`. Nothing gets installed in the repo. |
   | Preview command, or "non-production branch deploy command" | *(leave the default)* | Uploads a preview of other branches without touching the live site. |
   | Root directory, or "Path" | *(blank, or `/`)* | `wrangler.jsonc` is at the repo root. |
   | Build variables | *(none yet)* | ISSUE-030 adds `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. |

6. Click **"Save and Deploy"**. The first build takes a minute or two. You can watch it on the Worker's **Deployments** (or **Builds**) tab.
7. Open the Worker's **Settings → Build**:
   - **Branch control:** the production branch must be **`master`**. That's this repo's default branch, but some forms suggest `main`, which doesn't exist here.
   - **Enable Preview Builds** (optional): when on, every pushed branch gets its own public preview address. That's handy for checking a branch before merging, but it isn't needed until ISSUE-030 or 033.

### Check it worked

1. The Worker's overview page shows its address: `https://boardgameolympics.<your-subdomain>.workers.dev`. Open it.
   - **Until ISSUE-030 is done, expect "Board Game Olympics can't start".** That's correct. The page is served, but its Supabase settings (`config.js`) aren't generated yet.
2. From the repo, run:
   ```sh
   tests/deploy/test_034_workers_site.sh https://boardgameolympics.<your-subdomain>.workers.dev
   ```
   It should end with `PASS`. It checks that the page is served and that `wrangler.jsonc`, `documentation/`, `db/`, `tests/` and the other repo-only files are **not**.

From now on, every push to `master` redeploys automatically.

### If something goes wrong

- **There's no Pages option.** That's expected. Use the Workers form above (ADR-030).
- **The build fails and mentions the Worker's name.** The name in the dashboard and `name` in `wrangler.jsonc` differ. At this stage, the simplest fix is to delete the Worker and do Step 3 again with `boardgameolympics`.
- **`WorkerResource.getWorkerResult: response missing default_environment.script`.** Seen on 2026-12-05 during the first attempt, before `wrangler.jsonc` existed. The cause isn't confirmed. If you see it: check that `wrangler.jsonc` is on `master`, delete any half-created Worker under Workers & Pages, and start Step 3 again. Note here what fixed it.
- **A build that used to work fails at the deploy step after months idle.** A newer Wrangler may have changed something. Pin the major version by setting the deploy command to `npx wrangler@4 deploy` (ADR-030).
- **The `*.workers.dev` address.** `workers_dev` in `wrangler.jsonc` turns it on or off. Don't use the dashboard switch: the next deploy undoes it.

---

## Step 4: Attach Your Custom Domain

Consider waiting until launch (ISSUE-030). Until then the domain would show the "can't start" page to anyone who visits.

1. Go to **Workers & Pages** → select **boardgameolympics**.
2. Open **Settings → Domains & Routes**, click **"Add"**, then **"Custom Domain"**.
3. Enter your domain: `boardgameolympics.net` (the link-preview tags in `public/index.html` expect it). Click **"Add Custom Domain"**.
4. Cloudflare creates the DNS record and the SSL certificate for you, because it already manages the domain.
   - It can't add the domain while a CNAME record exists for that exact name. If it complains about an existing record, delete that record under **DNS** and try again.
5. Check it, once the certificate is active (usually a few minutes):
   ```sh
   tests/deploy/test_034_workers_site.sh https://boardgameolympics.net
   ```

`www.boardgameolympics.net` isn't set up. Only the bare domain is.

---

## What Lives Where

| Setting | Where |
|---------|-------|
| What gets served (`public/` only), the Worker's name, the `*.workers.dev` address | `wrangler.jsonc` in the repo |
| Build command, build variables, production branch, preview builds | Dashboard: Worker → **Settings → Build** |
| Custom domain | Dashboard: Worker → **Settings → Domains & Routes** |
| Security headers | `public/_headers` in the repo (ISSUE-030) |

---

## Useful Links

- [Workers static assets](https://developers.cloudflare.com/workers/static-assets/)
- [Workers Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)
- [Custom domains for Workers](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- [Static assets billing and limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)
- [`_headers` files on Workers](https://developers.cloudflare.com/workers/static-assets/headers/)
