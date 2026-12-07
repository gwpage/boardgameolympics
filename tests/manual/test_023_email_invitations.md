# Manual test: email invitations on dev (ISSUE-023)

The automated tests check the email form against a fake Supabase (`tests/js/test_023_email_invites.js`), and the database's side in `tests/db/test_023_email_invitations.sql`: only the admin may call `create_email_invitations`, who's skipped and why, tokens. This checklist checks them together through the real client, the real `invite-user` function and real email, and follows an emailed invitation all the way to a new guest. Run it on the **dev** project, never prod, after any change to the email form in `admin-invitations.js`, to `008_email_invitations.sql`, to `email.js`, or to the `invite-user` function.

## Before you start

1. Apply `db/migrations/008_email_invitations.sql` to dev (SQL Editor → paste → Run), then run `tests/db/test_023_email_invitations.sql` there: "Success. No rows returned". Run `tests/db/test_003_rls.sql` and `tests/db/test_021_invitations.sql` too: they should still pass unchanged.
2. SETUP_SUPABASE.md Step 8 done on dev: the `invite-user` function deployed and the Invite template set. (ISSUE-022's acceptance did this.)
3. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
4. Sign in as the **admin** in your normal window and open **Admin** → **Invitations**. Keep DevTools open on the **Network** tab, filtered to `invit` (that catches `create_email_invitations`, `invite-user` and `invitations`).
5. Test addresses that have **no profile and no login on dev**, and **aren't from the seed data** (changing a seeded profile makes `test_005_seed.sql` fail until the seeds are re-applied, ADR-019). Gmail's plus addressing gives as many as you need, all delivered to your own inbox: `you+bgo1@gmail.com`, `you+bgo2@gmail.com`, …. Below, **A**, **B**, **C** and **D** are four of them.
6. Keep this handy in the SQL Editor:
   ```sql
   select type, email, status, use_count, accepted_at, revoked_at, left(token, 8) as token_start, created_at
   from public.invitations
   where type = 'email' and event_year = public.current_event_year()
   order by created_at desc;
   ```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Look at **Email invitations**. | A line about the email, a box labelled **Email addresses**, "Separate them with commas, spaces or new lines. Up to 50 at a time.", and **Send invitations**. No placeholder. |
| 2 | Press **Send invitations** with the box empty. | "Enter at least one email address." under the box, the box outlined red, the cursor in it. Nothing in the Network tab. |
| 3 | Type `bob@ A kim` (with A's real address), and press **Send invitations**. | "These don't look like email addresses: bob@, kim. Fix them or take them out, then send again." Your text stays. Nothing in the Network tab. |
| 4 | Replace the text with A in capitals (e.g. `You+BGO1@Gmail.com`), a comma, then on a new line B, then the admin's own address (gwpage@gmail.com), then A again in lower case. Press **Send invitations**. | The button says "Sending…" while it works. The Network tab shows **one** `POST …/rpc/create_email_invitations` whose body is `{"emails":["you+bgo1@gmail.com","you+bgo2@gmail.com","gwpage@gmail.com"]}` (lowercase, A once), then a `POST …/functions/v1/invite-user` for A, and only after it finishes, one for B. Each body is `{"email":…,"redirectTo":"http://localhost:8000/public/?invite=<64 characters>"}`. |
| 5 | Read the results. | "2 sent, 2 skipped, 0 failed." Lines: A **Sent**; B **Sent**; gwpage@gmail.com **Skipped**: Already on the guest list; A **Skipped**: Listed more than once, so invited once. The box is empty. A and B are at the top of **This year's invitations**: Email, their address, Pending, just now, 0 of 1, with **Send again** and **Revoke**. |
| 6 | Run the SQL. | A and B, `pending`, `use_count` 0, lowercase addresses. Each `token_start` matches the first 8 characters after `invite=` in that address's `invite-user` request. |
| 7 | Check A's inbox. | The Invite email. Its link, opened in a **private window**, ends at `http://localhost:8000/public/?invite=…` with the same token. Follow it to the registration form ("You're on the guest list"). Don't send it yet. |
| 8 | Back in the admin window, reload the page. | A's row: **Accepted**, with an Accepted time, 1 of 1, no buttons. |
| 9 | Type B's address again and press **Send invitations**. | "0 sent, 1 skipped, 0 failed." B **Skipped**: Already invited this year, and not used yet… No `invite-user` request. The SQL still shows one row for B. |
| 10 | Press **Send again** on B's row. | The button says "Sending…", then "Sent." under the row's buttons. One `invite-user` request for B with the same token as in step 4. A second Invite email reaches B. |
| 11 | Type A's address and press **Send invitations**. | "0 sent, 1 skipped, 0 failed." A **Skipped**: Already on the guest list (step 7 made A a guest). |
| 12 | In DevTools → Network, right-click any request → **Block request URL**, and edit the pattern to `*functions/v1/invite-user*`. Type C and press **Send invitations**. | `create_email_invitations` goes through; `invite-user` is blocked. C **Not sent**: "Couldn't reach Supabase. Check your internet connection, then retry." with **Retry**. "0 sent, 0 skipped, 1 failed." C's row in the list is **Pending**. The console has the error. |
| 13 | Unblock the URL (Network request blocking panel → untick it). Press **Retry** on C's line. | C **Sent**, the Retry button gone, "1 sent, 0 skipped, 0 failed." The email reaches C. The SQL still shows **one** row for C: the retry reused its invitation. |
| 14 | Set the Network tab to **Offline**. Type D and press **Send invitations**. | "Couldn't create the invitations, so nothing was sent. Check your internet connection, then try again." D stays in the box. Set it back to **No throttling**; the SQL shows no row for D. |
| 15 | In a new private window, open the site **without** an invite link and continue with Google as **D** (or any Google account with no profile and no invitation on dev). | "You're not on the guest list". Leave that window open. |
| 16 | In the admin window, send D. | D **Not sent**: "They already have a login here, so Supabase won't email them an invitation. The invitation is in place: ask them to sign in again with this address." **No** Retry. D's row is **Pending**. |
| 17 | In D's private window, reload the page. | D is let in: the registration form. In the admin window, after a reload, D's invitation is **Accepted**. |
| 18 | On the **Users** panel, register someone with address C's twin `you+bgo5@gmail.com` (any name), then **Remove** them. Back on **Invitations**, send `you+bgo5@gmail.com`. | **Skipped**: Removed from the guest list. To let them back in, use Bring back on their page under Users. No `invite-user` request. |
| 19 | **Revoke** B's invitation (confirm). Then send B again. | B **Sent**, and a **new** Pending row for B appears above the revoked one. |
| 20 | Switch to Game Night Mode, and narrow the window to phone width (DevTools device toolbar, 360 px wide). | Everything readable in both themes. The box is the section's full width; each result is a line with a coloured bar (green sent, red not sent, grey skipped); Retry, Send again and Revoke are full-size buttons; nothing is wider than the screen. |

To put things back:

```sql
-- For each test guest who got a profile (A, D, and the registered you+bgo5 address). Deletes the
-- profile only if it has no messages or claims yet.
delete from public.country_claims where user_id = (select id from public.users where lower(email) = lower('<address>'));
delete from public.users where lower(email) = lower('<address>');
-- Invitations are revoked, never deleted. To tidy this session's pending ones:
update public.invitations set status = 'revoked', revoked_at = now()
where type = 'email' and status = 'pending' and created_at > now() - interval '2 hours';
```

Then delete the test addresses' logins in **Authentication** → **Users** (each invitation created one, signed in or not). Otherwise inviting the same address again later says "They already have a login here".

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
