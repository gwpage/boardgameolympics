# Manual checklist: launching production (ISSUE-030)

This checklist is for launch day, run once. It sets up the production Supabase project and Cloudflare in the right order (Part A), then checks the live site end to end (Part B).

Each row says *what* to do and *where the details are*. The setup guides stay the one source for the clicks, so they can't disagree with this list. ISSUE-030's Notes say why each step is there. Record the date and a ✓, or what happened instead, beside each row.

Everything here happens on **prod**. It's the only checklist that does. Every other file in `tests/manual/` is for dev.

## Before you start

1. **Every feature PR is merged,** and `tests/run.sh` on `master` shows `PASS — n/n` in all three time zones.
2. **ISSUE-033 (the `/api` proxy).** If it has merged, its additions to SETUP_CLOUDFLARE.md and SETUP_SUPABASE.md apply as well, mainly the Worker's own `SUPABASE_URL` and the higher Auth rate limits. If it hasn't, launch without it. Guests whose ad blocker strips the sign-in token will then see "Can't reach Board Game Olympics".
3. **Content.** CONTENT_CHECKLIST.md is done. README § Placeholder content's `grep` finds nothing: every `data-placeholder` and `placeholder: true` is replaced, and so are the placeholder images and the email templates' placeholder text.
4. **Facebook.** Either it's ready (the `email` permission, privacy-policy and data-deletion URLs, the app switched to **Live**), or it's taken out of `LOGIN_PROVIDERS` in `public/js/auth.js` first. Otherwise its button leads to a Supabase error page.
5. **Two test addresses** you can read mail for, other than the admin's: one for the magic link and one with a Google account. They become test guests in Part B and are removed at the end.

## Part A: set up production, in this order

