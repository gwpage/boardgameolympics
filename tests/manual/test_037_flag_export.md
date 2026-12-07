# Manual test: the admin's Flags panel on dev (ISSUE-037)

The automated tests check the panel against a fake Supabase and a fake `fetch()` (`tests/js/test_037_flag_export.js`): who's fetched and who's listed, the file names, the progress, failures, and the ZIP itself, read back by a small ZIP reader. This checklist checks what they can't:
- the real guest list through `admin_list_users()`;
- that the browser may `fetch()` Supabase Storage's public flag URLs from the site. Nobody had checked this before (ISSUE-037's Notes). Step 3 checks it on its own;
- that the ZIP opens in macOS's Finder (and Windows Explorer, if you have it to hand), with the right names and pictures.

Run it on the **dev** project, never prod, after any change to `admin-flags.js`, `zip.js`, or `flagPathFromUrl` in `flags.js`.

No migration is needed. The panel writes nothing to the database. This checklist does add four test guests and some flags, and Put things back says how to tidy them away.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. **If you run AdGuard** (or another HTTPS-filtering ad blocker), allow `*.supabase.co` first. It strips the sign-in header, so `admin_list_users()` refuses you (ISSUE-033).
3. Sign in as the **admin** (the seeded admin's address). Only an admin sees the Admin link.
4. **Don't give seeded guests a flag.** `tests/db/test_005_seed.sql` checks that they have none. This checklist registers its own guests in step 2. The admin is the exception: the seed check ignores the admin's flag.
5. Make four pictures, in a folder of your own (Terminal, from PNGs you have; `sips` comes with macOS). Use pictures you can tell apart, such as four different flags:
   ```sh
   sips -z 400 600 first.png --out flag-a.png                  # a PNG
   sips -z 400 600 second.png --out flag-b.png                 # another PNG
   sips -s format jpeg -z 400 600 third.png --out flag-c.jpg   # a JPEG
   sips -z 400 600 fourth.png --out flag-d.png                 # a fourth, for you
   ```
6. Keep this in the dev SQL Editor. It shows who should be in the ZIP and who should be listed:
   ```sql
   select name, country, rsvp, is_active, flag_url is not null as has_flag, flag_url
   from public.users
   order by is_active desc, has_flag desc, lower(name);
   ```
   - **In the ZIP:** rows with `is_active = true` and `has_flag = true`, whatever their `rsvp`.
   - **Listed as missing:** rows with `is_active = true` and `has_flag = false`. On the seeds that's all 20 seeded guests, plus anyone earlier checklists added.
   - Rows with `is_active = false` are in neither.
   - The year is `select public.current_event_year();` (2025 on the seeds).
7. Keep DevTools open: the **Console**, and the **Network** tab filtered to `supabase.co`.

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Admin**. | The links read Invitations, Users, **Flags**, Theme, Emails, Messages, New Year. Click **Flags**. It says "Download every guest's flag for 2025 as one ZIP file…" (the year from the SQL), and that it should be done before Start New Year. If no one has a flag yet: "No one has a flag yet, so there's nothing to download." and a greyed-out **No flags to download** button. Under **No flag yet (n)**: every active guest without a flag, each with their country (or "No country") and RSVP ("Coming", "Not coming", "No answer"). The Network tab shows `…/rpc/current_event_year` and `…/rpc/admin_list_users?select=id,name,country,flag_url,rsvp,is_active` (no `email`), both `200`. |
| 2 | Make the test guests. On **Users**, use **Register someone** four times (the addresses are made up, and nothing is emailed): <br>• **Zoë Ærø**, `zoe.037@example.com`, country **Grand Fenwick**, Coming <br>• **ZOË ÆRØ**, `zoe2.037@example.com`, country **grand fenwick**, Not coming <br>• **Morgan Ellis**, `morgan.037@example.com`, no country, neither RSVP <br>• **Pat Stray**, `pat.037@example.com`, country **Ruritania**, Coming <br>Then add flags on their pages: `flag-a.png` for Zoë Ærø, `flag-b.png` for ZOË ÆRØ, `flag-c.jpg` for Morgan Ellis. Leave Pat Stray without one. Finally give **yourself** (the admin, Wiley Page) a flag: `flag-d.png`. | Each is registered and each flag saves, as in [`test_024_admin_users.md`](./test_024_admin_users.md). The new countries appear on the activity feed, as any new country does. |
| 3 | **Can the site fetch the flags?** Copy Morgan Ellis's `flag_url` (the JPEG) from the SQL. In the Console on `http://localhost:8000/public/`, run (with the URL pasted in): <br>`r = await fetch('<the URL>', { credentials: 'omit', cache: 'no-store' }); [r.status, r.headers.get('access-control-allow-origin'), r.headers.get('content-type')]` | `[200, '*', 'image/jpeg']`, or the site's own address (`http://localhost:8000`) instead of `'*'`. **If it throws** "Failed to fetch" and the Console says it was "blocked by CORS policy", Supabase Storage doesn't allow it: stop here, record it, and tell Claude. The export can't work on dev until that's solved (ISSUE-033's same-origin proxy would solve it). |
| 4 | Reload the Flags panel. | "**4 guests have a flag.**" (plus any flags earlier checklists left: compare with the SQL). Zoë Ærø, ZOË ÆRØ, Morgan Ellis and Wiley Page are no longer under No flag yet. **Pat Stray** is, with "Ruritania · Coming". Each name in the list links to that person's page on the Users panel. |
| 5 | Press **Download all flags**. | The button reads "Downloading…" and is greyed out. Under it, "Flags downloaded: 1 of 4" counts up to "4 of 4", with a blue bar. The Network tab shows one `GET …/storage/v1/object/public/flags/<id>/<number>.png` (or `.jpg`) per flag, each `200`. Then: "**Saved board-game-olympics-flags-2025.zip, with 4 flags.**" in a green-barred box, and **Save it again**. The browser saves the file to Downloads (or asks where, if it's set to). The Console shows no errors. |
| 6 | In Finder, double-click the ZIP. | It opens into a folder, `board-game-olympics-flags-2025`, with exactly five files: <br>• `Grand Fenwick - Zoë Ærø.png` and `grand fenwick - ZOË ÆRØ.png`, **one of them with " (2)"** before `.png`: they're the same name ignoring capitals, which Finder and Windows treat as one name. Which one gets the number depends on the order of the guest list (by name, then by each profile's random id). <br>• `No country - Morgan Ellis.jpg` <br>• `<your country, or No country> - Wiley Page.png`: you're in it whatever your RSVP <br>• `missing-flags.txt` <br>Accents show properly, not as `Zo+Ã«` or `?`. |
| 7 | Select each picture and press Space (Quick Look). Open one in Preview. | Each is the right person's flag: `flag-a.png`'s picture for Zoë Ærø (Grand Fenwick, capital G), `flag-b.png`'s for ZOË ÆRØ, `flag-c.jpg`'s for Morgan Ellis, `flag-d.png`'s for you. The JPEG is a `.jpg` and the PNGs are `.png`. The files can be opened, copied and deleted like any other (no "You don't have permission"). |
| 8 | Open `missing-flags.txt`: press Space on it, then double-click it (TextEdit). | Both show the same text, on separate lines, with accents right. The first line is "Board Game Olympics 2025: flags missing from this ZIP". Under "No flag yet:" is one line per guest from step 1's list, plus **Pat Stray**, e.g. "- Pat Stray, Ruritania (RSVP: Coming)". A guest with no country reads "no country". Under "Has a flag, but it couldn't be included:" is "No one: every flag is in this ZIP." |
| 9 | Optional, if you have a Windows PC: copy the ZIP over, open it in Explorer, and choose **Extract all**. Open `missing-flags.txt` in Notepad. | The same five names, with accents right (Windows 10 version 1903 or later, or Windows 11; older Explorers ignore the ZIP's "names are UTF-8" mark). The pictures open. Notepad shows separate lines. |
| 10 | **A flag stored elsewhere.** In the SQL Editor run `update public.users set flag_url = 'https://example.invalid/flag.png' where email = 'pat.037@example.com';` Reload the Flags panel and press **Download all flags**. | "5 guests have a flag" before the press. The ZIP saves with 4 flags, the same as before. The panel shows "**1 flag couldn't be included**" with **Pat Stray** and "Ruritania · isn't in the site's own flag storage". The Network tab shows no request to `example.invalid`: it's never fetched. In the new ZIP, `missing-flags.txt` has "- Pat Stray, Ruritania: isn't in the site's own flag storage" under "Has a flag, but…". **Put it back:** `update public.users set flag_url = null where email = 'pat.037@example.com';` |
| 11 | **No connection.** In the Network tab, set throttling to **Offline**. Press **Download all flags**. | No ZIP is saved. A red-barred box says "None of the flags could be downloaded, so no ZIP file was saved. Check your internet connection, then try again.", and all four flags are listed with "couldn't be downloaded". The button works again. Set throttling back to **No throttling** and press it once more: the ZIP saves, with 4 flags. |
| 12 | **Leaving partway.** Set throttling to **3G**. Press **Download all flags**, and as soon as it says "1 of 4", click **Users**. Wait 30 seconds. Set throttling back to **No throttling**. | Nothing is saved, and the Console shows no errors. Back on Flags, the panel is fresh, with no result showing. |
| 13 | **Removed guests.** On Zoë Ærø's page (Users panel, Grand Fenwick with a capital G), **Remove** her. Go back to Flags. | "3 guests have a flag". She isn't under No flag yet either. Press **Download all flags**: the ZIP has no `Grand Fenwick - Zoë Ærø…` file, and ZOË ÆRØ's is `grand fenwick - ZOË ÆRØ.png`, with no number. On her page again, press **Bring Zoë Ærø back**. |
| 14 | Switch to Game Night Mode (the theme toggle). | Everything readable: the text, the button, the progress bar, the green and red boxes, the links, and the grey details under each name. |
| 15 | Optional: DevTools' device toolbar at 360 px wide. | Nothing wider than the screen. Long names wrap. The people are in one column. The button is easy to tap. On a wide window the people sit in several columns. |
| 16 | Optional: in another browser, signed in as a guest who isn't the admin, go to `#/admin/flags`. | Sent to Home, with no Admin link. `admin_list_users()` refuses anyone but the admin (`tests/db/test_003_rls.sql`). |

## Put things back

1. On each test guest's page (Users panel), press **Remove flag** for Zoë Ærø, ZOË ÆRØ and Morgan Ellis. That deletes their files from the bucket. Then **Remove** all four test guests (Zoë Ærø, ZOË ÆRØ, Morgan Ellis, Pat Stray). There's no way to delete a profile, so they stay on dev as removed guests, like the newcomer from `test_024_admin_users.md`.
2. Remove your own flag too, on your profile page or your page in the Users panel, unless you want to keep it.
3. If you skipped part of step 10, make sure Pat Stray's `flag_url` is null again (the `update` at the end of step 10).
4. Run `tests/db/test_005_seed.sql` in the SQL Editor: "Success. No rows returned". It fails if a seeded guest has a flag.
5. Delete the downloaded ZIPs and their folders from Downloads.

## If something's off

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load the guest list" | The Console has Supabase's error. 42501 on `admin_list_users`: the signed-in profile isn't an active admin, or the sign-in header never reached Supabase (an ad blocker stripping it, see ISSUE-033). |
| Every flag "couldn't be downloaded", and the Console says "blocked by CORS policy" | Supabase Storage didn't send `Access-Control-Allow-Origin` for this site. Step 3 checks this. Record the response's headers from the Network tab. ISSUE-033's same-origin proxy would make the requests same-origin, which needs no such header. |
| One flag "couldn't be downloaded", the others fine | The Console names the file and the HTTP status. A 400 or 404 means the file isn't in the bucket any more: its `flag_url` points at a deleted file. Upload that guest's flag again. |
| "isn't in the site's own flag storage" for a flag that looks fine | Its `flag_url` isn't one `flags.js` made for that guest: a different project, another guest's folder, or a file name the site wouldn't make. Upload it again from their page, which fixes the URL. |
| The ZIP never appears in Downloads, but the panel says it saved | The browser blocked or asked about the download. Look for a download icon or bar in the browser's toolbar, or press **Save it again**. |
| Finder shows odd characters in a name | A bug in the UTF-8 name mark (`zip.js`). Note the name exactly. `unzip -l` in Terminal also shows odd characters, because Apple's `unzip` ignores the mark; Python's `python3 -m zipfile -l file.zip` shows the names as the ZIP stores them. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
