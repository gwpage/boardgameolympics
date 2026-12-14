/**
 * landing.js: the public landing page, shown to logged-out visitors on every
 * route (ISSUE-010, ADR-024; SPEC § Logged-Out View).
 *
 * SPEC DEVIATION: SPEC § Project Structure has no landing.js; the landing page
 * would otherwise sit in app.js. It has its own copy, date loading and login
 * button, so it gets its own file, as the spec allows.
 *
 * WHAT IT SHOWS
 *   The logo, event name, event date, location, description, and a
 *   "Log in or register" button that opens the login options (auth.js,
 *   ISSUE-011). Nothing else: no feed, no messages, no member data.
 *   After a failed sign-in (an expired magic link, say), the options start
 *   open with the reason, so the visitor can try again straight away.
 *   A visitor who came from an invite link (ISSUE-012) finds them open too,
 *   with a line saying they've been invited.
 *
 * THE DATE
 *   Signed-out visitors can't read any table. The one thing they can call is
 *   get_public_event_info() (ADR-016), which returns the current year and its
 *   date, or no row before any event exists. That is the page's only query.
 *   No row, no date, or a failed call all show "Date TBA".
 *
 * THE COPY (CONTENT_CHECKLIST.md § Copy — Landing Page)
 *   LANDING_COPY holds the text, delivered by the Boss on 2026-12-12
 *   (ISSUE-040). There is no tagline: the Boss chose none.
 *   - The page and this file are public, so keep private details (a street
 *     address, a phone number) out of it.
 *   - The location also fills in the event reminder email (admin-emails.js).
 *   - An entry with `placeholder: true` shows in square brackets
 *     ("[Placeholder: …]") and carries data-placeholder, so new copy that
 *     isn't written yet can't slip into production unnoticed (ADR-024).
 *     tests/js/test_040_content.js fails while any entry is still one.
 *
 * HOW IT FITS
 *   app.js's VIEWS table calls renderLanding() with the view context
 *   ({ doc, client, callbackError, inviteToken, baseUrl, … }). The header, logo link and theme toggle are static in
 *   index.html, not here. The meta and Open Graph tags are in index.html too,
 *   because link previews and search engines don't run JavaScript.
 */

import { createElement as create, formatEventDate } from './util.js';
import { VIEW } from './router.js';
import { renderLoginOptions, siteBaseUrl } from './auth.js';

/** Shown when there's no event date to show. */
export const DATE_TBA = 'Date TBA';

/** Shown while get_public_event_info() is on its way. */
const DATE_LOADING = 'Checking the date…';

/** The landing logo: a 960 px wide copy of logo.png (2.4 MB), about 300 KB. Relative to index.html. */
export const LANDING_LOGO_PATH = 'assets/images/logo-landing.png';
const LANDING_LOGO_WIDTH = 960;
const LANDING_LOGO_HEIGHT = 640;

/** The only call this page makes (ADR-016). */
const PUBLIC_EVENT_INFO_RPC = 'get_public_event_info';

/** id of the login options panel the button opens. */
const LOGIN_OPTIONS_ID = 'login-options';

/** Shown above the login options to a visitor with an invite token (ISSUE-012). */
export const INVITED_NOTE = "You've been invited! Sign in below to accept, and you'll be asked a couple of questions to finish joining.";

/**
 * The landing page's words. See THE COPY in the header.
 * eventName is the site name used everywhere (app.js's SITE_NAME); the Boss
 * confirmed it, without the year.
 */
export const LANDING_COPY = deepFreeze({
  eventName: { text: 'Board Game Olympics', placeholder: false },
  location: { text: "Wiley and Kim's house in Auburn", placeholder: false },
  description: {
    text: 'The Board Game Olympics is a 10-hour board gaming party. Participants will be scored based on their prowess across a variety of games, and awards will be given to the overall points winner as well as for best costume. Alcoholic beverages will be available, so all participants must be 21 or older.',
    placeholder: false,
  },
});

/**
 * Fetches the event date for signed-out visitors.
 *
 * @param {object} client  The Supabase client (signed in or not).
 * @returns {Promise<{date: string|null, text: string}>}
 *   `date` is the YYYY-MM-DD from the database, or null; `text` is
 *   "Saturday, February 15, 2025", or "Date TBA". Never rejects: failures are
 *   logged and come back as TBA.
 */
