/**
 * admin.js: the admin panel at #/admin (ISSUE-020, ADR-034; SPEC § Admin
 * Panel). This file is the shell; ISSUE-021 to ISSUE-028 fill in the panels.
 *
 * WHAT IT SHOWS
 *   The heading "Admin", a row of links to the seven panels, and the one panel
 *   the address names, as a card headed with the panel's name:
 *     #/admin/invitations  invite links, email invitations, the list, and
 *                          non-responders (ISSUE-021, ISSUE-023)
 *     #/admin/users        list, edit, register on someone's behalf, remove (ISSUE-024)
 *     #/admin/flags        download every guest's flag as one ZIP file (ISSUE-037)
 *     #/admin/theme        event date, theme title and description (ISSUE-025)
 *     #/admin/emails       RSVP follow-up and event reminder (ISSUE-027)
 *     #/admin/messages     delete any message (ISSUE-026)
 *     #/admin/new-year     archive this year and start the next (ISSUE-028)
 *   #/admin on its own opens the first panel, Invitations.
 *
 * HOW PANELS ARE SWITCHED
 *   Each panel link is an ordinary link to the panel's address. Following it
 *   changes the hash, app.js redraws the admin view for the new route
 *   (router.js passes the part after #/admin as route.subpath), and focus
 *   moves to the "Admin" heading, as for any page change. Only the open panel
 *   is drawn, so a panel loads its data when it's opened, not before. Anything
 *   left on the page, such as a half-filled form, goes when the admin
 *   switches panels, as it does when they leave any page.
 *   An address naming no panel (#/admin/settings) shows "No such admin
 *   section" and leaves the address alone. Views can't change the address;
 *   app.js and router.js own it.
 *
 * TAKING OVER A PANEL (ISSUE-021 to ISSUE-028)
 *   Write the panel's render function and put it in ADMIN_PANELS, in place of
 *   that panel's placeholderPanel(…). It gets app.js's view context ({ doc,
 *   client, account, route, retry, onLeave, logOut }) plus `subpath`: what
 *   follows the panel's key in the address, so #/admin/users/42 gives
 *   ['42']. It returns one element: the panel's content. The shell supplies
 *   the card and the panel's <h2>, so start below that heading. Use onLeave
 *   to stop anything that would outlive the panel, and createElement from
 *   util.js for anything built from data. If the function throws, the panel
 *   says it couldn't be shown and the error is logged; the other panels stay
 *   usable. Failures after it returns (a failed query) are the panel's to show.
 *
 * SECURITY
 *   Only the admin reaches this page: router.js sends everyone else to #/,
 *   and only the admin gets the Admin link. That is convenience only, to
 *   spare members a page they can't use. Anyone can change their own browser
 *   to show it. What protects the data is in the database: Row Level
 *   Security, column grants and the admin-only functions (ISSUE-003,
 *   ADR-015, ADR-017), which check the caller's role on every request. A
 *   panel must never rely on being hidden. Every write it makes has to be
 *   refused by the database for a non-admin.
 *
 * HOW IT FITS
 *   app.js's VIEWS table calls renderAdmin() with the view context. The shell
 *   itself makes no database calls. Email goes through email.js (ISSUE-022).
 */

import { createElement as create } from './util.js';
import { VIEW } from './router.js';
import { renderThemePanel } from './admin-theme.js';
import { renderFlagsPanel } from './admin-flags.js';
import { renderEmailsPanel } from './admin-emails.js';
import { renderInvitationsPanel } from './admin-invitations.js';
import { renderModerationPanel } from './admin-messages.js';
import { renderUsersPanel } from './admin-users.js';

/** The admin page's address; a panel's is this plus "/<key>". Matches router.js's ROUTES. */
const ADMIN_HASH = '#/admin';

/** Names the row of panel links for screen readers ("Admin sections, navigation"). */
export const ADMIN_NAV_LABEL = 'Admin sections';

/** id of the open panel's heading, which names the panel's region. One panel shows at a time. */
const PANEL_HEADING_ID = 'admin-panel-heading';

/** What the page says when it can't show a panel. */
export const ADMIN_MESSAGE = Object.freeze({
  UNKNOWN_PANEL_HEADING: 'No such admin section',
  UNKNOWN_PANEL: "That admin section doesn't exist. Choose one from the list above.",
  PANEL_FAILED: "Something went wrong and this section couldn't be shown. Reload the page to try again; if it keeps happening, the browser console says what failed.",
});

/**
 * A panel's content until its issue lands: "[Placeholder: …, built in
 * ISSUE-…]", like app.js's placeholder views.
 */
function placeholderPanel(what, issue) {
  return ({ doc }) => create(doc, 'p', { class: 'placeholder' }, `[Placeholder: ${what}, built in ${issue}]`);
}

/**
 * The panels, in the order their links appear. The first is the one #/admin
 * opens. `key` is the panel's part of the address (lowercase, "-" between
 * words); `label` is its link text and heading. See TAKING OVER A PANEL in
 * the header.
 */
