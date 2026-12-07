# Manual test: the admin's Emails panel on dev (ISSUE-027)

The automated tests check the panel against a fake Supabase and a fake mail app (`tests/js/test_027_bulk_email.js`): who gets each email, the templates, the question before sending, the `mailto:` link's contents, the copy-and-paste fallback, and the look on a phone. This checklist checks what they can't: the real guest list through `admin_list_users()` under Row Level Security, and a real mail app opening the link with the right people in BCC. Run it on the **dev** project, never prod, after any change to `admin-emails.js`, `email.js`'s `buildBulkEmail`, or `selectNonResponders` in `admin-invitations.js`.

No migration is needed, and the panel writes nothing to the database.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. Sign in as the **admin** (the seeded admin's address). Only an admin sees the Admin link.
3. **Never press Send in your mail app for the seeded guests.** Their addresses are made up, and `fakemail.com` may be someone's real domain. Each time the mail app opens, check the email, then close it and **discard the draft**. Step 11 sends one to yourself only.
4. Find out who should get each email. Keep this in the SQL Editor:
   ```sql
   select rsvp, is_active, registered_at is not null as sent_form, name, email
   from public.users
   order by rsvp, name;
   ```
   - **RSVP follow-up:** the rows with `rsvp = no_response` and `is_active = true`. On a dev project that matches the seeds that's Callum O'Brien, plus anyone earlier checklists added.
   - **Event reminder:** the rows with `rsvp = attending` and `is_active = true`. On the seeds that's 18 people, Wiley Page included.
   - Rows with `is_active = false` (removed on the Users panel) get neither.
5. Keep DevTools open on the **Network** tab, filtered to `rest/v1`.

## Checklist

Record the date, browser, mail app, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Click **Admin**, then **Emails**. | A line saying the emails open in your mail app with everyone in BCC. Then **RSVP follow-up** and **Event reminder**. The Network tab shows a call to `…/rpc/current_event_year`, a `GET …/event_settings?select=id,year,event_date,theme_title,theme_desc,updated_at&year=eq.2025`, and a call to `…/rpc/admin_list_users?select=id,name,email,rsvp,is_active,registered_at`, each answered `200`. |
| 2 | Compare each section's count and list with the SQL from Before you start, step 4. | The follow-up lists exactly the active `no_response` rows, by name, each with their address. Anyone with `sent_form = false` is marked "Signed in, but hasn't sent the registration form yet". The reminder lists exactly the active `attending` rows. Nobody removed appears in either. The counts match ("1 guest hasn't answered yet.", "18 guests are coming."). The **Invitations** panel's Non-responders list shows the same people as the follow-up. |
| 3 | Read the RSVP follow-up's **Subject** and **Message**. | Subject: "Are you coming to Board Game Olympics 2025?" (the year from the SQL). The message names the event date with its weekday, as the sidebar shows it ("Saturday, February 15, 2025" on the seeds), and the site address `http://localhost:8000/public/`. It has a "[Placeholder: …]" line, and a gold bar under the message says the email still has placeholder text. |
| 4 | Read the Event reminder's subject and message. | Subject: "Reminder: Board Game Olympics 2025 is on Saturday, February 15, 2025". The message has the same date, "Where: [Placeholder: Where the event is held: …]", a "[Placeholder: …]" line for last-minute details, and the site address. |
| 5 | On the follow-up, press **Email 1 guest** (the count on the button), then **Cancel** in the question. | The question says "Email the RSVP follow-up to 1 guest?", says everyone goes in BCC and nothing is sent until you press Send in your mail app, and ends with "It still has "[Placeholder: …]" text in it." After Cancel, nothing opens and the panel shows nothing new. |
| 6 | Replace the "[Placeholder: …]" line with a sentence of your own. Press the button again, then **OK**. | The gold bar goes as soon as the placeholder text is gone, and the question no longer mentions placeholders. Your mail app opens a new email: **To** empty, **BCC** exactly the follow-up's addresses, the subject as shown, and the message as shown with its line breaks and your sentence. Accents and quotes look right, and spaces aren't "+" signs. The panel says "Your mail app should be open now, with the email ready…", with **Open the email again** and **Copy and paste instead** under it. Discard the draft. |
| 7 | Click **Copy and paste instead**, then each of **Copy addresses**, **Copy subject** and **Copy message**, pasting each into a scratch note. | Three read-only boxes appear: BCC, Subject, Message. Each Copy says "Copied." (or, in Safari, selects the text and says to press ⌘C). The pasted addresses are separated by ", ", and the subject and message match the form. |
| 8 | Type one more word into the follow-up's subject. | What step 6 showed disappears: it no longer matches the form. |
| 9 | On the Event reminder, press **Email 18 guests** (or whatever it says), then **OK**. | The mail app opens with every reminder address in BCC, To empty. Discard the draft. |
| 10 | Make the reminder too long for a link. Select all of its message and copy it, then paste it at the end three more times, so the message is about four times as long. Press the button, then **OK**. | No mail app opens. The panel says "There are too many guests to fit in a link, so copy this email into your mail app instead." and shows the BCC, Subject and Message boxes, each with its Copy button. Copy addresses and paste it: every reminder address, separated by ", ". (If the mail app opens instead, the link was still short enough. Paste the message a few more times and try again.) |
| 11 | Send one to yourself. On the follow-up, press the button, then **OK**. In the mail app, **delete everyone from BCC and put your own address in To**, then press Send. | It arrives with the subject and line breaks as shown, and the site address is a working link. This is the only real send in this checklist. |
| 12 | Clear the follow-up's subject (and only that), and press the button. | "Enter a subject." under the subject, the cursor in it, and no question. Clear the message too and press again: "Write a message." under it as well. |
| 13 | Nobody to send to: in the SQL Editor run `update public.users set rsvp = 'attending' where email = 'callum.obrien@fakemail.com';` (and the same for anyone else your SQL listed as active `no_response`). Reload the Emails panel. | The follow-up says "Everyone has answered, so there's nobody to send this to." Its button reads **Nobody to email** and can't be pressed. The reminder's count has gone up by one. **Put it back now** (Put things back, below). |
| 14 | Switch to Game Night Mode (the theme toggle). | Everything readable: the lists, the labels, the gold bar, the green confirmation bar, the grey "too many guests" bar, and the disabled button. |
| 15 | Optional: DevTools' device toolbar at 360 px wide. | Nothing wider than the screen. The people are in one column, the subject and message boxes fill the width, and every button is easy to tap. On a wide window the people sit in several columns. |
| 16 | Optional: in another browser, signed in as a guest who isn't the admin, go to `#/admin/emails`. | Sent to Home, with no Admin link. `admin_list_users()` refuses anyone but the admin (`tests/db/test_003_rls.sql`). |

The "event date isn't set" notice can't be seen on dev without deleting this year's settings row, which nobody may do. The automated tests cover it.

## Put things back

If you ran step 13, restore the RSVPs you changed. For the seeds:

```sql
update public.users set rsvp = 'no_response' where email = 'callum.obrien@fakemail.com';
```

Then run `tests/db/test_005_seed.sql` in the SQL Editor: "Success. No rows returned" (it checks 18 attending, 2 not attending, 1 no response). Delete any drafts the steps left in your mail app.

## If something's off

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't load the guest list and the event date" | The console has Supabase's error. 42501 on `admin_list_users`: the signed-in profile isn't an active admin, or the sign-in header never reached Supabase (an ad blocker stripping it, see ISSUE-033). |
| The lists don't match the SQL | Check `is_active` and `rsvp` again. The follow-up uses the same rule as the Invitations panel's Non-responders: if they differ, that's a bug. |
| "This isn't an email address that can be used: …" | That guest's address has a comma, semicolon, space or similar. Correct it in the `users` table. |
| The panel says the mail app should be open, but nothing opened, or the wrong app did | No mail app handles `mailto:` links on this machine, or a different one does (Gmail in the browser needs the browser set to handle them). Use **Copy and paste instead**. That's what the button is for. |
| The mail app shows everyone in **To** | A bug: `buildBulkEmail` puts everyone in BCC. Don't send it. |

## Results

| Date | Browser | Mail app | Steps passed | Notes |
|------|---------|----------|--------------|-------|
| | | | | |