| # | Do this | Details | Done when |
|---|---------|---------|-----------|
| A1 | Create the production Supabase project. It's separate from dev. | SETUP_SUPABASE.md Steps 1–2 | The project's dashboard opens. |
| A2 | Create the publishable and secret keys, then deactivate the legacy keys. | SETUP_SUPABASE.md Step 3 | The legacy keys show as deactivated. Note the Project URL and publishable key for A10. |
| A3 | Apply **every** migration in `db/migrations/`, in number order, each once. The flag storage bucket comes from `003_storage.sql`, so there's nothing to click for it. | SETUP_SUPABASE.md Steps 5–6 (the migration table) | Each run says "Success". |
| A4 | Apply **only** `db/seed/001_admin.sql`. **Never** `002_test_data_2025.sql`: its safety check can't recognise a brand-new prod project. | SETUP_SUPABASE.md Step 7 | Success. Table Editor → `users` has one row, the admin. |
| A5 | Authentication: keep sign-ups on; magic link on; Gmail SMTP; the Magic Link, Confirm signup and Invite templates branded, each linking with `{{ .ConfirmationURL }}`. | SETUP_SUPABASE.md Step 4 (and Step 8 for the Invite template) | A test email from the SMTP settings arrives. |
| A6 | Google: consent screen **In production**, authorized domains `boardgameolympics.net` and `<ref>.supabase.co`, and prod's callback URL in the Google console. Facebook: the same, or skip it (Before you start, 4). | SETUP_SUPABASE.md Step 4, Google and Facebook | Both providers are switched on in Supabase. |
| A7 | URL Configuration: Site URL `https://boardgameolympics.net`, Redirect URLs `https://boardgameolympics.net/**`. Add `www` too, or leave `www` unset (SETUP_CLOUDFLARE.md only sets up the bare domain). | SETUP_SUPABASE.md Step 4, Configure Redirect URLs | Saved. |
| A8 | Rate limits (Authentication → Rate Limits): note the emails-per-hour limit. A batch of email invitations past it fails, and those invitations stay pending until Send again. If ISSUE-033 has merged, also raise the per-IP limits for sign-ins and token refreshes, as its setup step says. | ISSUE-030 Notes (from ISSUE-023); ADR-026 if merged | Values noted here: ______ |
| A9 | Deploy the `invite-user` Edge Function. | SETUP_SUPABASE.md Step 8 | It shows as deployed. |
| A10 | Cloudflare: set the build command `sh scripts/write-config.sh` and the build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, using **prod's** values. If ISSUE-033 has merged, also set both `SUPABASE_URL` lines in `wrangler.jsonc` (`vars` and `previews.vars`) to prod's Project URL and push; previews then use prod too, so give them the same values. A preview then reads and writes the prod database, so only open previews you trust (the Boss accepted this, ADR-026). Otherwise, if previews can have their own variables, give them dev's. | SETUP_CLOUDFLARE.md Step 4 | The build log shows `write-config: wrote config.js and _headers … for https://<prod ref>.supabase.co`. |
| A11 | Check the `workers.dev` address: `tests/deploy/test_030_deploy.sh https://<worker>.workers.dev` | SETUP_CLOUDFLARE.md Step 4, Check a deploy | It ends with `PASS`. Placeholder warnings mean Before you start, 3, isn't done. |
| A12 | Attach `boardgameolympics.net`. Then push any commit and check the domain survives that deploy. If it doesn't, declare it in `wrangler.jsonc` (`routes` with `custom_domain: true`) and set `workers_dev` explicitly. | SETUP_CLOUDFLARE.md Step 5; ISSUE-030 Notes (from ISSUE-034) | The domain still serves the site after the push. |
| A13 | Decide `workers_dev` for launch, in `wrangler.jsonc`, not the dashboard. Turning it off doesn't turn off preview URLs. | ISSUE-030 Notes (from ISSUE-034) | Decided: on / off |
| A14 | `tests/deploy/test_030_deploy.sh https://boardgameolympics.net`, and open `https://boardgameolympics.net/assets/images/og-image.png`. | SETUP_CLOUDFLARE.md Step 5 | `PASS`, and the link-preview image loads. |
| A15 | Sign in on the live site with the admin's address, to link the admin profile. Then, **before any invitation**, set the event date and theme in **Admin → Theme**. That creates this year's event: anything created earlier would be stamped with the calendar year (ADR-008). | SETUP_SUPABASE.md Step 7, "On prod" | The sidebar and the signed-out landing page show the date and theme. |
| A16 | Keep-alive: change the two GitHub repo secrets `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to prod's values, then run the workflow by hand. | SETUP_SUPABASE.md § Project Pausing; ISSUE-031 | Actions → keepalive goes green. |

## Part B: smoke test on the live site

Keep DevTools' **Console** open on every page. A message about the **Content Security Policy** means the security headers block something the site needs. Stop, note the message, and fix `scripts/_headers.template` (ADR-044). No automated test loads the signed-in pages under the security headers, so this is the only check they get.

| # | Do this | Expect |
|---|---------|--------|
| B1 | Signed out, open `https://boardgameolympics.net`. | The landing page, with the date and theme from A15. No placeholder text. Nothing in the console. |
| B2 | As the admin, **Admin → Invitations**: make an invite link. | The link appears in the list. |
| B3 | In a private window, open the invite link and sign in with the **magic link**, using the first test address. Register with a name, a country and an RSVP. | The email arrives with the branded template. After registering, the dashboard. The `?invite=` token was still in the address bar after sign-in (`test_011_sign_in.md` rows 1–4, `test_012_registration.md`). |
| B4 | In another private window, use a second invitation with **Google** sign-in, using the second test address. | The dashboard after registering (`test_011_sign_in.md` rows 9–10). If Facebook is on, try it once too. |
| B5 | As a test guest, upload a flag on the profile page, then replace it. | It shows on the profile and beside the guest's posts (`test_015_flag_upload.md` rows 3 and 6). No console messages: flag images and uploads are the parts the security headers name Supabase for. |
| B6 | Post a message, and give a meeple to another message. | Both show. The feed shows the country claim from B3. |
| B7 | Open the Rules page. | The rules. |
| B8 | As the admin, open **every** panel in the Admin header and do one harmless thing in each. Send one email invitation, to a test address only. Open one bulk email, and close the mail app without sending. | Each panel works. The invitation email arrives. |
| B9 | Close the browser completely, reopen it, and open the site. | Still signed in (the session cookie). |
| B10 | Sign out. | The landing page. |

## Clean up

1. **Admin → Messages:** delete the test posts.
2. **Admin → Users:** remove the two test guests.
3. **Admin → Invitations:** revoke any test invitation that wasn't used.

Their flag files stay in storage, where nothing lists or shows them.

## Later

**HSTS.** Once HTTPS on the domain has been stable for a while, consider adding `Strict-Transport-Security: max-age=31536000`, either in `scripts/_headers.template` or in Cloudflare's SSL/TLS settings. Browsers remember it for the whole `max-age`, so it can't be taken back quickly. That's why it waits (ADR-044).
