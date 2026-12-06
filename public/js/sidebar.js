/**
 * sidebar.js: the event date and this year's theme, beside every member page
 * (ISSUE-013, ADR-027; SPEC § Sidebar — Yearly Theme).
 *
 * SPEC DEVIATION: SPEC § Project Structure has no sidebar.js. The sidebar has
 * its own data and states, so it gets its own file rather than more of app.js.
 *
 * WHAT IT SHOWS
 *   The event date (most prominent, at the top), the theme title and the theme
 *   description. The admin edits them in the admin panel (ISSUE-025).
 *     - Wide screens: a column beside the page, with everything showing.
 *     - Phones: a banner above the page with the date and title. A button opens
 *       and closes the description.
 *   CSS alone decides which (styles.css, "Sidebar"). The button only sets the
 *   open state, so turning a phone sideways never leaves anything hidden.
 *
 * WHEN IT'S FETCHED (assumption A9)
 *   Once, when app.js builds the member layout: on page load, or after signing
 *   in. An admin's change shows on everyone's next page load.
 *
 * HOW IT FITS
 *   app.js's showInMemberLayout() puts renderSidebar()'s element in the layout.
 *   Row Level Security lets only members read event_settings (ADR-017).
 *   Signed-out visitors get the date from get_public_event_info() instead
 *   (landing.js).
 */

import { createElement as create, formatEventDate } from './util.js';

/** What the sidebar says when there's no theme to show. */
export const SIDEBAR_TEXT = Object.freeze({
  loading: 'Loading this year’s event…',
  empty: 'The date and theme haven’t been announced yet.',
  error: 'Couldn’t load the date and theme. Reload the page to try again.',
});

const TOGGLE_LABEL = 'About this year’s theme';
const DESCRIPTION_ID = 'sidebar-description';

/**
 * The sidebar's id. There's one on every member page. The Theme panel
 * (admin-theme.js, ISSUE-025) finds it by this to redraw it after a save.
 */
export const SIDEBAR_ID = 'sidebar';

/**
 * The current event: the event_settings row with the highest year (ADR-008).
 *
 * @param {object} client  The Supabase client, signed in as a member.
 * @returns {Promise<{event_date: string, theme_title: string, theme_desc: string}|null>}
 *   null before any event has been set up.
 * @throws The PostgREST error, if the query failed.
 */
async function loadEventSettings(client) {
  const { data, error } = await client
    .from('event_settings')
    .select('event_date,theme_title,theme_desc')
    .order('year', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    throw error;
  }
  return data;
}

/**
 * Renders the sidebar. It says it's loading, then fills itself in when the
 * settings arrive. It never throws: a failure is logged and shown as text.
 *
 * @param {{doc: Document, client: object}} context
 * @returns {HTMLElement}  The <aside>.
 */
export function renderSidebar({ doc, client }) {
  const sidebar = create(
    doc,
    'aside',
    { class: 'sidebar', id: SIDEBAR_ID, 'aria-label': "This year's event", 'aria-busy': 'true' },
    statusLine(doc, SIDEBAR_TEXT.loading)
  );
  fillIn(sidebar, doc, client);
  return sidebar;
}

async function fillIn(sidebar, doc, client) {
  let content;
  try {
    const settings = await loadEventSettings(client);
    content = settings ? eventContent(doc, settings) : [statusLine(doc, SIDEBAR_TEXT.empty)];
  } catch (error) {
    console.error("Sidebar: couldn't show the event date and theme.", error);
    content = [statusLine(doc, SIDEBAR_TEXT.error)];
  }
  sidebar.replaceChildren(...content);
  sidebar.removeAttribute('aria-busy');
}

function statusLine(doc, text) {
  return create(doc, 'p', { class: 'sidebar-status' }, text);
}

/** The date, the title and, if there is one, the description with its toggle. */
function eventContent(doc, { event_date: eventDate, theme_title: title, theme_desc: description }) {
  const content = [
    // formatEventDate, never new Date(): the same day in every time zone (ADR-022).
    create(doc, 'p', { class: 'sidebar-date' }, create(doc, 'time', { datetime: eventDate }, formatEventDate(eventDate))),
    create(doc, 'h2', { class: 'sidebar-title' }, title),
  ];
  // The database allows an empty description (001_schema.sql).
  if (description.trim() !== '') {
    content.push(...descriptionWithToggle(doc, description));
  }
  return content;
}

function descriptionWithToggle(doc, text) {
  const button = create(
    doc,
    'button',
    { type: 'button', class: 'sidebar-toggle', 'aria-expanded': 'false', 'aria-controls': DESCRIPTION_ID },
    TOGGLE_LABEL
  );
  button.addEventListener('click', () => {
    // styles.css hides the description after a button that isn't expanded, on narrow screens only.
    button.setAttribute('aria-expanded', String(button.getAttribute('aria-expanded') !== 'true'));
  });
  return [button, create(doc, 'p', { class: 'sidebar-description', id: DESCRIPTION_ID }, text)];
}
