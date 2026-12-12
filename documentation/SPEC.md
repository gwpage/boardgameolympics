# Board Game Olympics — App Specification

## Overview

Board Game Olympics is a lightweight, invitation-only event registration website. It replaces a Facebook group as the central hub for an annual board game event organized by the host. The site allows invited guests to register, represent a country of their choosing, and interact via a simple message board.

## Design Principles

- **Static-first**: The front end is plain HTML, CSS, and vanilla JavaScript — no frameworks, no build step, no library dependencies.
- **No custom backend**: All server-side logic (auth, database, storage, email) is handled by Supabase. The only custom server code is one small Supabase Edge Function that sends invitations (see [ADR-002](./DECISIONS.md)) and one small Cloudflare Worker script, the API proxy (see [ADR-026](./DECISIONS.md)). Some ad blockers remove the sign-in token from requests to another site, so the browser sends its Supabase requests to the site's own address, under `/api/`, and the proxy forwards them to Supabase. It forwards Supabase's API paths and nothing else, and has no business logic, no storage, no caching, and no logging of headers or bodies. Anything more belongs in Supabase. Everything else on the site is static files that Cloudflare serves (see [ADR-030](./DECISIONS.md)).
- **Cheap to run**: All infrastructure should target free tiers wherever possible.
- **Document everything**: This project will sit untouched for up to a year between events. Every function, module, and configuration choice should be thoroughly commented and documented as if the person reading it has never seen the codebase before — because by next year, that person is effectively you. Inline comments should explain *why*, not just *what*. Each JS file should have a header comment describing its purpose and how it fits into the app. Any non-obvious Supabase configuration (RLS policies, storage rules, auth settings) should be documented in the code or in the `documentation/` folder.

---

## Authentication

### Methods

- **SSO**: Sign in with Google, Facebook, or other major OAuth providers. At launch only Google is offered; Facebook waits until its app is live ([ADR-048](./DECISIONS.md)).
- **Magic link**: Users receive a one-time login link via email. No password required.

### Invitation-Only Access

- Only people who have received an invitation can create an account. Invitations can be sent in two ways:
  - **Email invitation** — the admin enters their email and an invite is sent automatically.
  - **Shareable invite link** — the admin generates a link and shares it manually (via text, group chat, etc.).
- Uninvited visitors who land on the site see a public landing page but cannot register or log in.

---

## User Registration & Profile

### Required Fields

| Field | Notes |
|-------|-------|
| Name | Display name used across the site |
| Email | Collected automatically from SSO or magic link |
| RSVP status | One of: **attending**, **not attending**, or **no response**. Defaults to **no response** when an invitation is sent. Set by the user during registration or at any time afterward. |

### Optional Fields

| Field | Notes |
|-------|-------|
| Country | Freeform text — can be a real country or a made-up name. Multiple users may claim the same country. Max **100 characters**. |
| Flag image | JPEG or PNG upload that represents the user's country. Max file size: **2 MB**. **No pixel limit**: any width and height. (The Boss's decision, 2026-12-06: the earlier 1024 × 1024 px limit turned away ordinary phone photos and large flag images, and 2 MB already caps storage and download size. See ISSUE-036 and ADR-035.) |

### RSVP Flow

- When an invited person first visits the site, they can **RSVP yes (attending) or no (not attending)** — they don't have to commit to attending just because they registered.
- Users can **change their RSVP status at any time** from their profile (e.g., switch from attending to not attending if something comes up, or vice versa).
- The admin can also change any user's RSVP status on their behalf.

### Profile Rules

- Country and flag can be left blank at registration and added or changed later.
- Users can update their country and flag any time they log back in.
- A user's **flag image** serves as their avatar/icon throughout the site.
- Users without a flag see a **generic default icon**.

---

## Home Page (Single URL, Two Views)

The home page serves as both the public landing page and the logged-in dashboard — same URL, different content based on auth state.

### Logged-Out View (Public Landing Page)

A simple, static advertisement for the event. Minimal content:

- Event name and branding.
- Date, location, and a brief description of what Board Game Olympics is.
- A login / register button (which only works for invited users).
- No access to the activity feed, message board, or any user data.

### Sidebar — Yearly Theme

The logged-in layout includes a sidebar that displays the **current year's theme** and **event date**. Both are set and updated by the admin via the admin panel. It should include:

- The **event date**, displayed prominently at the top of the sidebar.
- A **theme title** (e.g., "Medieval Mayhem", "Space Race").
- A **theme description** — a short blurb explaining how the theme applies to this year's event.

