# Manual test: the Users panel on dev (ISSUE-024)

The automated tests check the Users panel against a fake Supabase (`tests/js/test_024_admin_users.js`). The database's side is in `tests/db/test_024_admin_users.sql`: who may list, register, edit, remove and bring back; what removal does to the invitation (an email invitation is revoked, a link gets the use back); and that a registered person links when they sign in. This checklist checks the two together through the real client and a real sign-in. Run it on the **dev** project, never prod, after any change to `admin-users.js` or `007_admin_users.sql`.

## Before you start

1. Apply `db/migrations/007_admin_users.sql` to dev (SQL Editor → New query → paste the whole file → **Run**). It's safe to re-run, and it doesn't matter whether ISSUE-021's `006` is applied yet.
2. Run `tests/db/test_024_admin_users.sql` in the dev SQL Editor (paste the whole file, **Run**). Expect "Success. No rows returned". It changes nothing: it all rolls back.
3. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
4. Two people, in two windows (one normal, one private):
   - **The admin** (the seeded admin's address).
   - **N, the newcomer**: a Google account, or an address whose mail you can read, that has **no profile on dev**. Below, `N's address` means that address.
5. **Change only the profile this checklist creates, never seeded ones.** `tests/db/test_005_seed.sql` checks the seeded profiles.
6. A small PNG or JPEG for N's flag (under 2 MB).
7. If AdGuard or another ad blocker filters these browsers, turn it off for `localhost` and `supabase.co` first.
8. Keep DevTools open on the **Network** tab, filtered to `rpc` or `users`. After switching branches, hard refresh (Cmd+Shift+R).

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | As the **admin**, click **Admin**, then **Users**. | Everyone in a table: flag, name, email, country, coming, role, status, registered. Removed people say **Removed**. "Showing *n* of *n* people." One `GET …/rpc/admin_list_users?select=id,name,email,…` answered `200`. |
| 2 | Type part of a seeded name in **Search by name or email**, then part of an address instead. Then clear it and choose **No answer** under **Coming?**. | The rows narrow as you type, by name and by address, ignoring capitals; the count follows. "No answer" shows only people who haven't said. No new requests: it filters what's loaded. |
| 3 | DevTools device toolbar, 360 px wide. | The table scrolls sideways inside its frame; the page itself doesn't. Ordinary addresses stay on one line. |
| 4 | Back to full width. Click **Register someone**, then **Register** with nothing filled in. | "Enter their name." and "Enter their email address." Focus goes to Name. No request. |
| 5 | Name `T024 Newcomer`, Email N's address, tick **Coming**, Country `T024 Land`. **Register**. | `POST …/rpc/admin_create_user` answered `200` with an id. The page becomes T024 Newcomer's: "T024 Newcomer is on the guest list. Add their flag below if you have one." The address bar ends in `#/admin/users/<that id>`. Details: Signed in "Not yet…", Registered today. Open **Home** in another tab: the activity feed says T024 Newcomer claimed T024 Land. |
| 6 | On T024 Newcomer's page, **Upload a flag** with your picture. Then **Back to everyone**. | "Flag saved." and the picture shows. In the list, their row shows the flag. |
| 7 | **Register someone** again with N's address in different capitals. | "Someone on the guest list already has this address…" under Email. No second profile in the list. |
| 8 | Open T024 Newcomer's page. Tick **Not coming**, **Save changes**. Then change the country to `T024 Elsewhere`, **Save changes**. Then **Save changes** again with nothing changed. | First: "Saved." and one `PATCH …/rest/v1/users?id=eq.…` sending only `{"rsvp":"not_attending"}`. Second: "Saved. Their new country is on the activity feed." Third: "Nothing to save: no changes." and no request. Neither choice offers "no answer". |
| 9 | As **N** (private window), sign in with N's address (Google, or the magic link). Post `T024 hello` on the board. | Straight to the dashboard: **no registration form**. Profile shows T024 Newcomer, Not coming, T024 Elsewhere and the flag. |
| 10 | As the admin, reload T024 Newcomer's page. | Signed in: "Yes". |
| 11 | Press **Remove T024 Newcomer**, then **Cancel**. Press it again and **OK**. | The question names them. Cancel: nothing changes, no request. OK: `POST …/rpc/admin_deactivate_user` answered `200`; "Removed. They can't sign in or see anything now."; Status "Removed on *today*"; the button becomes **Bring T024 Newcomer back**, and has focus. |
| 12 | As N, reload. | "This account has been deactivated", with Log out. |
| 13 | As the admin, open **Home**. | `T024 hello` is still on the board. |
| 14 | Back on T024 Newcomer's page, **Bring T024 Newcomer back**. As N, reload. | No question. "Back on the guest list. They can sign in again." and Status Active. N gets the dashboard again. |
| 15 | As the admin, open your own row in the list. | Your page has no Remove button: "This is you. You can't remove yourself." You can still edit your own details here. |
| 16 | Switch to Game Night Mode and look at the list and T024 Newcomer's page. | Everything readable on the dark cards; Remove's red text and outline included. |

## Put things back

On T024 Newcomer's page, press **Remove flag** first (that deletes the file from storage). Then remove their profile and what it made, as the table owner in the SQL Editor (replace the address):

```sql
-- Their messages, meeples and claims first: every reference to users is ON DELETE RESTRICT (ADR-010).
with newcomer as (select id from public.users where lower(email) = lower('N''s address here'))
delete from public.message_likes where user_id in (select id from newcomer)
   or message_id in (select id from public.messages where user_id in (select id from newcomer));
with newcomer as (select id from public.users where lower(email) = lower('N''s address here'))
delete from public.messages where user_id in (select id from newcomer);
with newcomer as (select id from public.users where lower(email) = lower('N''s address here'))
delete from public.country_claims where user_id in (select id from newcomer);
delete from public.users where lower(email) = lower('N''s address here');
```

Then delete N's sign-in under **Authentication → Users** if you want dev fully clean, and run `tests/db/test_005_seed.sql`: "Success. No rows returned".

## If something's off

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't register them", and the console says `admin_create_user` doesn't exist (or 404) | `007_admin_users.sql` isn't applied to dev. |
| "Couldn't load the guest list", every time | Not an active admin (42501), or the sign-in header was stripped (an ad blocker, see ISSUE-033). |
| N gets "You're not on the guest list" at step 9 | They signed in with a different address than the one registered, or the address isn't confirmed. Check the address on their page. |
| N sees the registration form at step 9 | `registered_at` wasn't set: check `select registered_at from public.users where lower(email) = lower('…')`. |
| Remove says "Couldn't remove them" every time | The console has Supabase's error. 42501 on your own page would mean the Remove button showed for you, which it shouldn't. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
