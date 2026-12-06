/**
 * admin-users.js: the admin panel's Users section at #/admin/users
 * (ISSUE-024, ADR-040; SPEC § User Management, § RSVP Flow).
 *
 * FILE LAYOUT: one file per admin panel (SPEC § Project Structure, ADR-041).
 * admin.js is the admin page's shell (ADR-034) and imports this panel's
 * render function into its ADMIN_PANELS entry.
 *
 * THREE VIEWS, BY ADDRESS (admin.js passes what follows #/admin/users as subpath)
 *   #/admin/users        Everyone, in a table: flag, name, email, country,
 *                        RSVP, role, status and when they registered. A
 *                        search box (name or email) and an RSVP filter
 *                        narrow it as the admin types. Each name links to
 *                        that person's page.
 *   #/admin/users/new    "Register someone" on their behalf: name and email
 *                        required, RSVP and country optional. Afterwards the
 *                        new person's page opens, where their flag can be
 *                        added: a flag's storage path needs their users.id,
 *                        which only exists once they do (ISSUE-015's notes).
 *   #/admin/users/<id>   One person: their details, their flag (flags.js's
 *                        picker, worded for "their flag"), a form for name,
 *                        RSVP and country, and Remove or Bring back.
 *   Every change of address redraws the whole admin page (app.js), so each
 *   view loads what it shows fresh. After registering someone, the panel
 *   swaps in their page itself and puts its address in the bar with
 *   history.replaceState, so the "registered" confirmation isn't lost to a
 *   redraw, and Back goes to the list rather than to an empty form.
 *
 * WHERE THE DATA COMES FROM, AND WHERE IT GOES
 *   Reading: admin_list_users() (002_rls.sql), the admin's only way to see
 *     email addresses and removed people, with USERS_COLUMNS picked through
 *     PostgREST, and filtered to one id for a person's page.
 *   Editing name, RSVP and country: a plain UPDATE of users, which 002_rls.sql
 *     allows the admin on anyone's row. It sends only what changed (profile.js's
 *     buildProfileUpdate), asks for the row back, and treats no row as a
 *     failure: Row Level Security turns a refused update into one that
 *     matches nothing. The flag picker saves flag_url by itself.
 *   Registering, removing and bringing back: admin_create_user(),
 *     admin_deactivate_user() and admin_reactivate_user() (007_admin_users.sql),
 *     because the column grants close inserts and activation to the API.
 *
 * RULES (ADR-040)
 *   * RSVP: as on the profile page (ADR-032), the form offers "Coming" and
 *     "Not coming". Someone who hasn't answered shows neither, and saving
 *     other changes keeps "no answer"; once answered, there's no going back
 *     to it ("maybes don't get seats").
 *   * Remove asks first (the browser's confirm(), naming the person) and
 *     says what happens: they lose access at once, their messages stay, their
 *     invitation is freed. Bring back asks nothing: it loses nothing.
 *   * The admin can't remove themselves: their own page has no Remove
 *     button, and the database refuses it anyway.
 *   * No role changes and no email changes (not in SPEC).
 *
 * SECURITY
 *   Only the admin reaches this panel (router.js), but that's convenience.
 *   The database decides: admin_list_users() and the three functions check
 *   for an active admin themselves, and column grants plus RLS limit the
 *   plain UPDATE. Names, emails and countries go into the page as text,
 *   never as HTML (util.js's createElement), and flag pictures only through
 *   avatarUrl(), which refuses anything but https://.
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS entry for `users` calls renderUsersPanel() with
 *   app.js's view context plus the subpath. The shell draws the card and its
 *   "Users" heading (h2); the views here use h3 and h4.
 */

import { avatarUrl, createElement as create } from './util.js';
import { FLAG_TEXT, renderFlagUpload } from './flags.js';
import { buildProfileUpdate, validateProfile } from './profile.js';
import { MAX_NAME_LENGTH, REGISTRATION_MESSAGE, fieldError, showFieldErrors, validateCountry, validateName } from './registration.js';

/* ------------------------------------------------------------------------- */
/* Constants                                                                 */
/* ------------------------------------------------------------------------- */

const LIST_USERS_RPC = 'admin_list_users';
const CREATE_USER_RPC = 'admin_create_user';
const DEACTIVATE_USER_RPC = 'admin_deactivate_user';
const REACTIVATE_USER_RPC = 'admin_reactivate_user';
const USERS_TABLE = 'users';

/** What the panel reads from admin_list_users(). */
export const USERS_COLUMNS = 'id,name,email,country,flag_url,rsvp,role,is_active,deactivated_at,registered_at,auth_user_id';

/** What a saved edit asks back: the columns the form and the flag picker change. */
const SAVED_COLUMNS = 'id,name,country,flag_url,rsvp';

/** The longest address the database allows, and its shape (users_email_format, 001_schema.sql). */
export const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;

/** Postgres's unique_violation: the address is taken (users_email_lower_key). */
const UNIQUE_VIOLATION = '23505';

/** The addresses of the three views. */
const USERS_HASH = '#/admin/users';
const NEW_USER_SEGMENT = 'new';
const personHash = (id) => `${USERS_HASH}/${id}`;

/** users.id is a uuid; anything else in the address is no one, and isn't sent. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The RSVP filter's value for "everyone". */
export const RSVP_FILTER_ALL = 'all';

/** users.rsvp before someone answers. */
const RSVP_NO_RESPONSE = 'no_response';

