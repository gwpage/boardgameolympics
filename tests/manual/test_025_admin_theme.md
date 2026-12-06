# Manual test: the admin's Theme panel on dev (ISSUE-025)

The automated tests check the panel against a fake Supabase (`tests/js/test_025_admin_theme.js`), and the database's side in `tests/db/test_025_event_settings.sql`: only an active admin may save or create a year's settings, the year can't change, `updated_at` is bumped, and the limits hold. This checklist checks the two together through the real client: that the save comes back with the row under Row Level Security, and that the sidebar and the public landing page show what was saved after a reload. Run it on the **dev** project, never prod, after any change to `admin-theme.js` or to the `event_settings` grants and policies.

## Before you start

1. Run `tests/db/test_025_event_settings.sql` in the dev SQL Editor (paste the whole file, **Run**). Expect "Success. No rows returned". It changes nothing: it all rolls back.
2. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
3. Sign in as the **admin** (the seeded admin's address). Only an admin sees the Admin link.
4. **This checklist changes this year's settings row**, which on dev is the seeded 2025 row. `tests/db/test_005_seed.sql` checks its values, and re-applying the seeds won't put them back (the seed skips a year that already has a row). So note the values now and put them back with the undo SQL at the end. Keep this handy in the SQL Editor:
   ```sql
   select year, event_date, theme_title, theme_desc, updated_at
   from public.event_settings order by year desc limit 1;
   ```
   On a dev project that matches the seeds it shows 2025, `2025-02-15`, "Board Games" and "This year, your country IS a board game. …".
5. Keep DevTools open on the **Network** tab, filtered to `rest/v1`.

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Admin**, then **Theme**. | "The date and theme of the 2025 event." (the year from the SQL), then **Event date**, **Theme title** and **Theme description (optional)** filled in with the row's values, line breaks and all. The Network tab shows a `POST …/rpc/current_event_year` answered `2025`, then one `GET …/event_settings?select=id,year,event_date,theme_title,theme_desc,updated_at&year=eq.2025`. |
| 2 | Change the title to `T025 Space Race`, add a second line to the description, and press **Save**. | "Saved. Your sidebar shows it now; everyone else sees it the next time they open or reload the site." One `PATCH …/event_settings?year=eq.2025&select=…` whose body is only `{"theme_title":"T025 Space Race","theme_desc":"…"}`, answered `200` with the row. The SQL shows the new title and description, and `updated_at` is a moment ago. The sidebar beside the panel shows **T025 Space Race** and the new description straight away (after a moment's "Loading…"), and one more `GET …/event_settings?select=event_date,theme_title,theme_desc&order=year.desc&limit=1` appears: the sidebar reading it again. |
| 3 | Reload the page. | The sidebar shows **T025 Space Race**, and the description with its new line (on a phone, under "About this year's theme"). The panel shows the saved values. |
| 4 | Pick a different event date and save. Click **Home** (don't reload). Then reload. Then open the site in a private window, signed out. | "Saved.", and the sidebar's date changes to the new one, weekday included, before you leave the panel. On Home it's still the new date (this is what failed in the first dev test, 2026-12-06), and after the reload too. The private window's landing page shows the new date. |
| 5 | Press **Save** again without changing anything. | "Nothing to save: you haven't changed anything." No `PATCH`. |
| 6 | Clear the title and press **Save**. | "Enter a theme title." under the title, the cursor in it, and no `PATCH`. |
| 7 | Paste this 101-character title and press **Save**: `T025-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` | "The theme title can be at most 100 characters." No `PATCH`. Delete one character and save: "Saved." |
| 8 | Clear the date (the date field's own clear, or delete each part) and press **Save**. | "Enter the full event date." under the date, the cursor in it, and no `PATCH`. |
| 9 | In DevTools, set the Network tab to **Offline**. Change the title and save. | "Couldn't save. Check your internet connection, then try again." What you typed stays. Set it back to **No throttling** and save again: "Saved." |
| 10 | Switch to Game Night Mode (the theme toggle). | Everything readable: labels, hints, the date field's calendar icon, the confirmation's green bar, errors' red bar. |
| 11 | Optional: in another browser, signed in as a guest who isn't the admin, go to `#/admin/theme`. | Sent to Home, with no Admin link. (The database refusing a member's save is checked by step 1 of Before you start.) |

## Put things back

Restore the values you noted in Before you start. For a dev project that matches the seeds:

```sql
update public.event_settings
set event_date = '2025-02-15',
    theme_title = 'Board Games',
    theme_desc = 'This year, your country IS a board game. Pick your favorite tabletop classic and represent it with pride. May the best game win!'
where year = 2025;
```

Then reload the site (the sidebar shows "Board Games" again), and run `tests/db/test_005_seed.sql` in the SQL Editor: "Success. No rows returned". `updated_at` stays at the time of the restore; nothing checks it.

## If something's off

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load this year's event" | The console has Supabase's error. A 401, or 42501 on `current_event_year`, means the sign-in header never reached Supabase: an ad blocker stripping it (see ISSUE-033). |
| "Couldn't save", every time, and the `PATCH` answers `200` with `[]` or no row | Row Level Security matched no row: the signed-in profile isn't an active admin. Check `role` and `is_active` for your address. |
| "Couldn't save" with 42501 in the console | A column other than the date, title and description was sent, which the grants refuse. That's a bug in `admin-theme.js`. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
