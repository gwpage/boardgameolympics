# Manual test: joining with an invitation on dev (ISSUE-012)

The automated tests check `claim_membership` in the database (`tests/db/test_012_claim_membership.sql`) and the app against a fake Supabase (`tests/js/test_012_registration.js`). This checklist follows a real guest through Google or a magic link and back. Run it on the **dev** project, never prod, after any change to joining, to `005_membership.sql`, or to the auth settings.

## Before you start

1. Apply `db/migrations/005_membership.sql` to dev (SQL Editor → paste → Run), then run `tests/db/test_012_claim_membership.sql` there: "Success. No rows returned".
2. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
3. Two Google accounts you can sign in with: one whose address **has a profile** on dev (the seeded admin's, say), and one that **has none**. A private window per test keeps old sessions out of the way.
4. Make the invitations in the dev SQL Editor. Each `returning token` prints the token for the link `http://localhost:8000/public/?invite=<token>`:
   ```sql
   insert into public.invitations (type) values ('link') returning token;               -- A: one use
   insert into public.invitations (type, max_uses) values ('link', 2) returning token;  -- B: two uses
   ```

To run a test again with the same account, undo what it did:

```sql
-- Replace the address. Deletes the profile only if it has no messages or claims yet.
delete from public.country_claims where user_id = (select id from public.users where lower(email) = lower('new@example.com'));
delete from public.users where lower(email) = lower('new@example.com');
```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Open link **A**. | The landing page with the login options already open, and "You've been invited!" above them. |
| 2 | **Continue with Google** with the account that has **no profile**. | Back on the site, on "You're on the guest list", with your Google name in the name field. **The address bar no longer shows `?invite=`.** |
| 3 | Reload the page before sending the form. | The same form again, not the dashboard. |
| 4 | Clear the name and press **Join**. | "Enter your name." under the name, "Choose whether you're coming." under the choices, and the cursor in the name field. |
| 5 | Fill in a name, choose **Yes, I'm coming**, type a country, press **Join**. | The dashboard. The activity feed shows you claiming that country. |
| 6 | In the SQL Editor: `select status, use_count, accepted_at from public.invitations where token = '<A>';` and `select name, rsvp, country, registered_at, invitation_id from public.users where lower(email) = lower('<your address>');` | A: `accepted`, `1`, a time. You: what you typed, `attending`, a time, A's id. |
| 7 | In a new private window, open `http://localhost:8000/public/` (no token) and sign in with the account that **has a profile**. | Straight to the dashboard: the profile was linked by address, with no form. `select auth_user_id is not null from public.users where lower(email) = lower('<that address>');` is `true`. |
| 8 | Undo step 2's profile (the SQL above). In a new private window, open link **A** and sign in with the no-profile account again. | "You're not on the guest list", saying the invite link has been used up, cancelled or is from an earlier year, with a **Log out** button. The address bar still shows `?invite=`. |
| 9 | Press that **Log out**. | The landing page. |
| 10 | In a new private window, open link **B**, then change the address to `http://localhost:8000/public/` (no token) before signing in with the no-profile account. | The registration form anyway: the token was saved when you opened the link. (This is what happens when a redirect URL is wrong and the token is lost on the way.) |
| 11 | Undo the profile, then in the SQL Editor: `insert into public.invitations (type, email) values ('email', '<your no-profile address>');` In a new private window, open `http://localhost:8000/public/` (no token) and sign in with that account. | The registration form: the email invitation matched your address with no token. |
| 12 | With custom SMTP set up: undo the profile again, make a new link like **A**, open it, and ask for a magic link for an address with no profile. Open the email's link. | The registration form, with the address's first part as the name. Without custom SMTP: "The site can't send email to that address yet…"; write "no SMTP". |
| 13 | Deactivate yourself: `update public.users set is_active = false, deactivated_at = now() where lower(email) = lower('<address>');`, then reload the site. | "This account has been deactivated", with **Log out**. Undo with `is_active = true, deactivated_at = null`. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