/** How each users.rsvp value reads in the table and the filter. */
const RSVP_LABEL = Object.freeze({ attending: 'Coming', not_attending: 'Not coming', [RSVP_NO_RESPONSE]: 'No answer' });
const RSVP_VALUES = new Set(Object.keys(RSVP_LABEL));

/** The RSVP filter's choices, in order. */
const RSVP_FILTERS = Object.freeze([
  Object.freeze({ value: RSVP_FILTER_ALL, label: 'Everyone' }),
  ...Object.entries(RSVP_LABEL).map(([value, label]) => Object.freeze({ value, label })),
]);

/** The two answers the forms offer (ADR-032: no going back to "no answer"). */
const RSVP_CHOICES = Object.freeze([
  Object.freeze({ value: 'attending', label: 'Coming' }),
  Object.freeze({ value: 'not_attending', label: 'Not coming' }),
]);

/** How each users.role reads. */
const ROLE_LABEL = Object.freeze({ admin: 'Admin', user: 'Guest' });

/** The table's column headings, in order. */
const TABLE_HEADINGS = Object.freeze(['Flag', 'Name', 'Email', 'Country', 'Coming?', 'Role', 'Status', 'Registered']);

/** Size of the flags in the table, in CSS pixels. */
const TABLE_FLAG_PX = 32;

/** Dates as the rest of the site writes them, e.g. "Jan 20, 2026". */
const DATE_FORMAT = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

const TONE = Object.freeze({ SUCCESS: 'success', ERROR: 'error', INFO: 'info' });

/** The panel's words. */
export const USERS_TEXT = Object.freeze({
  // The list
  LOADING: 'Loading the guest list…',
  LOAD_FAILED: "Couldn't load the guest list. Check your internet connection, then try again.",
  REGISTER_LINK: 'Register someone',
  SEARCH_LABEL: 'Search by name or email',
  RSVP_FILTER_LABEL: 'Coming?',
  SHOWING: (shown, total) => `Showing ${shown} of ${total} ${total === 1 ? 'person' : 'people'}.`,
  NO_MATCH: 'No one matches. Clear the search, or choose "Everyone".',
  TABLE_LABEL: 'Everyone on the guest list',
  NONE: '—',
  NOT_YET: 'Not yet',
  ACTIVE: 'Active',
  REMOVED: 'Removed',
  // A person's page
  BACK: 'Back to everyone',
  LOADING_PERSON: 'Loading…',
  LOAD_PERSON_FAILED: "Couldn't load this person. Check your internet connection, then try again.",
  NOT_FOUND: "There's no one on the guest list at this address. Go back to everyone and choose someone from the list.",
  NOT_SIGNED_IN: "Not yet. Their profile links the first time they sign in with this address.",
  NOT_REGISTERED: "Not yet: they signed in but haven't sent the registration form.",
  RSVP_UNANSWERED: "They haven't said yet.",
  RSVP_ANSWERED: "Yes or no: once someone has answered, there's no going back to no answer.",
  SAVED: 'Saved.',
  SAVED_WITH_CLAIM: 'Saved. Their new country is on the activity feed.',
  NO_CHANGES: 'Nothing to save: no changes.',
  SAVE_FAILED: "Couldn't save the changes. Check your internet connection, then try again.",
  ACCESS_HEADING: 'Access',
  REMOVE_INTRO:
    'Removing someone takes away their access straight away. Their messages and meeples stay, shown as by a former member, and their invitation is freed. You can bring them back later.',
  REMOVE_BUTTON: (name) => `Remove ${name}`,
  REMOVE_CONFIRM: (name) =>
    `Remove ${name} from the guest list? They lose access straight away. Their messages stay on the board. You can bring them back later.`,
  REMOVING: 'Removing…',
  REMOVE_FAILED: "Couldn't remove them. Check your internet connection, then try again. If it keeps failing, reload the page.",
  REMOVED_DONE: "Removed. They can't sign in or see anything now.",
  REMOVED_NOTE: (date) => `Removed on ${date}. They can't sign in or see anything until you bring them back.`,
  REACTIVATE_BUTTON: (name) => `Bring ${name} back`,
  REACTIVATING: 'Bringing back…',
  REACTIVATE_FAILED: "Couldn't bring them back. Check your internet connection, then try again. If it keeps failing, reload the page.",
  REACTIVATED: 'Back on the guest list. They can sign in again.',
  SELF: "This is you. You can't remove yourself.",
  // Register someone
  CREATE_HEADING: 'Register someone',
  CREATE_INTRO:
    "For someone who can't sign up themselves. They don't need an invitation: when they sign in with this address, they go straight in.",
  NAME_REQUIRED: 'Enter their name.',
  NAME_TOO_LONG: `Their name can be at most ${MAX_NAME_LENGTH} characters.`,
  EMAIL_REQUIRED: 'Enter their email address.',
  EMAIL_INVALID: "That doesn't look like an email address. It needs an @ and no spaces.",
  EMAIL_TOO_LONG: `The email address can be at most ${MAX_EMAIL_LENGTH} characters.`,
  EMAIL_TAKEN:
    'Someone on the guest list already has this address. If they were removed, open their page from the list and bring them back instead.',
  RSVP_INVALID: 'Choose Coming, Not coming, or neither.',
  CREATE_FAILED: "Couldn't register them. Check your internet connection, then try again.",
  CREATED: (name) => `${name} is on the guest list. Add their flag below if you have one.`,
});

/**
 * flags.js's words, for someone else's flag. The hint keeps flags.js's
 * limits, whatever they are (ISSUE-036 dropped the pixel limit there, and
 * this followed with no change), and swaps only its opening; the tests
 * check that the swap still happens.
 */