The sidebar is visible on all authenticated pages.

### Logged-In View (Dashboard)

Once authenticated, the same page shows the main hub with two sections:

#### 1. Activity Feed

A reverse-chronological feed that shows:

- When someone **reserves or changes a country** (e.g., "Alex claimed Genovia — 2 hours ago").
- When someone **posts a message** to the board.

This gives the event a sense of momentum as people sign up and interact.

#### 2. Message Board

A simple board where registered users can post text messages (max **1,000 characters** per message).

- Messages display in **reverse chronological order** (newest first).
- Each message shows the author's **flag icon** (or generic icon), **name**, **timestamp**, and **message text**.
- **Meeple likes**: Each message has a "like" button represented by a **meeple icon**. Clicking it toggles the like on/off. The message displays a meeple count and, on hover or tap, shows who liked it. Each user can only like a message once.
- **Admin moderation**: The event host (admin) can delete any message.
- No threading or rich text — keep it simple.
- **Pagination**: Both the activity feed and message board use infinite scroll, loading in batches (e.g., 20 items at a time).

---

## Admin Panel

A protected area accessible only to the event host (admin role).

### Initial Administrator (Seed Data)

- **Name**: Wiley Page
- **Email**: gwpage@gmail.com
- **Role**: admin

This account should be created automatically during initial database setup (seed/migration). It serves as the first admin and can manage all invitations, users, and messages from day one.

### Test Data (2025 Event)

For development and testing, load the sample data from [`SEED_DATA_2025.md`](./SEED_DATA_2025.md). This includes 20 fake users with board-game-themed countries, registration dates spread across Jan 15 – Feb 14, 2025, and a set of sample messages. This data should remain unarchived so the UI can be tested against realistic content.

### Invitation Management

- **Email invitation** — enter one or more email addresses to generate and send invitations via email.
- **Shareable invite link** — generate a one-time-use (or limited-use) invite link that the admin can copy and share via text message, group chat, or any other channel. No email address required upfront — the recipient provides their info when they register through the link.
- View a list of all invitations (both email and link-based) and their status (pending, accepted).
- View all **non-responders** — people who have registered but whose RSVP status is still "no response."
- Revoke an unaccepted invitation or deactivate an unused invite link.

### User Management

- View all registered users and their profiles (name, email, country, flag, RSVP status).
- **Register a user on their behalf** — the admin can manually create an account for someone who can't register themselves (e.g., not tech-savvy, no email access). The admin enters the person's name, email, and optionally their country, flag, and RSVP status.
- **Edit any user's profile** — the admin can set or change a user's country, flag image, and RSVP status. Useful for people who didn't fill these in themselves or who communicated their status outside the app.
- **Remove a user** — deactivates their account and frees up their invitation. Useful if someone was invited by mistake.

### Theme Management

- Set or update the **event date**, **yearly theme title**, and **description**.
- Changes are reflected immediately in the sidebar for all logged-in users.

### Email Actions

The admin panel should have a dedicated section for sending bulk emails. All sends are **manual** (admin clicks a button), not scheduled. Available actions:

- **RSVP follow-up** — send a reminder to all non-responders asking them to RSVP.
- **Event reminder** — send a reminder to everyone who has RSVP'd "attending." Intended to be sent ~1 week before and ~2 days before the event, but the timing is entirely up to the admin.

### Message Moderation

- View and **delete any message** from the message board.

### Flag Export

The admin can download every guest's flag for the current year in one go. It has its own **Flags** section in the admin panel, and only the admin can use it.

- **Download all flags** saves one ZIP file named for the current event year, e.g. `board-game-olympics-flags-2026.zip`.
- It holds the flag of every active guest who has one: everyone on the guest list who hasn't been removed, the admin included, whatever their RSVP.
- Each file is named `<Country> - <Name>.<ext>`, e.g. `Genovia - Casey Jones.png`, so the admin can tell whose it is.
  - A guest can have a flag and no country yet, because both are optional and set separately (§ Profile Rules). Their file is `No country - <Name>.<ext>`.
  - The extension is the file's real type, read from its first bytes: `.jpg` for JPEG, `.png` for PNG.
  - Names are made safe for Windows and macOS. `/ \ : * ? " < > |` and control characters become `_`, leading and trailing dots and spaces are dropped, and the country and the name are each cut to 50 characters. If a name in Chinese, Japanese or emoji would still be too long for macOS (255 bytes), the longer of the two is cut further, so Finder can still extract the file.
  - Accented and other non-English letters are kept. The ZIP marks its file names as UTF-8.
  - Names that differ only in upper and lower case count as the same name, as they do on Windows and macOS. The second file with a name gets " (2)", the third " (3)", and so on: `Genovia - Casey Jones (2).png`.