export async function loadPublicEventDate(client) {
  const tba = { date: null, text: DATE_TBA };
  try {
    const { data, error } = await client.rpc(PUBLIC_EVENT_INFO_RPC).maybeSingle();
    if (error) {
      console.warn("Landing: couldn't load the event date, so showing \"Date TBA\".", error);
      return tba;
    }
    if (!data?.event_date) {
      return tba; // No event set up yet.
    }
    // formatEventDate builds the date in UTC, so it's the same day in every time zone (ADR-022).
    return { date: data.event_date, text: formatEventDate(data.event_date) };
  } catch (error) {
    // A malformed date or a bug: the date can't be trusted, so don't show one.
    console.error('Landing: the event date could not be shown, so showing "Date TBA".', error);
    return tba;
  }
}

/**
 * Renders the landing page. The date starts as "Checking the date…" and is
 * filled in when get_public_event_info() answers.
 *
 * @param {object} context  From app.js's view context.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client.
 * @param {object|null} [context.callbackError]  A failed sign-in from the URL: opens the login options with the reason.
 * @param {string|null} [context.inviteToken]  The invite token, carried through sign-in. Opens the login options with a note.
 * @param {string} [context.baseUrl]  Where sign-ins come back to (default: this page).
 * @param {object} [context.copy]  The words, shaped like LANDING_COPY. Tests pass their own; the default is the real page.
 * @returns {HTMLElement}  A <section data-view="landing">.
 */
export function renderLanding({
  doc,
  client,
  callbackError = null,
  inviteToken = null,
  baseUrl = siteBaseUrl(globalThis.location.href),
  copy = LANDING_COPY,
}) {
  const dateLine = create(doc, 'p', { class: 'landing-date', 'aria-busy': 'true' }, DATE_LOADING);
  loadPublicEventDate(client).then(({ date, text }) => {
    dateLine.replaceChildren(date ? create(doc, 'time', { datetime: date }, text) : text);
    dateLine.removeAttribute('aria-busy');
  });

  return create(
    doc,
    'section',
    { class: 'landing', 'data-view': VIEW.LANDING, 'aria-labelledby': 'landing-title' },
    create(doc, 'img', {
      class: 'landing-logo',
      src: LANDING_LOGO_PATH,
      // The heading right below says the name, so the picture needs no words of its own.
      alt: '',
      width: LANDING_LOGO_WIDTH,
      height: LANDING_LOGO_HEIGHT,
    }),
    // tabindex="-1": app.js moves focus to a view's heading after navigation.
    copyElement(doc, copy, 'h1', 'eventName', { id: 'landing-title', class: 'landing-title', tabindex: '-1' }),
    dateLine,
    copyElement(doc, copy, 'p', 'location', { class: 'landing-location' }),
    copyElement(doc, copy, 'p', 'description', { class: 'landing-description' }),
    renderLogin(doc, { client, callbackError, inviteToken, baseUrl })
  );
}

/** An element holding one entry of `copy` (LANDING_COPY's shape), marked as a placeholder while it is one. */
function copyElement(doc, copy, tag, name, attributes) {
  const { text, placeholder } = copy[name];
  return create(
    doc,
    tag,
    { ...attributes, 'data-copy': name, 'data-placeholder': placeholder },
    placeholder ? `[Placeholder: ${text}]` : text
  );
}

/**
 * The "Log in or register" button and the panel it opens: a disclosure, so
 * the options appear right below it and the button says whether they're open.
 * It starts open when there's a failed sign-in to explain, or an invitation
 * to accept.
 */
function renderLogin(doc, { client, callbackError, inviteToken, baseUrl }) {
  const startOpen = Boolean(callbackError || inviteToken);
  const panel = [renderLoginOptions({ doc, client, inviteToken, baseUrl, callbackError })];
  if (inviteToken) {
    panel.unshift(create(doc, 'p', { class: 'landing-invited' }, INVITED_NOTE));
  }
  const options = create(doc, 'div', { id: LOGIN_OPTIONS_ID, class: 'login-options', hidden: !startOpen }, ...panel);
  const button = create(
    doc,
    'button',
    { type: 'button', class: 'landing-login-button', 'aria-expanded': String(startOpen), 'aria-controls': LOGIN_OPTIONS_ID },
    'Log in or register'
  );
  button.addEventListener('click', () => {
    const opening = options.hidden;
    options.hidden = !opening;
    button.setAttribute('aria-expanded', String(opening));
  });
  return create(doc, 'div', { class: 'landing-login' }, button, options);
}

/** Object.freeze, all the way down, so the copy can't be changed at run time by mistake. */
function deepFreeze(object) {
  for (const value of Object.values(object)) {
    if (value && typeof value === 'object') {
      deepFreeze(value);
    }
  }
  return Object.freeze(object);
}
