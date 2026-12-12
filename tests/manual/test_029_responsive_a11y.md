# Manual test: phones, tablets, keyboard and screen reader (ISSUE-029)

The automated tests (`tests/js/test_029_a11y.js`) render every view for real, against a fake Supabase full of long names and words. In each view they check:
- alt text, labels and names;
- that click handlers sit only on real controls;
- no sideways scrolling at 320, 375, 768, 1024 and 1280 px;
- 44 px touch targets at 320 px;
- the focus ring on every control a keyboard can reach;
- the contrast of every text colour against what it sits on, in both themes.

This checklist covers what they can't: how it looks and feels, a whole keyboard-only visit, what a screen reader says, and the real data on dev.

Run it on the **dev** project, never prod, after any change to the layout (`styles.css`) or to how a view is built. It writes nothing except one test message, which step B6 deletes again.

**Phones:** for now, use the browser's device toolbar (phone mode). The check on a real phone waits for the full acceptance test before production ([`test_030_launch.md`](./test_030_launch.md)). Anything that looks wrong on a real phone then becomes a bug issue.

## Before you start

1. The sign-in setup from [`test_011_sign_in.md`](./test_011_sign_in.md) § Before you start: redirect URLs, `public/config.js` pointing at dev, `python3 -m http.server 8000` from the repo root.
2. **If you run AdGuard** (or another HTTPS-filtering ad blocker), allow `*.supabase.co` first. It strips the sign-in header from local calls to Supabase, and every signed-in page then says "Something on this device is blocking…" (ISSUE-033).
3. Chrome, with DevTools open. The device toolbar is the phone-and-tablet icon (⌘⇧M). The theme toggle is the moon or sun in the header.
4. Have a second browser (or a private window) for the signed-out pages, so the admin can stay signed in.

## Part A: layout at each size

Do each row in the **light theme**, then again in **Game Night Mode**. In the device toolbar, choose the device, or type the width for **320 × 640**.

Pages to visit at each size:
- signed out: the landing page, with **Log in or register** opened;
- signed in as the admin: Home, Rules, Profile, and every Admin panel (Invitations, Users, a person's page, Register someone, Flags, Theme, Emails, Messages, New Year).

| # | Size | Expect on every page |
|---|------|----------------------|
| A1 | **320 × 640** (custom) | No sideways scrolling: swipe left on the page and nothing moves. The theme sits above the page, with **About this year's theme ▾** to open and close its description. Activity sits above the message board. The header shows the logo (no name), the theme toggle and Log out on one row, and the nav on a row of its own. Long names, addresses and links wrap instead of running off the edge. The Users table scrolls sideways **inside its own frame**, and the page itself doesn't. |
| A2 | **iPhone SE** (375 × 667) | As A1. Tap a meeple that others have given: the list of who gave it appears above it, fully on screen, and a tap elsewhere closes it. Tap a little above or below an RSVP choice's radio button (Profile, or a person's page): it still picks that choice. |
| A3 | **iPad** (768 × 1024), then rotated (1024 × 768) | At 768 the theme moves to a column on the left and its description always shows (no ▾ button). Below 1024, Activity is above the board; at 1024, Activity and the board sit side by side. Nothing overlaps; no sideways scrolling. |
| A4 | Device toolbar off, the window **1280 px** or wider | The theme on the left, then Activity and the board side by side. The header on one row. The page is centred and no wider than about 1150 px. |
| A5 | Desktop again, browser zoom at **200%** (⌘+ until it says 200%) | Everything still there and readable, laid out as on a tablet or phone. No sideways scrolling, and no text cut off or overlapping (WCAG 1.4.4, 1.4.10). Then ⌘0 to reset. |

## Part B: keyboard only

Desktop window, light theme, signed in as the admin. Put the mouse aside. **Tab** moves forward, **Shift+Tab** back, **Enter** follows a link or presses a button, **Space** presses a button or ticks a choice, **arrow keys** move between radio choices.

