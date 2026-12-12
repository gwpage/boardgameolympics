# Architecture Decision Records

Non-obvious design decisions for Board Game Olympics, newest last. Each record says *why*, so whoever picks this up next year doesn't have to rediscover it.

Format: `~/.claude/rules/quality.md`. Open work that implements these lives in [`ISSUES.md`](./ISSUES.md).

---

## [ADR-001] Zero-dependency browser test harness + SQL ASSERT scripts

- **Date:** 2026-11-13
- **Status:** Accepted
- **Context:** The development rules require tests to be written before implementation, and a passing suite before every PR. The spec forbids frameworks, npm, and build steps. The development machine has no Node, Deno, or psql installed, only Python 3 and Chrome. The app code is browser JavaScript that depends on the DOM, `document.cookie`, and image decoding, none of which Node provides without a third-party shim such as jsdom.
- **Decision:**
  - **JS tests** are ES modules in `tests/js/test_###_*.js`. They import source from `public/js/` and run in a real browser via a small hand-written harness: `tests/harness.js` (describe/it/assert, async support) and `tests/index.html` (registry and reporter).
  - **Headless runs:** `tests/run.sh` starts `tests/server.py`, a Python-stdlib static server, and opens `tests/index.html?report` in headless Chrome with a throwaway profile. The page POSTs its JSON results to the server, and `run.sh` waits for them **in real time**, then prints the report and exits non-zero on any failure, crash, or timeout. Chrome's `--dump-dom` was tried first: it only waits for async tests with `--virtual-time-budget`, and virtual time fast-forwards timers while work happens off the main thread. Image-decoding tests then timed out at random (amended 2026-11-13 during ISSUE-001).
  - **Isolation:** tests never touch the network; Supabase is replaced with fakes.
  - **DB tests** are plain SQL in `tests/db/test_###_*.sql`. Each wraps its assertions in `begin; … rollback;` using PL/pgSQL `ASSERT`, and simulates roles with `set local role` and `request.jwt.claims`. They are pasted into the Supabase SQL Editor and run against the **dev** project only.
  - **Deploy tests** (`tests/deploy/*.sh`) use only `bash` and `curl`.
- **Consequences:**
  - Nothing to install, and nothing to keep updated between yearly events.
  - Tests exercise the real browser runtime, so cookie, DOM, and image-decoding behaviour is genuinely tested.
  - Headless runs need Chrome (`CHROME_BIN` overrides its path). A full run takes a couple of seconds.
  - Every test file must be listed in the registry in `tests/index.html`. A missing or broken module is reported as a failed test, never silently skipped.
  - SQL tests are run by hand in the dashboard. That's acceptable at this project's size; `psql` can be added later without changing the test files. (Amended 2026-11-14: they can also run against a throwaway local Postgres, see ADR-013. The dashboard run on dev is still the acceptance check.)
  - There is no CI test run. The suite is run locally before each PR.

---

## [ADR-002] Invitations via a Supabase Edge Function; bulk emails via `mailto:`

- **Date:** 2026-11-13
- **Status:** Accepted
- **Context:** The spec says invitations, RSVP follow-ups, and event reminders are all sent "via Supabase using Gmail SMTP". Supabase's custom SMTP setting, however, is only used by **Supabase Auth** for magic links, confirmations, and its built-in invite email. A static site has no way to send arbitrary email. Inviting a user through Auth requires a secret key (formerly the `service_role` key), which must never reach the browser. Supabase Edge Functions block outbound SMTP on ports 25 and 587, so hand-rolling Gmail SMTP inside a function isn't dependable.
- **Decision:**
  - **Invitations:** an `invite-user` Edge Function, deployed from the Supabase dashboard editor with no CLI, handles them.
    - It verifies that the caller's JWT belongs to an active admin.
    - It calls `auth.admin.inviteUserByEmail` with a redirect URL that carries the invite token.
    - Supabase then sends the Invite template through the configured Gmail SMTP.
    - The secret key (`sb_secret_…`) is read from the function's built-in `SUPABASE_SECRET_KEYS` environment variable and never leaves the server. (Amended 2026-11-14: originally the legacy `service_role` key, see ADR-014.) The function source is committed under `supabase/functions/invite-user/` as the reference copy.
  - **Bulk emails:** RSVP follow-ups and event reminders are built in the admin panel as a `mailto:` link, with recipients in BCC and the subject and body prefilled and editable. It opens the admin's own mail app, and the admin clicks Send. If the link exceeds safe URL length, the panel offers "copy recipients" and "copy body" instead.
- **Consequences:**
  - No new services or accounts. Invitations are sent automatically, as the spec requires.
  - Bulk sends stay manual, also as the spec requires, and go out from the admin's real Gmail.
  - `inviteUserByEmail` fails for emails that already have an Auth account. Returning users from previous years get no invite email; after **Start New Year** they are all `no_response`, so the RSVP follow-up serves as their annual invitation.
  - Supabase invite links are short-lived (≤24 h). Expiry is harmless, because membership is also granted when an invited email signs in later by Google, Facebook, or magic link.
  - The spec's Email section has been updated to match.

---

## [ADR-003] Site files under `public/` with a deploy-time `config.js`

