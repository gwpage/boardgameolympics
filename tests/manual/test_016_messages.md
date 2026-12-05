# Manual test: the message board on dev (ISSUE-016)

The automated tests check the board against a fake Supabase (`tests/js/test_016_messages.js`), and the table's limits and Row Level Security in the database (`tests/db/test_002_schema.sql`, `test_003_rls.sql`). This checklist checks the parts only real Supabase can: the `current_event_year()` call, reading with the author embedded, and an insert that returns the saved row with its author. Run it on the **dev** project, never prod, after any change to the board or to the messages table's grants or policies.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. A member account on dev, such as the seeded admin's. Dev holds the 2025 seed data, with 20 messages.
3. If AdGuard or another ad blocker filters this browser, turn it off for `localhost` and `supabase.co` first, or every request runs signed out.

To remove the test messages afterwards (dev SQL Editor):

```sql
-- Replace the address. Deletes only messages posted today by that person.
delete from public.messages
where user_id = (select id from public.users where lower(email) = lower('you@example.com'))
  and created_at >= current_date;
```

## Checklist

Record the date, browser, and a ✓ or what happened instead.

| # | Do this | Expect |
|---|---------|--------|
| 1 | Sign in and open the dashboard. | The board lists the seeded messages, newest first, each with a flag or the default avatar, a name, "… ago" (the full date on hover) and the text. The console has no errors. |
| 2 | Scroll to the end of the board. | All 20 seeded messages, then nothing more: no "Loading…" left, and no error. |
| 3 | Type a message with a line break and an emoji, such as `Bringing Azul 🎲` ↵ `Who else?`. Watch the counter, then press **Post**. | The counter counts the emoji as one. The message appears at the top with your name and "just now", line break kept, and the box empties. |
| 4 | Reload the page. | Your message is still at the top, line break kept. The activity feed shows "*You* posted a message". |
| 5 | Paste 🎲 1,000 times, then add one more. (Use a one-character emoji like 🎲: flags and family emoji are several characters, here and in the database alike.) | 1,000: "1,000 / 1,000" and Post is enabled. 1,001: "1,001 / 1,000: 1 too many", a red bar, and Post is disabled. Remove the extra one and post: it's accepted. |
| 6 | Post `<b>bold?</b> <script>alert(1)</script>`. | Shown exactly as typed. Nothing is bold and no alert appears. |
| 7 | In DevTools → Network, choose **Offline**. Type a message and press **Post**. | "Couldn't post your message…", your text still in the box, and one error in the console. Back **Online**, **Post** works. |
| 8 | In the SQL Editor: `select event_year, created_at, user_id from public.messages order by created_at desc limit 3;` | Your posts have the current year (2025 on dev), the server's time, and your profile's id. |

## Results

| Date | Browser | Steps passed | Notes |
|------|---------|--------------|-------|
| | | | |
