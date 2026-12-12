# Board Game Olympics — Developer Guide

An invitation-only event site for an annual board game gathering: registration, country claims, and a message board. Static HTML/CSS/vanilla JS hosted on Cloudflare (Workers static assets, plus one small script that forwards `/api/*` to Supabase), with Supabase for the database, auth, storage and email.

This project sits untouched for up to a year at a time. Start here, then read:

| Doc | What it's for |
|-----|---------------|
| [`SPEC.md`](./SPEC.md) | What the app does: the source of truth |
| [`ISSUES.md`](./ISSUES.md) | What's built, in progress, and next |
| [`DECISIONS.md`](./DECISIONS.md) | Why things are the way they are (ADRs) |
| [`SETUP_SUPABASE.md`](./SETUP_SUPABASE.md) | Supabase project, auth, storage, SMTP |
| [`SETUP_CLOUDFLARE.md`](./SETUP_CLOUDFLARE.md) | Hosting, domain, deploys |
| [`COLORS.md`](./COLORS.md) | Theme colour tokens |
| [`SEED_DATA_2025.md`](./SEED_DATA_2025.md) | Test data for the dev database |
| [`CONTENT_CHECKLIST.md`](./CONTENT_CHECKLIST.md) | Copy and art still to be supplied |

---

## Requirements

- **Python 3** for the local web server and test server. macOS ships with it.
- **Google Chrome** for headless test runs.
- **git.**
- **PostgreSQL command-line tools** (optional), to run the SQL tests locally: `brew install postgresql@17`. They are a development tool only; neither the site nor the database depends on them (ADR-013).

There is no npm, no Node, no bundler and no build step (ADR-001, ADR-005). The only third-party code is the Supabase JS client, loaded from a CDN and pinned to an exact version (ADR-006).

## Repository layout

```
public/          Everything the browser loads. Cloudflare serves only this folder (ADR-003, ADR-030).
  index.html     The single page: landing page when logged out, dashboard when logged in.
  config.js      Your Supabase settings (gitignored; see below).
  js/  css/  assets/
db/              SQL: migrations/ (the schema, applied in order) and seed/ (the admin everywhere; 2025 test data on dev only).
tests/           Test harness, test page, and tests: js/, db/, deploy/, and manual/ (checklists for what only a person can check).
scripts/         keepalive.sh, which the keepalive workflow runs (ISSUE-031); write-config.sh, Cloudflare's build command,
                 and _headers.template, the security headers it writes (ISSUE-030, ADR-044).
worker/          api-proxy.js, the Worker script that forwards /api/* to Supabase on Cloudflare (ISSUE-033, ADR-026). Never served.
.github/         workflows/keepalive.yml pings Supabase every 3 days (ADR-004).
documentation/   You are here.
wrangler.jsonc   Cloudflare hosting config: serve public/, and nothing else, as static files; run worker/api-proxy.js for /api/*
                 (ADR-030, ADR-026).
```

Site code uses **relative paths only** (no leading `/`), so the site works at `/` in production and at `/public/` locally. A test enforces this. The one exception is production's generated `config.js`, whose `SUPABASE_URL` is `/api` (ADR-026).

---

## Local development