const OWN_FLAG_HINT_OPENING = 'Your flag is your picture';
const THEIR_FLAG_TEXT = Object.freeze({
  HINT: FLAG_TEXT.HINT.replace(OWN_FLAG_HINT_OPENING, 'Their flag is their picture'),
  ALT_FLAG: 'Their flag',
  UPLOADING: 'Uploading their flag…',
  REMOVING: 'Removing their flag…',
  REMOVED: 'Flag removed. They have the default picture now.',
  UPLOAD_FAILED: "Couldn't upload their flag. Check your internet connection, then try again.",
  SAVE_FAILED: "Couldn't save their new flag. Check your internet connection, then try again.",
  REMOVE_FAILED: "Couldn't remove their flag. Check your internet connection, then try again.",
});

/** The shared name rule speaks to "you"; here the admin is entering someone else. */
const THEIR_NAME_ERROR = Object.freeze({
  [REGISTRATION_MESSAGE.NAME_REQUIRED]: USERS_TEXT.NAME_REQUIRED,
  [REGISTRATION_MESSAGE.NAME_TOO_LONG]: USERS_TEXT.NAME_TOO_LONG,
});

/** ids inside the panel. Only one view is ever on the page. */
const ID = Object.freeze({
  SEARCH: 'admin-users-search',
  RSVP_FILTER: 'admin-users-rsvp-filter',
  NAME: 'admin-user-name',
  NAME_HINT: 'admin-user-name-hint',
  NAME_ERROR: 'admin-user-name-error',
  EMAIL: 'admin-user-email',
  EMAIL_HINT: 'admin-user-email-hint',
  EMAIL_ERROR: 'admin-user-email-error',
  RSVP_HINT: 'admin-user-rsvp-hint',
  RSVP_ERROR: 'admin-user-rsvp-error',
  COUNTRY: 'admin-user-country',
  COUNTRY_HINT: 'admin-user-country-hint',
  COUNTRY_ERROR: 'admin-user-country-error',
});

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

/** A timestamp from the database as a date, e.g. "Jan 20, 2026", in the viewer's zone. */
function formatDate(timestamp) {
  return DATE_FORMAT.format(new Date(timestamp));
}

/**
 * Checks "register someone" before anything is sent. The database checks
 * the same rules again (007_admin_users.sql, 001_schema.sql).
 *
 * @param {{name?: *, email?: *, country?: *, rsvp?: *}} fields  What the admin entered.
 * @returns {{ok: true, value: {name: string, email: string, country: string|null, rsvp: string}}
 *   |{ok: false, errors: {name?: string, email?: string, country?: string, rsvp?: string}}}
 *   Trimmed values (a blank country is null; no RSVP is "no_response"), or a message per field to fix.
 */
export function validateNewUser({ name, email, country, rsvp } = {}) {
  const errors = {};

  const cleanName = validateName(name);
  if (cleanName.error) {
    errors.name = THEIR_NAME_ERROR[cleanName.error] ?? cleanName.error;
  }

  const cleanEmail = typeof email === 'string' ? email.trim() : '';
  if (cleanEmail === '') {
    errors.email = USERS_TEXT.EMAIL_REQUIRED;
  } else if (!EMAIL_PATTERN.test(cleanEmail)) {
    errors.email = USERS_TEXT.EMAIL_INVALID;
  } else if ([...cleanEmail].length > MAX_EMAIL_LENGTH) {
    errors.email = USERS_TEXT.EMAIL_TOO_LONG;
  }

  const cleanCountry = validateCountry(country);
  if (cleanCountry.error) {
    errors.country = cleanCountry.error;
  }

  const cleanRsvp = rsvp === undefined || rsvp === null || rsvp === '' ? RSVP_NO_RESPONSE : rsvp;
  if (!RSVP_VALUES.has(cleanRsvp)) {
    errors.rsvp = USERS_TEXT.RSVP_INVALID;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: { name: cleanName.value, email: cleanEmail, country: cleanCountry.value, rsvp: cleanRsvp } };
}

/** profile.js's rules for the edit form, with the name messages about "them". */
function validateUserEdit(fields) {
  const checked = validateProfile(fields);
  if (checked.ok || !checked.errors.name) {
    return checked;
  }
  return { ok: false, errors: { ...checked.errors, name: THEIR_NAME_ERROR[checked.errors.name] ?? checked.errors.name } };
}

/**
 * The people the list shows: those with the chosen RSVP whose name or
 * address contains the search, ignoring case and stray spaces. Keeps the
 * order it was given and doesn't change the array.
 *
 * @param {object[]} users  Rows with at least name, email and rsvp.
 * @param {{rsvp?: string, search?: string}} [options]  RSVP_FILTER_ALL or a users.rsvp value; any text.
 * @returns {object[]}
 */
export function filterUsers(users, { rsvp = RSVP_FILTER_ALL, search = '' } = {}) {
  const needle = search.trim().toLocaleLowerCase();
  return users.filter(
    (user) =>
      (rsvp === RSVP_FILTER_ALL || user.rsvp === rsvp) &&
      (needle === '' || user.name.toLocaleLowerCase().includes(needle) || user.email.toLocaleLowerCase().includes(needle))
  );
}

/* ------------------------------------------------------------------------- */
/* Requests                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Everyone, removed people included, sorted by name (admin_list_users()).
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @returns {Promise<object[]>}  Rows with USERS_COLUMNS.
 * @throws The PostgREST error as it came (42501 for anyone but an active admin).
 */
