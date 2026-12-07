# Manual test: the Invitations panel on dev (ISSUE-021)

The automated tests check the panel against a fake Supabase (`tests/js/test_021_admin_invitations.js`), and the database's side in `tests/db/test_021_invitations.sql`: only the admin makes and revokes invitations, tokens, revoking pending → revoked only, `max_uses`. This checklist checks the two together through the real client, and follows a link the panel made all the way to a new guest. Run it on the **dev** project, never prod, after any change to `admin-invitations.js`, to the `invitations` grants and policies, or to `006_invitation_revocation.sql`.

## Before you start

1. Apply `db/migrations/006_invitation_revocation.sql` to dev (SQL Editor → paste → Run), then run `tests/db/test_021_invitations.sql` there: "Success. No rows returned". Run `tests/db/test_003_rls.sql` too: it should still pass unchanged.
2. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
3. Sign in as the **admin** in your normal window. Keep DevTools open on the **Network** tab, filtered to `invitations`.
4. For the guests, two Google accounts whose addresses have **no profile on dev**, and **aren't from the seed data**. Changing a seeded profile makes `tests/db/test_005_seed.sql` fail on dev until the seeds are re-applied (ADR-019). Use a private window for the guest, so the admin stays signed in.
5. Keep this handy in the SQL Editor:
   ```sql
   select type, email, status, max_uses, use_count, accepted_at, revoked_at, left(token, 8) as token_start
   from public.invitations
   where event_year = public.current_event_year()
   order by created_at desc;
   ```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Admin** in the header. | The Invitations panel: **Invite link**, **Email invitations** (its form, checked in [`test_023_email_invitations.md`](./test_023_email_invitations.md)), **This year's invitations** (this year's rows from the SQL above, pending first) and **Non-responders**, with a count. The Network tab shows a `GET` to `…/rest/v1/invitations` with `event_year=eq.<this year>`, and a call to `rpc/admin_list_users`. |
| 2 | Leave "How many people can join with it?" at 1, press **Create link**. | "Link created and copied. Paste it into a text or a group chat." (or, in Safari, "Link created. Press Ctrl+C…" with the link selected). The link shows under **The new link**, `http://localhost:8000/public/?invite=` and 64 characters. The new row is at the top of the list: Link, Anyone with the link, Pending, just now, —, 0 of 1. The `POST` body is only `{"type":"link","max_uses":1}`. |
| 3 | Run the SQL. | The new row, `pending`, `max_uses` 1, `use_count` 0, and `token_start` matching the link's first 8 characters after `invite=`. |
| 4 | Paste the link into the **private window** and continue with Google as the guest. | "You're on the guest list" (the registration form). Don't send it yet. |
| 5 | Back in the admin window, reload the page. | The link's row: **Accepted**, an Accepted time, 1 of 1, and no buttons. In **Non-responders**, the guest is listed with "Signed in, but hasn't sent the registration form yet". |
| 6 | In the private window, send the form with **No, I can't make it**. Reload the admin page. | The guest is gone from **Non-responders**, and the count went down by one. |
| 7 | Create a link for **3** people. Press **Copy link** on its row in the list. | "Copied." under the row's buttons. Paste it somewhere: it's the same link as **The new link**. |
| 8 | Press **Revoke** on that row, then **Cancel** in the question. | Nothing changes, and there's no `PATCH` in the Network tab. |
| 9 | Press **Revoke** again and confirm. | "Revoked. It can't be used to join any more." The row says **Revoked**, with no buttons, and hovering over "Revoked" shows when. The `PATCH` body is only `{"status":"revoked"}`. The SQL shows `revoked` with a `revoked_at`. |
| 10 | Open the revoked link (step 7's paste) in a new private window and continue with Google as the **second** guest. | "You're not on the guest list", saying the invite link has been used up, cancelled, or is from an earlier year. |
| 11 | Create a link for 1 person. In the SQL Editor, use it up behind the panel's back: `update public.invitations set status = 'accepted', use_count = 1, accepted_at = now() where token like '<its first 8 characters after invite=>%';` **Without reloading**, press **Revoke** on its row, which still says Pending, and confirm. | "That invitation was used up before it could be revoked, so there's nothing to revoke. The list has been refreshed." The row now says **Accepted**. The console has one warning, not an error. |
| 12 | Type **0** in "How many people…" and press **Create link**. Then **51**. | "Enter a whole number from 1 to 50." under the box, the cursor in it, and no `POST`. |
| 13 | In DevTools, set the Network tab to **Offline**, and press **Create link** with 1. | "Couldn't create the link. Check your internet connection, then try again." Nothing is added. Set it back to **No throttling**. |
| 14 | Switch to Game Night Mode, and narrow the window to phone width (DevTools device toolbar, 360 px wide). | Everything readable in both themes. On the phone, each invitation is a block of labelled lines (Type, Sent to, …), with Copy link and Revoke side by side, and nothing wider than the screen. |

To put things back, undo the guest's profile and, if you like, revoke the test links:

```sql
-- Replace the address, for each guest. Deletes the profile only if it has no messages or claims yet.
delete from public.country_claims where user_id = (select id from public.users where lower(email) = lower('<guest address>'));
delete from public.users where lower(email) = lower('<guest address>');
-- Revoked test links can stay: invitations are revoked, never deleted. To tidy pending ones:
update public.invitations set status = 'revoked', revoked_at = now()
where type = 'link' and status = 'pending' and created_at > now() - interval '1 hour';
```

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
