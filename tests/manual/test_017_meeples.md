# Manual test: meeple likes on dev (ISSUE-017)

The automated tests check the meeples against a fake Supabase (`tests/js/test_017_meeples.js`), and the table's one-like-per-person rule and Row Level Security in the database (`tests/db/test_002_schema.sql`, `test_003_rls.sql`). This checklist checks the parts only real Supabase can: the likes embedded in the board's query with each liker's name, an insert of just `message_id` and `user_id`, a delete of your own like, two people's likes on one message, and the likes of a removed member, whose name is hidden. Run it on the **dev** project, never prod, after any change to `meeples.js`, to the board's columns, or to the `message_likes` grants and policies.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. Two accounts, in two browsers (or one normal window and one private window):
   - **Guest A**, a member whose profile **isn't seed data**: the guest you made in [`test_012_registration.md`](./test_012_registration.md) is ideal. A posts the test message and does most of the clicking.
   - **Member B**, any other member. The seeded admin is fine, as long as B only gives meeples to A's test message and posts nothing.
3. **Look at the seeded messages, but don't click their meeples.** `tests/db/test_005_seed.sql` counts the seeded messages' likes (49) and the seeded people's messages, so a change to either makes it fail on dev until it's undone or the seeds are re-applied (ADR-019). If you click one by mistake, click it again.
4. If AdGuard or another ad blocker filters these browsers, turn it off for `localhost` and `supabase.co` first, or every request runs signed out.
5. Keep DevTools open on the **Network** tab, filtered to `message_likes`.

To put things back afterwards (dev SQL Editor; replace the address with A's):

```sql
-- If step 12 left Marcus Chen removed, bring him back. This puts his seeded row exactly as it was.
update public.users set is_active = true, deactivated_at = null
where email = 'marcus.chen@fakemail.com';

-- A's messages from today. Their likes, B's included, go with them (ON DELETE CASCADE).
delete from public.messages
where user_id = (select id from public.users where lower(email) = lower('<A address>'))
  and created_at >= current_date;
```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | As A, open the dashboard. | Under each message's text, a meeple button with a count. The seeded counts match `SEED_DATA_2025.md`: Owen's "Root is basically a war crime simulator" 7, Sam's "Can't wait to see everyone!" 7, Dave's "Pandemic feels oddly appropriate" 6. All gray: A hasn't given any. The Network tab shows **no** `message_likes` requests (the likes come with the messages), and the console has no errors. |
| 2 | Point the mouse at the meeple under "Root is basically…". Then click in the page above the board and press **Tab** until that meeple has the focus ring. Press **Escape**. | A dark box above the button lists the 7 names in alphabetical order, joined with commas and "and". The same box appears on keyboard focus, and Escape hides it. |
| 3 | As A, post `Meeple test 🎲`. Point at its meeple. | It appears on top with a gray meeple and **0**. The box says "No meeples yet. Be the first!" |
| 4 | Click that meeple. | At once: an orange meeple, an orange outline, and a bold **1**. Pointing at it shows "You". The Network tab shows one `POST` to `…/rest/v1/message_likes` whose body is only `{"message_id":"…","user_id":"…"}`, answered `201`. |
| 5 | Reload the page. | Still orange with 1. |
| 6 | Click it again, then reload. | Gray with 0, before and after the reload. The Network tab shows one `DELETE` to `…/message_likes?message_id=eq.…&user_id=eq.…`, answered `204`. |
| 7 | Double-click it quickly. (To see the second click ignored more clearly, set the Network tab's throttling to **Slow 3G** first, click three times fast, then set it back to **No throttling**.) | One `POST`, never two, and orange with 1 at the end. |
| 8 | As B, open the dashboard. | A's test message shows 1, gray for B; pointing at it shows A's name. If B is the seeded admin, the seeded messages Wiley Page likes (for example "Can't wait to see everyone!" and "Root is basically…") are orange for B and their boxes start with "You". |
| 9 | As B, click the meeple of A's test message. Then, as A, reload. | For B: orange, 2, and "You and *A's name*". For A after the reload: orange (A's own), 2, and "You and *B's name*". |
| 10 | As A, open DevTools' device toolbar (the phone icon) and choose a phone, then reload. **Tap** (click) the meeple of A's test message, then tap an empty part of the page. Tap the meeple once more. | The first tap takes A's meeple back (gray, 1) and shows the names box above it ("*B's name*"); tapping elsewhere hides the box. The second tap gives it again (orange, 2) and shows the box ("You and *B's name*"). Close the device toolbar. |
| 11 | As A, set the Network tab to **Offline** and click the meeple of A's test message. Set it back to **No throttling** and click it again. | Offline: it changes, then goes back to how it was, with "Couldn't take back your meeple. Check your connection, then try again." beside it and one error in the console. Online: the message goes, and the click saves (gray, 1). Click once more to give it back (orange, 2). |
| 12 | **As A** (the admin can still see removed members' names, so this step needs a guest). In the SQL Editor, remove the seeded Marcus Chen for a moment: `update public.users set is_active = false, deactivated_at = now() where email = 'marcus.chen@fakemail.com';` As A, reload and point at the meeple of Priya's "Ticket to Ride is going to crush it this year". Then bring him back **straight away**: `update public.users set is_active = true, deactivated_at = null where email = 'marcus.chen@fakemail.com';` and reload. | While he's removed: that message's count is still **2**, and the box says "Tessa Björk and 1 former member". His own messages ("First one here!…") are by "Former member". After he's back: "Marcus Chen and Tessa Björk", and his name on his messages. (Leaving him removed makes `test_005_seed.sql` fail.) |
| 13 | Switch to Game Night Mode (the theme toggle) and look at the board as A or B. | Gray meeples are visible, orange ones stand out, and the names box and any error line are readable. |
| 14 | In the SQL Editor: `select l.user_id, u.name, l.created_at from public.message_likes l join public.users u on u.id = l.user_id where l.message_id in (select id from public.messages where text = 'Meeple test 🎲');` | Two rows, A and B, with the server's times. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