export async function loadUsers(client) {
  const { data, error } = await client.rpc(LIST_USERS_RPC).select(USERS_COLUMNS);
  if (error) {
    throw error;
  }
  return data ?? [];
}

/**
 * One person, removed or not.
 *
 * @param {object} client
 * @param {string} userId  users.id.
 * @returns {Promise<object|null>}  Their row with USERS_COLUMNS, or null if there's no one with that id.
 * @throws The PostgREST error as it came.
 */
export async function loadUser(client, userId) {
  const { data, error } = await client.rpc(LIST_USERS_RPC).select(USERS_COLUMNS).eq('id', userId).maybeSingle();
  if (error) {
    throw error;
  }
  return data ?? null;
}

/**
 * Saves changes to someone's name, RSVP or country.
 *
 * @param {object} client
 * @param {string} userId  users.id.
 * @param {object} update  From buildProfileUpdate(): only what changed.
 * @returns {Promise<object>}  The row as saved, with SAVED_COLUMNS.
 * @throws The PostgREST error as it came, or an Error if no row was updated.
 */
export async function saveUser(client, userId, update) {
  const { data, error } = await client.from(USERS_TABLE).update(update).eq('id', userId).select(SAVED_COLUMNS).maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    // Row Level Security turns a refused update into one that matches no row.
    throw new Error(`Users: the update for user ${userId} changed no row.`);
  }
  return data;
}

/**
 * Registers someone on their behalf.
 *
 * @param {object} client
 * @param {{name: string, email: string, country: string|null, rsvp: string}} value  From validateNewUser().
 * @returns {Promise<string>}  The new users.id.
 * @throws The PostgREST error as it came: 23505 if the address is taken.
 */
export async function createUser(client, { name, email, country, rsvp }) {
  const { data, error } = await client.rpc(CREATE_USER_RPC, { name, email, country, rsvp });
  if (error) {
    throw error;
  }
  if (!data) {
    throw new Error('Users: admin_create_user returned no id.');
  }
  return data;
}

/** Calls admin_deactivate_user or admin_reactivate_user and returns the row it gives back. */
async function setActive(client, rpcName, userId) {
  const { data, error } = await client.rpc(rpcName, { target_user_id: userId });
  if (error) {
    throw error;
  }
  if (!data) {
    throw new Error(`Users: ${rpcName} returned no row for user ${userId}.`);
  }
  return data;
}

/**
 * Removes someone (admin_deactivate_user): see 007_admin_users.sql.
 *
 * @param {object} client
 * @param {string} userId
 * @returns {Promise<object>}  Their row as it is now.
 * @throws The PostgREST error as it came, or an Error if no row came back.
 */
export function deactivateUser(client, userId) {
  return setActive(client, DEACTIVATE_USER_RPC, userId);
}

/**
 * Brings someone back (admin_reactivate_user).
 *
 * @param {object} client
 * @param {string} userId
 * @returns {Promise<object>}  Their row as it is now.
 * @throws The PostgREST error as it came, or an Error if no row came back.
 */
export function reactivateUser(client, userId) {
  return setActive(client, REACTIVATE_USER_RPC, userId);
}

/* ------------------------------------------------------------------------- */
/* The panel                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The Users panel's content for the address it's at (see THREE VIEWS in the header).
 *
 * @param {object} context  admin.js's panel context (app.js's view context plus subpath).
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client, signed in as the admin.
 * @param {{profile: {id: string, name: string}}} context.account  The admin.
 * @param {string[]} [context.subpath]  What follows #/admin/users: [], ['new'] or [id].
 * @param {object} [options]
 * @param {(question: string) => boolean} [options.confirm]  Asks before a removal (default: the browser's confirm()).
 * @param {(hash: string) => void} [options.replaceHash]  Puts an address in the bar without a redraw
 *   (default: history.replaceState).
 * @returns {HTMLElement}  A div.admin-users, for the shell's card.
 */
export function renderUsersPanel(
  { doc, client, account, subpath = [] },
  { confirm = (question) => globalThis.confirm(question), replaceHash = (hash) => doc.defaultView.history.replaceState(null, '', hash) } = {}
) {
  const root = create(doc, 'div', { class: 'admin-users' });
  const show = (view) => root.replaceChildren(view);
  const openPerson = (userId, extra = {}) => show(renderPerson(doc, { client, account, confirm, userId, ...extra }));

  const [segment, ...rest] = subpath;
  if (segment === undefined) {
    show(renderList(doc, { client }));
  } else if (segment === NEW_USER_SEGMENT && rest.length === 0) {
    show(
      renderCreate(doc, {
        client,
        onCreated: (userId, name) => {
          replaceHash(personHash(userId));
          openPerson(userId, { flash: USERS_TEXT.CREATED(name), focusHeading: true });
        },
      })
    );
  } else if (UUID_PATTERN.test(segment) && rest.length === 0) {
    openPerson(segment);
  } else {
    show(renderMissing(doc));
  }
  return root;
}

/** "Back to everyone". */
function backLink(doc) {
  return create(doc, 'a', { href: USERS_HASH, class: 'admin-users-back' }, USERS_TEXT.BACK);
}

/** "Loading…": role="status", so it's read out without interrupting. */
function statusLine(doc, text) {
  return create(doc, 'p', { class: 'admin-users-status', role: 'status' }, text);
}

/** A failed load, with Try again. role="alert": announced as it appears. */
function loadFailed(doc, message, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, 'Try again');
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'admin-users-load-error', role: 'alert' }, create(doc, 'p', {}, message), button);
}

