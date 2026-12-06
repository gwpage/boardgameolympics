# Manual test: deleting messages on dev (ISSUE-026)

The automated tests check the Delete control and the admin panel's Messages section against a fake Supabase (`tests/js/test_026_moderation.js`). The database's side is in `tests/db/test_026_moderation.sql`: only an active admin can delete, a message's meeples and feed line go with it, and earlier years can't be deleted. This checklist checks the two together through the real client: that the delete comes back with its id under Row Level Security, and that the board, the feed and the panel agree after a reload. Run it on the **dev** project, never prod, after any change to `moderation.js`, `admin-messages.js`, or the `messages` grants and policies.

## Before you start

1. Run `tests/db/test_026_moderation.sql` in the dev SQL Editor (paste the whole file, **Run**). Expect "Success. No rows returned". It changes nothing: it all rolls back. No migration is needed for this issue.
2. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
3. Two accounts, in two windows (one normal, one private):
   - **The admin** (the seeded admin's address).
   - **Guest A**, a member whose profile **isn't seed data**. The guest you made for [`test_012_registration.md`](./test_012_registration.md) is ideal.
4. **Delete only the test messages this checklist has you post, never seeded ones.** `tests/db/test_005_seed.sql` counts the seeded messages and their likes, and re-applying the seeds won't bring a deleted one back (ADR-019).
5. If AdGuard or another ad blocker filters these browsers, turn it off for `localhost` and `supabase.co` first.
6. Keep DevTools open on the **Network** tab, filtered to `messages`.

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | As **A**, post `T026 one`, `T026 two` and `T026 three` (in that order). Give `T026 two` a meeple. | Three new messages on top, newest first. `T026 two` shows an orange meeple with 1. The activity feed shows A posting three messages. |
| 2 | Still as A, look at the messages. | No **Delete** button anywhere: members don't get one. |
| 3 | As the **admin**, open the dashboard. | Every message has a red **Delete** button after its meeple, on the same row. On a phone width (DevTools device toolbar, 360 px), they still share the row and nothing is cut off. |
| 4 | Press **Delete** on `T026 one`, then **Cancel** in the question. | The question names A: "Delete this message by *A's name*? Its meeples go with it, and it can't be undone." After Cancel, nothing changes and the Network tab shows **no** `DELETE`. |
| 5 | Press **Delete** on `T026 two` and confirm. | The message disappears. One `DELETE …/rest/v1/messages?id=eq.…&select=id` answered `200` with `[{"id":"…"}]`. Keyboard focus (if you used Tab and Enter) moves to the next message's Delete. |
| 6 | Reload the page. In the SQL Editor: `select count(*) from public.message_likes l join public.messages m on m.id = l.message_id where m.text = 'T026 two';` | `T026 two` is gone from the board and from the activity feed. The query says 0, because its meeple went with it. `T026 one` and `T026 three` are still there. |
| 7 | Click **Admin**, then **Messages**. | "This year's messages, newest first. Deleting one also removes…", then this year's messages with **Delete** on each, and no compose box or meeples. The Network tab shows one `GET …/messages?select=id,text,created_at,author:users(id,name,flag_url)&event_year=eq.<year>&order=created_at.desc,id.desc&limit=20`. |
| 8 | Delete `T026 three` from the panel, confirming. Then click **Home**. | It disappears from the panel at once. On Home, after a reload, it's gone from the board and the feed too. |
| 9 | As A (the private window), without reloading, press the meeple on `T026 three`. Then reload. | The meeple fails and goes back ("Couldn't give your meeple…"), because the message is gone; after the reload it's not on A's board. |
| 10 | As the admin, open the board in a **second tab** too. In the first tab, delete `T026 one`. In the second tab, without reloading, press **Delete** on `T026 one` and confirm. | The second tab says "Couldn't delete that message. … reload the page: it may already be gone." and the message stays until you reload, when it's gone. One error in the console. |
| 11 | Set the Network tab to **Offline**, post a message as the admin first if none of yours is left (`T026 offline`), press **Delete** on it and confirm. Then set it back to **No throttling** and press **Delete** again. | Offline: "Couldn't delete that message…", and the message stays. Online: it's deleted. |
| 12 | Switch to Game Night Mode. | The Delete buttons' red text and outline, and the error line, are readable on the dark cards. |

## Put things back

Everything above deletes only its own test messages. If any are left (say a step failed part-way), remove them as the table owner in the SQL Editor:

```sql
-- Their meeples go with them (ON DELETE CASCADE).
delete from public.messages where text like 'T026 %' and created_at >= current_date;
```

Then run `tests/db/test_005_seed.sql`: "Success. No rows returned".

## If something's off

| What you see | Likely cause |
|--------------|--------------|
| "Couldn't delete that message", every time, and the `DELETE` answers `200` with `[]` | Row Level Security matched nothing: the signed-in profile isn't an active admin. Check `role` and `is_active` for your address. |
| The `DELETE` answers 401, or 42501 | The sign-in header never reached Supabase: an ad blocker stripping it (see ISSUE-033). |
| No Delete buttons for the admin | The profile's `role` isn't `admin`, or the page was loaded before it changed: reload. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
