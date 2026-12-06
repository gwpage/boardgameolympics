# Manual test: the profile page on dev (ISSUE-014)

The automated tests check the page against a fake Supabase (`tests/js/test_014_profile.js`), and the database's side (a member may update only their own name, country, flag and RSVP, and a new country logs a feed claim) in `tests/db/test_003_rls.sql`. This checklist checks the two together through the real client: that the update comes back with the saved row under Row Level Security, and that the claim reaches the feed. Run it on the **dev** project, never prod, after any change to `profile.js` or to the `users` grants and policies.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. Sign in as a member whose profile **isn't seed data**: the guest you made in [`test_012_registration.md`](./test_012_registration.md) is ideal. Changing a seeded profile makes `tests/db/test_005_seed.sql` fail on dev until the seeds are re-applied (ADR-019).
3. Keep DevTools open on the **Network** tab, filtered to `users`.
4. In the dev SQL Editor, keep this handy (replace the address):
   ```sql
   select name, country, rsvp from public.users where lower(email) = lower('<your address>');
   ```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Profile** in the header. | "Your profile": the flag slot (your flag, or the default picture, and "[Placeholder: uploading a flag…]"), **Email** with your sign-in address as plain text, then your name, RSVP and country as stored. The Network tab shows one `GET` to `…/rest/v1/users`, selecting `id,name,country,flag_url,rsvp` for your id. |
| 2 | Type a country you've never had, press **Save changes**. | "Saved. Your country claim is on the activity feed." The Network tab shows one `PATCH` whose body is only `{"country":"…"}`, answered with your row. |
| 3 | Go **Home**. | The activity feed's newest entry is you claiming that country. |
| 4 | Back on **Profile**, press **Save changes** without changing anything. | "Nothing to save: you haven't changed anything." No `PATCH` in the Network tab. |
| 5 | Change only your name, add spaces before and after it, and save. | "Saved." The name field shows it without the spaces. The `PATCH` body is only `{"name":"…"}`. The SQL above shows the new name. |
| 6 | Choose the other RSVP answer, save, then reload the page. | "Saved.", and after the reload the new answer is still chosen. |
| 7 | Clear the country and save. | "Saved." (no mention of the feed). The SQL shows `country` null. Home shows no new claim. |
| 8 | Clear the name and press **Save changes**. | "Enter your name." under the name field, the cursor in it, and no `PATCH`. |
| 9 | In DevTools, set the Network tab to **Offline**. Change the country, save. | "Couldn't save your changes. Check your internet connection, then try again." What you typed stays. Set it back to **No throttling** and save again: "Saved. Your country claim is on the activity feed." |
| 10 | In the SQL Editor: `update public.users set rsvp = 'no_response' where lower(email) = lower('<your address>');` Reload the profile. | Neither answer chosen, and "You haven't said yet." under "Are you coming?". Change the country and save: the SQL still shows `no_response`. |
| 11 | Switch to Game Night Mode (the theme toggle). | Everything readable: labels, hints, the confirmation's green bar, errors' red bar. |

To put things back, set your row as it was, and remove the test claims if you like:

```sql
update public.users set name = '<name>', country = '<country or null>', rsvp = '<rsvp>' where lower(email) = lower('<your address>');
delete from public.country_claims
where user_id = (select id from public.users where lower(email) = lower('<your address>'))
  and claimed_at > now() - interval '1 hour';
```

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