/** No one at this address (an unknown id, or something that isn't one). */
function renderMissing(doc) {
  return create(doc, 'div', {}, backLink(doc), create(doc, 'p', { class: 'admin-user-missing' }, USERS_TEXT.NOT_FOUND));
}

/** Sets a feedback line's text and tone (styles.css colours it by data-tone). */
function setFeedback(element, text = '', tone = null) {
  element.textContent = text;
  if (tone) {
    element.dataset.tone = tone;
  } else {
    delete element.dataset.tone;
  }
}

/* --- The list ------------------------------------------------------------- */

function renderList(doc, { client }) {
  const body = create(doc, 'div', { class: 'admin-users-list' });

  const load = async () => {
    body.replaceChildren(statusLine(doc, USERS_TEXT.LOADING));
    let users;
    try {
      users = await loadUsers(client);
    } catch (error) {
      console.error("Users: couldn't load the guest list.", error);
      body.replaceChildren(loadFailed(doc, USERS_TEXT.LOAD_FAILED, load));
      return;
    }
    body.replaceChildren(renderDirectory(doc, users));
  };
  load();

  return create(
    doc,
    'div',
    {},
    create(doc, 'p', { class: 'admin-users-actions' }, create(doc, 'a', { href: personHash(NEW_USER_SEGMENT), class: 'admin-users-register' }, USERS_TEXT.REGISTER_LINK)),
    body
  );
}

/** The search, the filter, the count and the table, for the loaded list. */
function renderDirectory(doc, users) {
  const search = create(doc, 'input', { id: ID.SEARCH, class: 'login-input', type: 'search', autocomplete: 'off', spellcheck: 'false' });
  const filter = create(
    doc,
    'select',
    { id: ID.RSVP_FILTER, class: 'login-input' },
    ...RSVP_FILTERS.map(({ value, label }) => create(doc, 'option', { value }, label))
  );
  // aria-live, not role="status": "Loading…" is the panel's status line.
  const count = create(doc, 'p', { class: 'admin-users-count', 'aria-live': 'polite' });
  const rows = create(doc, 'tbody');
  const table = create(
    doc,
    'table',
    { class: 'admin-users-table' },
    create(doc, 'thead', {}, create(doc, 'tr', {}, ...TABLE_HEADINGS.map((heading) => create(doc, 'th', { scope: 'col' }, heading)))),
    rows
  );
  // A wide table scrolls sideways on a phone. tabindex and a name let
  // keyboard users focus it and scroll with the arrow keys.
  const wrap = create(doc, 'div', { class: 'admin-users-table-wrap', tabindex: '0', role: 'region', 'aria-label': USERS_TEXT.TABLE_LABEL }, table);
  const empty = create(doc, 'p', { class: 'admin-users-empty', hidden: true }, USERS_TEXT.NO_MATCH);

  const update = () => {
    const shown = filterUsers(users, { rsvp: filter.value, search: search.value });
    rows.replaceChildren(...shown.map((user) => renderRow(doc, user)));
    count.textContent = USERS_TEXT.SHOWING(shown.length, users.length);
    wrap.hidden = shown.length === 0;
    empty.hidden = shown.length > 0;
  };
  search.addEventListener('input', update);
  filter.addEventListener('change', update);
  update();

  return create(
    doc,
    'div',
    {},
    create(
      doc,
      'div',
      { class: 'admin-users-filters', role: 'search' },
      create(doc, 'div', { class: 'registration-field' }, create(doc, 'label', { class: 'login-label', for: ID.SEARCH }, USERS_TEXT.SEARCH_LABEL), search),
      create(doc, 'div', { class: 'registration-field' }, create(doc, 'label', { class: 'login-label', for: ID.RSVP_FILTER }, USERS_TEXT.RSVP_FILTER_LABEL), filter)
    ),
    count,
    wrap,
    empty
  );
}

/** One person's row. The name is a row header and links to their page. */
function renderRow(doc, user) {
  return create(
    doc,
    'tr',
    { 'data-user-id': user.id, 'data-active': String(user.is_active) },
    create(
      doc,
      'td',
      { class: 'admin-users-flag' },
      // alt="": the name in the next cell says who it is.
      create(doc, 'img', { class: 'admin-users-avatar', src: avatarUrl(user.flag_url), alt: '', width: TABLE_FLAG_PX, height: TABLE_FLAG_PX })
    ),
    create(doc, 'th', { scope: 'row' }, create(doc, 'a', { href: personHash(user.id) }, user.name)),
    create(doc, 'td', { class: 'admin-users-email' }, user.email),
    create(doc, 'td', { class: 'admin-users-country' }, user.country ?? USERS_TEXT.NONE),
    create(doc, 'td', {}, RSVP_LABEL[user.rsvp] ?? user.rsvp),
    create(doc, 'td', {}, ROLE_LABEL[user.role] ?? user.role),
    create(doc, 'td', {}, user.is_active ? USERS_TEXT.ACTIVE : USERS_TEXT.REMOVED),
    create(doc, 'td', {}, user.registered_at ? formatDate(user.registered_at) : USERS_TEXT.NOT_YET)
  );
}

/* --- Shared form pieces ----------------------------------------------------- */

/** A labelled text input with its hint and error line. */
function textField(doc, { id, hintId, errorId, label, hint, attributes }) {
  const input = create(doc, 'input', { id, class: 'login-input', 'aria-describedby': hintId, ...attributes });
  const error = fieldError(doc, errorId);
  const wrapper = create(
    doc,
    'div',
    { class: 'registration-field' },
    create(doc, 'label', { class: 'login-label', for: id }, label),
    input,
    create(doc, 'p', { id: hintId, class: 'login-hint' }, hint),
    error
  );
  return { input, error, wrapper };
}

