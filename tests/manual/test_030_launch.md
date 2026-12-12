# Manual checklist: launching production (ISSUE-030)

This checklist sets up the production Supabase project and Cloudflare in the right order (Part A), then checks the live site end to end (Part B). It runs once, at launch.

Part A comes in two phases (the Boss, 2026-12-12):
- **Phase 1: prod behind the `workers.dev` address.** This happens now, while the content is still being written. Nobody is invited yet.
- **Phase 2: go live.** Once nothing on the site is a placeholder, attach the domain and set the event. Then run Part B and invite people.

Each row says *what* to do and *where the details are*. The setup guides stay the one source for the clicks, so they can't disagree with this list. ISSUE-030's Notes say why each step is there. Record the date and a ✓, or what happened instead, beside each row.

Everything here happens on **prod**. It's the only checklist that does. Every other file in `tests/manual/` is for dev.

`<worker>` below stands for the Worker's free address, `boardgameolympics.<your-subdomain>.workers.dev`. It's on the Worker's overview page in Cloudflare.

## Before you start

1. **Every feature PR is merged,** and `tests/run.sh` on `master` shows `PASS — n/n` in all three time zones.
2. **Facebook is off** (ADR-048): `LOGIN_PROVIDERS` in `public/js/auth.js` holds Google only, so there's nothing to set up for it. That's done in ISSUE-030's PR.
3. **For Phase 2 only: the content.** CONTENT_CHECKLIST.md is done, and README § Placeholder content's `grep` finds only the event reminder's deliberate gap (ADR-049). The copy was delivered in ISSUE-040. The placeholder images still need replacing (README § Placeholder content). Phase 1 doesn't wait for this.
4. **For Part B: two test addresses** you can read mail for, other than the admin's. One is for the magic link and one has a Google account. They become test guests in Part B and are removed at the end.
5. **For Part B: a real phone** that can reach the internet. On the live site there's no home-network setup, unlike dev.

## Part A, Phase 1: prod behind the `workers.dev` address

