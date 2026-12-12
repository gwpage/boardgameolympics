# Content Checklist — Board Game Olympics

Everything you need to prepare before (or alongside) development. Check items off as you go.

---

## Graphics

**Decided 2026-12-12 (the Boss):** the images made during development are the final ones (README § Placeholder content).

- [x] **Site logo** — a Board Game Olympics logo for the header and browser favicon. Provide in at least two sizes: a full logo (for the header/landing page) and a small square version (for the favicon / browser tab icon). **Decided 2026-12-12:** keep the development images: `images/logo.png`, `images/logo-landing.png` and `logo-small.png`.
- [x] **Favicon** — `favicon.ico` or `favicon.png`, ideally 32×32 and 180×180 (for Apple touch icon). Can be a simplified version of the logo. **Decided 2026-12-12:** keep the development image, `favicon.ico`.
- [x] **Default user icon** — a generic avatar/placeholder shown for users who haven't uploaded a flag image. Something neutral that fits the board game / Olympics theme. **Decided 2026-12-12:** keep the development image, `default-avatar.png`.
- [ ] **Landing page hero image or illustration** (optional) — a banner or background image for the logged-out landing page to make it visually appealing. Could be a photo from a past event, a themed illustration, or just a solid color/gradient with the logo.
- [x] **Meeple icon** — an SVG meeple silhouette used as the "like" button on message board posts. Should work at small sizes (~20px) and look good in both light and dark themes. Provide as `meeple.svg` so it can be colored via CSS. A simple, recognizable board game meeple shape is ideal. **Decided 2026-12-12:** keep the development image, `meeple.svg`.
- [x] **Open Graph / social sharing image** — a 1200×630 image shown when someone shares the site URL on social media or in a messaging app. Typically the logo + event name on a branded background. **Decided 2026-12-12:** keep the development image, `images/og-image.png`.

---

## Copy — Landing Page (Logged Out)

