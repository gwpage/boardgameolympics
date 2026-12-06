# Manual test: flag upload on dev (ISSUE-015)

The automated tests check the checks, the order of the steps and the page against a fake Supabase (`tests/js/test_015_flag_upload.js`), and the bucket's folder policies in SQL (`tests/db/test_004_storage.sql`). This checklist checks them together through the real client and the real Storage API: that an upload lands in your folder, that replacing it deletes the old file from the bucket, that removing it clears your flag, that refused files never leave the browser, and that another member's folder is refused. Run it on the **dev** project, never prod, after any change to `flags.js`, to the flag slot in `profile.js`, or to `db/migrations/003_storage.sql`.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. **If you run AdGuard** (or another HTTPS-filtering ad blocker), allow `*.supabase.co` first. It strips the sign-in header, so every upload is refused as if you were signed out (ISSUE-033).
3. Sign in as a member whose profile **isn't seed data**: the guest you made in [`test_012_registration.md`](./test_012_registration.md) is ideal. Changing a seeded profile makes `tests/db/test_005_seed.sql` fail on dev until the seeds are re-applied (ADR-019). Note that member's id from the SQL below.
4. Keep DevTools open on the **Network** tab, filtered to `supabase.co`.
5. Make the test pictures, in a folder of your own (Terminal, from any PNG you have; `sips` comes with macOS):
   ```sh
   sips -z 400 600 any.png --out flag-a.png                        # a good PNG, 600 × 400
   sips -s format jpeg -z 400 600 any.png --out flag-b.jpg         # a good JPEG
   sips -s format gif any.png --out flag.gif                       # refused: GIF
   cp flag.gif renamed-gif.png                                     # refused: a GIF named .png
   sips -z 10 1025 any.png --out too-wide.png                      # refused: 1025 pixels wide
   head -c 3000000 /dev/urandom > too-big.png                      # refused: 2.9 MB (refused before it's read)
   printf '<svg xmlns="http://www.w3.org/2000/svg"/>' > flag.svg   # refused: SVG
   ```
6. In the dev SQL Editor, keep this handy (replace the address). It shows your `flag_url` and the files in your folder:
   ```sql
   select u.id, u.flag_url,
          (select array_agg(o.name order by o.created_at) from storage.objects o
            where o.bucket_id = 'flags' and (storage.foldername(o.name))[1] = u.id::text) as files
   from public.users u
   where lower(u.email) = lower('<your address>');
   ```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Profile** in the header. | The flag slot: the default picture, **Flag**, the hint "… JPEG or PNG, up to 2 MB and 1024 × 1024 pixels.", and **Upload a flag**. No **Remove flag**. The SQL shows `flag_url` null and `files` null. |
| 2 | Press **Upload a flag**. | Your system's file chooser, offering only JPEG and PNG files. Cancel it: nothing happens. |
| 3 | Upload `flag-b.jpg`. | "Uploading your flag…", then "Flag saved.", and your flag in the round picture. The button now says **Replace flag**, and **Remove flag** appears. Network: one `POST …/storage/v1/object/flags/<your id>/<digits>.jpg` (200), then one `PATCH …/rest/v1/users` whose body is only `{"flag_url":"https://…/storage/v1/object/public/flags/<your id>/<digits>.jpg"}`. No `DELETE`. The SQL shows that URL and one file. |
| 4 | Right-click the picture → **Copy Image Address**, and open it in a private window (signed out). | The picture loads: the bucket is public. |
| 5 | Go **Home**. If you haven't posted this year, post a message. | Your messages on the board, and your lines in the activity feed, show your flag. |
| 6 | Back on **Profile**, upload `flag-a.png` (**Replace flag**). | "Flag saved." and the new flag. Network: the `POST` of a new `<digits>.png`, the `PATCH`, then a `DELETE …/storage/v1/object/flags` whose response lists the old `.jpg`. The SQL shows the new URL and **only the new file**: the old one is gone from the bucket. In the dashboard, **Storage** → `flags` → your folder shows one file. |
| 7 | Reload the page. | The new flag is still there. |
| 8 | Choose each refused file in turn: `flag.gif`, `flag.svg`, `renamed-gif.png`, `too-wide.png`, `too-big.png`. (The chooser may grey out GIF and SVG. If it offers **All Files**, under **Options** in Chrome's dialog, use it. If it can't choose them at all, the chooser's own filter is doing the job, and those two pass.) | Each shows a red-barred message at once, and **no request** appears in the Network tab: GIF, SVG and the renamed GIF: "Flags must be JPEG or PNG pictures…"; `too-wide.png`: "That picture is 1025 × 10 pixels. Flags can be at most 1024 × 1024…"; `too-big.png`: "That picture is 2.9 MB. Flags can be at most 2 MB…". The flag shown doesn't change. |
| 9 | In DevTools, set the Network tab to **Offline**. Upload `flag-b.jpg`. | "Couldn't upload your flag. Check your internet connection, then try again." The flag shown doesn't change. Set it back to **No throttling**; the SQL shows the same URL and file as after step 6. |
| 10 | Press **Remove flag**. | "Removing your flag…", then "Flag removed. You have the default picture now." The default picture, **Upload a flag**, and no **Remove flag**. Network: a `PATCH` with `{"flag_url":null}`, then a `DELETE` listing the file. The SQL shows `flag_url` null and `files` null. Home shows the default picture by your messages. |
| 11 | **Another member's folder is refused.** Upload `flag-a.png` again. Then, in the SQL Editor, get another member's id: `select id, name from public.users where lower(email) <> lower('<your address>') limit 1;` In the DevTools **Console**, run (with that id): <pre>const { getSupabase } = await import('./js/supabase.js');<br>const client = getSupabase();<br>const png = await (await fetch('assets/images/default-avatar.png')).blob();<br>const other = '&lt;other member id&gt;';<br>(await client.storage.from('flags').upload(`${other}/1.png`, png, { contentType: 'image/png' })).error;</pre> | An error such as "new row violates row-level security policy". No file in their folder: `select name from storage.objects where bucket_id = 'flags' and name like '<other member id>/%';` returns nothing new. (`getSupabase()` returns the page's own signed-in client.) |
| 12 | Still in the Console, with your own id: <pre>const gif = new Blob([png], { type: 'image/gif' });<br>(await client.storage.from('flags').upload(`&lt;your id&gt;/1.gif`, gif)).error;</pre> | An error ("mime type image/gif is not supported", or similar): the bucket itself refuses types other than JPEG and PNG, even in your own folder. |
| 13 | Switch to Game Night Mode (the theme toggle) and look at the flag slot after a success and after a refused file. | Everything readable: the hint, the buttons, the green and red bars. |

To put things back, remove your flag with **Remove flag** (or `update public.users set flag_url = null where lower(email) = lower('<your address>');`), then delete anything left in your folder from the dashboard: **Storage** → `flags` → your folder → select → **Delete**. Don't delete `storage.objects` rows with SQL: that leaves the files behind (ADR-018).

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
