# Manual test: flag upload on dev (ISSUE-015, ISSUE-036)

The automated tests check the checks, the order of the steps and the page against a fake Supabase (`tests/js/test_015_flag_upload.js`), and the bucket's folder policies in SQL (`tests/db/test_004_storage.sql`). This checklist checks them together through the real client and the real Storage API: that an upload lands in your folder, that replacing it deletes the old file from the bucket, that removing it clears your flag, that refused files never leave the browser, that a picture of any size in pixels is accepted (ISSUE-036), including a large phone photo, and that another member's folder is refused. Run it on the **dev** project, never prod, after any change to `flags.js`, to the flag slot in `profile.js`, or to `db/migrations/003_storage.sql`.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. **If you run AdGuard** (or another HTTPS-filtering ad blocker), allow `*.supabase.co` first. It strips the sign-in header, so every upload is refused as if you were signed out (ISSUE-033).
3. Sign in as a member whose profile **isn't seed data**: the guest you made in [`test_012_registration.md`](./test_012_registration.md) is ideal. Changing a seeded profile makes `tests/db/test_005_seed.sql` fail on dev until the seeds are re-applied (ADR-019). Note that member's id from the SQL below.
4. Keep DevTools open on the **Network** tab, filtered to `supabase.co`.
5. Make the test pictures, in a folder of your own (Terminal, from any PNG you have; `sips` comes with macOS):
   ```sh
   sips -z 400 600 any.png --out flag-a.png                        # a good PNG, 600 × 400
   sips -s format jpeg -z 400 600 any.png --out flag-b.jpg         # a good JPEG
   sips -z 10 1025 any.png --out wide.png                          # accepted: 1025 × 10 (refused before ISSUE-036)
   sips -s format gif any.png --out flag.gif                       # refused: GIF
   cp flag.gif renamed-gif.png                                     # refused: a GIF named .png
   head -c $(( $(stat -f %z flag-a.png) / 2 )) flag-a.png > cut-short.png  # refused: a PNG cut in half (corrupt)
   head -c 3000000 /dev/urandom > too-big.png                      # refused: 2.9 MB (refused before it's read)
   printf '<svg xmlns="http://www.w3.org/2000/svg"/>' > flag.svg   # refused: SVG
   ```
6. **A large phone photo** (ISSUE-036): one taken with a phone's camera, at its full size in pixels (12 megapixels or more, such as 4032 × 3024), as a JPEG of at most 2 MB (2,097,152 bytes). Copy it to the Mac (AirDrop is easiest) and check it, using its own file name (such as `IMG_1234.HEIC`) for `photo.jpg`:
   ```sh
   sips -g pixelWidth -g pixelHeight photo.jpg                     # its size in pixels
   ls -l photo.jpg                                                 # its size in bytes: at most 2097152
   ```
   If it's over 2 MB, or a HEIC (an iPhone's usual format), make a smaller JPEG with every pixel kept, by lowering its quality: `sips -s format jpeg -s formatOptions 60 photo.jpg --out phone-photo.jpg`. Otherwise copy it as `phone-photo.jpg`. Keep the photo on the phone too, for step 16.