- [x] **Event name** — confirm the display name (e.g., "Board Game Olympics" or "Board Game Olympics 2026"). **Done 2026-12-12 (ISSUE-040):** "Board Game Olympics", no year.
- [x] **Tagline or subtitle** — a one-liner that sells the event. **Done 2026-12-12 (ISSUE-040):** none. The tagline is gone from the page.
- [x] **Event description** — 2–3 sentences explaining what Board Game Olympics is, who it's for, and why it's fun. This is what uninvited visitors will see. **Done 2026-12-12 (ISSUE-040):** `LANDING_COPY.description` in `public/js/landing.js`.
- [x] **Location** — where the event is held (address, city, or general area — whatever you're comfortable sharing publicly). **Done 2026-12-12 (ISSUE-040):** `LANDING_COPY.location`. It is also the event reminder's "Where:".

---

## Copy — Yearly Theme (Sidebar)

These are entered via the admin panel, but you should have them ready for the initial setup:

- [ ] **Event date** — the date of this year's event.
- [ ] **Theme title** — this year's theme name (e.g., "Medieval Mayhem").
- [ ] **Theme description** — a short blurb (1–3 sentences) explaining the theme and how it applies to this year's event.

The Invite email names the 2027 event as February 20th, with the theme Villains. Enter the same date and theme in Admin → Theme (launch row A18).

---

## Copy — Invitation Email

The template's reference copy is `documentation/email-templates/invite.html`. Edit it there, then paste it into the dashboard (SETUP_SUPABASE.md Step 8). Keep its `{{ .ConfirmationURL }}` link: `{{ .SiteURL }}` loses the invite token.

- [x] **Email subject line** — something that grabs attention in an inbox. **Done 2026-12-12 (ISSUE-040):** "You're invited to the Board Game Olympics!" (SETUP_SUPABASE.md Step 8).
- [x] **Email body** — a short message explaining what the event is, when it is, and that the recipient has been invited. Should include a clear call-to-action linking to the site. Supabase email templates support variables like `{{ .SiteURL }}` and `{{ .Token }}` for the invite link. **Done 2026-12-12 (ISSUE-040):** in `invite.html`, and already in prod's dashboard. It names the date and the theme, so it needs updating every year.

---

## Copy — Rules Page

These go in `public/js/rules.js`, whose header says how. That file is public, like the rest of the site's code, so keep private details (a home address, a phone number) out of it.

- [x] **Event rules** — the full set of rules for Board Game Olympics. How does scoring work? How are winners determined? What's the format (tournament, round-robin, free play)? **Done 2026-12-12 (ISSUE-040):** a bulleted list in `RULES_SECTIONS`.
- [x] **Code of conduct / house rules** (optional) — any behavioral expectations. **Done 2026-12-12 (ISSUE-040):** dropped.
- [x] **Schedule or format overview** — what happens on event day? Is there a structure to the day (rounds, breaks, finals)? **Done 2026-12-12 (ISSUE-040):** in `RULES_SECTIONS`.
- [x] **FAQ** (optional) — common questions from past years. **Done 2026-12-12 (ISSUE-040):** dropped.
- [x] **Google Sheet link** — the URL to your published Google Sheet containing the game list and point values (1st, 2nd, 3rd place). Make sure the sheet is set to "Anyone with the link can view." **Done 2026-12-12 (ISSUE-040):** `GAME_LIST.url`; it opens without signing in.

---

## Copy — Magic Link Email

**Decided 2026-12-12 (ISSUE-040):** both templates keep Supabase's default wording. Their link must still be `{{ .ConfirmationURL }}`.

- [x] **Email subject line** — (e.g., "Your Board Game Olympics Login Link"). Supabase's default.
- [x] **Email body** — brief message with the magic link. Supabase's default. Supabase provides a default template, but you can customize it to match your branding.
- [x] **Two templates, same message** — Supabase sends returning guests the **Magic Link** template, and probably sends a first-time guest the **Confirm signup** template instead. Use this copy in both. The link in each must stay `{{ .ConfirmationURL }}`, which carries the guest's invite token; see SETUP_SUPABASE.md § Email templates.

---

## Copy — RSVP Follow-Up Email

- [x] **Email subject line** — a friendly nudge for people who haven't responded yet. **Done 2026-12-12 (ISSUE-040):** "Are you coming to Board Game Olympics {year}?", as drafted.
- [x] **Email body** — a short reminder that they've been invited but haven't RSVP'd yet, with a link back to the site to respond. **Done 2026-12-12 (ISSUE-040):** `EMAIL_TEMPLATES` in `public/js/admin-emails.js`.

---

## Copy — Event Reminder Email (Attending Confirmees)

- [x] **Email subject line** — a reminder for people who RSVP'd yes. **Done 2026-12-12 (ISSUE-040):** "Reminder: Board Game Olympics {year} is on {date}", as drafted.
- [x] **Email body** — a quick reminder with the event date, location, and any last-minute details. Sent manually by the admin, typically ~1 week and ~2 days before the event. **Done 2026-12-12 (ISSUE-040):** as drafted, with one gap kept on purpose: the last-minute details, written each time it's sent (ADR-049).

---

## Legal Pages

Facebook won't let its sign-in go live without these (SETUP_SUPABASE.md § Enable Facebook OAuth). Google's consent screen can show them too.

- [ ] **Privacy policy** — a short page saying what the site keeps (name, email, country, flag, RSVP, messages), why, and who can see it. It needs a public URL; a page on the site or a public document both work.
- [ ] **Data deletion instructions** — how a guest asks for their account and data to be removed (e.g., "email the host at …"). Can be a section of the privacy policy, with its own URL.

---

## Copy — Meta / SEO

- [x] **Page title** — what shows in the browser tab. **Done 2026-12-12 (ISSUE-040):** "Board Game Olympics".
- [x] **Meta description** — a ~160-character summary for search engines and social previews. **Done 2026-12-12 (ISSUE-040):** kept as drafted in `index.html`.

---

## Decisions

- [x] **Color scheme** — defined in [`COLORS.md`](./COLORS.md). Light theme (default) and dark theme ("Game Night Mode") with full CSS variable tokens, implementation guide, system preference detection, and toggle instructions.
- [ ] **Font preferences** — any specific fonts, or use system/web-safe fonts to keep it dependency-free?
- [ ] **Tone of voice** — casual and fun? Competitive and hype? Tongue-in-cheek? This will guide all the copy above.