/** "Are they coming?": the two choices, a hint and an error line. */
function rsvpField(doc, legend, hint = '') {
  const radios = RSVP_CHOICES.map(({ value }) => create(doc, 'input', { id: `admin-user-rsvp-${value}`, type: 'radio', name: 'rsvp', value }));
  const hintLine = create(doc, 'p', { id: ID.RSVP_HINT, class: 'login-hint' }, hint);
  const error = fieldError(doc, ID.RSVP_ERROR);
  const fieldset = create(
    doc,
    'fieldset',
    { class: 'registration-rsvp', 'aria-describedby': ID.RSVP_HINT },
    create(doc, 'legend', { class: 'login-label' }, legend),
    hintLine,
    ...RSVP_CHOICES.map(({ label }, index) =>
      create(doc, 'div', { class: 'registration-choice' }, radios[index], create(doc, 'label', { for: radios[index].id }, label))
    ),
    error
  );
  return { radios, hintLine, error, fieldset };
}

/** A submit button's busy state: disabled, with "…" text, while a request is on its way. */
function setButtonBusy(button, busy, label, busyLabel) {
  button.disabled = busy;
  button.textContent = busy ? busyLabel : label;
  if (busy) {
    button.setAttribute('aria-busy', 'true');
  } else {
    button.removeAttribute('aria-busy');
  }
}

/* --- Register someone ------------------------------------------------------- */

const CREATE_LABEL = 'Register';
const CREATE_BUSY_LABEL = 'Registering…';

function renderCreate(doc, { client, onCreated }) {
  const name = textField(doc, {
    id: ID.NAME,
    hintId: ID.NAME_HINT,
    errorId: ID.NAME_ERROR,
    label: 'Name',
    hint: 'How the other guests will see them.',
    attributes: { type: 'text', name: 'name', autocomplete: 'off', required: true },
  });
  const email = textField(doc, {
    id: ID.EMAIL,
    hintId: ID.EMAIL_HINT,
    errorId: ID.EMAIL_ERROR,
    label: 'Email',
    hint: 'The address they will sign in with. Only you can see it.',
    attributes: { type: 'email', name: 'email', autocomplete: 'off', spellcheck: 'false', required: true },
  });
  const rsvp = rsvpField(doc, 'Are they coming? (optional)', "Leave both unticked if they haven't said.");
  const country = textField(doc, {
    id: ID.COUNTRY,
    hintId: ID.COUNTRY_HINT,
    errorId: ID.COUNTRY_ERROR,
    label: 'Country (optional)',
    hint: 'The country they represent: real or made up. It shows on the activity feed.',
    attributes: { type: 'text', name: 'country', autocomplete: 'off' },
  });
  const submit = create(doc, 'button', { type: 'submit', class: 'login-submit' }, CREATE_LABEL);
  const feedback = create(doc, 'p', { class: 'login-feedback admin-user-feedback', role: 'status' });

  const fields = [
    { key: 'name', error: name.error, described: name.input, hintId: ID.NAME_HINT, invalid: [name.input], focus: name.input },
    { key: 'email', error: email.error, described: email.input, hintId: ID.EMAIL_HINT, invalid: [email.input], focus: email.input },
    { key: 'rsvp', error: rsvp.error, described: rsvp.fieldset, hintId: ID.RSVP_HINT, invalid: rsvp.radios, focus: rsvp.radios[0] },
    { key: 'country', error: country.error, described: country.input, hintId: ID.COUNTRY_HINT, invalid: [country.input], focus: country.input },
  ];

  // novalidate: the form checks itself, as the registration form does.
  const form = create(
    doc,
    'form',
    { class: 'registration-form admin-user-form', novalidate: true },
    name.wrapper,
    email.wrapper,
    rsvp.fieldset,
    country.wrapper,
    submit,
    feedback
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (submit.disabled) {
      return; // Already registering.
    }
    const checked = validateNewUser({
      name: name.input.value,
      email: email.input.value,
      country: country.input.value,
      rsvp: rsvp.radios.find((radio) => radio.checked)?.value,
    });
    setFeedback(feedback);
    showFieldErrors(fields, checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      return;
    }

    setButtonBusy(submit, true, CREATE_LABEL, CREATE_BUSY_LABEL);
    let userId;
    try {
      userId = await createUser(client, checked.value);
    } catch (error) {
      setButtonBusy(submit, false, CREATE_LABEL, CREATE_BUSY_LABEL);
      if (error?.code === UNIQUE_VIOLATION) {
        // Not a fault: the admin needs to know, and the field says it.
        showFieldErrors(fields, { email: USERS_TEXT.EMAIL_TAKEN });
        return;
      }
      // What was typed stays in the form, so trying again is one press.
      console.error("Users: couldn't register someone.", error);
      setFeedback(feedback, USERS_TEXT.CREATE_FAILED, TONE.ERROR);
      return;
    }
    onCreated(userId, checked.value.name);
  });

  return create(
    doc,
    'div',
    { class: 'admin-user' },
    backLink(doc),
    create(doc, 'h3', { tabindex: '-1' }, USERS_TEXT.CREATE_HEADING),
    create(doc, 'p', { class: 'admin-user-intro' }, USERS_TEXT.CREATE_INTRO),
    form
  );
}

/* --- A person's page -------------------------------------------------------- */