7. In the dev SQL Editor, keep this handy (replace the address). It shows your `flag_url` and the files in your folder:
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
| 1 | Click **Profile** in the header. | The flag slot: the default picture, **Flag**, the hint "… JPEG or PNG, up to 2 MB." (no size in pixels), and **Upload a flag**. No **Remove flag**. The SQL shows `flag_url` null and `files` null. |
| 2 | Press **Upload a flag**. | Your system's file chooser, offering only JPEG and PNG files. Cancel it: nothing happens. |
| 3 | Upload `flag-b.jpg`. | "Uploading your flag…", then "Flag saved.", and your flag in the round picture. The button now says **Replace flag**, and **Remove flag** appears. Network: one `POST …/storage/v1/object/flags/<your id>/<digits>.jpg` (200), then one `PATCH …/rest/v1/users` whose body is only `{"flag_url":"https://…/storage/v1/object/public/flags/<your id>/<digits>.jpg"}`. No `DELETE`. The SQL shows that URL and one file. |
| 4 | Right-click the picture → **Copy Image Address**, and open it in a private window (signed out). | The picture loads: the bucket is public. |
| 5 | Go **Home**. If you haven't posted this year, post a message. | Your messages on the board, and your lines in the activity feed, show your flag. |
| 6 | Back on **Profile**, upload `flag-a.png` (**Replace flag**). | "Flag saved." and the new flag. Network: the `POST` of a new `<digits>.png`, the `PATCH`, then a `DELETE …/storage/v1/object/flags` whose response lists the old `.jpg`. The SQL shows the new URL and **only the new file**: the old one is gone from the bucket. In the dashboard, **Storage** → `flags` → your folder shows one file. |
| 7 | Reload the page. | The new flag is still there. |
| 8 | Choose each refused file in turn: `flag.gif`, `flag.svg`, `renamed-gif.png`, `cut-short.png`, `too-big.png`. (The chooser may grey out GIF and SVG. If it offers **All Files**, under **Options** in Chrome's dialog, use it. If it can't choose them at all, the chooser's own filter is doing the job, and those two pass.) | Each shows a red-barred message at once, and **no request** appears in the Network tab: GIF, SVG and the renamed GIF: "Flags must be JPEG or PNG pictures…"; `cut-short.png`: "Couldn't read that file as a picture. Choose a JPEG or PNG."; `too-big.png`: "That picture is 2.9 MB. Flags can be at most 2 MB…". The flag shown doesn't change. |
| 9 | In DevTools, set the Network tab to **Offline**. Upload `flag-b.jpg`. | "Couldn't upload your flag. Check your internet connection, then try again." The flag shown doesn't change. Set it back to **No throttling**; the SQL shows the same URL and file as after step 6. |
| 10 | Press **Remove flag**. | "Removing your flag…", then "Flag removed. You have the default picture now." The default picture, **Upload a flag**, and no **Remove flag**. Network: a `PATCH` with `{"flag_url":null}`, then a `DELETE` listing the file. The SQL shows `flag_url` null and `files` null. Home shows the default picture by your messages. |
| 11 | **Another member's folder is refused.** Upload `flag-a.png` again. Then, in the SQL Editor, get another member's id: `select id, name from public.users where lower(email) <> lower('<your address>') limit 1;` In the DevTools **Console**, run (with that id): <pre>const { getSupabase } = await import('./js/supabase.js');<br>const client = getSupabase();<br>const png = await (await fetch('assets/images/default-avatar.png')).blob();<br>const other = '&lt;other member id&gt;';<br>(await client.storage.from('flags').upload(`${other}/1.png`, png, { contentType: 'image/png' })).error;</pre> | An error such as "new row violates row-level security policy". No file in their folder: `select name from storage.objects where bucket_id = 'flags' and name like '<other member id>/%';` returns nothing new. (`getSupabase()` returns the page's own signed-in client.) |
| 12 | Still in the Console, with your own id: <pre>const gif = new Blob([png], { type: 'image/gif' });<br>(await client.storage.from('flags').upload(`&lt;your id&gt;/1.gif`, gif)).error;</pre> | An error ("mime type image/gif is not supported", or similar): the bucket itself refuses types other than JPEG and PNG, even in your own folder. |
| 13 | Switch to Game Night Mode (the theme toggle) and look at the flag slot after a success and after a refused file. | Everything readable: the hint, the buttons, the green and red bars. |
| 14 | **Any size in pixels** (ISSUE-036). Back in the light theme, upload `wide.png` (1025 × 10, refused before ISSUE-036). | "Flag saved." The round picture is filled with the middle of the stripe. Network: the `POST`, the `PATCH`, then a `DELETE` listing the previous file. The SQL shows the new URL and only that file. |
| 15 | **A large phone photo, on the Mac.** Upload `phone-photo.jpg`. | "Flag saved." within a few seconds, and the middle of the photo in the circle. Go **Home**: the photo is by your messages, small and round. In the dashboard, **Storage** → `flags` → your folder: one file, the same size in bytes as `phone-photo.jpg` (it's uploaded as chosen, not shrunk). |
| 16 | **The same on a real phone** (ideally; if you can't, write "n/a" and why). The phone must reach the Mac on your home network: stop the server and start it again with `python3 -m http.server 8000 --bind 0.0.0.0`, find the Mac's address (**System Settings** → **Wi-Fi** → **Details**, e.g. `192.168.1.20`), and add `http://<that address>:8000/**` to dev's **Authentication** → **URL Configuration** → Redirect URLs. On the phone, open `http://<that address>:8000/public/`, sign in as the same member (the magic link, opened on the phone), go to **Profile**, press **Replace flag**, and choose the photo from the phone's library. If it asks what size to send, choose the largest (**Actual Size**). | "Flag saved." and the photo in the circle. The page doesn't reload or go blank while it checks the photo; either would mean the phone ran out of memory decoding it (ADR-035's amendment). In Notes, write the phone's model and the photo's size in pixels and bytes. "That picture is 2.4 MB…" is the 2 MB limit doing its job, not a failure: the phone may send a bigger JPEG than the file you checked, so choose another photo. "Couldn't read that file as a picture" for a real photo, or a reloaded page, is a failure: tell Claude. Afterwards, stop the server, start it again without `--bind 0.0.0.0`, and remove that Redirect URL. |

To put things back, remove your flag with **Remove flag** (or `update public.users set flag_url = null where lower(email) = lower('<your address>');`), then delete anything left in your folder from the dashboard: **Storage** → `flags` → your folder → select → **Delete**. Don't delete `storage.objects` rows with SQL: that leaves the files behind (ADR-018).

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
