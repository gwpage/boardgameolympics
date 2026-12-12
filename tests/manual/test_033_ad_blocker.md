# Manual test: signing in with an ad blocker that strips the token (ISSUE-033)

Some ad blockers remove the sign-in token from requests to another site. AdGuard's **Block third-party Authorization header** option does. The site now sends every Supabase request to its own address, under `/api/`, and a Worker script passes them on (ADR-026). When the token goes missing anyway, the site says so instead of "Can't reach Board Game Olympics".

The automated tests check the Worker script with a fake runtime (`tests/js/test_033_api_proxy.js`), the message with a fake client (`tests/js/test_033_blocked_token.js`), and a deployed copy with curl (`tests/deploy/test_033_api_proxy.sh`). None of them runs a real ad blocker, or a real sign-in through the proxy. This checklist does.

- **Part A** runs on **dev**, from your computer. Dev talks to Supabase directly, so the blocker strips the token there, and the new message must appear.
- **Part B** runs on a **preview** of the branch, through the proxy. The blocker must change nothing.

## Before you start

1. **AdGuard** (Mac, Windows or Android app; the browser extension can't do this) with **Stealth Mode → Block third-party Authorization header** switched **on**. Check that `*.supabase.co` and the site are **not** on AdGuard's allowlist. You'll switch the option off and on during the test.
2. **Part A:** `public/config.js` points at dev, with dev's direct `https://<ref>.supabase.co`. From the repo root: `python3 -m http.server 8000`. Dev's redirect URLs are set up (README § Signing in).
3. **Part B:** the branch is deployed to a preview, and `tests/deploy/test_033_api_proxy.sh <preview address>` ends with `PASS`. That needs:
   - both `SUPABASE_URL` lines in `wrangler.jsonc` on the branch (`vars` and `previews.vars`) set to dev's Project URL, and the build variables `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` set to dev's values (SETUP_CLOUDFLARE.md Step 4);
   - preview builds switched on (SETUP_CLOUDFLARE.md Step 3);
   - the preview's address added to dev's **Authentication → URL Configuration → Redirect URLs**, as `https://<preview address>/**`. Without it, sign-in comes back to dev's Site URL instead.
4. An address with a profile on dev (the seeded admin's, say), with a Google account, and one whose mail you can read for the magic link. They can be the same.
5. A private (incognito) window for each part, with DevTools open: **Network** (with **Preserve log** on), **Console**, and **Application → Cookies**.

## Part A: dev, direct to Supabase, with the blocker on

| # | Do this | Expect |
|---|---------|--------|
| A1 | Open `http://localhost:8000/public/`. **Log in or register → Continue with Google.** | Sign-in itself works and comes back signed in. Then, instead of "Can't reach Board Game Olympics": **"Something on this device is blocking Board Game Olympics"**, saying it's probably an ad blocker, naming **`<ref>.supabase.co`** as the address to allow, and the AdGuard option. A **Try again** button. **Log out** in the header. |
| A2 | In the Network tab, find the `claim_membership` request. | Status **401**. Its request headers have no `Authorization`. The console has one warning saying the token didn't arrive. |
| A3 | Press **Try again** with the blocker still on. | The same message again. |
| A4 | Switch AdGuard's option **off**, then press **Try again**. | The dashboard (or "You're not on the guest list" for an address without a profile). |
| A5 | Switch the option back **on**, and reload. | The message again. Log out. |
| A6 | With the option on, allowlist `*.supabase.co` in AdGuard instead, and reload, signing in again if needed. | The dashboard. That's what README tells a developer to do. Remove the allowlist entry afterwards. |

## Part B: the preview, through the proxy, with the blocker on

| # | Do this | Expect |
|---|---------|--------|
| B1 | Open the preview's address, signed out. | The landing page with the event date. In the Network tab, the date comes from `POST <preview>/api/rest/v1/rpc/get_public_event_info`, status 200. Nothing goes to `*.supabase.co`. |
| B2 | **Continue with Google**, with the blocker **on**. | The browser goes to `<preview>/api/auth/v1/authorize?provider=google…`, then to Google, then back. It ends on the **dashboard** for an address with a profile, or "You're not on the guest list" otherwise. Never the new message, and never "Can't reach…". |
| B3 | Look at the Network tab since B2. | Every `fetch` request goes to the preview's own address, under `/api/`. The only trips to `*.supabase.co` are page navigations (Google's return to Supabase's `/auth/v1/callback`). `claim_membership` is a 200, and its request headers include `Authorization`. |
| B4 | Look at the cookies. | `sb-<first part of the preview's host name>-auth-token` (or `….0`, `.1`, …). No `__cf_bm` or other cookie from Supabase. |
| B5 | Close the tab, open the preview again in the same window. | Still signed in, on the dashboard. |
| B6 | **Log out**, then sign in with a **magic link**: enter your address, open the email's link in the same browser. | Signed in, on the right view, as in B2. |
| B7 | As a member, go to **Profile** and upload a flag close to **2 MB**, then replace it. | Both work. The flag shows on the profile and beside your posts. In the Network tab the upload is `POST <preview>/api/storage/v1/object/flags/…`. The picture loads from `<preview>/api/storage/v1/object/public/flags/…`. Nothing in the console about the Content Security Policy. |
| B8 | Post a message and give a meeple. Open Rules. As the admin, open each admin panel. | Each works. Nothing in the console about the Content Security Policy. |
| B9 | In the **dev** Supabase dashboard, **Logs → Auth** (or the API gateway logs): find the sign-ins from B2 and B6. | Note the IP address Supabase recorded: ______. If it's Cloudflare's (`2a06:98c0:…`), not yours, every guest shares Supabase's per-IP Auth limits. Raise them on prod before launch (SETUP_SUPABASE.md Step 4, Rate limits; ADR-026). |
| B10 | Switch AdGuard's option **off**, and reload. | The dashboard. The proxy works with or without the blocker. |

## Results

| Date | Browser and AdGuard version | Part A | Part B | Notes (B9's IP address, anything odd) |
|------|-----------------------------|--------|--------|----------------------------------------|
| | | | | |