function renderPerson(doc, { client, account, confirm, userId, flash = null, focusHeading = false }) {
  const body = create(doc, 'div', { class: 'admin-user' });

  const load = async () => {
    body.replaceChildren(statusLine(doc, USERS_TEXT.LOADING_PERSON));
    let user;
    try {
      user = await loadUser(client, userId);
    } catch (error) {
      console.error(`Users: couldn't load user ${userId}.`, error);
      body.replaceChildren(loadFailed(doc, USERS_TEXT.LOAD_PERSON_FAILED, load));
      return;
    }
    if (!user) {
      body.replaceChildren(create(doc, 'p', { class: 'admin-user-missing' }, USERS_TEXT.NOT_FOUND));
      return;
    }
    const heading = create(doc, 'h3', { tabindex: '-1' }, user.name);
    body.replaceChildren(...renderPersonPage(doc, { client, account, confirm, user, heading, flash }));
    if (focusHeading) {
      heading.focus(); // Just registered: take the admin to the page that replaced the form.
    }
  };
  load();

  return create(doc, 'div', {}, backLink(doc), body);
}

/** The loaded page: heading, details, flag, form and access, kept in step with each other. */
function renderPersonPage(doc, { client, account, confirm, user, heading, flash }) {
  const isSelf = user.id === account.profile.id;
  let facts = renderFacts(doc, user);

  // After a save, removal or return: the details, heading and buttons show the person as they are now.
  const refresh = () => {
    heading.textContent = user.name;
    const next = renderFacts(doc, user);
    facts.replaceWith(next);
    facts = next;
    access.redraw();
  };

  const flag = create(
    doc,
    'div',
    { class: 'admin-user-flag' },
    renderFlagUpload({
      doc,
      client,
      memberId: user.id,
      flagUrl: user.flag_url,
      text: THEIR_FLAG_TEXT,
      onChange: (flagUrl) => {
        user.flag_url = flagUrl;
        if (isSelf) {
          account.profile.flag_url = flagUrl; // As profile.js does for the admin's own flag.
        }
      },
    })
  );
  const form = renderEditForm(doc, { client, account, user, isSelf, onSaved: refresh });
  const access = renderAccess(doc, { client, user, isSelf, confirm, onChanged: refresh });

  return [heading, flash ? create(doc, 'p', { class: 'admin-user-flash', role: 'status' }, flash) : '', facts, flag, form, access.element];
}

/** What the admin can see but not edit here: address, status, role, sign-in, registration. */
function renderFacts(doc, user) {
  const fact = (term, value) => [create(doc, 'dt', {}, term), create(doc, 'dd', {}, value)];
  return create(
    doc,
    'dl',
    { class: 'admin-user-facts' },
    ...fact('Email', user.email),
    ...fact('Status', user.is_active ? USERS_TEXT.ACTIVE : `${USERS_TEXT.REMOVED} on ${formatDate(user.deactivated_at)}`),
    ...fact('Role', ROLE_LABEL[user.role] ?? user.role),
    ...fact('Signed in', user.auth_user_id ? 'Yes' : USERS_TEXT.NOT_SIGNED_IN),
    ...fact('Registered', user.registered_at ? formatDate(user.registered_at) : USERS_TEXT.NOT_REGISTERED)
  );
}

const SAVE_LABEL = 'Save changes';
const SAVE_BUSY_LABEL = 'Saving…';

/** Name, "Are they coming?" and country, as on the profile page, about "them". */
function renderEditForm(doc, { client, account, user, isSelf, onSaved }) {
  const name = textField(doc, {
    id: ID.NAME,
    hintId: ID.NAME_HINT,
    errorId: ID.NAME_ERROR,
    label: 'Name',
    hint: 'How the other guests see them.',
    attributes: { type: 'text', name: 'name', autocomplete: 'off', required: true },
  });
  const rsvp = rsvpField(doc, 'Are they coming?');
  const country = textField(doc, {
    id: ID.COUNTRY,
    hintId: ID.COUNTRY_HINT,
    errorId: ID.COUNTRY_ERROR,
    label: 'Country (optional)',
    hint: 'Real or made up. A new country shows on the activity feed. Leave it blank for none.',
    attributes: { type: 'text', name: 'country', autocomplete: 'off' },
  });
  const submit = create(doc, 'button', { type: 'submit', class: 'login-submit' }, SAVE_LABEL);
  const feedback = create(doc, 'p', { class: 'login-feedback admin-user-feedback', role: 'status' });

  const fields = [
    { key: 'name', error: name.error, described: name.input, hintId: ID.NAME_HINT, invalid: [name.input], focus: name.input },
    { key: 'rsvp', error: rsvp.error, described: rsvp.fieldset, hintId: ID.RSVP_HINT, invalid: rsvp.radios, focus: rsvp.radios[0] },
    { key: 'country', error: country.error, described: country.input, hintId: ID.COUNTRY_HINT, invalid: [country.input], focus: country.input },
  ];

  /** Puts the saved values in the form: on first show, and after each save. */
  const fill = () => {
    name.input.value = user.name ?? '';
    country.input.value = user.country ?? '';
    for (const radio of rsvp.radios) {
      radio.checked = radio.value === user.rsvp;
    }
    rsvp.hintLine.textContent = user.rsvp === RSVP_NO_RESPONSE ? USERS_TEXT.RSVP_UNANSWERED : USERS_TEXT.RSVP_ANSWERED;
  };

  const form = create(doc, 'form', { class: 'registration-form admin-user-form', novalidate: true }, name.wrapper, rsvp.fieldset, country.wrapper, submit, feedback);

  // A "Saved." no longer describes the form once the admin edits it again.
  form.addEventListener('input', () => {
    setFeedback(feedback);
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) {
      return; // Already saving.
    }
    const checked = validateUserEdit({
      name: name.input.value,
      country: country.input.value,
      // Neither choice ticked means still unanswered, which saving other changes keeps.
      rsvp: rsvp.radios.find((radio) => radio.checked)?.value ?? user.rsvp ?? RSVP_NO_RESPONSE,
    });
    setFeedback(feedback);
    showFieldErrors(fields, checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      return;
    }

    const update = buildProfileUpdate(user, checked.value);
    if (Object.keys(update).length === 0) {
      fill(); // Tidies stray spaces, which aren't a change.
      setFeedback(feedback, USERS_TEXT.NO_CHANGES, TONE.INFO);
      return;
    }

    setButtonBusy(submit, true, SAVE_LABEL, SAVE_BUSY_LABEL);
    let saved;
    try {
      saved = await saveUser(client, user.id, update);
    } catch (error) {
      console.error(`Users: couldn't save the changes to user ${user.id}.`, error);
      setButtonBusy(submit, false, SAVE_LABEL, SAVE_BUSY_LABEL);
      setFeedback(feedback, USERS_TEXT.SAVE_FAILED, TONE.ERROR);
      return;
    }
    setButtonBusy(submit, false, SAVE_LABEL, SAVE_BUSY_LABEL);
    Object.assign(user, saved);
    if (isSelf) {
      account.profile.name = saved.name; // As profile.js does: the page header shows it.
    }
    fill();
    onSaved();
    // The country-claim trigger logs a claim only for a new, non-blank country.
    setFeedback(feedback, update.country ? USERS_TEXT.SAVED_WITH_CLAIM : USERS_TEXT.SAVED, TONE.SUCCESS);
  });

  fill();
  return form;
}

