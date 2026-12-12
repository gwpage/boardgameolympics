# Manual test: Start New Year on dev (ISSUE-028)

> **⚠ Warning: this moves dev to a 2026 event for good.**
>
> Step 7 really starts 2026 on the dev project. There's no undo in the site, and no script to put dev back.
>
> - Everyone's country, flag and RSVP on dev are cleared, the seeded guests included. The database keeps no copy.
> - `db/seed/002_test_data_2025.sql` then refuses to run, because a 2026 event exists (ADR-019).
> - `tests/db/test_005_seed.sql` fails from then on, because the seeded people no longer have their countries and RSVPs.
> - The 2025 messages, meeples, claims and invitations stay in the database, but the site stops showing them.
>
> So run this **last**, after any other dev checks that need the 2025 test data. Getting dev back to the 2025 state would need a reset script, which would be its own issue. Never run this on prod.

The automated tests check the panel against a fake Supabase (`tests/js/test_028_new_year.js`), and the database's side in `tests/db/test_028_new_year.sql`: admin only, years only go forward, one transaction (a forced failure part-way changes nothing), every profile reset, accounts kept, the archive kept, no claims logged, and last year's pending invitations refused. That SQL test runs the reset inside a transaction and rolls it back, so it changes nothing. This checklist does the real thing once, through the real client, and checks the rest of the site afterwards.

## Before you start