| # | Do this | Details | Done when |
|---|---------|---------|-----------|
| A1 | Create the production Supabase project. It's separate from dev. | SETUP_SUPABASE.md Steps 1–2 | The project's dashboard opens. |
| A2 | Create the publishable and secret keys, then deactivate the legacy keys. | SETUP_SUPABASE.md Step 3 | The legacy keys show as deactivated. Note the Project URL and the publishable key for A10. |
| A3 | Apply **every** migration in `db/migrations/`, in number order, each once (`001` to `009`). The flag storage bucket comes from `003_storage.sql`, so there's nothing to click for it. | SETUP_SUPABASE.md Steps 5–6 (the migration table) | Each run says "Success". |
| A4 | Apply **only** `db/seed/001_admin.sql`. **Never** `002_test_data_2025.sql`: its safety check can't recognise a brand-new prod project. | SETUP_SUPABASE.md Step 7 | Success. Table Editor → `users` has one row, the admin. |
| A5 | Authentication: keep sign-ups on; magic link on; Gmail SMTP. Brand the Magic Link, Confirm signup and Invite templates, each linking with `{{ .ConfirmationURL }}`. Draft wording is fine for now. The final wording comes with the content, before Phase 2. | SETUP_SUPABASE.md Step 4 (and Step 8 for the Invite template) | A test email from the SMTP settings arrives. |
| A6 | Google: put prod's **Callback URL** (on prod's Google provider page) in the Google OAuth client's Authorized redirect URIs. Dev's client can take it as a second URI. Add `<prod ref>.supabase.co` to the consent screen's authorized domains, beside `boardgameolympics.net`. Check the consent screen is **In production**. Switch Google on in prod with the client's ID and secret. Skip Facebook (ADR-048). | SETUP_SUPABASE.md Step 4, Enable Google OAuth | Google is switched on in prod. |
| A7 | URL Configuration: Site URL `https://boardgameolympics.net`. Redirect URLs `https://boardgameolympics.net/**`, and **for Phase 1 only** `https://<worker>/**` so sign-in works on the `workers.dev` address. A17 removes it. Leave `www` unset: SETUP_CLOUDFLARE.md only sets up the bare domain. | SETUP_SUPABASE.md Step 4, Configure Redirect URLs | Saved. |
| A8 | Rate limits (Authentication → Rate Limits). Note the emails-per-hour limit: a batch of email invitations past it fails, and those invitations stay pending until Send again. Raise the per-IP limits for **token refreshes** and **sign-ups and sign-ins** to a few hundred every 5 minutes, because Supabase may see Cloudflare's address for every guest (ADR-026). | SETUP_SUPABASE.md Step 4, Rate limits | Values noted here: emails/hour ______, refreshes ______, sign-ins ______ |
| A9 | Deploy the `invite-user` Edge Function. | SETUP_SUPABASE.md Step 8 | It shows as deployed. |
| A10 | Point Cloudflare at prod, in this order. **a.** Set both `SUPABASE_URL` lines in `wrangler.jsonc` (`vars` and `previews.vars`) to prod's Project URL, on ISSUE-030's PR branch, and push. Claude can do this once you pass on the Project URL (it isn't secret). **b.** In the Worker's **Settings → Build**, set the build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to **prod's** values. Check that the build command is `sh scripts/write-config.sh`. From now until **d**, builds of `master` and of any other branch fail with "name different projects". That's harmless: the last good version stays live. **c.** Retry the PR's preview build, then run `tests/deploy/test_030_deploy.sh` and `tests/deploy/test_033_api_proxy.sh` against the preview's address. **d.** Merge the PR. Previews now use prod too, so a preview reads and writes the prod database: only open previews you trust (ADR-026). | SETUP_CLOUDFLARE.md Step 4 | The build log of `master` shows `write-config: wrote config.js and _headers … for https://<prod ref>.supabase.co`. |
| A11 | Check the `workers.dev` address: `tests/deploy/test_030_deploy.sh https://<worker>` and `tests/deploy/test_033_api_proxy.sh https://<worker>`. | SETUP_CLOUDFLARE.md Step 4, Check a deploy | Both end with `PASS`. In Phase 1, placeholder warnings are expected. |
| A12 | Keep-alive: change the two GitHub repo secrets `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` to prod's values, then run the workflow by hand. From now on dev isn't pinged. It pauses after about a week without use, and **Restore** in its dashboard brings it back. | SETUP_SUPABASE.md § Project Pausing; ISSUE-031 | Actions → keepalive goes green. |
| A13 | Sign in on `https://<worker>` with the admin's address. Use Google or the magic link: either checks prod's sign-in setup. This links the admin profile. **Don't** make invitations or set the event yet. | SETUP_SUPABASE.md Step 7, "On prod" | The dashboard, with the Admin link. |

Phase 1 ends here. Prod runs behind `https://<worker>`, the keep-alive keeps it awake, and nobody has been invited. Work on the content goes on in the repo against dev as usual.

## Part A, Phase 2: go live

| # | Do this | Details | Done when |
|---|---------|---------|-----------|
| A14 | The content is merged (Before you start, 3). In prod's dashboard, the Invite template's subject and body match SETUP_SUPABASE.md Step 8 and `documentation/email-templates/invite.html`. Magic Link and Confirm signup keep Supabase's default wording, linking with `{{ .ConfirmationURL }}`. | CONTENT_CHECKLIST.md; README § Placeholder content | `tests/deploy/test_030_deploy.sh https://<worker>` ends with `PASS` and **no** placeholder warnings. |
| A15 | Attach `boardgameolympics.net`. Then push any commit and check the domain survives that deploy. If it doesn't, declare it in `wrangler.jsonc` (`routes` with `custom_domain: true`) and set `workers_dev` explicitly. | SETUP_CLOUDFLARE.md Step 5; ISSUE-030 Notes (from ISSUE-034) | The domain still serves the site after the push. |
| A16 | `tests/deploy/test_030_deploy.sh https://boardgameolympics.net` and `tests/deploy/test_033_api_proxy.sh https://boardgameolympics.net`. Open `https://boardgameolympics.net/assets/images/og-image.png`. | SETUP_CLOUDFLARE.md Step 5 | Both `PASS`, and the link-preview image loads. |
| A17 | Decide `workers_dev` for launch, in `wrangler.jsonc`, not the dashboard. **Recommended: off.** Otherwise the site answers at two addresses, and sign-in on the second one would need its redirect URL kept. Turning it off doesn't turn off preview URLs. Either way, remove `https://<worker>/**` from prod's Redirect URLs (A7). | ISSUE-030 Notes (from ISSUE-034) | Decided: on / off. The redirect URL is removed. |
| A18 | On `https://boardgameolympics.net`, signed in as the admin, set the event date and theme in **Admin → Theme**, **before any invitation**. That creates this year's event: anything created earlier would be stamped with the calendar year (ADR-008). | SETUP_SUPABASE.md Step 7, "On prod" | The sidebar and the signed-out landing page show the date and theme. |

## Part B: smoke test on the live site

Keep DevTools' **Console** open on every page. A message about the **Content Security Policy** means the security headers block something the site needs. Stop, note the message, and fix `scripts/_headers.template` (ADR-044). No automated test loads the signed-in pages under the security headers, so this is the only check they get.

| # | Do this | Expect |
|---|---------|--------|
| B1 | Signed out, open `https://boardgameolympics.net`. | The landing page, with the date and theme from A18. No placeholder text. Nothing in the console. |
| B2 | As the admin, **Admin → Invitations**: make an invite link. | The link appears in the list. |
| B3 | In a private window, open the invite link and sign in with the **magic link**, using the first test address. Register with a name, a country and an RSVP. | The email arrives with the branded template. After registering, the dashboard. The `?invite=` token was still in the address bar after sign-in (`test_011_sign_in.md` rows 1–4, `test_012_registration.md`). |
| B4 | In another private window, use a second invitation with **Google** sign-in, using the second test address. | The dashboard after registering (`test_011_sign_in.md` rows 9–10). The login panel offers Google and the email form only, with no Facebook button. |
| B5 | As a test guest, upload a flag on the profile page, then replace it. | It shows on the profile and beside the guest's posts (`test_015_flag_upload.md` rows 3 and 6). No console messages. Flag pictures and uploads go through `/api` (ADR-026), so a CSP message here means `img-src` or `connect-src`. |
| B6 | Post a message, and give a meeple to another message. | Both show. The feed shows the country claim from B3. |
| B7 | Open the Rules page. | The rules, with no placeholder text. |
| B8 | As the admin, open **every** panel in the Admin header and do one harmless thing in each. Send one email invitation, to a test address only. Open one bulk email, and close the mail app without sending. | Each panel works. The invitation email arrives. |
| B9 | Close the browser completely, reopen it, and open the site. | Still signed in (the session cookie). |
| B10 | **On a real phone:** open the site and sign in as a test guest (the magic link, opened on the phone). Visit the dashboard, Rules and Profile, in both themes (the theme button). This is the real-phone check `test_029_responsive_a11y.md` put off until now. | Nothing scrolls sideways. Every button is easy to tap, and the text is readable without zooming. Anything wrong becomes a bug issue, not a launch blocker, unless it stops a guest from registering or posting. |
| B11 | **On the same phone:** **Profile** → **Replace flag**, and choose a photo from the phone's library. If it asks what size to send, choose the largest (**Actual Size**). This is `test_015_flag_upload.md` row 16, which ISSUE-036 put off until now. | "Flag saved." and the photo in the circle. The page doesn't reload or go blank while it checks the photo, which would mean the phone ran out of memory (ADR-035's amendment). "That picture is 2.4 MB…" is the 2 MB limit working: choose another photo. Note the phone's model and the photo's size here: ______ |
| B12 | Sign out. | The landing page. |

## Clean up

1. **Admin → Messages:** delete the test posts.
2. **Admin → Users:** remove the two test guests.
3. **Admin → Invitations:** revoke any test invitation that wasn't used.

Their flag files stay in storage, where nothing lists or shows them.

## Later

**HSTS.** Once HTTPS on the domain has been stable for a while, consider adding `Strict-Transport-Security: max-age=31536000`, either in `scripts/_headers.template` or in Cloudflare's SSL/TLS settings. Browsers remember it for the whole `max-age`, so it can't be taken back quickly. That's why it waits (ADR-044).

**Facebook.** To offer it, follow ADR-048's Consequences: the legal pages, the Facebook app made Live, the provider switched on in prod, then `LOGIN_PROVIDERS`.