- When the panel opens, it lists the active guests who have no flag, with their RSVP, so the admin knows who to chase. The ZIP holds the same list in `missing-flags.txt` (if no one is missing, it says so).
- While it fetches the flags, the panel shows how far it has got ("12 of 30").
- One bad flag doesn't stop the export. A flag that fails to download, isn't a JPEG or PNG, or isn't in the site's own flag storage is left out and listed, in the panel and in `missing-flags.txt`. The rest still export.
  - If no one has a flag yet, there's nothing to download, and the panel says so.
  - If no flag can be downloaded at all (no internet connection, say), no ZIP is saved, and the panel says what went wrong.
- The files are stored in the ZIP as they are, not compressed. JPEG and PNG are already compressed, so compressing them again would gain almost nothing. The ZIP is built in the browser with no third-party library (§ Design Principles).
- Download the flags before **Start New Year**. The reset clears every guest's flag (§ Yearly Lifecycle), so afterwards the export is empty until guests upload new ones. The old files stay in storage, but the app can't export a past year's flags.

---

## Data Model

These are the logical models. The database implements them in `db/migrations/001_schema.sql` with snake_case names (`flagUrl` → `flag_url`). It adds a few fields the features below imply:
- `users.auth_user_id`, `is_active`, `deactivated_at` and `invitation_id`;
- `users.registered_at`: when the person sent the registration form, so it keeps appearing until they do (`005_membership.sql`);
- `event_year` on messages, country claims and invitations;
- `max_uses`, `use_count`, `revoked_at` and a `revoked` status on invitations.

The reasons are in [ADR-007 – ADR-011](./DECISIONS.md) and [ADR-031](./DECISIONS.md), and the field limits are in the migration's header. Who gets in after signing in, and how an invitation is accepted, is the `claim_membership` function (ADR-031).

### Users

```
{
  id:        string (unique),
  name:      string,
  email:     string (unique),
  country:   string | null,
  flagUrl:   string | null,
  rsvp:      "attending" | "not_attending" | "no_response",
  role:      "admin" | "user",
  createdAt: timestamp
}
```

### Invitations

```
{
  id:        string (unique),
  type:      "email" | "link",
  email:     string | null (required for email invites, null for link invites until accepted),
  token:     string (unique, used in invite link),
  status:    "pending" | "accepted",
  createdAt: timestamp,
  acceptedAt: timestamp | null
}
```

### Messages

```
{
  id:        string (unique),
  userId:    string (foreign key → Users),
  text:      string,
  createdAt: timestamp
}
```

### Message Likes ("Meeples")

```
{
  id:        string (unique),
  messageId: string (foreign key → Messages),
  userId:    string (foreign key → Users),
  createdAt: timestamp,
  UNIQUE(messageId, userId)   ← one like per user per message
}
```

### Event Settings (Theme)

```
{
  id:          string (unique),
  year:        integer (e.g., 2026),
  eventDate:   date,
  themeTitle:  string,
  themeDesc:   string,
  updatedAt:   timestamp
}
```

### Country Claims (Activity Feed)

```
{
  id:        string (unique),
  userId:    string (foreign key → Users),
  country:   string,
  claimedAt: timestamp
}
```

---

## Tech Stack

### Front End