/**
 * Remove, or Bring back, or (on the admin's own page) why neither. The
 * status and error lines stay in the page, so screen readers announce what
 * goes into them; only the part above them is redrawn.
 *
 * @returns {{element: HTMLElement, redraw: () => void}}
 */
function renderAccess(doc, { client, user, isSelf, confirm, onChanged }) {
  const body = create(doc, 'div', { class: 'admin-user-remove-body' });
  const status = create(doc, 'p', { class: 'login-feedback admin-user-remove-status', role: 'status' });
  const alert = create(doc, 'p', { class: 'login-feedback admin-user-remove-error', role: 'alert' });
  // One request at a time: presses while one is on its way are ignored.
  let busy = false;

  /**
   * Runs one change: removal or return. The button isn't disabled while it
   * runs (a disabled button drops keyboard focus); aria-busy says it's working.
   */
  const run = async (button, { request, busyLabel, failed, done, label }) => {
    busy = true;
    setFeedback(status);
    setFeedback(alert);
    button.textContent = busyLabel;
    button.setAttribute('aria-busy', 'true');
    let row;
    try {
      row = await request(client, user.id);
    } catch (error) {
      console.error(`Users: couldn't change whether user ${user.id} is active.`, error);
      busy = false;
      button.textContent = label;
      button.removeAttribute('aria-busy');
      setFeedback(alert, failed, TONE.ERROR);
      return;
    }
    busy = false;
    user.is_active = row.is_active;
    user.deactivated_at = row.deactivated_at;
    onChanged();
    setFeedback(status, done, TONE.SUCCESS);
    // The section's new button: focus stays where the admin was working.
    body.querySelector('button')?.focus();
  };

  const redraw = () => {
    if (isSelf) {
      body.replaceChildren(create(doc, 'p', {}, USERS_TEXT.SELF));
      return;
    }
    if (user.is_active) {
      const label = USERS_TEXT.REMOVE_BUTTON(user.name);
      const button = create(doc, 'button', { type: 'button', class: 'login-submit admin-user-remove-button' }, label);
      button.addEventListener('click', () => {
        if (busy || !confirm(USERS_TEXT.REMOVE_CONFIRM(user.name))) {
          return; // Busy, or cancelled: nothing is sent.
        }
        run(button, { request: deactivateUser, busyLabel: USERS_TEXT.REMOVING, failed: USERS_TEXT.REMOVE_FAILED, done: USERS_TEXT.REMOVED_DONE, label });
      });
      body.replaceChildren(create(doc, 'p', {}, USERS_TEXT.REMOVE_INTRO), button);
      return;
    }
    const label = USERS_TEXT.REACTIVATE_BUTTON(user.name);
    const button = create(doc, 'button', { type: 'button', class: 'login-submit admin-user-reactivate-button' }, label);
    button.addEventListener('click', () => {
      if (busy) {
        return;
      }
      run(button, { request: reactivateUser, busyLabel: USERS_TEXT.REACTIVATING, failed: USERS_TEXT.REACTIVATE_FAILED, done: USERS_TEXT.REACTIVATED, label });
    });
    body.replaceChildren(create(doc, 'p', { class: 'admin-user-remove-note' }, USERS_TEXT.REMOVED_NOTE(formatDate(user.deactivated_at))), button);
  };

  redraw();
  const element = create(
    doc,
    'section',
    { class: 'admin-user-remove', 'aria-labelledby': 'admin-user-access-heading' },
    create(doc, 'h4', { id: 'admin-user-access-heading' }, USERS_TEXT.ACCESS_HEADING),
    body,
    status,
    alert
  );
  return { element, redraw };
}