1. **Configure Supabase** (once):
   ```sh
   cp public/config.example.js public/config.js
   ```
   Fill in the **dev** project's URL and publishable key (`sb_publishable_…`). The dashboard's **Connect** button shows both; see [SETUP_SUPABASE.md Step 3](./SETUP_SUPABASE.md#step-3-get-your-api-keys). `config.js` is gitignored. Never put a secret key (`sb_secret_…`) or a legacy `anon`/`service_role` key in it.

2. **Serve the repo root** (ES modules don't load from `file://`):
   ```sh
   python3 -m http.server 8000
   ```

3. Open the site at **http://localhost:8000/public/**.

Locally the site talks to the dev project directly, at `https://<ref>.supabase.co`: `python3 -m http.server` can't run the `/api` proxy, which only runs on Cloudflare. **If your computer runs an ad blocker that filters every app's traffic** (AdGuard's Mac, Windows or Android apps), allowlist `*.supabase.co` in it, or switch off its **Block third-party Authorization header** option. Otherwise signing in works but every page after it says "Something on this device is blocking Board Game Olympics" (see [App shell and routing](#app-shell-and-routing)).

Logged out, it shows the landing page, with the event date from the dev database. Text in square brackets is a placeholder: copy still to come, or a part a later issue builds. If it shows **"Board Game Olympics can't start"** instead, `config.js` is missing or wrong; the box says what to fix (see [Supabase client and sessions](#supabase-client-and-sessions)). Signing in on dev needs dev's redirect URLs set up once (see [Signing in](#signing-in)). Signing in with an address that has a profile on dev (the seeded admin's, say) links it and shows the dashboard; any other address needs an invitation (see [Joining](#joining-invitations-and-registration)).

---

## Running tests

Tests are written **before** the code they test (see the Tests section of each issue in ISSUES.md). The suite must pass before any PR.

### JavaScript tests (browser)

Headless, from anywhere in the repo:

```sh
tests/run.sh
```

It runs the whole suite three times: in your machine's time zone, then at UTC+14 and at UTC−12 (ADR-022). Date code that depends on where it runs gets a day wrong in at least one of them. The first run prints every test; the other two print only failures. Each run ends with a summary such as `PASS — n/n tests passed [time zone: Pacific/Kiritimati]` or `FAIL — …`. The exit code is 0 only if all three runs pass, 1 on any failure, crash or timeout, and 2 if Chrome or Python is missing. Options: `CHROME_BIN=/path/to/chrome` and `TEST_TIMEOUT_S=300` (per run).

To debug a test that fails in only one zone, start a separate Chrome in that zone (with the repo root served as above):

```sh
TZ=Etc/GMT+12 "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --user-data-dir="$(mktemp -d)" http://localhost:8000/tests/
```

In a normal browser (handy for debugging with DevTools): serve the repo root as above and open **http://localhost:8000/tests/**.

How it works: `tests/run.sh` starts `tests/server.py` (Python standard library), opens `tests/index.html?report` in headless Chrome, and waits in real time for the page to POST its results back. See ADR-001 for why it doesn't use Chrome's `--dump-dom`.

**If a module fails to load** (`✗ load …` with "Failed to fetch dynamically imported module") and the file is fine, check that the test server can keep up with Chrome's burst of requests:

```sh
tests/test_035_test_server.sh
```

It starts `tests/server.py`, sends it 64 requests at once, and passes only if every one gets HTTP 200. It needs `bash`, `curl` and `python3`, and stays on 127.0.0.1. Run it after any change to `tests/server.py`. The server lets 128 connections wait to be accepted; with Python's default of 5, about half of the 64 are reset (ISSUE-035).

**After any change to `tests/run.sh`**, check that it still fails when it should:

```sh
tests/test_038_run_sh.sh
/bin/bash tests/test_038_run_sh.sh    # under macOS's bash 3.2, even if a newer bash comes first on PATH
```

It runs `run.sh` four ways that must fail: a hang (`TEST_TIMEOUT_S=1`, too short for the suite to report), a Chrome that exits at once (a stub `CHROME_BIN`), and two shell errors inside the script. Each time it checks that `run.sh` exits non-zero with the right message and leaves no test server or Chrome running. It needs `bash`, `python3` and Chrome, and takes 10 to 20 seconds. `run.sh` has to keep working under macOS's `/bin/bash` 3.2: no bash 4 features, and no apostrophe inside `${…}`, which bash 3.2 misreads (ISSUE-038).

**Adding a test file:**

1. Create `tests/js/test_###_description.js`. Use the issue number, and see the header of `tests/harness.js` for the API (`describe`, `it`, `assert`, `assertEqual`, `assertThrows`, `assertRejects`).
2. Add its path to `TEST_MODULES` in `tests/index.html`. A missing or broken module shows up as a failed test, never a silent skip.
3. Import app code from `../../public/js/…`. The test page sets `data-test-page`, so importing `app.js` doesn't start the app.

Rules:
- Tests run one at a time.
- Clean up any DOM, cookies or storage you touch.
- **Never call Supabase or any external service**: use fakes. Reading repo files from the local server with `fetch` is fine.

### Database tests (SQL)

SQL tests live in `tests/db/test_###_*.sql`. Each file:

- wraps everything in `begin; … rollback;`, so it leaves no trace and is safe to re-run;
- checks expectations with PL/pgSQL `ASSERT` inside `do $$ … $$` blocks, and expects errors with a small `pg_temp.expect_error(label, sql, sqlstate)` helper defined at the top of the file;
- simulates signed-in users by inserting throwaway `auth.users` rows and setting `request.jwt.claims`, which is what `auth.uid()` reads.

There are two ways to run them.

**Locally (fast, for development).** This needs the PostgreSQL tools (see Requirements):

```sh
tests/db/run_local.sh                                 # every tests/db/test_*.sql
tests/db/run_local.sh tests/db/test_002_schema.sql    # just one
```

It creates a throwaway Postgres (Unix socket only, nothing on the network) and applies `tests/db/supabase_stub.sql`, a minimal stand-in for Supabase's roles, `auth.users`, `auth.uid()` and the `storage` tables. Its `flags` bucket starts out private and unlimited, as if it had been made by hand, so every run checks that `003_storage.sql` corrects an existing bucket. Then it applies every migration **twice** (to prove they're safe to re-run), applies the seed files twice (to prove a re-run duplicates nothing), runs the tests, prints `PASS`/`FAIL`, and deletes the database. A run takes a second or two. Exit codes: 0 pass, 1 failure, 2 setup problem. Set `PG_BIN` if the tools aren't in the Homebrew location.

**In Supabase (the real check, before merging).** Run against the **dev** project. **Never run tests against production.**

1. Apply the migrations first (see Applying migrations below).
2. Open the dev project in the Supabase dashboard and go to **SQL Editor** → **New query**.
3. Paste the whole test file and click **Run**.
4. **Pass:** no error ("Success. No rows returned").
   **Fail:** an error whose message starts with the `[label]` of the failed check.

The stub only imitates Supabase, so the Supabase run is what counts. If the two ever disagree, fix the stub.

`psql` against Supabase works too, if you prefer it to the dashboard: `psql "$DEV_DATABASE_URL" -v ON_ERROR_STOP=1 -f tests/db/<file>.sql`. Use the direct connection string under Project Settings → Database, and keep it out of the repo.

**Writing a SQL test:**

- Copy the helper block from the top of an existing test file, so each file can still be pasted on its own.
- Start every assertion message with a `[label]`, so a failure points straight at the check.
- Use emails at `example.test` (a reserved domain) with a per-file prefix such as `t002-`, so test rows never collide with real or seeded users. Never assume a table is empty.
- Wrap destructive checks (deleting rows other tests rely on) in `savepoint …; … rollback to savepoint …;`.
- Don't create tables in a test file, not even temporary ones. The Supabase SQL Editor flags any `CREATE TABLE` without RLS and offers a fix that breaks the script. To share ids between `do` blocks, store them in transaction-local settings with `set_config('t###.name', value, true)`, like the `remember`/`fx` helpers in `test_003_rls.sql`.
- To test what an API caller may do, copy the helpers at the top of `tests/db/test_003_rls.sql`. `exec_as`, `value_as`, `expect_rows` and `expect_error_as` run one statement the way PostgREST would, as `anon` or as a signed-in `authenticated` user, then switch back to `postgres`. A refused GRANT and a row rejected by a policy both raise SQLSTATE `42501`. A blocked UPDATE or DELETE raises nothing and affects 0 rows, so assert the row count.
- **Storage tests** (`test_004_storage.sql`) simulate Storage API calls as SQL on `storage.objects`: an upload is an INSERT of `(bucket_id, name)` and a removal is a DELETE. Only metadata rows are created, never files. Supabase refuses DELETE on storage tables unless the transaction sets `storage.allow_delete_query = 'true'`, as the Storage API does, so the test sets it at the top. Never delete storage rows by SQL outside a rolled-back test, because that orphans the files.
- **UPDATE and DELETE policies hide behind SELECT.** Postgres also applies a table's SELECT policy to an UPDATE or DELETE whose WHERE or RETURNING reads a column. A check like `delete … where id = …` therefore passes even if the DELETE policy is broken, as long as the SELECT policy is right. To check the UPDATE or DELETE policy on its own, use a statement with no WHERE that reads no column (`delete from t`, `update t set c = 'constant'`), inside a savepoint you roll back straight away. See `[policy-alone]` in `test_004_storage.sql`.
- Add the new file to the Tests section of its issue in ISSUES.md.

### Deploy tests (shell)

`tests/deploy/test_###_*.sh` need `bash` and `curl`, and some need more, as listed:

- `tests/deploy/test_031_keepalive.sh` checks the keep-alive ping: offline with a fake `curl`, then against the dev project in your `public/config.js`. Add `--offline` to skip the dev part.
- `tests/deploy/test_034_workers_site.sh <site URL>` checks that a deployed site serves the page and not the repo-only files. `--self-test` checks the script itself, offline.
- `tests/deploy/test_033_api_proxy.sh <site URL>` checks a deployed site's `/api` proxy (ISSUE-033): each Supabase path gets through, OAuth's redirect comes back untouched, anything else gets the proxy's 404, and no response sets a cookie. It talks to the Supabase project behind the site, reading only what any visitor's browser reads. `--self-test` checks the script itself, offline.
- `tests/deploy/test_030_deploy.sh` checks the deploy (ISSUE-030, ADR-044). Run it with no arguments after changing `scripts/write-config.sh`, `scripts/_headers.template`, `wrangler.jsonc`'s `vars`, `index.html`'s inline script or the Supabase CDN version, or anything in `public/` that a Content-Security-Policy could block. It takes about 15 seconds and:
  - runs `write-config.sh` under dash, sh and `bash --posix` with good and bad settings, from a copy of `scripts/` beside a copy of `wrangler.jsonc`, always into a temporary folder, so your `public/config.js` is never touched;
  - checks the CSP it writes against `index.html`;
  - loads the page in headless Chrome under that CSP, served by `tests/deploy/headers_server.py`, and fails on any CSP violation;
  - scans the files and the whole git history for secret keys and other credentials;
  - tests its own URL mode against local servers.

  It needs `python3`, `git`, Google Chrome, macOS's `osascript` (to run the generated `config.js` as JavaScript) and the network (Chrome fetches supabase-js from jsDelivr). With a site address instead, `tests/deploy/test_030_deploy.sh https://…`, it checks a deployed site from outside: test_034's checks, `/config.js`, and the security headers. See [SETUP_CLOUDFLARE.md](./SETUP_CLOUDFLARE.md#check-a-deploy).

### Applying migrations

The schema lives in `db/migrations/` as numbered files (`001_schema.sql`, `002_…`). To set up a Supabase project, paste each file into **SQL Editor** → **New query** and click **Run**, in number order. Each file runs in one transaction, so it applies completely or not at all. Re-running one is harmless.

To change the schema later, **add a new numbered migration**. Never edit one that has already been applied to production, because production would never see the change. Write the SQL test first, then check it passes with `tests/db/run_local.sh` before trying it on dev.

### Seed data

After the migrations, apply `db/seed/` in number order: `001_admin.sql` on every project, and `002_test_data_2025.sql` on **dev only**. Step 7 of [SETUP_SUPABASE.md](./SETUP_SUPABASE.md) has the details.

Seeds follow one rule ([ADR-019](./DECISIONS.md)): **add what's missing, never change or delete an existing row**. That way they're safe to re-run on a dev database that's in use. A new seed must follow the rule too. `run_local.sh` applies the seeds twice, so a seed that duplicates rows fails the exact counts in `test_005_seed.sql`.

To change the 2025 test data, change these three together:
- `SEED_DATA_2025.md`;
- `002_test_data_2025.sql`;
- the expected data at the top of `test_005_seed.sql`.

The test keeps its own copy on purpose, so a typo in one copy fails the test.

---

## Colours and themes

There are two themes: light, and dark ("Game Night Mode"). Their colours are CSS custom properties defined once, at the top of `public/css/styles.css`. Everything else uses `var(--token)` (ADR-020).

- **To change a colour:** change [`COLORS.md`](./COLORS.md) first, then the same token in `styles.css`. `tests/js/test_006_theme.js` fails if the two disagree, or if a hex colour appears anywhere outside the two token blocks.
- **How the theme is chosen:** a saved choice (localStorage key `theme`), otherwise the OS setting, which is followed live until the toggle is first clicked.
- **To go back to following the OS:** delete the `theme` key in the browser's dev tools (Application → Local Storage) and reload.
- **The inline script in `index.html`'s `<head>`** repeats `resolveTheme()` from `public/js/theme.js`, because it must run before the first paint. Keep the two in sync; the test runs the inline script and compares. Editing it, even its whitespace, also changes its hash, which the Content-Security-Policy in `scripts/_headers.template` must list. `tests/deploy/test_030_deploy.sh` fails until it does, and prints the new hash (ADR-044).
- **Contrast:** `tests/js/test_029_a11y.js` works out every text colour's contrast against what it sits on, in both themes, from `styles.css`. A new `color: var(--…)` fails it until its pair is added to `TEXT_PAIRS` (or, for an icon or a disabled control, to `NON_TEXT_COLOR_USES`). COLORS.md § Contrast lists the shortfalls the Boss has accepted (ADR-047).

---

## Phones, keyboards and screen readers

The rules every page follows (ISSUE-029, ADR-047), and `tests/js/test_029_a11y.js` checks:

- **No sideways scrolling from 320 px up.** Long names, addresses and links wrap (`overflow-wrap: anywhere`). Something genuinely wider, like the Users table, scrolls inside its own frame.
- **Touch targets at least 44 × 44 px:** buttons, fields, nav links, and links that stand alone (a name in a list or table). A link inside a sentence is exempt. A radio's whole row picks it (`.registration-choice`).
- **A visible focus ring** on every control: `:where(:focus-visible)` in `styles.css` gives any control without its own the site's 2px `--text-link` outline.
- **Every image has `alt`** (`alt=""` when the text beside it already says it), every field a `<label>` (or `aria-label`), every button and link a name. Click handlers go on real buttons and links only.

How the test works: it runs the real app (`startApp`) inside an iframe that holds `index.html`'s markup and the real stylesheet, against a fake Supabase full of long names, and checks each view at 320, 375, 768, 1024 and 1280 px. So:
- **a new view or admin panel** needs an entry in its `VIEWS` list, with a selector that shows once the view's data is in;
- **build elements with the `doc` you're given**, never the global `document`, and don't check `instanceof Element`: the test's elements belong to the iframe's document;
- **a new table or RPC** the view reads needs data in the test's fake client, or the view logs an error and the test fails saying what it logged.

What only a person can check (how it looks on each size, a keyboard-only visit, VoiceOver) is in [`tests/manual/test_029_responsive_a11y.md`](../tests/manual/test_029_responsive_a11y.md).

---

## Supabase client and sessions

`public/js/supabase.js` creates the app's one Supabase client (ADR-021). Get it with `getSupabase()`; never call `supabase.createClient()` anywhere else.

- **Where requests go:** `config.js`'s `SUPABASE_URL`. On dev it's the project's own `https://<ref>.supabase.co`. In production it's `/api`, which `supabase.js` turns into the site's own `https://<host>/api`, and the Worker script `worker/api-proxy.js` forwards those requests to Supabase (ADR-026). `configuredSupabaseUrl()` says which, for code that needs to know.
- **Where the session lives:** in cookies, not localStorage, so it survives browser restarts. They're named after the first part of the client URL's host: `sb-<project-ref>-auth-token` on dev, `sb-boardgameolympics-auth-token` on the live site. A session too big for one cookie is split into `…-auth-token.0`, `.1`, …. To inspect them or sign out by hand, open DevTools → Application → Cookies.
- **How long it lasts:** the cookies are set for a year, and every visit renews them. Safari cuts cookies set from JavaScript to 7 days, so a Safari user who stays away longer than that signs in again.
- **If cookies are blocked:** signing in still works, but only until the page is closed or reloaded. The console shows a "Session storage" warning.
- **Auth flow:** implicit, not PKCE, so a magic link works even when opened in a different browser or a mail app's built-in browser.

**"Board Game Olympics can't start"** means the client couldn't be created. The box lists each problem; the same text goes to the console. The usual causes:

| Message mentions | Fix |
|------------------|-----|
| `config.js didn't load` | Locally: `cp public/config.example.js public/config.js` and fill it in. On Cloudflare: check the Worker's build command is `sh scripts/write-config.sh` (Settings → Build). |
| `placeholder` | `config.js` was copied but not filled in. Use the values from the dashboard's **Connect** button. |
| `SECRET key` | A `sb_secret_…` key is in `config.js`. Replace it with the publishable key, and if it was ever deployed, revoke it in the dashboard (Project Settings → API Keys). |
| `legacy anon or service_role key` / `not a publishable key` | Use the `sb_publishable_…` key (ADR-014). |
| `https://` | `SUPABASE_URL` must be the `https://…supabase.co` project URL, or exactly `/api` on Cloudflare (write-config.sh writes that). |
| `cdn.jsdelivr.net` | The Supabase library didn't load: offline, blocked by a content blocker, or `index.html`'s version and integrity hash don't match (see below). |

---

## App shell and routing

`public/js/app.js` decides what the page shows, using the rules in `public/js/router.js` (ADR-023). Routes are hash routes, so any page can be reloaded or bookmarked without server settings.

| Address | Logged out | Signed in, not a member | Member | Admin |
|---------|------------|-------------------------|--------|-------|
| `#/` or no hash | landing | not on the guest list, or registration (ISSUE-012) | dashboard | dashboard |
| `#/rules`, `#/profile` | landing | as above | that page | that page |
| `#/admin`, `#/admin/<panel>` | landing | as above | sent to `#/` | admin panel |
| anything else | landing, address corrected to `#/` | as above, corrected to `#/` | dashboard, corrected to `#/` | dashboard, corrected to `#/` |

- **"Loading…"** shows until supabase-js has loaded the saved session, so a member never sees the landing page flash up.
- **"Can't reach Board Game Olympics"** means Supabase couldn't be asked who's signed in. Try again reloads; the console says what failed.
- **"Something on this device is blocking Board Game Olympics"** (ISSUE-033, ADR-026) means the visitor is signed in, but the membership check reached the database without the sign-in token: PostgREST answered HTTP 401 with code `42501`. Something on the device removed the `Authorization` header, almost always an ad blocker such as AdGuard with **Block third-party Authorization header** on. The message names the address to allow (the site's own in production, `<ref>.supabase.co` on dev) and offers Try again. The `/api` proxy keeps this from happening on the live site, so it's mostly seen on dev. A 403 or a network failure still shows "Can't reach…". [`tests/manual/test_033_ad_blocker.md`](../tests/manual/test_033_ad_blocker.md) checks both with a real AdGuard.
- **Sign-in returns** (`#access_token=…`, `#error=…`) are never routes. supabase-js reads them first; the app then removes whatever is left from the address bar. A failed sign-in logs `Sign-in: …` in the console, and the landing page explains it once (see [Signing in](#signing-in)).
- **Log out** signs out of this browser only, not the person's other devices.
- **Hiding a page is not security.** Row Level Security decides what anyone can read or change (ADR-017).

**Filling in a page.** Each view in `app.js`'s `VIEWS` table starts as a placeholder naming the issue that builds it. Replace its `render` with your module's function. It gets `{ doc, client, account, route, retry, onLeave, logOut, apiHost }`, plus `{ callbackError, inviteToken, baseUrl }` for signing in, and returns one element with a `data-view` attribute. `logOut()` does what the header's Log out button does. Pass `onLeave` a callback to stop anything that would outlive the page, such as an infinite scroll. Build elements with `createElement` from `util.js`, which adds strings as text, never HTML. `account.profile` holds the member's `id`, `name` and `role`. Member pages appear inside the shared layout, beside the sidebar (whose placeholder is in `showInMemberLayout()`).

**Filling in an admin panel.** `public/js/admin.js` (ISSUE-020, ADR-034) draws `#/admin`: links to six panels, then the open one. The panels are Invitations, Users, Theme, Emails, Messages and New Year, at `#/admin/invitations`, `/users`, `/theme`, `/emails`, `/messages` and `/new-year`; `#/admin` alone opens Invitations. Each panel is an entry in `ADMIN_PANELS` whose `render` starts as a placeholder naming its issue (021 to 028). To take one over, put the panel in its own `public/js/admin-<panel>.js` that exports a `render…Panel()` function, import it in `admin.js`, and make it that entry's `render` (SPEC § Project Structure, ADR-041). Code the rest of the site also uses, such as the flag picker in `flags.js`, stays in its feature's file.
- It gets the view context above, plus `subpath`: what follows the panel's key, so `#/admin/users/42` gives `['42']`.
- It returns the panel's content. The shell adds the card and the panel's heading, so don't add another.
- Only the open panel is drawn, so load data in `render`, and use `onLeave` to stop anything that would outlive it. Switching panels redraws the page, and anything typed is lost.
- If `render` throws, the panel says it couldn't be shown and the console has the error. A failed query is yours to show.
- Hiding the page from members is convenience only. Every write a panel makes must be refused by the database for a non-admin.

**Seeing member pages on dev.** Sign in with the address of a profile that already exists on dev, such as the seeded admin. `claim_membership` links your account to it on that first sign-in (see [Joining](#joining-invitations-and-registration)).

---

## Signing in

`public/js/auth.js` draws the login panel the landing page opens, and makes the sign-in calls (ADR-025). Supabase setup for all of it is [SETUP_SUPABASE.md Step 4](./SETUP_SUPABASE.md#step-4-set-up-authentication).

- **Two ways in:** Continue with Google, or an emailed magic link. Facebook is off until its app is live (ADR-048); bringing it back is one line in `LOGIN_PROVIDERS`. Each way leaves the site and comes back to the page it started on, at `/` in production or `/public/` locally.
- **The invite token rides along.** If the visitor arrived with `?invite=<token>`, the address they come back to carries it too, for the claim (see [Joining](#joining-invitations-and-registration)). Only a well-formed token counts: 64 lowercase hex characters.
- **New accounts by magic link need a token.** Without one, an address Supabase doesn't know is refused, and the visitor reads "There's no account for that email address yet". Google always creates the account (and so would Facebook). It isn't the real gate either: an account without an invitation behind it gets no profile and no access.
- **Messages are the site's own.** Supabase's error codes become plain sentences (`AUTH_MESSAGE` in `auth.js`). Text in the URL's `#error_description` is never shown, because anyone can put words there.
- **Log out** signs out of this browser only. supabase-js deletes the session, and with it every `sb-` cookie.

**Setting up dev for sign-in (once).** In the dev dashboard, **Authentication → URL Configuration**: Site URL `http://localhost:8000/public/`, Redirect URLs `http://localhost:8000/**` and `http://127.0.0.1:8000/**`. Without them, Supabase sends you to its default Site URL after signing in, and the invite token is lost on the way.

**When sign-in misbehaves:**

| What you see | Likely cause |
|--------------|--------------|
| Back on the site, but `?invite=` is gone, or you land on a different address | The redirect URLs above aren't set for this project. |
| A bare page saying `Unsupported provider: provider is not enabled` | That provider is switched off in Supabase. Switch it on, or take it out of `LOGIN_PROVIDERS` in `auth.js`. |
| Google says the app is in testing, or only lets some people in | Google consent screen's publishing status is **Testing**. Set it to **In production**. |
| Facebook only works for you (once it's back on the list) | The Facebook app is in development mode. Publish it (it needs a privacy policy URL). |
| "The site can't send email to that address yet" | Supabase's built-in email only reaches your Supabase organization. Set up custom SMTP. |
| "Too many sign-in attempts…" | Supabase's email rate limit. Wait, or raise it under **Authentication → Rate Limits**. |

The round trips through Google and the mail app can only be checked by hand: [`tests/manual/test_011_sign_in.md`](../tests/manual/test_011_sign_in.md). Run it after any change to sign-in or to the auth settings.

---

## Joining (invitations and registration)

Signing in only proves who someone is. Whether they get in is decided right after, by the database function `claim_membership` (`db/migrations/005_membership.sql`, ADR-031). `app.js` calls it after every sign-in, on every page load. Claiming again changes nothing.

It looks for, in order:

1. the profile already linked to this sign-in;
2. a profile with the same address that nobody has signed in to yet (seed data, or made by the admin), and links it;
3. a pending email invitation to that address, from this year, and makes a profile from it;
4. a pending invite **link** with the token from `?invite=`, from this year, and makes a profile from it.

Otherwise the visitor reads "You're not on the guest list", with a Log out button. A profile the admin removed gets "This account has been deactivated" instead, even if there's a fresh invitation to that address.

- **A new profile means the registration form** (`public/js/registration.js`): name (prefilled with what Google or Facebook gave, or the address's first part), "Are you coming?" (yes or no), and an optional country. It saves through `complete_registration`, which stamps `users.registered_at`. Until then the form comes back on every visit. Linked profiles (seeded or admin-made) count as registered and go straight to the dashboard.
- **The token is kept through sign-in.** A token in the address is saved in localStorage, so it survives a sign-in that comes back without it. The saved copy lasts a day. Once the visitor is in, it's deleted and the token is removed from the address bar, so a copied link can't let someone else in.
- **An email invitation is for its address only.** Its link signs the guest in as that address. If someone else uses the link while signed in with a different address, they get nothing.

**Trying it on dev.** Sign in as the admin and make a link on **Admin → Invitations** (see [Admin: invitations](#admin-invitations)). Email invitations come in ISSUE-023. You can also make an invitation in the dev SQL Editor (never prod):

```sql
-- A one-use link. Open http://localhost:8000/public/?invite=<token> in a private window.
insert into public.invitations (type) values ('link') returning token;

-- Or an invitation to an address: sign in with that address, no token needed.
insert into public.invitations (type, email) values ('email', 'friend@example.com');
```

The whole round trip, through Google, Facebook or a magic link, is in [`tests/manual/test_012_registration.md`](../tests/manual/test_012_registration.md).

**When joining misbehaves:**

| What you see | Likely cause |
|--------------|--------------|
| "Can't reach Board Game Olympics" right after signing in, every time | `005_membership.sql` isn't applied to this project. The console shows `claim_membership` failing (404), or "unexpected answer". |
| "Not on the guest list" with an invite link | The link is used up, revoked, or from last year. Check its `status`, `use_count` and `event_year`. Or it's an email invitation's link, used while signed in with another address. |
| "Not on the guest list" for a seeded guest | They signed in with a different address from the one on their profile. |
| "This account has been deactivated" | The profile with that address has `is_active = false`. Reactivate it; a new invitation won't help. |

---

## Profile page

`#/profile` (`public/js/profile.js`, ISSUE-014, ADR-032) lets a member change their name, country and RSVP. Its flag slot holds the [flag upload](#flag-upload), which saves on its own, apart from Save.

- **It reads the member's own row** by `account.profile.id`, listing its columns (`id,name,country,flag_url,rsvp`): `select=*` on `users` is refused. The email comes from the sign-in (`session.user.email`), because members can't read `users.email`, not even their own.
- **The rules are the registration form's.** `validateName` and `validateCountry` live in `registration.js` and both forms use them: name required, name and country at most 100 characters (counted as Postgres counts them), blank country saved as none.
- **Save sends only what changed** (`buildProfileUpdate`), and only `name`, `country` and `rsvp`. Saving with nothing changed sends nothing. The update asks for the row back, because Row Level Security makes a refused update match no row instead of failing.
- **A new country posts a claim to the activity feed.** The `users_record_country_claim` trigger does it, not the page. Clearing the country posts nothing.
- **RSVP is yes or no.** "No response" (where everyone starts each year) shows as neither chosen, and saving other changes keeps it. There's no way back to it from this page.

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load your profile" | The read of `users` failed: offline, or the profile was deactivated a moment ago. The console has the error. |
| "Couldn't save your changes", every time | The update was refused or matched no row. Check the console: 42501 means a column other than name, country, flag or RSVP was sent; no error means the row wasn't updatable (deactivated). |
| A country saved but no claim on the feed | It was the same country as before, or blank. Only a change to a new, non-blank country is a claim. |

---

## Flag upload

`public/js/flags.js` (ISSUE-015, ADR-035) uploads, replaces and removes a member's flag, their picture everywhere on the site. The profile page shows it in its flag slot; the admin's user editor (ISSUE-024) will reuse it.

- **Limits.** JPEG or PNG, at most 2 MB (2,097,152 bytes), of any width and height. There was a 1024 × 1024 pixel limit until ISSUE-036 dropped it (the Boss's decision, 2026-12-06). The browser checks all of this before anything is sent: type and size, then the file's first bytes (a GIF renamed to `.png` is refused), then it decodes the picture, which catches a corrupt file such as one cut short. The bucket checks type and size again; only the browser checks the bytes and the decode.
- **Memory.** The decode briefly needs width × height × 4 bytes, about 48 MB for a 12-megapixel phone photo, freed straight away. Reading the size from the file's header would use less, but it can't tell a corrupt file from a good one, so the decode stays (ADR-035's amendment). If a phone ever struggles, shrink pictures in the browser before upload (a new issue). Don't swap the decode for a header reader.
- **Where files go.** Bucket `flags`, at `{users.id}/{epoch-ms}.jpg` or `.png`. The folder is the profile id, not the auth user id; the bucket's policies refuse any other folder (ADR-018). `users.flag_url` holds the file's public URL, which keeps the host it was saved on: `<ref>.supabase.co` on dev, the site's own `/api/storage/v1/…` in production. Every picture is shown through `util.js`'s `avatarUrl`, which rebuilds a flag URL on the current client's address, so flags load from the page's own origin whatever host they were saved on (ADR-026). To find a flag's file from its URL, use `flags.js`'s `flagPathFromUrl(flagUrl, memberId)`, which reads both forms.
- **The order.** Upload, then save `flag_url`, then delete the old file. Removing clears `flag_url`, then deletes the file. A failed upload or save leaves the flag as it was. If the save's answer is lost, the row is read back to decide whether the new file can be deleted. Only files in that member's folder with names `flags.js` makes are ever deleted.
- **Reusing it** (ISSUE-024):

  ```js
  import { renderFlagUpload } from './flags.js';
  const picker = renderFlagUpload({
    doc, client,
    memberId: user.id,            // users.id of the member being edited
    flagUrl: user.flag_url,
    onChange: (flagUrl) => { user.flag_url = flagUrl; },   // the new URL, or null once removed
    text: { ALT_FLAG: `${user.name}'s flag`, HINT: '…' },  // any of FLAG_TEXT's keys
  });
  ```

  Without the component, use `uploadFlag(client, { memberId, file, currentFlagUrl })` and `removeFlag(client, { memberId, currentFlagUrl })`. Both return `{ ok, … }` and never throw for a refused file or a failed request.
- **Unused files.** A failed delete leaves the old file in the bucket. It's harmless, and the console says which file. Delete it in the dashboard (**Storage** → `flags` → the member's folder) if you like. Never delete storage rows with SQL, which orphans the file (ADR-018).

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't upload your flag", every time | The upload was refused. The console has Storage's error. "new row violates row-level security policy" means the folder isn't the signed-in member's `users.id`, the member is deactivated, or something stripped the sign-in header (an ad blocker, see ISSUE-033). |
| "Couldn't save your new flag" | The upload worked but `flag_url` wasn't saved, and the new file was deleted again. The console has PostgREST's error. |
| The flag saved, but the old file is still in the bucket | Its delete failed or was skipped. The console warning names the file. |
| A picture you know is a PNG is refused as "must be JPEG or PNG" | Its name says one type and its bytes another (a `.png` that's really a JPEG, say). Export it again as PNG or JPEG. |

---

## Shared UI helpers

`public/js/util.js` (ADR-022) holds what the feed, message board, sidebar and admin all need. Use these rather than writing your own:

| Need | Use |
|------|-----|
| Put database text into an HTML string | `escapeHtml(text)`, or set `textContent` |
| "5 minutes ago", "yesterday", "Feb 8" | `formatRelativeTime(row.created_at)` |
| The full date and time, for hover text | `formatFullTimestamp(row.created_at)` |
| The event date, "Saturday, February 15, 2025" | `formatEventDate(settings.event_date)`. Never `new Date('2025-02-15')`: that's the day before in the Americas. |
| A member's picture | `avatarUrl(user.flag_url)`: their flag, or the default avatar |
| Newest-first pages of 20 | `applyKeysetPage(query, { after: lastRow })` |
| Load more on scroll | `createInfiniteScroll({ sentinel, loadBatch, renderBatch })` |

A list with infinite scroll looks like this:

```js
const scroller = createInfiniteScroll({
  sentinel,   // an empty element right after the list; it also shows "Loading…", errors and "Try again"
  loadBatch: async (lastRow, batchSize) => {
    const query = client.from('messages').select('id,text,created_at').eq('event_year', year);
    const { data, error } = await applyKeysetPage(query, { after: lastRow, limit: batchSize });
    if (error) throw error;  // shown with a Try again button
    return data;
  },
  renderBatch: (rows) => list.append(...rows.map(renderMessage)),
  text: { empty: 'No messages yet.' },
});
scroller.start();
onLeave(() => scroller.destroy()); // onLeave comes from the view's context (app.js)
```

Timestamps must be passed exactly as Supabase returns them. They're ISO strings with microseconds, and the pager needs those microseconds to avoid skipping or repeating rows.

---

## Message board

`public/js/messages.js` (ISSUE-016, ADR-033) draws the board in the dashboard's `#message-board` section: a box to write in, with a counter and Post, then this year's messages, newest first, 20 at a time.

- **Limits.** 1 to 1,000 characters, counted the way Postgres's `char_length` counts them, so an emoji is one. Spaces and line breaks around a message are dropped before it's counted and saved. Use `validateMessage(text)` for both, never `.length` or `maxlength`.
- **Reading.** `messages`, with the author embedded as `author:users(id,name,flag_url)` and the likes as `likes:message_likes(user_id,liker:users(name))`, filtered on `event_year`. The year comes from `current_event_year()`, asked once per visit. A null author is someone the host removed, shown as "Former member".
- **Posting.** Only `user_id` and `text` are sent; the database adds the year and time. The insert returns the saved row, which goes on top. Nothing is live: other people's posts show the next time the dashboard loads.
- **Adding to a message** (as the meeple and the admin's Delete do): `renderMessage(doc, message, now, controls)` builds one `<li data-message-id>` and puts `controls` in a `.board-actions` row after the text. Add the new control to `messageControls()` in `renderBoard()`, and any columns it needs to `MESSAGE_COLUMNS`, which the list and the insert share. The board never redraws a message, so a control updates itself.

### Meeples

`public/js/meeples.js` (ISSUE-017, ADR-036) draws each message's meeple ("like") button: a count, gray until you give one and orange after. Pointing at it, focusing it with the keyboard, or tapping it shows who gave meeples ("You, Priya, and Sam"; removed members as "1 former member").

- **Saving.** A press changes the button at once, then inserts `{ message_id, user_id }` (give) or deletes your own like on that message (take back). If that fails, the button goes back and says so. Presses while a save is on its way are ignored, so a double-click gives one meeple. "Already liked" (23505, from another tab) counts as saved.
- **Colours.** The icon is `assets/images/meeple.svg#meeple`, drawn inline with `<use>` and painted with `currentColor`, so `--meeple-inactive` and `--meeple-active` (COLORS.md) colour it. Replace the art in that file and every button follows; keep the shape's `id="meeple"` and `fill="currentColor"`.
- **Testing.** `tests/js/test_017_meeples.js` runs against a fake client; `tests/manual/test_017_meeples.md` is the check on dev.

| Symptom | Likely cause |
|---------|--------------|
| "Couldn't load. Check your connection…" under the board | The console has the error. Signed in but not a member, or something stripping the sign-in header from requests to Supabase (an ad blocker, see ISSUE-033). |
| "Couldn't post your message" | The console has Supabase's error. 42501: the poster isn't an active member, or the year changed since the page loaded (reload). |
| "Couldn't give your meeple" or "Couldn't take back your meeple" | The console has Supabase's error. 42501: not an active member, or since the page loaded the host deleted the message or archived its year (reload). |
| Meeple buttons with no icon, just a count | `assets/images/meeple.svg` is missing, or its shape lost `id="meeple"`. |
| Every meeple shows 0 after a deploy | The board's columns lost the likes embed. `tests/js/test_017_meeples.js` checks it. |

### Deleting messages (the admin)

`public/js/moderation.js` (ISSUE-026, ADR-039) gives the admin a red **Delete** button on every message: on the board, after the meeple, and in the admin panel's **Messages** section (`public/js/admin-messages.js`, `#/admin/messages`), which lists this year's messages without the compose box or meeples.

- **Asking first.** The browser's own `confirm()` names the author ("Delete this message by Sam? Its meeples go with it, and it can't be undone."). Cancelling sends nothing.
- **What goes.** The message, its meeples (`ON DELETE CASCADE`) and its activity feed line (the feed is a view over the messages). There's no undo. Nothing else changes.
- **The request.** `.delete().eq('id', id).select('id')`. No row back is a failure: Row Level Security refused it, or it was already deleted somewhere else. The message stays on the page and the button says so. On success the message is removed, and keyboard focus moves to the next message's Delete.
- **Who can.** Only an active admin, enforced by the database (`messages_delete` policy, `tests/db/test_026_moderation.sql`). Members never see the button. Earlier years' messages can't be deleted through the API at all, only in the SQL Editor.
- **Testing.** `tests/js/test_026_moderation.js` runs against a fake client; `tests/manual/test_026_moderation.md` is the check on dev.

| Symptom | Likely cause |
|---------|--------------|
| "Couldn't delete that message" | The console has the error. No row back means it was already deleted (reload) or the signed-in profile isn't an active admin. 401 or 42501: the sign-in header didn't reach Supabase (an ad blocker, see ISSUE-033). |
| The admin sees no Delete buttons | The profile's `role` isn't `admin`, or the page was loaded before the role changed (reload). |
| A deleted message still shows in another tab | Expected until that tab reloads: nothing is live. |

---

## Admin: Theme panel

`#/admin/theme` (`public/js/admin-theme.js`, ISSUE-025, ADR-038) sets this year's event date, theme title and description, which the sidebar shows to members and the landing page's date shows to everyone.

- **This year** is `current_event_year()`: the panel asks for it, then reads that year's `event_settings` row, listing its columns. The intro line names the year.
- **Limits are the database's** (`001_schema.sql`): a real date; a title that isn't blank and is at most 100 characters; a description of at most 1,000, optional. Characters are counted as Postgres counts them, after trimming. `MAX_THEME_TITLE_LENGTH` and `MAX_THEME_DESC_LENGTH` must match the checks; a test reads them out of the migration. Use `validateThemeSettings` (ISSUE-028's form can too).
- **Save updates only what changed**, filtered to the year, and asks for the row back: no row back is a failure (Row Level Security). If the year has no row yet (a fresh install), Save creates it. There's no PostgREST upsert, because it would also try to set `year`, which the admin may not change.
- **Your own sidebar updates as soon as you save**: the panel redraws it (it reads the settings again). Everyone else's catches up the next time they open or reload the site (A9: nothing is live). The confirmation says so.
- **The database is the guard:** only an active admin may update or create a year's settings, `year` and `updated_at` can't be set, and nobody may delete (`tests/db/test_025_event_settings.sql`).

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load this year's event" | The console has the error. Offline, or the sign-in header was stripped (an ad blocker, see ISSUE-033). |
| "Couldn't save", every time | The update matched no row (the profile isn't an active admin) or was refused. The console has Supabase's error; 42501 means a column other than the date, title and description was sent. |
| "This year's event was just set up somewhere else" | Another tab or person created this year's row after the panel loaded. Reload the page. |
| Saved, but your sidebar still shows the old theme | It's redrawn after each save, so this shouldn't happen. Reload; if it persists, the console has the sidebar's error. Other people's sidebars show it after they reload (A9). |

---

## Admin: invitations

`#/admin/invitations` (`public/js/admin-invitations.js`, ISSUE-021, ADR-037; email invitations ISSUE-023, ADR-042) is the admin's first panel. It has four parts: make an invite link, email invitations, this year's invitations, and the non-responders. Email invitations need `db/migrations/008_email_invitations.sql` and the `invite-user` function ([Email](#email)).

- **Making a link** is a plain INSERT of `{ type: 'link', max_uses }` (1 to 50 people). The database makes the token, and refuses one sent from the browser. The new link is copied at once. If the clipboard refuses (Safari, after the request), it's shown selected, ready for Ctrl+C.
- **The link** is `buildInviteUrl(baseUrl, token)`: the site's address plus `?invite=<token>`, exactly what `claim_membership` expects. Locally that's `http://localhost:8000/public/?invite=…`.
- **Email invitations:** type or paste addresses, separated by commas, spaces or new lines (tabs and semicolons work too), up to 50 at a time, and press **Send invitations**.
  - Addresses are lowercased and kept once each. Anything that isn't an address (the sign-in form's rule, plus no `<>()[]":\` left over from a pasted "Name <address>") is named under the box, and nothing is sent until it's fixed.
  - One call to `create_email_invitations(emails)` creates the invitations that are needed. It skips, and says why, anyone already on the guest list, anyone removed from it (Bring back is the way for them), and anyone with a pending email invitation this year. Only a database function can do this, because only it can read profiles' addresses.
  - Each new invitation is then emailed through `sendInvitation()`, one at a time. Its link is the site's address plus `?invite=<token>`.
  - Each address gets a line: **Sent**, **Skipped** (and why), or **Not sent** (and why) with **Retry**. A failed send leaves the invitation pending. Someone who already has a login (they tried signing in before being invited) can't be emailed by Supabase. Their invitation still lets them in when they next sign in, and the line says so.
  - The new invitations appear in the list straight away, and the box is emptied.
- **The list** shows invitations for `current_event_year()`: pending first, then accepted, then revoked, newest first. Pending links have **Copy link**. Pending email invitations have **Send again**, which emails the same link again (the database doesn't record whether an email went out, so this is how to resend a lost or failed one). Anything pending has **Revoke**, which asks first.
- **Revoking** is an UPDATE of `status` alone. `006_invitation_revocation.sql` lets the API make exactly one change, pending → revoked, and stamps `revoked_at` itself. A used-up invitation can't be revoked (55000), and a revoked one can't come back. Database functions that run as the owner (`claim_membership`, ISSUE-024's removal) aren't limited by it.
- **Non-responders** are active guests whose RSVP is still `no_response`, read through `admin_list_users()`. Someone who signed in but hasn't sent the registration form is included and marked. `selectNonResponders(users)` is the rule; ISSUE-027's RSVP follow-up uses it too.

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't create the invitations, so nothing was sent", every time | `008_email_invitations.sql` isn't applied to this project (the console says `create_email_invitations` doesn't exist, or 404 on `/rpc/create_email_invitations`), or the session isn't the admin's (42501). |
| Every address says **Not sent** | The `invite-user` function isn't deployed or is failing: see [SETUP_SUPABASE.md Step 8](./SETUP_SUPABASE.md#step-8-deploy-the-invite-user-function) and the function's log. The invitations are there, pending: press **Send again** once it's fixed. |
| "Too many emails in a short time" | Supabase's hourly email limit (Authentication → Rate Limits). Wait, then use **Send again** on those invitations. |
| The email arrives, but its link loses `?invite=` | The site's address isn't on the project's redirect allow list (SETUP_SUPABASE.md Step 4). The invitation still works: the guest signs in with that address. |
| "Couldn't revoke the invitation", every time, with 23514 in the console | `006_invitation_revocation.sql` isn't applied: without its trigger nothing sets `revoked_at`. |
| "That invitation was used up before it could be revoked" | Someone joined with it after the list loaded. The list has reloaded; nothing is wrong. |
| "Couldn't load the invitations" or "the guest list" | The console has Supabase's error. 42501: the session isn't the admin's, or something is stripping the sign-in header (ISSUE-033). |
| A copied link says "not on the guest list" | It's used up, revoked or from last year (the list shows which), or the guest signed in with an address that has a deactivated profile. |

The round trip, making a link and joining with it in a private window, is [`tests/manual/test_021_invitations.md`](../tests/manual/test_021_invitations.md). Inviting by email and joining from the email is [`tests/manual/test_023_email_invitations.md`](../tests/manual/test_023_email_invitations.md).

---

## Admin: Users panel

`#/admin/users` (`public/js/admin-users.js`, ISSUE-024, ADR-040) is the guest list. It needs `db/migrations/007_admin_users.sql`.

- **`#/admin/users`**: everyone, removed people included, in a table: flag, name, email, country, RSVP, role, status and the date they registered ("Not yet" for someone who signed in but hasn't sent the registration form). Search by name or email, and filter by RSVP. On a phone the table scrolls sideways inside its frame. It reads `admin_list_users()` (`002_rls.sql`), the only way to see addresses.
- **`#/admin/users/new`, "Register someone"**, for a guest who can't sign up themselves: name and email required, RSVP and country optional. `admin_create_user()` makes a profile with no login and no invitation, counted as registered. When that person first signs in with the address (Google or a magic link), `claim_membership` links the profile and they go straight to the dashboard. Afterwards the new person's page opens, where their flag can be added (a flag's storage path needs their id, so it can't be on this form).
- **`#/admin/users/<id>`, one person's page**: their details, their flag (`flags.js`'s picker, worded "their flag"), and a form for name, RSVP and country. Save sends only what changed with a plain UPDATE and asks for the row back; no row back is a failure. A new country shows on the activity feed, as for anyone. As on the profile page, RSVP is Coming or Not coming: someone who hasn't answered shows neither, and once answered there's no going back to "no answer" (ADR-032).
- **Remove** asks first, naming the person, then calls `admin_deactivate_user()`: they lose access at once, their messages and meeples stay (shown as by a former member), and their invitation is freed: an email invitation is revoked, a link gets their use back. **Bring back** (`admin_reactivate_user()`) undoes it and leaves the invitation alone. You can't remove yourself: your own page has no Remove button, and the database refuses it.
- **Not here:** changing someone's role or email address. Nothing in SPEC asks for either; the database has no way to do them through the API (ADR-040).
- **The database is the guard:** all three functions check for an active admin themselves, and the column grants keep role, email and activation out of plain UPDATEs (`tests/db/test_024_admin_users.sql`).

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load the guest list", every time | `admin_list_users()` refused (42501: the profile isn't an active admin) or the sign-in header was stripped (an ad blocker, see ISSUE-033). The console has the error. |
| "Couldn't register them", every time | `007_admin_users.sql` isn't applied to this project (the console says `admin_create_user` doesn't exist, or 404 on `/rpc/admin_create_user`). |
| "Someone on the guest list already has this address" | Someone has it already, ignoring case, possibly a removed guest. Find them in the list (search by the address) and bring them back instead. |
| A guest you registered says "You're not on the guest list" | They signed in with a different address than the one you entered, or their address isn't confirmed yet (magic links confirm it). Check the address on their page. |
| A removed guest says "This account has been deactivated" | That's removal working. Bring them back from their page if it was a mistake. |

---

## Admin: Flags panel

`#/admin/flags` (`public/js/admin-flags.js`, ISSUE-037, ADR-046) downloads every guest's flag for this year as one ZIP file, `board-game-olympics-flags-<year>.zip`. No migration: it reads `admin_list_users()` and `current_event_year()`, and writes nothing.

- **Who's in it:** every active guest with a flag, the admin included, whatever their RSVP. When the panel opens, it lists the active guests with no flag, with their RSVP, each linked to their page on the Users panel, where you can add one for them. Removed guests are in neither.
- **Download before Start New Year.** "This year's flags" are the `flag_url`s on profiles now. ISSUE-028's reset clears them, so afterwards the export is empty until guests upload again. The old files stay in the bucket, but nothing here can export them.
- **Fetching:** one flag at a time, with "Flags downloaded: 12 of 30" and a bar. Whether a flag is in the site's own storage is `flagPathFromUrl(flag_url, id)` from `flags.js`, the same rule the flag picker uses before deleting anything. Don't write a second check here: ISSUE-033 changes flag URLs to go through `/api`, and `flags.js` reads both forms. The file fetched is `client.storage.from('flags').getPublicUrl(path)`, so it goes wherever the client sends storage requests. `fetch()` sends no cookies and skips the cache. The type comes from the file's first bytes (JPEG or PNG).
- **One bad flag doesn't stop it.** A flag that fails to download, isn't a JPEG or PNG, or isn't in the site's own storage is left out and listed, in the panel and in the ZIP's `missing-flags.txt`. If no flag could be fetched at all, no ZIP is saved and the panel says why.
- **File names:** `<Country> - <Name>.<ext>`, e.g. `Genovia - Casey Jones.png`, or `No country - Casey Jones.png`. `/ \ : * ? " < > |` and control characters become `_`; leading and trailing dots and spaces go; each part is cut to 50 characters; accents stay. Names that differ only in case are the same name, as on Windows and macOS: the second gets " (2)". One addition to SPEC: a name too long for macOS (255 bytes of UTF-8, which only long names in Chinese, Japanese or emoji can reach) is cut further.
- **`missing-flags.txt`** lists who has no flag (with country and RSVP), then whose flag was left out and why, and says so when it's no one. It's UTF-8 with a byte order mark and Windows line endings, so TextEdit, Quick Look and Notepad show accents and lines right.
- **The ZIP** comes from `public/js/zip.js`, a small writer with no library (zero dependencies). Files are **stored**, not compressed: JPEG and PNG are compressed already. Each has a CRC-32, names are marked UTF-8, and it's "made by MS-DOS" with no attributes, so a Mac extracts ordinary files you can open. It's checked against `unzip -t`, Python's `zipfile` and macOS's `ditto`. Use it for anything else that needs a ZIP: `buildZip([{ name, data: Uint8Array }], { modified })` returns a Blob.
- **Saving** clicks a hidden download link to a `blob:` URL. The production CSP allows that: following a link isn't a fetch, so nothing needs adding to `connect-src` or `img-src` (checked in headless Chrome under the real policy). The URL is kept for **Save it again** until you leave the panel or press the button again.
- **Memory:** every flag is held in memory while the ZIP is built. Each is at most 2 MB, so 50 guests is at most about 100 MB, and usually far less.
- **The list is as it was when the panel opened.** A flag uploaded since then isn't included until you reopen the panel.

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load the guest list" | `admin_list_users()` refused (42501: the profile isn't an active admin) or the sign-in header was stripped (an ad blocker, see ISSUE-033). The console has the error. |
| Every flag "couldn't be downloaded", with "blocked by CORS policy" in the console | Supabase Storage didn't allow a cross-origin `fetch()` from this site. `tests/manual/test_037_flag_export.md` step 3 checks it. With ISSUE-033's proxy the requests are same-origin and need no CORS header. |
| One flag "couldn't be downloaded" | The console names the file and the HTTP status. A 400 or 404 means its file is gone from the bucket. Upload that guest's flag again. |
| "isn't in the site's own flag storage" | The guest's `flag_url` isn't one `flags.js` made for them (another project, another guest's folder, a picture elsewhere on the web). Upload their flag again from their page. |
| The panel says it saved, but there's no file | The browser blocked or asked about the download. Check its downloads button, or press **Save it again**. |

The round trip on dev, including opening the ZIP in Finder, is [`tests/manual/test_037_flag_export.md`](../tests/manual/test_037_flag_export.md).

---

## Admin: Emails panel

`#/admin/emails` (`public/js/admin-emails.js`, ISSUE-027, ADR-043) has the two bulk emails, each sent by hand: the **RSVP follow-up** and the **event reminder**. Nothing here sends email itself. The panel opens the email in your own mail app, and you press Send there.

- **Who gets it:** `selectRecipients(kind, users)`. The follow-up goes to the Invitations panel's non-responders (`selectNonResponders`: active guests whose RSVP is still `no_response`, including anyone who signed in but hasn't sent the registration form, marked in the list). The reminder goes to active guests who are coming. Removed guests get neither. Each section shows the count and every name and address before anything is sent. With nobody to send to, the button reads "Nobody to email" and is disabled.
- **The subject and message** are prefilled by `buildEmailDraft()` from `EMAIL_TEMPLATES`, and can be edited. They're filled in with the year and event date (the Theme panel's row for `current_event_year()`), the site's address (`baseUrl`), and the location, which is the landing page's (`LANDING_COPY.location` in `landing.js`). There's no location in the database.
- **Sending:** the button checks the subject and message aren't blank, then builds the email with `buildBulkEmail()` (email.js). An address it can't use is shown by name and nothing more happens. Then it asks first ("Email the event reminder to 18 guests?").
  - **The usual case:** it opens a `mailto:` link with everyone in BCC. The link stays on the page, with **Copy and paste instead** for when no mail app opens or the wrong one does (Gmail in the browser, unless the browser has been set to handle `mailto:`).
  - **A list too long for a link** (over 2,000 characters, roughly 50 to 70 guests): it shows the addresses, subject and message to copy into a new email, each with its own Copy button. Put the addresses in **BCC**, not To.
- **Placeholder copy:** both templates are `placeholder: true` until CONTENT_CHECKLIST § RSVP Follow-Up and § Event Reminder are delivered, and the parts still to write read "[Placeholder: …]". A gold bar under the message says so while any is left. To deliver, rewrite the template's `subject` and `body` and set `placeholder: false`. `test_027` fails if any "[Placeholder: …]" is left once it's false. The location is delivered in `landing.js`. Keep private details (a home address, a phone number) out of the templates, because `public/` is served to anyone. Type them into the message before sending.
- **No event date yet:** the panel says so with a link to the Theme panel, and the date's place in the message reads "[Placeholder: …]".

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load the guest list and the event date" | The console has Supabase's error. 42501 from `admin_list_users`: the session isn't an active admin's, or something is stripping the sign-in header (an ad blocker, see ISSUE-033). |
| "This isn't an email address that can be used: …" | That guest's address has a comma, semicolon, space or similar, which a mail app could read as two people. Correct it in Supabase (the `users` table). The panel can't change addresses (ADR-040). |
| Pressing the button does nothing visible, but the panel says the mail app should be open | No mail app is set up for `mailto:` links. Use **Copy and paste instead**, or set your browser or system to open `mailto:` links in your mail app. |
| Someone you expected isn't in the list | Check their RSVP and whether they were removed on the Users panel. The follow-up is only for "no response"; the reminder is only for "coming". |

The round trip on dev is [`tests/manual/test_027_bulk_email.md`](../tests/manual/test_027_bulk_email.md).

---

## Admin: New Year panel

`#/admin/new-year` (`public/js/admin-new-year.js`, ISSUE-028, ADR-045) closes this year's event and sets up the next one. It's used once a year. It needs `db/migrations/009_start_new_year.sql`.

- **The form:** the new year (this year + 1 to start with), the event date, the theme title and description, and a box to type the new year again. **Start 2027** stays off until the typed year matches the year field. The year must come after this year and be at most 5 years ahead (`MAX_YEARS_AHEAD`, a typo guard). The date, title and description follow the Theme panel's rules (`validateThemeSettings`).
- **One call,** `start_new_year(new_year, event_date, theme_title, theme_desc)`, in one transaction. If anything fails, nothing changes.
  - It adds the new year's `event_settings` row, so `current_event_year()` moves to it. The board, meeples, claims and activity feed start empty. Last year's rows stay in the database, out of sight (ADR-008).
  - It clears every profile's country and flag and sets every RSVP to "no response". Accounts, roles, removed people and sign-in links stay, so returning guests sign in as before. No claims are logged, and flag files stay in storage.
  - Last year's pending invitations stop working, because `claim_membership` accepts only this year's. They keep their status in the database.
- **Afterwards:** the form gives way to "2027 has started", and the sidebar beside it is redrawn. Next steps link to the Emails panel, the Invitations panel and the Theme panel. The Emails panel's RSVP follow-up now goes to every active guest: that's how returning guests hear about the new year. Everyone else sees the new year the next time they open or reload the site.
- **Before inviting anyone to the new year,** update the Invite email. It names the event date and the theme: edit `documentation/email-templates/invite.html`, then paste it into prod's dashboard (SETUP_SUPABASE.md Step 8). Also check that the Rules page (`RULES_SECTIONS` in `public/js/rules.js`) and the game list sheet still hold.
- **The database is the guard:** only an active admin may call it, and a year that isn't after the current one is refused (`tests/db/test_028_new_year.sql`).
- **On dev it's for good.** Once dev has a 2026 event, `db/seed/002_test_data_2025.sql` refuses to run (ADR-019), and `test_005_seed.sql` fails because the seeded people's countries and RSVPs are cleared. There's no script to put dev back yet.

### If it was a mistake

There's no undo in the site. A wrong date or theme is fixed in the Theme panel. Anything else is SQL in the SQL Editor. Replace the years with your own.

- **The wrong year** (2028 instead of 2027): move everything made since into the right year, then rename the row.
  ```sql
  begin;
  update public.messages set event_year = 2027 where event_year = 2028;
  update public.country_claims set event_year = 2027 where event_year = 2028;
  update public.invitations set event_year = 2027 where event_year = 2028;
  update public.event_settings set year = 2027 where year = 2028;
  commit;
  ```
- **Started too early** (it should still be 2026): the same three updates into 2026, then `delete from public.event_settings where year = 2027;` before `commit`. Everyone's country, flag and RSVP stay cleared: the database keeps no copy. Each person's last 2026 claim is still in `country_claims`, and their old flag file is still in storage, so they can be put back by hand.

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't start the new year", every time | `009_start_new_year.sql` isn't applied to this project (the console says `start_new_year` doesn't exist, or 404 on `/rpc/start_new_year`), or the session isn't an active admin's (42501), or something is stripping the sign-in header (an ad blocker, see ISSUE-033). |
| "The current year has changed since this page loaded" | Another tab, or an earlier press whose answer was lost, already started a new year. Reload the page to see which year is current. |
| **Start** stays greyed out | The typed year doesn't match the year field exactly. |
| "That's more than 5 years ahead" | The typo guard. If the event really skips that long, change `MAX_YEARS_AHEAD` in `admin-new-year.js`. |
| A guest still sees last year's messages | Their page was open during the reset. Nothing is live: they see the new year after a reload. |

The run on dev is [`tests/manual/test_028_new_year.md`](../tests/manual/test_028_new_year.md). Read its warning first.

---

## Email

The admin panel sends email through `public/js/email.js` (ADR-002, ADR-029):

| Need | Use |
|------|-----|
| Email one invitation | `await sendInvitation(client, { email, redirectTo })` → `{ ok: true }` or `{ ok: false, message }`. It calls the `invite-user` Edge Function. |
| One email to many people | `buildBulkEmail({ recipients, subject, body })` → a `mailto:` link with everyone in BCC, or, when that would be too long, text to copy. |

`supabase/functions/invite-user/index.ts` is the reference copy of the function. It's plain JavaScript with no imports, so `tests/js/test_022_email.js` runs the real file in the browser. To deploy or update it, and to test the deployed copy with `tests/deploy/test_022_invite_function.sh`, see [SETUP_SUPABASE.md Step 8](./SETUP_SUPABASE.md#step-8-deploy-the-invite-user-function).

---

## Upgrading the Supabase JS client

`public/index.html` loads one exact version with a Subresource Integrity hash (ADR-006). The browser refuses the file if its contents ever change. To upgrade:

1. Choose a version on npm that's at least two weeks old (`@supabase/supabase-js`) and read its changelog for breaking changes.
2. Compute the new hash:
   ```sh
   V=2.118.0   # the version you chose
   curl -fsS "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@$V/dist/umd/supabase.js" \
     | openssl dgst -sha384 -binary | openssl base64 -A; echo
   ```
3. In `public/index.html`, update the version in the script `src` and set `integrity="sha384-<hash>"`.
4. In `scripts/_headers.template`, put the same new URL in the Content-Security-Policy's `script-src` (ADR-044). Otherwise production blocks the new file and shows "Board Game Olympics can't start".
5. Run `tests/run.sh` and `tests/deploy/test_030_deploy.sh`, then click through login on dev before deploying.

---

## Deploying

Pushing to `master` deploys automatically. The site is a Cloudflare Worker that serves static files and runs one small script, the API proxy, for `/api/*` only (ADR-030, ADR-026). Cloudflare Pages was the original plan, but new Pages projects can no longer be created.

- **What gets served:** `public/` only. That's set by `assets.directory` in [`wrangler.jsonc`](../wrangler.jsonc), at the repo root.
- **The API proxy:** `worker/api-proxy.js` (`main` in `wrangler.jsonc`, with `assets.run_worker_first: ["/api/*"]`). Some ad blockers strip the sign-in token from requests to another site, so in production the browser sends every Supabase request to the site's own `/api/`, and the script forwards it to the project in `wrangler.jsonc`'s `vars.SUPABASE_URL`. It forwards `auth/v1/`, `rest/v1/`, `storage/v1/` and `functions/v1/` and nothing else, drops cookies, caches nothing and logs nothing that matters. Its header comment explains the rest. Workers Logs is off (`observability`). Script requests count toward the Free plan's 100,000 a day (SETUP_CLOUDFLARE.md, The API proxy's limits and logs).
- **Deploy command:** `npx wrangler deploy`, Cloudflare's default. Cloudflare's own tool runs it on Cloudflare's machine, so the repo still has no `package.json` and nothing to install.
- **Build command:** `sh scripts/write-config.sh` (ISSUE-030). From the Worker's build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, it writes two gitignored files into `public/` before Wrangler uploads it:
  - `config.js`, in `config.example.js`'s shape, with `SUPABASE_URL: '/api'` and the publishable key;
  - `_headers`, the security headers Cloudflare adds to every static file: a copy of `scripts/_headers.template` (ADR-044). Its Content-Security-Policy allows requests and pictures from the site itself only. Wrangler reads it as settings and doesn't serve it.

  The build fails, writing nothing, if a variable is missing or empty, the key isn't a publishable key (a secret key is refused with a reminder to revoke it), the URL isn't just `https://<ref>.supabase.co`, or either of `wrangler.jsonc`'s two `SUPABASE_URL` lines (`vars`, and its copy in `previews.vars`) is still the placeholder or names a different project. The build log says which.
- **Changing the Supabase project** means changing four settings: the build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, and both `SUPABASE_URL` lines in `wrangler.jsonc`, `vars.SUPABASE_URL` and `previews.vars.SUPABASE_URL`. Cloudflare's Worker Previews don't inherit `vars`, so the copy is required. Every deploy of a commit, previews included, uses the project its `wrangler.jsonc` names.
- **Security headers:** edit `scripts/_headers.template`, never `public/_headers`, which every build overwrites. Neither `python3 -m http.server` nor `tests/run.sh` sends them, so locally the site runs without a CSP; `tests/deploy/test_030_deploy.sh` is what checks the page under it.
- **Check a deploy:** `tests/deploy/test_030_deploy.sh <site URL>` runs test_034's checks (the page is served, the repo-only files aren't), then checks `/config.js` and the security headers. `tests/deploy/test_033_api_proxy.sh <site URL>` checks `/api`. Run both against a preview before merging a change to the build or the proxy, and against `https://boardgameolympics.net` after.

Full setup is in [`SETUP_CLOUDFLARE.md`](./SETUP_CLOUDFLARE.md), with ADR-003, ADR-030 and ADR-044 for the reasons. **Launch day:** [`tests/manual/test_030_launch.md`](../tests/manual/test_030_launch.md) puts every production setup step from both setup guides in order, then smoke-tests the live site.

## Workflow

- Every change is an issue in ISSUES.md. One branch per issue, `issue/###-short-description`, cut from `master`.
- Commits look like `[ISSUE-###] What this commit does`.
- PRs target `master`. The Boss reviews and merges.

## Placeholder content

These images in `public/assets/` were made as placeholders during development. The Boss chose to keep them for launch (2026-12-12, CONTENT_CHECKLIST § Graphics):
- `meeple.svg`, `default-avatar.png`, `logo-small.png` and `favicon.ico`;
- `images/logo-landing.png`, a 960 px copy of `logo.png` for the landing page (ADR-024);
- `images/og-image.png`, the 1200 × 630 link-preview image.

To replace one later, keep its file name. For the logo, also regenerate the two derived images (below).

**The copy was delivered in ISSUE-040** (2026-12-12). One gap stays on purpose: the event reminder email's last-minute details, which the admin writes each time it's sent (ADR-049). `tests/js/test_040_content.js` fails if any other placeholder comes back.

**Placeholder copy is marked** so none reaches production by accident (ADR-024):
- On the page it reads "[Placeholder: …]".
- In the source it carries `data-placeholder` (an element in `index.html`), or `placeholder: true` (`LANDING_COPY` in `public/js/landing.js`; `RULES_SECTIONS` and `GAME_LIST` in `public/js/rules.js`; `EMAIL_TEMPLATES` in `public/js/admin-emails.js`, the bulk emails' wording).
- To deliver a piece, replace the text and remove the mark.
- To list what's left, leaving out the comments that mention the marks (today it shows only the event reminder's line in `admin-emails.js`):
  ```sh
  grep -rnE 'placeholder: true|<[A-Za-z][^>]*[[:space:]]data-placeholder' public/ | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(\*|//)'
  ```

**If the logo changes**, regenerate the two derived images:
```sh
# The landing logo: 960 px wide, transparency kept.
sips -s format png --resampleWidth 960 public/assets/images/logo.png --out public/assets/images/logo-landing.png
```
For `og-image.png`, make any 1200 × 630 PNG. The current one is a page showing the logo above the name on `#121212`, screenshotted with
`"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --hide-scrollbars --force-device-scale-factor=1 --window-size=1200,630 --screenshot=og-image.png page.html`.
If the landing logo's size changes, update `LANDING_LOGO_WIDTH` and `LANDING_LOGO_HEIGHT` in `landing.js`, and the `aspect-ratio` on `.landing-logo` in `styles.css`.