- **HTML / CSS / vanilla JavaScript** — no frameworks, no bundler, no transpilation.
- Single-page or multi-page static site (developer's choice during build).
- Hosted on **Cloudflare Workers static assets** (free tier; requests for static files are free and unlimited). `wrangler.jsonc` at the repo root tells Cloudflare to serve `public/`, and to run one small script, the API proxy (`worker/api-proxy.js`), for addresses under `/api/` only (see [ADR-026](./DECISIONS.md)). Every push to `master` deploys. Cloudflare Pages was the original plan, but new Pages projects can no longer be created from the dashboard (see [ADR-030](./DECISIONS.md)). Custom domain already reserved — will be configured via Cloudflare DNS.

### Configuration

Since there is no build step, a traditional `.env` file won't work. Instead, use a `public/config.js` file loaded via `<script>` tag before the main application code. This file holds the Supabase connection details: the Project URL and the **publishable** key (`sb_publishable_…`). Both are safe to expose client-side, because Row Level Security protects the data, not the key. Secret keys (`sb_secret_…`) and the legacy `anon`/`service_role` keys never go in it. See [ADR-014](./DECISIONS.md).

```js
// public/config.js
const CONFIG = {
  SUPABASE_URL: 'https://your-project.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'your-publishable-key-here'
};
```

A `public/config.example.js` with placeholder values is committed to the repo. The real `config.js` is gitignored so credentials stay out of version control.

`SUPABASE_URL` means "where the browser sends Supabase requests":

- **Local development:** copy `public/config.example.js` to `public/config.js` and fill in the dev project's values. The URL is the project's own `https://<ref>.supabase.co`: a local static server can't run the API proxy.
- **Production:** Cloudflare runs `sh scripts/write-config.sh` as the Worker's build command, which writes `public/config.js` from the build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. Its `SUPABASE_URL` is `'/api'`, the site's own address, which `supabase.js` resolves against the page's origin. The API proxy forwards `/api/*` to the project named in `wrangler.jsonc`'s `vars.SUPABASE_URL`, a runtime variable, and the build stops unless the build variable `SUPABASE_URL` names the same project (see [ADR-026](./DECISIONS.md)). The script also writes `public/_headers`, the security headers, from `scripts/_headers.template` (see [ADR-044](./DECISIONS.md)). These two file writes are the only "build" step; there is no bundling, transpiling, or npm. See [ADR-003](./DECISIONS.md).

### Database & Auth

- **Supabase** (free tier; kept awake between events by a scheduled GitHub Actions ping, see [ADR-004](./DECISIONS.md)) provides:
  - **PostgreSQL database** — 500 MB storage, more than sufficient for this use case.
  - **Supabase Auth** — built-in support for Google/Facebook OAuth and magic link authentication.
  - **Supabase Storage** — for flag image uploads (1 GB free).
- The Supabase JS client can be loaded via CDN `<script>` tag — no build tools required.

### File Storage (Flag Images)

- **Supabase Storage** — flag images stored in a dedicated bucket with public read access and authenticated upload.

### Email (Invitations, Magic Links & Reminders)

Supabase's custom SMTP setting (**Gmail SMTP**) only sends **Auth** emails, so emails are split by type (see [ADR-002](./DECISIONS.md)):

- **Magic links**: Handled natively by Supabase Auth, sent through Gmail SMTP.
- **Invitations**: Sent automatically by a small Supabase Edge Function (`invite-user`). It verifies the caller is an admin, then calls Supabase Auth's invite API, which sends the customised **Invite** template through Gmail SMTP. The invite link carries the invitation token.
- **RSVP follow-ups and event reminders**: The admin panel builds a `mailto:` link with the recipients in BCC and a prefilled, editable subject and body. It opens in the admin's own mail app, and the admin clicks Send. If the recipient list is too long for a link, the panel offers copy-to-clipboard instead.
- **Returning users**: People from previous years already have accounts, so they can't receive Supabase's invite email. After **Start New Year** resets everyone to "no response", the RSVP follow-up serves as their annual invitation.

See [`SETUP_SUPABASE.md`](./SETUP_SUPABASE.md) for SMTP and template configuration.

### Testing

Tests are written before implementation and need no installed tooling beyond Python 3 and Chrome (see [ADR-001](./DECISIONS.md)):

- **JS tests** (`tests/js/`): ES modules run in a real browser by a small hand-written harness (`tests/index.html`). `tests/run.sh` runs them in headless Chrome. Supabase is faked, so tests never touch the network.
- **Test tooling tests** (`tests/test_###_*.sh`, next to the tools they check): `bash` and `curl`, plus what the tool under test needs (`python3`, Chrome). `tests/test_035_test_server.sh` checks that `tests/server.py` answers a burst of 64 simultaneous requests. `tests/test_038_run_sh.sh` checks that `tests/run.sh` exits non-zero, and leaves no server or Chrome running, when the test page hangs, Chrome dies, or the script itself fails, under macOS's `/bin/bash` 3.2.
- **Database tests** (`tests/db/`): plain SQL `ASSERT` scripts, each wrapped in a transaction that rolls back. They are run in the Supabase SQL Editor against the **dev** project, never production.
- **Deploy tests** (`tests/deploy/`): `bash` and `curl`. Some also use `python3` to start a local server, and `test_030_deploy.sh` also uses Chrome and macOS's `osascript` to check the security headers and the generated `config.js`. `test_033_api_proxy.sh` checks a deployed site's `/api` proxy.

### Project Structure

Everything the browser loads lives in `public/`, the only folder Cloudflare serves (`assets.directory` in `wrangler.jsonc`). Everything else stays in the repo but is never served (see [ADR-003](./DECISIONS.md)). The one exception is `worker/api-proxy.js`, which Cloudflare deploys as the Worker's script (`main` in `wrangler.jsonc`) and runs, but never serves.

```
board-game-olympics/
├── public/                     ← Served by Cloudflare (wrangler.jsonc assets.directory)
│   ├── index.html              ← Landing page / dashboard (single URL, two views)
│   ├── config.js               ← Supabase settings (gitignored; generated at deploy, with SUPABASE_URL '/api')
│   ├── config.example.js       ← Placeholder settings (committed to repo)
│   ├── _headers                ← Security headers (gitignored; generated at deploy from scripts/_headers.template)
│   ├── css/
│   │   └── styles.css          ← All site styles in one file
│   ├── js/
│   │   ├── theme.js            ← Light/dark mode toggle, system preference detection (also inline in <head>)
│   │   ├── app.js              ← Main entry point, routing, auth state handling
│   │   ├── auth.js             ← Login, logout, magic link, SSO logic
│   │   ├── supabase.js         ← Supabase client initialization
│   │   ├── feed.js             ← Activity feed rendering and infinite scroll
│   │   ├── messages.js         ← Message board posting, rendering, infinite scroll
│   │   ├── profile.js          ← Profile editing, country selection, flag upload, RSVP
│   │   ├── rules.js            ← Rules page rendering
│   │   ├── admin.js            ← Admin page shell: access check, panel links, #/admin/<panel> routing
│   │   └── admin-<panel>.js    ← One file per admin panel, e.g. admin-invitations.js, admin-theme.js (ADR-041)
│   └── assets/
│       ├── images/
│       │   ├── logo.png            ← Site logo
│       │   ├── logo-small.png      ← Favicon / small version
│       │   ├── default-avatar.png  ← Generic icon for users without a flag
│       │   ├── meeple.svg          ← Meeple icon used for the "like" button
│       │   └── og-image.png        ← Open Graph social sharing image
│       └── favicon.ico
├── worker/
│   └── api-proxy.js            ← The Worker script: forwards /api/* to Supabase, nothing else (ADR-026)
├── db/
│   ├── migrations/             ← Ordered SQL: schema, RLS, storage, RPCs
│   └── seed/                   ← Admin seed (all envs) + 2025 test data (dev only)
├── supabase/
│   └── functions/
│       └── invite-user/        ← Reference copy of the invitation Edge Function
├── tests/
│   ├── index.html              ← Browser test runner page
│   ├── harness.js              ← Hand-written test harness
│   ├── run.sh                  ← Headless Chrome runner
│   ├── server.py               ← Stdlib static server that receives the headless test report
│   ├── test_035_test_server.sh ← Checks server.py keeps up with a burst of requests
│   ├── js/                     ← JS tests
│   ├── db/                     ← SQL tests (run in Supabase SQL Editor)
│   └── deploy/                 ← bash/curl deploy checks
├── scripts/
│   ├── write-config.sh         ← Cloudflare build command: writes public/config.js and public/_headers, and checks wrangler.jsonc names the same project
│   ├── _headers.template       ← The security headers write-config.sh copies to public/_headers (ADR-044)
│   └── keepalive.sh            ← The ping that keepalive.yml runs
├── .github/
│   └── workflows/
│       └── keepalive.yml       ← Pings Supabase every 3 days so the free tier doesn't pause
├── documentation/              ← Spec, decisions, issues, setup guides, content checklist
│   ├── SPEC.md
│   ├── DECISIONS.md
│   ├── ISSUES.md
│   ├── README.md
│   ├── SETUP_CLOUDFLARE.md
│   ├── SETUP_SUPABASE.md
│   ├── SEED_DATA_2025.md
│   ├── CONTENT_CHECKLIST.md
│   └── COLORS.md
├── wrangler.jsonc              ← Cloudflare hosting config: serve public/ as static assets, run worker/api-proxy.js for /api/* (ADR-030, ADR-026)
└── .gitignore
```

**Guiding principles for the structure:**

- **Served vs. not served**: only `public/` is served. `worker/api-proxy.js` is deployed as the Worker's script and runs, but is never served as a file. Site code uses relative paths so it works both at `/` in production and at `/public/` on a local server rooted at the repo. The one exception is production's `config.js`, whose `SUPABASE_URL` is `/api` (ADR-026).
- **One JS file per feature** — each file handles one area of the app. If a file gets too long, split it further, but start here.
- **One file per admin panel** — `admin.js` is only the admin page's shell: the access check, the panel links, and sending `#/admin/<panel>` to the right panel. Each panel's form and queries live in `admin-<panel>.js`, which exports one render function that `admin.js` puts in that panel's `ADMIN_PANELS` entry. Code a panel shares with the rest of the site lives with that feature instead, such as `flags.js` (the flag picker) or `moderation.js` (the Delete button the message board uses too). See [ADR-041](./DECISIONS.md).
- **CSS in one file** — for a small app, a single stylesheet is easier to maintain than scattered styles. Use comments to section it (e.g., `/* === Message Board === */`).
- **Assets separate from code** — images and icons in their own folder so they're easy to find and replace.
- **Documentation lives alongside the code** — the `documentation/` folder ships with the repo so anyone picking up the project has context.

### .gitignore

The `.gitignore` file is already created in the project root. It covers credentials (`config.js`), OS files, editor files, Claude Code (`.claude/`), Node modules (in case dev tooling is added later), and environment files. See the file directly for the full list.

---

## Page Structure

| Page | Access | Description |
|------|--------|-------------|
| **Home (logged out)** | Public | Simple event advertisement — name, date, location, description, and a login button. No user data visible. |
| **Home (logged in)** | Authenticated | Activity feed + message board. The main hub. |
| **Rules** | Authenticated | Event rules, how-to-play info, and a link to the external Google Sheet with the game list and point values. |
| **Profile** | Authenticated | View and edit your name, country, flag image, and RSVP status. |
| **Admin panel** | Admin only | Manage invitations, view users, send emails, moderate messages. |

---

## Yearly Lifecycle (Archive + Reset)

Board Game Olympics is an annual event. At the start of each new year's cycle, the admin resets the site for the new event:

- **Country claims** and **messages** from the previous year are archived (retained in the database) but no longer displayed in the UI.
- **User accounts persist** across years — returning participants don't need to re-register. However, their country, flag, and **RSVP status** are cleared (RSVP resets to "no response") for the new year so they can start fresh.
- **Invitations reset** — the admin sends a new round of invitations each year. Previous invitation records are archived.
- The admin updates the **event date**, **theme title**, and **theme description** for the new year via the admin panel.
- Archived data is kept in the database for the admin's records but is **not browsable in the app** (potential future feature).
- The admin panel should include a **"Start New Year"** action that handles the reset process.

---

## Session Management

- Users stay logged in via Supabase Auth session tokens, persisted in a **cookie** (not just `localStorage`) so the session survives browser restarts.
- The session cookie should be set to **not expire** (or have a very long max-age, e.g., 1 year). Users should stay logged in indefinitely unless they explicitly log out.
- Supabase Auth's `persistSession` option should be enabled, and the storage mechanism should be configured to use cookies. If Supabase's JS client doesn't natively support cookie storage, the session token can be mirrored to a cookie on login and read back on page load.
- A **logout button** is available on all authenticated pages. Logging out clears the session cookie.

---

## Responsive Design

- The site should be **mobile-friendly and responsive**. No native mobile app, but the layout should work well on phones and tablets.
- The sidebar (yearly theme) can collapse to a top banner or expandable section on small screens.

---

## Non-Goals (Out of Scope for V1)

- Game scheduling or bracket management.
- Real-time chat or WebSocket features.
- Mobile app (the site should be responsive, but no native app).
- Payment processing.
- Photo gallery or file sharing beyond flag images.
- Dynamically reading the Google Sheet game list into the app (see Future Enhancements).

---

## Future Enhancements

Ideas for potential future versions, not part of V1:

- **Dynamic Google Sheet integration** — instead of linking to the game list / point values spreadsheet, fetch it directly from a published Google Sheet and display it as a table within the Rules page. This is technically feasible (publish the sheet to the web and fetch as CSV/JSON), but adds a runtime dependency on Google's servers and parsing/display logic. Keeping it as a simple link for V1 avoids this complexity.

---

## Open Questions

No open questions — all major architectural decisions have been made.
