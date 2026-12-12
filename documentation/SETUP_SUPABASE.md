# Supabase Setup Guide

This guide walks you through signing up for Supabase and configuring the database, authentication, and file storage for Board Game Olympics.

---

## Step 1: Create a Supabase Account

1. Go to [supabase.com](https://supabase.com) and click **"Start your project"**.
2. Sign up with your GitHub account (easiest) or with email and password.
3. No credit card required for the free tier.

---

## Step 2: Create a New Project

1. Once logged in, click **"New Project"**.
2. Fill in the details:
   - **Project name**: `board-game-olympics` (or whatever you prefer).
   - **Database password**: Choose a strong password and save it somewhere safe. You'll need this if you ever connect directly to PostgreSQL.
   - **Region**: Pick the region closest to the majority of your event attendees (e.g., `us-east-1` for the eastern US).
3. Click **"Create new project"**. It takes about a minute to provision.

**Create two projects:** `board-game-olympics-dev` for development and testing, and `board-game-olympics` for production. The free tier allows two. Follow this guide for each. The dev project gets the 2025 test data, and SQL tests run there; production never gets either.

---

## Step 3: Get Your API Keys

Supabase is retiring the legacy JWT-based `anon` and `service_role` keys **by the end of 2026**. This project uses only the keys that replace them ([ADR-014](./DECISIONS.md)):

| Key | Looks like | Replaces | Where it goes |
|-----|------------|----------|---------------|
| **Publishable** | `sb_publishable_…` | `anon` | Anywhere public: `public/config.js`, the Cloudflare build variable, the GitHub Actions secret |
| **Secret** | `sb_secret_…` | `service_role` | Server-side only. The `invite-user` Edge Function reads it from its environment automatically, so you never copy it anywhere. |

### Find the URL and publishable key

1. Open the project and click **Connect** at the top of the dashboard.
2. Note down two values:
   - **Project URL**: something like `https://abcdefg.supabase.co`. This is your API endpoint.
   - **Publishable key**: starts with `sb_publishable_`.
3. Put them where they're needed:
   - **Local development (dev project):** copy `public/config.example.js` to `public/config.js` and fill in `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`. See the [developer guide](./README.md#local-development).
   - **Production:** set the Cloudflare build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` on the Worker, under **Settings → Build → Build variables and secrets** (ISSUE-030, ADR-030). Put the same Project URL in `wrangler.jsonc`'s `vars.SUPABASE_URL` too: it's where the site's API proxy sends requests, and the build stops if the two differ (SETUP_CLOUDFLARE.md Step 4, ADR-026).

The app creates its Supabase client from these values in `public/js/supabase.js`. You don't need to paste any code.

### Create the new keys, if the project doesn't have them yet

1. Go to **Project Settings** → **API Keys** and open the **Publishable and secret API keys** tab.
2. If you see a **Create new API keys** button, the project still has only legacy keys. Click it. This creates a publishable key and a secret key, each named `default`.

### Deactivate the legacy keys

Creating new keys does **not** turn off the old ones. This project never uses the legacy keys, so turn them off on both projects. Then a leaked old key is useless.

1. Go to **Project Settings** → **API Keys**, the same page as above.
2. Deactivate the legacy `anon` and `service_role` keys. You can reactivate them later if needed.

### Rules for the keys

- **The publishable key is safe to expose.** Row Level Security protects the data, not the key. Requests made with it run as the Postgres role `anon` when nobody is signed in, and as `authenticated` when a user is. The RLS policies are written for those two roles, and the role names haven't changed.
- **The secret key is never exposed.** It runs as `service_role`, which bypasses RLS completely. Never put it in `public/`, `config.js`, a Cloudflare build variable, a GitHub secret, a chat or a screenshot. Supabase rejects a secret key sent from a browser with HTTP 401, but a leaked key is still dangerous from anywhere else. If it leaks, create a new secret key on the **API Keys** page, then delete the leaked one. Revoking a secret key doesn't sign anybody out.
- **Send keys in the `apikey` header only.** `Authorization: Bearer …` is reserved for a signed-in user's access token. A publishable key sent there isn't refused: Supabase treats the request as signed out (`anon`), so anything that needs a signed-in user fails with `42501` ("permission denied"). supabase-js does this for you; it matters for hand-written `curl` calls such as the keep-alive ping (ISSUE-031).
- **Which key signs sessions doesn't matter here.** Recently created projects, dev included, sign users' sessions with the newer JWT signing keys (ES256, **Project Settings → JWT Keys**), not the legacy JWT secret. Nothing in the site depends on which one does, so there's nothing to change for this guide. (Corrected 2026-12-07, ISSUE-033: this used to say sessions were still signed with the legacy secret.)

---

## Step 4: Set Up Authentication

People sign in with Google or a magic link (a one-time link by email). Facebook is off for launch, until its app can go live ([ADR-048](./DECISIONS.md)); its steps are below for later. Signing in only proves who someone is. Whether they get in is decided afterwards by the site's database: the `claim_membership` check (ISSUE-012) and Row Level Security. So Supabase itself must let new people sign up, and the site does the turning away. How the site uses all this is in ADR-025 and `public/js/auth.js`.

The dashboard gets rearranged from time to time. If a menu below has moved, search the dashboard for the setting's name.

### Keep sign-ups switched on

**Authentication → Sign In / Providers → User Signups → Allow new users to sign up: on.**

An invited guest's first sign-in creates their Supabase account. With sign-ups off, every new guest is locked out. Someone who signs up without an invitation gets an account with no profile behind it, so they see "You're not on the guest list" and can't read anything.

### Enable Magic Link (Email Login)

1. **Authentication → Sign In / Providers → Email**: enabled (it is by default). Leave **Confirm email** on. **This one is a security setting.** The site links a new account to an existing profile, or to an email invitation, by its address (ADR-031). With **Confirm email** off, Supabase accepts any address without checking it, so anyone could sign up as a seeded guest and take over their profile.
2. **Email OTP Expiration**: leave it at 3600 seconds (1 hour). A link used after that, or used twice, brings the visitor back to the site with "That sign-in link has expired or has already been used".
3. Nothing else to set. The site decides who may get a *new* account by magic link. It asks Supabase to create one only when the visitor arrived with an invite token (`?invite=…`). Without one, an unknown address is refused (`otp_disabled`), and the site says there's no account yet.

Seeded and admin-created guests have a profile but no Supabase account yet. Their first sign-in must be with Google, or through an invite link. Whichever they use, `claim_membership` then links the new account to their profile by address (ISSUE-012, ADR-031).

### Email templates

**Authentication → Emails → Templates** (older dashboards: **Authentication → Email Templates**). Three templates matter:

| Template | When it's sent |
|----------|----------------|
| **Magic Link** | A returning guest asks for a sign-in link. |
| **Confirm signup** | Probably: a first-time guest asks for a link with an invite token, while **Confirm email** is on. Supabase's docs don't say which of these two a brand-new address gets. The manual sign-in checklist (`tests/manual/test_011_sign_in.md`) records which one arrives. Brand both. |
| **Invite** | The admin invites someone by email (ISSUE-022, ISSUE-023). |

In every template, **the link must be `{{ .ConfirmationURL }}`**. It carries the `redirect_to` the site asked for, and that is where the invite token travels. A link built from `{{ .SiteURL }}` sends the guest to the home page without their token. If you ever build the link by hand, use `{{ .RedirectTo }}`, never `{{ .SiteURL }}`.

**Magic Link** and **Confirm signup** keep Supabase's default wording (the Boss, 2026-12-12, ISSUE-040; [CONTENT_CHECKLIST.md](./CONTENT_CHECKLIST.md) § Copy — Magic Link Email). Supabase's defaults link with `{{ .ConfirmationURL }}`: check they still do. The **Invite** wording is in Step 8.

### Configure Email (SMTP)

Supabase's built-in email is for trying things out:
- It only sends to members of your Supabase organization. Anyone else is refused (`email_address_not_authorized`), and the site says "The site can't send email to that address yet".
- It sends about 2 emails an hour.

So configure a custom SMTP provider before anyone else uses the site:

1. Go to **Authentication → Emails → SMTP Settings** (older dashboards: **Project Settings → Authentication → SMTP Settings**).
2. Toggle on **"Enable Custom SMTP"**.
3. Enter your **Gmail SMTP** credentials:
   - **Host**: `smtp.gmail.com`
   - **Port**: `587`
   - **Username**: your Gmail address (e.g., `gwpage@gmail.com`)
   - **Password**: a Gmail App Password (not your regular password — see below)
   - Free, 500 emails/day limit — more than enough for this project.
4. Set the **Sender name** to "Board Game Olympics" and **Sender email** to your Gmail address.
5. Click **Save**.
6. **Authentication → Rate Limits**: with custom SMTP, Supabase allows 30 emails an hour by default. Raise it if you'll send a big batch of invitations at once.

**How to generate a Gmail App Password:**

1. Go to [myaccount.google.com/security](https://myaccount.google.com/security).
2. Ensure **2-Step Verification** is turned on (required for App Passwords).
3. Go to [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords).
4. Create a new app password (name it something like "Board Game Olympics").
5. Copy the 16-character password and paste it into the Supabase SMTP settings.

### Enable Google OAuth

1. In [console.cloud.google.com](https://console.cloud.google.com), create a project (or use an existing one).
2. Set up the **OAuth consent screen** (Google Auth Platform → Branding, Audience):
   - **App name**: Board Game Olympics. **User support email** and **developer contact**: your address.
   - **Authorized domains**: `boardgameolympics.net`, and your Supabase project's domain, `<project-ref>.supabase.co`.
   - **Scopes**: `openid`, `…/auth/userinfo.email` and `…/auth/userinfo.profile`. These are all Supabase asks for. They're non-sensitive, so Google doesn't need to review the app.
   - **Audience → Publishing status: In production.** While it says **Testing**, only the test users you list can sign in, and everyone else is turned away by Google.
3. **APIs & Services → Credentials → Create Credentials → OAuth client ID**:
   - Application type: **Web application**.
   - **Authorized redirect URI**: `https://<project-ref>.supabase.co/auth/v1/callback` (shown on the Supabase Google provider page as **Callback URL**). No JavaScript origins are needed.
4. In Supabase, **Authentication → Sign In / Providers → Google**: turn it on, and paste the **Client ID** and **Client Secret**. Click **Save**.

Google's sign-in screen says you're continuing to `<project-ref>.supabase.co`, not to boardgameolympics.net. Changing that needs Supabase's paid custom-domain add-on; it isn't worth it for this site.

### Enable Facebook OAuth

**Skip this at launch.** The site doesn't offer Facebook yet ([ADR-048](./DECISIONS.md)): `LOGIN_PROVIDERS` in `public/js/auth.js` holds Google only. These steps are for when it's added back, which also needs `{ id: 'facebook', label: 'Facebook' }` back in that list.

1. In [developers.facebook.com](https://developers.facebook.com), **Create app**. Choose the use case **Authenticate and request data from users with Facebook Login** (older dashboards ask for an app type instead: choose **Consumer**). Meta changes this flow often; the goal is an app with Facebook Login.
2. In the Facebook Login use case, add the **email** permission next to **public_profile**. Without `email`, Supabase can't learn the guest's address, and the sign-in fails.
3. **Facebook Login → Settings → Valid OAuth Redirect URIs**: `https://<project-ref>.supabase.co/auth/v1/callback`.
4. **App settings → Basic**: fill in **App domains** (`boardgameolympics.net`), **Privacy Policy URL**, **User data deletion** (an instructions URL is enough), a category and an icon. Meta won't let the app go live without the privacy policy and deletion instructions. The site has neither yet; see [CONTENT_CHECKLIST.md](./CONTENT_CHECKLIST.md) § Legal Pages.
5. **Publish** the app (switch it to **Live**). In development mode, only people with a role on the app can sign in.
6. In Supabase, **Authentication → Sign In / Providers → Facebook**: turn it on, and paste the **App ID** and **App Secret**. Click **Save**.

**Until Facebook is switched on in Supabase**, the "Continue with Facebook" button leads to a bare Supabase error page (`Unsupported provider: provider is not enabled`), not back to the site. That's why it's out of `LOGIN_PROVIDERS` for now: add it back only after step 6.

### Configure Redirect URLs

After signing in, Supabase sends the visitor back to the address the site asks for: the page plus `?invite=<token>` when there is one. Supabase only does that for addresses on its allow list. **An address that isn't allowed is replaced by the Site URL**, so sign-in still works but the invite token is lost on the way, and the guest ends up "not on the guest list".

**Authentication → URL Configuration**:

| Project | Site URL | Redirect URLs |
|---------|----------|---------------|
| prod | `https://boardgameolympics.net` | `https://boardgameolympics.net/**` |
| dev | `http://localhost:8000/public/` | `http://localhost:8000/**` and `http://127.0.0.1:8000/**` |

- `**` matches anything, including `/public/` and `?invite=…`. A single `*` stops at `/` and `.`, so it isn't enough.
- Supabase also accepts addresses on the Site URL's own host, but its docs don't promise it, so prod lists its own domain anyway.
- If the site also answers at `www.boardgameolympics.net`, either redirect `www` to the bare domain (ISSUE-030) or add `https://www.boardgameolympics.net/**`.
- Supabase's own callback (`https://<project-ref>.supabase.co/auth/v1/callback`) goes in the Google and Facebook consoles, not here. It stays the same behind the site's `/api` proxy, because Google sends the browser straight to Supabase (ADR-026).
- To test sign-in on a Cloudflare preview of a branch, add that preview's address to the project the preview uses: `https://<preview address>/**`. Remove it afterwards.

To check it works: follow the manual sign-in checklist (`tests/manual/test_011_sign_in.md`). The invite token must still be in the address bar after signing in.

### Rate limits

**Authentication → Rate Limits.** Supabase limits sign-ins, sign-in links and session refreshes per IP address, every 5 minutes. On the live site, sign-ins and refreshes go through the site's `/api` proxy, a Cloudflare Worker, and Supabase may see Cloudflare's address for every guest instead of each guest's own (ADR-026). Then all the guests share one allowance. A refresh refused for that reason can sign a guest out.

On **prod**, before launch:
- Raise **token refreshes** and **sign-ups and sign-ins** to several times the number of guests (for 60 guests, a few hundred every 5 minutes each).
- Check which address Supabase records: sign in on a preview, then look at **Logs → Auth**. ISSUE-033's manual checklist (`tests/manual/test_033_ad_blocker.md`, row B9) has a box for it. If it's each guest's own, the defaults are fine.
- The email limit is covered in Configure Email (SMTP), above.

---

## Step 5: Set Up Storage (for Flag Images)

**Nothing to click.** The `flags` bucket and its access rules come from `db/migrations/003_storage.sql`, which you apply with the other migrations in Step 6. It needs the helper functions from `001_schema.sql`, so it can't run any earlier.

What it sets up ([ADR-018](./DECISIONS.md)):

- A **public** bucket named `flags`. Anyone can load a flag image from its URL, signed in or not.
- Uploads are limited to **2 MB** (2,097,152 bytes) and to **JPEG or PNG**. The Storage API refuses anything else. There's no limit in pixels: a flag can be any width and height (ISSUE-036; the 1024 × 1024 px limit the upload form used to check is gone). The upload form also checks that the file's bytes really are a JPEG or PNG and that the browser can decode it, because a bucket can't check either.
- Each member has a folder named after their profile id: `flags/{member id}/{timestamp}.png`.

| Who | Can do in `flags` |
|-----|-------------------|
| **Anyone** | Load a flag from its public URL. Nobody can list the bucket. |
| **Member** | Upload, replace, rename and delete files in their own folder only. |
| **Admin** | The same, in every member's folder, to set a flag for someone. |
| **Signed in, not a member**, or signed out | Nothing. |

**If the bucket was set up by hand from an older version of this guide** (the dev project was), the migration corrects the bucket's settings. It doesn't remove hand-made policies, though, and Postgres combines policies with OR, so one loose policy undoes the rules above. Before running `test_004_storage.sql`, go to **Storage** → **Policies** and delete every policy on the `flags` bucket that isn't one of `flags_select`, `flags_insert`, `flags_update` or `flags_delete`. If you miss one, the test fails and names it.

The project-wide upload limit (**Storage** → **Settings**, 50 MB on the free plan) is well above 2 MB, so leave it alone.

---

## Step 6: Create the Database Tables

The schema lives in `db/migrations/`, as numbered SQL files. Apply them **in order**, once per project:

1. Go to **SQL Editor** in the left sidebar.
2. Click **"New query"**.
3. Paste the whole of `db/migrations/001_schema.sql` and click **Run**. Expect "Success. No rows returned".
4. Repeat for each later migration file (`002_…`, `003_…`) in number order.

Each migration runs in a single transaction, so it applies completely or not at all. Re-running one is harmless.

The migrations, in order:

| File | What it adds |
|------|--------------|
| `001_schema.sql` | The six tables, their checks and triggers |
| `002_rls.sql` | Privileges, Row Level Security, `get_public_event_info()`, `admin_list_users()` |
| `003_storage.sql` | The `flags` bucket and its policies (Step 5) |
| `004_activity_feed.sql` | The `activity_feed` view |
| `005_membership.sql` | `claim_membership()`, `complete_registration()`, `users.registered_at` |
| `006_invitation_revocation.sql` | Revoking an invitation through the API: pending → revoked only |
| `007_admin_users.sql` | Register, remove and bring back users (the Users panel) |
| `008_email_invitations.sql` | `create_email_invitations()` (the Invitations panel's email form). Sending also needs the function in Step 8. |
| `009_start_new_year.sql` | `start_new_year()` (the New Year panel). Applying it changes no data; running Start New Year does, for good. |

**Check it worked (dev project only):** paste and run each test file in `tests/db/` in number order (`test_002_schema.sql`, `test_003_rls.sql`, `test_004_storage.sql`, `test_012_claim_membership.sql`, `test_018_activity_feed.sql`, `test_021_invitations.sql`, `test_023_email_invitations.sql`, `test_024_admin_users.sql`, `test_025_event_settings.sql`, `test_026_moderation.sql`, `test_028_new_year.sql`). `test_005_seed.sql` checks the seed data, so run it after Step 7. The tests change nothing (everything is rolled back), and each passes with "Success. No rows returned". See the [developer guide](./README.md#database-tests-sql) for details.

### Enable Row Level Security (RLS)

Supabase exposes your database via a public REST API, so **table privileges and Row Level Security are the real security boundary**. The publishable key in the browser is not a secret.

- `001_schema.sql` turns RLS on for every table, with no policies.
- `002_rls.sql` adds the privileges and policies. It revokes every privilege from the API roles, then grants back exactly what each one needs. Supabase's default privileges for new tables differ between projects, so nothing relies on them ([ADR-015](./DECISIONS.md)).

The access rules (details in [ADR-015 – ADR-017](./DECISIONS.md) and the comments in `002_rls.sql`):

| Who | Can do |
|-----|--------|
| **Signed out** (`anon`) | Nothing on any table. Can call `get_public_event_info()`, which returns only the current event's year and date. |
| **Signed in, not a member** (never invited, or deactivated) | Nothing. Sees no rows anywhere. |
| **Member** | Read the name, country, flag, RSVP and role of active members, but **not emails**. Update their own name, country, flag and RSVP. Read and post this year's messages, as themselves. Like and unlike as themselves. Read this year's country claims, the event settings, and the `activity_feed` view (this year's claims and messages together). |
| **Admin** | Everything a member can, plus: see deactivated profiles, and every email via `admin_list_users()`. Edit anyone's name, country, flag and RSVP. Read, create and revoke invitations; create email invitations with `create_email_invitations()`, which skips addresses already on the guest list. Delete any message. Create and edit event settings. Start a new year with `start_new_year()`, which also clears everyone's country, flag and RSVP. |

Nobody can, through the API:
- edit a message, or delete one unless they're the admin;
- write a country claim (a trigger records them, [ADR-011](./DECISIONS.md));
- delete a profile, invitation or event settings;
- read earlier years' messages and claims (they stay in the database as the archive, visible in the dashboard).

Role, email and deactivation changes go through admin RPCs (ISSUE-024).

**Client rule:** reads of `users` must list their columns (`id, name, country, flag_url, rsvp, role, created_at`). `select=*` asks for the hidden email column too, so it is refused.

---

## Step 7: Seed the Data

The seed scripts are in `db/seed/`. Apply them after all the migrations, the same way: **SQL Editor** → **New query** → paste the whole file → **Run**.

| File | Apply to | What it adds |
|------|----------|--------------|
| `001_admin.sql` | **Every project, prod included** | The first admin: Wiley Page, gwpage@gmail.com. |
| `002_test_data_2025.sql` | **Dev only. Never prod.** | The 2025 test event from [`SEED_DATA_2025.md`](./SEED_DATA_2025.md): the event settings, 20 fake people with their countries and claims, 20 messages and 49 likes. |

1. Apply `db/seed/001_admin.sql`.
2. **Dev only:** apply `db/seed/002_test_data_2025.sql`.
3. **Dev only:** run `tests/db/test_005_seed.sql`. It passes with "Success. No rows returned". Run it right after seeding: once you've changed a seeded person's data on dev (say, liking a message as Wiley), it fails, and that's expected.

Each file runs in one transaction, and both are safe to run again. They add only what's missing and never change or delete an existing row ([ADR-019](./DECISIONS.md)). So re-seeding won't undo anything you've changed on dev.

**How the admin gets admin rights.** The seed creates the profile but doesn't link it to a login. The first time someone signs in with gwpage@gmail.com, the app links that login to the profile (ISSUE-012), and that account is the admin from then on. The fake people have no login, so nobody can sign in as them.

**The test-data script refuses to run**, and changes nothing, if `001_admin.sql` hasn't been applied or if the database already has an event after 2025. The second check keeps it out of prod once a real event has been set up. A brand-new prod project has no events yet, though, so there the only protection is not pasting it in.

**On prod**, there's no event until the admin sets the date and theme in the admin panel (ISSUE-025). Do that before sending any invitations (ADR-008).

**Locked out of admin?** For example, if the admin profile was deactivated or demoted by mistake. Re-running the seed won't fix that, because it never changes an existing row. Run this in the SQL Editor instead:

```sql
update public.users
set role = 'admin', is_active = true, deactivated_at = null
where lower(email) = 'gwpage@gmail.com';
```

---

## Step 8: Deploy the `invite-user` Function

This small Edge Function sends email invitations ([ADR-002](./DECISIONS.md), [ADR-029](./DECISIONS.md)). Do this on each project, after Step 6. Try it on dev first.

1. In the left sidebar, click **Edge Functions**.
2. Click **Deploy a new function** → **Via Editor**.
3. Name it exactly `invite-user`.
4. Replace all the sample code with the whole of `supabase/functions/invite-user/index.ts`.
5. Click **Deploy function**. It takes under a minute.

**Nothing else to set.** Supabase gives the function its URL and keys (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEYS`, `SUPABASE_SECRET_KEYS`). Never paste a key into the code. If the function has a JWT verification setting, leave it on, which is the default.

**The Invite email.** In **Authentication** → email templates, open **Invite**. Set the subject to `You're invited to the Board Game Olympics!` and the body to `documentation/email-templates/invite.html`. That file is the reference copy, so change it there first. Its link must stay `{{ .ConfirmationURL }}`: that's what carries the invite token. The body names the event date and the theme, so update it every year before inviting anyone (README § Admin: New Year panel).

**To update the function later**, change `index.ts` in the repo, run `tests/run.sh`, then paste the file into the function's code editor and click **Deploy updates**. The dashboard keeps no history, so the repo copy is the only one.

**Check it (dev only).** `tests/deploy/test_022_invite_function.sh` checks that the function turns away everyone it should. It sends no email. It needs the access tokens of two people signed in on dev: one linked member who isn't the admin, and the admin. (Each is linked to their profile the first time they sign in with its address: [README § Joining](./README.md#joining-invitations-and-registration).) Use one terminal window throughout, because the tokens only exist in the window where you load them. For each person in turn:

1. Sign in on the local site. Use a second browser or a private window for the second person.
2. Open DevTools → **Console** and run this, which copies the access token:
   ```js
   copy(JSON.parse(decodeURIComponent(document.cookie.split('; ')
     .filter((c) => /^sb-.*-auth-token/.test(c)).sort()
     .map((c) => c.slice(c.indexOf('=') + 1)).join(''))).access_token)
   ```
3. Straight away, before you copy anything else, run that person's line in the terminal. It takes the token from the clipboard (`pbpaste`, built into macOS), so the token never appears on screen or in your shell history.
   ```sh
   export MEMBER_JWT="$(pbpaste)"   # just after copying the member's token
   export ADMIN_JWT="$(pbpaste)"    # just after copying the admin's token
   ```

**Don't paste a token into the terminal.** A token is usually longer than 1,023 characters, which is all macOS accepts on one line of terminal input. Past that, Return does nothing and the terminal seems frozen. Press Ctrl-C to get out. Pasted onto a command line instead, it ends up in your shell history, and zsh may say `export: not valid in this context`.

Then, in the same window, clear the clipboard, check both tokens, and run the script:

```sh
pbcopy < /dev/null
echo "member: ${#MEMBER_JWT} characters, starts ${MEMBER_JWT:0:3}; admin: ${#ADMIN_JWT} characters, starts ${ADMIN_JWT:0:3}"
tests/deploy/test_022_invite_function.sh
```

The `echo` prints only each token's length and first three characters. Both should be several hundred characters or more and start with `eyJ`, as every token does. Anything else means the clipboard held something else, so copy that person's token again and rerun their line. Tokens last an hour. Anyone holding one can act as that person until then, so don't paste them anywhere else.

**Then send one real invitation**, because the script never does. With `ADMIN_JWT` set, and an address of yours that has no account on dev:

```sh
curl -i -X POST "https://<dev-ref>.supabase.co/functions/v1/invite-user" \
  -H "apikey: <dev publishable key>" -H "Authorization: Bearer $ADMIN_JWT" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"<your address>\",\"redirectTo\":\"http://localhost:8000/public/?invite=$(printf 'a1%.0s' {1..32})\"}"
```

Expect `{"ok":true}` and an email whose link ends up at `localhost:8000/public/?invite=a1a1…`. If `?invite=` is missing, the address isn't on the redirect allow list (Step 4). Supabase's built-in email only reaches the project's own team; anyone else needs SMTP (Step 4).

From then on, invitations are sent from the admin panel: **Admin** → **Invitations** → **Email invitations**, which needs `008_email_invitations.sql` (Step 6). On dev, check it with [`tests/manual/test_023_email_invitations.md`](../tests/manual/test_023_email_invitations.md).

---

## Important: Free Tier Limitations

### Project Pausing

**Supabase pauses a free-tier project after 7 days of inactivity.** Visitors then see errors until someone restores it from the dashboard.

A GitHub Actions workflow, `.github/workflows/keepalive.yml`, prevents that ([ADR-004](./DECISIONS.md)). Every 3 days it runs `scripts/keepalive.sh`, which calls `get_public_event_info()` with the publishable key. If the ping fails, the run fails and GitHub emails you.

**Set it up (once):**

1. On GitHub, open the repo → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**. Add two, using the values from Step 3:
   - `SUPABASE_URL`: the Project URL, `https://<ref>.supabase.co`.
   - `SUPABASE_PUBLISHABLE_KEY`: the key starting `sb_publishable_`. Never the secret key; the script refuses it.
2. Open **Actions** → **keepalive** → **Run workflow**, and check the run goes green. The button appears once the workflow is on `master`.

**It pings one project.** Until production exists, use the dev project's values. At launch (ISSUE-030), change both secrets to the production values. From then on dev can pause when idle, and that's fine: restore it when you next need it.

**Re-enable it when GitHub turns it off.** The repo is public, and GitHub disables scheduled workflows in a public repo after 60 days without repo activity. Between events, expect an email about it 2 or 3 times a year. When it comes:

1. Open **Actions** → **keepalive** → **Enable workflow**.
2. Click **Run workflow** once, because the next scheduled run may be 3 days away.

**If a run fails**, its log says why:

| Log says | Do this |
|----------|---------|
| `HTTP 540: the project is paused` | Open the project in the Supabase dashboard and click **Restore project**. Then run the workflow again. |
| `is not set` | Add the missing repo secret (above). |
| `is not a publishable key` | Replace the secret with the `sb_publishable_…` key. If it was a secret key, also revoke it in Supabase. |
| `couldn't connect` | Check `SUPABASE_URL`, and [status.supabase.com](https://status.supabase.com). |
| `HTTP 401` | The publishable key is wrong or was revoked. Copy it again from Step 3. |
| `HTTP 404` | `db/migrations/002_rls.sql` isn't applied to that project. |

The other way to avoid pausing is the Pro plan ($25/month), which never pauses.

### Free Tier Limits

| Resource | Limit |
|----------|-------|
| Projects | 2 |
| Database storage | 500 MB |
| Database egress | 2 GB / month |
| Auth MAUs | 50,000 |
| File storage | 1 GB |
| Storage egress | 2 GB / month |
| Edge function invocations | 500,000 / month |

All of these are well beyond what Board Game Olympics will need.

---

## Useful Links

- [Supabase documentation](https://supabase.com/docs)
- [Supabase Auth guides](https://supabase.com/docs/guides/auth)
- [Supabase Storage guides](https://supabase.com/docs/guides/storage)
- [Row Level Security guide](https://supabase.com/docs/guides/database/postgres/row-level-security)
- [Supabase JS client reference](https://supabase.com/docs/reference/javascript/)
- [Supabase pricing](https://supabase.com/pricing)