1. Apply `db/migrations/009_start_new_year.sql` on dev: SQL Editor → New query → paste the whole file → **Run**. Expect "Success. No rows returned". Applying it changes no data.
2. Run `tests/db/test_028_new_year.sql` in the dev SQL Editor (paste the whole file, **Run**). Expect "Success. No rows returned". It changes nothing: it all rolls back.
3. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
4. Sign in as the **admin** (the seeded admin's address).
5. In **Admin → Invitations**, make an invite link for 1 person, and keep the copied link somewhere. Step 12 checks that it stops working.
6. Note the state now. Keep this in the SQL Editor; steps 7 and 9 run it again:
   ```sql
   select (select max(year) from public.event_settings) as current_year,
          (select count(*) from public.users) as people,
          (select count(*) from public.users where country is not null) as with_country,
          (select count(*) from public.users where flag_url is not null) as with_flag,
          (select count(*) from public.users where rsvp <> 'no_response') as answered,
          (select count(*) from public.users where role = 'admin' and is_active) as admins,
          (select count(*) from public.messages) as messages,
          (select count(*) from public.country_claims) as claims,
          (select count(*) from public.invitations) as invitations;
   ```
   On a dev project that matches the seeds, `current_year` is 2025, and most people have a country and an answer.
7. Keep DevTools open on the **Network** tab, filtered to `rest/v1`.

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Admin**, then **New Year**. | "Start New Year closes the 2025 event and sets up the next one…", then **What happens** with five points (the archive, countries, flags and RSVPs cleared, accounts kept, unused 2025 invitations stop working, no undo). The form: **New year** `2026`, **Event date**, **Theme title** and **Theme description (optional)** empty, **Type 2026 to confirm** empty, and **Start 2026** greyed out. The Network tab shows `POST …/rpc/current_event_year` answered `2025`, then one `GET …/event_settings?…&year=eq.2025`. |
| 2 | Type `2025` in the confirmation box. Then `202`. | **Start 2026** stays greyed out both times. |
| 3 | Type `2026` in the confirmation box. Then change **New year** to `2027`. Then change it back to `2026`. | **Start 2026** turns on (red text and outline). With `2027` the label reads "Type 2027 to confirm", the button "Start 2027", and it greys out. Back at `2026` it turns on again. |
| 4 | With the date and title still empty, press **Start 2026**. | "Enter the full event date." under the date, "Enter a theme title." under the title, the cursor in the date. No `POST …/rpc/start_new_year`. |
| 5 | Set **New year** and the confirmation to `2032`, fill in any date and title, and press **Start 2032**. | "That's more than 5 years ahead. Check for a typo: the next event is usually 2026." under the year. No `POST …/rpc/start_new_year`. Put both boxes back to `2026`. |
| 6 | Fill in **Event date** `2026-02-14` (shown in your browser's format) and **Theme title** `T028 Test Theme`. Set the Network tab to **Offline**, and press **Start 2026**. | "Couldn't start the new year. Check your internet connection, then try again." Everything typed stays. The SQL from Before you start still says 2025, with nothing changed. Set the Network tab back to **No throttling**. |
| 7 | **This is the step that changes dev for good.** Press **Start 2026**. | "Starting 2026…" for a moment, then **2026 has started**, with **Event date** Saturday, February 14, 2026 and **Theme** T028 Test Theme, and the cursor (focus) on that heading. One `POST …/rpc/start_new_year` with the body `{"new_year":2026,"event_date":"2026-02-14","theme_title":"T028 Test Theme","theme_desc":""}`, answered `200` with the new row. The sidebar beside it shows the new date and title after a moment's "Loading…". Run the SQL: `current_year` 2026; `with_country`, `with_flag` and `answered` all 0; `people`, `admins`, `messages`, `claims` and `invitations` as before. |
| 8 | Under **What to do next**, click **Open the Emails panel**. | The **RSVP follow-up** lists every active guest (everyone is "no response" now). The **Event reminder** says nobody has said they're coming. Don't send anything. |
| 9 | Click **Home**. Then reload the page. | The message board says "No messages yet. Be the first to post!", and the activity feed is empty. The sidebar shows Saturday, February 14, 2026 and T028 Test Theme. The same after the reload. Run the SQL again: `messages` and `claims` are unchanged (the 2025 ones are still there, just not shown). |
| 10 | Click **Profile**. | No country, no flag, and neither "Coming" nor "Not coming" chosen. Choose **Coming** and a country, and save. On **Home**, the activity feed shows your new claim. |
| 11 | Click **Admin**, then **Theme**. Then **New Year** again. | Theme: "The date and theme of the 2026 event." with your date and title. New Year: "Start New Year closes the 2026 event…", with **New year** `2027`. Don't press Start. |
| 12 | **Admin → Invitations.** Then, in a private window, open the link you made in Before you start, and sign in with an address that isn't on the guest list (a magic link to a spare address works). | The list says "No invitations yet this year.": last year's link isn't in it. In the private window: "You're not on the guest list". Last year's link no longer lets anyone in. Close the private window. |
| 13 | Open the site signed out (a private window), on the landing page. | The event date is Saturday, February 14, 2026. |
| 14 | Optional, if you have a second account that's a guest: sign it in, in another browser, **before** step 7, with Home open. After step 7, look at it without reloading, then reload. | Before reloading, it still shows the 2025 board (nothing is live). After reloading, the board and feed are empty, and its profile has no country, flag or RSVP. It didn't need a new invitation. |
| 15 | Switch to Game Night Mode (the theme toggle) and look at the New Year panel and the started view (open **Admin → New Year** in a fresh tab to see the form again). | Everything readable: the red bar by the confirmation, the greyed-out and red Start button, hints, errors, and the started view's green bar and links. |
| 16 | DevTools device toolbar, a phone width (360 px). Look at the New Year form. | Nothing wider than the screen; Start is full height (44 px) and at its own width; the year boxes are short. |

## Afterwards

Dev stays in 2026. That's fine for other testing: everything works as it will each new year on prod. Just remember:

- `tests/db/test_005_seed.sql` now fails, and `db/seed/002_test_data_2025.sql` refuses to run. Both are expected (ADR-019, ADR-045).
- Every other SQL test still passes on dev: each sets up its own year after the newest one.
- README § Admin: New Year panel, "If it was a mistake", has the SQL for a wrong year or a year started too early. Neither brings back anyone's country, flag or RSVP.

## If something's off

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't start the new year" in step 7, and the console says `start_new_year` doesn't exist (or 404 on `/rpc/start_new_year`) | Migration 009 isn't applied to dev. Apply it (Before you start, step 1) and press Start again. |
| "Couldn't start the new year" with 42501 in the console | The sign-in header never reached Supabase (an ad blocker stripping it, see ISSUE-033), or the profile isn't an active admin. |
| "The current year has changed since this page loaded" | Another tab already started a new year, or an earlier press got through but its answer was lost. Reload the page. |
| The sidebar still shows 2025 after step 7 | It's redrawn after the start, so this shouldn't happen. Reload; if it persists, the console has the sidebar's error. |
| The SQL in step 7 shows someone still has a country or an answer | A guest changed their profile in the moment after the reset. Their change is in 2026, which is correct. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