export const ADMIN_PANELS = Object.freeze(
  [
    {
      key: 'invitations',
      label: 'Invitations',
      // admin-invitations.js (ISSUE-021). ISSUE-023 adds email invitations inside it.
      render: renderInvitationsPanel,
    },
    {
      key: 'users',
      label: 'Users',
      render: renderUsersPanel,
    },
    {
      key: 'flags',
      label: 'Flags',
      // admin-flags.js (ISSUE-037): every guest's flag in one ZIP file.
      render: renderFlagsPanel,
    },
    {
      key: 'theme',
      label: 'Theme',
      render: renderThemePanel,
    },
    {
      key: 'emails',
      label: 'Emails',
      render: renderEmailsPanel,
    },
    {
      key: 'messages',
      label: 'Messages',
      // admin-messages.js (ISSUE-026). The board also has Delete on each message, for the admin.
      render: renderModerationPanel,
    },
    {
      key: 'new-year',
      label: 'New Year',
      render: placeholderPanel('archiving this year and starting the next', 'ISSUE-028'),
    },
  ].map((panel) => Object.freeze(panel))
);

/** The panel #/admin opens. */
export const DEFAULT_ADMIN_PANEL = ADMIN_PANELS[0].key;

/**
 * A panel's address.
 *
 * @param {string} key  One of ADMIN_PANELS' keys.
 * @returns {string}  e.g. "#/admin/users".
 */
export function adminPanelHash(key) {
  return `${ADMIN_HASH}/${key}`;
}

/**
 * Which panel an address opens.
 *
 * @param {string[]} subpath  route.subpath: what follows #/admin, e.g. ['users', '42'].
 * @param {readonly object[]} [panels]  The panels to choose from (default: ADMIN_PANELS).
 * @returns {{panel: object|null, rest: string[]}}
 *   `panel` is the first panel when nothing is named, or null for a name no
 *   panel has (the match is exact). `rest` is what follows the panel's key,
 *   for the panel to use.
 */
export function selectAdminPanel(subpath, panels = ADMIN_PANELS) {
  if (subpath.length === 0) {
    return { panel: panels[0] ?? null, rest: [] };
  }
  const [key, ...rest] = subpath;
  return { panel: panels.find((candidate) => candidate.key === key) ?? null, rest };
}

/**
 * Draws the admin page for the route in `context`.
 *
 * @param {object} context  app.js's view context: { doc, client, account, route, retry, onLeave, logOut, … }.
 * @param {object} [options]
 * @param {readonly object[]} [options.panels]  The panels (default: ADMIN_PANELS). Tests pass their own.
 * @returns {HTMLElement}  A <section data-view="admin">.
 */
export function renderAdmin(context, { panels = ADMIN_PANELS } = {}) {
  const { doc, route } = context;
  const { panel, rest } = selectAdminPanel(route?.subpath ?? [], panels);
  return create(
    doc,
    'section',
    { class: 'page admin', 'data-view': VIEW.ADMIN },
    // tabindex="-1": app.js moves focus to a page's heading after navigation.
    create(doc, 'h1', { tabindex: '-1' }, 'Admin'),
    renderPanelLinks(doc, panels, panel),
    panel ? renderPanel(context, panel, rest) : renderUnknownPanel(doc)
  );
}

/** The row of links to the panels, with the open one marked. */
function renderPanelLinks(doc, panels, openPanel) {
  const items = panels.map((panel) =>
    create(
      doc,
      'li',
      {},
      create(doc, 'a', { href: adminPanelHash(panel.key), 'aria-current': panel === openPanel ? 'page' : null }, panel.label)
    )
  );
  return create(doc, 'nav', { class: 'admin-nav', 'aria-label': ADMIN_NAV_LABEL }, create(doc, 'ul', { class: 'admin-nav-list' }, ...items));
}

/** The card around a panel's content: a region named by the panel's heading. */
function panelCard(doc, heading, attributes, ...content) {
  return create(
    doc,
    'section',
    { class: 'admin-panel', 'aria-labelledby': PANEL_HEADING_ID, ...attributes },
    create(doc, 'h2', { id: PANEL_HEADING_ID }, heading),
    ...content
  );
}

/**
 * The open panel. A panel that throws while drawing is a bug in that panel;
 * catching it here keeps the links to the other panels working.
 */
function renderPanel(context, panel, rest) {
  let content;
  try {
    content = panel.render({ ...context, subpath: rest });
  } catch (error) {
    console.error(`Admin: the ${panel.label} section couldn't be drawn.`, error);
    content = create(context.doc, 'p', { class: 'admin-panel-error', role: 'alert' }, ADMIN_MESSAGE.PANEL_FAILED);
  }
  return panelCard(context.doc, panel.label, { 'data-admin-panel': panel.key }, content);
}

/**
 * An address naming no panel: an old bookmark, or a typo. Doesn't repeat the
 * name, which came from the address bar.
 */
function renderUnknownPanel(doc) {
  return panelCard(doc, ADMIN_MESSAGE.UNKNOWN_PANEL_HEADING, {}, create(doc, 'p', {}, ADMIN_MESSAGE.UNKNOWN_PANEL));
}