- **Date:** 2026-11-13
- **Status:** Accepted
- **Context:** The spec keeps Supabase settings in a gitignored `config.js` and auto-deploys from GitHub to Cloudflare Pages with no build step. Those two conflict: a git-based deploy never sees the gitignored file, so production would have no config. Separately, using the repo root as the Pages output directory would publicly serve `documentation/`, `db/`, `tests/`, and `scripts/`.
- **Decision:**
  - **Layout:** everything the browser loads lives in `public/` (`index.html`, `config.example.js`, `css/`, `js/`, `assets/`). Repo-only material stays at the root.
  - **Pages settings** (amended 2026-12-05: the site is now hosted as a Workers static-assets site, not on Pages. The same three settings now live in `wrangler.jsonc` and the Worker's build settings. See ADR-030):
    - Build command: `sh scripts/write-config.sh`, a few lines of POSIX shell with no npm.
    - Build output directory: `public/`.
    - Environment variables: `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. (Amended 2026-11-14: originally `SUPABASE_ANON_KEY`, see ADR-014.)
  - **Config writer:** the script writes `public/config.js` and fails the build if either variable is missing.
  - **Local dev:** copy `public/config.example.js` to `public/config.js`. The existing `.gitignore` pattern `config.js` covers that path.
  - **Paths:** site code uses only relative paths, so it works at `/` in production and at `/public/` on a local server rooted at the repo. The test page needs the repo root as its server root to import `../public/js/*`.
- **Consequences:**
  - Keys stay out of git, push-to-deploy still works, and only site files are publicly served.
  - There is technically a "build command", but it only writes one file: no bundling, transpiling, or dependencies.
  - Root-absolute URLs (`/css/…`) are not allowed in site code; ISSUE-001 adds a test for this.
  - The spec's Configuration and Project Structure sections have been updated to match.

---

## [ADR-004] GitHub Actions keep-alive ping for the free-tier Supabase project

- **Date:** 2026-11-13
- **Status:** Accepted
- **Context:** Supabase pauses free-tier projects after 7 days without API traffic. Board Game Olympics is busy for one or two months a year and idle the rest, so without intervention the first visitor each season would see errors until the project is restored by hand. The spec rules out Cloudflare Workers and aims for free tiers.
- **Decision:**
  - `.github/workflows/keepalive.yml` runs on a schedule every 3 days, and on demand via `workflow_dispatch`.
  - It `curl`s the anonymous `get_public_event_info` RPC using `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, stored as repo secrets. The key goes in the `apikey` header only. (Amended 2026-11-14: originally `SUPABASE_ANON_KEY`, see ADR-014.)
  - A failed request fails the workflow, and GitHub emails the repo owner.
- **Consequences:**
  - Free, no code dependencies, and failures are visible.
  - The repository is **public**, and GitHub disables scheduled workflows in public repos after 60 days without repository activity. Between events the Boss will get an email roughly 2–3 times a year and must re-enable the workflow: Actions → keepalive → Enable workflow, then Run workflow once. This procedure is documented in SETUP_SUPABASE.md (ISSUE-031).
  - If the re-enable chore becomes annoying, the options are to make the repo private (the 60-day rule doesn't apply there) or to upgrade to Supabase Pro for the season.

---

## [ADR-005] Native ES modules with no build step; classic scripts only for globals

- **Date:** 2026-11-13
- **Status:** Accepted
- **Context:** The spec rules out frameworks, bundlers and transpilation, and wants one JS file per feature. Functions have to be importable by the browser test page (ADR-001) without starting the app. Two pieces of setup must exist before any app code runs: the Supabase settings (`config.js`) and the Supabase client (a CDN bundle that defines a global).
- **Decision:**
  - App code in `public/js/` is native ES modules. `index.html` loads `js/app.js` with `<script type="module">`, and `app.js` imports the other feature modules.
  - `config.js` (defines the global `CONFIG`) and the Supabase UMD bundle (defines the global `supabase`) stay **classic** scripts with `defer`, placed before the module. Deferred classic scripts and module scripts run in document order, so both globals exist when `app.js` runs.
  - The theme bootstrap stays a small inline classic script in `<head>`, so the right theme paints first (COLORS.md).
  - `app.js` only calls `boot()` when the page is **not** marked `data-test-page`. The test page sets that attribute, so importing app modules never starts the real app.
- **Consequences:**
  - Zero tooling; what's in the repo is exactly what runs.
  - ES modules don't load from `file://`, so local development needs a static server (`python3 -m http.server`).
  - Each module is a separate request. That's negligible at this app's size, and Cloudflare serves them over HTTP/2.
  - Requires a modern evergreen browser (ES modules, top-level await in tests). This is acceptable for an invite-only site.

---

## [ADR-006] Supabase JS client pinned to an exact version with Subresource Integrity

- **Date:** 2026-11-13
- **Status:** Accepted
- **Context:** The spec loads the Supabase JS client from a CDN. It is the project's only third-party code. A floating tag like `@2` could change behaviour under the app at any time, which is risky for a site that sits untouched for months. Separately, a compromised or altered CDN file would run with full access to users' sessions.
- **Decision:**
  - Load the UMD bundle from jsDelivr pinned to **`@supabase/supabase-js@2.118.0`** (published 2026-10-15; at least two weeks old when chosen): `https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/dist/umd/supabase.js`.
  - Add `integrity="sha384-…"` and `crossorigin="anonymous"`. jsDelivr sends `Access-Control-Allow-Origin: *`, so the integrity check works.
  - Upgrades are deliberate: follow the procedure in README.md (pick a version, recompute the hash, run the tests, check login on dev).
- **Consequences:**
  - The client never changes unless someone edits `index.html`. If the file's bytes ever change, the browser refuses to run it, and login fails loudly instead of running unknown code.
  - If jsDelivr is unreachable, the app can't talk to Supabase. That's accepted; vendoring a copy into `public/` is the fallback if it ever becomes a problem.
  - The production Content-Security-Policy (ISSUE-030) must allow `https://cdn.jsdelivr.net`.
  - A scaffold test checks that the URL is pinned to an exact `x.y.z` version and carries a sha384 hash.

---

## [ADR-007] User profiles are independent of Supabase Auth accounts

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** The spec has the admin "register a user on their behalf" for people who can't sign in themselves. It also seeds the admin and 20 test users who have never logged in. A Supabase Auth account (`auth.users`) only exists once someone signs in or is invited by email. If `users.id` were the Auth id, none of those profiles could exist (assumption A1).
- **Decision:**
  - `public.users.id` is the profile's own UUID.
  - `users.auth_user_id` is nullable and unique, and references `auth.users(id)` with `on delete set null`.
  - A profile is linked on sign-in by matching the sign-in email to `users.email`, ignoring case (`claim_membership`, ISSUE-012).
  - RLS policies and RPCs identify the caller with `current_member_id()`, which maps `auth.uid()` to the active profile's id. They never compare a row's owner with `auth.uid()` directly.
- **Consequences:**
  - Seeded and admin-created profiles work, and are claimed automatically the first time their owner signs in with that email.
  - Emails must be unique ignoring case, enforced by the unique index on `lower(email)`.
  - One Auth account maps to at most one profile.
  - Deleting an Auth account from the dashboard unlinks the profile instead of deleting it, so the person can sign in again and be re-linked.
  - Every ownership check goes through `current_member_id()`. A policy that compares `user_id` with `auth.uid()` is a bug.

---

## [ADR-008] Yearly archive via `event_year` and `current_event_year()`

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** "Start New Year" must hide the previous year's messages, country claims and invitations while keeping them in the database. The spec's data model has no year marker (assumption A2).
- **Decision:**
  - `messages`, `country_claims` and `invitations` have `event_year integer not null`, defaulting to `current_event_year()`.
  - `current_event_year()` is the highest `event_settings.year`.
  - On a fresh install, before any `event_settings` row exists, it falls back to the calendar year, so rows always get a year.
  - `event_year` is deliberately not a foreign key, so posting doesn't depend on a settings row existing.
  - Likes need no year of their own; they belong to their message.
  - The UI and RLS policies show only the current year.
- **Consequences:**
  - Start New Year (ISSUE-028) inserts one `event_settings` row and resets profiles. Nothing is moved, copied or deleted, and the archive stays queryable by year.
  - Rows created before the first settings row are stamped with the calendar year. If the admin then creates settings for a different year, those early rows become "archived". That can only happen on a fresh install. ISSUE-030's production checklist has the admin set the event date (creating the first settings row) before inviting anyone.
  - ISSUE-003's insert policies must require `event_year = current_event_year()`. Otherwise a client could post into a past or future year.

---

## [ADR-009] Invitations: `revoked` status, multi-use links, database-generated tokens

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** The spec wants revocable invitations and "one-time-use (or limited-use)" links, but its model has only `pending`/`accepted` and no use count (assumption A3). Link tokens are the only thing standing between the public and registration, so they must be unguessable.
- **Decision:**
  - `status` also allows `revoked`, with `revoked_at` set exactly when the status is `revoked`.
  - `max_uses` defaults to 1 and is always 1 for email invitations. `use_count` runs from 0 to `max_uses`.
  - Status becomes `accepted` when `use_count` reaches `max_uses`. `accepted_at` records the first use.
  - The token is generated by the column default, never in the browser: two v4 UUIDs concatenated without hyphens. That gives 64 lowercase hex characters carrying 244 bits from Postgres's cryptographic RNG. A CHECK constraint enforces the format.
- **Consequences:**
  - No `pgcrypto` extension is needed: `gen_random_uuid()` is built in and uses the server's strong random source.
  - The client can reject a malformed `?invite=` value before calling the server (`parseInviteToken`, ISSUE-012).
  - An accepted invitation can still be revoked. Removing a user does this, which frees their email for a fresh invitation (ADR-010).

---

## [ADR-010] Removing a user deactivates them; history is never deleted

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** The spec says "Remove a user: deactivates their account and frees up their invitation". Deleting the row would erase their messages, likes and claims, which the yearly archive is meant to keep (assumption A4).
- **Decision:**
  - `users.is_active` and `users.deactivated_at` change together; a CHECK keeps them consistent.
  - A deactivated user fails `is_member()` and `is_admin()`, so RLS gives them nothing. That includes a deactivated admin.
  - Removal revokes the invitation recorded in `users.invitation_id`, so the same email can be invited again (ISSUE-024). *Amended by ADR-040 (2026-12-06): an email invitation is revoked; a shared link gets the person's use back instead, so it still works for everyone else.*
  - Every foreign key to `users` is `on delete restrict`. A hard delete of a user with any history fails loudly instead of cascading.
- **Consequences:**
  - The admin can undo a removal by reactivating the profile.
  - The removed user's messages stay on the board. Members can no longer read the author's profile, so the board shows "Former member" (decided in ISSUE-003, ADR-017; amended 2026-11-15).
  - Tidying up test users means deactivating them, or deleting them only when they have no history.

---

## [ADR-011] Country claims are written only by a database trigger

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** The activity feed shows "Alex claimed Genovia" entries from `country_claims`. If clients could insert claims, a member could forge claims for other people or flood the feed. SETUP_SUPABASE.md originally said "users can create their own" (assumption A10).
- **Decision:**
  - An `AFTER INSERT OR UPDATE OF country` trigger on `users` inserts a claim whenever a user's country becomes a new non-null value.
  - Re-saving the same value or clearing the country records nothing.
  - The trigger function is `SECURITY DEFINER`, because no role gets an INSERT policy on `country_claims` (ISSUE-003).
  - The admin editing someone's country also records a claim.
- **Consequences:**
  - Saving a profile is one write; the claim follows automatically and always matches the profile.
  - Start New Year clears every country without creating claims.
  - Seed data with historical claim dates (ISSUE-005) inserts the user with their country, which creates the claim, then updates that claim's `claimed_at`. The seed runs as the table owner, so RLS doesn't apply.

---

## [ADR-012] Schema conventions

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** The schema will be read and changed by someone who last saw it a year ago, through the Supabase dashboard rather than an ORM. Supabase also exposes every table and function through a public API.
- **Decision:**
  - **Enumerations** are `text` columns with `CHECK (… in (…))`, not Postgres enum types. They're easier to change, and they read naturally through the API.
  - **Limits** live in CHECK constraints (listed in the header of `001_schema.sql`). The UI checks the same limits first, for friendly messages.
    - Lengths are `char_length`, i.e. Unicode code points, which match the client's code-point counting.
    - "Not blank" means the value matches `[^[:space:]]`. `btrim()` only strips spaces, so it would let newline-only text through.
  - **`flag_url` must be `https://`**, so a profile can't point other members' browsers at `javascript:`, `data:` or tracking URLs over plain http.
  - **RLS is enabled when a table is created**, with no policies, so new tables deny all API access by default.
  - **`SECURITY DEFINER` functions** use `set search_path = ''` and fully qualified names. EXECUTE is revoked from PUBLIC and `anon` (Supabase grants it by default) and granted only to the roles that need it.
  - **Migrations** are numbered and run in one transaction. They are written to be re-runnable (`if not exists`, `create or replace`, `drop trigger if exists`) and are never edited once applied to production; changes go in a new migration.
  - **`comment on`** documents every table, every function and every column the spec didn't list. The comments appear in the Supabase dashboard.
- **Consequences:**
  - Invalid data can't get in even if a client skips validation.
  - A forgotten policy fails closed: no access, rather than open access.
  - Supabase's Security Advisor will list "RLS enabled, no policy" for every table until ISSUE-003 lands. That is expected.

---

## [ADR-013] Optional local Postgres for running SQL tests

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** ADR-001 made the Supabase SQL Editor the only place SQL tests run. Each SQL mistake then cost a manual round trip through the dashboard, and tests couldn't be shown to pass before a PR. The Boss approved installing Homebrew `postgresql@17` as a development tool.
- **Decision:**
  - `tests/db/run_local.sh` creates a throwaway cluster (Unix socket only) and applies `tests/db/supabase_stub.sql`, which provides Supabase's API roles, default privileges, `auth.users` and `auth.uid()`.
  - It applies every migration **twice**, proving they can be re-run, then the seeds, then the tests.
  - Migrations and tests run as a non-superuser `postgres` role, like the SQL Editor, so permission mistakes aren't masked.
  - The stub refuses to run on a real Supabase database.
  - A passing run in the Supabase dev SQL Editor is still the acceptance check before merging.
- **Consequences:**
  - A full run takes about two seconds. That is quick enough to run constantly, and to check by deliberately breaking the migration that each test actually fails.
  - The stub can drift from real Supabase. When the two disagree, fix the stub.
  - Only the Supabase features the stub imitates can be tested locally. ISSUE-004 will extend it with the storage schema.
  - Nothing in the site or the database depends on these tools. Without them, the SQL Editor workflow from ADR-001 still works.

---

## [ADR-014] Publishable and secret API keys; legacy keys deactivated

- **Date:** 2026-11-14
- **Status:** Accepted
- **Context:** Supabase is deprecating the legacy JWT-based `anon` and `service_role` API keys "by the end of 2026". Their replacements are the publishable key (`sb_publishable_…`) and secret keys (`sb_secret_…`). Neither new key is a JWT. ADR-002, ADR-003 and ADR-004, the spec and the setup guide were all written around the legacy keys, and `config.example.js` named its key `SUPABASE_ANON_KEY`. No code read the config yet, so switching cost only renames.
- **Decision:**
  - The **browser**, the **Pages build** and the **keep-alive ping** use the publishable key. The `CONFIG` property, the Pages environment variable and the GitHub repo secret are all named `SUPABASE_PUBLISHABLE_KEY`.
  - The **`invite-user` Edge Function** reads the secret key from Supabase's built-in `SUPABASE_SECRET_KEYS` environment variable, a JSON object keyed by key name (`default`). The secret key is never copied anywhere else.
  - Hand-written HTTP calls send the key in the `apikey` header only. `Authorization: Bearer` carries only a signed-in user's access token.
  - The legacy keys are **deactivated** on both projects (SETUP_SUPABASE.md Step 3).
  - The Postgres roles are unchanged. A publishable-key request runs as `anon` when signed out and as `authenticated` when signed in. A secret-key request runs as `service_role`. RLS policies and grants need no change.
- **Consequences:**
  - Nothing breaks when Supabase removes the legacy keys.
  - A leaked secret key can be revoked on its own. Rotating the legacy `service_role` key meant rotating the JWT secret, which signed every user out.
  - Supabase's gateway check, `verify_jwt`, doesn't understand the new keys, and Supabase now recommends checking callers inside the function. (Amended 2026-12-02: that has changed, see ADR-029.) The `invite-user` function has to verify the caller's access token and admin role itself anyway (ADR-002). ISSUE-022 decides the `verify_jwt` setting.
  - Supabase's docs suggest an `@supabase/server` helper for Edge Functions. It would be a new dependency, so it is adopted only if ISSUE-022 justifies it.
  - Which key signs users' access tokens isn't part of this decision. (Corrected 2026-12-07, ISSUE-033: this said they were still signed by the legacy JWT secret. Dev signs them with the newer JWT signing keys, ES256, as recently created projects do. Nothing in the site depends on which one signs them.)

---

## [ADR-015] Explicit table grants; column-level grants hide email; admins read emails through an RPC

- **Date:** 2026-11-15
- **Status:** Accepted
- **Context:**
  - Supabase serves every table in `public` through its REST API, and the publishable key is public. GRANTs and RLS are the only security boundary.
  - ISSUE-003 assumed Supabase grants ALL on new tables to `anon` and `authenticated`. On our dev project, `information_schema.role_table_grants` showed only TRUNCATE, REFERENCES and TRIGGER for both roles, with no SELECT, INSERT, UPDATE or DELETE. Projects created at different times evidently get different defaults.
  - The spec says members "can read all profiles", but that would expose every email address (assumption A5).
  - Admins and members both run as `authenticated`. Postgres can grant a column to a role, but not to some users of a role.
- **Decision:**
  - `002_rls.sql` first **revokes all** privileges on every table from PUBLIC, `anon`, `authenticated` and `service_role`, then grants exactly what each role needs. `tests/db/test_003_rls.sql` compares the complete grant list with the expected one, so a missing or extra grant fails the test.
  - **`anon`** gets nothing on any table. Its only door is `get_public_event_info()` (ADR-016).
  - **`service_role`** (the secret key, server side only) gets SELECT, INSERT, UPDATE and DELETE on every table, but not TRUNCATE.
  - **`authenticated`** gets table-level grants where every column is fine to expose, and column-level grants where it isn't:
    - `users`: SELECT only `id, name, country, flag_url, rsvp, role, created_at`, and UPDATE only `name, country, flag_url, rsvp`. No INSERT: profiles are created by `SECURITY DEFINER` RPCs (ISSUE-012, ISSUE-024).
    - `messages` and `message_likes`: INSERT only the author/liker and content columns, so `event_year` and `created_at` always come from defaults. No UPDATE.
    - `invitations`: INSERT only `type, email, max_uses`, so the database owns the token, status, use count and year. UPDATE only `status, revoked_at`. No DELETE.
    - `event_settings`: INSERT `year, event_date, theme_title, theme_desc`. UPDATE everything except `year`. No DELETE.
    - `country_claims`: SELECT only. The trigger is the only writer (ADR-011).
  - The admin reads emails and the account-management columns through **`admin_list_users()`**, a `SECURITY DEFINER` function that raises 42501 unless `is_admin()`.
- **Consequences:**
  - The same migration gives the same result on any project, whatever its defaults, including a prod project created later.
  - A forged `event_year`, `created_at`, invitation token or use count is refused by the database, not just by the UI.
  - **Clients must name columns when reading `users`.** PostgREST's `select=*` asks for every column, and Postgres refuses the whole query. Embeds must list columns too, e.g. `author:users(id,name,flag_url)`.
  - A member's own email isn't readable from `users` either. The profile page shows the email from the Auth session (ISSUE-014).
  - Admin changes to `role`, `email`, `is_active` and links go through RPCs that can enforce rules such as "an admin can't deactivate themselves" (ISSUE-024). A plain UPDATE of those columns is refused, even for the admin.
  - Supabase's Security Advisor may flag `admin_list_users()` as a `SECURITY DEFINER` function exposed through the API. That is intended: it checks the caller itself.

---

## [ADR-016] Signed-out visitors get the event date from a narrow RPC

- **Date:** 2026-11-15
- **Status:** Accepted
- **Context:** The public landing page shows the event date, and the keep-alive ping (ADR-004) needs something anonymous to call. But `anon` can read no table (ADR-015), and opening `event_settings` to `anon` would also expose the theme and every past year (assumption A6).
- **Decision:**
  - `get_public_event_info()` returns `TABLE(year integer, event_date date)`: one row for the current event (the highest `year`), or no row before any event exists.
  - It is `SECURITY DEFINER` with an empty `search_path`, `stable`, and executable by `anon` and `authenticated` only.
  - A test pins the result type, so adding a column needs a deliberate test change.
- **Consequences:**
  - The landing page (ISSUE-010) makes exactly one anonymous call, and shows "Date TBA" on no row or an error.
  - Anything else the landing page shows (location, description) is static copy, not database data.

---

## [ADR-017] Policy model: membership gate, current-year archive, admin-only deletes, "Former member"

- **Date:** 2026-11-15
- **Status:** Accepted
- **Context:**
  - RLS must turn invitation-only access into concrete per-row rules.
  - The spec doesn't say whether members may delete their own messages (assumption A7).
  - Archived years must vanish from the app without being deleted (ADR-008).
  - A removed user's messages stay (ADR-010), but members can only see active profiles (A5).
- **Decision:**
  - **Membership gate.** Every policy starts from `is_member()` or `is_admin()`, both of which require an *active* profile linked to the caller's Auth account. Signed-in strangers and deactivated users see nothing and change nothing.
  - **Ownership** is always `… = current_member_id()`, never `auth.uid()` (ADR-007).
  - **Current year only.** `messages` and `country_claims` are readable only where `event_year = current_event_year()`, for the admin too. Likes are readable and addable only when their message is readable: the policy's `EXISTS` subquery on `messages` runs under messages' own policy. Earlier years stay in the database and are reachable only from the Supabase dashboard. Invitations aren't year-filtered (the admin sees all; the UI filters), and neither are `event_settings`, which members read for the sidebar.
  - **Deletes (A7).** Only the admin deletes messages, including a member's own. Members delete only their own likes. Nobody deletes profiles, invitations, claims or event settings through the API.
  - **Profiles.** Members read active profiles only. The admin also reads deactivated ones.
  - **Removed authors.** A message by a deactivated author stays visible to members, but joining it to `users` returns no author. The UI shows **"Former member"** with the default avatar. The admin still sees the real name.
  - Policies call helpers as `(select public.is_member())`, so Postgres evaluates each one once per statement rather than once per row.
- **Consequences:**
  - The message board, activity feed and likes need no year filter for correctness; RLS supplies it. They should still filter on `event_year` so queries use the `(event_year, created_at desc, id desc)` indexes.
  - The board (ISSUE-016) and activity feed (ISSUE-018) must use a **left** join or embed to the author, and render a null author as "Former member". An inner join would make removed users' items disappear.
  - Like counts include likes from removed users, but "who liked it" can't name them (ISSUE-017).
  - Members can't tidy up their own posts; they ask the host. That matches the spec's moderation model.

---

## [ADR-018] Flag storage: public bucket with no public SELECT policy; per-member folders keyed on profile id

- **Date:** 2026-11-15
- **Status:** Accepted
- **Context:**
  - Flags are members' avatars. Everyone who sees a message or profile must be able to load them, and the spec calls for "public read access and authenticated upload" (SPEC § File Storage).
  - The old setup guide built the bucket and its policies by clicking in the dashboard, so they couldn't be reproduced or tested. It also allowed any signed-in user to upload anywhere, and added a public SELECT policy.
  - On a public bucket, the Storage API serves public URLs with no policy check. A SELECT policy for everyone adds only the ability to **list** the bucket, which Supabase's Security Advisor warns about. The API still needs SELECT to remove or overwrite a file.
  - Storage tables belong to Supabase. The API roles hold ALL on `storage.objects`, with RLS on. The Storage API runs as those roles and depends on those grants.
  - The dev project already had a hand-made `flags` bucket when this was written.
- **Decision:**
  - `db/migrations/003_storage.sql` **upserts** the `flags` bucket as public, with `file_size_limit` 2,097,152 bytes and `allowed_mime_types` `image/jpeg` and `image/png`. Running it corrects a hand-made bucket.
  - Objects live at `{member_id}/{file}`, with the folder named after the profile id (`users.id`), not the auth id (ADR-007). Four policies (`flags_select`, `flags_insert`, `flags_update`, `flags_delete`), all `to authenticated`, apply one rule: `bucket_id = 'flags'` and either `is_admin()` or the first folder equals `current_member_id()`. UPDATE has the rule in both USING and WITH CHECK, so files can't be moved into another folder.
  - "Anyone can read" means the bucket's public URLs. Nobody gets a bucket-wide SELECT policy, so signed-out visitors and members can't list other members' files. Members can list only their own folder; the admin can list them all.
  - Grants on storage tables are left as Supabase sets them. That's an exception to ADR-015, which covers our own tables. RLS is the boundary here.
  - `test_004_storage.sql` requires that the policies on `storage.objects` are exactly these four. Postgres ORs permissive policies together, so a stray hand-made one would quietly widen access.
- **Consequences:**
  - Deactivated users and signed-in non-members can't write, even to their old folder: `current_member_id()` is null for them.
  - Flag files are public to anyone who has or guesses the URL. Paths contain a random profile id and a timestamp, and flags are meant to be shown, so that's acceptable.
  - Admin-made flags sit in the member's folder, so the member can later replace or remove them. Storage's `owner_id` column records whoever uploaded the file. Policies ignore it.
  - A future bucket needs its own policies, and an extension of test_004's exact-policy check.
  - Postgres also applies the SELECT policy to an UPDATE or DELETE that reads a column, which hides mistakes in the other policies. test_004 checks those policies with statements that read no column (see the README).
  - Supabase blocks direct SQL DELETE on storage tables unless `storage.allow_delete_query` is `'true'`, which the Storage API sets for its own deletes. SQL tests set it to simulate API deletes. Deleting a row by SQL would orphan its file, so real deletes always go through the Storage API.

---

## [ADR-019] Seed data: add-only, re-runnable, guarded against prod

- **Date:** 2026-11-16
- **Status:** Accepted
- **Context:**
  - ISSUE-005 needs two seeds: the admin for every project, and the 2025 test event for dev only. Both must be safe to run again.
  - Dev keeps being used after it's seeded, with sign-ins, likes and profile edits. A re-run must not undo those changes, and must not duplicate rows.
  - Country claims are written only by a trigger, stamped with `now()` (ADR-011). The test data needs claims dated in 2025.
  - SEED_DATA_2025.md gives dates but no times. Midnight UTC shows as the previous evening in US time zones.
  - Nothing in a Postgres database says whether it's the dev or prod project.
- **Decision:**
  - **Seeds only add.** Each one inserts what's missing and never updates or deletes an existing row. Rows are matched like this:
    - people by `lower(email)`;
    - event settings by year;
    - messages by author, text and time;
    - likes by message and liker.
  - **One exception.** A seeded person who has never claimed a country gets their seed country, RSVP and registration date. This applies only on the first run, and in practice only to the bare admin profile that `001_admin.sql` creates.
  - **`001_admin.sql` doesn't restore admin rights on a re-run.** The mutation check showed why. The local runner applies seeds twice, so a restoring re-run made a wrong first run look correct. Recovering from a lockout is a documented one-line UPDATE instead (SETUP_SUPABASE.md Step 7).
  - **Historical claims.** Each person is saved with their country, so the trigger writes the claim. Then any claim with `claimed_at = now()` gets the registration time instead. `now()` is fixed for the transaction, so that matches exactly the claims this run created.
  - **Times:**
    - people register at 12:00 UTC;
    - they post at 18:00 UTC, and the two posts on 30 January are an hour apart;
    - a like comes an hour after the later of the post and the liker registering.

    Every documented date then shows unchanged in UTC and in every mainland US time zone.
  - **Guards in `002_test_data_2025.sql`.** It has a DEV ONLY banner. It refuses to run, changing nothing:
    - unless `001_admin.sql` has been applied;
    - if any event after 2025 exists. The test data only makes sense while 2025 is the current year, and this also keeps it out of prod once a real event is set up.
  - **Tests.** `tests/db/run_local.sh` applies the seeds twice. `test_005_seed.sql` then checks exact counts, which proves that re-running duplicates nothing. The test writes out the expected data again on its own, and checks only the 21 seeded people and what they own.
  - **Seed data lives in `pg_temp` functions**, not temporary tables, which the SQL Editor would flag (see README). They're dropped at the end of the script.
- **Consequences:**
  - Re-seeding dev is always safe, but it doesn't reset changes made by hand. A "reset dev" script would need its own issue.
  - `test_005` fails once a seeded person's data changes on dev, say Wiley liking a message. Run it straight after seeding.
  - After Start New Year has been tried on dev (ISSUE-028), there's a 2026 event, so the 2025 seed refuses to run.
  - A brand-new prod project, with no events yet, isn't covered by the guard. The banner and SETUP_SUPABASE.md Step 7 are the safeguard there.
  - Changing the test data means changing SEED_DATA_2025.md, `002_test_data_2025.sql` and `test_005`'s expected data together.

---

## [ADR-020] Theme: explicit `data-theme`, a tested inline copy, and a static header toggle
- **Date:** 2026-11-16
- **Status:** Accepted
- **Context:** COLORS.md sketches the theme system: CSS tokens, an inline `<head>` script and a toggle. ISSUE-006 had to settle what the sketch leaves open:
  - The inline script must run before any module loads, so it can't import `resolveTheme()`. Two copies of the rule can drift apart.
  - `localStorage` can throw (blocked site data, old Safari private mode).
  - The toggle belongs in "the header", but the header was going to come with ISSUE-009's app shell.
  - When should the OS setting stop applying?
- **Decision:**
  - **`<html data-theme>` is always set, to `light` or `dark`.** It's never left off for light. The inline script sets it before the stylesheet loads, and `theme.js` takes over when `app.js` boots. `:root` alone is still the light theme, so the page is readable if scripts never run.
  - **The inline copy is checked by running it.** `test_006_theme.js` pulls the script out of `index.html` and runs it with a fake `window`, `document` and `localStorage`. It covers every combination of saved value (dark, light, none, junk, throwing storage) and OS setting (dark, light, no `matchMedia`). It fails if the script ever chooses differently from `resolveTheme()` and `initTheme()`. Comments alone wouldn't keep the copies in sync.
  - **Two states, with the OS as the default.** The choice is saved only when the toggle is clicked. Until then, live OS theme changes are followed. After a click, the choice sticks. There is no "back to automatic" option.
  - **Storage failures degrade.** If reading fails, the OS setting applies. If saving fails, the choice holds in memory for the rest of the visit. Either way a `console.warn` is logged.
  - **The toggle lives in a static `<header class="site-header">` in `index.html`, outside `#app`.** It's on every view: landing, loading and dashboard. Rendering a view never removes it. It ships `hidden` and empty, and `theme.js` draws its icon and label, then reveals it, so a page whose scripts failed has no dead button. ISSUE-009 adds the logo, nav and logout to this header instead of rendering its own.
  - The icon shows where a click goes: a moon in light mode, a sun in dark. The `aria-label` and tooltip say the same in words, and the icon is `aria-hidden`. The icons are inline SVG drawn in `theme.js`, coloured with `currentColor`.
  - Each token block sets `color-scheme`, so native scrollbars and form controls match the theme.
- **Consequences:**
  - Production's Content-Security-Policy (ISSUE-030) must allow the inline script by its `sha256-…` hash, not with `'unsafe-inline'`. Any edit to the script, even whitespace, changes the hash, and the CSP must be updated with it.
  - Someone who clicks the toggle once never follows the OS again in that browser, unless they clear site data.
  - Other open tabs pick up a new choice on their next load, not live.
  - Changing a colour means changing COLORS.md and `styles.css` together. The test compares them, and fails on any hex colour outside the two token blocks.

---

## [ADR-021] Session in chunked cookies, the implicit auth flow, and an on-page setup error
- **Date:** 2026-11-16
- **Status:** Accepted
- **Context:** SPEC § Session Management wants the session kept in a cookie that effectively never expires, with `persistSession` on. supabase-js keeps it in localStorage by default, but accepts any storage object with `getItem`, `setItem` and `removeItem`. ISSUE-007 had to settle:
  - **Size.** A Supabase session is JSON: two tokens plus the user's metadata and sign-in identities, usually 3–6 KB once encoded. Browsers keep at most 4096 bytes per cookie, and silently drop anything bigger.
  - **Lifetime (A11).** Chrome caps cookie lifetimes at 400 days. Safari caps cookies set from JavaScript at 7 days.
  - **Exposure.** Cookies can only be HttpOnly if a server sets them, and this site has none.
  - **Flow.** supabase-js offers PKCE or implicit.
  - **Failure.** If `config.js` is missing, still holds the placeholders, or has a secret key pasted in, or the CDN script is blocked, the page would sit on "Loading…" forever.
- **Decision:**
  - **Cookie storage** (`createCookieStorage()` in `public/js/supabase.js`):
    - Values are percent-encoded, so `;`, `=`, spaces and unicode are safe. They are then split into chunks of at most 3000 characters, which leaves room under 4096 bytes for the name and attributes.
    - A value that fits one cookie is stored under the storage key, `sb-<project-ref>-auth-token`. A bigger one is stored as `….0`, `….1`, …. (Amended 2026-12-07, ADR-026: supabase-js names the key after the first label of the client URL's host, so behind the `/api` proxy it's `sb-boardgameolympics-auth-token` on the live site.)
    - Every write deletes whichever of that key's cookies the new value doesn't use, so a shrinking session leaves no stale chunks. Chunks are joined before decoding.
    - Attributes: `Path=/; Max-Age=31536000; SameSite=Lax`, plus `Secure` on https. No `Domain`, so the cookies stay on this exact host. No `__Host-` prefix: it requires `Secure`, which doesn't work on `http://localhost`.
    - Every write is read back, because browsers drop refused cookies without an error. If the read-back fails (cookies blocked, or a chunk dropped), the partly written cookies are deleted, the value is kept in memory for the rest of the visit, and a warning is logged. A corrupted cookie reads as signed out, with a warning. Nothing throws into supabase-js.
  - **Implicit flow.** It's already the supabase-js default, but it's set explicitly so an upgrade can't quietly change it. PKCE keeps a verifier in the browser that started the sign-in, so a magic link opened in another browser fails. So does one opened in a mail app's built-in browser, which is common on phones.
  - **One client.** `getSupabase()` creates it on first use and returns the same one after. Nothing else calls `createClient()`. It reads the `CONFIG` and `supabase` globals by name, behind `typeof`, because `config.js`'s top-level `const CONFIG` is global but isn't a property of `window`. A test runs the module in an iframe that declares the globals exactly as the real scripts do.
  - **Validate first, and show problems on the page.** `validateConfig()` rejects:
    - a missing or blank `CONFIG`, URL or key;
    - `config.example.js`'s placeholders;
    - a URL that isn't `https://` (plain `http://` is allowed only for `localhost` and `127.0.0.1`);
    - a key that doesn't start with `sb_publishable_`, with specific messages for a legacy JWT key and the placeholder;
    - `sb_secret_` in any `CONFIG` field. Its message says to remove the key and revoke it.

    A missing supabase-js library and an error thrown by `createClient()` are setup problems too. `boot()` shows the problems in `#app` as a `role="alert"` box, inserted as text, never HTML, and logs them. Any other error is a bug and propagates as usual.
- **Consequences:**
  - Sessions survive browser restarts. supabase-js refreshes the session on every visit and rewrites the cookies, so anyone who visits at least once every 7 days stays signed in on every browser. A Safari user away longer signs in again. Safari applies the same 7-day limit to localStorage, so cookies lose nothing there.
  - Session tokens are readable by JavaScript, exactly as they would be in localStorage, so a cross-site scripting bug could steal them. Never render untrusted HTML. Use `textContent`, or ISSUE-008's `escapeHtml`.
  - The cookies, a few KB, ride along on every request to the site's own origin. Nothing reads them there, and they're never sent to Supabase. (Amended 2026-12-07, ADR-026: the site's own origin now also runs the API proxy for `/api/*`, so in production the cookies reach that Worker script with every Supabase request. It drops `Cookie` before forwarding, so they still never reach Supabase.)
  - With the implicit flow, tokens arrive in the URL fragment (`#access_token=…`). Browsers never send fragments to servers, and supabase-js clears it from the address bar after reading it. ISSUE-009 must let Supabase consume it before routing.
  - Logout (ISSUE-011) calls `signOut()`, which calls `removeItem()`, which deletes every chunk.
  - Someone with cookies blocked can sign in, but is signed out when the page reloads.
  - Supabase's own cookie helper (`@supabase/ssr`) solves this for server-rendered apps. It's an npm dependency built around a server, so it isn't used.

---

## [ADR-022] Shared UI utilities: date handling, keyset pagination, and infinite scroll
- **Date:** 2026-11-16
- **Status:** Accepted
- **Context:** The feed, message board, sidebar and admin all show dates and times, and two of them page through long lists. ISSUE-008 puts the shared helpers in `public/js/util.js`, a file SPEC § Project Structure doesn't list; the spec allows splitting further when needed. Points that needed settling:
  - **Date-only values.** `new Date('2025-02-15')` means midnight UTC, which is February 14 anywhere west of Greenwich. Code that builds local midnight and formats it in UTC fails the opposite way, east of Greenwich. A test can't catch either in a browser that happens to run at UTC.
  - **Timestamp text.** Browsers agree on ISO 8601 with a "T" and an offset, which is what PostgREST sends (verified on Postgres 17: `2025-02-14T18:30:00.123456+00:00`). Other formats parse differently, or not at all, depending on the browser. For example, Chrome reads a space instead of the "T" and Safari doesn't.
  - **Paging.** Offset paging repeats or skips rows when posts arrive mid-scroll. Postgres timestamps carry microseconds and a JavaScript Date only milliseconds.
  - **Infinite scroll.** An IntersectionObserver reports only changes, so a batch that doesn't fill a tall screen leaves the sentinel visible with nothing more to report. Automatic retries after an error would hammer a dead connection.
- **Decision:**
  - **Language.** All formatting uses `en-US`, whatever the browser's language, because the site is in English.
  - **Event date** (`formatEventDate`): the `YYYY-MM-DD` text is checked, built with `Date.UTC`, and formatted with `timeZone: 'UTC'`, so no zone is involved at all.
  - **Timestamps** are moments, shown in the viewer's zone: `formatRelativeTime` ("just now" → minutes → hours under 24 h → "yesterday" / "N days ago" by calendar date → "Feb 8", with the year added if different) and `formatFullTimestamp` for hover text. Anything other than ISO 8601 with a "T" and an offset is rejected with an error, never guessed at. A date-only value gets an error pointing to `formatEventDate`. A future time (viewer's clock behind) reads "just now".
  - **The suite runs in three time zones.** `tests/run.sh` runs every test in the machine's own zone, then at UTC+14 (`Pacific/Kiritimati`) and UTC−12 (`Etc/GMT+12`), by setting `TZ` for headless Chrome and passing `?tz=`. A test fails if the browser isn't in the zone requested, so the extra runs can't silently repeat the first. A full run takes about 4 seconds.
  - **Keyset pagination** (`applyKeysetPage`): order by time desc, id desc, and after the first batch filter with `or=(t.lt."T",and(t.eq."T",id.lt."ID"))`. The cursor (`keysetCursor`) is the last row's time and id **as the strings PostgREST sent**, never passed through Date. Both are checked (an ISO timestamp, a uuid) because they're spliced into the filter. This matches the `(event_year, <time> desc, id desc)` indexes. The real supabase-js builder produced this query string, and dev PostgREST parsed it; a malformed control got `PGRST100`.
  - **Infinite scroll** (`createInfiniteScroll`): one sentinel element after the list both triggers loading and shows the status (loading, error with a Try again button, empty or end text). The first batch loads at once. After each batch the sentinel is unobserved and observed again, which makes the browser report its visibility afresh, so a tall screen keeps filling. One load at a time; a short batch ends the list. An error is logged and stops automatic loading until Try again. `destroy()` drops any batch still in flight.
  - **Avatars** (`avatarUrl`): only `https://` flag URLs are used, matching the database check (ADR-012). Anything else is logged and replaced by the default avatar, whose URL is resolved from `util.js`'s own location, so it's right at `/`, at `/public/`, and from the test page.
- **Consequences:**
  - Event dates read the same everywhere. Times read in each viewer's own zone, which is right for "posted 5 minutes ago" but means two people abroad may see different clock times on the same post.
  - A malformed timestamp throws instead of rendering "Invalid Date". Postgres can't produce one, so this only fires on a bug.
  - When the total is an exact multiple of 20, the last request returns nothing. One extra small request was preferred over fetching 21 rows to detect the end.
  - The whole test suite runs three times. Any future date code is tested in both extreme zones for free.
  - Retrying after a render bug can draw part of a batch twice. That only happens after a bug has already been logged.

---

## [ADR-023] Hash routing, auth-state views, and waiting for Supabase before routing
- **Date:** 2026-11-16
- **Status:** Accepted
- **Context:** SPEC § Home Page has one URL with two views, and the logged-in site has Rules, Profile and Admin pages. SPEC leaves single-page versus multi-page to the developer (A8). ISSUE-009 had to settle:
  - **Routing.** Cloudflare Pages serves only static files. Path routes (`/rules`) would need rewrite rules to survive a reload, and would behave differently at `/` in production and `/public/` locally.
  - **Sign-in callbacks.** With the implicit flow (ADR-021), a magic link or OAuth sign-in returns to the site with the session in the fragment (`#access_token=…`), and a failed one with `#error=…`. A hash router reads the same fragment. supabase-js reads and clears a successful one while it starts up (2.118.0 sets `location.hash = ''`, leaving a trailing `#`). It leaves a failed one in place, and also leaves a token it refused.
  - **No flash of the landing page.** Until supabase-js has loaded the saved session, the app can't know whether the visitor is signed in.
  - **Membership.** Signing in proves who someone is, not that they're invited. ISSUE-012's `claim_membership` decides that, but it doesn't exist yet, and 010, 011, 013, 018 and 019 all build on this shell before it does.
  - **Offline.** If an expired session can't be renewed because Supabase is unreachable, `getSession()` returns no session and an `AuthRetryableFetchError`, but keeps the session to try again.
  - **Logout.** supabase-js's `signOut()` defaults to scope `global`, which revokes every session the person has, on every device.
- **Decision:**
  - **Hash routes**: `#/` (or no hash), `#/rules`, `#/profile`, `#/admin` and `#/admin/<panel>` (for ISSUE-020). Matching is exact, with a trailing slash allowed. Anything else is an unknown route: it shows home and the address bar is corrected to `#/` with `history.replaceState` (no history entry, no `hashchange`). Routes always start `#/`, and Supabase's callback fragments never do; that is how they are told apart.
  - **The pure part is in `public/js/router.js`** (a file SPEC § Project Structure doesn't list; noted in its header): `parseRoute`, `isAuthCallback`, `readAuthCallbackError`, `resolveView` and `navLinks`. `public/js/app.js` does everything that touches the page.
  - **Route only after `await client.auth.getSession()`.** That call waits for supabase-js to finish starting up, including reading the fragment. Before it returns, the app neither reads nor changes the URL, and shows only "Loading…". `index.html`'s `#app` already says "Loading…" for the first paint. After it returns, any callback fragment still in the URL is removed: an `#error=…` is kept as `callbackError` for ISSUE-011 to explain and logged; a leftover `#access_token=…` is logged (never the token itself) and dropped. A trailing `#` is tidied away. The query string, where ISSUE-012's `?invite=` lives, is always kept.
  - **Views, from the account state**:

    | Account state | View |
    |---|---|
    | signed out | landing, on every route |
    | unavailable (Supabase unreachable) | "Can't reach Board Game Olympics", with Try again |
    | needs registration | registration (ISSUE-012) |
    | not invited, deactivated | "not on the guest list" / "deactivated", with Log out |
    | member | the page for the route; a non-admin on `#/admin` is sent to `#/` |

    Any other state or role throws a `TypeError`: it's a bug, not something to guess about. Known routes are left in the address bar for non-members, so a logged-out visitor's `#/rules` is still there after they sign in.
  - **Membership until ISSUE-012**: `loadMembership()` calls `current_member_id()` and, if that returns an id, reads `id, name, role` from `users`. No id means "not invited". A failed call means "unavailable", never "not invited". ISSUE-012 swaps in its claim through the same `{ state, profile }` shape; `startApp()` accepts the loader as an option, which is how the tests drive registration and deactivated. (Amended 2026-12-05: ISSUE-012 did, and `loadMembership()` is now the `claim_membership` call, ADR-031.)
  - **Member pages share one layout**: a sidebar slot (ISSUE-013) beside the page on wide screens and above it on narrow ones. It's built once; navigating swaps only the page, moves focus to its `<h1>` (`tabindex="-1"`), and sets `<title>` ("Rules · Board Game Olympics"). The first load doesn't move focus.
  - **The header stays static** in `index.html` (ADR-020): logo (the 57 KB small one; `logo.png` is 2.4 MB), `<nav id="site-nav">` and `<button id="logout-button">`, both shipped `hidden`. The nav (Home, Rules, Profile, plus Admin for the admin, with `aria-current="page"`) shows only for members. Log out shows for anyone with a session, including the not-invited view.
  - **Changes after start-up**: `hashchange` re-renders from the account already loaded. Auth events are watched from after the first view: `SIGNED_OUT`, or `SIGNED_IN` for a different person, reloads the account; everything else is ignored. supabase-js warns that calling it from inside its event callback can deadlock, so the reload runs on the next tick. Each load is numbered and a stale one is dropped, so the newest state always wins. While loading, the nav and Log out are hidden and `hashchange` draws nothing.
  - **Logout signs out of this browser only** (`signOut({ scope: 'local' })`). The button is disabled meanwhile. Afterwards the hash is cleared and the session is read again, so the page shows what's actually true even if `signOut()` failed. supabase-js 2.118 deletes the local session even when the server call fails, so in practice that means the landing page.
  - **Guards are convenience only.** Comments in both files say so: Row Level Security and the admin-only database functions (ADR-015, ADR-017) are what protect data.
- **Consequences:**
  - Any route can be reloaded or bookmarked, with no server configuration. URLs carry a `#/`.
  - Until ISSUE-012, nobody can get past "not on the guest list" by signing in, because nothing links an auth account to a profile. To see member pages on dev before then, link a profile by hand in the SQL Editor (`update users set auth_user_id = '<auth uid>' where email = '<you>'`). (Amended 2026-12-05: no longer needed. Signing in with a profile's address links it, ADR-031.)
  - Every page load makes two small database calls for a signed-in visitor (the membership RPC and the profile row). ISSUE-012's claim replaces them with one.
  - A signed-in visitor who goes offline with an expired session sees "Can't reach" rather than the landing page. Logged-out visitors never hit the network on load.
  - Logging out on one device leaves the person signed in on their others. They can sign out there too; no "sign out everywhere" button is planned.
  - The view placeholders say which issue fills them in. Each feature issue replaces its entry in `app.js`'s `VIEWS` table (and ISSUE-013 the sidebar placeholder) with its own render function.

---

## [ADR-024] Landing page: one public query, marked placeholders, static link-preview tags, web-sized images
- **Date:** 2026-11-16
- **Status:** Accepted
- **Context:** ISSUE-010 builds the page signed-out visitors see on every route (SPEC § Logged-Out View). Points that needed settling:
  - **Data.** Signed-out visitors can read no table. The only thing `anon` can call is `get_public_event_info()` (ADR-016), which returns `[]` or `[{year, event_date}]`.
  - **Copy.** The tagline, description, location and meta description are still open items in CONTENT_CHECKLIST.md, but the page has to be built and tested now. Nothing should reach production as placeholder text unnoticed.
  - **Link previews.** Chat apps and search engines read `<title>`, the description and Open Graph tags without running JavaScript, so those can't come from `landing.js`. Open Graph needs absolute URLs, while every path the page loads must stay relative (ADR-003).
  - **Images.** `logo.png` is 1536 × 1024 and 2.4 MB, too heavy for a phone on mobile data. Its artwork fills only the top two-thirds of the frame. There's no `og-image.png` yet (CONTENT_CHECKLIST § Graphics).
  - **Login.** The button must open the login options, but those are ISSUE-011's.
- **Decision:**
  - **`public/js/landing.js`** (not in SPEC § Project Structure; noted in its header) renders the page: logo, event name, tagline, date, location, description, and "Log in or register".
  - **The date** comes from `client.rpc('get_public_event_info').maybeSingle()`, the page's only query. It's formatted with `formatEventDate` (ADR-022) and shown in a `<time datetime>`. No row or no date shows "Date TBA" quietly. An error from the call, or a malformed date, also shows "Date TBA" and is logged. `loadPublicEventDate()` never rejects. Until the call answers, the line reads "Checking the date…" with `aria-busy="true"`.
  - **Placeholder copy is marked twice.** `LANDING_COPY` gives each piece of text a `placeholder` flag. While it's true, the text shows as "[Placeholder: …]" and the element carries `data-placeholder`. The placeholder meta tags in `index.html` carry `data-placeholder` too. Delivering copy means replacing the text and clearing the flag. Before launch, nothing marked `data-placeholder` should remain.
  - **Link-preview tags are static in `index.html`**: description, `og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`, `og:image` with its width, height and alt text, and `twitter:card` = `summary_large_image`. X reads the `og:` tags when its own are missing, so they aren't repeated. `og:url` and `og:image` are absolute URLs on the production site, `https://boardgameolympics.net/` (the Boss's domain). They're the only absolute URLs in the file. `<title>` must equal `SITE_NAME` in `app.js`, which sets the title as views change; a test enforces it.
  - **Web-sized images, made with tools already on hand.**
    - `logo-landing.png` is `logo.png` resized to 960 × 640 with macOS `sips` (303 KB, transparency kept). That's sharp at the 480 px it's shown, on a 2× screen. CSS shows only the artwork's top part (`aspect-ratio` plus `object-fit: cover; object-position: top`), without editing the file.
    - `og-image.png` (1200 × 630, 152 KB) is the logo and the name on the dark theme's background, captured with headless Chrome.
    - Both are placeholders until the final artwork arrives. README § Placeholder content has the commands to regenerate them.
  - **The login button is a disclosure.** It has `aria-expanded` and `aria-controls`, and opens a panel right below it. For now the panel holds an ISSUE-011 placeholder. It's the site's one filled button (COLORS.md's primary "Register" button). Its text is 20 px bold, so WCAG's large-text minimum of 3:1 applies. The text is the card colour in light (6.1:1) and the near-white text colour in dark (3.6:1, and 5.1:1 on hover).
  - **Shared plumbing.** `app.js` passes the Supabase `client` in every view's context. Its private element builder moved to `util.js` as `createElement`, so views share one helper that adds strings as text, never HTML.
- **Consequences:**
  - The landing page makes one small anonymous request per render, including when a signed-out visitor changes the hash. That was simpler than caching, and it's the same function the keep-alive ping calls.
  - Link previews point at production even from a local or preview copy of the site, which is what they're for. `og-image.png` only resolves once ISSUE-030 has deployed it.
  - Placeholder text is visible on the page in square brackets, so nobody mistakes it for final copy.
  - When final artwork arrives, the two derived images must be regenerated, or replaced with supplied ones.

---

## [ADR-025] Sign-in: the invite token in the redirect URL, new magic-link accounts only with a token, the site's own error text
- **Date:** 2026-11-17
- **Status:** Accepted
- **Context:** ISSUE-011 builds the login options (Google, Facebook, magic link) and logout. Points that needed settling:
  - **The token's trip.** Every sign-in leaves the site, at Google, Facebook or the mail app, and comes back to a redirect URL. ISSUE-012 needs the invite token afterwards. Supabase only returns visitors to URLs on its allow list. Anything else is replaced by the Site URL, with no error. The implicit flow (ADR-021) puts the session in the URL fragment, so the redirect URL can't use one.
  - **Who gets an account.** `signInWithOtp` creates an account for an unknown address unless `shouldCreateUser` is false. OAuth always creates one. Neither can stop anyone, because anyone can call Supabase's API directly with the publishable key. ISSUE-012's `claim_membership` and Row Level Security are the gate.
  - **Account discovery.** With `shouldCreateUser: false`, dev answers an unknown address with `otp_disabled` ("Signups not allowed for otp", HTTP 422), and a known one by sending the link. So Supabase already tells anyone who asks whether an address has an account.
  - **Error text.** supabase-js 2.118 gives refusals a `code` (`over_email_send_rate_limit`, …) and network failures the name `AuthRetryableFetchError`. A failed round trip comes back as `#error=…&error_code=…&error_description=…`. Anyone can craft such a URL, description included.
  - **OAuth navigation.** `signInWithOAuth` sends the browser away itself. Its `skipBrowserRedirect` option would make the code testable, but it also adds `skip_http_redirect=true`, which makes Supabase answer with JSON instead of a redirect.
  - **Providers that are off.** Supabase answers a provider that isn't switched on with a bare JSON error page (seen on dev for Facebook: `Unsupported provider: provider is not enabled`), not with a redirect back.
- **Decision:**
  - **`public/js/auth.js`** holds the flows and the login panel. `landing.js` puts the panel in its "Log in or register" disclosure. `app.js` passes the landing page `callbackError`, `inviteToken` and `baseUrl`, read only after `getSession()` returns (ADR-023), and its Log out button calls `auth.js`'s `logOut()`.
  - **Redirect URL** = the page's origin and path, plus `?invite=<token>` when there is one, and nothing else (`buildRedirectUrl`). Both the magic link (`emailRedirectTo`) and OAuth (`redirectTo`) use it. It's `/` in production and `/public/` locally.
  - **Only a well-formed token counts** (`parseInviteToken`: exactly 64 lowercase hex characters, the database's own check, ADR-009). A malformed one can never be valid, so it's treated as no token. ISSUE-012 builds on the same function.
  - **`shouldCreateUser: true` only with a token.** Without one, `otp_disabled` reads "There's no account for that email address yet", and points to the invitation link and to Google or Facebook. Hiding that would protect nothing, since Supabase's API already reveals it, and would strand the seeded guests, whose first sign-in must be by Google, Facebook or an invite link.
  - **The site's own words for every error.** A table maps Supabase's error codes to eleven messages (`AUTH_MESSAGE`): empty or invalid address, expired link, rate-limited, provider refused, no account, address refused, can't email that address, account blocked, network, and a generic fallback. A refusal with no known code but HTTP 429 counts as rate-limited. A callback's `error_code` beats its broad `error` (`access_denied` + `otp_expired` is an expired link). Its description is never shown; only the console warning includes it. A Map is used, so a code like `constructor` can't match something inherited.
  - **Addresses are checked before any request**: trimmed, not empty, at most 254 characters, `something@something.something` with no spaces or empty parts. The form uses `novalidate` and shows its own message under the field (`aria-invalid`, `aria-describedby`, focus moved there), so it's the same in every browser.
  - **A failed sign-in is explained once.** The landing page opens its login panel with the message as `role="alert"`. `app.js` hands the error to the first view drawn after the visitor is known, then forgets it, so redrawing on a hashchange doesn't bring it back. Trying again removes it.
  - **OAuth uses supabase-js's own redirect**, without `skipBrowserRedirect`. Tests check the call with a fake client.
  - **Providers are a list** (`LOGIN_PROVIDERS`: Google, Facebook). Facebook stays on it, as the spec requires, though dev doesn't have it switched on yet. The setup guide says to remove an entry that can't be switched on.
  - **Logout** is `signOut({ scope: 'local' })` (ADR-023). supabase-js 2.118 then removes the session, the PKCE verifier and the user copy from storage, even when the server call fails. That deletes every `sb-` cookie. There's no extra sweep of cookies.
  - **What the automated tests can't follow** (Google, Facebook, the mail app) is a manual checklist, `tests/manual/test_011_sign_in.md`, run on dev.
  - **The setup guide's Step 4 was corrected**: sign-ups must stay on; dev's Site URL and redirect URLs (`http://localhost:8000/**`, not `localhost:3000`); `**` wildcards; email templates must link with `{{ .ConfirmationURL }}`; the built-in email only reaches the Supabase organization; Google's consent screen must be **In production**; Facebook needs the `email` permission, a privacy policy and Live mode; new dashboard menu locations.
- **Consequences:**
  - An invite token survives any of the three sign-ins, as long as the project's redirect URLs are set. A missing allow-list entry fails quietly (the token is dropped), which is why the manual checklist checks the address bar.
  - Anyone can still create an orphan auth account, by Google, Facebook or the API. It has no profile and sees "not on the guest list". Cleaning them up is optional.
  - The panel tells visitors whether an address has an account. That's no more than Supabase's API already tells anyone.
  - Until Facebook is switched on, its button leads to a Supabase error page. It must be on, with the app Live, before launch (ISSUE-030). Going Live needs a privacy policy URL (CONTENT_CHECKLIST § Legal Pages).
  - Supabase's docs don't say whether a brand-new address gets the **Magic Link** or the **Confirm signup** template. Both are to be branded, and the checklist records which arrives.
  - Verified outside the suite, with the real supabase-js 2.118.0 bundle (hash matching `index.html`) and a fake network:
    - `create_user` is `true` only with a token;
    - `redirect_to` carries `?invite=<token>`;
    - logout calls `/logout?scope=local` and leaves no `sb-` cookies in `document.cookie`;
    - real `otp_disabled`, 429, `email_address_not_authorized`, network and 502 responses produce the expected messages.

---

## [ADR-026] Same-origin API proxy: a Worker script that only forwards Supabase's API paths, and a message when the sign-in token goes missing
- **Date:** 2026-12-06
- **Status:** Accepted (the Boss approved it as written on 2026-12-07)
- **Context:**
  - **The finding (2026-11-17, ISSUE-011's manual test).** Some ad blockers filter traffic for the whole device. AdGuard for Windows, Mac and Android has a Stealth Mode option, **Block third-party Authorization header**. With it on, the browser's requests to `<ref>.supabase.co` lose their `Authorization` header, because that's a different site from the page. Sign-in still works, but every request after it reaches the database as signed out (`anon`). The guest sees "Can't reach Board Game Olympics", and Try again can't help. ISSUE-033's Notes have the investigation.
  - **The cost of doing nothing.** Guests are likely to run blockers like this. Those who do can't use the site until they find and change that setting, and nothing tells them to.
  - **The telltale.** PostgREST answers SQLSTATE `42501` (insufficient privilege) with **401** when the request carried no token, and **403** when a signed-in caller is refused. `claim_membership` may be run by `authenticated` only (`005_membership.sql`). So a visitor with a session whose membership check comes back 401 + `42501` sent it without a token.
  - **What stood in the way.** SPEC's "No custom backend" principle allowed no Worker code (ADR-030). ADR-021 relied on session cookies never reaching Supabase, which is a different site.
  - **What makes it possible.** Since ADR-030 the site is a Workers static-assets Worker. It can run a script for chosen paths (`assets.run_worker_first`) and serve files for the rest.
- **Decision:**
  - **A Worker script on `/api/*`.** `wrangler.jsonc` gains `main`, one plain JavaScript file with no imports, no dependencies and no build step of ours, and `assets.run_worker_first: ["/api/*"]`. Files in `public/` are served as before, without running the script. (Code phase, 2026-12-07: the file is `worker/api-proxy.js`, outside `public/`. It exports only its default handler, because Cloudflare treats a Worker's other exports as entry points. Its tests run it against a fake `fetch()` and `Response`.)
  - **The browser talks only to its own origin.**
    - In production, `config.js`'s `SUPABASE_URL` is `/api`. `supabase.js` resolves it against `location.origin` before creating the client. supabase-js 2.118 refuses anything but an absolute `http(s)://` URL, and preview deployments have their own hostnames, so the full address can't be written at build time. (Code phase: `validateConfig` accepts exactly `/api`, or an absolute URL as before. Any other path is refused, since no Worker answers it.)
    - Local development keeps the dev project's direct `https://<ref>.supabase.co`.
  - **Only Supabase's API paths.**
    - After `/api/`, the path must start with `auth/v1/`, `rest/v1/`, `storage/v1/` or `functions/v1/`. It's checked after the URL parser has resolved `..` and `%2e%2e`. (Code phase: a path holding an encoded slash or backslash, `%2F` or `%5C`, is refused too. The parser leaves those alone, and a server further along could decode them into a path the check never saw. Nothing the app requests has one.)
    - Anything else gets a 404, and so does any path outside `/api/` that reaches the script. Supabase isn't contacted. `realtime/v1` is outside the list too, because the app doesn't use Realtime.
    - The upstream origin comes only from `SUPABASE_URL`, never from the request, so this is not an open proxy. If the variable is missing, the script answers 500 and contacts nobody. (Code phase: so does a value that isn't `https://<host>` alone, or is still the placeholder. The script's own 404, 500 and 502 answers are JSON with a `message` that says "API proxy", and `Cache-Control: no-store`.)
  - **Requests are forwarded as they are.** The method, the path after `/api`, the query string, the body (streamed, never buffered) and the request headers all go to `SUPABASE_URL`. Two kinds of header are dropped:
    - `Cookie`. The session cookies (ADR-021) now ride on every same-origin request, and they must never leave the site.
    - Hop-by-hop headers: `Connection` and the headers it names, `Keep-Alive`, `Proxy-Connection`, `TE`, `Transfer-Encoding` and `Upgrade` (RFC 9110 § 7.6.1).
    - (Code phase: `Host` is dropped too. It names this site, and `fetch()` sets Supabase's from the URL. GET and HEAD send no body, because Workers' `fetch()` refuses one for them.)
  - **Responses come back as they are,** streamed: Supabase's status, headers and body. The one exception is `Set-Cookie`, which is dropped. Supabase's Cloudflare front adds a `__cf_bm` cookie for `Domain=supabase.co` to its responses. On dev on 2026-12-06 it came with every response tried: an RPC, a storage request and OAuth's redirect. The browser would refuse it on this host anyway, and nothing the site uses needs a cookie from Supabase.
  - **Redirects are passed back, not followed.** The script fetches with `redirect: 'manual'`. Workers' `fetch()` follows redirects by default, which would fetch Google's sign-in page from inside the proxy. OAuth's 302 to Google must reach the browser with its `Location` untouched.
  - **No logging, no caching.**
    - The script logs no headers, bodies or URLs.
    - `wrangler.jsonc` turns Workers Logs off (`observability`). Cloudflare turns it on by default for new Workers, and its invocation logs record each request's URL and headers (it redacts `Authorization` and `Cookie`). OAuth's `/authorize` URL carries the invite token in `redirect_to`.
    - Nothing is cached: no Cache API and no KV. Browsers still cache what Supabase's own `Cache-Control` allows (flags, for a year, ADR-035).
  - **`SUPABASE_URL` is a runtime variable** of the Worker, read from `env`. Build variables aren't visible to a running Worker. It's set in `wrangler.jsonc`'s `vars`: Wrangler deletes variables set in the dashboard on every deploy unless `keep_vars` is set, and `vars` keeps the setting versioned with the code.
    - (Code phase: the build variable `SUPABASE_URL` stays, beside the key. `scripts/write-config.sh` stops the build unless it names the same project as `vars.SUPABASE_URL`, and also while `vars.SUPABASE_URL` is still `config.example.js`'s placeholder, which is what's committed until the Boss sets it. The key in `config.js` only works with its own project, so a forgotten half of a project change would otherwise deploy a site where every call fails. `write-config.sh` reads the value with `grep` and `sed`, so it must stay on one line of its own; `test_034_hosting_config.js` checks it is.)
    - (Code phase: every deploy of a commit, previews included, forwards to the project in that commit's `wrangler.jsonc`. So once production names the prod project, previews use prod too, and a preview built with dev's build variables stops at the build. Previews on dev would need a Wrangler environment of their own. The Boss accepted previews on prod for now (2026-12-07): only the Boss uses them. Revisit if anyone else starts using previews.) (Code phase: the proxy passes `Referer` on. Same-origin requests send the page's full address, which can hold `?invite=`, but Supabase already gets that token in the membership call. The Boss chose to keep it, 2026-12-07.)
    - (Code phase, 2026-12-12: Cloudflare's Worker Previews, which need Wrangler 4.135 or later, don't inherit `vars`. Wrangler stops a preview build that has no `previews` block, and the first preview build failed that way. So `wrangler.jsonc` repeats `SUPABASE_URL` in `previews.vars`, and sets Workers Logs off there too, because preview logs are configured apart from production's. `write-config.sh` requires exactly two `SUPABASE_URL` lines and checks each against the build variable. A build can't tell a preview from production, and both use the same build variables. A separate `previews.vars` could in principle point previews at dev after launch, but only if Cloudflare also gave previews their own build variables (dev's key). Until then, both name the same project, and the 2026-12-07 decision stands.)
  - **A message for a missing token.**
    - Trigger: `claim_membership` comes back with HTTP 401 and code `42501` for a visitor who has a session. supabase-js returns the status next to the error.
    - The view says that something on this device, probably an ad blocker or privacy app, is stopping the site from working. It says to allow the address the site sends its requests to (the site itself in production, `<ref>.supabase.co` on dev), or to turn off the blocker's option that blocks Authorization headers. It offers Try again.
    - A 403, a network failure or any other error still shows "Can't reach…".
    - (Code phase: the state is `ACCOUNT.TOKEN_BLOCKED`, set by `loadMembership` in `app.js`, and its heading is "Something on this device is blocking Board Game Olympics". It names AdGuard's option, and the address to allow comes from `config.js`. The header keeps Log out. The invite token stays in the address bar for the Try again that works.)
- **Consequences:**
  - **Cost.**
    - The Workers Free plan allows 100,000 script requests a day (the count resets at midnight UTC) and 10 ms of CPU per request. Waiting on `fetch()` doesn't count as CPU. Requests for static files stay free and unlimited.
    - Each Supabase call is now one script request, and so is each flag image the browser hasn't cached yet.
    - A page load makes about five calls: a session refresh when one is due, the membership check, the sidebar, the feed and the board. 60 guests loading 20 pages a day is about 6,000 requests, plus a few thousand flag images the first time each guest sees them. Even a very busy event day stays far below 100,000.
    - Streaming the bodies keeps CPU far below 10 ms. A 2 MB flag upload is the case to check on the preview.
    - Past the limit, `/api/*` answers 429 until midnight UTC. Pages still load, but members see "Can't reach…", and anyone due a session refresh is signed out (see the rate limits below). Workers Paid costs $5 a month and includes 10 million requests a month, if it's ever needed.
    - Once `main` exists, a path that matches no file (a scanner trying `/wp-login.php`) also runs the script. The script answers 404, and the request counts toward the limit.
    - Anyone could use up the daily allowance on purpose. That's unlikely for a private event site. If it happens, Cloudflare's Free plan includes one rate-limiting rule for the custom domain (per IP, over 10 seconds).
    - Same-origin requests need no CORS preflight, so the browser stops sending an `OPTIONS` request before each new kind of Supabase call.
  - **Supabase Auth sees Cloudflare's address, not the guest's.**
    - A Worker's request to another Cloudflare customer's hostname (`supabase.co` is behind Cloudflare) carries `CF-Connecting-IP: 2a06:98c0:3600::103` for every visitor.
    - Supabase Auth's limits are per IP address: 30 requests per 5 minutes for sign-ins (`/otp` and others), 30 for `/verify`, and 150 for `/token` (session refreshes), each with bursts up to 30. Through the proxy, all of the site's guests share each limit.
    - The magic-link request (`/otp`), session refreshes (`/token`) and logout go through the proxy. Clicks on magic and invite links go to `https://<ref>.supabase.co/auth/v1/verify` directly, and so does Google's return to Supabase's callback. Those are page visits from the guest's own address.
    - The risk is refreshes. supabase-js 2.118 treats a 429 from `/token` as final: if the access token has already expired, it deletes the session, and the guest is signed out. On event day, 60 guests opening the site within a few seconds, all due a refresh, could exceed a burst of 30.
    - That isn't new on event day itself, because guests on the venue's Wi-Fi share one public address anyway.
    - The guest's address can't be passed on. Supabase honours it only in `Sb-Forwarded-For`, and only with a secret key, once the feature is switched on. The script would then need a secret key and its own rules for which requests may carry it. A request whose token a blocker stripped, sent with a secret key, runs as the service role.
    - So, before launch: raise prod's per-IP limits for token refreshes and sign-ins (Authentication → Rate Limits), and check in the preview's Auth logs which address Supabase records. Anyone can also use up a shared limit on purpose, and higher limits make that harder.
  - **Stored flag URLs.**
    - `getPublicUrl()` builds a URL from the client's address without asking the server. Behind the proxy that's `https://<host>/api/storage/v1/object/public/flags/<id>/<ms>.<ext>`. `flag_url` stores it whole, because the database accepts only `https://` URLs (ADR-012). So each URL keeps the host it was saved on: the custom domain, the `workers.dev` address or a preview's. Flags saved before the switch, and all of dev's, keep `https://<ref>.supabase.co/…`.
    - The CSP: `img-src 'self'` would block every flag saved on another host.
    - ISSUE-037's export fetches each `flag_url`. A URL on another host is a cross-origin fetch, and `connect-src 'self'` would block it.
    - Migrating: prod has no flags until launch, so if this lands first there's nothing to migrate. Dev keeps its direct URLs, which still work there.
    - `flags.js` already accepts both forms when it works out which old file to delete (ADR-035).
    - The code phase should show and export flags through the current client. A stored URL whose path holds `/storage/v1/object/public/flags/` is rebuilt with the current client's `getPublicUrl()`, whatever host it names. Every flag then loads from the page's own origin, `img-src` can be `'self'`, and no stored URL ever needs migrating. (Code phase: done for showing, in `util.js`'s `avatarUrl`, which every flag picture goes through. ISSUE-037's export should find the path with `flags.js`'s `flagPathFromUrl` and fetch it through the client too.)
  - **OAuth.**
    - `signInWithOAuth` sends the browser to `<site>/api/auth/v1/authorize?provider=google&redirect_to=…`. That's a page visit to the site's own address, so the script forwards it, and Supabase's 302 to Google comes back untouched.
    - Google returns the browser to Supabase's own callback, `https://<ref>.supabase.co/auth/v1/callback`. On dev on 2026-12-06, the 302 still named it as `redirect_uri`, because the request reaches Supabase at its own hostname. Supabase then redirects to the site with the session in the fragment, as now.
    - Nothing changes in Google's or Facebook's console, or in Supabase's redirect allow list. Testing sign-in on a preview needs that preview's address on the allow list, as it already would.
  - **The session cookie's name changes.** supabase-js names its storage key after the first label of the client URL's host: `sb-<ref>-auth-token` today, `sb-boardgameolympics-auth-token` behind the proxy on the custom domain. Anyone signed in before the switch is signed out once, and before launch that's nobody. ADR-021 and `supabase.js`'s header describe the old name.
  - **Session cookies reach the Worker** on every `/api` request, a few KB each time, and the script drops them. ADR-021's promise that they never reach Supabase still holds.
  - **Local development and dev Supabase** keep talking to `supabase.co` directly. `python3 -m http.server` can't run a Worker script, and Cloudflare's `wrangler dev` would need npm. A developer with such a blocker allowlists `*.supabase.co`. Dev with AdGuard's option on is also how the new message gets tested.
  - **Realtime.** The app subscribes to no channels, so supabase-js never opens a websocket. SPEC lists real-time features as a non-goal. A future live feature would need the script to pass websockets on.
  - **The CSP.** ISSUE-030's CSP (ADR-044) allows the Supabase origin to start with. After this, `connect-src` can be `'self'`. `img-src` can be `'self'` only if flags are shown through the current client (above), and otherwise keeps the Supabase origin. ISSUE-033's deploy test joins the smoke run. (Code phase: both are `'self'`, and the build no longer fills in an origin. Cloudflare doesn't add `_headers` to the script's own answers, which are Supabase's, passed back.)
  - **One root-absolute address.** ADR-003 keeps site code on relative paths. `/api` in production's `config.js` is the exception, and it's safe because production serves the site at `/`.
  - **Other blockers.** uBlock Origin, Brave and Pi-hole don't change request headers. A blocker that blocks the site's own `/api/` would still break the site, and the guest would see "Can't reach…" or the new message.
- **Alternatives considered:**
  - **A Supabase custom domain** (e.g. `api.<site>`) does the same job with no code. It needs a paid plan (Pro, from $25 a month) plus the Custom Domain add-on ($10 a month), which the Free plan can't have. Google's console would also need the new callback.
  - **Only the message, no proxy.** There's no server code, but every affected guest has to find and change a blocker setting before the site works. It stays as the fallback, for dev and for anything the proxy doesn't fix.
  - **Proxy the data paths only, and leave Auth direct.** Auth's sign-in endpoints work without the token, as sign-in under AdGuard showed, so guests would keep their own rate limits. But supabase-js takes one address for everything. It would need a `fetch` wrapper that rewrites addresses, and the CSP would keep `supabase.co`. Raising the limits is simpler.
  - **Email sign-in only** doesn't help. Every sign-in method ends with the same kind of token, sent the same way.

---

## [ADR-028] Activity feed: a security_invoker view, and a feed that scrolls in its own box
- **Date:** 2026-12-02
- **Status:** Accepted
- **Context:** The dashboard's feed mixes two tables, country claims and messages, newest first, with infinite scroll (SPEC § Activity Feed). On phones it sits above the message board (SPEC § Responsive Design). Nothing yet stopped a view's infinite scroll when the member left the page (ISSUE-009's note under ISSUE-016).
- **Decision:**
  - **One view, `public.activity_feed`** (`db/migrations/004_activity_feed.sql`), a `union all` of both tables. One keyset cursor then pages the mix (ADR-022). Merging two separately paged lists in the browser would be far more code.
  - **`security_invoker = true`**, so the caller's grants and RLS apply: strangers and deactivated people get no rows. Every privilege is revoked, then only `select` is granted, to `authenticated` alone. The view also filters on the current event year itself, so the indexes are used and the table owner sees the same feed.
  - **Left joins** to `users`. A removed member's items stay, with a null name that the page shows as "Former member". The admin, who can read deactivated profiles, still sees the name.
  - **Message previews are cut in the database**: 140 characters, then "…". The feed never downloads whole messages.
  - **The feed scrolls inside its own box** (20rem on phones, 40rem from 64rem up), and the infinite scroll watches that box. If the page scrolled instead, a phone's feed would keep growing ahead of the reader and the message board below would stay out of reach. The box is focusable, so a keyboard can scroll it. Tabs, which the issue also allowed, would hide one half.
  - **`onLeave(callback)`** joins the context every view gets. `app.js` runs the callbacks before it replaces a view, and when the app stops. ISSUE-016 uses it too.
- **Consequences:**
  - The migration must be applied before this code is used, or the feed says it couldn't load. The rest of the page still works.
  - A new kind of activity means a new `union all` branch and a new case in `describeActivity()`, which throws on a kind it doesn't know.
  - A message you post doesn't appear in the feed until you next open the dashboard.
  - If the dashboard is left open, "5 minutes ago" goes stale. The exact time is on hover.
## [ADR-027] Sidebar: one fetch per page load, and a CSS-only collapse
- **Date:** 2026-12-02
- **Status:** Accepted
- **Context:** ISSUE-013 shows the event date and theme on every member page (SPEC § Sidebar — Yearly Theme). SPEC § Responsive Design lets it collapse to a banner or an expandable section on small screens. Assumption A9 says admin changes show on the next page load.
- **Decision:**
  - **`public/js/sidebar.js`** (not in SPEC § Project Structure; noted in its header) renders the `<aside>`. `app.js` builds it with the member layout, once per page load or sign-in, so moving between pages never refetches.
  - **The query** is the `event_settings` row with the highest year (ADR-008), and only the three columns shown.
  - **Four states**: loading, the event, nothing announced yet (no row; not an error), and couldn't load (logged, with "Reload the page to try again"). A failure never affects the page beside it.
  - **Phones** get a banner with the date and title, and a button that opens the description. **From 48rem** the description always shows and the button is hidden. CSS alone makes the difference, keyed on the button's `aria-expanded`. JavaScript never looks at the screen width, so rotating a phone can't leave the description stuck hidden.
  - **Line breaks** in the description show through `white-space: pre-line`; the text is still a text node.
- **Consequences:**
  - Someone who keeps a tab open doesn't see a changed date until they reload.
  - The layout tests load the real stylesheet into iframes 360 px and 1024 px wide and check what is visible. ISSUE-029 can reuse `atWidth()` from `test_013_sidebar.js`.
  - ADR-026 is reserved for ISSUE-033.

---

## [ADR-029] Email delivery: a dependency-free Edge Function that checks callers itself, and `mailto:` with a copy fallback
- **Date:** 2026-12-02
- **Status:** Accepted
- **Context:** ADR-002 chose an Edge Function for invitations and `mailto:` for bulk emails. ISSUE-022 builds both. Points that needed settling:
  - **Dependencies.** Supabase's examples use `@supabase/server` or supabase-js inside functions. This project sits untouched for a year at a time.
  - **`verify_jwt`.** ADR-014 left it to this issue. Supabase's docs (read 2026-12-02) now say the check accepts both legacy tokens and tokens signed with the new signing keys, and to leave it on for functions that users call. They also say it lets through a request carrying only an API key, so it doesn't identify anyone.
  - **Testing.** There is no Deno on the dev machine, and adding it would be a new tool.
  - **`mailto:` length.** Windows cuts off an address passed to another app at about 2,080 characters, silently. A cut-off BCC list would leave guests out without anyone noticing.
- **Decision:**
  - **No dependencies.** The function makes two `fetch` calls. `POST /rest/v1/rpc/is_admin` goes out with the caller's own token. PostgREST checks the token's signature and expiry, and the database checks for an active admin. Then `POST /auth/v1/invite?redirect_to=…` goes out with the secret key in `apikey`. That's the request `auth.admin.inviteUserByEmail()` makes.
  - **`verify_jwt` stays on (the default), and nothing relies on it.** The function refuses a missing or bad token (401) and anyone but an active admin (403) before it reads the body.
  - **Only `true` from `is_admin` counts.** Any other answer is a no.
  - **Errors are codes** (`already_registered`, `rate_limited`, …), which `email.js` turns into messages. Details such as SMTP failures go to the function's log, never to the browser. No key is ever logged.
  - **CORS allows any origin.** Access depends on a token that a browser never attaches by itself.
  - **The file is plain JavaScript in a `.ts` file** with `@ts-nocheck` and no imports. The browser test suite loads the real source and runs it with a fake `fetch`.
  - **The admin panel passes `redirectTo`**, so one function serves dev and prod. Supabase's redirect allow list is what limits where links can lead.
  - **Bulk emails:** everyone in BCC, nobody in To, CRLF line breaks (RFC 6068), and a 2,000-character limit on the whole link. Past that, `buildBulkEmail()` returns text to copy. An address that isn't one plain address is refused by name, because a mail app could read it as two people.
- **Consequences:**
  - Nothing inside the function needs upgrading, but it depends on Auth's `/invite` endpoint and its error codes. `X-Supabase-Api-Version` pins the error format.
  - The running copy is pasted into the dashboard by hand, and the dashboard keeps no history. The repo copy must be changed first.
  - With ordinary addresses, about 50 to 70 guests fit in a link with a short message. Longer lists use copy and paste.
  - Someone who already has an account can't be invited by email (ADR-002). The message points the admin to the RSVP follow-up.

---

## [ADR-030] Host on Cloudflare Workers static assets instead of Pages
- **Date:** 2026-12-05
- **Status:** Accepted
- **Context:**
  - SPEC and ADR-003 planned Cloudflare Pages. On 2026-12-05 the Boss set up Cloudflare and found no way to create a Pages project. **Workers & Pages → Create** offered only the Workers form, which asks for a Deploy command (`npx wrangler deploy`) and a Preview command (`npx wrangler preview`). It also showed `WorkerResource.getWorkerResult: response missing default_environment.script`. Others report the same. Cloudflare is folding Pages into Workers, and its Pages docs now say to start new projects on Workers.
  - Workers can serve a folder of files with no code ("static assets"). Cloudflare's docs say requests for static assets are "free and unlimited". The Free plan allows 20,000 files per version and 25 MiB per file.
  - Other routes were weaker. Creating a Pages project from a terminal would need Node and npm on the Boss's Mac. A direct-upload project can't be connected to GitHub later, so it would lose push-to-deploy. Another host would move the site off the Cloudflare account that already runs the domain.
- **Decision:**
  - **An assets-only Worker named `boardgameolympics`**, configured by a heavily commented `wrangler.jsonc` at the repo root:
    - `assets.directory` is `./public`, so only `public/` is uploaded (ADR-003);
    - there is no `main`, so no Worker script runs;
    - `workers_dev` is set explicitly, and `compatibility_date` is fixed.
  - **Deploys come from Workers Builds**, connected to GitHub. Production branch `master` (Settings → Build → Branch control). The deploy command and preview command keep Cloudflare's defaults. The build command stays blank until ISSUE-030 sets it to `sh scripts/write-config.sh`.
  - **ADR-003 otherwise stands.** `config.js` is still written at deploy time. `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` become **build variables** (Settings → Build → Build variables and secrets), which the build command can read. A `public/_headers` file still works: Workers reads it and doesn't serve it.
  - **No rewrites.** Hash routing (ADR-023) needs none, and unknown paths get Cloudflare's plain 404.
- **Consequences:**
  - One new file at the repo root. It isn't served, because it sits outside `public/`. Its `name` must match the Worker's name in the dashboard, or builds fail; `test_034_hosting_config.js` checks that SETUP_CLOUDFLARE.md gives the same name.
  - Cloudflare's build machine runs Wrangler through `npx`. That's Cloudflare's own tool on Cloudflare's machine. The repo still has no `package.json` and no dependencies, and local development is unchanged. Wrangler isn't pinned. If a future version breaks the deploy, pin it in the deploy command, e.g. `npx wrangler@4 deploy`.
  - Until ISSUE-030 decides otherwise, the site is also served at `boardgameolympics.<account-subdomain>.workers.dev`. Change `workers_dev` in `wrangler.jsonc`, not the dashboard: a deploy resets the dashboard setting.
  - ISSUE-033's proposed proxy becomes a Worker script (`main`, with `assets.run_worker_first` covering `/api/*`) instead of a Pages Function. Its upstream URL becomes a runtime variable rather than a build variable. Only requests that run the script count toward the Free plan's 100,000 requests a day.
  - SPEC's "No Cloudflare Workers" principle now means no Worker *code*. The site is technically a Worker, but runs none.
  - ADR-029 belongs to ISSUE-022.

---

## [ADR-031] Membership: one claim after every sign-in, `registered_at`, and the invite token kept through sign-in
- **Date:** 2026-12-05
- **Status:** Accepted
- **Context:**
  - Anyone can make a Supabase Auth account. OAuth always creates one, and anyone can call the Auth API directly (ADR-025). So invitation-only access has to be enforced after sign-in, where an account turns into a member.
  - Members can't do that themselves. `authenticated` has no INSERT on `users`, can't write `auth_user_id` or `invitation_id`, and can't change `invitations.use_count` (ADR-015).
  - There are four ways in: an existing profile, a profile made before its owner ever signed in (seed data, or the admin), an email invitation, and a shareable link. The spec calls the first visit "registration": name, RSVP, optional country (§ Required Fields, § RSVP Flow).
  - ISSUE-012 as written created the profile at sign-in and showed the form once. A guest who closed the tab or reloaded before submitting would skip the form for good. The Boss chose to track it instead (2026-12-05).
  - Sign-in leaves the site and must come back carrying `?invite=<token>`. If the project's redirect URLs are wrong, Supabase sends the visitor to the Site URL, and the token is lost.
- **Decision:**
  - **`claim_membership(invite_token)`, called after every sign-in** (`db/migrations/005_membership.sql`). It's `SECURITY DEFINER` with an empty `search_path`, and only `authenticated` may call it. It returns one row, `(outcome, id, name, role, registered)`. It tries, in order:
    1. the profile linked to this sign-in → `existing`, or `deactivated` if the admin removed it;
    2. a profile with the same address, ignoring case → `linked` (and linked now), or `deactivated`;
    3. a pending email invitation to that address, this year → `created`;
    4. a pending **link** invitation with that token, this year → `created`;
    5. otherwise → `not_invited`, with nothing created or changed.
  - **It's safe to call on every page load.** Claiming again returns `existing` and changes nothing, so the app needs no "first sign-in" logic.
  - **Rules that keep it safe:**
    - Steps 2–4 trust the address. That trust rests on **Confirm email** staying on (SETUP_SUPABASE.md Step 4): then Supabase never gives an unconfirmed address a session. With it off, Supabase confirms every new address without checking, and anyone could sign up under a seeded guest's address, with a password through the Auth API, and be linked to that guest's profile. The function also requires `email_confirmed_at`, as a backstop.
    - A deactivated profile wins over any invitation. Re-admitting someone is the admin's call (reactivation, ISSUE-024), not a new invitation's.
    - An email invitation is for its address only. Its token, used by someone signed in with another address, does nothing, because step 4 only accepts `type = 'link'`.
    - A profile already linked to another account is never handed over: `not_invited`. That can only happen if an address changed in Auth after linking.
    - `not_invited` and `deactivated` carry no id, name or role, so a refusal reveals nothing about anyone's profile.
    - Invitations are locked (`FOR UPDATE`) while they're used, so two people on a one-use link at the same moment can't both get in. A per-account advisory lock stops two tabs from both creating a profile.
    - Acceptance increments `use_count`, sets `accepted_at` on first use and `status = 'accepted'` when uses run out, and records `users.invitation_id`.
  - **A new profile's name** is the provider's `full_name`, else its `name`, else the address's local part. It's trimmed and cut to 100 characters, because the metadata is whatever the provider, or the person, put there. The form shows it for the guest to correct.
  - **`users.registered_at`**: when the owner sent the registration form.
    - It's null only for a profile that `claim_membership` created and whose owner hasn't sent the form. The app shows the form until it's set, even after a reload.
    - It defaults to `now()`, so seeded and admin-created profiles count as registered. A linked seeded profile goes straight to the dashboard.
    - Existing rows were backfilled from `created_at`, but only when the column was first added. On a re-run, a null `registered_at` means "hasn't sent the form" and stays null.
    - Members can't read or write it. The admin sees it through `admin_list_users()`, which returns every column.
  - **`complete_registration(name, rsvp, country)`** saves the form to the caller's own profile and stamps `registered_at` the first time. RSVP must be `attending` or `not_attending`, because that choice is the form's point (22023 otherwise). Name and country are trimmed, and a blank country is null. The table's checks refuse a blank name or anything over 100 characters (23514). Non-members get 42501.
  - **The invite token is kept through sign-in** (`public/js/registration.js`):
    - At start-up a well-formed `?invite=` token is saved in localStorage as `{ token, savedAt }`.
    - The claim uses the address's token, otherwise one saved within the last day.
    - Once a claim lets the visitor in, the saved copy is forgotten and the token is removed from the address bar, so a copied address can't pass a multi-use link on. After a refused claim both stay, for signing in with another address.
    - The day limit is for shared computers: otherwise the next person to sign in there would claim the token.
  - **The not-invited view gets Log out and keeps the session.** It says when an invite link is what failed. RLS gives the session nothing, and if the host invites the person meanwhile, a reload lets them in.
- **Consequences:**
  - One RPC and one column decide membership. The app's `loadMembership(client, session, { inviteToken })` keeps ADR-023's contract.
  - Seed data and admin-created profiles (ISSUE-024) need nothing special: the owner signs in with that address and is linked. A seeded guest's first sign-in must be by Google or Facebook, or through an invite link, because new magic-link accounts need a token (ADR-025).
  - "Registered" for the admin's lists (ISSUE-021's non-responders, ISSUE-024's registered date) can be read from `registered_at`.
  - Start New Year (ISSUE-028) resets RSVPs, not `registered_at`. Returning guests don't see the form again; they change their RSVP on their profile.
  - A deactivated person can't be re-invited by email: their profile still holds the address, and step 2 answers `deactivated`. Reactivation is the way back.
  - **Confirm email** is now a security setting, not just an email preference. SETUP_SUPABASE.md Step 4 says so next to it.
  - ISSUE-033's ad-blocker check moves to the claim call. supabase-js returns the HTTP status next to the error, and a 401 with 42501 still means the token never arrived.

---

## [ADR-032] Profile page: shared rules, only changed fields, the row back, and a yes-or-no RSVP
- **Date:** 2026-12-05
- **Status:** Accepted
- **Context:**
  - `#/profile` (ISSUE-014) edits the same name, country and RSVP that the registration form sets (ADR-031). Two copies of the rules would drift.
  - Members may update only `name`, `country`, `flag_url` and `rsvp` on their own row, and can't read `users.email` (ADR-015). A country change is announced on the activity feed by the `users_record_country_claim` trigger, so re-sending an unchanged country must not matter, and sending fields that didn't change is noise.
  - Row Level Security doesn't fail an update the caller may not make: the update matches no row and PostgREST reports success.
  - ISSUE-014 asks for RSVP "attending / not attending". ISSUE-012's notes said a member could go back to "no response" on this page. "No response" is also where every RSVP starts each year (ISSUE-028).
- **Decision:**
  - **One set of rules.** `registration.js` exports `validateName`, `validateCountry`, and the field-error helpers (`fieldError`, `showFieldErrors`); both forms use them. `validateProfile` adds the RSVP check: any value `users.rsvp` can hold.
  - **Only what changed.** `buildProfileUpdate(saved, value)` compares against the row as last loaded or saved and returns only the changed fields among `name`, `country` and `rsvp`. Nothing changed means no request and a "Nothing to save" note. A field left out is never sent as null.
  - **The row comes back.** The update ends in `.select(columns).maybeSingle()`. No row back is a failure ("Couldn't save your changes"), never a silent success. The returned row becomes the new baseline, so the next save doesn't resend anything.
  - **The email is shown from the session** (`session.user.email`) as text, not an input, with a note that only the host can see it.
  - **RSVP is yes or no**, as the issue says. "No response" shows as neither chosen, with "You haven't said yet", and saving other changes keeps it. There's no way back to "no response" from this page. The Boss confirmed this on 2026-12-06: "maybes don't get seats."
  - **After a save, `account.profile.name` is updated in place** instead of reloading the account. Nothing on the page shows the name outside the form, and a reload would replace the confirmation with "Loading…".
- **Consequences:**
  - Changing a limit or message in `registration.js` changes both forms. `tests/js/test_014_profile.js` checks that the two agree on every sample name and country.
  - A member can't undo an RSVP to "no response" themselves. That's intended: the Boss doesn't want a way back to "unanswered". Don't add a third choice without asking. `validateProfile` still accepts `no_response`, so a profile that hasn't answered yet can save its other fields.
  - Views that read the member's name from `account.profile` (ISSUE-016's new posts, say) see a rename at once; anything loaded from the database sees it on its next load.
  - ISSUE-015 puts the flag upload in the `.profile-flag` slot and saves `flag_url` its own way (upload, then update, then delete the old file); it shouldn't go through `buildProfileUpdate`, which ignores `flag_url`.

---

## [ADR-033] Message board: the year from `current_event_year()`, characters counted as Postgres counts them, and a new post shown from the insert
- **Date:** 2026-12-05
- **Status:** Accepted
- **Context:**
  - ISSUE-016 builds the board: post plain text, read this year's messages newest first, 20 at a time.
  - The board's query should filter on `event_year`, to match its `(event_year, created_at desc, id desc)` index (ISSUE-003's note). The browser doesn't know the year.
  - Postgres checks the 1,000-character limit with `char_length`, which counts code points. JavaScript's `.length` and the `maxlength` attribute count UTF-16 units, where an emoji is 2.
  - A new post has to appear at the top without a reload. The first page may still be loading when someone posts.
  - The feed scrolls in a box of its own so the board stays reachable below it on a phone (ADR-028). The board needs a choice too.
- **Decision:**
  - **The year comes from `current_event_year()`**, called once per visit to the dashboard and kept for later pages. It's the function the column default and the RLS policies use, so the filter can't disagree with them. Unlike reading `event_settings` (the sidebar's query), it also gives a year before any settings exist. If it fails, the board shows the usual error with Try again, which asks again.
  - **Characters are counted by code point** (`[...text].length`), after trimming the spaces and line breaks around the message, which aren't saved either. `validateMessage(text)` does both. The textarea has no `maxlength`, which would stop at 500 emoji.
  - **Post is disabled** unless the text would be accepted. The counter says "1,012 / 1,000: 12 too many" over the limit, with a red bar and `aria-invalid`, so colour is never the only signal. The submit handler checks again, and ignores a second press while posting.
  - **Posting sends only `user_id` and `text`** and asks for the saved row back with the same columns the list uses (`id,text,created_at,author:users(id,name,flag_url)`). That row goes on top: the server's id and time, and the author as everyone else sees them. The board remembers which ids it shows, so a first page that arrives after a quick post doesn't show it twice. "No messages yet" is cleared when the first post arrives.
  - **The board grows with the page** (the viewport is the scroll root). It's the last thing on the dashboard, so nothing is pushed out of reach.
  - **Message text keeps its line breaks** with `white-space: pre-wrap`, not `<br>` markup: the text stays one text node and never becomes HTML.
  - Post and the error line reuse `.login-submit` and `.login-feedback`, so the site's forms look alike.
- **Consequences:**
  - One small extra request per dashboard visit, before the first page of messages.
  - A message can't start or end with blank lines or spaces.
  - Nothing is live (SPEC § Non-Goals): other people's posts show on the next visit to the dashboard.
  - ISSUE-017 (meeples) and ISSUE-026 (delete) add their controls inside `renderMessage()`'s `.board-body`, and any columns they need to the board's column list, which the insert shares.

---

## [ADR-034] Admin panel shell: one link and one address per panel, only the open panel drawn
- **Date:** 2026-12-05
- **Status:** Accepted
- **Context:** ISSUE-020 builds the admin page that ISSUE-021 to ISSUE-028 fill in, panel by panel. The router (ADR-023) already sends `#/admin/<panel>` to the admin view, with the part after `#/admin` in `route.subpath`, and leaves unknown panel names to `admin.js`. Several things needed settling:
  - how the admin switches panels;
  - what loads when;
  - what an address naming no panel shows;
  - how later issues plug their panels in without touching each other's.

  Views get no access to the address bar. `app.js` and `router.js` own it, and the tests drive the app with a fake `window`.
- **Decision:**
  - **Panels, in order:** Invitations, Users, Theme, Emails, Messages and New Year, at `#/admin/invitations`, `/users`, `/theme`, `/emails`, `/messages` and `/new-year`. `#/admin` on its own opens the first, Invitations, which is what the host needs most in the weeks before the event. The keys are lowercase, with `-` between words, and must match exactly.
  - **The panel links are ordinary links in a labelled `<nav>`, not ARIA tabs.** Each panel has its own address, so it can be bookmarked and the Back button works. Following a link changes the hash, and `app.js` redraws the admin view, as for any page change. Focus moves to the "Admin" heading, and the open panel's link carries `aria-current="page"`, like the header nav.
  - **Only the open panel is drawn.** A panel loads its data when it's opened, not when the admin page is. Switching panels discards the old panel, including any half-filled form, just as leaving a page does.
  - **An unknown panel name** shows "No such admin section" with the links, and the address is left alone. Correcting it would need access to the address bar, which views don't get. The name isn't repeated on the page, because it came from the address bar.
  - **The panel table, `ADMIN_PANELS`**, holds each panel's key, label and render function, much as `app.js`'s `VIEWS` holds the views. Each starts as a placeholder naming the issue that builds it. Taking a panel over means replacing its `render`.
    - The render function gets the view context plus `subpath`, which is what follows the panel's key, so `#/admin/users/42` gives `['42']`.
    - It returns the panel's content. The shell draws the card and the panel's `<h2>`.
    - A render function that throws is caught. The panel says it couldn't be shown, the error goes to the console, and the links to the other panels keep working.
  - **The client guard is convenience only.** `admin.js`'s header says so: Row Level Security, column grants and the admin-only database functions are what stop a non-admin (ADR-015, ADR-017).
- **Consequences:**
  - Each panel issue touches only its own entry in `ADMIN_PANELS`, plus its own code, so 021 to 028 can land in any order.
  - A panel that wants its own sub-pages, such as a user's edit page under Users, gets them from `subpath` with no router change.
  - Unsaved input is lost on a panel switch. If a panel holds a lot of typing (ISSUE-027's edited email, say), it should warn or keep a draft itself.
  - The address shows the panel, but `<title>` stays "Admin · Board Game Olympics" for every panel, because `app.js` sets it from the view.
  - The "Admin" heading gets focus after a panel switch, not the panel's own heading. That's consistent with every other page. ISSUE-029's accessibility pass can revisit it.

---

## [ADR-035] Flag upload: one component in `flags.js`, checks before anything is sent, upload then save then delete, and a read-back before tidying up
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:**
  - ISSUE-015 lets a member upload, replace and remove their flag. ISSUE-024's admin user editor must set any member's flag with the same component.
  - The bucket (ADR-018) checks the type and size the client declares, not the bytes, and can't check pixels. Browsers report a file's type from its name.
  - A change touches two places, the bucket and the `users` row, with no transaction across them. Any step can fail, including in a way where the browser can't tell whether the server did it (the answer was lost on the way back).
  - Storage's `remove()` skips a file the caller may not delete without reporting an error. The admin may delete in every folder.
  - ISSUE-030 will add a Content Security Policy. ISSUE-033 may move public URLs to the site's own `/api`.
- **Decision:**
  - **A module of its own**, `public/js/flags.js`: the checks, the upload and removal, and the component `renderFlagUpload()`. Its header notes the SPEC § Project Structure deviation, as `util.js` and `email.js` do. `profile.js` puts the component in its `.profile-flag` slot; the admin's editor passes the other member's id and its own wording (`text`). `onChange(url or null)` tells the page after each change. The profile page uses it to keep `account.profile.flag_url` current.
  - **Checks before anything is sent** (`checkFlagFile`):
    - the type is JPEG or PNG, and the size at most 2,097,152 bytes;
    - the file's first bytes are that format's signature, so a renamed GIF isn't stored labelled as a PNG and the type declared to the bucket is always true;
    - the browser decodes it with `createImageBitmap`, and neither side is over 1024 px. *Amended 2026-12-06 (ISSUE-036): any width and height now; the decode stays as the check that the file really is a picture. See the amendment at the end of this record.*

    `createImageBitmap`, not an `<img>` with a `blob:` URL, so a CSP's `img-src` needs no `blob:`.
  - **The order of a change.**
    - Upload to `{users.id}/{epoch-ms}.{jpg|png}` with an explicit `contentType`, `upsert: false` and a one-year `cacheControl` (a name is never reused).
    - Then update `flag_url` to `getPublicUrl(path)`, asking for the row back (no row back is a failure, as in ADR-032).
    - Then delete the old file.

    Removing clears `flag_url`, then deletes the file. The row never points at a file that isn't there.
  - **A failed save reads the row back** before tidying up. If the new URL is there, the save landed and only its answer was lost: carry on as saved. If something else is there, delete the just-uploaded file. If the row can't be read, leave the file. A file the row might point at is never deleted.
  - **Only the module's own files are deleted.** The old path is the URL's part after `/object/public/flags/`, and it must be `{that member's id}/{digits}.{jpg|png}`. Anything else is left alone, so a `flag_url` pointing at another member's file can't make the admin's editor delete it. This works for direct Supabase URLs and for the `/api` proxy's.
  - **Deleting is best effort.** A failed or skipped delete is a console warning. The member sees their new flag saved, and the old file stays in the bucket, unused.
  - **No confirmation before Remove.** Removing deletes the file just as replacing does, which nobody would confirm, and uploading again undoes it. Listed for the Boss to overrule.
- **Consequences:**
  - Unused files can pile up in the bucket: after a failed delete, after a lost answer that couldn't be read back, or when the flag was changed in another tab meanwhile. Each is at most 2 MB, public only to someone with its URL, and nothing links to it. The admin can delete them in the dashboard (Storage → flags). Nothing finds them automatically.
  - The pixel limit and the real format are checked only in the browser. Someone calling the Storage API directly can store an oversize or mislabelled picture, but only in their own folder, at most 2 MB, and declared as JPEG or PNG. *(Amended 2026-12-06, ISSUE-036: there's no pixel limit any more, so only the real format, and that the file decodes, are browser-only checks.)*
  - `createImageBitmap` decodes the whole picture. A 2 MB JPEG can be many megapixels, so a phone may need some memory for a moment. A picture the browser can't decode is refused with "Couldn't read that file as a picture". *(Amended 2026-12-06, ISSUE-036: kept on purpose with no pixel limit; see the amendment below.)*
  - A browser may keep showing a replaced file from its cache for a while, but only where it's still linked: nothing links to it once `flag_url` changes.
  - `account.profile.flag_url` is undefined until the member changes their flag on the profile page, because `claim_membership` doesn't return it. A view that needs the flag on first load should read `users.flag_url`.
  - ISSUE-024 reuses `renderFlagUpload` with `memberId` set to the edited member's `users.id`. A profile made on someone's behalf needs its id before a flag can be uploaded. ISSUE-028 clears `flag_url` and keeps the files as the archive. This module never deletes them afterwards, because it only deletes the file the current `flag_url` names.
- **Amendment (2026-12-06, ISSUE-036): no pixel limit, and still a full decode.**
  - **Context:** while accepting ISSUE-015 on dev, the Boss found that the 1024 × 1024 px limit turned away ordinary phone photos and large flag images. It bought little: 2 MB already caps storage and download size, and flags are always shown small, cropped to a circle (`object-fit: cover`). ISSUE-036 asked whether, without the limit, reading the size from the file's header would be kinder to a phone's memory than decoding the whole picture.
  - **Decision:**
    - A flag is JPEG or PNG, at most 2 MB, **of any width and height** (SPEC § Optional Fields, the Boss's decision). `MAX_FLAG_SIZE_PX` and the "too many pixels" message are gone, and the hint says only "JPEG or PNG, up to 2 MB". The other checks stay, in the same order: type and size, first bytes, decode.
    - **The decode stays, as the check that the file really is a picture.** `validateFlagDimensions` now only requires a decoded size of whole pixels, at least 1 × 1.
    - **A full decode, not the header.** Decoding briefly takes width × height × 4 bytes (about 48 MB for a 12-megapixel phone photo, 96 MB at 24), handed back at once by `bitmap.close()`. Reading the header (PNG's IHDR, JPEG's SOF marker) would take almost none, but it was turned down. With no limit, the size no longer matters; only whether the file decodes does, and a header can't tell that. A file cut short keeps its header, and Chrome refuses to decode it (the tests check a PNG and a JPEG cut in half). So a header reader would have come on top of the decode, not instead of it: extra code, including a JPEG marker walker, for no gain. Every page that shows the flag decodes the same file anyway.
  - **Consequences:**
    - A picture that compresses unusually well, such as a huge flat-colour PNG, can be far more pixels than a photo of the same file size. Decoding it may fail for lack of memory on a small phone. Then it's refused as unreadable, or at worst the phone reloads the tab. Anyone viewing it would have the same trouble.
    - If a real phone can't manage a real photo under 2 MB, the fix is a new issue that shrinks the picture in the browser before uploading. That would spare every viewer as well. A header reader wouldn't help. The Boss checks a large phone photo on a real phone on dev (`tests/manual/test_015_flag_upload.md`).
    - No migration: the bucket's limits (2 MB, JPEG or PNG; `003_storage.sql`) are unchanged. The admin's editor (ISSUE-024) uses the same component, so it changed with no work.

---

## [ADR-036] Meeple likes: embedded in the board's query, an optimistic toggle with one request at a time, and the likers as a tooltip
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:**
  - ISSUE-017 puts a meeple "like" button on every message: a count, gray until the viewer gives one and orange after, who gave meeples on hover, tap or focus, no double likes, and an accessible toggle.
  - Members may insert only `message_id` and `user_id` into `message_likes`, as themselves and only on messages they can see (the current year), and delete only their own likes. `UNIQUE (message_id, user_id)` allows one like per person (002_rls.sql, ADR-017).
  - Members can't see removed members' profiles (A4, A5), but those likes still count. The admin can see the profiles.
  - The board never redraws a message once it's shown, and nothing is live (ADR-033, SPEC § Non-Goals).
  - Touch screens can't hover, and on them a tap on the button is the toggle itself.
- **Decision:**
  - **The likes come with the messages.** `meeples.js` exports `LIKES_COLUMNS` (`likes:message_likes(user_id,liker:users(name))`), which `messages.js` appends to `MESSAGE_COLUMNS`. The post's insert asks for the same columns, so a new message arrives with `likes: []`. There are no requests per message, and no migration: 001 and 002 already allow all of it.
  - **A file of its own**, `public/js/meeples.js`, as with `util.js`, though SPEC § Project Structure lists none. It holds `toggleLike`, `summarizeLikes`, `likersText`, `renderMeeple`, `LIKES_COLUMNS` and `MEEPLE_TEXT`; `messages.js` stays about posting and reading.
  - **Controls go in a row under the text.** `renderMessage(doc, message, now, controls)` puts `controls` in a `.board-actions` row after `.board-text`. `renderBoard()`'s `messageControls(message)` makes them: the meeple now, ISSUE-026's delete later. Each control updates itself.
  - **The toggle is optimistic.** A press changes the button at once, then saves: an insert of `{ message_id, user_id }` to give, or a delete filtered on both columns to take back. On failure the button goes back to how it was, a line beside it says so (`role="alert"`, the error bar of `.login-feedback`), and Supabase's error goes to the console. The next press clears the line.
  - **One request at a time per button, and presses meanwhile are ignored** (`aria-busy`, but not `disabled`, which would drop keyboard focus). The alternative was to remember the last press and send it when the first request finishes. It was rejected because a double-click, a common habit, would then give a meeple and take it back. With this rule it gives one, and the unique constraint refuses a second like anyway.
  - **"Already liked" counts as saved.** An insert refused with 23505 (unique_violation; given in another tab, say) means the meeple is there, which is what was asked. Taking back a like that's already gone isn't an error either, because PostgREST answers 204 whether or not a row was deleted.
  - **Who gave meeples:** "You" first, then the names the viewer can see in alphabetical order (en-US, ignoring case and accents), then "1 former member" or "N former members". They're joined as English lists are ("You, Priya, and Sam"). With none, it says "No meeples yet. Be the first!". The embed has no order, so the sorting decides it.
  - **The list is a tooltip** (`role="tooltip"`), tied to the button by `aria-describedby`, so screen readers read it with the button. The stylesheet shows it on hover (only `@media (hover: hover)`), on keyboard focus (`:focus-visible`), and while `data-open` is set. A tap (a `pointerdown` of type touch or pen, then the click) sets `data-open`, and the next tap elsewhere clears it. Escape hides it until the pointer or focus leaves (`data-dismissed`), as WCAG 1.4.13 asks. It floats above the button, over the text, so it never moves the page.
  - **The look.** The icon is an inline `<svg>` that `<use>`s `assets/images/meeple.svg#meeple`, so the art lives in one file and is painted with `currentColor`: `--meeple-inactive`, or `--meeple-active` when `aria-pressed="true"`. Every button is a faint pill (`--border`). A given meeple's pill turns `--meeple-active` and its count goes bold, so hue isn't the only signal (WCAG 1.4.1). The button is a 44px target. The tooltip uses the page's colours swapped (`--text-primary` behind `--bg-card`), so it stands out in both themes.
  - **The label** is "Give a meeple (N so far)", with `aria-pressed` for the state. The visible count, 0 included, is part of it (WCAG 2.5.3).
- **Consequences:**
  - On a touch screen, seeing who gave meeples without giving one means tapping twice (give, then take back). A separate "who" button, or a long press, would avoid that at the cost of a second control or a hidden gesture. This is a decision for the Boss; the tooltip-on-the-button fits the issue's empty-state prompt and keeps one control.
  - Counts and names are as of the page load. Other people's meeples show on the next visit to the dashboard.
  - Each page of messages carries its likes and the likers' names. That's small at this event's size; a very popular message adds a name per like.
  - `--meeple-inactive` is faint against the cards (about 1.7:1 in light, 2.2:1 in dark), below WCAG 1.4.11's 3:1 for graphics. The count, in `--text-secondary`, and the pill keep the button findable. COLORS.md sets the token, so a change starts there; ISSUE-029's accessibility pass can revisit it. (ISSUE-029, 2026-12-09: the Boss kept it, and light `--meeple-active`'s 2.6:1 on the hover background too. test_029 lists both as accepted shortfalls; ADR-047.)
  - The admin sees removed members' names in the list, because Row Level Security lets the admin read deactivated profiles; members see "former member".
  - Deleting a message (ISSUE-026) deletes its likes (`ON DELETE CASCADE`). Archived years (ISSUE-028) hide their messages, and their likes with them.

---

## [ADR-037] Invitations panel: plain INSERT for links, a trigger for revoking, and who counts as a non-responder
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:** ISSUE-021 builds the Invitations panel: make shareable invite links, list this year's invitations, revoke unused ones, and list non-responders. Points that needed settling:
  - **`create_link_invitation(max_uses)`.** The acceptance criterion names this RPC. But since ISSUE-003 the admin can already INSERT `type`, `email` and `max_uses` into `invitations` (admin only, by RLS), the column default makes the token from two v4 UUIDs (244 random bits, ADR-009), and the column grant refuses a token sent from the browser (ADR-015).
  - **Revoking.** It's an UPDATE of `status` (plus `revoked_at`), which the admin is granted. The issue's SQL test says revoking must fail on an accepted invitation, and SPEC § Invitation Management only revokes "an unaccepted invitation or an unused invite link". A column grant says which columns may change, not from what to what. So the API would also let the admin revoke a used-up invitation, bring a revoked one back to `pending`, mark one `accepted` or reopen a used-up one behind `claim_membership`'s use count, and choose any `revoked_at`.
  - **Server functions must keep their rules.** `claim_membership` (ADR-031) marks links `accepted`, and removing a user (ISSUE-024, ADR-010) is planned to revoke the invitation they joined with, which is accepted.
  - **Who's a non-responder** (SPEC A13: "registered, active users with `no_response`"). Since ADR-031, a profile exists from the first sign-in, and `registered_at` stays null until its owner sends the registration form. ISSUE-012 suggested `registered_at is not null` for "registered". ISSUE-027's RSVP follow-up says "active users with `no_response`", with no mention of registration.
  - **The link** a guest gets must be exactly what `claim_membership` expects, both on the site's root in production and under `/public/` locally.
- **Decision:**
  - **No `create_link_invitation` RPC.** The panel makes a link with `insert({ type: 'link', max_uses }).select(columns).single()`. That already gives everything the RPC was for: admin only, the token made on the server and never accepted from the browser, and the new row back. An RPC would be a second way in, with its own grants and tests, and nothing more. The SQL test checks the panel's INSERT for all of it.
  - **Migration `006_invitation_revocation.sql`: a BEFORE UPDATE trigger on `invitations`, `invitations_guard_api_update`.** For the API roles (`anon`, `authenticated`), the only status change allowed is pending → revoked, and the trigger sets `revoked_at` to `now()`, whatever the browser sent.
    - Revoking a used-up invitation raises 55000 (`object_not_in_prerequisite_state`).
    - An unchanged status leaves the row as it was, so revoking twice (a double click, a stale list) is harmless, and `revoked_at` can't be rewritten.
    - Any other status change raises 42501.
    - A link with uses left is still `pending`, so it can be revoked: that's how the admin stops a link that was passed on. People who already joined keep their accounts.
  - **The trigger decides by `current_user`**, so its function is *not* `SECURITY DEFINER`. Functions that run as the table owner (`claim_membership`, ISSUE-024's removal), the SQL Editor and `service_role` keep their own rules, just as they already get past the column grants. This kept the grants as they were, so `test_003_rls.sql` didn't change. Revoking the UPDATE grant and adding a `revoke_invitation()` RPC would have done the same job, but it would also have changed ISSUE-003's grant tests.
  - **Non-responders are active profiles whose RSVP is still exactly `no_response`**, including those who haven't sent the registration form yet. Those are marked "Signed in, but hasn't sent the registration form yet". They haven't answered either, and their invitation already shows as accepted, so a stricter rule would leave them on no list at all. `selectNonResponders(users)` in `admin-invitations.js` is the rule; ISSUE-027 reuses it for the RSVP follow-up. It reads `admin_list_users()` with `id,name,email,rsvp,is_active,registered_at`.
  - **`buildInviteUrl(siteUrl, token)`** is `auth.js`'s `buildRedirectUrl`, which refuses a token that isn't 64 lowercase hex characters, so a broken link is never handed out. `siteUrl` is `app.js`'s `baseUrl` (origin and path), not just the origin, so local links keep `/public/`.
  - **Copying.** A new link is copied straight away, which is what the criterion asks. Where the Clipboard API is missing or refuses (Safari refuses after a network request), the link is shown selected in a read-only field, with "Press Ctrl+C (⌘C on a Mac)". `document.execCommand('copy')` isn't used, because browsers have deprecated it. Pending links in the list have Copy link too. Email invitations don't, because their token only works for their own address (ADR-031).
  - **The list** shows only the current event year (`current_event_year()`, as ADR-033 does). Pending invitations come first, then accepted, then revoked, newest first within each. Revoking asks for confirmation (`window.confirm`), because it can't be undone. On 55000 the panel says the invitation was used up, and reloads the list.
  - **A link is for 1 to 50 people** in the form. That's a typo guard: the database allows any number from 1.
  - **The panel lives in its own file**, `public/js/admin-invitations.js`, as ADR-034 allows. `admin.js` changed only by its import and the panel's entry. ISSUE-023's email invitations go in `renderEmailInvitationsSlot()`, which already receives `siteUrl`, `addInvitations(rows)` and `isActive()`.
  - **The table becomes stacked blocks on a narrow panel.** A container query on the panel's own width does it, because the sidebar takes part of the window on wide screens. Every cell also carries its ARIA role, because changing a table's `display` makes some browsers drop the table semantics.
- **Consequences:**
  - `006_invitation_revocation.sql` must be applied to each project. Without it, revoking from the panel fails with 23514, because the panel sends no `revoked_at`. That's loud, not a silent bypass.
  - ISSUE-024's removal must run as the owner (a `SECURITY DEFINER` RPC) to revoke an accepted invitation. A plain API update is refused. Revoking a multi-use link on one person's removal also stops it for everyone else; that's ISSUE-024's to decide.
  - ISSUE-023 can keep using a plain INSERT, or the `create_email_invitations` RPC its tests plan. Either way, a revoke from the panel follows the same rule.
  - "Non-responders" here, and ISSUE-027's follow-up, include people who haven't finished registering. Narrowing it later is one line in `selectNonResponders`. The Boss may prefer the stricter reading.
  - The panel can't change a link's `max_uses` once it's made, or delete invitations. Neither is granted.

---

## [ADR-038] Theme panel: update what changed or create the year's row (no upsert), the database's limits, and the sidebar on the next load
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:**
  - ISSUE-025 lets the admin set the current year's event date, theme title and description, and says saving "upserts the current year's row".
  - The admin's rights on `event_settings` (002_rls.sql, ADR-015, ADR-017): `authenticated` may INSERT `(year, event_date, theme_title, theme_desc)` and UPDATE only `(event_date, theme_title, theme_desc)`; Row Level Security lets only an active admin do either; nobody may delete. PostgREST's upsert (`Prefer: resolution=merge-duplicates`) becomes `INSERT … ON CONFLICT (year) DO UPDATE SET` every column sent, `year` included, which is refused (42501) because `year` isn't updatable. Leaving `year` out isn't possible either: it's `NOT NULL` with no default.
  - "This year" is `current_event_year()` (ADR-008): the newest row's year, or the calendar year before any row exists.
  - The database already checks the limits (ISSUE-002): the title isn't blank and is at most 100 characters, the description at most 1,000, both counted with `char_length` (code points).
  - SPEC § Theme Management says changes show in the sidebar "immediately". Assumption A9 says on the next page load, and the sidebar is fetched once per page load (ADR-027).
  - SPEC § Project Structure has a single `admin.js`, which ISSUE-020 made the admin page's shell (ADR-034).
- **Decision:**
  - **Its own module.** `public/js/admin-theme.js` holds the panel; `admin.js` imports `renderThemePanel` into its `theme` entry in `ADMIN_PANELS`. It's a SPEC deviation like `sidebar.js` and `registration.js`: one panel's form and queries would otherwise grow the shell. *(SPEC adopted this layout on 2026-12-06: ADR-041.)*
  - **Loading:** `rpc('current_event_year')`, then `event_settings` with listed columns (`id,year,event_date,theme_title,theme_desc,updated_at`), `year=eq.<year>`, `maybeSingle()`. When rows exist that's the newest one, the row the sidebar shows; before any exist the panel still knows which year to create.
  - **Saving is an update or a create, never PostgREST's upsert:**
    - The year has a row: update only the fields that changed among the three (`buildThemeUpdate`), filtered to that year.
    - It has none (a fresh install): insert the year with all three fields.
    - Both end in `.select(columns).maybeSingle()`. No row back is a failure, because RLS turns a refused update into one that matches nothing. The row that comes back is the baseline for the next save.
    - A create that hits the year's unique key (23505: another tab created it meanwhile) says to reload, since trying again would fail the same way. Nothing changed sends nothing ("Nothing to save").
  - **No migration.** Everything needed has been there since 001 and 002. `tests/db/test_025_event_settings.sql` pins what the panel relies on, including the refusal of the upsert form.
  - **Limits are the database's:** `MAX_THEME_TITLE_LENGTH` (100) and `MAX_THEME_DESC_LENGTH` (1,000), counted by code point after trimming, as the message board and profile count. `test_025_admin_theme.js` reads both numbers out of `001_schema.sql`, so the two can't drift. No `maxlength`, which counts UTF-16 units.
  - **The date** is an `<input type="date">`, required, and must pass `formatEventDate` (util.js): `YYYY-MM-DD`, a day that exists, and a year from 0100 on. Postgres would take years 0001 to 0099, but the sidebar couldn't show them. There's no rule tying the date to the event year: the database has none, and an event could fall early in the next calendar year.
  - **The description** is optional and trimmed; blank is saved as `''`. Line breaks inside it are kept.
  - **The admin's own sidebar updates at once; everyone else's on their next load.** After a save (or a create), the panel swaps the sidebar beside it for a new `renderSidebar({ doc, client })`, found by `SIDEBAR_ID` (sidebar.js), which reads the settings again. That meets SPEC's "immediately" for the person who made the change. Nothing is live (A9), so other people see it the next time they open or reload the site. The confirmation says both: "Saved. Your sidebar shows it now; everyone else sees it the next time they open or reload the site." A failed save, or "Nothing to save", leaves the sidebar alone.
    - *Changed 2026-12-06, after the Boss's dev test:* as first built, the panel left the sidebar alone, and a saved date didn't show on Home until a reload, because the member layout keeps one sidebar per page load. The Boss reported that as a problem.
    - Not `retry()` (the other way to rebuild the layout, ISSUE-020's note): it would redraw the whole page and wipe the "Saved" confirmation.
  - The form reuses `registration.js`'s `fieldError` and `showFieldErrors`, and the login and registration styles, like the profile page.
- **Consequences:**
  - A save costs one more request: the redrawn sidebar reads the settings again. It shows "Loading…" for a moment while it does.
  - Other members' open pages still show the old values until they reload (A9).
  - Opening the panel takes two requests (the year, then the row).
  - If Start New Year (ISSUE-028) runs in another tab between opening the panel and saving, the save still goes to the year the panel loaded, because the update is filtered by that year. Reloading the panel moves it to the new year.
  - The same save changes the date on the public landing page (`get_public_event_info()`), on its next load.
  - ISSUE-028's form can reuse `validateThemeSettings` and the two limits for the new year's date and theme. Once it has created the new year's row, this panel edits that row, because `current_event_year()` moves to it.

---

## [ADR-039] Message moderation: one Delete control for the board and the admin panel, confirm() first, and no row back counted as a failure
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:**
  - ISSUE-026: the admin can delete any message, from the board and from a moderation list in the admin panel. Deleting needs confirmation, and afterwards the message, its likes and its activity feed line must be gone.
  - The database already had everything (ISSUE-002, ISSUE-003, ISSUE-018):
    - `authenticated` has DELETE on `messages`, and the `messages_delete` policy lets only an active admin (`is_admin()`) through.
    - `message_likes.message_id` is `ON DELETE CASCADE`.
    - `activity_feed` is a view over the messages, so a deleted message's line disappears with it.
  - Row Level Security turns a delete the caller may not make into one that matches no row, and PostgREST reports success with an empty list.
  - A DELETE with a WHERE clause also needs the row to pass the SELECT policy, which shows only the current year. So earlier years' messages (the archive, ADR-017) can't be deleted through the API, even by the admin.
  - SPEC § Project Structure puts moderation in `admin.js`, which ISSUE-020 made the admin page's shell (ADR-034).
- **Decision:**
  - **No migration.** `tests/db/test_026_moderation.sql` pins what the app relies on:
    - members, even a message's author, a deactivated admin and a signed-in stranger delete nothing;
    - anon is refused;
    - the admin's delete returns the id and takes the likes and the feed line with it, and nothing else;
    - deleting it again returns nothing;
    - last year's messages can't be deleted.
  - **One control, two places.** `public/js/moderation.js` has `deleteMessage`, `renderDeleteControl` and `removeMessageFromList`.
    - On the board, `messages.js` adds the control to each message's `.board-actions` row after the meeple, only when `account.profile.role` is `admin`.
    - The admin panel's **Messages** section (`public/js/admin-messages.js`, `renderModerationPanel`) lists this year's messages with the same control and no meeple or compose box.
    - It's its own module, so the board needn't import the admin page. That's a SPEC deviation, like `flags.js` and `admin-theme.js`.
  - **The request:** `.delete().eq('id', id).select('id')`. No row back is a failure, because it means RLS refused it or the message was already gone. The message says to try again, or to reload if it keeps failing. The message stays on the page until a delete is confirmed by the row coming back.
  - **Confirmation:** the browser's `confirm()`, naming the author: "Delete this message by Sam? Its meeples go with it, and it can't be undone." It's built in, accessible and blocking, and deletes are rare. Cancelling sends nothing. Tests pass a fake `confirm`.
  - **One request at a time:** presses while a delete is on its way are ignored, so a double click asks once and sends once. The button shows "Deleting…" and `aria-busy`, but isn't disabled, because a disabled button drops keyboard focus.
  - **After a delete:** the message is removed from that list. If focus was in it, focus moves to the next message's Delete, or the previous one's at the end, so a keyboard user isn't dropped at the top of the page. A deleted id stays in the board's "shown" set, so a page already on its way can't bring it back.
  - **The look:** the login panel's `.login-submit` button with the theme's red (`--btn-secondary`) text and outline, a 44px touch target, beside the meeple on a phone. The word "Delete" and the question say what it does, so colour isn't the only signal. Its error line reuses `.login-feedback`'s red bar, with `role="alert"`.
  - The panel pages exactly as the board does (`createInfiniteScroll`, `applyKeysetPage`, `current_event_year()`), without likes in its columns, and stops its scroller through `onLeave`.
- **Consequences:**
  - A message deleted in one place (say the panel) stays visible elsewhere (say the board in another tab) until that page reloads. Nothing is live (SPEC § Non-Goals). Pressing Delete on it there says it couldn't be deleted and suggests reloading.
  - If the board's last message is deleted, the board shows an empty list rather than "No messages yet" until the next load, which ISSUE-016's note accepted. The panel behaves the same.
  - `confirm()` looks like the browser, not the site. A custom dialog could come with ISSUE-029's accessibility pass if the Boss wants one.
  - There's no undo and no "deleted by admin" placeholder: the message is simply gone, as SPEC says ("delete any message").
  - Earlier years' messages can only be removed in the SQL Editor.

---

## [ADR-040] User management: three admin functions, removal frees a link's use instead of revoking it, no role changes, and one panel with three addresses

- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:** ISSUE-024 builds SPEC § User Management: view everyone, register someone on their behalf, edit anyone's profile, and remove a user, which "deactivates their account and frees up their invitation". The column grants (ADR-015) already let the admin edit anyone's name, country, flag and RSVP with a plain UPDATE, but close inserts and every account column (role, email, activation, sign-in link, registration) to the API, the admin included. ADR-010 said removal revokes "the invitation recorded in `users.invitation_id`". For a shareable link that invitation is shared: revoking it would shut out everyone else it was sent to. The issue also asks that an admin can't "deactivate or demote themselves", and SPEC has one host and says nothing about making anyone else an admin.
- **Decision:**
  - **Three `SECURITY DEFINER` functions** (`db/migrations/007_admin_users.sql`), each checking for an active admin itself (42501 otherwise):
    - `admin_create_user(name, email, country, rsvp)` returns the new id. The profile has no login and no invitation, and `registered_at` is set: the admin filled in the details, so the registration form never appears (ADR-031). When the person first signs in with that address, `claim_membership` links it. Inputs are trimmed; the table's checks apply (23514); a taken address, ignoring case and including removed guests, is refused (23505); an RSVP other than the three values is 22023. A country logs a claim, as any new country does.
    - `admin_deactivate_user(target_user_id)` sets `is_active` and `deactivated_at`, keeps the sign-in link (so signing in says "deactivated", not "not invited"), and frees the invitation: **an email invitation is revoked; a link gets the person's use back** (a used-up link becomes pending again); a revoked invitation is left alone. Messages, meeples and claims stay. Removing yourself is 42501. Removing someone already removed changes nothing, so a link can't get a second use back. This amends ADR-010 for links.
    - `admin_reactivate_user(target_user_id)` undoes a removal and leaves the invitation alone: a freed place may already be someone else's, and the person needs no invitation to come back.
    - Unknown ids are P0002. EXECUTE goes to `authenticated` only.
    - They work with or without ISSUE-021's `006_invitation_revocation.sql`: its trigger trusts functions that run as the table owner.
  - **No role changes and no email changes.** No function changes `users.role` or `users.email`, so "an admin cannot demote themselves" holds because nobody can change a role through the API. A second admin, or correcting an address, would be a new issue.
  - **The panel** (`public/js/admin-users.js`) has three addresses under `#/admin/users`: the list, `new` ("Register someone") and `<id>` (one person's page). Every address change redraws the admin page, so each view loads fresh. After registering someone the panel swaps in their page itself and sets the address with `history.replaceState`, so the confirmation survives and Back goes to the list. The flag is added on the person's page, because its storage path needs their id (ADR-035).
  - **The forms reuse the profile page's rules** (`validateProfile`, `buildProfileUpdate`) with the name messages about "them", and the same RSVP rule: Coming or Not coming, no going back to "no answer" (ADR-032). Save sends only what changed and treats no row back as a failure.
  - **Remove asks first** with the browser's `confirm()`, naming the person; Bring back asks nothing, because it loses nothing. The admin's own page has no Remove button.
  - **The table scrolls sideways inside its own frame** on a phone. The admin page's grid now uses `minmax(0, 1fr)`, so a wide panel can't widen the page.
- **Consequences:**
  - A guest removed by mistake comes back with one press, with their messages, meeples and country as they were.
  - Someone who joined through a link and is removed frees a place on that link. They can't use it themselves (their address finds their removed profile), but they could sign in with a different address and use it, as anyone with the link could.
  - Registering someone needs no invitation. Their address is the only key: whoever signs in with it, confirmed, gets the profile. The registration form tells the admin so.
  - `admin_list_users()` returns every column; the panel picks the ones it shows through PostgREST.

---

## [ADR-041] Admin panels: one file each, and admin.js is only the shell
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:**
  - SPEC § Project Structure listed a single `admin.js` for the whole admin panel: invitations, users, theme, emails and moderation.
  - ISSUE-020 made `admin.js` the admin page's shell: the access check, the panel links, and the `ADMIN_PANELS` table that later issues fill in (ADR-034).
  - Each panel since has its own form, queries and wording, and one is hundreds of lines. Putting all six in `admin.js` would make one very long file that eight issues edit at once.
  - So ISSUE-025 put the Theme panel in `admin-theme.js` and called it a SPEC deviation (ADR-038). ISSUE-021 (`admin-invitations.js`), ISSUE-026 (`admin-messages.js`) and ISSUE-024 (`admin-users.js`, PR #33) did the same.
  - The Boss approved making this the rule on 2026-12-06.
- **Decision:**
  - **`admin.js` is the shell only.** It checks access, draws the panel links and the open panel's card, and sends `#/admin/<panel>` to that panel's render function.
  - **Each panel lives in `admin-<panel>.js`,** named after its key in `ADMIN_PANELS`, or after what it shows when that reads better (`admin-messages.js` for moderation). It exports one `render…Panel()`, which `admin.js` imports into that panel's entry, and whatever its tests need.
  - **Code shared with the rest of the site lives with that feature,** not in a panel file, so the member-facing pages never import the admin page. For example, the flag picker is in `flags.js` and the Delete button is in `moderation.js`.
  - SPEC § Project Structure and CLAUDE.md § Code Organization say so.
- **Consequences:**
  - Panel issues touch only their own file and their own line in `admin.js`, so they can be built in parallel and merged in any order.
  - The file list is longer: anyone looking for a panel's code looks for `admin-<panel>.js`.
  - The existing panel files' headers no longer call their layout a SPEC deviation.

---

## [ADR-042] Email invitations: one admin function that skips who's in or invited, sends one at a time, and Send again for pending ones
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:** ISSUE-023 builds SPEC § Invitation Management's "enter one or more email addresses to generate and send invitations via email". The admin may paste a list. People already on the guest list, and people already invited, must be reported and skipped. Each address needs a result, and a failed send must stay pending for a retry. Points that needed settling:
  - **Who's on the guest list.** The admin can INSERT an email invitation (ADR-037), but `users.email` is hidden from every API role, the admin included (ADR-015). Only a `SECURITY DEFINER` function can check an address against the profiles.
  - **Sending.** Only the `invite-user` Edge Function holds the secret key (ADR-029). A database function can't call it without a new extension (`pg_net`), so the browser has to create and then send.
  - **What "already invited" means.** `claim_membership` accepts the newest pending email invitation to the address, this year, with a use left (ADR-031, its step 3). A revoked invitation, a used-up one or last year's lets nobody in.
  - **Removed guests.** The issue says "an active profile". A removed (deactivated) guest's profile still holds the address, so `claim_membership` answers `deactivated` for it, and an invitation could never let them in (ADR-031).
  - **What the database can't see.** `invitations` has no column for "the email went out". A pending invitation whose send failed looks the same as one that arrived.
  - **Someone who already has a login.** Supabase's invite fails for an address with a confirmed account (ADR-002). Here that's nearly always someone who signed in with Google before being invited and saw "not on the guest list". Guests with profiles are skipped before sending. Their invitation still works: `claim_membership` finds it by address on their next sign-in. email.js's message for this case points to the RSVP follow-up, which is advice for guests already on the list.
- **Decision:**
  - **`create_email_invitations(emails text[])`** (`db/migrations/008_email_invitations.sql`). It's `SECURITY DEFINER` with an empty `search_path`, checks `is_admin()` (42501 otherwise), and EXECUTE is granted to `authenticated` only. It returns one row per entry, in the order given: `outcome`, the trimmed lowercase address, and the invitation's columns (the panel's `INVITATION_COLUMNS`, null when there's none). The outcomes:
    - `created`: a new pending email invitation.
    - `already_invited`: claim_membership's own definition, with that invitation, so the panel can send it again.
    - `registered`: an active profile has the address.
    - `removed`: a deactivated profile has it. This goes beyond the issue's "active profile", for the reason above.
    - `invalid`: not an address the table accepts, returned as given. It's a backstop that keeps one bad entry from failing a batch; the panel checks before calling.
    - The same address twice in one call gets one invitation. A transaction-level advisory lock serializes calls, so two tabs can't both create one.
    - No grant changes: the plain INSERT stays (ADR-037), and `test_003_rls.sql` is unchanged.
  - **The form** (`admin-invitations.js`). A box for addresses, split on white space, commas and semicolons (Outlook joins lists with semicolons).
    - Addresses are lowercased and kept once each, and repeats are reported as skipped.
    - The address rule is the sign-in form's (`auth.js`'s `validateEmail`: something@something.something), which is stricter than the database's and catches `pat@gmail`. Entries with `< > ( ) [ ] " \ :`, left over from pasting "Pat <pat@…>" or a `mailto:` link, are also refused.
    - Any bad entry is named under the box, and nothing is sent until it's fixed.
    - Up to 50 addresses at a time (`MAX_EMAILS_PER_BATCH`). It's a typo guard against pasting an address book. The database has no limit.
  - **Sending.** After the one database call, each new invitation is emailed through `email.js`'s `sendInvitation()`, one at a time, in order.
    - The `redirectTo` is `buildInviteUrl(siteUrl, token)`, as ISSUE-022 asked.
    - Each address gets a line: Sent, Skipped (and why), or Not sent (and `email.js`'s reason), with **Retry**. A summary counts sent, skipped and failed (repeats count as skipped).
    - "Already has a login" is told plainly, and gets no Retry: the invitation is in place, and they should sign in again.
    - The box is emptied once the invitations exist. If the database call fails, nothing was created, and the text stays.
  - **Leaving halfway.** If the admin leaves the panel during a batch, the rest are still sent: the invitations exist and the admin asked for them. The panel that's gone isn't touched (the same rule as ADR-037's late answers).
  - **Send again** on every pending email invitation in the list emails the same link again. No question first, because sending again loses nothing. Supabase re-sends an invite to an address whose account isn't confirmed yet. This covers a lost email, and a failed send after a reload, without a new column.
- **Consequences:**
  - `008_email_invitations.sql` must be applied to each project. Without it, every send says "Couldn't create the invitations" (the console shows the function is missing). The `invite-user` function, the Invite template and the redirect allow list (SETUP_SUPABASE.md Steps 4 and 8) must also be in place, or each address shows Not sent.
  - The list can't tell a pending invitation that was emailed from one whose send failed. Retry and Send again make that harmless, but the admin may send twice.
  - A removed guest's address is never invited by email. Bring back (ADR-040) is the way.
  - Supabase limits how many emails a project sends an hour. Past the limit, sends fail with "Too many emails in a short time", and those invitations stay pending for Send again later.
  - The panel compares `sendInvitation()`'s message with `INVITE_MESSAGE.ALREADY_REGISTERED` to spot "already has a login". If `email.js` ever returns codes, this should use the code.
  - **Beyond the issue text, confirmed by the Boss 2026-12-07:** skipping removed guests (pointed to Bring back), the 50-address limit, semicolons and tabs as separators, refusing entries with `<>()[]":\`, Send again, "already has a login" with its own explanation and no Retry, and the rest of a batch still sent after leaving the panel.

---

## [ADR-043] Bulk emails: the Invitations panel's non-responder rule, placeholder-marked templates, and confirm() before the mail app opens
- **Date:** 2026-12-06
- **Status:** Accepted
- **Context:**
  - ISSUE-027 builds SPEC § Email Actions: an RSVP follow-up to everyone who hasn't answered, and an event reminder to everyone coming. Both are sent by hand. The recipients and a count are shown first, sending needs a confirmation, and the subject and message are prefilled from templates and can be edited.
  - ADR-002 and ADR-029 settled how: email.js's `buildBulkEmail()` returns a `mailto:` link with everyone in BCC, or, past 2,000 characters, the parts to copy. It throws a `RangeError` for no recipients or an address a mail app could misread.
  - ADR-037 made `selectNonResponders()` (admin-invitations.js) the rule for "who hasn't answered": active, with an RSVP still exactly `no_response`. That includes people who signed in but never sent the registration form (`registered_at` null), and it said the Boss may narrow that.
  - The templates need the event date, the site's address and the location. The data model has no location: it's landing-page copy (CONTENT_CHECKLIST § Copy — Landing Page, `LANDING_COPY.location`), still a placeholder. The emails' own wording hasn't been delivered either (CONTENT_CHECKLIST § RSVP Follow-Up, § Event Reminder), and the tone of voice isn't decided.
  - Everything under `public/` is served to anyone, the admin panel's code included.
- **Decision:**
  - **Its own module**, `public/js/admin-emails.js` (ADR-041). `admin.js` changed only by its import and the `emails` entry's render. No migration: the panel writes nothing.
  - **Who gets which email** is `selectRecipients(kind, users)`:
    - `rsvp_followup` returns `selectNonResponders(users)` as it is, so the Invitations panel and the follow-up can never disagree. Someone who hasn't sent the registration form is included, and marked in the list with the Invitations panel's words. *Assumption for the Boss to confirm (ADR-037):* if they should get no follow-up, narrowing `selectNonResponders` narrows both panels.
    - `event_reminder` returns active guests whose RSVP is `attending`, sorted by name the same way.
    - Only `is_active === true` counts, so removed guests get neither. Any other kind throws, because a guess could email the wrong people.
    - The admin is a guest too, and gets an email when their own RSVP matches.
  - **Data:** the Theme panel's `loadThemeSettings()` (the year and its `event_date`) and the Invitations panel's `loadGuests()` (`admin_list_users()` with `GUEST_COLUMNS`, which includes the address), sent together. One failure shows "Couldn't load…" with Try again.
  - **The templates** are `EMAIL_TEMPLATES`: a subject and body function per email, filled in by `buildEmailDraft(kind, { year, eventDate, siteUrl, location })`.
    - The date is written by `formatEventDate`, as the sidebar writes it ("Saturday, February 13, 2027"), the same in every time zone.
    - The site's address is app.js's `baseUrl`, so drafts on dev point at dev.
    - **The location is the landing page's** (`EVENT_LOCATION`, from `LANDING_COPY.location`), marked while that's a placeholder, so delivering it once fills both. The reminder says "Where: …".
    - **Undelivered copy follows README § Placeholder content:** each template has `placeholder: true`, and the parts still to write read "[Placeholder: …]". A test requires the mark to be present exactly while the flag is true, so delivering the copy means rewriting the functions and setting the flag to false, with nothing left in brackets.
    - **No event date set:** its place reads "[Placeholder: the event date, which isn't set yet: set it in Admin → Theme]", and the panel says the same with a link to the Theme panel.
    - **No private details in the templates:** this file is public, like `rules.js`. An exact address goes into the message before sending.
  - **Sending**, in this order:
    1. A blank subject or message is pointed out by its field.
    2. `buildBulkEmail()` runs before anything is asked. Its `RangeError` is shown as it is, with a line saying nothing was opened and the address must be corrected in Supabase. The panel can't change addresses (ADR-040).
    3. **The browser's `confirm()`**, as Revoke and Delete use, names the email and the count ("Email the event reminder to 18 guests?"), says everyone is in BCC and nothing is sent until Send in the mail app, and adds "It still has "[Placeholder: …]" text in it." when that's true.
    4. **Link mode** opens the link with `location.assign` (the mail app starts, the page stays). The panel then says to check the email and press Send, and offers the link again plus **Copy and paste instead**: a `mailto:` link opens whatever mail app the system has, which isn't Gmail in the browser unless the browser has been set to.
    5. **Copy mode** says the list is too long for a link and shows the addresses (for BCC), the subject and the message, each read-only with its own Copy button. It reuses the Invitations panel's `copyText()`, so where the clipboard refuses, the text is selected for Ctrl+C.
  - **Send is disabled with nobody to send to**, labelled "Nobody to email", and the section says why. A submit some other way does nothing. With recipients the button names the count ("Email 3 guests").
  - **While the subject or message has "[Placeholder: …]" text**, a gold-barred warning under the message says so. It's a warning, not a block: the mail app shows the whole email before Send, and the Boss may want to try it on dev unchanged.
  - **Editing after a press clears what it showed**, which no longer matches the form.
- **Consequences:**
  - The panel can't send by itself, and can't tell whether the admin pressed Send. "Shows the result" means it says what it did: opened the mail app (or failed to), or showed text to copy.
  - With ordinary addresses about 50 to 70 guests fit in a link (ADR-029). Beyond that the admin copies three fields into a new email.
  - A guest whose address `buildBulkEmail` refuses blocks that email for everyone until the address is corrected in Supabase. The database's own check (one @, no spaces) is looser than the mail-safe rule, but such an address is unlikely to get through sign-in.
  - Delivering the copy is an edit to `admin-emails.js` (and `landing.js` for the location), then a deploy. There's no admin form for email wording.
  - The reminder's subject names the date, not "in 1 week" (CONTENT_CHECKLIST's example). Counting days would depend on the admin's clock and time zone. The admin can edit it.

---

## [ADR-044] Security headers: `_headers` generated at build time with the project's exact Supabase origin
- **Date:** 2026-12-06
- **Status:** Accepted. Amended 2026-12-07 by ADR-026 (ISSUE-033): every Supabase request and flag picture now goes through the site's own `/api`, so the CSP's `connect-src` and `img-src` are `'self'` only. The template has no `__SUPABASE_ORIGIN__`, and the build copies it as it is. The rest stands.
- **Context:**
  - ISSUE-030 needs `public/_headers` to set a Content-Security-Policy (self, the pinned CDN, the Supabase origin), `X-Content-Type-Options`, `Referrer-Policy` and `frame-ancestors 'none'`. ADR-020 allows the inline theme script only by its hash. ADR-021 and ADR-035 need the Supabase origin in `connect-src` and `img-src`.
  - The production Supabase project doesn't exist yet, so its `https://<ref>.supabase.co` origin is unknown, and it isn't dev's. Workers Builds can also give preview builds different variables from production (the Builds API keeps them separately), so one committed origin could be wrong for some builds.
  - The options:
    - (a) the build command writes `_headers` from a committed template, using `SUPABASE_URL`, the variable `config.js` is written from;
    - (b) commit `_headers` with `https://*.supabase.co`. Simpler, and visible in `public/`, but an injected script could then send data to any Supabase project, including one an attacker makes for free, and a flag URL could point at one;
    - (c) commit prod's origin once it exists. The file must then change with the project, and a preview built against another project would have every call blocked.
  - Checked against Cloudflare's docs and Wrangler's source on 2026-12-06:
    - Workers Builds gives build variables to the build command as environment variables, and runs it before the deploy command.
    - Wrangler reads `_headers` at the top of the assets folder as settings and doesn't upload it. Its ignore list is `/_headers`, `/_redirects`, `/.assetsignore` and `.assetsignore`'s patterns. It doesn't read `.gitignore`, so gitignored files in `public/` are uploaded, which `config.js` relies on.
    - In `_headers`, `#` lines are comments, and there are at most 100 rules. A line over 2,000 characters is skipped with only a warning.
  - `python3 -m http.server` and `tests/run.sh` ignore `_headers` under every option, so the site had never run under its CSP anywhere.
- **Decision:**
  - **(a).** `scripts/write-config.sh` writes `public/_headers` from `scripts/_headers.template`. It puts the origin of `SUPABASE_URL` wherever `__SUPABASE_ORIGIN__` appears on a non-comment line. `public/_headers` is gitignored, like `config.js`. The template sits outside `public/`, so it's never served. The CSP and `config.js` come from one variable in one build, so they can't disagree.
  - **The CSP:** `default-src 'self'; script-src 'self' 'sha256-<theme script>' <the exact supabase-js URL>; style-src 'self'; img-src 'self' <origin>; connect-src 'self' <origin>; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`.
    - The CDN is allowed by its full URL. Allowing `https://cdn.jsdelivr.net` would allow every npm package on jsDelivr. SRI (ADR-006) still checks the bytes.
    - No `'unsafe-inline'` for scripts or styles. A search of `public/` found no inline handlers, `style` attributes or `<style>` elements, and nothing loaded from another site except supabase-js. The theme icons' SVG attributes are presentation attributes, which the CSP allows.
    - No `blob:` or `data:` (ADR-035).
  - **Other headers:**
    - `X-Content-Type-Options: nosniff`;
    - `Referrer-Policy: strict-origin-when-cross-origin`, so other sites never see a full address, which can hold an invite token;
    - `Permissions-Policy: camera=(), microphone=(), geolocation=()`.

    No `Strict-Transport-Security` yet. Browsers would remember it for its whole `max-age`, so whether to send it, and for how long, is left to the Boss at launch.
  - **The build script refuses more than ISSUE-030 asks**, and writes nothing then:
    - a missing or empty variable, or `sb_secret_` in either one (as asked);
    - any key not starting with `sb_publishable_`, so a legacy `service_role` JWT, also a secret, can't be published;
    - a URL that isn't just `https://<host>`. The origin goes into `_headers`, where a line break would add a header;
    - spaces, control characters, and `config.example.js`'s placeholders;
    - a `_headers` line over 2,000 characters.

    It never prints the key. An optional argument sets the output folder, so tests never overwrite a developer's `public/config.js`.
  - **Tests** (`tests/deploy/test_030_deploy.sh`):
    - It recomputes the inline script's hash and reads the CDN URL from `index.html`, then checks the generated CSP allows exactly those.
    - It loads the page in headless Chrome from `tests/deploy/headers_server.py`, a small stand-in for Cloudflare that applies `_headers` and collects CSP violation reports.
    - Its URL mode checks a deployed site's headers against the deployed page and `config.js`.
- **Consequences:**
  - The headers aren't a file in `public/` in the repo: they're in the template. SETUP_CLOUDFLARE.md § What Lives Where says so.
  - If the build command is ever cleared, the site has neither `config.js` nor headers. That shows as "Board Game Olympics can't start", so it can't go unnoticed.
  - Editing the inline theme script or upgrading supabase-js means editing the template too. test_030 fails until then, and prints the new hash. README § Upgrading the Supabase JS client lists the step.
  - Locally the site still runs with no CSP. Something the CSP blocks, such as a `style="…"` attribute or a script from a new site, works on `localhost` and breaks only on Cloudflare. test_030 searches `public/` for those cases and loads the landing page under the CSP. No test loads the signed-in pages under it, because they need a session. The prod smoke test should be done with the browser console open.
  - ISSUE-033's proxy would serve Supabase from the site's own `/api`. `connect-src` and `img-src` would become `'self'`, the placeholder would leave the template, and `write-config.sh`'s check that the template has one would have to go.
  - Production sends no `report-uri`, because there's nowhere to receive reports. test_030's server adds one for its own check only.

---

## [ADR-045] Start New Year: one admin function for the new row and every profile, the year typed to confirm, and the sidebar redrawn
- **Date:** 2026-12-07
- **Status:** Accepted
- **Context:**
  - ISSUE-028: one admin action archives the past year and sets up the next. SPEC § Yearly Lifecycle: last year's messages and claims are kept but not shown; accounts persist; everyone's country, flag and RSVP are cleared; invitations reset; the admin sets the new date and theme.
  - ADR-008 already made archiving a matter of adding the new year's `event_settings` row. RLS and the `activity_feed` view show only `current_event_year()`, and `claim_membership` accepts only this year's invitations (`005_membership.sql`, steps 3 and 4).
  - The admin can insert the row and edit profiles through the API (`002_rls.sql`), but only as separate requests that can half-fail, and one profile at a time (ISSUE-003's note).
  - Years only go forward. Nobody may delete an `event_settings` row or change its year through the API, so a wrong year can't be put right from the site.
  - ISSUE-025's note said to call `retry()` so the sidebar shows the new year. ADR-038 later replaced `retry()` with redrawing the sidebar, because `retry()` redraws the whole page.
- **Decision:**
  - **`start_new_year(new_year, event_date, theme_title, theme_desc)`** (`db/migrations/009_start_new_year.sql`). It's `SECURITY DEFINER` with an empty `search_path`, checks `is_admin()` (42501), and EXECUTE goes to `authenticated` only. In one transaction it:
    - takes an advisory lock, so two presses run one after the other;
    - refuses a year that isn't after `current_event_year()`, or none (22023);
    - inserts the new year's row, with the title and description trimmed. The table's checks apply: a date is required (23502), and the title and description limits hold (23514);
    - clears `country` and `flag_url` and sets `rsvp` to `no_response` on every profile, removed people and the admin included. Nothing else about a profile changes: name, email, role, active status, sign-in link, invitation and `registered_at` stay;
    - returns the new row.

    It has no exception handler, so any failure undoes all of it. Running as the owner also means "every profile" can't be narrowed by a future RLS policy: under RLS an UPDATE silently skips rows the caller can't see.
  - **Left alone:** messages, meeples, claims, invitations and the old settings rows (nothing is deleted or moved), and flag files (a best-effort archive, ADR-018). Last year's invitations keep their status: `claim_membership` already refuses them by year, and revoking them would rewrite their history. So `claim_membership` is unchanged.
  - **The panel** (`public/js/admin-new-year.js`, ADR-041) has the new year (this year + 1 to start with, editable), the date, title and description, and a box to type the year. **Start** ("Start 2027") is disabled until the typed year matches the year field, and the box's label names the year to type.
    - The year is four digits, after this year, and at most 5 years ahead (`MAX_YEARS_AHEAD`). That limit is the panel's typo guard only: typing "2207" twice wouldn't catch it, and it couldn't be undone. The date, title and description use the Theme panel's `validateThemeSettings` and limits.
    - The year boxes are text with a numeric keyboard, not `type="number"`, which a mouse wheel or arrow key can nudge.
    - The date and theme start empty, not copied from this year.
    - A 22023 means the year moved on since the panel loaded (another tab, or a press whose answer was lost), so it says to reload. Other failures say to try again, and keep what was typed.
    - Once it works, the form gives way to "2027 has started", with the new date and theme. Focus moves to that heading. Next steps link to the Emails panel (the RSVP follow-up now goes to every active guest, ADR-043), the Invitations panel and the Theme panel.
    - **The sidebar is redrawn, not the page,** the same swap as the Theme panel's (ADR-038). Not `retry()`, which would wipe the "started" view. If the profile page remembered a flag in `account.profile.flag_url` this visit, it's set to null.
  - **Tests.** `tests/db/test_028_new_year.sql` forces a failure in each of the two steps with a temporary trigger. Whichever step comes second then fails mid-transaction, and the test checks that nothing changed. It also checks that last year's pending link and email invitation stop working, and that new ones work.
- **Consequences:**
  - Migration 009 must be applied to each project. Without it, Start says "Couldn't start the new year", and the console says `start_new_year` doesn't exist.
  - There's no undo from the site. Fixing a mistake is SQL in the dashboard (README § Admin: New Year panel).
  - Running it on dev moves dev to the new year for good. `002_test_data_2025.sql` then refuses to run (ADR-019), and `test_005_seed.sql` fails, because the seeded people's countries and RSVPs are cleared. Getting back to the 2025 test state needs a reset-dev script, which would be its own issue.
  - Everyone else sees the new year on their next load (A9). A member with the board open keeps seeing last year's list until then, and anything they post goes into the new year (ISSUE-016's note).
  - Two presses at once (two tabs): the second waits for the first, then gets 22023 and is told to reload.
  - **Confirmed by the Boss (2026-12-07):** the 5-year typo guard, and that the date and theme start empty.

---

## [ADR-046] Flag export: our own stored-only ZIP writer, flags.js's rule for which files are the site's own, the client's public URL, and a blob: download link
- **Date:** 2026-12-07
- **Status:** Accepted
- **Context:**
  - ISSUE-037: the admin downloads every guest's flag for the current year in one go. SPEC § Admin Panel → Flag Export, approved by the Boss on 2026-12-07, sets the behaviour: its own **Flags** panel; every active guest with a flag, the admin included, whatever their RSVP; files named `<Country> - <Name>.<ext>`; a list of who's missing; progress; one bad flag doesn't stop the rest; no ZIP when nothing could be fetched; no third-party library.
  - Browsers have no ZIP writer. `CompressionStream` makes deflate and gzip streams, not the ZIP container around them. A library such as JSZip is ruled out: the project takes no dependencies (SPEC § Design Principles).
  - Flags are public URLs on Supabase Storage (ADR-018). An `<img>` needs no CORS header to show one; a `fetch()` from another origin does. Nobody had checked that Storage sends it. ISSUE-033 (in progress) moves every Supabase request, flags included, to the site's own `/api`, which is same-origin.
  - `flags.js`'s `flagPathFromUrl(flagUrl, memberId)` already decides which files are the site's own, before the flag picker deletes anything (ADR-035). ISSUE-033 keeps it reading both URL forms.
  - The production CSP (ADR-044) has no `blob:` or `data:`.
- **Decision:**
  - **`public/js/zip.js`, a ZIP writer of our own.** It follows PKWARE's APPNOTE and writes the plainest kind of ZIP:
    - stored entries (method 0), not compressed: JPEG and PNG are compressed already, so deflate would gain almost nothing and need far more code;
    - a CRC-32 per file, from a table worked out once;
    - names in UTF-8, marked with general purpose bit 11;
    - version 2.0, "made by MS-DOS" with no file attributes. A Unix "made by" with zero attributes makes macOS extract files nobody may read;
    - one modification time for every file, as a local DOS date (from 1980, seconds halved);
    - no folders, comments, extra fields or ZIP64. More than 65,535 files or 4 GiB is refused, never written wrongly.

    `buildZip(entries, { modified })` returns a Blob built from the pieces, so the flags aren't copied into one big array first. It's checked three ways: the tests read it back with a reader written from APPNOTE, not from zip.js; `unzip -t` and Python's `zipfile.testzip()` accept it; and macOS's `ditto -x -k` (the engine behind Finder's Archive Utility) extracts it with the right UTF-8 names, dates and `rw-r--r--` permissions.
  - **`public/js/admin-flags.js`, the panel** (ADR-041). Guests come from `admin_list_users()` with only the columns it needs (`id,name,country,flag_url,rsvp,is_active`, no addresses), and the year from `current_event_year()`.
  - **"In the site's own flag storage" is `flags.js`'s rule.** `flagPathFromUrl(flag_url, id)` gives the bucket path, or null. Null means the flag is listed as "isn't in the site's own flag storage" and never fetched. There's no second prefix check in the panel, so ISSUE-033 changes the rule in one place.
  - **The URL fetched is the client's `getPublicUrl(path)`, not the stored `flag_url`.** So the file always comes from wherever this client sends storage requests: Supabase directly on dev, `/api` once ISSUE-033 is in, for old and new URLs alike. A `flag_url` naming some other host with a matching path can't make the panel fetch from that host.
  - **`fetch()` options:** `credentials: 'omit'`, because the files are public (and through `/api` the site's cookies stay out of the request); `cache: 'no-store'`, because a copy cached from an `<img>`, which asks without CORS, may lack the `Access-Control-Allow-Origin` header, and the browser could reuse it and fail the fetch.
  - **One flag at a time**, in the guest list's order. Progress and duplicate numbering are then simple and the same every time. Fetching several at once was considered; 50 small files don't need it.
  - **The type comes from the first bytes**, using the same signatures as `flags.js`'s upload check. `flags.js` keeps its `FLAG_FORMATS` private and this issue doesn't change `flags.js`, so the two signatures are repeated, with a comment saying where the others are.
  - **File names** follow SPEC: unsafe and control characters become `_`, leading and trailing dots and spaces go, each part is cut to 50 characters (counted as Postgres counts them, so an emoji is never cut in half), and names that differ only in case get " (2)", " (3)". Also:
    - names are normalized to composed accents (NFC), and duplicates are compared that way too, because macOS treats "ë" and "e + ¨" as one name;
    - a number another file already has is skipped, so no two names end up the same;
    - a part left empty (it was all dots) becomes `_`;
    - **macOS's limit:** if the whole name would pass macOS's limit of 255 bytes of UTF-8, the longer part is cut further, with room left for " (999)". Only long names in Chinese, Japanese or emoji can get there. The Boss kept it (2026-12-07), and SPEC § Flag Export says so.
  - **`missing-flags.txt`**, the ZIP's last file, is UTF-8 with a byte order mark and Windows line endings. Without the mark, Quick Look and older Notepads can misread accents.
  - **Saving** makes an object URL for the Blob and clicks a hidden `<a download>` link to it. The URL is kept for **Save it again**, and revoked when the admin leaves the panel or presses the button again. A CSP doesn't govern following a link (browsers don't implement `navigate-to`), so the production CSP needs no change. Checked: headless Chrome, driven over the DevTools protocol with downloads allowed, loaded a page served with the production policy. Both the automatic click and a "Save it again" click saved the ZIP, with no violation reports.
  - **No ZIP when nothing could be fetched.** The message says to check the internet connection only when at least one flag failed to download; when every flag was left out for another reason, it says the list says why.
  - **Leaving partway** aborts the request in flight (an `AbortController`, through `onLeave`), fetches nothing more, and saves nothing.
- **Consequences:**
  - Every flag is held in memory while the ZIP is built: at most about 100 MB for 50 guests at the 2 MB limit, and far less in practice.
  - The list is as it was when the panel opened. A flag uploaded since isn't included until the panel is opened again.
  - Whether Storage allows the cross-origin `fetch()` on dev is checked by the Boss (`tests/manual/test_037_flag_export.md` step 3). If it doesn't, every flag "couldn't be downloaded" on dev until ISSUE-033's proxy makes the requests same-origin. Production will use the proxy if ISSUE-033 lands before ISSUE-030.
  - Windows Explorer before Windows 10 version 1903 ignores the UTF-8 mark, so accented names come out garbled there. Apple's command-line `unzip` displays them garbled too (it's built without Unicode support); Finder is fine.
  - `zip.js` knows nothing about flags, so anything else that needs a ZIP can use it, as long as stored files are acceptable.
  - The JPEG and PNG signatures live in two files. If another format is ever allowed, change both, or export them from `flags.js` once ISSUE-033 has merged.
  - A past year's flags can't be exported: Start New Year (ISSUE-028) clears `flag_url`, and the old files stay in the bucket with nothing pointing at them. Exporting them would need ISSUE-028 to record each year's URLs first.

## [ADR-047] Responsive and accessible: the real app checked in an iframe at five widths, 44px targets, one focus ring, and a lighter dark palette
- **Date:** 2026-12-09
- **Status:** Accepted
- **Context:**
  - ISSUE-029 asks for a layout that works from 320 px to desktop with no sideways scrolling, touch targets of at least 44 px, visible focus, keyboard-operable popovers, alt text and labels, and WCAG AA contrast in both themes, with failing colours **reported to the Boss with suggested values**, not changed quietly.
  - Each feature issue had already built for phones as it went (44px buttons, breakpoints, focus rings), so this issue is mostly an audit. An audit by eye doesn't last: the project sits for up to a year between changes.
  - The test harness runs in a real browser with no npm (ADR-001), so real layout can be measured. Every view's render function takes the document to build in (`doc`), and `startApp` takes its root, nav, window and client, so the whole app can run against fakes.
  - The preliminary check in ISSUE-029's notes compared every token with every background. Most of those pairs never meet on the page.
- **Decision:**
  - **`tests/js/test_029_a11y.js` checks two things.**
    - **Contrast from the tokens.** It lists the pairs the stylesheet really uses: each text colour on each background it sits on (4.5:1, or 3:1 for the landing page's large button label), and the focus ring, field borders and icons (3:1). It reads the hex values from `styles.css`, so a palette change is checked as soon as it's made. A coverage test fails on any `color: var(--…)` that isn't in the list or explained as an icon or a disabled control, which WCAG exempts.
    - **Every view, rendered for real.** The real app runs in an iframe holding `index.html`'s markup (scripts removed, a `<base>` pointing at `public/`) and the real stylesheet, against a fake Supabase client whose data is long on purpose: long names, addresses, country names and an unbroken URL. It covers the signed-out, registration, "not on the guest list" and "can't reach" views, the dashboard (once more with the theme opened and the likers showing), Rules, Profile, and every admin panel. In each it checks alt text, labels and names, that click handlers sit only on buttons, links and form controls, sideways scrolling at 320, 375, 768, 1024 and 1280 px, 44 × 44 px targets at 320 px, and the focus ring on every control a keyboard reaches. The iframe is the viewport, so media queries respond to its width.
  - **Its rules, written down:**
    - A link inside a sentence is exempt from the target size, as WCAG 2.5.8 allows. A link that stands alone, such as a name in a list or a table, is not.
    - A radio or checkbox counts its label as part of the target, but only where the browser confirms (`elementFromPoint`) that a tap anywhere in the rectangle around them reaches the box or a label.
    - The focus ring must be the site's (an outline of at least 2px, or a box-shadow that appears on focus), not the browser's thin default, whose colour the site doesn't control.
    - The frame has a classic scrollbar, so at 320 px the page has about 305 px: a little stricter than a phone.
  - **Fixes:**
    - the logo link is at least 44px square;
    - an RSVP choice's label fills its 44px row and its `::after` covers the radio, so a tap anywhere on the row picks it;
    - the Users table's and the Flags panel's name links are 44px tall;
    - `:where(:focus-visible)` gives any control without its own ring the site's (2px `--text-link`), with no specificity, so a control's own rule still wins;
    - the meeple likers' `max-width` is `min(18rem, 100vw - 7rem)`, leaving room for what's to their left on a 320px screen;
    - `createInfiniteScroll` builds its status line in the sentinel's own document and checks `nodeType` rather than `instanceof Element`, so it works in any document, as the other views already did.
  - **The palette.** Measured against real use, only three text colours fall short, all in the dark theme. The Boss approved the suggested values (2026-12-09), each a lighter shade of the same hue: `--text-link` `#528DE2`, `--btn-secondary` `#DF6767`, and `--btn-secondary-hover` `#E47F7F`, which brightens on hover instead of darkening. The meeple icons fall short of 3:1 (`--meeple-inactive` in both themes, light `--meeple-active` on the hover background), and the Boss kept them as they are (ADR-036). test_029 lists them as accepted shortfalls and fails if one ever passes, so the list can't go stale.
  - **The preliminary check, corrected.** `--text-muted` is used as text only on disabled controls, which are exempt, and as field borders, which reach 3:1. White text on the dark buttons never occurs: those buttons are outlined, and the one filled button has large text.
- **Consequences:**
  - A new view or admin panel needs an entry in test_029's `VIEWS`, and a new table or RPC it reads needs data in the test's fake client (README § Phones, keyboards and screen readers). Without them, the view isn't checked, or the test fails saying what the view logged.
  - Views must build with the `doc` they're given. One built with the global `document` fails test_029's click-handler check, because its handlers can't be seen.
  - test_029 adds about 125 tests and a few seconds to each run.
  - What a person must judge (how it looks at each size, a whole keyboard-only visit, what VoiceOver says) is in `tests/manual/test_029_responsive_a11y.md`. For now phones are checked in the browser's phone mode; the real-phone check waits for the acceptance test before production.
  - The dark `--text-link` no longer matches the dark `--btn-primary` (`#3A7DDE`), which COLORS.md first had as the same blue. The landing page's filled button keeps the darker blue: its large label needs 3:1, which it has.
  - ISSUE-009's Log out and Try again stay outlined: `--btn-primary` didn't change, so a filled button with normal-size text still wouldn't reach 4.5:1 in the dark theme.

## [ADR-048] Launch with Google and the magic link; Facebook off until its app is live
- **Date:** 2026-12-12
- **Status:** Accepted
- **Context:**
  - SPEC § Authentication offers Google, Facebook "or other major OAuth providers", plus the magic link. ISSUE-011 built the login panel with Google and Facebook buttons, read from `LOGIN_PROVIDERS` in `public/js/auth.js`.
  - Facebook was never switched on, not even on dev. Its app can't go Live without a public privacy policy and a data-deletion page (CONTENT_CHECKLIST § Legal Pages), and neither exists yet.
  - Supabase answers a provider that isn't switched on with a bare error page of its own, not a redirect back to the site. A Facebook button on prod would strand guests there.
  - Everyone can still get in without it: Google covers most guests, and the magic link covers any email address.
- **Decision:**
  - The Boss chose (2026-12-12, ISSUE-030) to launch with **Google and the magic link only**. `LOGIN_PROVIDERS` holds Google alone.
  - The two messages that suggest another way in (`NO_ACCOUNT`, `CANT_EMAIL`) build the providers' names from `LOGIN_PROVIDERS`, so they never name a way in the site doesn't offer. test_011 checks both.
  - Nothing else changes. `startOAuthSignIn` already refuses any provider not on the list, and the Supabase side of Facebook (SETUP_SUPABASE.md § Enable Facebook OAuth) stays documented for later.
- **Consequences:**
  - To add Facebook later: write the legal pages, set up the Facebook app and switch it to Live, switch the provider on in prod's Supabase, then add `{ id: 'facebook', label: 'Facebook' }` back to `LOGIN_PROVIDERS` and update test_011's provider tests. The messages follow by themselves.
  - Guests who only use Facebook sign in with the magic link instead.
  - `tests/manual/test_011_sign_in.md` row 6 (Facebook) is "n/a" until then.

## [ADR-049] The copy is delivered; the event reminder keeps one marked gap on purpose
- **Date:** 2026-12-12
- **Status:** Accepted
- **Context:**
  - ADR-024 marks undelivered copy so none reaches production by accident. ISSUE-040 collected the Boss's own words for every marked place; Claude proofread them and suggested no copy of its own.
  - The Boss chose to leave the event reminder's last-minute details unwritten: they change every time, and the Boss writes them in the mail app before sending.
  - Before this, test_030's URL mode counted every line that mentioned `data-placeholder` or `placeholder: true`, comments and rendering code included, so its warning could never go quiet. Launch row A14 needs it quiet.
- **Decision:**
  - Every mark is gone except `EMAIL_TEMPLATES.event_reminder`, which keeps `placeholder: true` and its one "[Placeholder: any last-minute details …]" line. The Emails panel already warns, beside the button and in the confirmation question, while a draft has a mark in it.
  - `tests/js/test_040_content.js` requires every other entry to be delivered, and the reminder to have exactly that one mark.
  - test_030 counts only real marks: an element whose tag carries `data-placeholder`, or `placeholder: true` outside a comment. It leaves `admin-emails.js` out, because of the gap above. Its local mode proves both directions.
  - Also decided by the Boss: no tagline on the landing page (ADR-024 listed one), no code of conduct or FAQ on the Rules page, and Supabase's default wording for the Magic Link and Confirm signup emails. The Rules page gained bulleted lists (`items`) for the event rules.
  - Later the same day, the Boss kept the images made during development as the final ones (CONTENT_CHECKLIST § Graphics). ADR-024's "until the final artwork arrives" no longer applies.
- **Consequences:**
  - Sending the reminder with the gap still in it is possible, but the panel asks first and says why.
  - The Invite email names the date and the theme, so it needs editing every year (README § Admin: New Year panel).
  - A new section or entry that isn't written yet can still say `placeholder: true`. test_040 then fails until it's written, which is the point.
