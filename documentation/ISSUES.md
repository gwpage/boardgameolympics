# Board Game Olympics — Issue Tracker

Single source of truth for what is being built. Format and rules: `~/.claude/rules/issues.md`.
Spec: [`SPEC.md`](./SPEC.md). Decisions: [`DECISIONS.md`](./DECISIONS.md).

---

## Conventions

- **Branches:** `issue/###-short-description`, cut from `master` (this repo's default branch). PRs target `master`.
- **Layout:** every file the site serves lives in `public/` (`public/index.html`, `public/js/…`, `public/css/…`, `public/assets/…`), the only folder Cloudflare serves (`assets.directory` in `wrangler.jsonc`, ADR-030). `db/`, `tests/`, `scripts/` and `documentation/` sit at the repo root and are never served. Site code uses **relative paths only**, so it works at `/` in prod and at `/public/` locally.
- **Local dev:** from the repo root, run `python3 -m http.server 8000`, then open `http://localhost:8000/public/` for the site or `http://localhost:8000/tests/` for the test page.
- **JS tests:** `tests/js/test_###_*.js`. These are ES modules that import source from `../../public/js/*.js` and run in a real browser via a small hand-written harness (`tests/index.html`), with no npm and no Node. `tests/run.sh` runs them in headless Chrome and exits non-zero on failure. Tests never touch the network; Supabase is replaced with fakes.
- **DB tests:** `tests/db/test_###_*.sql`. Plain SQL using `ASSERT` inside `begin; … rollback;`, run in the Supabase SQL Editor against the **dev** project (optionally via `psql`). Never run against prod. Roles are simulated with `set local role` plus `request.jwt.claims`. For development, `tests/db/run_local.sh` runs them against a throwaway local Postgres (ADR-013). The dev SQL Editor run is the acceptance check.
- **Shell tests:** `tests/deploy/test_###_*.sh`. Use `curl`/`bash` only.
- **Two Supabase projects:** `dev` (migrations, seed admin, 2025 test data) and `prod` (migrations, seed admin only). The free tier allows two.
- **Placeholder content:** copy and art from `CONTENT_CHECKLIST.md` use clearly marked placeholders until delivered. Content gaps don't block any issue.

---

## Decisions (resolved 2026-11-13)

| ID | Question | Decision | ADR | Affects |
|----|----------|----------|-----|---------|
| D1 | How do tests run without npm, Node or psql? | Hand-written browser test harness, plus SQL `ASSERT` scripts run in the Supabase SQL Editor. | ADR-001 | ISSUE-001 and every issue's tests |
| D2 | How are emails sent? Supabase's SMTP setting only powers Auth emails. | An Edge Function calls `inviteUserByEmail` for invitations (sent via Gmail SMTP and the Invite template). Bulk RSVP/reminder emails use `mailto:` links with recipients in BCC. | ADR-002 | ISSUE-022, 023, 027 |
| D3 | How does a git-deployed site get `config.js`, and how do we keep docs, db and tests from being served? | Site files live in `public/`. The build command `sh scripts/write-config.sh` writes `public/config.js` from Cloudflare build variables. Planned for Pages; on Workers static assets since ADR-030. | ADR-003, ADR-030 | ISSUE-001, 030, 034 |
| D4 | How do we stop free-tier Supabase from pausing between events? | A scheduled GitHub Actions `curl` ping every 3 days. | ADR-004 | ISSUE-031 |

## Spec Gaps — Working Assumptions

Each is recorded as an ADR in the issue that implements it. Override any of them before that issue starts.

| # | Gap in spec | Working assumption | Issue |
|---|-------------|--------------------|-------|
| A1 | Admin "registers on behalf" and seed users have no login, so they can't exist as Supabase Auth users. | `users.id` is independent of auth. Nullable `users.auth_user_id` links on first sign-in by email. | 002, 012 |
| A2 | Archiving needs a year marker that the data model lacks. | `event_year` on messages, country_claims, invitations. "Current year" = max `event_settings.year`. | 002, 028 |
| A3 | Revoked and limited-use invites aren't representable. | Status adds `revoked`. Add `max_uses` (default 1) and `use_count`. | 002, 021 |
| A4 | "Remove a user" means deactivate, not delete. | `is_active` + `deactivated_at`. Their invitation is revoked so the email can be re-invited. Messages remain. | 002, 024 |
| A5 | "Users can read all profiles" would expose every email address. | Members see name, country, flag, RSVP. Only admins see emails. | 003 |
| A6 | Landing page shows the event date, but RLS blocks anonymous reads. | Narrow RPC `get_public_event_info()` returns year and date only. | 003, 010 |
| A7 | Spec doesn't say whether members can delete their own messages. | No. Only admin deletes, per spec and SETUP_SUPABASE. | 003 |
| A8 | SPA vs multi-page is left to the developer. | Single page with hash routing (`#/rules`, `#/profile`, `#/admin`). No server rewrites needed. | 009 |
| A9 | "Reflected immediately" conflicts with the no-realtime non-goal. | Changes are reflected on the next page load or navigation. | 013, 025 |
| A10 | Country claims could be forged by direct inserts. | Claims are written only by a DB trigger on `users.country`. Clients can't insert. | 002, 003 |
| A11 | Cookie session "never expires". | 1-year cookie, but Safari caps cookies set from JS at 7 days. Each visit refreshes the session, so active users stay signed in. | 007 |
| A12 | SETUP_CLOUDFLARE says production branch `main`, but the repo uses `master`. | Use `master` and fix the doc. | 034 |
| A13 | "Non-responders" scope. | Registered, active users with `no_response`, per spec. Pending email invites are listed separately. | 021, 027 |

---

## Dependency Map

| Issue | Title | Depends on |
|-------|-------|------------|
| 001 | Project scaffold, dev docs & test harness | — |
| 002 | Database schema, constraints & triggers | — |
| 003 | Row Level Security policies | 002 |
| 004 | Flag storage bucket & policies | 002 |
| 005 | Seed data — admin & 2025 test data | 002 |
| 006 | Theme system (light / Game Night Mode) | 001 |
| 007 | Supabase client & cookie session storage | 001, 032 |
| 008 | Shared UI utilities | 001 |
| 009 | App shell, hash router & auth-state views | 007 |
| 010 | Public landing page | 003, 009 |
| 011 | Authentication — SSO, magic link, logout | 009 |
| 012 | Invitation acceptance & first-time registration | 003, 011 |
| 013 | Sidebar — event date & yearly theme | 003, 008, 009 |
| 014 | Profile page — name, country, RSVP | 012 |
| 015 | Flag image upload | 004, 014 |
| 016 | Message board | 008, 012 |
| 017 | Meeple likes | 016 |
| 018 | Activity feed | 003, 008, 009 |
| 019 | Rules page | 009 |
| 020 | Admin panel shell & access control | 012 |
| 021 | Admin — invite links, invitation list, revocation | 020 |
| 022 | Email delivery mechanism | 003, 032 |
| 023 | Admin — email invitations | 021, 022 |
| 024 | Admin — user management | 015, 020 |
| 025 | Admin — event date & theme | 013, 020 |
| 026 | Admin — message moderation | 016, 018, 020 |
| 027 | Admin — bulk emails | 020, 022 |
| 028 | Admin — Start New Year | 016, 018, 021 |
| 029 | Responsive design & accessibility pass | 010, 013–019 |
| 030 | Production deployment | 001–029, 032, 033, 034 |
| 031 | Supabase keep-alive | 003, 032 |
| 032 | Switch to publishable and secret API keys | 001 |
| 033 | Same-origin Supabase proxy & ad-blocker message | 007, 009, 011, 034 |
| 034 | Host on Workers static assets instead of Pages | 001 |
| 035 | Test server drops connections when Chrome loads many modules at once | — |
| 036 | Flags: any pixel size (keep the 2 MB limit) | 015 |
| 037 | Admin — download all of this year's flags | 015, 020 |
| 038 | `tests/run.sh` reports success when the test page hangs or Chrome dies | — |
| 039 | test_008's escaping test could hang the test run instead of failing | — |
| 040 | Fill in the placeholder content | 010, 019, 023, 027 |

**Parallel waves**: each wave opens once the previous wave's PRs merge.
1. **001, 002**
2. 003, 004, 005 (after 002) · 006, 008, 032 (after 001) · 007 (after 032)
3. 009 · 022 · 031 (after 003)
4. 010, 011, 013, 018, 019
5. 012 · 033 (both change how `app.js` loads the membership, so one after the other)
6. 014, 016, 020
7. 015, 017, 021, 025, 027
8. 023, 024, 026, 028, 029, 036, 037, 038, 039
9. 030 · 040 (030's Phase 2 waits on 040)

---

## [ISSUE-001] Project scaffold, dev docs & test harness

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/001-project-scaffold`
- **Spec Reference:** SPEC.md § Project Structure, § Configuration, § Testing, § Design Principles
- **PR:** #2

### Description
Create the static-site skeleton under `public/`, the zero-dependency browser test harness (ADR-001), and developer docs. Every later issue then has a place to land and a way to write tests first.

### Acceptance Criteria
- [x] `public/index.html`, `public/config.example.js`, `public/css/styles.css`, and every `public/js/*.js` file listed in SPEC § Project Structure exist. Each JS file has a header comment covering its purpose and how it fits the app.
- [x] `public/index.html` loads, in order:
  1. the inline theme script in `<head>`
  2. `config.js` (classic script)
  3. the Supabase JS client from the CDN, pinned to an **exact version with an SRI hash**
  4. `js/app.js` as an ES module

  All paths are relative.
- [x] The existing `assets/images/logo.png` is moved (`git mv`) to `public/assets/images/logo.png`.
- [x] `tests/index.html` runs every registered test module and shows pass/fail per test plus a summary.
- [x] `tests/run.sh` serves the repo root with `tests/server.py` (Python stdlib), runs the harness in headless Chrome in real time (the page POSTs its results back), prints the report, and exits non-zero on any failure, crash, or timeout. `CHROME_BIN` overrides the browser path.
- [x] `documentation/README.md` covers local setup: copy config, serve, run JS tests, run SQL tests.
- [x] `documentation/DECISIONS.md` gains ADRs for ES modules with no build step and for the pinned CDN version. ADR-001 to ADR-004 already exist.
- [x] Placeholder assets exist in `public/assets/`: `default-avatar.png`, an original simple `meeple.svg` that uses `currentColor`, a favicon, and `logo-small.png` derived from the existing logo.

### Tests
- **Test file(s):** `tests/js/test_001_harness.js`
- [x] A passing test is reported as pass; a throwing test is reported as fail (self-test on a nested runner instance).
- [x] Async tests are awaited; a rejected promise counts as a failure.
- [x] `assertEqual` deep-compares objects and arrays and reports expected vs actual.
- [x] `public/config.example.js` defines `CONFIG.SUPABASE_URL` and `CONFIG.SUPABASE_ANON_KEY` placeholders. (Renamed `SUPABASE_PUBLISHABLE_KEY` in ISSUE-032.)
- [x] `.gitignore` contains `config.js`, which also covers `public/config.js`.
- [x] `public/index.html` references no root-absolute paths (no `src="/…"` or `href="/…"`).

### Tasks
- [x] Write harness self-tests
- [x] Implement `tests/harness.js` (describe/it/assert, async, DOM reporter, machine-readable summary element)
- [x] `tests/index.html` registry and `tests/run.sh`
- [x] Create the `public/` directory structure, stub files with header comments, and `config.example.js`
- [x] `git mv assets public/assets`
- [x] Placeholder assets
- [x] `README.md` and the new ADRs in `DECISIONS.md`

### Notes
- Depends on: none.
- No `package.json`. Cloudflare's build may try an npm install if one exists, and the project has no npm deps.
- The runner was first built on Chrome's `--dump-dom` with `--virtual-time-budget`. Virtual time raced off-main-thread work:
  image-decode tests timed out at random. It now uses `tests/server.py` and real time (ADR-001, amended).
  Failure modes were verified by hand: a missing test module, a syntax error in the harness, and a 404 on the harness each fail fast with a clear message.
- Supabase JS is pinned to `2.118.0` (published 2026-10-15) with a sha384 SRI hash (ADR-006).
- `logo.png` is 2.4 MB, too heavy for the landing page. Optimise or replace it in ISSUE-010.

---

## [ISSUE-002] Database schema, constraints & triggers

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/002-database-schema`
- **Spec Reference:** SPEC.md § Data Model, § Yearly Lifecycle; SETUP_SUPABASE.md Step 6
- **PR:** #3

### Description
SQL migrations for the six tables in the spec. Also adds the columns the spec implies but doesn't list (A1–A4), the country-claim trigger (A10), and the helper functions that RLS and storage policies rely on.

### Acceptance Criteria
- [x] `db/migrations/001_schema.sql` creates `users`, `invitations`, `messages`, `message_likes`, `event_settings`, `country_claims` (snake_case mapping of the spec's camelCase).
- [x] Additions: `users.auth_user_id` (nullable, unique, FK `auth.users`), `users.is_active`, `users.deactivated_at`, `users.invitation_id`. Also `event_year` on messages/country_claims/invitations, plus `invitations.max_uses` (default 1), `use_count`, `revoked_at`, and status `revoked`.
- [x] Constraints:
  - email is unique case-insensitively and looks like an address (≤254)
  - name is not blank and ≤100 characters
  - country is null or not blank, ≤100 characters
  - `flag_url` is null or `https://`, ≤2048 characters
  - message text is not blank and ≤1000 characters
  - theme title is not blank and ≤100 characters; description ≤1000 (mirrors ISSUE-025)
  - check constraints on rsvp/role/type/status
  - invitation shape: email invites need an email and are single-use; `use_count` is between 0 and `max_uses`; `accepted_at` and `revoked_at` match the status; the token is 64 lowercase hex characters
  - `is_active` and `deactivated_at` agree
  - `UNIQUE(message_id, user_id)`
  - one `event_settings` row per year
  - likes cascade-delete with their message; every foreign key to `users` is `ON DELETE RESTRICT`
- [x] Trigger: inserting a user with a country, or changing `users.country` to a **different non-null** value, inserts a `country_claims` row for the current event year. Clearing a country inserts nothing.
- [x] `SECURITY DEFINER` helpers with a fixed `search_path`: `current_event_year()`, `current_member_id()`, `is_member()` (active profile linked to `auth.uid()`), `is_admin()`. `anon` cannot execute them.
- [x] RLS is enabled on all six tables with no policies (deny by default until ISSUE-003).
- [x] Every table, column addition, and function has a comment explaining *why*.
- [x] The migration runs in one transaction and can be safely re-run.

### Tests
- **Test file(s):** `tests/db/test_002_schema.sql`
- [x] All six tables exist with the expected columns, and RLS is enabled on each.
- [x] Defaults: rsvp `no_response`, role `user`, active, unlinked; invitations pending, single-use, current year.
- [x] An email differing only by case from an existing one is rejected; malformed, over-long and missing emails are rejected.
- [x] A 101-character country is rejected; 100 characters is accepted, also counting emoji as one character each. A whitespace-only country is rejected.
- [x] A whitespace-only message (including newlines and tabs) and a 1001-character message are rejected; 1000 characters is accepted, also 1000 emoji.
- [x] Invalid rsvp, role, type, and status values are rejected.
- [x] A second like by the same user on the same message is rejected.
- [x] Deleting a message deletes its likes.
- [x] Claim trigger: setting a country creates a claim; changing it creates a second claim; re-saving the same value or clearing it creates none.
- [x] `current_event_year()` returns the max year, or the calendar year when no settings exist. `is_member()`/`is_admin()` are correct for admin, member, deactivated member, and an auth user without a profile.
- [x] Also covered: name, `flag_url` and theme limits; one profile per auth user; deleting an auth user unlinks the profile; a user with messages can't be hard-deleted; invitation shape rules; `updated_at` bumps; function `SECURITY DEFINER`/`search_path`/EXECUTE grants.
- [x] Local run: `tests/db/run_local.sh` passes. The migration was broken 16 ways on purpose, and the matching test caught each break.

### Tasks
- [x] Write SQL tests
- [x] Schema migration
- [x] Trigger and helper functions
- [x] README section: applying migrations and running SQL tests
- [x] ADRs for A1, A2, A3, A4, A10 (ADR-007 to ADR-011), schema conventions (ADR-012)
- [x] Local SQL test runner and Supabase stub (ADR-013)

### Notes
- Depends on: none (can run in parallel with 001).
- **Before merging:** the Boss creates the dev project, applies `001_schema.sql`, and runs `tests/db/test_002_schema.sql` in the SQL Editor (the acceptance check, ADR-013).
- Migrations are applied by pasting into the SQL Editor (SETUP_SUPABASE.md Step 6). Each is one transaction and re-runnable, and `run_local.sh` applies every migration twice to prove it.
- Limits not in the spec were chosen here (name 100, email 254, `flag_url` 2048 and https-only, token format) and are listed in the migration header. The UI must mirror them.
- "Not blank" is checked with the regex `[^[:space:]]`, because `btrim()` strips only spaces, not newlines.
- Supabase's Security Advisor will flag "RLS enabled, no policy" on every table until ISSUE-003 lands. That's expected.
- Tests insert throwaway rows into `auth.users`, which assumes the SQL Editor's `postgres` role may write there, as it historically can. If the dev run reports a permission error on `auth.users`, that's the cause.

---

## [ISSUE-003] Row Level Security policies

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/003-rls-policies`
- **Spec Reference:** SETUP_SUPABASE.md § Enable Row Level Security; SPEC.md § Invitation-Only Access, § Admin Panel
- **PR:** #5

### Description
Supabase exposes the database through a public API, so RLS is the real security boundary. Lock every table down to exactly what each role needs.

### Acceptance Criteria
- [x] RLS enabled on all six tables. `anon` can neither read nor write any table.
- [x] `users`:
  - Active members can read member-safe columns of active profiles, which **excludes email** (A5).
  - A member can update only their own `name`, `country`, `flag_url`, `rsvp`, and never `role`, `email`, `is_active`, or `auth_user_id`.
  - Admin can read and update everything. *As built (ADR-015):* the admin reads every row, and every column through `admin_list_users()`, because column grants apply to the whole `authenticated` role. The admin updates any row's name, country, flag and RSVP directly. `role`, `email` and activation change through RPCs (ISSUE-012, ISSUE-024), never a plain UPDATE.
- [x] `invitations`: admin only.
- [x] `messages`: members read the current year and insert only as themselves. Only admin can delete (A7). No updates.
- [x] `message_likes`: members read; insert and delete only their own.
- [x] `country_claims`: members read. No client inserts; the trigger writes them (A10).
- [x] `event_settings`: members read; admin inserts and updates.
- [x] Deactivated members and authenticated users without a profile are denied everything.
- [x] `get_public_event_info()` is callable by `anon` and returns only year and event date (A6).

### Tests
- **Test file(s):** `tests/db/test_003_rls.sql`
- [x] Grants: `anon`, `authenticated`, `service_role` and PUBLIC hold exactly the expected table- and column-level privileges, nothing more or less.
- [x] RPCs are `SECURITY DEFINER` with an empty `search_path`. anon can call `get_public_event_info()` but not `admin_list_users()`.
- [x] anon: every select, insert, update and delete on every table is refused (permission denied, which is stronger than "zero rows").
- [x] anon: `get_public_event_info()` returns the current year and date and no other fields, and no row when no event exists.
- [x] Auth user without a profile: zero rows everywhere, and every write refused or affecting 0 rows.
- [x] Member: can read other active profiles but not the deactivated one, and can't read `email` (even their own) or the account-management columns. `select *` on `users` is refused.
- [x] Member: can update their own name, country, flag and RSVP, and a country change still logs a claim. Can't update another user, or set their own `role`, `email`, `is_active`, `auth_user_id`, `invitation_id` or `created_at`.
- [x] Admin: reads and edits every profile, deactivated included. Can't read email or set role/active through the table; `admin_list_users()` returns everything to the admin and refuses members.
- [x] Member: cannot read, create or revoke invitations. Admin reads (token included), creates and revokes them, but can't choose token, status, use count or year, and can't delete.
- [x] Member: reads this year's messages only. A deactivated author's message stays, with the author hidden. Posts as self into the current year; can't post as another user, choose the year or timestamp, or edit.
- [x] Member: cannot delete any message, own included. Admin can delete any current-year message, and its likes go with it.
- [x] Member: reads likes on visible messages only. Can like and unlike as self, but not as another user or on last year's messages, and can't delete another user's like.
- [x] Member: reads this year's claims. Nobody, admin included, can insert, edit or delete `country_claims` through the API.
- [x] Member: reads `event_settings` but can't create, update or delete. Admin can create and update, but can't change a row's year or delete.
- [x] Deactivated member: zero rows everywhere, including their own profile, and can't post as themselves.

### Tasks
- [x] Write SQL tests
- [x] `db/migrations/002_rls.sql`
- [x] Admin read path for emails (`admin_list_users()` RPC or equivalent)
- [x] ADRs for A5, A6, A7

### Notes
- Depends on: 002.

- From ISSUE-002: RLS is already **enabled** on all six tables with no policies. This issue adds the policies and keeps the tests that RLS is on.
- Don't rely on Supabase's default table privileges. Older projects grant ALL on new tables to `anon`, `authenticated` and `service_role`. Our dev project, checked 2026-11-15 with `information_schema.role_table_grants`, gives `anon` and `authenticated` only TRUNCATE, REFERENCES and TRIGGER, with no SELECT, INSERT, UPDATE or DELETE. So the migration first revokes everything from every API role, then grants exactly what each needs. That includes column-level privileges on `users`, so members can't select `email` (A5). A test checks the exact grant set, so either default ends up in the same place.
- Identify the caller with `current_member_id()`, never `auth.uid()` (ADR-007). `users.id` is not the auth id.
- Insert policies on `messages` must require `event_year = current_event_year()` (ADR-008).
- Decide how a message by a removed (deactivated) author shows, when members can only read active profiles (ADR-010). For example, show "Former member".
- The helpers are executable by `authenticated` and `service_role` only, not `anon`.
- **Done (2026-11-15):** `002_rls.sql` revokes all privileges from PUBLIC, `anon`, `authenticated` and `service_role`, then grants exactly what each needs (ADR-015). It adds one policy per allowed command (ADR-017), and `get_public_event_info()` (ADR-016) and `admin_list_users()`.
- Removed authors: their messages stay, and members see "Former member" (ADR-017, ADR-010 amended).
- `anon` gets *permission denied* on every table rather than zero rows: it has no grants at all, which is stricter than the original test wording.
- Local run: `tests/db/run_local.sh` passes (test_002 + test_003). The migration was broken 25 ways on purpose (dropped revoke, extra column grants, loosened policies, an unchecked RPC, a wider RPC result, and so on), and a named check caught every one.
- **Dev acceptance (2026-11-15):** the Boss applied `002_rls.sql` on dev. `test_002_schema.sql` and `test_003_rls.sql` both pass in the SQL Editor (ADR-013).
---

## [ISSUE-004] Flag storage bucket & policies

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/004-flag-storage`
- **Spec Reference:** SPEC.md § File Storage, § Optional Fields; SETUP_SUPABASE.md Step 5
- **PR:** #6

### Description
Create the `flags` bucket in SQL instead of dashboard clicks, so it's reproducible, with server-side size and type limits and owner-scoped write policies.

### Acceptance Criteria
- [x] `db/migrations/003_storage.sql` creates a public `flags` bucket with `file_size_limit` = 2 MB and `allowed_mime_types` = `image/jpeg`, `image/png`.
- [x] Anyone can read. Members can insert, update, and delete only under `{their member id}/`. Admin can write anywhere. anon cannot write.
- [x] SETUP_SUPABASE.md Step 5 replaced with "run this migration".

### Tests
- **Test file(s):** `tests/db/test_004_storage.sql`
- [x] Bucket exists, is public, has a 2,097,152-byte limit, and allows exactly jpeg and png.
- [x] A member can insert into their own folder but not another member's.
- [x] A member can delete their own object but not another member's.
- [x] Admin can write into any member's folder.
- [x] anon insert fails.
- [x] Added: the policies on `storage.objects` are exactly the four from 003, and RLS is on.
- [x] Added: anon can't list, change or delete. Signed-in non-members and deactivated members can't write, even to "their" folder.
- [x] Added: members can't upload to the bucket root or another bucket, can't list or change others' files, and can't move a file into another folder.
- [x] Added: the admin can't write outside `flags`. Each UPDATE/DELETE policy holds on its own (`[policy-alone]`). No API role can create a bucket or loosen the limits.

### Tasks
- [x] Write SQL tests
- [x] Storage migration
- [x] Update SETUP_SUPABASE.md

### Notes
- Depends on: 002.
- The bucket can't enforce the 1024×1024 limit; that's checked client-side in ISSUE-015. (Superseded 2026-12-06: ISSUE-036 dropped the pixel limit. Flags can be any width and height, still at most 2 MB, and the bucket is unchanged.)
- To run `test_004` locally, extend `tests/db/supabase_stub.sql` with a minimal `storage` schema (`buckets`, `objects`, `storage.foldername()`). The stub mimics only what migrations use (ADR-013).
- As built (ADR-018):
  - "Anyone can read" is met by the bucket's **public URLs**, which need no policy. Nobody gets a bucket-wide SELECT policy, so the bucket can't be listed. Members can list their own folder, which the Storage API needs in order to remove or overwrite; the admin can list every folder.
  - Folders are named after `users.id`, not the auth id, and checked against `current_member_id()`. So deactivated users and signed-in strangers can't write anywhere.
  - Storage table grants are left to Supabase (an exception to ADR-015); RLS is the boundary there.
- The migration upserts the bucket, because **dev already had a hand-made `flags` bucket** (found 2026-11-15: a missing file returned "Object not found", not "Bucket not found"). Any hand-made policies on it must be deleted in the dashboard. test_004 fails and names any extra policy on `storage.objects`. The stub starts from a private, unlimited `flags` bucket, so every local run exercises the upsert.
- Supabase blocks direct SQL DELETE on storage tables (the Storage API sets a session flag for its own deletes). test_004 sets `storage.allow_delete_query = 'true'`, the flag's name per Supabase's March 2026 storage update. The stub has the same guard.
- Mutation check: 48/48 deliberate breaks of `003_storage.sql` were caught (each policy's bucket, admin and folder clauses, roles, bucket settings, upsert, re-runnability, an extra anon policy). The first pass caught 34/48: the SELECT policy hid broken UPDATE/DELETE policies, because Postgres applies it to any UPDATE/DELETE that reads a column. That led to the `[policy-alone]` checks and a README note.
- Local: `tests/db/run_local.sh` PASS 3/3.
- Dev acceptance (2026-11-15): `003_storage.sql` applied cleanly. The first `test_004` run failed at `[policies]` and named five hand-made dashboard policies from the old Step 5: `insert 1m21l3_0`, `select 1m21l3_0` (granted to `public`, so anyone could list the bucket), and `update 1m21l3_0`, `_1`, `_2`. After the Boss dropped them, `test_004` passed. The delete checks passed too, so the `storage.allow_delete_query` flag works on dev.

---

## [ISSUE-005] Seed data — admin & 2025 test data

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/005-seed-data`
- **Spec Reference:** SPEC.md § Initial Administrator, § Test Data (2025 Event); SEED_DATA_2025.md
- **PR:** #7

### Description
Idempotent seed scripts: the admin account (all environments) and the 2025 test dataset (dev only), so the UI can be built against realistic content.

### Acceptance Criteria
- [x] `db/seed/001_admin.sql`: Wiley Page / gwpage@gmail.com / admin, `auth_user_id` null (linked on first sign-in, A1). Safe for prod.
- [x] `db/seed/002_test_data_2025.sql`:
  - 2025 event settings
  - all 21 users with their country and RSVP
  - 20 messages
  - every like in SEED_DATA_2025.md
  - one country claim per user, dated at registration
- [x] The test-data script has a prominent **DEV ONLY** header.
- [x] Re-running either script creates no duplicates.

### Tests
- **Test file(s):** `tests/db/test_005_seed.sql`
- [x] Exactly 1 admin, with email gwpage@gmail.com.
- [x] 21 users: 18 attending, 2 not_attending, 1 no_response.
- [x] 20 messages, each timestamped on or after its author's registration date.
- [x] Like totals match the source: 49 overall, 7 on Owen's "Root…", 7 on Sam's "Can't wait…", 6 on Dave's "Pandemic…".
- [x] 21 country claims with `claimed_at` equal to the registration date.
- [x] 2025 settings: date 2025-02-15, title "Board Games".
- [x] Running both scripts twice leaves all counts unchanged.
- [x] Added: the test's copy of the expected data matches the source totals (`[expected]`), so a typo in the test can't hide a bad seed.
- [x] Added: every seeded person's name, role, country, RSVP and registration date. Fake people are active and have no Auth account, invitation or flag. The admin is unlinked, or linked to an Auth account with the same email.
- [x] Added: every message and like by content, the like count on each of the 20 messages, and 2025 as the current event year.
- [x] Added: every date shows unchanged in UTC and every mainland US time zone. Likes come after both the post and the liker's registration, and by 14 February.

### Tasks
- [x] Write SQL tests
- [x] Admin seed
- [x] 2025 test data seed

### Notes
- Depends on: 002.
- The claim trigger would stamp claims with `now()`. The seed must insert claims with historical dates and stop the trigger from double-inserting, e.g. insert users without a country first, or set `session_replication_role` inside the seed transaction.
- Fake users have no auth accounts and can't log in. The admin links on first Google sign-in.

- Approach for historical claim dates (ADR-011): insert each user *with* their country (the trigger creates the claim), then `update country_claims set claimed_at = …`. `session_replication_role` needs superuser, which the Supabase SQL Editor's `postgres` role is not. The seed runs as the table owner, so RLS doesn't get in the way.
- Seeded users have `invitation_id` null and `auth_user_id` null.
- As built (ADR-019):
  - **Add-only.** Seeds insert what's missing and never change or delete an existing row, so re-seeding a dev database that's in use is safe. It also won't undo hand changes.
    - The one exception: a seeded person who has never claimed a country gets their seed profile. That's how the admin profile that 001 creates bare gets Monopoly, attending and 2025-01-15 on dev.
  - `001_admin.sql` doesn't restore admin rights on a re-run. Lockout recovery is a one-line UPDATE in SETUP_SUPABASE.md Step 7.
  - **Claim dates.** Claims with `claimed_at = now()` are exactly the ones this transaction's trigger wrote, and they get the registration time.
  - **Times.** Registrations are at 12:00 UTC and posts at 18:00 UTC (Noor's 30 January post at 19:00, after Marcus's). A like comes an hour after the later of the post and the liker registering.
  - **Guards.** `002` refuses unless `001` has been applied, and refuses if any event after 2025 exists. It also checks that every name in its messages and likes is in its people list, so a typo can't silently drop a row.
  - `tests/db/run_local.sh` now applies the seeds twice. `test_005` checks only the 21 seeded people (by email) and what they own, so other dev accounts don't affect it. But it fails once a seeded person's data is changed on dev; run it right after seeding.
- Mutation check: 34/34 deliberate breaks of the seeds were caught. They covered every setting, person, message and like field; the claim dating; each step's duplicate guard; and the times of day.
  - Six more only show up when re-seeding a database already in use. A scratch scenario check caught all six:
    - a re-run overwriting hand-changed RSVP or name;
    - backdating a newer real claim;
    - 001 restoring admin rights;
    - either guard removed;
    - `pg_temp` helpers left behind.
  - The scenario also confirmed:
    - a case-variant email isn't duplicated;
    - a refused run changes nothing;
    - a re-run restores a deleted seed like and nothing else.
  - The first pass found that a restoring `001` hid a wrong initial role, which led to the add-only rule for 001.
- Existing tests pass with seed data loaded. Local: `tests/db/run_local.sh` PASS 4/4. `tests/run.sh` PASS 34/34.
- Dev acceptance (2026-11-16): the Boss applied both seeds in the dev SQL Editor and ran `test_002`–`test_005`. All passed, so the existing schema, RLS and storage tests also hold with seed data on dev.

---

## [ISSUE-006] Theme system (light / Game Night Mode)

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/006-theme-system`
- **Spec Reference:** COLORS.md (all); SPEC.md § Project Structure (`theme.js`)
- **PR:** #8

### Description
CSS color tokens for both themes, flash-free initial theme selection, and a persistent toggle.

### Acceptance Criteria
- [x] `public/css/styles.css` defines every COLORS.md token on `:root` (light) and `[data-theme="dark"]`. No hex colors appear outside the token blocks.
- [x] An inline `<head>` script applies the saved preference, otherwise the system preference, before first paint.
- [x] A header toggle switches theme and persists it. It shows a moon icon in light mode and a sun in dark mode, with an accessible label.
- [x] With no saved preference, live OS theme changes are followed.
- [x] A throwing `localStorage` (private mode) doesn't break the page.

### Tests
- **Test file(s):** `tests/js/test_006_theme.js`
- [x] `resolveTheme('dark', false)` → dark; `(null, true)` → dark; `(null, false)` → light; `('light', true)` → light.
- [x] `nextTheme` flips dark↔light, and `nextTheme(null)` → dark.
- [x] Every token in COLORS.md appears in `styles.css` with the identical hex for both themes (parse both files).
- [x] `styles.css` contains no hex colors outside the token blocks.
- [x] Toggling with a throwing `localStorage` still switches the theme.
- [x] Also covered:
  - an unrecognised saved value counts as no choice;
  - start-up applies the saved choice, otherwise the OS setting, otherwise light (no `matchMedia`);
  - the toggle saves the choice, and its icon, label and tooltip match the theme, with the icon `aria-hidden`;
  - live OS changes are followed until a choice is made, and ignored after a toggle even when saving failed;
  - storage failures log a warning on read and on save;
  - the inline `<head>` script, run against fakes, chooses the same theme as `resolveTheme()` and `initTheme()` in all 15 saved × OS cases;
  - `index.html` has the toggle as a hidden `type="button"` in a `<header>` outside `#app`.

### Tasks
- [x] Write tests
- [x] Tokens in `styles.css`
- [x] Inline head script and `public/js/theme.js`
- [x] Toggle button and icons

### Notes
- Depends on: 001.
- The inline script duplicates `resolveTheme` because it has to run before modules load. Comment both copies so they stay in sync.
- As built (ADR-020):
  - `data-theme` is always set, to `light` or `dark`. Each token block also sets `color-scheme`, so native controls match.
  - The toggle is in a new static `<header class="site-header">` in `index.html`, outside `#app`, so it's on the landing, loading and dashboard views. It ships `hidden`; `theme.js` draws the inline SVG icon and label, then reveals it. `app.js`'s `boot()` calls `initTheme()` first.
  - The choice is saved only when the toggle is clicked. There's no "back to automatic" option; clearing the `theme` key does that (README § Colours and themes).
  - COLORS.md got an "as built" pointer above its original sketch.
- Results: `tests/run.sh` PASS 54/54 (20 new). A mutation check broke the inline script, `index.html`, `styles.css` and `theme.js` 33 different ways, and every one failed the suite. Headless Chrome on the real page showed `data-theme` and the toggle (moon or sun, label) correct with the OS in light and in dark.

---

## [ISSUE-007] Supabase client & cookie session storage

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/007-supabase-client-session`
- **Spec Reference:** SPEC.md § Session Management, § Configuration, § Database & Auth
- **PR:** #9

### Description
A single Supabase client configured from `CONFIG`, whose session is stored in long-lived cookies so it survives browser restarts.

### Acceptance Criteria
- [x] `public/js/supabase.js` exports one client with `persistSession`, `autoRefreshToken`, `detectSessionInUrl`, and a custom cookie `storage` adapter.
- [x] Cookies are set with `Path=/; SameSite=Lax; Max-Age=31536000`, plus `Secure` on https.
- [x] Values over the per-cookie size limit are split across numbered chunk cookies and reassembled. Shrinking or removing a value clears stale chunks.
- [x] Missing or placeholder config shows a clear on-page error instead of a blank page. So does a secret key (`sb_secret_…`) pasted in by mistake.

### Tests
- **Test file(s):** `tests/js/test_007_cookie_storage.js`
- [x] `setItem`/`getItem` round-trip through an injectable fake cookie jar.
- [x] `getItem` of a missing key → `null`.
- [x] A 10 KB value is split into chunks that are each under the limit, and reassembles exactly.
- [x] Overwriting a 3-chunk value with a 1-chunk value leaves no stale chunks.
- [x] `removeItem` deletes all chunks.
- [x] Attributes include `Max-Age=31536000`, `SameSite=Lax`, `Path=/`, and `Secure` only on https.
- [x] Values containing `;`, `=`, spaces, and unicode round-trip.
- [x] `validateConfig` rejects a missing or placeholder URL or key, and a secret key (`sb_secret_…`).

### Tasks
- [x] Write tests
- [x] Cookie storage adapter with chunking
- [x] Client init and config validation
- [x] ADR: implicit auth flow and cookie storage (A11) → ADR-021

### Notes
- Depends on: 001, 032.
- The client is created from `CONFIG.SUPABASE_URL` and `CONFIG.SUPABASE_PUBLISHABLE_KEY` (ADR-014). supabase-js takes the publishable key in place of the legacy anon key with no other change.
- Use the **implicit** flow, not PKCE. PKCE breaks magic links opened in a different browser or a mail app's in-app browser, which is common on phones.
- Safari caps JS-set cookies at 7 days (A11). Document this in the file header.
- As built (ADR-021):
  - `public/js/supabase.js` exports `getSupabase()`, which creates the one client on first use and returns it after that. It also exports the testable parts: `createCookieStorage()`, `validateConfig()`, `createSupabaseClient()`, `SetupError` and `renderSetupError()`.
  - Cookies: values are percent-encoded, then split into chunks of at most 3000 characters, named `sb-<ref>-auth-token` or `….0`, `….1`, …. Every write is read back. If the browser refused a cookie, the partly written cookies are deleted, the session is kept in memory for the visit, and a warning is logged.
  - `validateConfig()` goes beyond the AC. It also rejects a URL that isn't `https://` (localhost may use `http://`), a legacy JWT key, any key not starting with `sb_publishable_`, and `sb_secret_` in *any* `CONFIG` field.
  - A missing supabase-js library (CDN blocked, or an integrity mismatch) is a setup error too.
  - `app.js`'s `boot()` starts the theme, then calls `getSupabase()`. On a `SetupError`, it shows "Board Game Olympics can't start" and the problems in `#app` (`role="alert"`, text only), logs them, and returns `null`. Any other error propagates.
  - `CONFIG` is read by name behind `typeof`, because `config.js`'s top-level `const` isn't a property of `window`. A test runs the module in an iframe that declares the globals exactly as the real scripts do.
  - README § Supabase client and sessions has a troubleshooting table, keyed on phrases from each message.
- Results: `tests/run.sh` PASS 85/85 (31 new). A mutation check broke `supabase.js`, `app.js` and the CSS 64 different ways, and every one failed the suite.
  - It first caught 63 of 64. The miss showed that the test didn't pin the "config.js didn't load" phrase that README's table relies on, so the test now checks that phrase.
  - Headless Chrome on the real page:
    - The dev config starts the client with no console output.
    - The placeholder config, a secret key, and a broken CDN integrity hash each show the right message, with the theme toggle still working.
    - The error box fits at 360 px and on desktop, in both themes.

---

## [ISSUE-008] Shared UI utilities

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/008-shared-utilities`
- **Spec Reference:** SPEC.md § Message Board (pagination), § Profile Rules (avatar), § Project Structure ("split it further")
- **PR:** #10

### Description
Helpers that the feed, message board, sidebar, and admin all need. Putting them in one early issue lets those issues proceed in parallel.

### Acceptance Criteria
- [x] `public/js/util.js` exports:
  - `escapeHtml`
  - `formatRelativeTime`
  - `formatEventDate`
  - `createInfiniteScroll` (IntersectionObserver batch loader)
  - keyset cursor helpers → `applyKeysetPage`, `keysetCursor`
  - `avatarUrl`
- [x] Spec deviation (new file) is noted in its header comment.

### Tests
- **Test file(s):** `tests/js/test_008_util.js`
- [x] `escapeHtml` escapes `& < > " '`.
- [x] `formatRelativeTime`: 30 s → "just now", 5 min → "5 minutes ago", 2 h → "2 hours ago", 1 day → "yesterday", over 7 days → a calendar date.
- [x] `formatEventDate('2025-02-15')` → "Saturday, February 15, 2025" in every timezone (avoids the date-only UTC off-by-one).
- [x] Infinite scroll:
  - loads the first batch, and the next when the sentinel becomes visible
  - stops when a batch is short
  - never runs two loads concurrently
  - surfaces errors with a retry
- [x] `avatarUrl` returns the default avatar for a null flag and the flag URL otherwise.

### Tasks
- [x] Write tests
- [x] Implement `public/js/util.js`
- [x] ADR: dates, keyset pagination, infinite scroll → ADR-022

### Notes
- Depends on: 001.
- As built (ADR-022, README § Shared UI helpers):
  - Beyond the AC:
    - `formatFullTimestamp`, for the "full date on hover" that ISSUE-016 needs.
    - `DEFAULT_BATCH_SIZE` (20), `INFINITE_SCROLL_TEXT` and `DEFAULT_AVATAR_URL`.
  - **Dates.** Formatting is always `en-US`.
    - The event date is built and formatted in UTC, so no time zone is involved.
    - Timestamps show in the viewer's zone. Text that isn't ISO 8601 with a "T" and an offset is rejected, because browsers parse other formats differently. A date-only value gets an error pointing to `formatEventDate`.
  - **Relative time** counts calendar days: something from 11 pm two nights ago is "2 days ago", even after only 30 hours. Under 24 hours it's always hours, even across midnight. A future time (the viewer's clock is behind) reads "just now". From 7 days back it shows "Feb 8", with the year added if it differs.
  - **"Every timezone":** `tests/run.sh` now runs the whole suite three times: in the machine's zone, at UTC+14 and at UTC−12. A test fails if Chrome isn't in the zone requested.
  - **Keyset helpers.** `applyKeysetPage(query, { after, timeColumn, limit })` orders by time desc, then id desc, and filters on `or=(t.lt."T",and(t.eq."T",id.lt."ID"))`.
    - The cursor keeps the time string exactly as PostgREST sent it, microseconds included.
    - The time and id are checked before being spliced into the filter.
  - **Infinite scroll.** One sentinel element both triggers loading and shows the status: loading, error with Try again, or empty/end text. It gets the `scroll-status` class and `data-state`.
    - After every batch the sentinel is re-observed, so a screen the batch didn't fill keeps loading.
    - Errors stop automatic loading until Try again.
    - `destroy()` drops a batch still in flight.
  - **`avatarUrl`** accepts only `https://` URLs (the DB's own rule) and logs anything else. The default avatar URL is resolved from `util.js`'s location, so it works at `/`, `/public/` and in tests.
- Results:
  - `tests/run.sh`: PASS 141/141 (56 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. Five back-to-back runs (15 suite runs) were all green, including the test that uses a real IntersectionObserver.
  - Mutation check: 71 different breaks to `util.js`, the CSS and `run.sh`, all of which failed the suite.
    - Building the event date at local midnight failed **only** at UTC+14. Formatting it in the local zone failed only in the two western zones. One time zone wouldn't have caught both.
  - Checked outside the suite:
    - The pinned supabase-js 2.118.0 builder turns `applyKeysetPage` into `order=created_at.desc,id.desc&limit=20&or=(…)`, with `+` encoded.
    - Dev PostgREST parses that filter. A signed-out request reaches the permission check, while a malformed control gets `PGRST100`.
    - Postgres 17's JSON timestamps match the accepted format.
    - Safari's engine (JavaScriptCore) parses microsecond timestamps.
    - The status box was checked in both themes at 360 px.

---

## [ISSUE-009] App shell, hash router & auth-state views

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/009-app-shell-router`
- **Spec Reference:** SPEC.md § Home Page (Single URL, Two Views), § Page Structure, § Session Management (logout)
- **PR:** #11

### Description
`app.js` resolves auth state, then routes to the right view. It also renders the authenticated layout: header, nav, theme toggle, logout, sidebar slot, and main content.

### Acceptance Criteria
- [x] Routes: `#/` (home), `#/rules`, `#/profile`, `#/admin`. Unknown routes go to `#/`.
- [x] Logged out → landing view on every route. Signed in without a profile → registration or not-invited view. A non-admin on `#/admin` → home.
- [x] Auth callback fragments (`#access_token=…`, `#error=…`) are consumed by Supabase **before** routing and are never treated as routes.
- [x] A loading state shows while the session resolves, so logged-in users never see a flash of the landing page.
- [x] Logout is available on every authenticated page.

### Tests
- **Test file(s):** `tests/js/test_009_router.js`
- [x] `resolveView` matrix:
  - logged out × every route → landing
  - no profile → registration or not-invited
  - member `#/admin` → home
  - admin `#/admin` → admin
  - `#/nope` and an empty hash → home
- [x] Hashes starting `#access_token`, `#refresh_token`, `#error` are identified as auth callbacks.
- [x] Nav marks the active route.

### Tasks
- [x] Write tests
- [x] Router and view resolver
- [x] Layout markup and nav
- [x] ADR: hash routing (A8) → ADR-023

### Notes
- Depends on: 007.
- Client route guards are UX only. RLS (003) is the real enforcement; say so in a comment.
- From ISSUE-006 (ADR-020): the header already exists as static markup in `index.html`: `<header class="site-header">`, outside `#app`, holding the theme toggle. Add the logo, nav and logout to it. Don't render a second header or toggle.
- From ISSUE-007 (ADR-021): `boot()` already starts the theme, then calls `getSupabase()`. It returns the client, or `null` once a setup error is showing. Route only after `await client.auth.getSession()`, which waits for supabase-js to consume an `#access_token` / `#error` fragment (`detectSessionInUrl`).

- As built (ADR-023, README § App shell and routing):
  - **`public/js/router.js`** (new; the spec deviation is noted in its header) holds the pure part: `parseRoute`, `isAuthCallback`, `readAuthCallbackError`, `resolveView` and `navLinks`. **`app.js`** keeps `boot()` unchanged and adds `startApp()`, `loadAccount()`, `loadMembership()` and `renderNav()`.
  - **Routes** match exactly, with a trailing slash allowed. `#/admin/<panel>` is accepted for ISSUE-020. Unknown routes show home and the address bar is corrected to `#/` with `replaceState`. So is `#/admin` for a non-admin. Known routes stay in the address bar for non-members.
  - **Auth callbacks:** nothing reads or changes the URL until `getSession()` has returned. After that, a leftover `#error=…` is removed and kept as `callbackError` for ISSUE-011. A leftover `#access_token=…` (refused by Supabase) is removed with a warning that never includes the token. The trailing `#` supabase-js leaves is tidied away. The query string is always kept.
  - **Membership until ISSUE-012:** `current_member_id()`, then that profile's `id, name, role`. No id means "not invited". A failed call means "unavailable", with Try again.
  - Beyond the AC:
    - an "unavailable" view when Supabase can't be reached, including when an expired session can't be renewed offline (`AuthRetryableFetchError`), so a member isn't shown the landing page;
    - the Admin nav link for the admin only;
    - `<title>` per page, and focus moved to the page heading after navigation;
    - Log out signs out of **this browser only** (`scope: 'local'`), then reads the session again;
    - reloads on `SIGNED_OUT`, or on `SIGNED_IN` for a different person, with stale loads dropped.
  - Views other than loading, not invited and unavailable are placeholders naming their issue. The member layout (sidebar slot, then page) is built once per sign-in.
  - CSS: header wraps the nav onto its own row on phones and drops the logo text below 26rem; buttons are outlined, because no filled-button text colour reaches 4.5:1 in the dark theme.
- Results:
  - `tests/run.sh`: PASS 204/204 (63 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. Five back-to-back runs (15 suite runs) were all green.
  - Mutation check: 85 deliberate breaks to `router.js`, `app.js`, `index.html` and the CSS. The first run caught 84. The miss was an empty admin sub-route segment (`#/admin//users`); that case is now tested and all 85 are caught.
  - Checked outside the suite:
    - In headless Chrome with the dev config, signed out, the real page shows the landing view with no console output, at `/public/` and at `#/rules`. Nothing is fetched until someone signs in.
    - `#error=access_denied&error_code=otp_expired&…` ends at `/public/` on the landing view, with the warning logged.
    - A fake `#access_token` is refused by dev Supabase. The URL then ends at `/public/?invite=abc` (query kept) on the landing view.
    - Every state was checked at 360 px and on desktop, in both themes.

---

## [ISSUE-010] Public landing page

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/010-landing-page`
- **Spec Reference:** SPEC.md § Logged-Out View (Public Landing Page); CONTENT_CHECKLIST.md § Landing Page, § Meta / SEO
- **PR:** #12

### Description
The public advertisement for the event: same URL as the dashboard, shown when logged out.

### Acceptance Criteria
- [x] Shows logo, event name, tagline, date, location, description, and a login/register button.
- [x] The date comes from `get_public_event_info()`. Shows "Date TBA" if it's missing or the call fails.
- [x] Makes no queries beyond that RPC.
- [x] `<title>`, meta description, Open Graph and Twitter card tags, favicon, and apple-touch-icon are present.
- [x] Copy sits in clearly marked placeholders until CONTENT_CHECKLIST copy is delivered.

### Tests
- **Test file(s):** `tests/js/test_010_landing.js`
- [x] Renders the date from the RPC result; shows "Date TBA" on null or error.
- [x] Uses only `get_public_event_info` (a fake client records every call).
- [x] `public/index.html` head contains `title`, `meta description`, `og:title`, `og:description`, `og:image`, `og:url`.
- [x] The login button opens the login options.

### Tasks
- [x] Write tests
- [x] Landing markup and styles
- [x] Meta and OG tags
- [x] ADR: placeholders, link previews, images → ADR-024

### Notes
- Depends on: 003 (RPC), 009.
- From ISSUE-003: `get_public_event_info()` returns `[]` or `[{year, event_date}]`. Use `supabase.rpc('get_public_event_info').maybeSingle()`. It is the only thing `anon` can call (ADR-016).
- From ISSUE-009 (ADR-023, README § App shell and routing):
  - Replace the `VIEW.LANDING` placeholder in `app.js`'s `VIEWS` table with your render function. It gets `{ doc, account, route, retry }` and must return one element with `data-view="landing"`, which test_009 looks for.
  - The landing view shows on every route while logged out, and the hash is left alone. Don't add a header, logo or theme toggle: they're in `index.html`'s static header.
  - Show the date with `formatEventDate()` (ISSUE-008).
- As built (ADR-024, README § Placeholder content):
  - **`public/js/landing.js`** (new; the spec deviation is noted in its header) renders the logo, event name, tagline, date, location, description and "Log in or register". `app.js`'s `VIEWS` uses it, and now passes `client` in every view's context.
  - **Date:** `rpc('get_public_event_info').maybeSingle()`, formatted with `formatEventDate` in a `<time datetime>`. No row or no date gives "Date TBA" quietly. An error or a malformed date gives "Date TBA" and is logged. The line reads "Checking the date…" with `aria-busy` until the call answers.
  - **Placeholders:** `LANDING_COPY` flags tagline, location and description as placeholders. They show as "[Placeholder: …]" and carry `data-placeholder`, as do the placeholder meta tags.
  - **`index.html` head:**
    - the description, `og:type`, `og:site_name`, `og:title`, `og:description`, `og:url`, `og:image` with width, height and alt text, and `twitter:card` = `summary_large_image`;
    - `og:url` and `og:image` are absolute URLs on the production site, `https://boardgameolympics.net/`;
    - `<title>` must equal `SITE_NAME` (tested).
  - **Images:**
    - `logo-landing.png` is `logo.png` resized to 960 × 640: 303 KB instead of 2.4 MB, with transparency kept. CSS crops the empty bottom third.
    - `og-image.png` is a 1200 × 630 placeholder rendered with headless Chrome.
    - The README has the commands to regenerate both.
  - **Login:** a disclosure button (`aria-expanded`, `aria-controls`) opening `#login-options`, which holds an ISSUE-011 placeholder. It's the site's one filled button: large bold text, which meets WCAG's large-text contrast in both themes.
  - `createElement` moved from `app.js` to `util.js`, with tests in test_008.
- Results:
  - `tests/run.sh`: PASS 228/228 (24 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. Five back-to-back runs (15 suite runs) were all green.
  - Mutation check: 56 deliberate breaks to `landing.js`, `app.js`, `util.js`, `index.html` and the CSS. All 56 were caught.
    - While planning them, I found that "no event yet" would still have passed if it went through the error path. Those tests now require that nothing is logged.
  - Checked outside the suite:
    - In headless Chrome, the real page on dev shows "Saturday, February 15, 2025" from dev's `get_public_event_info`. Signed out, that call (a CORS preflight, then the POST) is the only Supabase traffic.
    - Six direct loads gave identical renders with no console output.
    - It was checked at 360 px and on desktop, in both themes, with the login panel open and closed.

---

## [ISSUE-011] Authentication — SSO, magic link, logout

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/011-authentication`
- **Spec Reference:** SPEC.md § Authentication, § Session Management; SETUP_SUPABASE.md Step 4
- **PR:** #13

### Description
Login UI and flows for Google, Facebook, and email magic link, plus logout. Invite tokens survive the round-trip to the auth provider.

### Acceptance Criteria
- [x] Login options: Google, Facebook, email magic link.
- [x] The magic link sets `shouldCreateUser: true` **only** when an invite token is present. The redirect URL carries the token.
- [x] The OAuth redirect URL also carries the invite token.
- [x] Friendly messages for: invalid email, link sent, expired/invalid link, rate-limited, provider error.
- [x] Logout signs out, clears all session cookies, and returns to the landing page.
- [x] Dashboard steps (providers, Site URL, redirect URLs, magic-link template) are verified against SETUP_SUPABASE.md and corrected where wrong.

### Tests
- **Test file(s):** `tests/js/test_011_auth.js`
- [x] `buildRedirectUrl(origin, token)` includes `?invite=token`; without a token it's the bare origin.
- [x] The magic-link call passes `shouldCreateUser: false` without a token and `true` with one.
- [x] Invalid emails are rejected before Supabase is called.
- [x] `mapAuthError` maps `otp_expired`, `over_email_send_rate_limit`, and `access_denied` to friendly text; unknown codes → generic text.
- [x] Logout calls `signOut` and leaves no `sb-` cookies.
- [x] Manual (documented checklist): Google and Facebook round-trips on dev. The checklist is `tests/manual/test_011_sign_in.md`. The Boss ran it on dev and it passed (2026-12-05). Facebook is still off in dev, so its row could only be "Facebook not enabled"; ISSUE-030 checks Facebook before launch.

### Tasks
- [x] Write tests
- [x] `public/js/auth.js` flows
- [x] Login UI
- [x] Doc corrections
- [x] ADR: sign-in, the invite token, error text → ADR-025

### Notes
- Depends on: 009.
- Uninvited OAuth sign-ins create an `auth.users` row with no profile, so no access. This is harmless; cleanup is optional.
- Seeded and admin-created users have no auth account yet. Their first sign-in must be Google/Facebook or come through an invite link.
- Facebook apps must be switched to Live mode for non-developer users, and app review may apply.
- From ISSUE-007 (ADR-021): `signOut()` calls the storage's `removeItem()`, which deletes every `sb-…-auth-token` chunk. To test logout without the network, pass `createSupabaseClient()` a fake library, plus a `createCookieStorage({ cookieJar })` built on a fake jar (see `tests/js/test_007_cookie_storage.js`).
- From ISSUE-009 (ADR-023):
  - Logout is already wired: `#logout-button` calls `signOut({ scope: 'local' })` (this browser only), clears the hash, then reads the session again. test_009 covers the button. Add the "no `sb-` cookies left" check here, and move the handler into `auth.js` if it grows.
  - A failed sign-in comes back as `#error=…&error_code=…&error_description=…`. supabase-js leaves it in the URL. `startApp()` removes it and keeps it as `callbackError` (`{ error, code, description }`). To show the friendly message, add `callbackError` to the context `show()` passes to views, and map `code` with `mapAuthError`.
  - Build redirect URLs from `location.origin + location.pathname`, so they work at `/public/` locally. The router keeps `?invite=` through every URL rewrite.
- From ISSUE-010 (ADR-024):
  - The landing page's "Log in or register" button (`.landing-login-button`) opens `#login-options` in `landing.js`. Replace `renderLoginOptions(doc)` there with the real options from `auth.js`.
  - For a failed sign-in, render the `callbackError` message on the landing page and open the panel, so the visitor can try again straight away.

- As built (ADR-025, README § Signing in):
  - **`public/js/auth.js`** holds the flows and the login panel:
    - `parseInviteToken`, `siteBaseUrl`, `buildRedirectUrl`;
    - `validateEmail`, `mapAuthError`, `describeAuthError`, `callbackErrorMessage`;
    - `sendMagicLink`, `startOAuthSignIn`, `logOut`;
    - `renderLoginOptions`.
  - `landing.js` puts the panel in its disclosure, which starts open after a failed sign-in. `app.js` passes the landing page `callbackError` (once), `inviteToken` and `baseUrl`, and its Log out button calls `logOut()`.
  - **Redirect URL**: the page's origin and path, plus `?invite=<token>` for a well-formed token (64 lowercase hex), and nothing else. The same URL is used for the magic link and OAuth.
  - **`shouldCreateUser: true` only with a token.** Without one, dev answers an unknown address with `otp_disabled`, shown as "There's no account for that email address yet…".
  - **Messages**: eleven fixed texts (`AUTH_MESSAGE`), chosen by Supabase error code. A bare 429 counts as rate-limited, and a network failure gets its own text. A callback's `error_code` beats `error`. The `error_description` from the URL is never shown.
  - **The form** checks the address itself (`novalidate`): the message sits under the field, with `aria-invalid` and `aria-describedby`, and focus moves to the field. "Sending…" disables the button while the request is out. The feedback line is `role="status"`; a failed sign-in from the URL is `role="alert"` and goes away when the visitor tries again.
  - **OAuth** uses supabase-js's own redirect. `skipBrowserRedirect` would make Supabase answer with JSON.
  - **Logout** moved into `auth.js`, unchanged: `signOut({ scope: 'local' })`, then the session is read again.
  - **Styles**: outlined buttons. Errors and confirmations use the primary text colour with a red or green bar, because neither red nor green text reaches 4.5:1 in both themes. The field border is `--text-muted`, so the box is visible.
  - **Docs**:
    - SETUP_SUPABASE.md Step 4 was rewritten. It covers keeping sign-ups on; dev and prod Site URL and redirect URLs (`http://localhost:8000/**`; the old guide said `localhost:3000`); templates linking with `{{ .ConfirmationURL }}`; the built-in email's limits and SMTP's new menu location; Google's consent screen **In production**; Facebook's `email` permission, privacy policy and Live mode; and what a switched-off provider looks like.
    - CONTENT_CHECKLIST.md gains § Legal Pages and a note that the magic-link copy goes in both templates.
    - New: `tests/manual/test_011_sign_in.md`.
- Results:
  - `tests/run.sh`: PASS 272/272 (44 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12.
  - Mutation check: 56 deliberate breaks to `auth.js`, `landing.js` and `app.js`. The first run caught 54. The two misses (trying again kept the stale sign-in error; a second submit while sending wasn't ignored) are now tested, and all 56 are caught. The CSS was checked by eye, not by mutation.
  - Checked outside the suite:
    - Our `auth.js` ran against the real supabase-js 2.118.0 bundle (hash matching `index.html`) with a fake network. `create_user` was `true` only with a token, and `redirect_to` carried `?invite=<token>`. Logout called `/logout?scope=local` and left no `sb-` cookies in `document.cookie`. Real `otp_disabled`, 429, `email_address_not_authorized`, network and 502 responses each gave the intended message.
    - Dev's `/auth/v1/settings`: email and Google on, Facebook off, sign-ups allowed. Dev's `/authorize?provider=facebook` returns a bare 400 JSON page; Google redirects to Google.
    - The real page against dev, in headless Chrome: the expired-link return (`#error=…&error_code=otp_expired`) opens the panel with its message. The panel was checked at 360 px (in a 360 px frame) and on desktop, in both themes, including the field error and "Check your email" states.
  - **Dev acceptance: done.** The Boss ran `tests/manual/test_011_sign_in.md` on dev and it passed (confirmed 2026-12-05, before PR #13 merged). Dev's `/auth/v1/settings` that day showed email and Google on, Facebook off. So the Facebook round trip is still unchecked: ISSUE-030 switches it on, or removes it from `LOGIN_PROVIDERS`, before launch.

---

## [ISSUE-012] Invitation acceptance & first-time registration

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-05: `005_membership.sql` applied, `test_012_claim_membership.sql` passes on dev, and the Boss ran the manual checklist)
- **Branch:** `issue/012-invite-acceptance-registration`
- **Spec Reference:** SPEC.md § Invitation-Only Access, § RSVP Flow, § Required Fields
- **PR:** #24

### Description
Turn a signed-in auth user into a member, or reject them. This is where invitation-only access is actually enforced.

### Acceptance Criteria
- [x] `?invite=TOKEN` is captured on landing and survives login.
- [x] After every sign-in, the client calls the `claim_membership(invite_token)` RPC (`SECURITY DEFINER`). It tries, in order:
  1. Return the existing linked profile.
  2. Link an unlinked active profile with a matching email (seeded or admin-created).
  3. Create a profile from a pending email invitation matching the email.
  4. Create a profile from a valid link token.
  5. Otherwise return `not_invited`.
- [x] Acceptance sets `accepted_at`, increments `use_count` (status becomes `accepted` when uses run out), and sets `users.invitation_id`.
- [x] First-time users see a registration form:
  - name, prefilled from the provider
  - RSVP attending / not attending
  - optional country
- [x] Not-invited and deactivated users see a clear message and are signed out. *As built:* the message has a **Log out** button, as the Notes below asked, rather than signing them out by itself, so the message stays readable (ADR-031).

### Tests
- **Test file(s):** `tests/db/test_012_claim_membership.sql`, `tests/js/test_012_registration.js`, `tests/manual/test_012_registration.md`; `tests/db/test_002_schema.sql` and `tests/js/test_009_router.js` updated
- [x] SQL: A valid link token creates a profile and accepts the invitation.
- [x] SQL: A one-time token used by a second person is rejected.
- [x] SQL: A revoked token is rejected, and so is a prior-year pending token.
- [x] SQL: An email invitation is matched case-insensitively without a token.
- [x] SQL: A seeded profile is linked on first sign-in by email, not duplicated.
- [x] SQL: Repeat calls are idempotent.
- [x] SQL: No invitation and no profile → `not_invited`, nothing created.
- [x] SQL: A deactivated profile is not linked → `deactivated`.
- [x] SQL, added: a two-use link takes two people, then stops; an email invitation's token does nothing for another address; a seeded profile wins over a token, which stays unused; a deactivated profile wins over a pending invitation to its address; a profile linked to another account is never handed over; an unconfirmed address, or none, gets `not_invited`; names from the provider fall back and are cut to 100; signed-out and malformed callers get 42501; both RPCs are `SECURITY DEFINER` with an empty `search_path`, callable by `authenticated` only, and the claim returns only its five columns.
- [x] SQL, added: `complete_registration` saves trimmed values and stamps `registered_at`, logs a country claim, refuses `no_response` and other RSVPs (22023) and a blank name or long country (23514), and refuses non-members (42501). Members can't read or write `registered_at`; `admin_list_users()` shows it.
- [x] JS: `parseInviteToken` reads the token from the query string and rejects malformed tokens.
- [x] JS: The token is persisted through login and cleared after a successful claim.
- [x] JS: Registration validation: name required (trimmed, ≤100); RSVP ∈ {attending, not_attending}.
- [x] JS: The claim result picks the view: created → registration, linked → home, not_invited → not-invited screen.
- [x] JS, added: the saved token lasts a day and rejects anything malformed; blocked storage never throws; the token leaves the address bar after a successful claim; the form shows field errors, saves through `complete_registration`, survives a failed save and ignores a double submit; the not-invited view's Log out; the landing page opens its login options for an invited visitor; a new guest goes from the form to the dashboard.
- [x] Manual (Boss, on dev, passed 2026-12-05): `tests/manual/test_012_registration.md`.

### Tasks
- [x] Write SQL and JS tests
- [x] `claim_membership` RPC (migration `005_membership.sql`), plus `complete_registration` and `users.registered_at` (approved by the Boss on 2026-12-05)
- [x] Registration and not-invited views (`registration.js`, `app.js`); invited note on the landing page
- [x] ADR: membership gating model → ADR-031
- [x] Docs: README § Joining, SPEC § Data Model, SETUP_SUPABASE.md Step 4 (Confirm email is a security setting) and Step 6
- [x] Apply `005_membership.sql` to dev, run `test_012_claim_membership.sql` there, and run the manual checklist (Boss)

### Notes
- Depends on: 003, 011.

- **As built (2026-12-05), ADR-031:**
  - **`users.registered_at`.** As first written, the profile was created at sign-in and the form shown once, so a reload before sending it skipped the form for good. The Boss chose to track it. It's null only for a profile `claim_membership` created whose owner hasn't sent the form; it defaults to `now()`, so seeded and admin-created profiles count as registered, and existing rows were backfilled from `created_at` once. `complete_registration(name, rsvp, country)` sends the form and stamps it.
  - **What the claim returns:** one row, `(outcome, id, name, role, registered)`. `outcome` is `existing`, `linked`, `created`, `not_invited` or `deactivated`. `app.js` turns it into `MEMBER` (registered), `NEEDS_REGISTRATION` (not yet), `NOT_INVITED` or `DEACTIVATED`.
  - **Decisions beyond the issue text:** steps 2–4 require a confirmed address; a deactivated profile wins over any invitation; an email invitation's token works only for its own address (step 4 accepts `type = 'link'` only); a profile linked to another account is never handed over; refusals carry no profile details; invitations are locked while used, and claims per account are serialized.
  - **The token is kept** in localStorage for at most a day (shared computers), forgotten after a successful claim, and removed from the address bar then too, so a copied address can't pass a multi-use link on. After a refused claim it stays, and the not-invited message says the link is what failed.
  - **Every `startApp()` in the tests passes `storage: null`** (or a fake), so the test page's own localStorage can't leak a token between tests or from a developer's local visits.
  - The not-invited view keeps the session until the visitor logs out. RLS gives it nothing, and a reload after the host invites them lets them in.
- **Changes for other issues:**
  - 014: `validateRegistration` in `registration.js` has the same rules as the profile form (name ≤100 code points, country ≤100, blank → `null`); reuse it or share the limits. A member can set their RSVP back to `no_response` on the profile page; registration can't. Don't touch `registered_at`.
  - 021: "registered" for the non-responders list (A13) can be `registered_at is not null`, read through `admin_list_users()`.
  - 023: an email invitation's link signs the guest in as that address, and step 3 matches it with no token. Skip addresses that already have a profile, as planned: `claim_membership` would link them by address anyway, and a deactivated one would get `deactivated`.
  - 024: "registered date" is `registered_at`. `admin_create_user` can leave the default (`now()`), so the person goes straight to the dashboard on first sign-in. Reactivation is the only way back for a removed person: a new invitation to their address gets `deactivated`.
  - 028: reset RSVPs, not `registered_at`. Returning guests then don't see the form again; they change their RSVP on the profile page. The "prior-year pending token is rejected by `claim_membership`" test is already in test_012; 028 only needs to check it after a real reset.
  - 033: the membership check is now `claim_membership`. Keep the 401 + 42501 check on that call; `loadMembership` throws the PostgREST error unchanged, so its `status` needs passing along.

- Tokens are exactly 64 lowercase hex characters (`^[0-9a-f]{64}$`, enforced by a DB check; ADR-009). `parseInviteToken` should accept exactly that.
- Match emails with `lower(email) = lower(<auth email>)`. The unique index is on `lower(email)`.
- From ISSUE-003: `authenticated` has no INSERT on `users`, and can't write `auth_user_id`, `invitation_id` or `invitations.use_count`. So `claim_membership` must be `SECURITY DEFINER` with `set search_path = ''`, and EXECUTE granted to `authenticated` only. Copy the revoke/grant pattern at the end of `002_rls.sql`. Raise `42501` for refusals so they match the RLS errors.
- From ISSUE-009 (ADR-023):
  - Replace `loadMembership()` in `app.js` with the claim. Keep its contract: `(client, session) → { state, profile }`, where `state` is `ACCOUNT.MEMBER`, `NEEDS_REGISTRATION`, `NOT_INVITED` or `DEACTIVATED` (from `router.js`), and `profile` has at least `id, name, role`. Throw on a failed call: that shows "Can't reach" with Try again, never "not invited". The router already maps each state to its view (test_009).
  - The not-invited view exists: `data-view="not_invited"`, with `data-reason` set to the state. Add the sign-out to it.
  - Replace the `VIEW.REGISTRATION` placeholder. After the form saves, call `retry()` from the view context to reload the account, which then shows the dashboard.
  - `?invite=TOKEN` is in the query string, which the router never touches. The hash is cleared on logout.
- From ISSUE-010: a visitor arriving with `?invite=` sees the landing page like anyone else. Consider opening the login panel automatically and saying they've been invited (`landing.js`'s `renderLogin`).
- From ISSUE-011 (ADR-025):
  - `parseInviteToken(search)` already exists in `auth.js`, accepting exactly `^[0-9a-f]{64}$`, and is tested in test_011. Build on it rather than writing a second one. ISSUE-012 adds the persistence through login and the clearing after a claim.
  - Every sign-in already returns to `<page>?invite=<token>` when the visitor arrived with a token. But if a project's redirect URLs are wrong, Supabase falls back to the Site URL and drops the token. The persisted copy covers that.
  - The landing page gets `inviteToken` in its view context. `renderLoginOptions({ …, inviteToken })` carries it into both sign-in calls.
  - Log out is `logOut(client)` from `auth.js`; the header button already uses it. The not-invited view's sign-out can call it too, then `retry()`.
  - Magic-link sign-ups without a token are refused by Supabase (`otp_disabled`). So a seeded or admin-created guest's first sign-in is by Google or Facebook, or through an invite link.

---

## [ISSUE-013] Sidebar — event date & yearly theme

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/013-sidebar-theme`
- **Spec Reference:** SPEC.md § Sidebar — Yearly Theme, § Responsive Design
- **PR:** #16

### Description
A sidebar on every authenticated page with the event date (prominent), theme title, and description.

### Acceptance Criteria
- [x] Shows date, title, and description for the current event year on every authenticated page.
- [x] Collapses to a top banner or expandable section on small screens.
- [x] Re-fetched on each page load (A9). Shows an empty state if no settings exist.

### Tests
- **Test file(s):** `tests/js/test_013_sidebar.js`
- [x] Renders date, title, and description.
- [x] Escapes HTML in title and description.
- [x] Shows the empty state when there are no settings.
- [x] Preserves line breaks in the description.
- [x] The collapse toggle flips `aria-expanded`.

### Tasks
- [x] Write tests
- [x] Sidebar render and fetch
- [x] Responsive collapse

### Notes
- Depends on: 003, 008, 009.
- From ISSUE-003: members can read every `event_settings` row. Fetch the current one with `select('event_date,theme_title,theme_desc').order('year', {ascending: false}).limit(1).maybeSingle()`.
- From ISSUE-008 (ADR-022): show the date with `formatEventDate(settings.event_date)`, which gives "Saturday, February 15, 2025" in every time zone. Never use `new Date(event_date)`, which is the day before in the Americas. Escape title and description with `escapeHtml`, or set `textContent`.
- From ISSUE-009 (ADR-023): the sidebar is `<aside id="sidebar" class="sidebar" aria-label="This year's event">`, built in `showInMemberLayout()` in `app.js`; replace its placeholder there. The layout is built once per sign-in and kept while the member moves between pages, so a fetch started there runs once per page load (A9). On narrow screens it already sits above the page (`.member-layout`); add the collapse.
- As built (ADR-027):
  - `public/js/sidebar.js` exports `renderSidebar({ doc, client })` and `SIDEBAR_TEXT`. `showInMemberLayout()` in `app.js` now takes the client too.
  - On phones the date and title always show, and "About this year's theme" opens the description. With no description there's no button.
  - `test_009`'s fake client gained `order`, `limit` and an empty `event_settings` answer. Its checks are unchanged.
- For ISSUE-025: a saved change shows on the next page load. To show it to the admin at once, replace `#sidebar` with a new `renderSidebar()`.
- Results: `tests/run.sh` PASS 240/240 (12 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. 13 deliberate breaks to `sidebar.js`, `styles.css` and `app.js` were all caught. Checked by eye at 360 px and on desktop against a fake client; not checked signed in on dev.

---

## [ISSUE-014] Profile page — name, country, RSVP

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss ran `tests/manual/test_014_profile.md` on dev; no migration needed)
- **Branch:** `issue/014-profile-page`
- **Spec Reference:** SPEC.md § User Registration & Profile, § RSVP Flow, § Page Structure (Profile)
- **PR:** #27

### Description
`#/profile`: view and edit your name, country, and RSVP. Flag upload is added in ISSUE-015.

### Acceptance Criteria
- [x] Shows name, email (read-only), country, flag slot, and RSVP.
- [x] Edit name, country (free text, ≤100, blank allowed), and RSVP (attending / not attending).
- [x] Saving a country change produces a feed claim through the trigger.
- [x] Success and error feedback; form values are kept on error.

### Tests
- **Test file(s):** `tests/js/test_014_profile.js`, `tests/manual/test_014_profile.md`; the database side is already in `tests/db/test_003_rls.sql` [profiles-write]
- [x] `validateProfile`:
  - blank name rejected
  - 101-character country rejected
  - country trimmed; blank → `null`
  - invalid RSVP rejected
- [x] `buildProfileUpdate` includes only changed fields and never `role`, `email`, or `is_active`.
- [x] Save success shows a confirmation; an error shows a message and keeps the inputs.
- [x] Added: name length counted in code points; validateProfile agrees with validateRegistration on every sample name and country; a field left out is never sent as null; loadProfile and saveProfile send listed columns for the member's own row, and treat "no row" as a failure; loading, load failure with Try again, the email shown from the session as text, the flag slot, "no response" shown as neither chosen and kept on save, "nothing to save" sends nothing, the next save compares with the last saved row, typing clears the confirmation, a double submit is ignored, `account.profile.name` follows a rename, and #/profile through `startApp`.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_014_profile.md`.

### Tasks
- [x] Write tests
- [x] `public/js/profile.js` view and save
- [x] Run the manual checklist on dev (Boss)

### Notes
- Depends on: 012.
- From ISSUE-009 (ADR-023): replace the `VIEW.PROFILE` placeholder in `app.js`'s `VIEWS`. `account.profile` holds only `id, name, role`; select the other columns you need. After saving a name change, call `retry()` from the view context if the header or other views should pick it up.
- From ISSUE-003 (ADR-015): `users.email` can't be read through the API, not even your own. Show the email from the Auth session (`session.user.email`). Reads of `users` must list columns (`id,name,country,flag_url,rsvp,role,created_at`), because `select=*` is refused. Updates may send only `name`, `country`, `flag_url` and `rsvp`; any other column is refused.

- **As built (2026-12-05), ADR-032:**
  - `public/js/profile.js` exports `renderProfile`, `validateProfile`, `buildProfileUpdate`, `loadProfile`, `saveProfile`, `PROFILE_COLUMNS` and `PROFILE_MESSAGE`. `app.js`'s `VIEWS` uses `renderProfile`; `memberPage()` stays for the Admin placeholder.
  - **Shared rules:** `registration.js` now exports `validateName`, `validateCountry`, `fieldError` and `showFieldErrors`, and `validateRegistration` uses them. Its behaviour and test_012 are unchanged.
  - **Saving:** only the changed fields among `name`, `country` and `rsvp`, through `update(…).eq('id', …).select(PROFILE_COLUMNS).maybeSingle()`. No row back (RLS) is a failure. Nothing changed sends nothing ("Nothing to save"). The saved row becomes the baseline for the next save.
  - **Feedback** (`role="status"`): "Saved.", or "Saved. Your country claim is on the activity feed." when a new non-blank country was sent; "Couldn't save your changes…" keeps what was typed. Typing clears it.
  - **Decisions beyond the issue text:** RSVP is yes or no only; "no response" shows as neither chosen with "You haven't said yet" and is kept when other fields are saved. ISSUE-012's note suggested allowing a return to "no response"; the issue's "attending / not attending" won, and the Boss confirmed it on 2026-12-06 ("maybes don't get seats"; ADR-032). After a save, `account.profile.name` is updated in place instead of calling `retry()`, because nothing outside the form shows the name and a reload would wipe the confirmation. The email is plain text with "Only the host can see it".
  - The flag slot shows `avatarUrl(flag_url)` and a "[Placeholder: uploading a flag, built in ISSUE-015]" line.
  - Results: `tests/run.sh` PASS 404/404 (33 new) in America/Chicago, Pacific/Kiritimati and Etc/GMT+12. 15 deliberate breaks to `profile.js`, `registration.js` and `app.js` were all caught (one only after adding the "field left out" test). Checked by eye in both themes at 1280 px and 500 px (headless Chrome's narrowest) against a fake client; not yet checked signed in on dev.
- **Changes for other issues:**
  - 015: put the upload in the `.profile-flag` slot (replace its placeholder line and update its `<img>`). Save `flag_url` your own way (upload, update, delete); `buildProfileUpdate` ignores `flag_url` on purpose. `PROFILE_COLUMNS` already reads `flag_url`.
  - 016: `account.profile.name` follows a rename made on the profile page, so it's safe to use for a just-posted message's author.
  - 024: the admin's edit form can reuse `validateName`/`validateCountry` from `registration.js`, and `buildProfileUpdate` for "only what changed" on another member's row (it never includes anything but name, country and RSVP).

---

## [ISSUE-015] Flag image upload

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss ran `tests/manual/test_015_flag_upload.md` on dev; no migration needed)
- **Branch:** `issue/015-flag-upload`
- **Spec Reference:** SPEC.md § Optional Fields (Flag image), § Profile Rules
- **PR:** #29

### Description
Upload, replace, or remove your flag. It becomes your avatar throughout the site.

### Acceptance Criteria
- [x] Accepts JPEG/PNG up to 2 MB and 1024×1024. Rejects anything else with a clear error **before** uploading.
- [x] Stores the file at `flags/{member_id}/{timestamp}.{ext}`, updates `flag_url`, and deletes the previous file.
- [x] Removing the flag falls back to the default avatar.
- [x] The upload component is reusable; admin uses it in ISSUE-024.

### Tests
- **Test file(s):** `tests/js/test_015_flag_upload.js`, `tests/manual/test_015_flag_upload.md`; `tests/js/test_014_profile.js` updated (the flag slot holds the upload, not a placeholder)
- [x] `validateFlagFile`: jpeg and png pass; gif, webp, and svg fail; 2,097,152 bytes passes and one byte more fails.
- [x] `validateFlagDimensions`: 1024×1024 passes; 1025×10 fails.
- [x] Decoding a generated 1×1 PNG blob returns its dimensions (real browser API).
- [x] `buildFlagPath(id, 'image/png', fixedDate)` → `${id}/<epoch-ms>.png`.
- [x] Upload flow with a fake client: uploads, updates `flag_url`, and deletes the old file. On upload error, `flag_url` is unchanged.
- [x] Added:
  - checks: a big GIF is told about its type first; nothing chosen is refused; 10×1025 is refused and flag-shaped sizes pass; width and height aren't swapped (PNG and JPEG); a file that isn't a picture is rejected by the decoder; the first bytes must match the type (a GIF named `.png`, a PNG named `.jpg`), a cut-short PNG is unreadable, and type and size are checked before anything is read; the hint keeps "2 MB" and "1024 × 1024" on one line;
  - paths: `.jpg` for JPEG; a member id that isn't a uuid, another type or an invalid date throws instead of building a path; `flagPathFromUrl` returns only a path in that member's folder with a name `flags.js` makes, for direct and `/api` URLs, and null for another folder, another bucket, `..`, `%2e%2e` or extra segments;
  - the flow: only `flag_url` is sent, the row is asked for back, and a no-row update is a failure; nothing is deleted when there was no flag or the old one is outside the folder; a failed save reads the row back, then deletes the new file if it wasn't saved, carries on if it was, and leaves it if that can't be told; a client that throws is a failure, not a crash; a failed or skipped delete is a warning and still saved; it works on another member's flag (the admin, ISSUE-024); `removeFlag` clears then deletes, deletes nothing when the clear fails, and counts a lost answer that landed as done;
  - the component: its states with and without a flag, the hint, the chooser (`accept`), progress and disabled buttons, success, a refused file, a failed upload, save or remove, Remove moving focus to the upload button, one change at a time, the input emptied for the same file again, a later failure replacing a confirmation, the second upload deleting the first's file, the admin's wording, unique ids, and a non-https `flag_url` never shown;
  - the profile page: the slot holds the component; uploads go to `account.profile.id`'s folder and row; `account.profile.flag_url` follows an upload and a removal; the form's Save never sends `flag_url`; with the real stylesheet at 360 px, nothing overflows, buttons are 44 px, and the round picture sits beside the text.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_015_flag_upload.md`.

### Tasks
- [x] Write tests
- [x] Validation and upload component
- [x] Wire into the profile page
- [x] Styles, README § Flag upload, ADR-035, manual checklist
- [x] Run `tests/manual/test_015_flag_upload.md` on dev (Boss)

### Notes
- Depends on: 004, 014.
- From ISSUE-004 (ADR-018):
  - Bucket `flags`. The object path is `{member_id}/{epoch-ms}.{ext}`, where `member_id` is `users.id` (what `current_member_id()` returns), **not** the auth user id. Any other path is refused.
  - Pass `contentType` explicitly (`image/jpeg` or `image/png`). The bucket checks the declared type and the 2 MB size, and the Storage API rejects anything else with an error. Validate first anyway, for a friendly message.
  - Timestamped names mean no `upsert`. Order: upload the new file, then update `flag_url` to `getPublicUrl(path)` (an https URL, which satisfies `users_flag_url_check`), then `remove()` the old file. Get the old path by stripping the public-URL prefix up to `/flags/`. If removing fails, the only cost is an orphaned file.
  - `remove()` works only in your own folder (the admin's: any folder). A file the caller may not delete is skipped, not reported as an error, so check the returned list if it matters.
- From ISSUE-014 (ADR-032): the profile page's flag slot is `.profile-flag` in `profile.js`'s `renderFlagSlot()`: an `<img class="profile-flag-image">` from `avatarUrl(flag_url)` and a placeholder line to replace. The profile form's Save doesn't send `flag_url`, so the upload saves it itself; afterwards update the slot's image (and, if other views need it, `account.profile`).
- As built (ADR-035):
  - `public/js/flags.js` exports `renderFlagUpload`, `uploadFlag`, `removeFlag`, `checkFlagFile`, `validateFlagFile`, `validateFlagDimensions`, `readImageSize`, `buildFlagPath`, `flagPathFromUrl`, and `FLAG_BUCKET`, `MAX_FLAG_BYTES`, `MAX_FLAG_SIZE_PX`, `FLAG_ACCEPT`, `FLAG_MESSAGE`, `FLAG_TEXT`, `FLAG_PROBLEM`. Its header notes the SPEC § Project Structure deviation (SPEC puts flag upload in `profile.js`; the admin's editor reuses it).
  - `profile.js`'s `renderFlagSlot()` puts `renderFlagUpload` in `.profile-flag`, outside the form, for `account.profile.id`, and its `onChange` sets `account.profile.flag_url`. The rest of the page is unchanged. `claim_membership` doesn't return `flag_url`, so it's undefined in the account until a change is made here.
  - Checks before anything is sent: type and size, then the format's first bytes, then `createImageBitmap` for the pixels. `createImageBitmap`, not an `<img>` with a `blob:` URL, so ISSUE-030's CSP needs no `blob:`.
  - Upload: `{users.id}/{epoch-ms}.{jpg|png}`, `contentType` given, `upsert: false`, `cacheControl` one year. Then `update({ flag_url: getPublicUrl(path) }).eq('id', …).select('id,flag_url').maybeSingle()`. Then `remove([old path])`, the old path being the URL's part after `/object/public/flags/`, only if it's in that member's folder with a name `flags.js` makes. A skipped or failed delete is a console warning.
  - A failed save reads `flag_url` back: the new URL means it landed (carry on); anything else means delete the new file; no answer means leave it. Remove: clear `flag_url`, then delete the file.
  - No migration: `003_storage.sql`'s bucket and policies, and `002_rls.sql`'s column grant on `flag_url`, already allow all of it.
  - Styles: their own section, "Flag upload (ISSUE-015)", at the end of `styles.css`. The buttons and status line reuse `.login-submit` and `.login-feedback`. The profile section's now-unused `.profile-flag-image` and `.profile-flag-text` rules were removed.
  - Decisions beyond the issue text: no confirmation before Remove (removing is like replacing, and uploading again undoes it); a file that claims PNG or JPEG but whose bytes are something else is refused as the wrong type.
- Results:
  - `tests/run.sh`: PASS 510/510 (61 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/test_035_test_server.sh`: PASS. No SQL changed, so `tests/db/run_local.sh` wasn't needed.
  - 22 deliberate breaks to `flags.js`, `profile.js` and `styles.css`, one at a time, all caught: the size limit off by one; the pixel limit needing both sides over; no first-bytes check; width and height swapped; the path in seconds; `upsert` on; no `contentType`; carrying on after a failed upload; deleting the old file before saving; deleting the new file when the save can't be checked; no read-back; a no-row update counted as saved; `flagPathFromUrl` ignoring the folder; the deleted-file list not checked; `removeFlag` deleting before clearing; the input not emptied; no busy guard; focus not restored after Remove; sizes rounded to nearest; `account.profile.flag_url` not kept; the auth user id passed instead of the member id; the picture stacked above the text.
  - Checked by eye in light and dark themes at 360 px (in a 360 px frame) and 1280 px, against a fake client: the profile card after "Flag saved.", no flag with a refused file, uploading (buttons disabled), and removed. That's where the long sizes got no-break spaces, so "1024 × 1024" never splits across lines.
- From ISSUE-036 (2026-12-06): the 1024 × 1024 pixel limit described above is gone, by the Boss's decision. A flag is JPEG or PNG, at most 2 MB, of any width and height. The decode check stays, to catch corrupt files (ADR-035's amendment). This section is left as it was built.

---

## [ISSUE-016] Message board

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss ran `tests/manual/test_016_messages.md` on dev; no migration needed)
- **Branch:** `issue/016-message-board`
- **Spec Reference:** SPEC.md § Message Board
- **PR:** #26

### Description
Post and read plain-text messages, newest first, with infinite scroll.

### Acceptance Criteria
- [x] A compose box with a live character counter. Posts must be 1–1000 characters, and Post is disabled when the text is invalid.
- [x] A new post appears at the top without a reload.
- [x] Each message shows avatar, name, timestamp (relative, with full date on hover), and text. Text is plain, escaped, and keeps line breaks.
- [x] Infinite scroll in batches of 20 with keyset pagination, current event year only.
- [x] Empty and error states.

### Tests
- **Test file(s):** `tests/js/test_016_messages.js`, `tests/manual/test_016_messages.md`; `tests/js/test_009_router.js` and `tests/js/test_018_feed.js` updated
- [x] `validateMessage`: whitespace-only fails; 1000 characters passes; 1001 fails.
- [x] 1000 emoji pass. Characters are counted by code point to match Postgres `char_length`, not by JS `.length`.
- [x] `renderMessage` escapes `<script>` and `<img onerror>`, and preserves newlines.
- [x] Renders author name, avatar (flag or default), and relative time.
- [x] The query uses a `(created_at, id)` cursor, limit 20, filtered to the current year.
- [x] Posting prepends the new message without a reload.
- [x] Added: spaces and line breaks around a message are dropped and not counted; a removed author is "Former member"; the year is asked for once, and a failed year or page shows Try again, which recovers; the counter ("1,001 / 1,000: 1 too many"), `aria-invalid` and Post's disabled state follow typing; the insert sends only `user_id` and the trimmed text; a failed post keeps the text, says why and logs Supabase's error; a double press sends one insert; a post during the first load shows once; the first post clears "No messages yet"; leaving the page or stopping the app stops the board; with the real stylesheet, line breaks show and nothing is wider than a 360 px phone.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_016_messages.md`.

### Tasks
- [x] Write tests
- [x] `public/js/messages.js` compose, list, and pagination
- [x] Styles, README § Message board, ADR-033, manual checklist
- [x] Run `tests/manual/test_016_messages.md` on dev (Boss)

### Notes
- Depends on: 008, 012.
- From ISSUE-003 (ADR-017): RLS already limits members to the current year, but still filter on `event_year` so the query uses the index. Embed the author with explicit columns, e.g. `author:users(id,name,flag_url)`, as PostgREST's default left embed. A null author means a removed user: render "Former member" with the default avatar. Inserts send only `user_id` and `text`. The year and timestamp come from defaults, and sending them is refused.
- From ISSUE-008 (ADR-022, README § Shared UI helpers):
  - Paging: `createInfiniteScroll({ sentinel, loadBatch, renderBatch, text: { empty: … } })`. In `loadBatch(lastRow, batchSize)`, call `applyKeysetPage(query, { after: lastRow, limit: batchSize })`, which does the `(created_at, id)` order, limit and cursor. Throw the Supabase `error`, and the sentinel shows it with Try again. Call `destroy()` when the view goes away.
  - Times: `formatRelativeTime(created_at)`, plus `formatFullTimestamp(created_at)` for the hover title. Avatars: `avatarUrl(author?.flag_url)`.
  - Pass rows on exactly as Supabase returns them. The cursor needs the raw `created_at` string, which has microseconds.
  - If the board was empty, the sentinel shows the empty text. When the first post is prepended, clear it with `sentinel.replaceChildren()`, or hide it with CSS (`.scroll-status[data-state="done"]` after a non-empty list).
- From ISSUE-009 (ADR-023): the board goes in the `#message-board` section that `renderHome()` in `app.js` draws (replace its placeholder). ISSUE-018 added the teardown hook: call `onLeave(() => scroller.destroy())`, with `onLeave` from the view's context, so the observer doesn't outlive the page. Pass `onLeave` on from `renderHome()` as it does for the feed.
- As built (ADR-033):
  - `public/js/messages.js` exports `renderBoard(context)`, `renderMessage(doc, message, now)`, `validateMessage(text)`, `MAX_MESSAGE_LENGTH`, `MESSAGE_ERROR` and `BOARD_TEXT`. `renderHome()` now takes `account` and passes `{ doc, client, account, onLeave }` to `renderBoard`.
  - Query: `messages` → `id,text,created_at,author:users(id,name,flag_url)`, `event_year=eq.<year>`, then `applyKeysetPage`. The year is `rpc('current_event_year')`, once per visit to the dashboard. No migration: the grants and policies from 002 already allow all of it.
  - Insert: `{ user_id: account.profile.id, text }`, then `.select(<the same columns>).single()`; the returned row is prepended. Ids on the page are tracked, so a first page that arrives after a quick post doesn't repeat it.
  - Counting: code points of the trimmed text, which is also what's saved. No `maxlength`, because it counts UTF-16 units.
  - The board grows with the page (viewport scroll root); the feed keeps its own box. Text keeps line breaks with `white-space: pre-wrap`. Post and the error line reuse `.login-submit` and `.login-feedback`.
  - The counter is tied to the box with `aria-describedby` but isn't a live region, which would speak on every keystroke. Over the limit the box gets `aria-invalid` and the counter a red bar and "N too many".
  - `test_009`'s fake answers `current_event_year` with 2025, and `test_018`'s fake gained `rpc` and `eq` and answers other tables with an empty list. `test_018`'s observer stub counts only the feed's observer (the one with its own root). Their checks are unchanged.
- Results:
  - `tests/run.sh`: PASS 398/398 (27 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/test_035_test_server.sh`: PASS. No SQL changed, so `tests/db/run_local.sh` wasn't needed.
  - 20 deliberate breaks to `messages.js`, `app.js` and `styles.css` (UTF-16 counting, no trimming, no year filter, no de-duplication, the empty text left, the new post appended, an extra insert column, no double-press guard, the box not cleared, the failure not logged, no `onLeave`, text set as HTML, Post enabled when invalid, the year asked every page, a `maxlength`, no "Former member", the account not passed, no `pre-wrap`, no wrapping, a short Post button): all 20 caught.
  - Checked by eye in light and dark themes, at 360 px and at 1280 px, against a fake client: messages, line breaks, a long word, "Former member", the over-limit counter, a failed post and the empty board.

---

## [ISSUE-017] Meeple likes

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss ran `tests/manual/test_017_meeples.md` on dev; no migration needed)
- **Branch:** `issue/017-meeple-likes`
- **Spec Reference:** SPEC.md § Message Board (Meeple likes); COLORS.md (meeple tokens)
- **PR:** #30

### Description
A meeple "like" toggle on each message, with a count and a list of who liked it.

### Acceptance Criteria
- [x] Each message has a meeple button with a count. It's gray when inactive and orange when the current user has liked it, using CSS tokens and the SVG's `currentColor`.
- [x] Clicking toggles the like optimistically. On failure it rolls back and shows a message.
- [x] Hover, tap, or focus shows the names of everyone who liked it.
- [x] Rapid double-clicks never double-insert.
- [x] Accessible: a real `<button>`, `aria-pressed`, and an `aria-label` that includes the count.

### Tests
- **Test file(s):** `tests/js/test_017_meeples.js`, `tests/manual/test_017_meeples.md`; `tests/js/test_016_messages.js` updated (the column list, and the fake's new post comes back with `likes: []`); the database side is already in `tests/db/test_002_schema.sql` and `test_003_rls.sql`
- [x] `toggleLike` adds or removes the current user and updates the count.
- [x] Failure rolls the state back.
- [x] A rapid double toggle sends one request at a time.
- [x] The likers list shows names. With zero likes it shows an empty-state prompt.
- [x] `aria-pressed` reflects the state.
- [x] Added: `toggleLike` never changes the list it's given; names in alphabetical order (any case, accents), "You" first, removed members as "1 former member" / "N former members"; names shown as text; the button is `type="button"`, its label has the count (0 too), the likers are a `role="tooltip"` it points to with `aria-describedby`, each with its own id; the icon is an inline `<svg>` using `meeple.svg#meeple`, whose shape is painted with `currentColor`; "1,234"; the insert sends only `message_id` and `user_id`, the delete is filtered on the message and the viewer; a failed take-back rolls back too, and the next press clears the error; 23505 counts as saved; Supabase's error is logged; a double-click gives one meeple; the button stays enabled (and focused) while saving; a tap opens the likers, a tap inside keeps them, a tap elsewhere closes them, a mouse click or key press doesn't hold them open, Escape hides them until the pointer or focus leaves; on the board: the likes are in the list's and the insert's columns, every message's meeple is in `.board-actions` right after the text, pressed where the like is the member's, a click likes that message only with no reload, a new post gets a meeple at 0 that can be liked, and through `startApp` the meeples use `account.profile.id`; with the real stylesheet in both themes: `--meeple-inactive` then `--meeple-active`, an outline change and a bold count (not hue alone), a 44px target, the likers hidden until focus or a tap and hidden again by Escape, a long list within a 360 px screen, above the button, moving nothing, and a failed save's message styled as an error that fits.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_017_meeples.md`.

### Tasks
- [x] Write tests
- [x] Like toggle, likers popover, styles
- [x] README § Meeples, ADR-036, manual checklist
- [x] Run `tests/manual/test_017_meeples.md` on dev (Boss)

### Notes
- Depends on: 016.
- From ISSUE-003: inserts send only `message_id` and `user_id`. Likes are readable and addable only on current-year messages. Counts include likes from removed users, whose names aren't readable, so "who liked it" should list the names it can see plus e.g. "+1 former member".
- From ISSUE-016 (ADR-033): put the meeple button inside `renderMessage()`'s `.board-body`, after `.board-text`; each message is an `li.board-message[data-message-id]`. Add the likes to `MESSAGE_COLUMNS` in `messages.js` (for example `likes:message_likes(user_id,liker:users(name))`). The list and the post's insert share that column list, so a new post comes back with `likes: []` and renders the same way. The board only re-renders on load, so a toggle updates its button in place. `renderBoard` has `account`, so `account.profile.id` says which likes are the viewer's.
- As built (ADR-036):
  - `public/js/meeples.js` exports `renderMeeple(doc, { client, message, viewer })`, `toggleLike`, `summarizeLikes`, `likersText`, `LIKES_COLUMNS` and `MEEPLE_TEXT`. Its own file, as with `util.js`, so `messages.js` stays about posting and reading.
  - `messages.js`: `MESSAGE_COLUMNS` ends with `likes:message_likes(user_id,liker:users(name))`, so the likes come with each page and with a new post (`likes: []`); there are no requests per message. `renderMessage(doc, message, now, controls)` puts `controls` in a `.board-actions` row after `.board-text`; `renderBoard()`'s `messageControls(message)` makes them. Called with no controls, as test_016 does, there's no row.
  - Saving: an insert of `{ message_id, user_id }`, or a delete filtered on `message_id` and `user_id`. Optimistic, rolled back on failure with "Couldn't give your meeple…" or "Couldn't take back your meeple…" beside the button (`role="alert"`, `.login-feedback`'s error bar) and the error in the console. Presses while a save is on its way are ignored (`aria-busy`, not `disabled`), so a double-click gives one meeple. 23505 (already liked) counts as saved. No migration: 001 and 002 already allow all of it.
  - Who gave meeples: "You" first, then visible names alphabetically, then "N former member(s)", as an English list ("You, Priya, and Sam"), or "No meeples yet. Be the first!". It's a `role="tooltip"` tied to the button by `aria-describedby`, shown on hover (`hover: hover` devices), `:focus-visible`, and after a tap (`data-open`, until a tap elsewhere); Escape hides it until the pointer or focus leaves (`data-dismissed`).
  - Look: an inline `<svg>` that `<use>`s `assets/images/meeple.svg#meeple`, coloured `--meeple-inactive` / `--meeple-active` through `currentColor`. Each button is a faint pill that turns orange, with a bold count, when given; a 44px target; the tooltip in swapped page colours. Styles are in their own "Meeple likes (ISSUE-017)" section at the end of `styles.css`.
  - **Decisions beyond the issue text** (ADR-036): presses while saving are ignored rather than queued; the viewer is "You"; the count shows 0 too; on a touch screen a tap gives the meeple and shows the list, so seeing who without giving one takes two taps (a decision for the Boss).
- Results:
  - `tests/run.sh`: PASS 490/490 (41 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/test_035_test_server.sh`: PASS. No SQL changed, so `tests/db/run_local.sh` wasn't needed.
  - 29 deliberate breaks to `meeples.js`, `messages.js` and `styles.css` (no removal, no rollback, no one-at-a-time guard, an extra insert column, a delete not limited to the viewer, 23505 as a failure, the failure not logged, `aria-pressed` stuck, the count not in the label, former members dropped, names unsorted, no "You", the likes not in the columns, a tap that doesn't open, Escape that doesn't dismiss, no close on a tap elsewhere, the error not cleared, the button disabled while saving, names as HTML, no viewer from the board, the controls before the text, no active colour, the likers always shown, not shown on focus, Escape not winning in CSS, a small target, a too-wide tooltip, no bold count, the tooltip in the flow): all 29 caught.
  - Checked by eye in light and dark themes, at 360 px and at 1280 px, against a fake client: counts, given and not given, the likers open with a long list and a former member, on keyboard focus, a failed save, and a meeple given after load.

---

## [ISSUE-018] Activity feed

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/018-activity-feed`
- **Spec Reference:** SPEC.md § Activity Feed, § Message Board (Pagination)
- **PR:** #17

### Description
A reverse-chronological feed of country claims and new messages, which gives the event a sense of momentum.

### Acceptance Criteria
- [x] A DB view `activity_feed` (`security_invoker = true`) unions claims and messages for the current year, with actor name and flag, newest first.
- [x] Renders lines like "Alex claimed Genovia — 2 hours ago" and "Sam posted a message — 5 minutes ago" (with a short preview).
- [x] Infinite scroll in batches of 20. Deleted messages disappear from the feed.
- [x] Dashboard layout: feed and board side by side on desktop, stacked or tabbed on mobile.

### Tests
- **Test file(s):** `tests/db/test_018_activity_feed.sql`, `tests/js/test_018_feed.js`
- [x] SQL: Both kinds of item appear, newest first.
- [x] SQL: Prior-year rows are excluded.
- [x] SQL: A deleted message disappears from the feed.
- [x] SQL: anon and profile-less users see nothing (the view honors RLS).
- [x] JS: `describeActivity` produces the right text for claim and message items.
- [x] JS: Country names are escaped.
- [x] JS: The pagination cursor stays stable across mixed item types, with ties broken by id.

### Tasks
- [x] Write SQL and JS tests
- [x] Feed view migration
- [x] `public/js/feed.js`
- [x] Dashboard layout

### Notes
- Depends on: 003, 008, 009.
- From ISSUE-003 (ADR-017): with `security_invoker = true` the view runs under the caller's RLS, so current-year filtering and the membership gate come for free. **Left** join to `users` (members can't see deactivated profiles) and render a null actor as "Former member". An inner join would silently drop removed users' items.
- From ISSUE-008 (ADR-022):
  - Give the view one time column, e.g. `occurred_at`, and an `id` column holding each source row's uuid. Then use `applyKeysetPage(query, { after: lastRow, timeColumn: 'occurred_at', limit: batchSize })`.
  - Ties on time are broken by `id`. Claim and message ids are both random uuids, so they never collide. test_008 already pages 45 mixed, tied rows through the helper without gaps or repeats; this issue's cursor test can reuse that approach.
  - Use `createInfiniteScroll`, `formatRelativeTime` and `formatFullTimestamp` as in ISSUE-016. Escape country names and previews with `escapeHtml`.
- From ISSUE-009 (ADR-023): the feed goes in the `#activity-feed` section that `renderHome()` in `app.js` draws. See the teardown note under ISSUE-016; whichever lands first adds the hook.
- As built (ADR-028):
  - `db/migrations/004_activity_feed.sql`: columns `id`, `kind` (`claim` or `message`), `occurred_at`, `actor_name`, `actor_flag_url`, `country`, `message_preview`.
  - `public/js/feed.js` exports `renderFeed(context)`, `renderActivityItem`, `describeActivity`, `ACTIVITY`, `FORMER_MEMBER` and `FEED_TEXT`.
  - `app.js`: views get `onLeave(callback)`. `renderHome()` puts the feed in `#activity-feed`.
  - The dashboard has two columns from 64rem and is stacked below that. The feed scrolls in its own box.
  - `test_009`'s fake client gained `order`, `limit` and an empty list answer. Its checks are unchanged.
- Results:
  - `tests/db/run_local.sh`: PASS 5/5, with every migration applied twice. 12 deliberate breaks to the view were all caught.
  - `tests/run.sh`: PASS 245/245 (17 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. 15 deliberate breaks to `feed.js`, `app.js` and `styles.css`: the first run caught 14. The miss (the query's own error not logged) is now tested.
  - Checked by eye at 360 px and on desktop against a fake client.
- **Dev acceptance: done.** The Boss applied `004_activity_feed.sql` on dev and ran `tests/db/test_018_activity_feed.sql` there (confirmed 2026-12-05, after PR #17 merged).

---

## [ISSUE-019] Rules page

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/019-rules-page`
- **Spec Reference:** SPEC.md § Page Structure (Rules); CONTENT_CHECKLIST.md § Rules Page
- **PR:** #15

### Description
`#/rules`: event rules, format, conduct, FAQ, and a link to the Google Sheet game list.

### Acceptance Criteria
- [x] Renders rules, schedule/format, code of conduct, and FAQ sections, with placeholder copy until delivered.
- [x] The Google Sheet link is a named constant and opens in a new tab with `rel="noopener noreferrer"`.
- [x] While the sheet URL is still a placeholder, shows "Game list coming soon" instead of a broken link.

### Tests
- **Test file(s):** `tests/js/test_019_rules.js`
- [x] All section headings render.
- [x] The sheet link has the constant `href`, `target="_blank"`, and `rel="noopener noreferrer"`.
- [x] A placeholder URL shows the "coming soon" text.

### Tasks
- [x] Write tests
- [x] `public/js/rules.js`

### Notes
- Depends on: 009.
- From ISSUE-009 (ADR-023): replace the `VIEW.RULES` placeholder in `app.js`'s `VIEWS`. Keep an `<h1 tabindex="-1">`: focus moves to it when a member opens the page from the nav.
- If the sheet changes every year, move its URL into `event_settings` later.
- As built:
  - `public/js/rules.js` exports `renderRules(context)`, `RULES_SECTIONS` (event rules, schedule and format, code of conduct, FAQ) and `GAME_LIST` (the sheet's URL and link text). It makes no database calls.
  - Placeholder copy follows ADR-024: "[Placeholder: …]" on the page, `data-placeholder` on the section, `placeholder: true` in the source. The `grep` in README § Placeholder content finds it.
  - The sheet link shows only once `GAME_LIST.placeholder` is false. A test then requires a `https://docs.google.com/spreadsheets/` address. It also tells screen readers that it opens in a new tab.
  - The rules text is in a file anyone can download. The page itself is members-only, but nothing private should go in the copy (noted in CONTENT_CHECKLIST.md).
- Results: `tests/run.sh` PASS 237/237 (9 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. 12 deliberate breaks to `rules.js` and `app.js` were all caught. Checked by eye at 360 px and on desktop, in both themes, against a fake client.

---

## [ISSUE-020] Admin panel shell & access control

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/020-admin-shell`
- **Spec Reference:** SPEC.md § Admin Panel
- **PR:** #25

### Description
An admin-only area with one panel per admin capability. Later issues fill in each panel.

### Acceptance Criteria
- [x] The `#/admin` nav link appears only for admins.
- [x] Panels: Invitations, Users, Theme, Emails, Messages, New Year. Each panel has its own sub-route (`#/admin/users`).
- [x] Comments note that the client guard is UX only and RLS/RPC is the enforcement.

### Tests
- **Test file(s):** `tests/js/test_020_admin_shell.js`; the first two tests are in `tests/js/test_009_router.js`, from ISSUE-009
- [x] The admin link renders only for the admin role (test_009: `navLinks` and `renderNav`, "an admin also gets Admin…", "a member on #/admin … gets no Admin link").
- [x] A non-admin visiting `#/admin` lands on home (test_009: "a member who is not an admin is sent from #/admin to home"; the admin view is never drawn).
- [x] Switching panels shows exactly one panel and updates the hash.
- [x] Added: the six panels in order, each with an address the router sends to the admin page; `#/admin` opens Invitations; keys match exactly; every panel address shows exactly that panel, headed with its name, with only its link marked; a placeholder panel names its issue; an unknown panel says so, marks no link, and doesn't repeat the address; only the open panel is drawn, and it gets the view context plus the rest of the address; a panel that throws shows a message, logs once, and leaves the links; in the app, `#/admin/users` shows Users in the member layout with Admin marked, and an unknown panel leaves the address alone.

### Tasks
- [x] Write tests
- [x] `public/js/admin.js` shell and panel routing

### Notes
- Depends on: 012. The admin has to be able to sign in and get linked first.
- From ISSUE-009 (ADR-023): two of the tests already pass. The Admin link shows only for the admin (`navLinks`), and a non-admin on `#/admin` or `#/admin/<panel>` is sent to `#/` (test_009). The router accepts `#/admin/<panel>` and passes `route.subpath` (`['users']`) to the view; an empty subpath means the default panel. Unknown panel names are for `admin.js` to handle. Replace the `VIEW.ADMIN` placeholder.

- **As built (2026-12-05), ADR-034:**
  - `public/js/admin.js` replaces ISSUE-001's stub. `app.js`'s `VIEWS[ADMIN]` now renders `renderAdmin`. The CSS is in `styles.css` § Admin panel.
  - **The page:** the heading "Admin", a `<nav aria-label="Admin sections">` of ordinary links to `#/admin/<key>`, then the open panel as a card (`section.admin-panel[data-admin-panel=<key>]`, named by its `<h2>`). The keys are `invitations`, `users`, `theme`, `emails`, `messages` and `new-year`. `#/admin` opens Invitations.
  - **Switching** is just following a link. `app.js` redraws the admin view on `hashchange` and moves focus to "Admin". Only the open panel is drawn.
  - **Decisions beyond the issue text:**
    - Links, not ARIA tabs, because each panel has its own address.
    - Invitations is the default panel.
    - An unknown panel shows "No such admin section" and leaves the address alone, because views can't change it. The unknown name isn't echoed.
    - A panel whose `render` throws is caught: it shows a message and logs the error, and the other panels stay reachable.
    - Each panel gets `subpath`, the segments after its key, for sub-pages.
    - `<title>` stays "Admin · Board Game Olympics" on every panel.
  - No migration and no database change.
- **Changes for other issues** (README § App shell and routing, "Filling in an admin panel"):
  - **All of 021–028:** take a panel over by replacing its `render` in `ADMIN_PANELS` (`admin.js`) with your function.
    - It gets the view context plus `subpath`, and returns the panel's content. The shell draws the card and the `<h2>`, so start below it.
    - Load data in `render`, show your own loading and error states, and stop timers or observers with `onLeave`.
    - Switching panels redraws the page, so typed input is lost.
    - Remove your panel's placeholder text. test_020 only requires that a remaining placeholder names an issue.
    - Every write must be refused by the database for a non-admin. Hiding the page is not security.
  - **021 and 023 share the Invitations panel.** Whichever lands second adds to the first's content: a section for each in one render function, or a small wrapper that draws both.
  - **024 (Users):** `subpath` can carry a user's id for an edit view (`#/admin/users/<id>`) with no router change. An unknown id is the panel's to handle.
  - **025 (Theme):** the sidebar is built once per page load. ISSUE-025 says the next load is enough (A9), but calling `retry()` after saving rebuilds the layout, and with it the sidebar, if you want the change to show at once.
  - **026 (Messages):** the moderation list goes in the Messages panel. The delete control on the board itself belongs in `messages.js` (ISSUE-016).
  - **027 (Emails):** an edited subject or body is lost if the admin switches panels. Consider a warning before sending, or keeping a draft.
  - **028 (New Year):** after a successful reset, call `retry()` so the sidebar and every page reload for the new year.

---

## [ISSUE-021] Admin — invite links, invitation list, revocation

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss applied `db/migrations/006_invitation_revocation.sql` to dev, ran `tests/db/test_021_invitations.sql` and `tests/db/test_003_rls.sql` there, and ran `tests/manual/test_021_invitations.md`; all passed)
- **Branch:** `issue/021-admin-invitations`
- **Spec Reference:** SPEC.md § Invitation Management
- **PR:** #31

### Description
Generate shareable invite links, list all invitations, revoke unused ones, and see non-responders.

### Acceptance Criteria
- [x] The `create_link_invitation(max_uses)` RPC (admin only) generates a random token **server-side**. The UI copies the resulting URL to the clipboard. *(Met without the RPC, ADR-037: the admin's plain INSERT of `type` and `max_uses` is admin only by RLS, the column default makes the token (244 random bits), and the column grant refuses one from the browser. The new link is copied at once, or selected where the clipboard refuses.)*
- [x] Lists current-year invitations with type, email, status, created/accepted dates, and uses.
- [x] Revoke a pending invitation or deactivate an unused link. *(Also a link with uses left, to stop one that was passed on.)*
- [x] Non-responders list: active registered users with `no_response` (A13). *(Including people who signed in but haven't sent the registration form, marked as such: ADR-037, for the Boss to confirm.)*

### Tests
- **Test file(s):** `tests/db/test_021_invitations.sql`, `tests/js/test_021_admin_invitations.js`, `tests/manual/test_021_invitations.md`
- [x] SQL: Non-admins cannot create or revoke. *(A member, a deactivated admin, a signed-in stranger and signed-out.)*
- [x] SQL: Tokens are unique and carry ≥128 bits of randomness. *(The default draws two `gen_random_uuid()`; 200 tokens made by the admin are all different, each half a v4 UUID, no shared halves, every random position spread over the hex digits; a UNIQUE constraint refuses a repeat.)*
- [x] SQL: Revoking works on pending invitations and fails on accepted ones. *(55000; revoking twice changes nothing; un-revoking, marking accepted and reopening are refused; `revoked_at` is the server's time.)*
- [x] SQL: `max_uses` is enforced. *(A link the admin made for 3 lets in exactly 3; nobody can reset the count or raise the limit; 0 and multi-use email invitations are refused.)*
- [x] JS: `buildInviteUrl(origin, token)` is correct. *(Production and `/public/`; it round-trips through `parseInviteToken`; a malformed token throws.)*
- [x] JS: Status labels and sorting are correct.
- [x] JS: The non-responder filter excludes inactive users and users who have responded.
- [x] JS: Copy uses the Clipboard API, with a select-text fallback.
- [x] Added (SQL): the trigger's function isn't `SECURITY DEFINER`, has an empty `search_path` and can't be called directly; the admin reads every column the panel shows, token included, and nobody else sees any; a revoked link with uses left lets nobody in; the table owner can still revoke an accepted invitation (ISSUE-024's removal); `admin_list_users()` gives the panel's guest columns to the admin only.
- [x] Added (JS): what each database call sends (only `type` and `max_uses`; only `status`; named columns) and how failures come back; the panel's loading, empty and failed states with Try again; a new link copied straight away and put at the top; the Safari fallback; field errors; one insert on a double press; revoke asks first, and "no" sends nothing; 55000 reloads the list; other failures leave Revoke to press again; non-responders with the count and the "hasn't sent the form" mark; database text never becomes markup; late answers after leaving are ignored; the panel's place in `admin.js`; the ISSUE-023 slot; with the real stylesheet, nothing wider than a 360 px phone, 44 px buttons, Copy link and Revoke side by side, a table with headings on a wide screen and short words never broken.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_021_invitations.md`.

### Tasks
- [x] Write SQL and JS tests
- [x] Invitation RPCs (migration) *(migration `006_invitation_revocation.sql`: a trigger, no RPC; ADR-037)*
- [x] Invitations panel UI
- [x] Apply `006_invitation_revocation.sql` to dev, run `test_021_invitations.sql` there, and run the manual checklist (Boss)

### Notes
- Depends on: 020.

- `invitations.token` is generated by its column default (244 random bits, ADR-009), so `create_link_invitation` just inserts and returns the token.
- From ISSUE-003: the admin can already `insert` into `invitations` (`type`, `email`, `max_uses` only; the database generates the token) and revoke with an `update` of `status` + `revoked_at`. Deletes are refused. So `create_link_invitation` may be unnecessary; decide here, and if it stays, make it `SECURITY DEFINER` and admin-checked.
- As built (ADR-037):
  - **No RPC for links.** `createLinkInvitation(client, maxUses)` is `insert({ type: 'link', max_uses }).select(INVITATION_COLUMNS).single()`. The INSERT already is admin only, server-side token and row back; an RPC would be a second way in.
  - **Migration `006_invitation_revocation.sql`**, a BEFORE UPDATE trigger, `invitations_guard_api_update`. For `anon` and `authenticated` the only status change is pending → revoked, with `revoked_at := now()`. Used up → 55000; an unchanged status changes nothing; anything else → 42501. It decides by `current_user` (so it isn't `SECURITY DEFINER`): `claim_membership`, ISSUE-024's removal, the SQL Editor and `service_role` keep their own rules. No grant changed, so `test_003_rls.sql` is untouched. Without the migration, revoking from the panel fails with 23514 (no `revoked_at`): loud, not a bypass.
  - **`public/js/admin-invitations.js`** exports `renderInvitationsPanel`, `buildInviteUrl`, `invitationStatusLabel`, `invitationTypeLabel`, `sortInvitations`, `validateMaxUses`, `selectNonResponders`, `copyText`, `loadInvitations`, `createLinkInvitation`, `revokeInvitation`, `loadGuests`, and the constants `INVITATION_COLUMNS`, `GUEST_COLUMNS`, `MAX_LINK_USES` (50), `INVITATION_TYPE`, `INVITATION_STATUS`, `COPY_RESULT` and `INVITATIONS_TEXT`. `admin.js` changed only by its import and the Invitations entry.
  - **The link** is `auth.js`'s `buildRedirectUrl(baseUrl, token)`, after checking the token is 64 lowercase hex characters. `baseUrl` comes from `app.js`'s view context, so local links keep `/public/`.
  - **The list** is this year's (`current_event_year()`), pending → accepted → revoked, newest first. Copy link is on pending links only (an email invitation's token works only for its own address). Revoke is on anything pending, after `window.confirm`. A revoke result moves focus to the list's feedback line, because the row is redrawn without its button.
  - **Non-responders** are `selectNonResponders(admin_list_users())`: `is_active === true` and `rsvp === 'no_response'`, sorted by name, with a mark for `registered_at === null`.
  - **Layout:** a table when the panel is at least 48rem wide, labelled blocks below that. It's a container query on the panel's own width, and the cells carry ARIA roles so the stacked table stays a table to screen readers. The buttons' cell stays a real table cell (a flex `<td>` leaves the table: seen in the first screenshots), with a grid inside it.
- Results:
  - `tests/run.sh`: PASS 509/509 (60 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/test_035_test_server.sh`: PASS 2/2. `tests/db/run_local.sh`: PASS 7/7, including the new `test_021_invitations.sql`; `test_003_rls.sql` passes unchanged with 006 applied.
  - 31 deliberate breaks, one at a time, all caught in the end. In the JS: a malformed token accepted, the token in the fragment, the sort reversed or reordered, deactivated or not-attending guests counted, an off-by-one limit, no select fallback, an extra insert column, a browser `revoked_at`, no confirmation, 55000 treated as a plain failure, late answers drawn after leaving (success and failure), no double-press guard, Copy link on email invitations, Revoke on accepted ones, no copy on create, a name set as HTML, the "hasn't sent the form" mark missing, and the placeholder back in `admin.js`. In the CSS: the buttons stacked, a flex actions cell, no stacked layout on a phone, 32px buttons. In the SQL: a used-up invitation revoked, a browser `revoked_at` kept, un-revoking, `revoked_at` rewritten, the guard made `SECURITY DEFINER`, the guard applied to the owner (which breaks `claim_membership`).
  - The first round missed 3, and the tests were fixed: a late *successful* answer wasn't checked; the layout test didn't render inside the shell's `.admin-panel` card; and the markup test used an `onerror=alert(…)` payload, which blocked the page instead of failing the test. Two CSS rules that changed nothing (an `overflow-wrap` reset in the table) were removed.
  - Checked by eye, light and dark, at 360 px and 1280 px, against a fake client: the full list, a new link (the select fallback), an invalid number, both lists failing with Try again, and the empty state. That found a flex `<td>` stacking the buttons and squeezing columns at 1280 px; fixed, and now tested.
  - Found on the way, not fixed here: `tests/run.sh` exits 0 when the test page hangs or Chrome dies. macOS's bash 3.2 can't parse the apostrophe in `${zone:-this machine's}` on that path, so the script dies there, and its EXIT trap leaves status 0.

---

## [ISSUE-022] Email delivery mechanism

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/022-email-delivery`
- **Spec Reference:** SPEC.md § Email (Invitations, Magic Links & Reminders), § Email Actions; SETUP_SUPABASE.md § Configure Email for Invitations; DECISIONS.md ADR-002
- **PR:** #18

### Description
Supabase's custom SMTP setting only powers **Auth** emails, so a static site needs a server-side piece to send invitations. Per ADR-002:
- invitations go through a small Edge Function that uses Supabase's invite email;
- bulk RSVP follow-ups and reminders open the admin's mail app via `mailto:`.

Both sit behind one interface that ISSUE-023 and ISSUE-027 use.

### Acceptance Criteria
- [x] An `invite-user` Edge Function, created in the Supabase dashboard editor so no CLI is needed:
  - verifies the caller's access token (the signed-in user's JWT, sent as `Authorization: Bearer`) and admin role inside the function
  - calls `auth.admin.inviteUserByEmail` with a redirect URL carrying the invite token
- [x] The secret key comes only from the function's built-in `SUPABASE_SECRET_KEYS` environment variable (key `default`). It is never in the repo or client, and never copied by hand (ADR-014).
- [x] Bulk emails use a `mailto:` builder: recipients in BCC, prefilled subject and body. Falls back to "copy recipients/body" when the URL is too long.
- [x] The Invite email template is customised and a reference copy is committed under `documentation/`. (The copy is still placeholder text, to be replaced before launch: CONTENT_CHECKLIST § Invitation Email.)

### Tests
- **Test file(s):** `tests/js/test_022_email.js`, `tests/deploy/test_022_invite_function.sh`
- [x] JS: The `mailto:` builder encodes the subject and body and puts every recipient in BCC.
- [x] JS: The builder falls back to copy mode above the URL length limit.
- [x] Shell (against dev): a call with no JWT → 401; a member JWT → 403; an admin JWT with an invalid email → 400.

### Tasks
- [x] Write tests
- [x] Edge Function
- [x] `mailto:` builder
- [x] Commit the function source to `supabase/functions/invite-user/index.ts` as the reference copy, with deploy steps in SETUP_SUPABASE.md

### Notes
- Depends on: 003, 032.
- New API keys (ADR-014):
  - Supabase's gateway check (`verify_jwt`) doesn't understand the new keys, and Supabase now recommends checking callers inside the function. The function has to verify the access token and admin role itself either way. Decide the `verify_jwt` setting here and record it.
  - Supabase suggests its `@supabase/server` helper for this. It is a new dependency, so justify it or do without it.
  - The shell test sends the publishable key in the `apikey` header, and the user's access token in `Authorization: Bearer`.
- Caveats (also recorded in ADR-002):
  - `inviteUserByEmail` fails for emails that already have an account. Returning users are reached by the RSVP follow-up after Start New Year instead.
  - Invite links are short-lived (≤24 h). That's harmless, because membership also matches by email on any later sign-in.
- From ISSUE-011 (ADR-025): pass `inviteUserByEmail` a `redirectTo` built like `auth.js`'s `buildRedirectUrl(<site URL>, <token>)`, so the email's link returns with `?invite=<token>`. The **Invite** template must link with `{{ .ConfirmationURL }}`, which carries that `redirect_to`; `{{ .SiteURL }}` would drop it (SETUP_SUPABASE.md § Email templates). The redirect URL must be on the prod project's allow list.
- Supabase docs say Edge Functions can't open outbound connections on SMTP ports 25/587, so hand-rolled Gmail SMTP isn't a dependable path. That's why the function uses the Auth invite API.
- From ISSUE-003: `service_role` (the secret key) has SELECT, INSERT, UPDATE and DELETE on every table, but not TRUNCATE, and bypasses RLS. `admin_list_users()` checks `is_admin()` from the caller's JWT, so it won't work with the secret key alone.
- As built (ADR-029):
  - `supabase/functions/invite-user/index.ts`: request `{ email, redirectTo }`; answers `{ ok: true }` or `{ error: <code> }`. It calls Auth's `/invite` endpoint directly instead of through `auth.admin.inviteUserByEmail` (the same request), so it needs no library. `verify_jwt` stays on.
  - `public/js/email.js`: `sendInvitation(client, { email, redirectTo })` and `buildBulkEmail({ recipients, subject, body })`.
  - `documentation/email-templates/invite.html`: the Invite template, with placeholder copy.
  - SETUP_SUPABASE.md Step 8: deploying, updating and checking the function.
  - Step 8's token entry, fixed twice on 2026-12-05:
    - First, the one-liner `read -rs MEMBER_JWT; export MEMBER_JWT` showed no prompt, and its wording invited pasting the token onto the command line. There, zsh answers `export: not valid in this context` (the Boss hit this). It became one prompting `read` per token.
    - That still hung for the Boss. macOS accepts at most 1,023 characters on one line of terminal input (`MAX_CANON` is 1,024), and real tokens are longer. Past that, Return does nothing. The test of the prompt version used a 52-character fake token, so it missed this. A test with `expect` confirmed it: 1,023 characters go through, and 1,024 or more hang, in zsh.
    - Now the token never goes through the terminal. `export MEMBER_JWT="$(pbpaste)"` reads it from the clipboard the Console step filled. `pbcopy < /dev/null` clears the clipboard after, and a check prints only each token's length and first three characters (`eyJ`). Tested in zsh and macOS's bash 3.2 with a 1,400-character token, using the real `pbcopy` and `pbpaste` on the Find pasteboard so the general clipboard wasn't touched.
- For ISSUE-023: build `redirectTo` with `buildRedirectUrl(siteBaseUrl(location.href), token)` from `auth.js` (ISSUE-011), and show `message` for each failed address. For ISSUE-027: handle both modes of `buildBulkEmail()`, and show its `RangeError` message.
- Results:
  - `tests/run.sh`: PASS 245/245 (17 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. 21 deliberate breaks to the function, `email.js` and the template were all caught.
  - After merging `master` (2026-12-05): PASS 337/337 in each of the three time zones. Two earlier runs lost `test_007_cookie_storage.js` to the test server's dropped connections (ISSUE-035), not to this change.
  - Dev's `is_admin` RPC answers 401 to a made-up token and to the publishable key sent as a token, as the function expects.
- **Dev acceptance: done.** The Boss ran SETUP_SUPABASE.md Step 8 from the top on dev and reported that everything worked (2026-12-05): deploying the function, the Invite template, `tests/deploy/test_022_invite_function.sh`, and one real invitation.
  - The first try at the real invitation got `403 forbidden`. The admin's profile wasn't linked to their login, and `is_admin()` only counts a profile whose `auth_user_id` is the caller. Until ISSUE-012 links profiles on sign-in, both test accounts must be linked by hand, as Step 8 says. A token's owner can be checked by decoding its payload, without printing the token.

---

## [ISSUE-023] Admin — email invitations

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-07: the Boss applied `db/migrations/008_email_invitations.sql` to dev, ran `tests/db/test_023_email_invitations.sql`, `test_003_rls.sql` and `test_021_invitations.sql` in the dev SQL Editor and `tests/manual/test_023_email_invitations.md` on dev, on the branch with master merged in; all passed)
- **Branch:** `issue/023-admin-email-invitations`
- **Spec Reference:** SPEC.md § Invitation Management (Email invitation)
- **PR:** #36

### Description
Invite one or more people by email.

### Acceptance Criteria
- [x] Accepts emails separated by commas, spaces, or newlines. *(Also tabs and semicolons, for lists pasted from a mail app. Up to 50 at a time.)*
  - Invalid entries are shown inline. *(Named under the box; nothing is sent until they're fixed.)*
  - Duplicates, already-registered emails, and already-invited emails are reported and skipped. *(Also removed guests, whom an invitation couldn't let in: ADR-042, confirmed by the Boss 2026-12-07.)*
- [x] Creates email invitation records with tokens and sends them through ISSUE-022. *(One call to `create_email_invitations`, then `sendInvitation()` for each new one, one at a time.)*
- [x] Shows a result for each email. Failed sends stay pending and can be retried. *(Retry on the result, and Send again on every pending email invitation in the list, because the database doesn't record whether an email went out.)*

### Tests
- **Test file(s):** `tests/js/test_023_email_invites.js`, `tests/db/test_023_email_invitations.sql`, `tests/manual/test_023_email_invitations.md`
- [x] JS: `parseEmailList` splits, trims, lowercases, dedupes, and flags invalid entries.
- [x] JS: The results summary counts sent, skipped, and failed correctly.
- [x] SQL: `create_email_invitations` is admin-only. *(A member, a removed admin, a signed-in stranger and signed-out; nothing created.)*
- [x] SQL: It skips emails that have a pending invite or an active profile, and returns tokens.
- [x] Added (SQL): addresses trimmed and lowercased, answered in the order given with every column the panel reads; a removed profile is `removed`; a profile beats a pending invitation; a revoked invitation and last year's don't count; the same address twice in one call gets one invitation; bad entries (blank, null, too long, two @) come back `invalid` without stopping the rest; an empty or null list gives nothing; the invited person signs in and `claim_membership` lets them in, after which the address is `registered`; the panel can revoke one and invite again; `SECURITY DEFINER`, empty `search_path`, argument named `emails`; EXECUTE for `authenticated` only.
- [x] Added (JS): the sign-in form's address rule; pasted "Name <address>" and `mailto:` leftovers refused; the form's errors (nothing typed, bad entries named, too many) with focus and `aria-invalid`; one database call with each address once; busy button and one call on a double press; sends one at a time, in order, each with its own link; a result per address with the reason; the summary; new invitations in the list and the box emptied; a database failure keeps the text and sends nothing; a failed send keeps its invitation pending, with Retry sending the same link, once on a double press; "already has a login" explained without Retry; a new batch replaces the results; database text as text; leaving halfway still sends the rest without touching the panel; Send again on pending email invitations (sent, failure, login, double press); on a phone nothing overflows and every button is 44 px; on a wide screen the box fills the section. `test_021_admin_invitations.js` now expects the form instead of the placeholder, and Send again beside Revoke on a pending email invitation.
- [x] Manual (Boss, on dev, passed 2026-12-07): `tests/manual/test_023_email_invitations.md`.

### Tasks
- [x] Write tests
- [x] RPC (`db/migrations/008_email_invitations.sql`)
- [x] UI and send integration (`public/js/admin-invitations.js`, `public/css/styles.css`)
- [x] Apply `008_email_invitations.sql` to dev, run `tests/db/test_023_email_invitations.sql` there, and run `tests/manual/test_023_email_invitations.md` (Boss)

### Notes
- Depends on: 021, 022.
- From ISSUE-021 (ADR-037): the form goes in `renderEmailInvitationsSlot()` in `public/js/admin-invitations.js`, which already gets `siteUrl` (for `buildRedirectUrl`), `addInvitations(rows)` (rows read with `INVITATION_COLUMNS` appear in the list) and `isActive()`. Pending email invitations already show in the list with Revoke, and `006_invitation_revocation.sql` lets the API revoke only pending ones. There's no `create_link_invitation` RPC (the admin's plain INSERT is still granted), but `create_email_invitations` is still needed for skipping registered addresses: only a `SECURITY DEFINER` function can read `users.email`.
- **As built (2026-12-06), ADR-042:**
  - **Database** (`008_email_invitations.sql`): `create_email_invitations(emails text[])` returns one row per entry, in order: `outcome` (`created`, `already_invited`, `registered`, `removed`, `invalid`), the trimmed lowercase address, and the invitation's columns (null unless created or already invited). "Already invited" is exactly the invitation `claim_membership` would accept: pending, a use left, this year. `SECURITY DEFINER`, empty `search_path`, checks `is_admin()` (42501), EXECUTE for `authenticated` only, and an advisory lock so two tabs can't double up. It sends nothing. No grant changed, so `test_003_rls.sql` is untouched.
  - **Panel** (`public/js/admin-invitations.js`): the email section is `createEmailSection()` (the placeholder `renderEmailInvitationsSlot()` is gone). New exports: `parseEmailList`, `validateEmailList`, `planEmailResults`, `summarizeResults`, `createEmailInvitations`, `sendEmailInvitation`, `MAX_EMAILS_PER_BATCH` (50), `EMAIL_OUTCOME`, `RESULT_STATE`, and new `INVITATIONS_TEXT` keys. `selectNonResponders`, `loadGuests`, `GUEST_COLUMNS`, `copyText`, `COPY_RESULT`, `NOT_REGISTERED` and `nonResponderCount` are unchanged (ISSUE-027 imports them). `admin.js`, `email.js` and `auth.js` are unchanged.
  - **Sending:** one at a time, in order, after the database call; `redirectTo` is `buildInviteUrl(siteUrl, token)`. A failed send shows `email.js`'s message and Retry. `already_registered` (someone who signed in before being invited) is explained instead: the invitation lets them in when they sign in again, so there's no Retry. Leaving the panel halfway doesn't stop the rest from being sent.
  - **Send again** on every pending email invitation in the list re-sends its link, because the database doesn't record whether an email went out.
  - **Stylesheet:** only the "Admin: Invitations panel" section: the box, the results (a coloured bar per outcome), and Send again beside Revoke.
  - **Decisions beyond the issue text (ADR-042, confirmed by the Boss 2026-12-07):** removed guests are skipped and pointed to Bring back; at most 50 addresses per press; semicolons and tabs also separate; entries with `<>()[]":\` are refused; Send again in the list; "already has a login" gets its own explanation and no Retry; the rest of a batch is still sent after leaving the panel.
- Results:
  - `tests/run.sh`: PASS 770/770 (47 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/db/run_local.sh`: PASS 11/11 SQL files, including the new `test_023_email_invitations.sql`; `test_003_rls.sql` and `test_021_invitations.sql` pass unchanged with 008 applied.
  - 43 deliberate breaks, one at a time. 12 to `008_email_invitations.sql` (no admin check, no lowercasing, no trimming, no profile check, removed counted as registered, any year counted, revoked counted, invalid raising, not `SECURITY DEFINER`, anon allowed to execute, already-invited without its token, no pinned `search_path`): all caught. 28 to `admin-invitations.js` (no lowercasing, no dedupe, no comma split, no paste-debris check, bad entries not blocking, limit off by one, repeats counted to the limit, repeats not reported, sending counted as sent, all sent at once, no login explanation, Retry offered for a login, no Retry, no double-press guard on Send or Retry, box not emptied, list not updated, leaving stops sending, redrawn after leaving, drawn after leaving, text cleared on failure, failure not logged, address set as HTML, no Send again, Send again unguarded or ignoring failure, wrong `redirectTo`, unknown outcome hidden) and 3 to `styles.css` (a short box, a small Retry, a box narrower than the section).
  - The first round missed 2, and both were fixed: Retry had two overlapping guards, so the state guard was never exercised (the redundant `disabled` was dropped, and the double-press test now covers the guard); and a narrow box only shows on a wide screen (a wide-screen layout test was added).
  - Checked by eye against a fake client, light and dark, at 360 px and 1280 px: the form, a batch with every kind of result, the error under the box, and Send again with Revoke in the list.

---

## [ISSUE-024] Admin — user management

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss applied `db/migrations/007_admin_users.sql` to dev, ran `tests/db/test_024_admin_users.sql` there and `tests/manual/test_024_admin_users.md` on dev; all passed)
- **Branch:** `issue/024-admin-users`
- **Spec Reference:** SPEC.md § User Management, § RSVP Flow (admin changes RSVP)
- **PR:** #33

### Description
View, edit, register on behalf of, and remove users.

### Acceptance Criteria
- [x] A table of all users: name, email, country, flag, RSVP, role, active, registered date. Filter by RSVP; search by name or email. *As built:* removed people stay in the list, marked Removed; "Registered" says "Not yet" for someone who signed in but hasn't sent the form; on a phone the table scrolls sideways inside its frame.
- [x] Edit any user's name, country, flag (reusing the 015 component), and RSVP. *As built:* RSVP is Coming or Not coming, with no going back to "no answer" once answered (ADR-032, ADR-040).
- [x] Register on behalf:
  - name and email required; country, flag, and RSVP optional (*as built:* the flag is added on the person's page right after, because its storage path needs their id)
  - creates a profile with no login
  - links automatically if that person ever signs in with that email (*as built:* and skips the registration form: the profile counts as registered)
- [x] Remove: after confirmation, deactivates the user and revokes their invitation (A4). Their messages remain. *As built (ADR-040, amends ADR-010):* an email invitation is revoked; a shared link gets the person's use back instead of being revoked for everyone. Bring back (reactivate) undoes a removal.
- [x] An admin cannot deactivate or demote themselves. *As built:* no Remove button on their own page, and `admin_deactivate_user` refuses it; no function changes roles at all.

### Tests
- **Test file(s):** `tests/db/test_024_admin_users.sql`, `tests/js/test_024_admin_users.js`, `tests/manual/test_024_admin_users.md`
- [x] SQL: `admin_list_users` returns emails to the admin and is denied to members.
- [x] SQL: The admin can update another user's RSVP, country, and flag. An admin country change still logs a claim.
- [x] SQL: `admin_create_user` creates a profile with a null `auth_user_id`. A duplicate email is rejected.
- [x] SQL: After deactivation the user loses access, their invitation is revoked, and their messages remain.
- [x] SQL: Self-deactivation is rejected.
- [x] JS: Create-form validation.
- [x] JS: Filter and search helpers.
- [x] JS: Remove requires confirmation.
- [x] Added (SQL): removed people listed; the admin can't change role (their own or anyone's), email, activation, `registered_at` or the sign-in link with an UPDATE; removed people can still be edited; `admin_create_user` trims, counts the profile as registered, logs a claim for a country, returns the id, defaults the RSVP, and refuses a taken address in any case (removed guests too), a bad RSVP (22023), a blank name, a bad address and an over-long country; members, a removed admin, a stranger and anon can't call any of the three functions; the registered person signs in and gets `linked` with `registered` true; removal keeps the sign-in link (signing in says `deactivated`), blocks reading and posting, keeps messages and meeples, and members see the message but not the profile; removing again keeps the first time; a link gets its use back once (a used-up link opens again), a revoked link is untouched, no invitation is fine; a removed address can't be registered again; bringing back restores access (`existing`) and leaves the invitation alone; unknown ids are P0002; EXECUTE for `authenticated` only. Also passes with ISSUE-021's `006_invitation_revocation.sql` applied.
- [x] Added (JS): the email rule matches `users_email_format` (one @, no spaces, ≤254, read from the migration); names counted by character; messages about "them"; `loadUsers`, `loadUser`, `saveUser`, `createUser`, `deactivateUser`, `reactivateUser` send what they should and fail on no row; the list's loading, table, headings, links, keyboard-scrollable frame, live count, no-match line, failure with Try again; "Register someone": errors with focus, no flag picker yet, success opens the new page with the confirmation, the address and focus, a taken address as an email error, other failures logged and retryable, a double press sends once; a person's page: details, flag picker worded "their flag", prefilled form, only changes sent, a new country mentioned, unanswered RSVP kept, failed save keeps input, Remove asks naming them, cancel sends nothing, removal shows Removed with Bring back focused, a failed removal logged and retryable, Bring back asks nothing, no Remove on your own page, an unknown id says so; in the admin page instead of the placeholder; the look in light and dark: on a phone the table scrolls in its frame and the page doesn't, Remove is a 44 px red target; at desktop width the table fits.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_024_admin_users.md`.

### Tasks
- [x] Write tests
- [x] Admin user RPCs (`db/migrations/007_admin_users.sql`)
- [x] Users panel UI (`public/js/admin-users.js`)
- [x] Apply `007_admin_users.sql` to dev, run `tests/db/test_024_admin_users.sql` and `tests/manual/test_024_admin_users.md` there (Boss)

### Notes
- Depends on: 015, 020.
- From ISSUE-003: `admin_list_users()` already exists. It's admin-checked, returns every column including email and `is_active`, and can be filtered and sorted through PostgREST. test_003 covers "returns emails to the admin, denied to members"; this issue only needs to extend it. The admin edits name, country, flag and RSVP with plain updates, but `role`, `email`, `is_active`/`deactivated_at` and inserts are refused by column grants, so `admin_create_user`, deactivate/reactivate and any role change must be `SECURITY DEFINER` RPCs.
- From ISSUE-004: the storage policies already let the admin upload, replace and delete files in any member's folder (`flags/{that member's users.id}/…`). Reuse ISSUE-015's component with the target member's id. No new policy is needed.
- From ISSUE-008: show each user's picture with `avatarUrl(user.flag_url)`, and escape names, emails and countries with `escapeHtml`, or set `textContent`.
- From ISSUE-015 (ADR-035, README § Flag upload):
  - The flag picker is `renderFlagUpload({ doc, client, memberId: user.id, flagUrl: user.flag_url, onChange, text })` from `flags.js`. It saves on its own (upload, save `flag_url`, delete the old file), so leave `flag_url` out of the edit form's update. `onChange(url or null)` is the place to update the table row.
  - Its default wording speaks to the member ("Your flag", "Uploading your flag…"). Pass `text` with any of `FLAG_TEXT`'s keys for "their flag" (`LABEL`, `HINT`, `ALT_FLAG`, `ALT_DEFAULT`, `UPLOADING`, `REMOVING`, `UPLOADED`, `REMOVED`, `UPLOAD_FAILED`, `SAVE_FAILED`, `REMOVE_FAILED`). `FLAG_MESSAGE` (refused files) is neutral already.
  - The path needs the member's `users.id`, so "register on behalf" must create the profile before the picker can upload a flag: show it after `admin_create_user` returns the id, or on the edit form only.
  - The old file is deleted only if it's in the edited member's own folder with a name `flags.js` makes, so the admin's wider delete rights can't remove someone else's file through a stray `flag_url`.
- From ISSUE-021 (ADR-037): `006_invitation_revocation.sql` refuses an API revoke of an accepted invitation (55000). Removal's revoke must therefore happen inside the `SECURITY DEFINER` deactivation RPC, which runs as the owner and isn't limited by the trigger (`test_021`'s `[owner]` check). Note that a person may have joined with a multi-use link: revoking it stops it for everyone else too.
- **As built (2026-12-06), ADR-040:**
  - **Database** (`007_admin_users.sql`): `admin_create_user(name, email, country, rsvp)` → id; `admin_deactivate_user(target_user_id)` and `admin_reactivate_user(target_user_id)` → the profile as it is now. `SECURITY DEFINER`, empty `search_path`, each checks `is_admin()`; EXECUTE for `authenticated` only. Errors: 42501 (not an active admin, or removing yourself), P0002 (unknown id), 22023 (bad RSVP), 23505 (address taken), 23514 (the table's checks). Works with or without 021's migration 006.
  - **Panel** (`public/js/admin-users.js`): exports `renderUsersPanel`, `validateNewUser`, `filterUsers`, `loadUsers`, `loadUser`, `saveUser`, `createUser`, `deactivateUser`, `reactivateUser`, `USERS_COLUMNS`, `USERS_TEXT`, `RSVP_FILTER_ALL` and `MAX_EMAIL_LENGTH`. `admin.js` changed only by importing `renderUsersPanel` into the `users` entry. Three addresses: `#/admin/users`, `#/admin/users/new`, `#/admin/users/<id>`. Reuses `validateProfile` and `buildProfileUpdate` (profile.js), `validateName`, `validateCountry`, `fieldError` and `showFieldErrors` (registration.js), and `renderFlagUpload` with "their" wording (flags.js).
  - **Stylesheet:** a new "Admin: Users panel" section, and `.admin` now has `grid-template-columns: minmax(0, 1fr)`, so a wide panel scrolls inside its card instead of widening the page (found by the new look test).
  - **Decisions beyond the issue text:** a link's use is given back rather than the link revoked; Bring back is included (012 named this issue as the way back); no role or email changes; registered people skip the registration form; the flag comes after registering; Remove uses the browser's `confirm()` and Bring back asks nothing; removed people stay in the list.
- Results:
  - `tests/run.sh`: PASS 644/644 (46 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/test_035_test_server.sh`: PASS. `tests/db/run_local.sh`: PASS 8/8 SQL files, `test_024_admin_users.sql` included; it also passes with ISSUE-021's migration 006 applied.
  - 32 deliberate breaks to `admin-users.js`, `admin.js` and `styles.css` (RSVP filter ignored, search ignoring addresses or case, no email format check, email limit off by one, "your name" messages, no RSVP default, extra keys sent to `admin_create_user`, no row taken as a saved edit, the wrong RPC argument name, Remove without asking, Remove on your own page, no double-press guard, a taken address as a general failure, no address or focus after registering, "your flag" wording, an unanswered RSVP sent as attending, every field sent, the heading or details not refreshed, focus lost after removal, a removal failure not logged, no Try again, removed shown as active, a table frame that can't be focused, a flag alt repeating the name, the placeholder left in `admin.js`, the admin grid widening the page, a table frame that doesn't scroll, addresses that don't wrap on desktop, Remove not red): all 32 caught. 12 deliberate breaks to `007_admin_users.sql` (no admin check in each function, self-removal allowed, the email invitation not revoked, a link revoked instead of freed, a second removal giving a second use back, a revoked link touched, the new profile not registered, a bad RSVP accepted, the name not trimmed, anon allowed to execute): all 12 caught by `test_024_admin_users.sql`.
  - Checked by eye in light and dark themes, at 360 px and at desktop width, against a fake client: the list, a person's page, a removed person, the admin's own page, and "Register someone" with a taken address. The look test found that a wide table could push the admin page sideways on a phone; fixed in `.admin`. Not yet checked signed in on dev.

---

## [ISSUE-025] Admin — event date & theme

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss ran `tests/db/test_025_event_settings.sql` and `tests/manual/test_025_admin_theme.md` on dev, re-checking steps 2 and 4 after the sidebar fix; no migration needed)
- **Branch:** `issue/025-admin-theme`
- **Spec Reference:** SPEC.md § Theme Management
- **PR:** #28

### Description
Set the current year's event date, theme title, and description.

### Acceptance Criteria
- [x] The form is prefilled from current settings. Saving upserts the current year's row. *As built (ADR-038):* an update of what changed, or an insert when the year has no row yet; PostgREST's upsert is refused by the grants.
- [x] Title is required and ≤100 characters; description ≤1000. Limits are named constants mirrored by DB checks.
- [x] The sidebar reflects changes on the next load (A9).

### Tests
- **Test file(s):** `tests/js/test_025_admin_theme.js`, `tests/db/test_025_event_settings.sql`, `tests/manual/test_025_admin_theme.md`
- [x] JS: The date is required and must be valid; title and description limits are enforced.
- [x] SQL: An admin upsert works and bumps `updated_at`.
- [x] SQL: A member upsert is denied.
- [x] SQL: An over-length title is rejected.
- [x] Added (JS): limits counted by code point after trimming (100 and 1,000 emoji pass) and read from `001_schema.sql`'s checks; a date the sidebar couldn't show (years 0000–0099) is refused; a blank description is saved as `''` and line breaks are kept; every error at once; `buildThemeUpdate` sends only what changed and never `year`, `id` or `updated_at`; the load asks `current_event_year()` and reads that year's row with listed columns; save and create send exactly the allowed columns, ask for the row back and treat no row as a failure; loading, load failure with Try again, database text shown as text, field errors with focus, "Nothing to save" (tidying stray spaces), the next save compared with the last saved row, typing clears the confirmation, a double submit ignored, a failed save keeps the input and can be retried; a year with no row says so, creates it, then updates it; a create that hits the year's unique key says to reload; the Theme panel in `renderAdmin` instead of its placeholder; the sidebar shows what was saved on its next load, and the sidebar already showing is left alone.
- [x] Added (SQL): the admin's load (`current_event_year()`, then the row); a save of one field leaves the others; the description can be cleared; members' sidebars and `get_public_event_info()` read what was saved; a member, a deactivated admin and anon can't save, create or upsert; blank, 101-character and 101-emoji titles, a 1,001-character description and a null date are refused, while 100 emoji and 1,000 emoji fit; the admin can't change `year`, set `updated_at` or delete; PostgREST's upsert form is refused even for the admin, and creating an existing year hits the unique key (23505); on a fresh install the admin creates the calendar year's row and members read it.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_025_admin_theme.md`.

### Tasks
- [x] Write tests
- [x] Constraint migration (if not in 002): not needed; 001 and 002 already have everything
- [x] Theme panel UI
- [x] Run `tests/db/test_025_event_settings.sql` and `tests/manual/test_025_admin_theme.md` on dev (Boss)

### Notes
- Depends on: 013, 020.

- DB checks already enforce title 1–100 characters (not blank) and description ≤1000 (ISSUE-002). The form's constants must match.
- From ISSUE-003: the admin updates `event_date`, `theme_title` and `theme_desc` directly. `year` can't be changed, and settings can't be deleted.
- **As built (2026-12-06), ADR-038:**
  - `public/js/admin-theme.js` exports `renderThemePanel`, `validateThemeSettings`, `buildThemeUpdate`, `loadThemeSettings`, `saveThemeSettings`, `createThemeSettings`, `MAX_THEME_TITLE_LENGTH`, `MAX_THEME_DESC_LENGTH`, `THEME_COLUMNS` and `THEME_MESSAGE`. `admin.js` changed only by importing `renderThemePanel` into the `theme` entry of `ADMIN_PANELS`.
  - **Loading:** `rpc('current_event_year')`, then `event_settings` → `id,year,event_date,theme_title,theme_desc,updated_at`, `year=eq.<year>`, `maybeSingle()`. The intro names the year.
  - **Saving:** the year has a row → `update(<changed fields>).eq('year', year).select(…).maybeSingle()`; it has none → `insert({ year, event_date, theme_title, theme_desc }).select(…).maybeSingle()`. No row back is a failure. Nothing changed sends nothing. A create that hits the year's unique key (23505) says "just set up somewhere else, reload".
  - **Rules:** the date is required and must pass `formatEventDate` (so the sidebar can always show it); the title is required, ≤100 characters; the description is optional, ≤1,000; all trimmed and counted by code point. Reuses `fieldError` and `showFieldErrors` from `registration.js`.
  - **Feedback** (`role="status"`): "Saved. Your sidebar shows it now; everyone else sees it the next time they open or reload the site." After a save or create, the panel swaps the sidebar beside it for a new `renderSidebar()` (found by `SIDEBAR_ID`, now exported from `sidebar.js`), so the admin sees the change at once; other people's sidebars catch up on their next load (A9).
  - **Decisions beyond the issue text:** "upsert" is an update or a create (the grants refuse PostgREST's upsert); the admin's own sidebar is redrawn after a save (first built without this; changed after the Boss's dev test, below); no rule ties the date to the event year; the panel has its own module, `admin-theme.js`, rather than growing the shell.
  - No migration and no change to the sidebar.
- Results:
  - `tests/run.sh`: PASS 493/493 (44 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/test_035_test_server.sh`: PASS. `tests/db/run_local.sh`: PASS 7/7 SQL files, `test_025_event_settings.sql` included.
  - 18 deliberate breaks to `admin-theme.js` and `admin.js` (title limit 101, UTF-16 counting, no date check, no trimming, every field sent, extra keys copied into the update, no row back taken as success, no year filter, the year not asked for, extra keys in the insert, the baseline not moved, no double-press guard, no "reload" on a conflicting create, stray spaces not tidied, the placeholder left in `admin.js`, the sidebar redrawn on save, the "nothing set yet" notice left after creating, a form drawn after a failed load): all 18 caught. 6 deliberate breaks to the migrations (`year` or `updated_at` updatable, members allowed to update or create, a title limit of 101, no `updated_at` trigger): all 6 caught by `test_025_event_settings.sql`.
  - Checked by eye in light and dark themes, at 360 px and at 1280 px, against a fake client: the prefilled form, field errors, "Saved.", "Nothing to save" and a year with nothing set yet. Not yet checked signed in on dev.
- **First dev test (the Boss, 2026-12-06):** everything passed except one thing. A saved date didn't show on Home until a reload, because the member layout keeps one sidebar per page load and the panel left it alone (A9, as first built). SPEC § Theme Management says "immediately", so the panel now redraws the sidebar beside it after a save or create. `sidebar.js` exports `SIDEBAR_ID` for that.
  - Tests: the old "saving leaves the sidebar alone" test became four: a save redraws the sidebar in place with the new date and title, and the confirmation stays; a create redraws it too; a failed save or "Nothing to save" leaves it alone; with no sidebar on the page, saving still works. The two redraw tests failed before the change.
  - `tests/run.sh`: PASS 496/496 in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. Deliberate breaks: no redraw (2 tests fail), and a redraw on a failed save (1 test fails); both caught.
  - The manual checklist's steps 2 and 4 now expect the sidebar to change at once, and step 4 checks Home without a reload, which is what failed.

---

## [ISSUE-026] Admin — message moderation

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-06: the Boss ran `tests/db/test_026_moderation.sql` in the dev SQL Editor and `tests/manual/test_026_moderation.md` on dev; both passed)
- **Branch:** `issue/026-admin-moderation`
- **Spec Reference:** SPEC.md § Message Moderation, § Message Board (Admin moderation)
- **PR:** #32

### Description
The admin can delete any message, from the board or from the admin panel.

### Acceptance Criteria
- [x] A delete control appears on every message for the admin, both on the board and in a moderation list.
- [x] Deletion requires confirmation. Afterwards the message, its likes, and its feed entry are gone.

### Tests
- **Test file(s):** `tests/db/test_026_moderation.sql`, `tests/js/test_026_moderation.js`, `tests/manual/test_026_moderation.md`
- [x] SQL: An admin delete removes the likes and the `activity_feed` entry.
- [x] SQL: A member delete is denied.
- [x] JS: The delete control renders only for the admin.
- [x] JS: Cancelling the confirmation sends no request.
- [x] JS: A successful delete removes the message from the DOM.
- [x] Added (SQL): a member can't delete even their own message; a deactivated admin, a signed-in stranger and a bulk delete by a member delete nothing; anon is refused (42501); the admin's delete returns the id and leaves other messages and their likes alone; deleting it again returns no row; the admin can delete anyone's message; last year's messages can't be deleted through the API, even by the admin.
- [x] Added (JS): `deleteMessage` filters on the id only, asks for `id` back, rejects with Supabase's error, and rejects when no row comes back; the button's accessible name names the author ("Former member" for a removed one) and it sits after the meeple; the question names the author and says it can't be undone; focus moves to the next message's Delete, or the previous one's at the end; a failure keeps the message, shows an alert, logs the error and can be retried; no row back is a failure; presses while deleting are ignored (one question, one request), and the button stays focusable; the admin panel's Messages section replaces its placeholder, lists this year's messages newest first with Delete and without likes, the compose box or meeples, deletes from there, says when there are none, and registers its teardown; with the real stylesheet, in both themes on a 360 px phone, Delete is a 44 px target on the meeple's row in the theme's red, and a failure message wraps inside the message.
- [x] Manual (Boss, on dev, passed 2026-12-06): `tests/manual/test_026_moderation.md`.

### Tasks
- [x] Write tests
- [x] Board delete control
- [x] Moderation panel
- [x] Run `tests/db/test_026_moderation.sql` and `tests/manual/test_026_moderation.md` on dev (Boss)

### Notes
- Depends on: 016, 018, 020.
- From ISSUE-016 (ADR-033): on the board, add the delete control inside `renderMessage()`'s `.board-body` when `account.profile.role` is `admin`; `renderBoard` has `account`, so pass the role down. Each message is an `li.board-message[data-message-id]`; after a delete, remove it. If it was the last one, the board shows nothing rather than "No messages yet" until the next load, which is fine.
- From ISSUE-017 (ADR-036): each message now has a `.board-actions` row after its text, holding the meeple. Add the delete button to `messageControls(message)` in `renderBoard()` (it returns that row's controls; `renderMessage(doc, message, now, controls)` places them), only when `account.profile.role` is `admin`. The row wraps, so a second control fits on a phone. A message's likes go with it (`ON DELETE CASCADE`), so the delete needs nothing extra for them.
- **As built (2026-12-06), ADR-039:**
  - `public/js/moderation.js` exports `deleteMessage`, `renderDeleteControl`, `removeMessageFromList` and `MODERATION_TEXT`. `public/js/admin-messages.js` exports `renderModerationPanel` and `MODERATION_PANEL_TEXT`. `admin.js` changed only by importing `renderModerationPanel` into the `messages` entry of `ADMIN_PANELS`.
  - **Board:** `renderBoard()` adds Delete after the meeple in `messageControls()` when `account.profile.role` is `admin`, and takes a `confirm` option (default: the browser's). `loadCurrentYear` is now exported for the panel.
  - **Request:** `.delete().eq('id', id).select('id')`. No row back is a failure (RLS refused it, or it was already gone). Cancelling `confirm()` sends nothing. One request at a time; the button shows "Deleting…" and `aria-busy`, and isn't disabled, so focus stays.
  - **After a delete:** the message leaves that list, and focus moves to the next message's Delete (or the previous one's). Its id stays in the board's `shown` set.
  - **Panel:** this year's messages with `id,text,created_at,author:users(id,name,flag_url)`, paged like the board, each with Delete; an intro saying what a delete removes; "No messages this year." when empty.
  - **Styles:** `.login-submit` with `--btn-secondary` text and outline, a 44 px target, in the `.board-actions` row.
  - **No migration.** The grant, the `messages_delete` policy and the cascade were already there.
  - **Layout fix found by eye:** at 360 px, an error line first dragged Delete onto its own row, away from the meeple. Now `.moderation-delete` is `display: contents` and the error has `flex-basis: 100%`, so Delete stays beside the meeple and the error takes the line under both. A test checks it (it failed before the fix).
- Results:
  - `tests/run.sh`: PASS 617/617 (19 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/db/run_local.sh`: PASS 8/8 SQL files, `test_026_moderation.sql` included. `tests/test_035_test_server.sh`: PASS.
  - 21 deliberate breaks, each alone and then restored:
    - 18 to `moderation.js`, `messages.js`, `admin-messages.js`, `admin.js` and `styles.css`: no confirm; no row counted as success; no id asked back; no one-at-a-time guard; the button disabled while deleting; the failure not logged; the failure not shown; focus not moved; the label without the author; everyone treated as admin; Delete before the meeple; the deleted message left on the board; the placeholder left in `admin.js`; the panel not filtered to the year; the panel asking for likes; the panel not stopped on leave; no red in the stylesheet; a small touch target. All 18 caught.
    - 3 to the migrations: members allowed by the delete policy; likes not cascaded; anon granted DELETE. The first run caught 2. The third was a gap in the SQL test: anon's delete was still refused, because its WHERE clause also needs SELECT. The test now checks anon's grants directly, and it catches the break.
  - Checked by eye in light and dark themes, at 360 px and at 1280 px, against a fake client: the board with Delete beside each meeple, the admin panel's Messages section, and a failed delete.

---

## [ISSUE-027] Admin — bulk emails (RSVP follow-up, event reminder)

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-07: the Boss ran `tests/manual/test_027_bulk_email.md` on dev, on the branch with master merged in; all passed. No migration, no SQL test.)
- **Branch:** `issue/027-admin-bulk-email`
- **Spec Reference:** SPEC.md § Email Actions
- **PR:** #35

### Description
Manual, button-triggered emails: nudge non-responders, and remind attendees before the event.

### Acceptance Criteria
- [x] "RSVP follow-up" goes to active users with `no_response`. "Event reminder" goes to active users who are `attending`. *As built:* the follow-up is the Invitations panel's `selectNonResponders()`, so it includes people who signed in but haven't sent the registration form, marked in the list (ADR-037, ADR-043; for the Boss to confirm).
- [x] Shows the recipient count and list before sending and requires confirmation. Sending is disabled with zero recipients. *As built:* every name and address, in columns on a wide screen; the browser's `confirm()` names the email and the count; with nobody, the button reads "Nobody to email" and the section says why.
- [x] Subject and body are prefilled from templates (event date, location, site URL) and can be edited before sending. *As built:* the location is the landing page's (`LANDING_COPY.location`), as the data model has none. The wording is placeholder copy, marked "[Placeholder: …]", with a gold warning while any is left.
- [x] Sends through the ISSUE-022 mechanism and shows the result. *As built:* `buildBulkEmail()` builds the email, and a `RangeError` is shown as it is. Link mode opens the `mailto:` link and then offers it again, with copy and paste as a fallback. Copy mode shows the BCC list, subject and message with Copy buttons.

### Tests
- **Test file(s):** `tests/js/test_027_bulk_email.js`, `tests/manual/test_027_bulk_email.md`
- [x] `selectRecipients('rsvp_followup')` returns only active `no_response` users.
- [x] `selectRecipients('event_reminder')` returns only active `attending` users.
- [x] Deactivated users are excluded from both.
- [x] Templates fill in the event date and site URL.
- [x] Send is disabled with zero recipients and requires confirmation.
- [x] Added (JS): the follow-up is exactly `selectNonResponders()`; the reminder is sorted by name as people sort names (ties by id); `is_active` must be exactly `true`; not-coming guests get neither; the input is left alone; an unknown kind throws. Templates: the date with its weekday, the site address as given (local or live), the year in each subject, the date in the reminder's subject, the location (by default the landing page's, still marked); a missing date leaves a marked gap naming the Theme panel, never "null"; "[Placeholder: …]" present exactly while `placeholder: true`; plain text with `\n`. `loadEmailData` reads the Theme panel's columns for this year and `admin_list_users()` with `GUEST_COLUMNS`, gives a null date when there's no row, and rejects with the error as it came. The panel: loading; the intro; regions named by their headings; the count and list (the Invitations panel's wording and "hasn't sent the form" mark); prefilled, labelled, editable fields; the button names the count; the question names the email and count and mentions BCC; Cancel opens nothing; OK opens a `mailto:` with exactly the recipients in BCC and the subject and message as shown, trimmed and as edited; the link again and copy and paste afterwards; copy mode for a long list (no link opened, three read-only labelled fields, Copy uses the clipboard, Ctrl+C selection where it refuses); `buildBulkEmail`'s `RangeError` shown, with nothing asked or opened; blank subject or message pointed out by field, with focus; the placeholder warning, which follows typing and is repeated in the question; editing clears the result; a browser that refuses to open the link; the no-date notice with a link to the Theme panel; database text shown as text; a failed load with Try again; late answers after leaving ignored; this page's address without `baseUrl`; in `admin.js` instead of the placeholder; on a 360 px phone with the real stylesheet nothing overflows, every button is 44 px, the fields fill the form and Send keeps its own width, and the message box is tall enough to read.
- [x] Manual (Boss, on dev, passed 2026-12-07): `tests/manual/test_027_bulk_email.md`.

### Tasks
- [x] Write tests
- [x] Recipient selection and templates
- [x] Emails panel UI
- [x] Run `tests/manual/test_027_bulk_email.md` on dev (Boss)

### Notes
- Depends on: 020, 022.
- Email copy comes from CONTENT_CHECKLIST § RSVP Follow-Up / § Event Reminder (placeholders until delivered).
- From ISSUE-021 (ADR-037): the RSVP follow-up's recipients are `selectNonResponders(users)` from `public/js/admin-invitations.js` (active, `rsvp === 'no_response'`, sorted by name), fed by `loadGuests(client)` (`admin_list_users()` with `GUEST_COLUMNS`). Reuse it so the Invitations panel's non-responders and the follow-up's recipients can't disagree. It includes people who signed in but haven't sent the registration form (`registered_at` null); the Boss may narrow that (ADR-037).
- **As built (2026-12-06), ADR-043:**
  - **`public/js/admin-emails.js`** exports `renderEmailsPanel`, `selectRecipients`, `buildEmailDraft`, `hasPlaceholder`, `loadEmailData`, `EMAIL_KIND`, `EMAIL_TEMPLATES`, `EMAILS_TEXT`, `EVENT_LOCATION` and `PLACEHOLDER_MARK`. `admin.js` changed only by importing `renderEmailsPanel` (directly after the Theme import) into the `emails` entry. No migration, and no change to `admin-invitations.js`, `admin-theme.js`, `email.js` or `auth.js`.
  - **Reused, not copied:** `selectNonResponders`, `loadGuests`, `copyText` and `INVITATIONS_TEXT` (admin-invitations.js); `loadThemeSettings` (admin-theme.js); `buildBulkEmail` and `BULK_EMAIL` (email.js); `siteBaseUrl` (auth.js); `fieldError` and `showFieldErrors` (registration.js); `LANDING_COPY` (landing.js).
  - **Sending:** check that the subject and message aren't blank, then `buildBulkEmail()` (a `RangeError` is shown and stops there), then `confirm()`, then either `location.assign(mailto)` or the copy-and-paste fields. The panel writes nothing to the database and can't know whether the admin pressed Send.
  - **Templates:** `EMAIL_TEMPLATES[kind]` has `placeholder: true`, `subject(facts)` and `body(facts)`. The facts are the year, the event date as the sidebar writes it, `baseUrl`, and the landing page's location. Delivering the copy means rewriting them and setting `placeholder: false`. A test fails if any "[Placeholder: …]" is left once the flag is false.
  - **Stylesheet:** a new "Admin: Emails panel" section at the end of `styles.css`. The people sit in as many columns as fit, a gold bar marks leftover placeholders, and the copy-and-paste fields each have their Copy button.
  - **Decisions beyond the issue text (ADR-043), for the Boss:**
    - The follow-up includes people who signed in but haven't sent the form (the shared rule; narrowing `selectNonResponders` narrows both panels).
    - The location comes from the landing page's copy.
    - Placeholder text warns but doesn't block sending.
    - The reminder's subject names the date rather than "in 1 week".
    - After a link opens, **Copy and paste instead** is offered too, for Gmail in the browser.
    - An address `buildBulkEmail` refuses can only be corrected in Supabase (ADR-040: no email changes).
    - The admin gets the email too when their own RSVP matches.
- Results:
  - `tests/run.sh`: PASS 779/779 (56 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. Before the panel existed, every new test failed for the right reason: first the missing module, then, against an empty stub, 50 of 55 on behaviour. The 5 that passed against the stub are negative checks, and the deliberate breaks cover them.
  - 35 deliberate breaks, each alone and then restored, all caught:
    - 31 to `admin-emails.js`: the reminder ignoring `is_active`, or also taking `no_response`; the follow-up with a rule of its own; the reminder unsorted; an unknown kind accepted; the follow-up without the date; the reminder without the site address; a missing date shown as "null"; the placeholder flag off while the mark stays; a location not from the landing page; Send enabled with nobody to send to; a submit with nobody going on anyway; no confirmation; copy mode treated as a link; the `RangeError`'s message not shown; the edited subject ignored; the message not trimmed; editing leaving the old result; the warning not following typing; the question silent about placeholders; a late answer drawn after leaving; a load failure not logged; names set as HTML; no "hasn't sent the form" mark; no notice without a date; a refused link treated as opened; the link again without its `href`; `baseUrl` ignored; Copy never using the clipboard; editable copy fields; the first recipient dropped.
    - 1 to `admin.js`: the placeholder back.
    - 3 to `styles.css`: fields not stretched, Send stretched across the form, 32 px Copy buttons.
    - Before the breaks, a read-through found that nothing would catch the fields shrinking to their natural width. The field-width layout test was added then, and it catches both width breaks.
  - Checked by eye in light and dark themes, at 360 px and 1280 px, against a fake client: both sections loaded, the result after a press (link mode with copy and paste opened), copy mode with 97 guests, nobody to send to, and no event date. That found one flaw: in the people grid a short entry stretched to its row's height, which pushed its address down. Fixed with `align-content: start`. Headless Chrome won't lay a page out narrower than 500 px, so the 360 px look was checked in a 360 px container, and the layout tests use a 360 px iframe. Not yet checked signed in on dev.
  - Seen on the way, not changed (shared files): `copyText()`'s console warning on a refused clipboard says "Admin invitations: … the link is selected", which reads oddly when the Emails panel copies.

---

## [ISSUE-028] Admin — Start New Year (archive & reset)

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-09: the Boss applied `db/migrations/009_start_new_year.sql` to dev, ran `tests/db/test_028_new_year.sql` in the dev SQL Editor and `tests/manual/test_028_new_year.md` on dev, on the branch with master merged in; all passed. Dev is now on a 2026 event: the 2025 seed data won't run again and `test_005_seed.sql` fails there, as expected)
- **Branch:** `issue/028-start-new-year`
- **Spec Reference:** SPEC.md § Yearly Lifecycle (Archive + Reset)
- **PR:** #43

### Description
One admin action that archives the past year and resets the site for the next event.

### Acceptance Criteria
- [x] The admin enters the new year (defaults to current + 1), event date, theme title, and description, then must **type the year** to confirm. *As built:* **Start 2027** stays disabled until the confirmation box matches the year field, and the box's label names the year to type. The year must also be at most 5 years ahead (`MAX_YEARS_AHEAD`, the panel's typo guard). The date and theme start empty.
- [x] The `start_new_year(...)` RPC (admin only, single transaction):
  - inserts the new `event_settings` row
  - leaves old messages, likes, claims, and invitations in place but hidden (year-scoped queries)
  - clears every user's country and flag and resets RSVP to `no_response`
  - preserves accounts, roles, active status, and auth links

  *As built:* `db/migrations/009_start_new_year.sql`: `start_new_year(new_year, event_date, theme_title, theme_desc)`, `SECURITY DEFINER` with an empty `search_path`, EXECUTE for `authenticated` only. It checks for an active admin (42501), takes an advisory lock, refuses a year that isn't after `current_event_year()` (22023), trims the title and description, and lets the table's checks refuse a missing date (23502) or a bad title or description (23514). "Every user" includes removed people and the admin. It returns the new row, and has no exception handler, so any failure undoes everything.
- [x] Clearing countries creates no claims. Old flag files stay in storage as the archive.
- [x] Prior-year pending invitation tokens stop working. *As built:* `claim_membership` already accepted only this year's invitations (`005_membership.sql`, steps 3 and 4), so it's unchanged. Last year's invitations keep their status; they aren't revoked.

### Tests
- **Test file(s):** `tests/db/test_028_new_year.sql`, `tests/js/test_028_new_year.js`, `tests/manual/test_028_new_year.md`
- [x] SQL: A non-admin call is rejected.
- [x] SQL: A new year ≤ the current year is rejected.
- [x] SQL: After reset, `current_event_year()` returns the new year and current-year board, feed, and claims are empty, while old rows still exist.
- [x] SQL: All users have `no_response` and a null country and flag. User count, roles, and auth links are unchanged.
- [x] SQL: No claims are created by the reset.
- [x] SQL: A prior-year pending token is rejected by `claim_membership`.
- [x] SQL: A forced mid-transaction failure leaves everything unchanged. *As built:* a temporary trigger raises while the reset clears the profiles, and then, separately, while it adds the new year's row. Whichever step the function does second, one failure comes after the other step has happened. Both leave every settings row, profile, invitation, claim, message, meeple and stored file as it was.
- [x] Added (SQL): a removed admin, a signed-in stranger and anon are refused too; the same year, an earlier one and none are refused (22023); a missing date (23502), a blank, missing or 101-character title and a 1,001-character description (23514) are refused, changing nothing; the returned row is trimmed; the landing page's `get_public_event_info()` gives the new year; meeples are hidden too, for members and the admin; every invitation and this year's settings row are exactly as they were; names, addresses, roles, active status, sign-in links, invitations and `registered_at` are unchanged (one hash over every profile); signing in still finds each person's profile; the flag file is still in storage; last year's link refuses its second person after letting in the first before the reset; a new link, and a new email invitation to last year's address, work; a member's post and claim land in the new year; pressing Start again for the same year is refused; `SECURITY DEFINER`, empty `search_path`, argument names and return type; grants.
- [x] JS: Confirm is enabled only when the typed year matches. The default year is current + 1.
- [x] Added (JS): `parseYear` takes exactly four digits; `confirmationMatches` needs a year and ignores spaces; the year must come after this year and be at most `MAX_YEARS_AHEAD` ahead, with messages naming the years; `validateNewYearForm` uses `validateThemeSettings`'s messages and limits, with `start_new_year`'s argument names as keys, read out of the migration so the two can't drift; `startNewYear` makes one call with exactly four arguments and throws refusals as they came. The panel: loading; the intro and "What happens"; labelled fields with no `maxlength`; the confirmation's label and the button name the year and follow the year field; field errors by field, with focus, sending nothing; Enter with no match sends nothing; the call; the started view (the date as the sidebar writes it, the theme, focus on its heading, the form gone); links to the Emails, Invitations and Theme panels; the sidebar redrawn, never `retry()`; a remembered flag forgotten, a frozen profile left alone; typed text shown as text; busy and a second press ignored; failures keep what was typed and can be retried; 22023 says to reload; typing clears a failure; a failed load with Try again; in `admin.js` instead of the placeholder; on a 360 px phone with the real stylesheet nothing overflows and Start and the next-step links are 44 px.
- [x] Manual (Boss, on dev, passed 2026-12-09): `tests/manual/test_028_new_year.md`. **It moves dev to a 2026 event for good**: run it last.

### Tasks
- [x] Write tests
- [x] RPC migration
- [x] New Year panel UI
- [x] Apply `009_start_new_year.sql` on dev and run `tests/db/test_028_new_year.sql` in the SQL Editor (Boss)
- [x] Run `tests/manual/test_028_new_year.md` on dev, last (Boss)

### Notes
- Depends on: 016, 018, 021.
- From ISSUE-016: the board asks `current_event_year()` once per visit to the dashboard. A member with it open during the reset keeps seeing last year's list until they reload; RLS returns nothing more for the old year, and anything they post goes into the new year.
- From ISSUE-023 (ADR-042):
  - `create_email_invitations` counts an address as already invited only when it has a pending email invitation for **this** year. After the reset, last year's pending ones don't block re-inviting anyone, so nothing extra is needed here.
  - This issue's migration should add a row to the migration table in SETUP_SUPABASE.md Step 6, which ISSUE-023 added.
- Browsing archived years is out of scope (SPEC § Yearly Lifecycle).
- From ISSUE-003: the admin can insert the new year's `event_settings` row and clear profiles directly, but those are separate requests that can half-fail. Prefer one `SECURITY DEFINER`, admin-checked RPC that does it all in one transaction.
- From ISSUE-004: old flag files stay in each member's folder after the reset. The folder policies still let that member, or the admin, delete them, so the archive of flag files is best-effort, not protected. ISSUE-015's "delete the previous file" step won't touch them, because `flag_url` is null after the reset.
- From ISSUE-005: after Start New Year runs on dev, there's a 2026 event, so `db/seed/002_test_data_2025.sql` refuses to run again (ADR-019). Getting dev back to the 2025 test state would need a reset script, which hasn't been built.
- From ISSUE-025 (ADR-038): the new year's date, title and description follow the Theme panel's rules. Reuse `validateThemeSettings` and `MAX_THEME_TITLE_LENGTH`/`MAX_THEME_DESC_LENGTH` from `admin-theme.js` for them. After the reset, the Theme panel edits the new year's row, because it asks `current_event_year()` each time it opens; call `retry()` so the sidebar shows the new year too.
- From ISSUE-027 (ADR-043):
  - After the reset, everyone's RSVP is `no_response`, so the Emails panel's RSVP follow-up goes to every active guest. It's how returning guests hear about the new year, and the panel's hint says so. Consider pointing to it in the New Year panel's success message.
  - In `admin.js`, put this panel's import directly after the `admin-users.js` import, not next to `admin-emails.js`'s. Then the two lines can't collide.
  - `CLAUDE.md`'s list of admin panel files now names `admin-emails.js`. Add `admin-new-year.js` to the same line.
- **As built (2026-12-07), ADR-045:**
  - **`db/migrations/009_start_new_year.sql`** adds `start_new_year()` and changes no data. Nothing is deleted or moved, and `claim_membership` is untouched.
  - **`public/js/admin-new-year.js`** exports `renderNewYearPanel`, `startNewYear`, `validateNewYearForm`, `validateNewYear`, `confirmationMatches`, `parseYear`, `defaultNewYear`, `MAX_YEARS_AHEAD` and `NEW_YEAR_TEXT`.
  - **`admin.js`** changed only by importing `renderNewYearPanel` (directly after the Users import) into the `new-year` entry. `placeholderPanel` had no users left, so it and the header sentence about it are gone; `test_020`'s placeholder check passes with no placeholders.
  - **Reused, not copied:** `loadThemeSettings`, `validateThemeSettings`, `MAX_THEME_TITLE_LENGTH` and `MAX_THEME_DESC_LENGTH` (admin-theme.js); `fieldError` and `showFieldErrors` (registration.js); `renderSidebar` and `SIDEBAR_ID` (sidebar.js); `formatEventDate` (util.js). No change to any of those files.
  - **The sidebar, not `retry()`:** `retry()` is app.js's `refresh()`, passed in the view context. It reloads the account and redraws the whole page from "Loading…", which would wipe the started view and its pointer to the RSVP follow-up. So the panel swaps the sidebar, as the Theme panel does since ADR-038. Its one-line `refreshSidebar` repeats admin-theme.js's, which isn't exported.
  - **After the start:** the form gives way to "2027 has started", with the date and theme, and next steps linking to the Emails panel (the RSVP follow-up, ISSUE-027's note), the Invitations panel and the Theme panel.
  - **Stylesheet:** a new "Admin: New Year panel" section at the end of `styles.css`. The confirmation sits in a red-barred box, Start has Delete's red text and outline (greyed out while disabled), and the started view has the green bar.
  - **Docs:** ADR-045; README § Admin: New Year panel, with tested SQL for a wrong year or a year started too early; SETUP_SUPABASE.md Step 6's migration table, test list and access table; CLAUDE.md's panel list.
  - **Decisions beyond the issue text (ADR-045). The Boss kept all five (2026-12-07):**
    - At most 5 years ahead (`MAX_YEARS_AHEAD`), a typo guard in the panel only.
    - The date and theme start empty, not copied from this year.
    - Removed people are reset too, so someone brought back later starts the year clear.
    - Last year's invitations keep their status rather than being revoked.
    - Start is a red button, like Delete.
- Results:
  - `tests/run.sh`: PASS 865/865 (32 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12. Before the panel existed, the new module failed to load.
  - `tests/db/run_local.sh`: PASS 12/12. Before the migration existed, test_028's setup passed and its first check failed on the missing function.
  - `tests/deploy/test_030_deploy.sh` (local mode): PASS 123/123.
  - Checked by eye against a fake client, light and dark, at 1100 px and 520 px: the form ready to start, field errors, and the started view.
  - Deliberate breaks, each alone and then restored, all caught:
    - 18 to `009_start_new_year.sql`: no admin check; the same year allowed; no year allowed; an exception handler that carries on past a failed profile reset; the flag, the RSVP or the country kept; only active profiles reset; the title not trimmed; the description trimmed of spaces only; last year's invitations revoked; everyone made to re-register; last year's messages deleted; not `SECURITY DEFINER`; no grant to `authenticated`; a grant to anon; no row returned.
    - 36 to the panel: 33 to `admin-new-year.js` (the default year not + 1; any number of digits; the confirmation ignoring the year field, or not needing a year; the same year allowed; no typo guard; theme errors ignored; extra keys sent; a refusal swallowed; the wrong function name; Start always on; a submit with no match going ahead; no busy guard; typing re-enabling Start mid-call; Start left busy after a failure; 22023 not told apart; a failure not logged; the sidebar not redrawn; no Emails step; the title set as HTML; no focus on the heading; the form kept after starting; a remembered flag kept, or forgotten on a frozen profile; the confirmation's label not following the year; Start not naming the year; the year field starting at this year; a load failure not logged; no "can't be undone" line; field errors not shown; the date as a text box; the confirmation autocompleting; no busy label), 1 to `admin.js` (the placeholder back), 2 to `styles.css` (next-step links under 44 px, the year box overflowing a phone).
  - Not yet run on dev: the migration, the SQL test in the SQL Editor, or the manual checklist.

---

## [ISSUE-029] Responsive design & accessibility pass

- **Type:** Enhancement
- **Status:** Complete (PR #44 merged 2026-12-12: the Boss reviewed it and found it good. No migration. The real-phone check waits for the acceptance test before production.)
- **Branch:** `issue/029-responsive-a11y`
- **Spec Reference:** SPEC.md § Responsive Design; COLORS.md
- **PR:** #44

### Description
Make the whole site work well on phones and tablets, and be usable with a keyboard and screen reader.

### Acceptance Criteria
- [x] Layout works from 320 px to desktop with no horizontal scroll. Below 768 px the sidebar becomes a banner or expandable section, and the feed and board stack or tab.
- [x] Touch targets ≥44 px. Visible focus states. Popovers and menus are keyboard-operable. Every image has alt text and every input has a label.
- [x] Text and link contrast meets WCAG AA in both themes. Failing tokens are **reported to the Boss with suggested values**, not silently changed. (Reported 2026-12-09; the Boss chose the values. See Notes.)

### Tests
- **Test file(s):** `tests/js/test_029_a11y.js`, `tests/manual/test_029_responsive_a11y.md`
- [x] Contrast ratios computed from the CSS tokens are ≥4.5:1 for primary text, secondary text, links, and button labels. (Also 3:1 for the focus ring, field borders and icons, apart from the meeple colours the Boss kept, and a check that every text colour in `styles.css` is one of those checked.)
- [x] Every `<img>` in the rendered views has `alt`; every input has an associated label. (And every button and link a name.)
- [x] No click handlers sit on non-interactive elements (scan of the rendered DOM). (And every `aria-expanded` disclosure is a button.)
- [x] Added: no sideways scrolling at 320, 375, 768, 1024 and 1280 px; touch targets ≥44 × 44 px at 320 px; the site's focus ring on every control a keyboard reaches. In every view, run for real.
- [x] Manual checklist: iPhone SE width, iPad, and desktop, in both themes. (`tests/manual/test_029_responsive_a11y.md`: layout at five sizes in phone mode, keyboard only, VoiceOver, colours. The real-phone check waits for the acceptance test before production.)

### Tasks
- [x] Write tests
- [x] Responsive CSS pass
- [x] Accessibility fixes
- [x] Palette report (the Boss's decisions, 2026-12-09)

### Notes
- Depends on: 010, 013–019.
- **As built (2026-12-09, ADR-047):**
  - **test_029** runs the real app (`startApp`) in an iframe holding `index.html`'s markup and the real stylesheet. The fake Supabase client is full of long names, addresses and an unbroken URL. It checks 17 views: the signed-out, registration, "not on the guest list" and "can't reach" views, the dashboard (again with the theme opened and the likers showing), Rules, Profile, and every admin panel, including a person's page and Register someone. 126 tests. README § Phones, keyboards and screen readers says what a new view needs.
  - **Found and fixed:**
    - the logo link was 40px, now at least 44px square;
    - an RSVP choice's label was 40px tall with a dead gap beside the radio, so "the whole row is the target" wasn't true. The label now fills the row, and its `::after` covers the radio;
    - the Users table's name links (18px) and the Flags panel's (24px) are now 44px tall;
    - the Users table's links showed only the browser's thin focus ring. `:where(:focus-visible)` now gives any control without its own the site's ring;
    - the meeple likers stuck out past a 320px screen (they fitted only by the width of the scrollbar). Their `max-width` is now `min(18rem, 100vw - 7rem)`;
    - `createInfiniteScroll` built its status line with the global `document` and checked `instanceof Element`, so it failed in any other document. It now uses the sentinel's own document.
  - **The palette report.** The preliminary table (below) compared every token with every background. Against real use, the text failures are three dark-theme colours: `--text-link` (4.10:1 on cards, 3.72:1 on `--bg-subtle`), `--btn-secondary` as a label (3.99:1), and `--btn-secondary-hover` (2.61:1, darker on hover). **The Boss approved** (2026-12-09) the suggested lighter shades: `#528DE2`, `#DF6767`, and `#E47F7F`, which brightens on hover. The meeple icons fall short of 3:1 (`--meeple-inactive` 1.74:1 light and 2.24:1 dark; light `--meeple-active` 2.59:1 hovered). **The Boss kept them as they are** (ADR-036); test_029 lists them as accepted shortfalls. COLORS.md § Contrast records all of this.
  - **The preliminary table, corrected:** `--text-muted` is used as text only on disabled controls, which WCAG exempts. White text on the dark buttons never occurs: those buttons are outlined, and the one filled button (the landing page's) has large text, which needs 3:1.
  - **Kept as they were:**
    - ISSUE-009's outlined Log out and Try again: `--btn-primary` didn't change.
    - ISSUE-026's Delete still asks with the browser's own `confirm()`, which keyboards and screen readers already handle. A site-styled dialog would be more code for no gain.
- Preliminary contrast check of COLORS.md, as ratios against the 4.5:1 AA target (superseded by the palette report above):

  | Theme | Pair | Ratio |
  |-------|------|-------|
  | Light | `--text-muted` on card | 3.45:1 |
  | Light | `--text-muted` on page | 3.19:1 |
  | Dark | `--text-link` on card | 4.10:1 |
  | Dark | white text on `--btn-primary` | 4.06:1 |
  | Dark | white text on `--btn-secondary` | 4.18:1 |

- From ISSUE-009: because of the dark `--btn-primary` ratio above, ISSUE-009's buttons (Log out, Try again) are outlined rather than filled. Fill them if the palette changes. The header, nav and message views were checked at 360 px in both themes.
- From ISSUE-010: in the dark theme, the logo's black ring nearly disappears against the background. That's the artwork, not the CSS; raise it with the Boss when the final logo is delivered. (Still open: the final logo hasn't arrived.)
- From ISSUE-011: review the login panel with a screen reader (manual checklist C5):
  - the feedback line is a `role="status"` region that's always present;
  - a failed sign-in from the URL is a `role="alert"` paragraph present on first render;
  - the email field's error uses `aria-invalid` plus `aria-describedby`.
  Checked visually at 360 px in both themes. Error and confirmation lines use a coloured bar, not coloured text.
- From ISSUE-017 (ADR-036): `--meeple-inactive` is faint against the cards (about 1.7:1 in light, 2.2:1 in dark), below WCAG 1.4.11's 3:1 for graphics; the count and the pill outline keep the button findable. Review with the palette. (Reviewed: kept.) Also check the meeple's likers tooltip with a screen reader (`role="tooltip"`, `aria-describedby`; manual checklist C3) and on a real phone (a tap opens it, a tap elsewhere closes it; phone mode in A2 for now).
- From ISSUE-026 (ADR-039): the admin's Delete asks with the browser's own `confirm()`. If the pass wants a site-styled dialog instead, `renderDeleteControl()` takes `confirm` as an option, so a custom one can be passed in. After a delete, focus moves to the next message's Delete (`removeMessageFromList`). (Kept: see As built.)

---

## [ISSUE-030] Production deployment

- **Type:** Feature
- **Status:** In Progress (part 1, the build script, the security headers and their tests, merged in PR #38 on 2026-12-07. Part 2 merged in PR #45 on 2026-12-12: Facebook off for launch (ADR-048), the launch checklist in two phases, and `wrangler.jsonc` pointing at prod. The `workers.dev` site now runs on the prod project. Phase 1 (rows A1–A13) is done, 2026-12-12. Phase 2 (domain, `workers_dev`, the event, Part B) waits for the content.)
- **Branch:** `issue/030-production-deployment`
- **Spec Reference:** SPEC.md § Tech Stack, § Configuration; SETUP_CLOUDFLARE.md; SETUP_SUPABASE.md; DECISIONS.md ADR-003
- **PR:** #38 (part 1); #45 (part 2)

### Description
Stand up the production Supabase project and put the Cloudflare site on the custom domain. The site is an assets-only Worker that serves `public/` (ISSUE-034, ADR-030), with `config.js` generated at deploy time (ADR-003).

### Acceptance Criteria
- [ ] The prod Supabase project has:
  - migrations and storage
  - the admin seed only, with **no test data**
  - Google auth (Facebook is off for launch, ADR-048)
  - Site URL and redirect URLs
  - Gmail SMTP
  - the email templates
  - publishable and secret API keys, with the legacy keys deactivated (SETUP_SUPABASE.md Step 3)
- [ ] The Worker, connected to GitHub with production branch `master` in ISSUE-034, is on the custom domain with SSL.
- [ ] The Worker's build command is `sh scripts/write-config.sh`. `wrangler.jsonc` already serves only `public/`. The script writes `public/config.js` from the build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. It fails the build if either is missing, or if the key is a secret key (`sb_secret_…`).
- [ ] A `public/_headers` file sets a Content-Security-Policy (self + the pinned CDN + Supabase origin), `X-Content-Type-Options`, `Referrer-Policy`, and `frame-ancestors 'none'`.
- [ ] SETUP_CLOUDFLARE.md and SETUP_SUPABASE.md are updated to match reality.

### Tests
- **Test file(s):** `tests/deploy/test_030_deploy.sh`, `tests/manual/test_030_launch.md`
- [x] `scripts/write-config.sh` writes a valid `public/config.js` from env vars and correctly escapes quote characters in values. It exits non-zero when either variable is missing, or when the key starts with `sb_secret_`.
- [x] `git grep` finds no secret key (`sb_secret_`), legacy `service_role` key, or other secret in the repo.
- [ ] Against production (written as test_030's URL mode; the Boss runs it on a preview, then on prod):
  - `/` and `/config.js` return 200
  - `/documentation/`, `/db/`, `/tests/`, `/scripts/` return 404
  - security headers are present
- [ ] Manual smoke checklist on prod (written: `tests/manual/test_030_launch.md` Part B, after its Part A setup steps):
  - invite link → register
  - magic link and Google sign-in
  - post and like
  - each admin panel
  - on a real phone: the layout (ISSUE-029) and a flag upload from the photo library (ISSUE-036), rows B10–B11

### Tasks
- [x] Write tests (test_030's local and URL modes, and `tests/manual/test_030_launch.md`)
- [x] `scripts/write-config.sh` and `public/_headers` (as built, `_headers` is generated from `scripts/_headers.template` at build time, ADR-044)
- [x] Take Facebook out of `LOGIN_PROVIDERS` for launch, test first (ADR-048, the Boss, 2026-12-12)
- [x] Launch checklist: two phases, ISSUE-033 folded in, real-phone rows
- [x] Phase 1 (Boss): provision prod Supabase (rows A1–A9; done 2026-12-12, prod is `sogtspuqtxhhoqslbcou`)
- [x] Phase 1: `wrangler.jsonc`'s two `SUPABASE_URL` lines to prod (Claude, done 2026-12-12, A10a), and the Worker's build variables (Boss, done 2026-12-12, A10b), then the preview checks (A10c) and merging part 2 (A10d, PR #45 merged 2026-12-12)
  - A10c passed 2026-12-12 on `https://38fe437d-boardgameolympics.gwpage.workers.dev` (commit `01ddeee`). test_030 URL mode passed 23/23, warning only about placeholder copy, and test_033 passed 15/15. Through the preview's `/api` with its `config.js` key, prod has Google on, Facebook off, email on, sign-ups allowed and email confirmation on. `get_public_event_info()` returns no event, so there's no test data. Anon can't read `users` (42501). The first two preview builds failed with "name different projects": the Build → Variables and secrets list still held dev's values until the Boss fixed it.
- [x] Phase 1 (Boss): rows A11–A13 on the `workers.dev` address (Phase 1 done 2026-12-12)
  - A11 passed 2026-12-12 on `https://boardgameolympics.gwpage.workers.dev`, after master's build of `950d613` succeeded: test_030 URL mode 23/23 (placeholder warning only) and test_033 15/15. Through its `/api`, prod shows Google and email on and no event yet.
  - A12 (2026-12-12): the Boss switched the repo secrets `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to prod. No hand-run of the workflow showed in Actions that day, so the first ping with prod's secrets is the scheduled run on 2026-12-13 at 09:23 UTC. Check it went green. Dev gets no pings from now on.
  - A13 (2026-12-12): the Boss signed in as the admin on the `workers.dev` address, and the dashboard and the Admin link were there, so prod's sign-in, its redirect URLs and the admin seed work. No invitations and no event yet.
- [ ] Phase 2: content done (ISSUE-040, PR #46 merged 2026-12-12; the Boss kept the development images the same day), domain attached, event set (rows A14–A18), then Part B
- [ ] Update setup docs to match what the dashboards really showed

### Notes
- Depends on: 001–029, 032.
- The Boss performs the dashboard and DNS steps. Claude prepares the files, checklists, and doc updates.
- **Decided 2026-12-12 (the Boss), at the start of part 2:**
  - **Prod now, content after.** Set prod up behind the `workers.dev` address now (Phase 1). Attach the domain, set the event and send invitations only once nothing is a placeholder (Phase 2). In Phase 1, prod's Redirect URLs also list `https://<worker>/**`, so the admin can sign in there; row A17 removes it.
  - **Facebook off for launch** (ADR-048). It was never set up, even on dev, and its app can't go Live without the legal pages. Google and the magic link remain.
  - Still open, at row A17: `workers_dev` for launch. Recommended off, once the domain survives a deploy.
- **Moving the keep-alive to prod (row A12) leaves dev unpinged.** It pauses after about a week without use; Restore in its dashboard brings it back. Pinging both would need a new issue.
- **Intermittent test_030 failure (2026-12-12), twice in about ten local runs on the part 2 branch.** The second time it was caught: section 4, "index.html reaches the landing page under the CSP", with "no request for /assets/images/logo-landing.png within 30s. Offline? jsDelivr must be reachable." The other 158 checks passed, including no CSP violations. That check loads supabase-js from jsDelivr, and `headers_server.py` already has ISSUE-035's longer listen queue, so the cause isn't known yet: a slow CDN fetch, or something else in Chrome. This branch doesn't touch that check, the server or anything it loads. Worth a bug issue of its own.
- As built in part 1 (ADR-044, 2026-12-06):
  - `scripts/write-config.sh` writes `public/config.js` **and** `public/_headers` (both gitignored) from the build variables. `_headers` comes from `scripts/_headers.template`, with the exact Supabase origin filled in, so the CSP always matches the project that build's `config.js` names. It also refuses a legacy JWT key, a URL with anything after the host, whitespace and the example placeholders, and never prints the key. An optional argument sets the output folder; the tests always use a temp folder.
  - The CSP allows supabase-js by its exact jsDelivr URL. Upgrading supabase-js, or editing the inline theme script in `index.html`, now also means editing the template. test_030 fails and prints the new value until then (README § Upgrading the Supabase JS client).
  - `tests/deploy/test_030_deploy.sh` local mode (123 checks, needs macOS and Chrome): write-config under dash, sh and `bash --posix`; the generated CSP against `index.html`'s hash and CDN URL; a grep of `public/` for anything the CSP would block; the landing page in headless Chrome under the CSP (via `tests/deploy/headers_server.py`, with 0 violations); and a secret scan of the working tree and all git history. URL mode (`test_030_deploy.sh https://…`) runs test_034, then checks `/config.js`, the headers and that `/_headers` is a 404. Leftover placeholder copy only warns.
  - Not yet checked: URL mode against real Cloudflare, and signed-in pages under the CSP. For the smoke checklist: keep DevTools' console open on every signed-in page (dashboard, profile with a flag upload and replace, rules, each admin panel) and look for "Content Security Policy" errors.
  - Decisions to confirm at launch: HSTS (none yet; suggested `max-age=31536000` once HTTPS on the domain is stable), and whether previews use dev's build variables (recommended, so a preview never writes to the production database).
  - For ISSUE-033: with the `/api` proxy, `connect-src` and `img-src` become `'self'`. Remove `__SUPABASE_ORIGIN__` from the template, `write-config.sh`'s check that it's there, and test_030's expectation of the origin in both directives. Cloudflare doesn't apply `_headers` to responses the Worker script makes. (Done in ISSUE-033's PR. It also makes previews use the project in `wrangler.jsonc`'s `vars.SUPABASE_URL`, the same as production, which settles the previews question below. The Boss accepted previews on prod for now, 2026-12-07; a Wrangler environment for previews can come later.)
- From ISSUE-006 (ADR-020): the CSP must allow the inline theme script in `index.html` by its `sha256-…` hash, not `'unsafe-inline'`. Hash the exact text between `<script>` and `</script>`, whitespace included. Consider a test that recomputes the hash and checks `_headers` contains it, so an edit to the script can't silently break the theme on prod.
- From ISSUE-007 (ADR-021): the CSP's `connect-src` must allow the Supabase project origin (`https://<ref>.supabase.co`). A bad `config.js` on prod shows "Board Game Olympics can't start", not a blank page. The deploy test that fetches `/config.js` could also check it contains `sb_publishable_` and no `sb_secret_`.

- Apply migrations per SETUP_SUPABASE.md Step 6. Before any invitations go out, the admin sets the event date and theme, which creates the first `event_settings` row. Rows created earlier would be stamped with the calendar year (ADR-008).
- From ISSUE-005: on prod, apply **only** `db/seed/001_admin.sql` (SETUP_SUPABASE.md Step 7). Never apply `002_test_data_2025.sql`. Its guard can't recognise a new prod project that has no event yet. Then sign in as gwpage@gmail.com to link the admin profile.
- From ISSUE-034 (ADR-030):
  - Decide `workers_dev` for launch, in `wrangler.jsonc`, not the dashboard. Turning it off doesn't turn off preview URLs.
  - After attaching the custom domain in the dashboard, push a commit and check the domain survives the deploy. If a deploy drops it, declare it in `wrangler.jsonc` (`routes` with `custom_domain: true`). Then keep `workers_dev` explicit, because its default becomes `false` once routes exist.
  - `public/_headers` works on Workers static assets: up to 100 rules, 2,000 characters per line. Workers reads the file and doesn't serve it.
  - `tests/deploy/test_034_workers_site.sh` already checks `/` and the repo-only 404s. test_030 can call it, then add `/config.js` and the headers.
- From ISSUE-010 (ADR-024):
  - The production domain is **`boardgameolympics.net`** (the Boss, 2026-11-16). `index.html`'s `og:url` and `og:image` already use it, and SETUP_CLOUDFLARE.md / SETUP_SUPABASE.md name it. Check that `https://boardgameolympics.net/assets/images/og-image.png` loads once deployed.
  - Before going live, nothing marked `data-placeholder` or `placeholder: true` should remain. README § Placeholder content has the `grep`; consider making it a deploy check.
- From ISSUE-011 (ADR-025, SETUP_SUPABASE.md Step 4), on the **prod** project:
  - URL Configuration: Site URL `https://boardgameolympics.net`, Redirect URLs `https://boardgameolympics.net/**`. Add `www` too, or redirect it to the bare domain.
  - Custom SMTP, and the Magic Link, Confirm signup and Invite templates branded, linking with `{{ .ConfirmationURL }}`.
  - Google consent screen **In production**, with `boardgameolympics.net` and `<ref>.supabase.co` as authorized domains.
  - Facebook: `email` permission, privacy policy and data-deletion URLs (CONTENT_CHECKLIST § Legal Pages), app **Live**, provider switched on. Otherwise remove it from `LOGIN_PROVIDERS` before launch, because its button would lead to a Supabase error page.
  - After deploying, smoke-test one Google and one magic-link sign-in on prod with a real invitation. `tests/manual/test_011_sign_in.md` is written for dev, but its rows 1–4 and 9–10 apply.
- From ISSUE-015 (ADR-035): flags are `<img>`s from `https://<ref>.supabase.co/storage/v1/object/public/flags/…`, so the CSP's `img-src` needs the Supabase origin (or `'self'` only, once ISSUE-033's proxy serves them). Uploads go to the same origin under `connect-src`. Nothing needs `blob:`: the upload measures pictures with `createImageBitmap` and never shows a `blob:` URL. Add a flag upload and a replace to the prod smoke checklist (`tests/manual/test_015_flag_upload.md` rows 3 and 6).
- From ISSUE-023 (ADR-042): apply `008_email_invitations.sql` on prod along with the others (SETUP_SUPABASE.md Step 6 now lists every migration in a table). Supabase caps how many emails a project sends an hour. Check that limit (Authentication → Rate Limits) before sending a large batch of invitations. Past it, sends fail and those invitations stay pending, so they can be sent again later with Send again.
---

## [ISSUE-031] Supabase keep-alive

- **Type:** Feature
- **Status:** Complete
- **Branch:** `issue/031-supabase-keepalive`
- **Spec Reference:** SETUP_SUPABASE.md § Project Pausing; SPEC.md § Design Principles (Cheap to run); DECISIONS.md ADR-004
- **PR:** #14

### Description
Free-tier projects pause after 7 idle days. The site sits idle for months between events, so the first visitor of the season would hit errors. Per ADR-004, a scheduled GitHub Actions job pings the project every 3 days.

### Acceptance Criteria
- [x] `.github/workflows/keepalive.yml` runs on a schedule at least every 3 days and `curl`s `get_public_event_info` using the publishable key from repo secrets. The key is sent in the `apikey` header only (ADR-014).
- [x] A failed ping fails the workflow, and GitHub emails the owner. (The script exits non-zero and nothing swallows it, both tested. The email is GitHub's default for a failed run. No run has failed yet, so it hasn't been seen.)
- [x] The workflow also supports `workflow_dispatch`, so it can be run by hand after re-enabling.
- [x] SETUP_SUPABASE.md § Project Pausing documents the repo secrets and the re-enable procedure.

### Tests
- **Test file(s):** `tests/deploy/test_031_keepalive.sh`
- [x] The ping script exits 0 against dev with valid settings.
- [x] It exits non-zero on a bad URL or key.

### Tasks
- [x] Write tests
- [x] Ping script and workflow
- [x] Add `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` repo secrets (Boss)
- [x] Document in SETUP_SUPABASE.md

### Notes
- Depends on: 003, 032.
- The repo is **public** (checked 2026-11-13), so GitHub disables scheduled workflows after 60 days with no repo activity. Between events, expect an email from GitHub roughly 2–3 times a year. Then open Actions → keepalive → Enable workflow, and run it once by hand.
- From ISSUE-003: the ping target `get_public_event_info()` exists and is callable by `anon` (ADR-016).
- As built:
  - `scripts/keepalive.sh` does the ping; the workflow only fetches the repo and runs it. Success means HTTP 200 and a JSON array. `[]` (no event yet) counts, because the database answered. Anything else exits non-zero with a message saying what to do. It refuses a URL that isn't `https://` and any key that isn't `sb_publishable_…`, before sending anything. It never prints the key or the response, because the repo's Actions logs are public.
  - The schedule is `23 9 */3 * *`: days 1, 4, … 31 of each month, never more than 3 days apart.
  - The workflow uses no actions, not even `actions/checkout`. The runner's own `gh repo clone` fetches the repo, with a read-only token, and works if the repo is ever made private.
  - One project is pinged: dev for now. ISSUE-030 must change both repo secrets to production.
- Results: `tests/deploy/test_031_keepalive.sh` PASS 42/42, including the 3 checks against dev. 13 deliberate breaks to the script and workflow were all caught.
- **Live on GitHub: done.** PR #14 merged 2026-12-05. The Boss added the two repo secrets and ran the workflow by hand from `master`; it passed (confirmed 2026-12-05). The first scheduled run is due 2026-12-07 at 09:23 UTC. If that run fails or is missing, check Actions → keepalive.

---

## [ISSUE-032] Switch to publishable and secret API keys

- **Type:** Enhancement
- **Status:** Complete
- **Branch:** `issue/032-new-api-keys`
- **Spec Reference:** SPEC.md § Configuration; SETUP_SUPABASE.md § Step 3; DECISIONS.md ADR-014
- **PR:** #4

### Description
Supabase is deprecating the legacy JWT-based `anon` and `service_role` API keys "by the end of 2026". Their replacements are the **publishable** key (`sb_publishable_…`) for the browser and **secret** keys (`sb_secret_…`) for server-side code. The setup guide, spec, ADRs and several open issues still say to use the legacy keys, and `config.example.js` names its key `SUPABASE_ANON_KEY`. No code reads the config yet (ISSUE-007 is open), so switching now costs only renames.

### Acceptance Criteria
- [x] SETUP_SUPABASE.md Step 3 explains publishable vs secret keys and where each one goes. It also covers where to find them in the current dashboard, how to create them on a project that has only legacy keys, and how to deactivate the legacy keys.
- [x] `public/config.example.js` defines `CONFIG.SUPABASE_PUBLISHABLE_KEY` in place of `SUPABASE_ANON_KEY`.
- [x] The following use the new key names: SPEC § Configuration, README, ADR-002/003/004, and open issues 007, 022, 030 and 031. ADR-014 records the decision.
- [x] No doc tells the reader to fetch or use a legacy key. `anon`, `authenticated` and `service_role` remain wherever they mean the Postgres roles, which are unchanged.

### Tests
- **Test file(s):** `tests/js/test_001_harness.js`
- [x] `public/config.example.js` defines exactly `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, both obvious placeholders.
- [x] Manual: `git grep -nE "ANON_KEY|anon key|service_role key"` finds only historical notes.

### Tasks
- [x] Update the config test, then `config.example.js`
- [x] Rewrite SETUP_SUPABASE.md Step 3, and the README setup steps
- [x] ADR-014; amend ADR-002/003/004; update SPEC § Configuration
- [x] Update open issues 007, 022, 030, 031

### Notes
- Depends on: 001.
- Supabase gives no exact removal date beyond "by the end of 2026". Source: https://supabase.com/docs/guides/getting-started/api-keys
- The Postgres roles are unchanged. A publishable-key request runs as `anon` when signed out and as `authenticated` when signed in. A secret-key request runs as `service_role`. RLS policies and grants (ISSUE-002/003) need no change.
- **Boss action (dashboard, before the end of 2026):** on dev, and on prod once it exists, create the new keys if they're missing, then deactivate the legacy keys (SETUP_SUPABASE.md Step 3). Nothing in the repo uses the legacy keys, so deactivating them breaks nothing.
- Verified: `tests/run.sh` passes 34/34. The manual `git grep` finds only historical notes and explanations of the legacy keys. No SQL changed, so the DB tests are unaffected.

---

## [ISSUE-033] Same-origin Supabase proxy & ad-blocker message

- **Type:** Enhancement
- **Status:** Complete (dev acceptance passed 2026-12-12: both deploy tests passed against the branch's preview, and the Boss ran `tests/manual/test_033_ad_blocker.md` with AdGuard's option on, Part A on dev and Part B on the preview; all passed. No migration. PR #42.) The Boss approved the SPEC § Design Principles amendment and ADR-026 as written on 2026-12-07. (It was Blocked on ISSUE-012's PR, because both change how `app.js` loads the membership.)
- **Branch:** `issue/033-same-origin-api-proxy`
- **Spec Reference:** SPEC.md § Design Principles ("No custom backend", amended by this issue), § Configuration, § Project Structure; DECISIONS.md ADR-003, ADR-021
- **PR:** #42

### Description
Some ad blockers filter traffic at the system level. AdGuard is one: its Mac, Windows and Android apps have a **Block third-party Authorization header** option. A blocker like that removes the `Authorization` header from the browser's requests to `<ref>.supabase.co`, because that is a different site from the page. Sign-in still works, but every database request after it runs as signed out (`anon`). So a signed-in guest sees "Can't reach Board Game Olympics", and Try again doesn't help. This was found on 2026-11-17 during ISSUE-011's manual test. Guests are likely to run blockers like this, and they shouldn't have to turn them off to use the site.

Two parts:
1. **Proxy.** A small Worker script on the site's own domain, at `/api/*`, passes requests on to Supabase. The browser only ever talks to its own origin, so nothing is third-party and nothing gets stripped.
2. **Message.** If a signed-in visitor's request still comes back as signed out, the site says that something on their device, probably an ad blocker, is the likely cause, and how to fix it. Today it just says "Can't reach…".

### Acceptance Criteria
- [x] On the deployed site, the page sends every Supabase request (auth, database, storage, Edge Functions) to its own origin under `/api/`. The only trips to `*.supabase.co` are OAuth's redirects, which are page navigations. (Built: `config.js` gets `'/api'`, and the CSP's `connect-src` is `'self'`. Checked on a preview by the Boss: manual checklist row B3.)
- [x] The proxy:
  - forwards only Supabase's API paths (`auth/v1`, `rest/v1`, `storage/v1`, `functions/v1`), to the project named in the Worker's runtime variable `SUPABASE_URL`. Anything else gets a 404 without Supabase being contacted, so it is not an open proxy;
  - keeps the method, path, query string, body and request headers. The exceptions are `Cookie`, because the site's own session cookies must never leave it, and hop-by-hop headers;
  - returns Supabase's status, headers and body unchanged, including redirects (OAuth's 302 to Google), and caches nothing;
  - never logs request headers or bodies;
  - has no dependencies and no build step of ours.
- [x] With AdGuard's **Block third-party Authorization header** on, Google and magic-link sign-ins on the deployed site end on the right view: "not on the guest list", or the dashboard for a linked profile.
- [x] A signed-in visitor whose membership check is answered with HTTP 401 and code `42501` sees a dedicated message. It says something on this device, probably an ad blocker, is stopping the site from working, says what to allow, and offers Try again. A 403, a network failure or any other error still shows "Can't reach…".
- [x] Docs:
  - SPEC: § Design Principles, § Configuration, and § Project Structure, which gains the Worker script;
  - ADR-026, plus ADR-021's note that session cookies never reach Supabase;
  - README: local dev and the new message;
  - SETUP_CLOUDFLARE.md: the Worker script and its runtime variable.

### Tests
- **Test file(s):** `tests/js/test_033_api_proxy.js`, `tests/js/test_033_blocked_token.js`, `tests/deploy/test_033_api_proxy.sh`, `tests/manual/test_033_ad_blocker.md`
- [x] Proxy, with a fake `fetch`:
  - each allowed prefix is forwarded to the right upstream URL, with method, query, body and headers intact, and without `Cookie`;
  - a disallowed path, a path-traversal attempt (`..`, `%2e%2e`) and a missing `SUPABASE_URL` never reach the fake `fetch`;
  - a 302 comes back with its `Location` untouched;
  - an upstream network failure gives 502.
- [x] Config: in production mode the client's URL resolves to the site's own `/api`. `validateConfig` accepts both that and a direct `https://<ref>.supabase.co`.
- [x] Blocked token: `loadAccount` with a session and a membership check answered 401 + 42501 returns the new state, and its view shows the message. A 403 + 42501, a network error and a signed-out visitor don't.
- [x] The message passes ISSUE-029's checks (`tests/js/test_029_a11y.js`, added 2026-12-12 after PR #44 merged): no sideways scroll from 320 to 1280 px with dev's long `<ref>.supabase.co` address, a 44 px Try again button, the focus ring, and names and labels.
- [x] Deploy (`bash` and `curl` against a deployed URL):
  - `POST /api/rest/v1/rpc/get_public_event_info` returns 200;
  - `/api/elsewhere` returns 404;
  - no response carries `Set-Cookie`.

  (Written, and its `--self-test` passes offline. 2026-12-12, against the preview `https://issue-033-same-origin-api-proxy-boardgameolympics.gwpage.workers.dev`: `test_033_api_proxy.sh` PASS 15/15, and `test_030_deploy.sh` PASS 23/23, warning only about the placeholder copy still deployed.)
- [x] Manual, with AdGuard's option on: signing in on the deployed site reaches the right view, and on dev (direct to Supabase) the new message appears. (The Boss ran it 2026-12-12: all passed.)

### Tasks
- [x] Amend SPEC § Design Principles and write ADR-026, for the Boss to approve before any code (approved as written, 2026-12-07)
- [x] Write tests
- [x] Blocked-token state and message (`app.js`)
- [x] Worker script for `/api/*`: `main` in `wrangler.jsonc`, with `assets.run_worker_first` covering `/api/*`
- [x] Client URL and config (`supabase.js`, `config.example.js`, and `scripts/write-config.sh` if ISSUE-030 hasn't written it yet)
- [x] Docs: SPEC, ADR-021, README, SETUP_CLOUDFLARE.md, and the SETUP_SUPABASE.md Step 3 fixes in the Notes
- [x] Deploy to a preview URL and run the deploy and manual tests (Boss). First set `vars.SUPABASE_URL` in `wrangler.jsonc` on this branch to dev's Project URL: the build stops while it's the placeholder. (Set to dev, with its `previews.vars` copy, 2026-12-12.)

### Notes
- **As built (2026-12-07):**
  - **The script:** `worker/api-proxy.js`, outside `public/`, exporting only its default handler. It forwards `/api/{auth,rest,storage,functions}/v1/…` to `vars.SUPABASE_URL` and answers anything else with its own 404, JSON saying "API proxy". It drops `Cookie`, `Host` and hop-by-hop headers, and `Set-Cookie` on the way back. It refuses encoded slashes (`%2F`, `%5C`) as well as dot segments, fetches with `redirect: 'manual'`, streams bodies, and answers 500 without a usable `SUPABASE_URL` and 502 when Supabase can't be reached. It logs only "couldn't reach Supabase" and the error's name.
  - **`wrangler.jsonc`:** `main`, `assets.run_worker_first: ["/api/*"]`, `vars.SUPABASE_URL` (committed as the placeholder) and `observability.enabled: false`. No `keep_vars`.
  - **Previews (2026-12-12):** the first preview build failed at Wrangler's deploy step with "Your Wrangler configuration is missing a `previews` block". Cloudflare's Worker Previews (Wrangler 4.135 or later) don't inherit `vars`. `wrangler.jsonc` now has `previews.vars.SUPABASE_URL`, a copy with the same value, and `previews.observability.enabled: false`. `write-config.sh` requires exactly two `SUPABASE_URL` lines and checks each against the build variable. test_034 checks that `previews.vars` equals `vars`, and test_030 covers a preview line naming another project, the placeholder, or missing. ADR-026 has the note.
  - **Preview setup notes (2026-12-12):** Cloudflare's dashboard keeps a preview's build command and build variables under **Previews Base**, apart from production's. Until the Boss set them there, a preview build deployed without running `write-config.sh` (no `config.js`, no security headers). After that, a new push rebuilt it correctly. A preview's address is `<branch, with / as ->-boardgameolympics.gwpage.workers.dev`, and Cloudflare's comment on the PR lists each build's own address too. Production's build settings are separate, so the live site needs the same command and variables there too, with prod's values at launch (ISSUE-030).
  - **The build:** `config.js` always gets `SUPABASE_URL: '/api'`. `write-config.sh` keeps the `SUPABASE_URL` build variable, and stops the build unless it names the same project as `wrangler.jsonc`, or while `wrangler.jsonc` holds the placeholder. `_headers` is a plain copy of the template, whose CSP is `'self'` for `connect-src` and `img-src`.
  - **The client:** `supabase.js` resolves `'/api'` against the page's origin, `validateConfig` accepts exactly `/api` or an absolute URL, and `configuredSupabaseUrl()` says where requests go. `util.js`'s `avatarUrl` shows every stored public flag through that address, whatever host it was saved on. `flagPathFromUrl(flagUrl, memberId)` is unchanged and reads both forms.
  - **The message:** `ACCOUNT.TOKEN_BLOCKED`, set by `loadMembership` on 401 + `42501`. "Something on this device is blocking Board Game Olympics" names the address to allow (`apiHost`, from `config.js`) and AdGuard's option, and offers Try again. It reuses `.app-message`.
  - **Tests:** test_033's two JS files (the script runs against a fake `fetch()` and `Response`, because a browser drops `Cookie`, `Host` and `Set-Cookie` from real ones), test_034's proxy settings, test_030's `/api` config, `'self'` CSP and `wrangler.jsonc` cross-check, `tests/deploy/test_033_api_proxy.sh` with an offline `--self-test`, and `tests/manual/test_033_ad_blocker.md`. Since 2026-12-12 test_029 also renders the message as one of its views.
  - **ADR-026** marks each change made while building it "(Code phase, 2026-12-07: …)". ADR-021, ADR-014 and ADR-044 are amended to match.
  - **Also changed:** `tests/manual/test_011_sign_in.md` (allowlist `*.supabase.co` on dev) and `tests/manual/test_030_launch.md` row A10 (set `wrangler.jsonc`'s URL at launch).
- **The Boss's answers (2026-12-07):**
  - **Previews use prod after launch:** accepted for now. Only the Boss uses previews. If that changes, give previews a Wrangler environment of their own (ADR-026).
  - **`Referer`:** keep passing it on, as built. Supabase already gets the invite token in the membership call.
- Depends on: 007, 009, 011. ISSUE-011's PR #13 isn't merged yet, and this issue changes `app.js`'s account loading, which 011 also changed. ISSUE-012 replaces the membership check with `claim_membership`. Whichever of 012 and 033 lands second keeps the 401 + 42501 check on the new call.
- **How it was found (2026-11-17).** Signed-in calls failed with `permission denied for function current_member_id` (42501, HTTP 401). The grants were fine, and so was the token (`role: authenticated`, ES256, signed by the current key). supabase-js and dev's settings were fine too. A temporary `debug_whoami()` RPC showed PostgREST receiving no `Authorization` header, and claims of just `{"role":"anon"}`. curl from the same Mac always got the token through; Firefox, Safari and Chrome never did. The Boss's AdGuard was removing it.
- **Telltale.** A refused signed-in caller gets **403**. A 401 with 42501 means the request arrived with no token at all, and that's what the message keys on. supabase-js returns the status next to the error (`{ data, error, status }`).
- **Why not the alternatives:**
  - A Supabase custom domain does the same job with no code, but needs a paid plan plus the custom-domain add-on.
  - Email sign-in doesn't help. Every sign-in method ends with the same kind of token, sent the same way.
  - Other blockers (uBlock Origin, Brave, Pi-hole) don't change request headers, so this mainly affects HTTPS-filtering apps like AdGuard.
- **Proposed config shape** (to settle in ADR-026):
  - `config.js`'s `SUPABASE_URL` keeps meaning "where the browser sends Supabase requests".
  - In production, `write-config.sh` writes the same-origin path `'/api'`, and `supabase.js` resolves it against `location.origin`. It can't be written out in full, because preview deployments have their own hostnames.
  - The script reads the real project URL from a runtime variable (`vars` in `wrangler.jsonc`, or the Worker's **Settings → Variables and Secrets**). Build variables aren't visible to a running Worker.
  - On dev, `config.js` keeps the direct `https://<ref>.supabase.co`.
- **Cost.** Requests that run the Worker script count toward the Free plan's 100,000 a day. Past that, `run_worker_first` requests get a 429, while static files stay free. Each Supabase call becomes one function request, and so does each flag image served from `getPublicUrl()`.
- **Risks to check on the preview:**
  - Supabase Auth's per-IP rate limits. Through the proxy, Supabase may see Cloudflare's address instead of the guest's, which would put every guest in one bucket. Check the IP in the Auth logs. If it's shared, raise the limits (Authentication → Rate Limits), or forward the client's address if Supabase honours it.
  - The free plan's CPU limit per request. Streaming bodies straight through should stay well under it. A 2 MB flag upload is the case to try.
  - Session cookies, a few KB, now reach the function on every `/api` request, because it's the same origin. The function drops them, and nothing else changes.
- **Local dev.** `python3 -m http.server` can't run a Worker script, and Cloudflare's `wrangler dev` would need npm. Proposed: dev keeps talking to Supabase directly. A developer with such a blocker allowlists `*.supabase.co`, and the new message tells them to.
- **The Worker must exist** before the proxy can be tested (ISSUE-034). Turn on preview builds so a branch gets its own URL.
- From ISSUE-034 (ADR-030): hosting moved from Pages to an assets-only Worker. Adding `main` will fail `test_034_hosting_config.js`'s no-`main` test, which expects this issue to change it deliberately.
- Changes for other issues once this lands:
  - 030: the CSP can tighten to `connect-src 'self'` and `img-src 'self'`, since flags come through the proxy. Add 033's deploy test to the smoke run.
  - 015: flag URLs from `getPublicUrl()` point at `/api/storage/v1/…`.
  - 022: `functions.invoke('invite-user')` goes through the proxy. Nothing to change.
  - 011's manual checklist: under "Before you start", add that anyone with an OS-level ad blocker should allowlist `*.supabase.co` on dev.
- Also fix SETUP_SUPABASE.md Step 3, found during the investigation:
  - "Supabase rejects a new-style key there as 'Invalid JWT'" is wrong. Dev treats a publishable key sent as `Bearer` as signed out (42501), not as an invalid JWT.
  - "Your users' sessions are still signed with the project's legacy JWT secret" is wrong. Dev signs them with the newer signing keys (ES256), and recently created projects start that way. Amend ADR-014's matching consequence too.

---

## [ISSUE-034] Host on Workers static assets instead of Pages

- **Type:** Enhancement
- **Status:** Complete
- **Branch:** `issue/034-workers-static-assets`
- **Spec Reference:** SPEC.md § Design Principles, § Tech Stack (Front End, Configuration), § Project Structure; SETUP_CLOUDFLARE.md; DECISIONS.md ADR-003
- **PR:** #22

### Description
The plan was to host the site on Cloudflare Pages (SPEC, ADR-003). On 2026-12-05 the Boss set up Cloudflare and found the dashboard no longer offers a way to create a Pages project. **Workers & Pages → Create** leads only to the Workers form, with a Deploy command (`npx wrangler deploy`) and a Preview command (`npx wrangler preview`). It also showed the error `WorkerResource.getWorkerResult: response missing default_environment.script`. Cloudflare is folding Pages into Workers. Workers can serve a folder of static files ("static assets") with no code, and requests for them are free and unlimited.

So the site becomes an assets-only Worker. A small `wrangler.jsonc` at the repo root tells Cloudflare to serve `public/` and nothing else. Push-to-deploy, the `public/` layout and the deploy-time `config.js` (ADR-003) all carry over.

### Acceptance Criteria
- [x] `wrangler.jsonc` at the repo root, heavily commented:
  - `name` is `boardgameolympics`, the Worker name used in the dashboard;
  - `assets.directory` is `./public`, so `documentation/`, `db/`, `tests/` and `scripts/` are never uploaded;
  - no `main`, so no Worker script runs;
  - `compatibility_date` and `workers_dev` set explicitly.
- [x] Still no `package.json`, and nothing new to install for local development.
- [x] ADR-030 records the switch. ADR-003 notes the amendment.
- [x] Docs match: SETUP_CLOUDFLARE.md is rewritten for the Workers flow (also fixing A12: production branch `master`, serve `public/`), plus SPEC, README, SETUP_SUPABASE.md, CLAUDE.md, the comments in `config.example.js` and `index.html`, and the config error text in `supabase.js`.
- [x] ISSUE-030 and ISSUE-033 are updated for Workers.

### Tests
- **Test file(s):** `tests/js/test_034_hosting_config.js`, `tests/deploy/test_034_workers_site.sh`
- [x] JS: `wrangler.jsonc` parses, with comments allowed. The test's own comment stripper leaves `//` inside strings alone.
- [x] JS: `assets.directory` is `./public`, and `public/index.html` exists there.
- [x] JS: no `main` key, so the Worker is assets-only.
- [x] JS: `name` is a valid Worker name and appears in SETUP_CLOUDFLARE.md. A mismatch between the dashboard name and the config's `name` fails the build.
- [x] JS: `compatibility_date` is a real `YYYY-MM-DD` date, not in the future. `workers_dev` is a boolean.
- [x] Deploy script: `/` returns 200 with the site's title. `/wrangler.jsonc` and repo-only paths (`/documentation/SPEC.md`, `/db/`, `/tests/`, `/scripts/`, `/CLAUDE.md`) return 404. Checked against a local server rooted at `public/` (passes) and one rooted at the repo (fails, names each exposed path, and rejects its directory listing at `/` as not the site).

### Tasks
- [x] Write tests
- [x] `wrangler.jsonc`
- [x] ADR-030, SPEC, CLAUDE.md
- [x] SETUP_CLOUDFLARE.md, README, SETUP_SUPABASE.md
- [x] Code comments and the config error text
- [x] ISSUE-030, ISSUE-033 and the tracker conventions

### Notes
- Depends on: 001.
- ADR-029 is taken by ISSUE-022 (PR #18, not merged yet), so this is ADR-030.
- As built (ADR-030):
  - `wrangler.jsonc`: `name` `boardgameolympics`, `compatibility_date` `2026-12-01`, `workers_dev` `true`, `assets.directory` `./public`, and no `main`.
  - `tests/deploy/test_034_workers_site.sh <url>` checks a deployed site. With `--self-test`, it checks itself against two throwaway local servers, using Python's standard library.
  - Dashboard field names in SETUP_CLOUDFLARE.md come from Cloudflare's Workers Builds docs, read on 2026-12-05. The guide says to go by meaning if a label differs.
  - Cloudflare's docs didn't say whether `compatibility_date` may be in the future. The test refuses it anyway, because a future date is certainly a mistake.
- Results:
  - `tests/run.sh`: PASS 276/276 (10 new) in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12.
  - `tests/deploy/test_034_workers_site.sh --self-test`: PASS 8/8.
  - Deliberate breaks:
    - wrangler.jsonc: serving `.`, adding `main`, an uppercase name, a different valid name, a future date, an impossible date, a trailing comma, and a string `workers_dev`. All 8 were caught.
    - The guide: the first run missed a guide whose setup table named a different Worker, because the right name appears elsewhere in the guide. The test now reads the table row.
    - The deploy script: dropping a path from its list and always passing the 404 check were caught. Skipping the title check was missed at first; the self-test now covers it.
- **Pending acceptance (Boss):**
  - Create the Worker per SETUP_CLOUDFLARE.md Step 3, and check the first build succeeds.
  - Run `tests/deploy/test_034_workers_site.sh https://boardgameolympics.<subdomain>.workers.dev`.
  - Until ISSUE-030, the page shows "Board Game Olympics can't start". That's expected.
  - If the `default_environment.script` error comes back, note what fixed it in SETUP_CLOUDFLARE.md.

---

## [ISSUE-035] Test server drops connections when Chrome loads many modules at once

- **Type:** Bugfix
- **Status:** Complete
- **Branch:** `issue/035-test-server-backlog`
- **Spec Reference:** SPEC.md § Testing; DECISIONS.md ADR-001
- **PR:** #23

### Description
`tests/run.sh` fails at random. One or two test modules, usually `test_007_cookie_storage.js`, are reported as `✗ load …` with "Failed to fetch dynamically imported module". That run then counts fewer tests than it should (290 of 320) and exits non-zero. Rerunning the same code often passes.

The cause is `tests/server.py`. Python's `ThreadingHTTPServer` asks the OS to hold only 5 waiting connections (`socketserver`'s default `request_queue_size`). Chrome fetches the whole module graph at once. The server closes the connection after every response (HTTP/1.0), so every file is a new connection. When more than 5 arrive before the server accepts them, macOS resets the rest. Every new test module and source file makes this more likely.

On 2026-12-05, `master` failed 4 runs out of 4, and PR #13's branch merged with `master` failed 2 out of 3. A throwaway copy with the queue raised to 128 passed 6 out of 6 on `master`. A red suite on `master` breaks "keep main green", and a random failure can hide a real one.

### Acceptance Criteria
- [x] `tests/server.py` asks for a listen queue of 128. It's a named constant, with a comment explaining why. 128 is macOS's cap (`kern.ipc.somaxconn`), so asking for more does nothing there.
- [x] Nothing else about the server changes. It's still standard library only, and still binds to `127.0.0.1` by default.
- [x] `tests/run.sh` passes 10 runs in a row.
- [x] README's testing section says how to run the new test. SPEC § Testing names where it lives.

### Tests
- **Test file(s):** `tests/test_035_test_server.sh`, next to `tests/server.py`. It uses only `bash` and `curl` (ADR-001).
- [x] 64 simultaneous requests to `tests/server.py` (`curl --parallel --parallel-immediate`) all get HTTP 200. A prototype on 2026-12-05 got 34–39 failures out of 64 against today's server in each of 3 tries, and none in 3 tries with the queue raised.
- [x] When any request doesn't get HTTP 200, the script fails and says how many didn't. To prove it, run it against today's server before the fix.
- [x] It stops the server it started, even when it fails.

### Tasks
- [x] Write the test, and watch it fail against today's server
- [x] Raise the listen queue in `tests/server.py`
- [x] README and SPEC § Testing
- [x] Run `tests/run.sh` 10 times in a row, and record the result

### Notes
- Depends on: nothing. It fixes `master`, so it goes ahead of new feature work.
- Found on 2026-12-05 while merging `master` into PR #13 (ISSUE-011).
- Not retrying failed loads in `tests/index.html` or `run.sh`: that would hide the cause, and could hide a module that really fails to load.
- No ADR needed. It's a one-line fix to the test tooling, and its comment explains it.
- **Test against today's server (2026-12-05):** FAIL in 4 runs out of 4. 35, 38, 39 and 40 of the 64 requests got no response (`curl: (56) Recv failure: Connection reset by peer`). The single request passed each time. No `tests/server.py` process was left running afterwards.
  - The script also checks one request on its own first, so a moved or broken test page isn't mistaken for a queue problem.
- **After the fix (2026-12-05):** `tests/test_035_test_server.sh` PASS 5 out of 5. `tests/run.sh` PASS 10 runs in a row: 337/337 in each of the three time zones every time, with no `✗ load` lines. No server was left running.
- The fix is a `TestServer` subclass of `ThreadingHTTPServer` that sets `request_queue_size = LISTEN_QUEUE_SIZE` (128). `socketserver` passes that to `listen()`. The bind address, handler and everything else are unchanged.

---

## [ISSUE-036] Flags: any pixel size (keep the 2 MB limit)

- **Type:** Enhancement
- **Status:** Complete (dev acceptance passed 2026-12-07: the Boss ran `tests/manual/test_015_flag_upload.md` on dev; all passed, step 16 in the browser's phone mode rather than on a real phone. No migration.)
- **Branch:** `issue/036-flag-any-pixel-size`
- **Spec Reference:** SPEC.md § Optional Fields (Flag image)
- **PR:** #34

### Description
The Boss changed their mind after testing ISSUE-015 on dev (2026-12-06): a flag can be **any pixel size**. Only the **2 MB** file-size limit stays, along with JPEG or PNG. The 1024 × 1024 px limit turned away ordinary phone photos and large flag images, and it bought little: 2 MB already caps storage and download size, and the site always shows flags small, cropped to a circle by CSS.

### Acceptance Criteria
- [x] SPEC § Optional Fields says a flag image is JPEG or PNG, at most 2 MB, with no pixel limit. It notes the Boss's decision and its date.
- [x] A JPEG or PNG of any width and height up to 2 MB uploads, for example 4000 × 3000 px or 1025 × 10 px (refused today). (Automated, against a fake client; through the real Storage API in manual steps 14–16.)
- [x] Still refused before anything is sent:
  - the wrong type;
  - contents that don't match the type;
  - more than 2,097,152 bytes;
  - a file the browser can't decode as a picture.
- [x] The hint and messages no longer mention 1024 × 1024.
- [x] Nothing about uploading, replacing or removing changes otherwise (ADR-035's order and safety rules stay).

### Tests
- **Test file(s):** `tests/js/test_015_flag_upload.js` (updated), `tests/manual/test_015_flag_upload.md` (updated)
- [x] A 1025 × 10 image and a large one (e.g. 3000 × 2000) pass `checkFlagFile`.
- [x] 2,097,152 bytes still passes; one byte more still fails with the size message.
- [x] A file with a PNG signature that won't decode is still refused as unreadable.
- [x] The hint says 2 MB and doesn't mention 1024.
- [x] Added:
  - `validateFlagDimensions`: 10 × 1025, 4000 × 3000, 8064 × 6048 and 20000 × 1 pass; a size that isn't a decoded picture's (0, negative, fractional, NaN, strings, missing) is refused as unreadable, which nothing tested before;
  - `checkFlagFile`: real PNGs of 1024 × 1024, 1025 × 10, 10 × 1025 and 3000 × 2000, and a real 4000 × 3000 JPEG (decoded at full size), pass; each test picture is checked to be under 2 MB, so only its pixels are on trial; a real PNG and a real JPEG cut in half are refused as unreadable, the PNG with its header (and so its 600 × 400 size) still intact;
  - the flow and the component: a 3000 × 2000 picture uploads and is sent as chosen, not shrunk; a 1025 × 10 picture is saved through the component; a refused file is now shown with a cut-short PNG; no text in `FLAG_TEXT` or `FLAG_MESSAGE` states a pixel limit ("1024" or any "width × height").
- [x] Manual (Boss, on dev, passed 2026-12-07): on dev, a large phone photo (under 2 MB) uploads and shows as the avatar. `tests/manual/test_015_flag_upload.md`, steps 15 (on the Mac) and 16 (on a real phone). Step 16 ran in the browser's phone mode: no real phone was to hand. The Boss accepted that, and the real-phone check moves to the full acceptance test before production. A problem found then gets a new bug issue.

### Tasks
- [x] Update SPEC § Optional Fields (the Boss's decision, 2026-12-06)
- [x] Update the tests first: the pixel-limit tests become "any size passes"
- [x] `flags.js`: drop `MAX_FLAG_SIZE_PX` and the size check in `validateFlagDimensions`, but keep the "decodes, at least 1 × 1" check, which catches corrupt files
- [x] Docs: SETUP_SUPABASE.md § the flags bucket (it says the form checks 1024 × 1024), README § Flag upload, an amendment to ADR-035, the manual checklist's size steps
- [x] Run `tests/manual/test_015_flag_upload.md` on dev (Boss)

### Notes
- Depends on: 015.
- Requested by the Boss on 2026-12-06, while accepting ISSUE-015 on dev.
- **Memory on phones:** `readImageSize` decodes the whole picture to read its size. A 2 MB JPEG can be 6000 × 4000 px, about 96 MB of pixels while it's decoded. That's usually fine on a current phone. If it isn't, read the size from the file's header instead (PNG's IHDR; JPEG's SOF marker) without decoding. Decide here, and test with a big phone photo on a real phone.
- The bucket's own limits (2 MB, JPEG or PNG; `003_storage.sql`) are unchanged, so **no migration**.
- ISSUE-024's admin editor reuses the upload component, so it picks this up with no extra work.
- Avatars use `object-fit: cover`, so a wide flag (most are 3:2) shows its middle in the circle, as it does today.
- **Memory on phones, decided:** keep decoding the whole picture with `createImageBitmap`; don't read the size from the header. With no pixel limit the size no longer matters, only whether the file decodes, and a header can't tell that: a file cut short keeps its header and decodes to nothing (Chrome rejects a PNG or JPEG cut in half, and a PNG missing only its last 12-byte IEND chunk). So a header reader would come on top of the decode, not instead of it. Decoding takes width × height × 4 bytes for a moment (about 48 MB for 12 megapixels, 96 MB for 24), freed at once by `bitmap.close()`, and every page that shows the flag decodes the same file anyway. If a real phone can't cope, the fix is a new issue that shrinks pictures in the browser before upload, which would spare every viewer too. Recorded in ADR-035's amendment and in `readImageSize`'s comment. Step 16 of the manual checklist is the real-phone check.
- As built (ADR-035, amended 2026-12-06):
  - `documentation/SPEC.md` § Optional Fields: JPEG or PNG, at most 2 MB, no pixel limit, with the Boss's decision and its date.
  - `public/js/flags.js`: `MAX_FLAG_SIZE_PX`, `FLAG_MESSAGE.TOO_MANY_PIXELS`, `formatPixels` and the pixel text are gone. `validateFlagDimensions` only requires a decoded size of whole pixels, at least 1 × 1. The hint is now "… JPEG or PNG, up to 2 MB." The header comment, `readImageSize`'s comment (the memory decision) and the other comments say why. Exports otherwise unchanged; nothing else imported the removed ones.
  - `public/js/admin-users.js`: comment only. Its hint is flags.js's with the opening swapped, so it followed with no code change.
  - `db/migrations/003_storage.sql`: comment only (it said the form checks 1024 × 1024). The SQL is unchanged, so nothing to apply. Production doesn't exist yet (ISSUE-030), so this edits no migration production has run.
  - Docs: ADR-035 amended in place (two inline notes and a dated amendment at the end); README § Flag upload (limits, and a Memory note); SETUP_SUPABASE.md § Step 5; `tests/manual/test_015_flag_upload.md` (new pictures `wide.png`, `cut-short.png` and `phone-photo.jpg`; steps 1 and 8 changed; steps 14–16 new).
- Results:
  - `tests/run.sh`: PASS 730/730 in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12 (the updated tests failed for the right reason first: 7 of 730, each the 1024 px cap). `tests/db/run_local.sh`: PASS 10/10 (only a comment changed in SQL; run to be sure it still applies twice).
  - 7 deliberate breaks to `flags.js`, one at a time, all caught: a 1024 px cap brought back; a 10-megapixel cap; the decode check removed; the 1 × 1 guard removed; the size limit one byte looser; the PNG size read from its header instead of decoding; a pixel limit put back in the hint.

---

## [ISSUE-037] Admin — download all of this year's flags

- **Type:** Feature
- **Status:** Complete (dev acceptance passed 2026-12-09: the Boss ran `tests/manual/test_037_flag_export.md` on dev, on the PR branch, and it passed, including step 3, which shows Supabase Storage's public flag URLs allow the site's cross-origin `fetch()`. No migration.)
- **Branch:** `issue/037-admin-flag-export`
- **Spec Reference:** SPEC.md § Admin Panel (a new "Flag Export" subsection, written and approved by the Boss as this issue's first task); § File Storage (Flag Images)
- **PR:** #41

### Description
The admin needs to download every guest's flag for the current year in one go. The Boss asked for this on 2026-12-06. It wasn't in SPEC or in any issue before.

### Acceptance Criteria
- [x] SPEC § Admin Panel gets a "Flag Export" subsection, approved by the Boss before any code. (Approved as written on 2026-12-07.)
- [x] In the admin panel, **Download all flags** saves one ZIP file, e.g. `board-game-olympics-flags-2026.zip`. It holds the flag of every active guest who has one. Each file is named so the admin can tell whose it is, e.g. `Genovia - Casey Jones.png`:
  - names are made safe for Windows and macOS (no `/ \ : * ? " < > |`, no leading dots, not too long);
  - duplicates get " (2)";
  - the extension matches the file's type.

  (Automated, against fakes. In Finder on dev: manual steps 5–8.)
- [x] Active guests without a flag are listed, so the admin knows who's missing. The list appears in the panel and as a text file in the ZIP.
- [x] The panel shows progress while it fetches ("12 of 30"). A flag that fails to download is listed in the result, and the rest still export.
- [x] No third-party library (zero dependencies): a small ZIP writer that **stores** files uncompressed, with CRC-32. JPEG and PNG are already compressed, so storing loses almost nothing.
- [x] Only the admin sees it. The guest list comes from `admin_list_users()`, which only the admin may call. The flag files themselves are public URLs (ADR-018).

### Tests
- **Test file(s):** `tests/js/test_037_flag_export.js`, `tests/manual/test_037_flag_export.md`
- [x] CRC-32 of known inputs matches published values (e.g. "123456789" → `cbf43926`).
- [x] The ZIP writer's output parses back in the test with a small reader: local headers, central directory, end record, offsets, sizes, CRCs and names (UTF-8 flag set).
- [x] File names: country and name, made safe, duplicates numbered, the extension taken from the type.
- [x] Only active guests with a `flag_url` are fetched. Guests without one are listed.
- [x] A failed fetch is reported and the others are still in the ZIP. Progress counts up.
- [x] Manual (Boss, on dev, passed 2026-12-09): on dev, the ZIP opens in macOS Finder (and Windows Explorer if available), with the right names and pictures. `tests/manual/test_037_flag_export.md`, for the Boss. Step 3 checks Storage's CORS header (see Notes).

### Tasks
- [x] Draft the SPEC § Admin Panel "Flag Export" subsection for the Boss to approve (approved as written, 2026-12-07)
- [x] Write tests
- [x] ZIP writer (stored entries, CRC-32) in its own module
- [x] The export: guests from `admin_list_users()`, fetch each flag, build the ZIP, offer it as a download
- [x] The panel UI, styles, README, ADR, manual checklist
- [x] Run `tests/manual/test_037_flag_export.md` on dev (Boss)

### Notes
- Depends on: 015 (flags exist), 020 (admin shell). Raised by the Boss on 2026-12-06.
- **"This year's flags"** are the `flag_url`s on profiles now. Start New Year (ISSUE-028) clears `flag_url`, so after a reset the export is empty until guests upload again. Past years' files stay in the bucket, but nothing points at them. Exporting past years would be a different feature. If the Boss wants it, ISSUE-028 would need to record each year's `flag_url`s before clearing them.
- **Fetching the files:** the bucket is public. Check on dev that Supabase Storage's public URLs allow a cross-origin `fetch()` (`Access-Control-Allow-Origin`). With ISSUE-033's same-origin proxy they'd be same-origin anyway.
- **Size:** each flag is at most 2 MB (ISSUE-036 keeps that), so even 50 guests is at most about 100 MB held in memory while the ZIP is built. In practice it will be far less. Since ISSUE-036, a flag can be any size in pixels (4000 × 3000 or more) while staying under 2 MB, so this estimate still holds. A printable sheet, if the Boss picks one, would have to scale big pictures down.
- **Open questions for the Boss when this starts** (each with a suggested default):
  - Where it lives: its own **Flags** admin panel (suggested), or a section of the Users panel (ISSUE-024, not built yet).
  - Who's included: active guests with a flag (suggested), or only those who said they're coming.
  - File names: country first, `Genovia - Casey Jones.png` (suggested), or name first.
  - What the flags are for (printing, a slideshow, signs at the event), in case it changes the format. For example, a printable sheet instead of, or as well as, the ZIP.
- **Approved (2026-12-07):** the Boss approved SPEC § Admin Panel → Flag Export as written. That settles the open questions above: its own **Flags** admin panel; every active guest with a flag, the admin included, whatever their RSVP; files named `<Country> - <Name>.<ext>`; and a list of who's missing, in the panel and in `missing-flags.txt`. Just the ZIP, no printable sheet.
- **As built (2026-12-07, ADR-046):**
  - **`public/js/zip.js`**, new: `crc32(bytes)` and `buildZip(entries, { modified })`, which returns a Blob. Stored entries, a CRC-32 each, UTF-8 names (bit 11), version 2.0, "made by MS-DOS" with no attributes (a Unix "made by" with none makes macOS extract unreadable files), one local DOS date, no ZIP64. It refuses an empty or duplicate name, data that isn't a `Uint8Array`, a bad date, or more than a ZIP without ZIP64 holds. Its header notes the SPEC § Project Structure deviation, as `util.js`'s does.
  - **`public/js/admin-flags.js`**, new, exporting `renderFlagsPanel`. Guests from `admin_list_users()` with `id,name,country,flag_url,rsvp,is_active` (no addresses), and the year from `current_event_year()`, asked for together.
  - **"In the site's own flag storage"** is `flagPathFromUrl(flag_url, id)` from `flags.js`. The file fetched is `client.storage.from('flags').getPublicUrl(path)`, not the stored URL, so it goes wherever the client sends storage requests: Supabase on dev, `/api` once ISSUE-033 is in. `fetch()` uses `credentials: 'omit'` and `cache: 'no-store'` (a copy an `<img>` left in the cache may lack the CORS header). One flag at a time. The type is read from the first bytes. `flags.js` is unchanged; its JPEG and PNG signatures are private, so `admin-flags.js` repeats them, with a comment.
  - **The panel:** the year and a "download before Start New Year" line, "n guests have a flag", **Download all flags** (greyed out as "No flags to download" when no one has one), "Flags downloaded: 12 of 30" with a bar, then "Saved board-game-olympics-flags-2026.zip, with n flags." and **Save it again**, and any flags left out, with why. Below: **No flag yet (n)**, each guest with their country and RSVP, linked to their page on the Users panel. If no flag could be fetched, no ZIP is saved; the message says to check the connection only when a download failed. Leaving partway aborts the request in flight and saves nothing.
  - **File names** as SPEC says, plus: composed accents (NFC), compared that way for duplicates too (macOS treats "ë" and "e + ¨" as one name); a number another file already has is skipped; a part left empty (all dots) becomes `_`. One addition beyond SPEC, listed below for the Boss.
  - **`missing-flags.txt`**: who has no flag ("- Dana Wu, Freedonia (RSVP: No answer)"), then whose flag was left out and why. Each says "No one: …" when empty. UTF-8 with a byte order mark and Windows line endings.
  - **Saving:** a hidden `<a download>` to a `blob:` URL is clicked. The URL is kept for Save it again, and revoked when the admin leaves the panel or presses the button again.
  - `admin.js`: the import, the `flags` entry after `users`, and two lines of its header. `styles.css`: a "Admin: Flags panel (ISSUE-037)" section before the Emails panel's. `test_020_admin_shell.js` expects Flags after Users. README § Admin: Flags panel. ADR-046.
  - `CLAUDE.md`'s list of admin panel files should gain `admin-flags.js` (and a line for `zip.js`) at merge time. ISSUE-028 is editing that line, so this branch leaves `CLAUDE.md` alone.
- **Checked outside the suite (2026-12-07):**
  - **Real unzippers.** A ZIP from `buildFlagZip`, made in headless Chrome with a real PNG and JPEG and names in Greek, Japanese, emoji and accents: `unzip -t` and Python's `zipfile.testzip()` found no errors. macOS's `ditto -x -k` (Finder's Archive Utility engine) extracted every file with the right UTF-8 name, the given date and `rw-r--r--` permissions, and `file` saw a PNG, a JPEG, and "UTF-8 (with BOM) text, with CRLF line terminators". Apple's `unzip` only *shows* the names garbled: it's built without Unicode support.
  - **The production CSP.** Headless Chrome, driven over the DevTools protocol with downloads allowed, loaded a page served with ADR-044's policy (the template's directives, with a made-up Supabase origin; no `blob:` anywhere) that saved a flag ZIP through `saveBlob`, then clicked a second link as Save it again does. Both files arrived, intact, and the page saw no CSP violations. So the download needs no CSP change.
  - **Supabase Storage's CORS header** couldn't be checked here (no Supabase contact). Manual step 3 checks it on dev.
- **Results (2026-12-07):**
  - Tests written first: `test_037` failed to load (no `zip.js` or `admin-flags.js`) and `test_020` failed on the missing Flags link, in all three zones.
  - `tests/run.sh`: PASS 893/893 in each of America/Chicago, Pacific/Kiritimati and Etc/GMT+12 (60 new tests in `test_037`). `tests/db/run_local.sh`: PASS 11/11 (no SQL changed). `tests/deploy/test_030_deploy.sh` (local mode): PASS 123/123, including section 3, which greps `public/` for anything the CSP would block.
  - 19 deliberate breaks, one at a time, all caught: in `zip.js`, the CRC polynomial one bit off, no UTF-8 flag, "made by" Unix, the directory pointing at offset 0, seconds not halved, the end record one entry short; in `admin-flags.js`, case-sensitive duplicates, fetching the stored `flag_url`, removed guests included, the own-storage check skipped, a ZIP saved with no flags, leaving without aborting, no byte order mark, parts cut to 60, progress lagging by one, credentials sent, the extension taken from the path, no 255-byte guard, and control characters kept.
- **The Boss's answers (2026-12-07):**
  - **Names too long for macOS:** keep the extra cut. SPEC § Flag Export now says so.
  - **The guest list:** keep it as built. The list is loaded when the panel opens, so the count and the missing list on screen match what gets downloaded. Reopening the panel picks up new flags.

---

## [ISSUE-038] `tests/run.sh` reports success when the test page hangs or Chrome dies

- **Type:** Bugfix
- **Status:** Complete (PR #37 merged 2026-12-07)
- **Branch:** `issue/038-run-sh-hang-exit-code`
- **Spec Reference:** SPEC.md § Testing; DECISIONS.md ADR-001
- **PR:** #37

### Description
`tests/run.sh` promises "Exits non-zero if anything failed in any zone", with exit 1 for "failures / crash / timeout". In two cases it exits 0 instead:
- the page posts no report within `TEST_TIMEOUT_S` (a test hangs);
- headless Chrome exits before reporting.

Both failure messages (lines 130 and 132) contain `${zone:-this machine's}` inside double quotes. macOS's `/bin/bash` is 3.2, which the script runs under (`#!/usr/bin/env bash`). It reads the apostrophe as the start of a quoted string inside the expansion, prints "bad substitution: no closing `}'", and the script dies on the first failure. Its `EXIT` trap then cleans up, and the script's exit status is 0.

Reproduced on 2026-12-06: `TEST_TIMEOUT_S=1 tests/run.sh` (too short for the suite to report) printed "tests/run.sh: line 132: bad substitution" once, ran no further time zones, and exited 0.

No past result was wrong. Every run reported in this tracker shows a `PASS — n/n` line for all three time zones, and that line only prints after a full report. But anything that trusts the exit code alone, such as a future CI job or a shell `&&`, would take a hanging suite for a passing one. Found by ISSUE-021's subagent.

A related trap: `tests/js/test_020_admin_shell.js` checks that a panel name is shown as text by passing `<img src=x onerror=alert(1)>`. If that escaping ever broke, the `alert()` would block headless Chrome, so the run would hang instead of failing. ISSUE-021's tests already use a harmless payload for this reason.

### Acceptance Criteria
- [x] When no report arrives within `TEST_TIMEOUT_S`, `run.sh` prints its "no test report" message and exits 1, under macOS's `/bin/bash` 3.2.
- [x] When headless Chrome exits before reporting, `run.sh` prints its "exited before reporting" message and the end of Chrome's log, and exits 1.
- [x] If the script dies for any other reason, it still exits non-zero: cleanup in the `EXIT` trap keeps the script's own failing status instead of replacing it.
- [x] `test_020_admin_shell.js`'s escaping test uses markup that can't block the page, and still fails if the panel name is ever parsed as HTML.
- [x] Still only `bash`, `python3` and Chrome (ADR-001). No change to a passing run's output.

### Tests
- **Test file(s):** `tests/test_038_run_sh.sh`, next to `tests/run.sh` and `tests/test_035_test_server.sh`.
- [x] Hang: `TEST_TIMEOUT_S=1 tests/run.sh` exits 1 and prints "no test report". Run it before the fix to see it fail (today: exit 0, "bad substitution").
- [x] Chrome dies: `CHROME_BIN` pointing at a stub script that exits at once makes `run.sh` exit 1 and print "exited before reporting".
- [x] Neither case leaves a `tests/server.py` or Chrome process running.
- [x] Deliberate break: with `test_020`'s new payload, removing the escaping in `admin.js` makes the test fail rather than hang.

### Tasks
- [x] Write `tests/test_038_run_sh.sh` and watch it fail against today's `run.sh`
- [x] Fix the two messages, e.g. build the zone's label in a variable first, so no apostrophe sits inside `${…}`
- [x] Make the `EXIT` trap keep a failing status
- [x] Replace `test_020`'s `alert` payload
- [x] README's testing section and SPEC § Testing: name the new test

### Notes
- Depends on: nothing. It fixes the test tooling on `master`, so like ISSUE-035 it can go ahead of feature work.
- The fix shouldn't need bash 4 features: macOS ships 3.2, and nothing here should require installing a newer bash.
- No ADR needed: it's a bug fix to the test runner.
- **As built (2026-12-06):**
  - **Messages:** a `MACHINE_ZONE_LABEL` constant, and `run_suite` picks `zone_label` with an `if`. The messages use `$zone_label`, so no apostrophe sits inside `${…}`. A comment says why, so nobody folds it back into `${zone:-…}`.
  - **Exit status:** bash 3.2 gives up on a script in two ways, and `run.sh` now catches both. On an unbound variable or a bad substitution, it exits and the `EXIT` trap sees `$?` = 0. So `finish()` records the status the script chose, and `cleanup` exits 0 only if `finish()` chose 0; any other 0 becomes 1. On bad arithmetic, bash drops the whole top-level command it was running and carries on with the next line. So the zone loop moved into `run_all_zones`, and the script's last line is `finish "$EXIT_FAILED"`, reached only if that function was abandoned. `cleanup` also reads `$?` first and turns off `set -e`, so a failing cleanup step can't replace the status.
  - **Found while testing:** the cleanup itself could hang forever. bash 3.2 can lose a SIGTERM sent to a background command it has only just started. When `run.sh` died right after starting Chrome, Chrome never got the signal and `wait` never returned (2 runs out of 3; a scratch script with an `EXIT` trap lost 1 SIGTERM in 8). `stop_process` now polls, and sends SIGKILL after `STOP_TIMEOUT_S` (5 s). Its stderr goes to `/dev/null` as a whole: bash now notices the test server's death while polling, and printed a "Terminated: 15" job notice that `test_038`'s "no shell error" check caught. In a normal run, Chrome exits within the 0.05 s polls, so nothing is slower.
  - **The description was slightly off:** before the fix, the "Chrome dies" case exited 1, not 0, but printed nothing. The paired apostrophes swallowed the `else` branch, message and Chrome's log included. A shell error such as `TEST_TIMEOUT_S=soon` hung in cleanup (see above) or exited 0.
  - **How `test_038` finds only its own processes:** other agents run the suite at the same time, so it never matches on "Chrome" or "python". It starts `run.sh` with job control on, so `run.sh` leads a new process group. The server, Chrome, Chrome's helpers and the stubs all stay in that group, even after `run.sh` exits. Case 1 checks that the server and Chrome do show up in the group, so the leftover check can't pass blind. It kills leftovers one pid at a time, never `kill -- -group`. Matching on `run.sh`'s temp dir wasn't possible: macOS's `mktemp -d` ignores `TMPDIR`.
  - `test_038` runs `run.sh` under the bash that runs the test (`$BASH`), so `/bin/bash tests/test_038_run_sh.sh` checks bash 3.2 even where a newer bash comes first on PATH. Its own `EXIT` trap uses the same `finish()` rule, so a crash of the test can't pass either.
  - It has four cases: the hang (real Chrome, `TEST_TIMEOUT_S=1`), Chrome dies (a stub `CHROME_BIN` that prints a line and exits 1), and two shell errors (`TEST_TIMEOUT_S=soon` and `1.5`, with a stub that never reports). A non-numeric `TEST_TIMEOUT_S` is the only way to cause a shell error in `run.sh` from outside. If `run.sh` ever validates it, those two cases still pass (exit 2), but no longer reach the trap.
  - `test_020`'s payload is now `<b data-from-address>sneaky</b>`. If the name were parsed, it would add an element and the text "sneaky", and the last two checks catch both.
- **Test against today's `run.sh` (2026-12-06, `/bin/bash` 3.2):** FAIL, 9 of 14 checks. The hang exited 0 with "bad substitution" and none of the three messages. "Chrome dies" exited 1 with no message and none of Chrome's log. Both shell errors were still running at the test's 60 s limit, with a `tests/server.py` and a stub left behind; the test killed them.
- **Deliberate break (not committed):** `admin.js` was changed to append the unknown panel's name with `innerHTML`. With the old `alert` payload, all three zones gave "no test report after 20s" (`run.sh` exited 1, thanks to the fix). With the new payload, the test failed in each zone ("the address's text isn't shown, as text or as markup"), `FAIL — 1 of 723`, 16 s, no hang. `admin.js` was restored straight away (`git diff` empty).
- **After the fix (2026-12-06):** `tests/test_038_run_sh.sh` PASS 14/14: 3 runs under `/bin/bash`, 2 through its shebang, 10–20 s each. `tests/test_035_test_server.sh` PASS 2/2. `tests/run.sh` PASS 723/723 in each of the three time zones, in 5 runs under `/bin/bash` and through its shebang. A passing run's output is byte-for-byte the same as `master`'s (diffed). No server or Chrome was left running.
- **Not done here (possible follow-ups):**
  - `tests/js/test_008_util.js` line 122 has the same hazard: `<img src=x onerror="alert(1)">` set with `innerHTML` on an element of the live document. A broken `escapeHtml` would hang the run instead of failing that test.
  - `run.sh` doesn't validate `TEST_TIMEOUT_S`.
  - A SIGTERM to `run.sh` leaves its server and Chrome running. bash doesn't run the `EXIT` trap on a signal it doesn't trap. Ctrl-C reaches the whole process group, so it isn't affected.

---

## [ISSUE-039] test_008's escaping test could hang the test run instead of failing

- **Type:** Bugfix
- **Status:** Complete (PR #39 merged 2026-12-07; no dev check needed)
- **Branch:** `issue/039-test-008-alert-payload`
- **Spec Reference:** SPEC.md § Testing
- **PR:** #39

### Description
`tests/js/test_008_util.js` checks `escapeHtml` with hostile text that contains `<img src=x onerror="alert(1)">`. If `escapeHtml` ever stopped escaping, setting that text with `innerHTML` would make a real image. Its load would fail, `alert(1)` would open a dialog, and the dialog blocks headless Chrome. The run would then sit until `TEST_TIMEOUT_S` and report "no test report", instead of failing at this test with a clear message. On `master`, where ISSUE-038's fix isn't merged yet, it would even exit 0. ISSUE-038 fixed the same trap in `test_020` and noted this one. The Boss approved this issue on 2026-12-06.

### Acceptance Criteria
- [x] The hostile text can't open a dialog, even if `escapeHtml` breaks.
- [x] It keeps what the test is about: the `<`, `>`, `&`, `"` and `'` characters, and an `<img onerror>` and a `<script>`. The test still fails if `escapeHtml` stops escaping.
- [x] No other test in `tests/js/` puts a dialog call where broken code would run it.

### Tests
- **Test file(s):** `tests/js/test_008_util.js`
- [x] Before the fix, with the escaping removed from this one test, the run hangs (shows the bug).
- [x] After the fix, with the same break, the test fails and the run reports it. No hang and no dialog.
- [x] The full suite passes in all three time zones.

### Tasks
- [x] Show the hang with today's payload
- [x] Replace the payload
- [x] Check the other dialog strings in the tests

### Notes
- Depends on: nothing. Found by ISSUE-038's subagent.
- No ADR needed: it's a fix to one test.
- As built (2026-12-06):
  - The payload is now `<img src=x onerror="this.dataset.ran='yes'">Tom & Jerry's "best" <script>void 'not run'</script>`. It has the same characters and shapes, and a handler that only marks its own image.
  - **Before the fix:** with this one test's escaping removed (the `innerHTML` line set to `<span>${hostile}</span>`), `TEST_TIMEOUT_S=45 /bin/bash tests/run.sh` sat for 45 s, died with "bad substitution" (ISSUE-038's bug), and exited 0.
  - **After the fix, same break:** the run finished in 16 s, exit 1, with `FAIL — 1 of 723` in each time zone, and the failing test named this one.
  - **Without the break:** `PASS — 723/723` in America/Chicago, Pacific/Kiritimati and Etc/GMT+12.
  - **The other dialog strings in the tests stay.** They are inputs the tests check get refused, and none can run if the code breaks:
    - test_008's and test_022's `javascript:alert(1)` go to validators or into a request body;
    - test_015's goes into an `<img src>`, where Chrome never runs `javascript:` URLs;
    - test_002's is SQL.
    - test_020's is fixed by ISSUE-038 (PR #37).
  - **A related, smaller risk, not fixed here:** the panels' `confirm` options default to the browser's `confirm()`. A future test that forgets to pass a fake would hang the same way. Once ISSUE-038 is merged, that shows as a failed run ("no test report"), not a pass.

---

## [ISSUE-040] Fill in the placeholder content

- **Type:** Enhancement
- **Status:** Complete (PR #46 merged 2026-12-12)
- **Branch:** `issue/040-placeholder-content`
- **Spec Reference:** SPEC.md § Logged-Out View (Public Landing Page), § Page Structure, § Email Actions, § Email (Invitations, Magic Links & Reminders); CONTENT_CHECKLIST.md; DECISIONS.md ADR-024, ADR-049
- **PR:** #46

### Description
Replace every piece of placeholder copy with the Boss's own words, so ISSUE-030's Phase 2 can go ahead (row A14). The Boss writes the text. Claude proofreads it and doesn't suggest copy of its own (the Boss, 2026-12-12).

The placeholder copy, as found on 2026-12-12:
- `public/index.html`: the meta description and `og:description` (CONTENT_CHECKLIST § Meta / SEO).
- `public/js/landing.js`, `LANDING_COPY`: the tagline, the location and the description (§ Copy — Landing Page). The location also fills in the event reminder email.
- `public/js/rules.js`: `RULES_SECTIONS` (event rules, schedule and format, code of conduct, FAQ) and `GAME_LIST.url` (§ Copy — Rules Page).
- `public/js/admin-emails.js`, `EMAIL_TEMPLATES`: the RSVP follow-up and event reminder emails (§ Copy — RSVP Follow-Up Email, § Copy — Event Reminder Email).
- `documentation/email-templates/invite.html`: the Invite email's opening paragraph (§ Copy — Invitation Email).

Not marked, but CONTENT_CHECKLIST asks the Boss to confirm them: the event name (`LANDING_COPY.eventName`, `SITE_NAME`) and the page title.

### Acceptance Criteria
- [x] No `placeholder: true` is left in `LANDING_COPY`, `RULES_SECTIONS`, `GAME_LIST` or `EMAIL_TEMPLATES`, and no element in `index.html` carries `data-placeholder`. The one exception, on purpose: the event reminder's last-minute details (the Boss, 2026-12-12; ADR-049).
- [x] No "[Placeholder: …]" text is left in what those render, or in `invite.html`.
- [x] `GAME_LIST.url` is the real Google Sheet, shared as "Anyone with the link can view".
- [x] Nothing private (a home address, a phone number) is in `public/`, which anyone can download.
- [x] CONTENT_CHECKLIST.md's delivered items are checked off.

### Tests
- **Test file(s):** `tests/js/test_040_content.js`; also `tests/js/test_010_landing.js`, `tests/js/test_019_rules.js`, `tests/deploy/test_030_deploy.sh`
- [x] Every entry in `LANDING_COPY`, `RULES_SECTIONS`, `GAME_LIST` and `EMAIL_TEMPLATES` has `placeholder: false`, except the event reminder, which has exactly one marked gap.
- [x] The landing page, the Rules page and both bulk emails (with an event date set) render no "[Placeholder:" text and no `data-placeholder`, apart from that gap.
- [x] `index.html` and `invite.html`, fetched, have no `data-placeholder` element and no "[Placeholder:" text.
- [x] test_010 (no tagline; marking checked with made-up copy) and test_019 (bulleted lists; two required sections) pass.
- [x] test_030 counts only real placeholder marks, reports none for `public/` as committed, and counts exactly two that were added to a copy.
- [x] The full suite passes in all three time zones.

### Tasks
- [x] Collect the copy from the Boss, one place at a time, and proofread it
- [x] Write test_040 (it fails until the copy is in)
- [x] Put the copy in and remove the marks
- [x] Make test_030's placeholder warning count only real marks
- [x] Update CONTENT_CHECKLIST.md, README § Placeholder content, SETUP_SUPABASE.md, the launch checklist, and add ADR-049

### Notes
- Depends on: 010, 019, 023, 027, all merged. ISSUE-030's Phase 2 (row A14) waits on this.
- Not in the code, so not part of this issue unless the Boss adds them:
  - the placeholder images (README § Placeholder content);
  - the Magic Link and Confirm signup emails, which live only in the Supabase dashboard, with no reference copy in the repo;
  - the event date and theme, which the admin enters in Admin → Theme (row A18);
  - the legal pages, which only Facebook needs, and Facebook is off (ADR-048).
- `app.js`'s `placeholder()` and `memberPage()` have been unused since every page landed. They show nothing, so they're left alone here.
- **Decided by the Boss, 2026-12-12:**
  - Landing page: the event name stays "Board Game Olympics", with no year. There's **no tagline**, so it's removed from the page, not left blank.
  - The page title and the meta description stay as drafted; only their marks were removed.
  - Rules page: the event rules are a bulleted list. The **code of conduct and FAQ are dropped**. The intro and link text for the game list stay as drafted.
  - RSVP follow-up: the Boss's opening line, then "BGO {year} is on {date}", and "It only takes a minute."
  - **Event reminder: left with its last-minute details gap.** The Boss fills it in when sending (ADR-049).
  - Invite email: the Boss's wording, already in prod's dashboard during setup. The subject is "You're invited to the Board Game Olympics!". The Boss kept "home land", "The Pride Lands" and "however for" as written, after proofreading.
  - Magic Link and Confirm signup: Supabase's default wording.
- **As built (2026-12-12):**
  - The tests went first (commit `701adb5`) and failed 14 of 1129 before the change.
  - `renderLanding` takes an optional `copy`, so test_010 can check the placeholder marking with made-up copy now that the real copy has none.
  - Rules sections take `items`, shown as a `<ul>` after the paragraphs and marked like paragraphs while a placeholder.
  - Once the sheet's address was in, test_029 found the game list link only 18 px tall. It's on a line of its own, so WCAG 2.5.8's in-sentence exemption doesn't apply. It's now a 44 px target (`.rules-game-list-link`).
  - test_030's old count matched comments and the code that renders a mark, so it could never reach zero, even with all the copy delivered (on master it counted 3 + 6 + 7 = 16 lines for 2 + 3 + 5 = 10 real marks; on this branch, with every mark gone, it still counted 1 + 3 + 4 = 8). `count_placeholder_marks` counts only real ones, and section 6 checks it both ways.
  - The location ("Wiley and Kim's house in Auburn") is public: it's on the landing page and in `landing.js`. The Boss chose it knowing that.
  - The Invite email names February 20th and the theme Villains. When setting the event at launch row A18, use the same. README § Admin: New Year panel now says to update the Invite email each year.
  - Results: `tests/run.sh` PASS 1129/1129 in America/Chicago, Pacific/Kiritimati and Etc/GMT+12. `tests/deploy/test_030_deploy.sh` local mode PASS 161/161. `tests/db/run_local.sh` PASS 12/12.

---