| # | Do this | Expect |
|---|---------|--------|
| B1 | Reload Home and press Tab repeatedly, through the whole page. | Every stop shows a **blue ring** around the control. The order follows the page: the logo, the nav links, the theme toggle, Log out, then the Activity list, the message box, Post, and each message's meeple and Delete. Nothing is skipped, focus never vanishes, and it never gets stuck. |
| B2 | Tab to the **Activity list** and press the down arrow. | The list scrolls inside its box. |
| B3 | Tab to a meeple that others have given. | The list of who gave it appears above it. **Escape** hides it; Tab away and back shows it again. **Space** gives (or takes back) your meeple, and focus stays on the button. |
| B4 | Tab to a nav link (**Rules**) and press Enter. | The Rules page shows, and the next Tab starts from the top of that page (focus went to its heading). |
| B5 | On **Profile**, Tab to the RSVP choices and use the arrow keys. | The choice moves with the arrows, with the ring on the chosen radio. Tab moves on to the next field rather than through each choice. |
| B6 | On Home, type a message ("Keyboard test"), Tab to **Post** and press Enter. Then Tab to its **Delete** and press Enter. | It posts. Delete asks to confirm. Press Enter for OK (Escape cancels). The message goes, and focus moves to the next message's Delete. |
| B7 | **Admin**: Tab through each panel's links and controls, and press Enter on a few. | The ring on every control, including the names in the Users table and the Flags panel's lists. The Users table's frame takes focus too: on a narrow window the arrow keys scroll it sideways. |
| B8 | Signed out (other browser): Tab to **Log in or register** and press Enter. Then Tab through the sign-in options and type an address that isn't valid (`not-an-address`) and press Enter. | The options open below the button. The error appears under the email field, and the field gets a red outline. |
| B9 | Repeat B1 and B3 in **Game Night Mode**. | The blue ring is just as easy to see on the dark page. |

## Part C: screen reader (VoiceOver)

On the Mac, ⌘F5 turns VoiceOver on and off. **VO** means Control+Option. VO+→ reads the next item. VO+U opens the rotor (←/→ chooses headings, links or form controls). Desktop window, light theme.

| # | Do this | Expect VoiceOver to say |
|---|---------|-------------------------|
| C1 | On each page, open the rotor's **Headings** list. | Each page has one level-1 heading: "Dashboard" (heard, not seen), "Rules", "Your profile", "Admin", or the landing page's title. Sections have level-2 headings (Activity, Message board, each admin panel's name). |
| C2 | Move through Home with VO+→. | The avatars aren't read out: the name beside each one is. The sidebar is "This year's event", and its button "About this year's theme, collapsed" or "expanded" (on a narrow window). The Activity box is "Activity list". |
| C3 | Move to a meeple. | "Give a meeple (3 so far), toggle button, not pressed" (or "pressed" if you gave one), then who gave meeples, as the button's description. |
| C4 | In the rotor's **Form controls**, check Profile, the message box and a few admin forms. | Every field says its label ("Your name, edit text", "Post a message", …), and each RSVP choice says its words and "radio button, 1 of 2". |
| C5 | Signed out: open **Log in or register** and send a sign-in link to a real test address. | The line under the form is read out by itself when it changes ("We've sent a sign-in link to …"). An invalid address (as B8) reads "invalid data", then the error. A failed sign-in that comes back from the link (an expired one) is read as an alert as soon as the page loads. |

## Part D: colours

| # | Do this | Expect |
|---|---------|--------|
| D1 | Game Night Mode, Home and a few admin pages. | Links are a lighter blue than before ISSUE-029 and easy to read on the dark cards. The red **Delete** labels are easy to read. Hover over one: it gets **brighter**, not darker. The landing page's big blue **Log in or register** is unchanged. |
| D2 | Both themes: look at a meeple nobody has given. | It's faint, as before: the Boss kept that colour (2026-12-09). The count beside it and the round outline still show it's a button. |

## Record

Write the date, browser and window sizes, and a ✓ or what happened instead for each row, in ISSUE-029's Notes (or tell Claude). Anything that fails becomes a bug issue.
