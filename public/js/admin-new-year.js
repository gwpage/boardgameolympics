/**
 * admin-new-year.js: the admin panel's New Year section at #/admin/new-year
 * (ISSUE-028, ADR-045; SPEC § Yearly Lifecycle, § Admin Panel).
 *
 * FILE LAYOUT
 *   One file per admin panel (SPEC § Project Structure, ADR-041). admin.js
 *   is the admin page's shell (ADR-034) and imports this panel's render
 *   function into its ADMIN_PANELS entry.
 *
 * WHAT IT SHOWS
 *   A line naming the year being closed, a short list of what Start New
 *   Year does, then a form:
 *     New year        this year + 1 to start with; editable, for a skipped year
 *     Event date      the new event's date
 *     Theme title     the new sidebar heading
 *     Description     optional
 *     Type 2027 to confirm   the admin types the new year again
 *     Start 2027      disabled until the typed year matches the year field
 *   Once it has worked, the form gives way to "2027 has started", the new
 *   date and theme, and what to do next: the Emails panel's RSVP follow-up
 *   (which now goes to every active guest), the Invitations panel and the
 *   Theme panel.
 *
 * WHAT START NEW YEAR DOES (db/migrations/009_start_new_year.sql)
 *   One database call, start_new_year(new_year, event_date, theme_title,
 *   theme_desc), in one transaction: it adds the new year's event_settings
 *   row, so current_event_year() moves to it and earlier years become the
 *   archive, and it clears every profile's country and flag and sets every
 *   RSVP to "no response". Nothing is deleted. Last year's pending
 *   invitations stop working, because claim_membership() accepts only the
 *   current year's. It can't be undone from the site.
 *
 * WHERE "THIS YEAR" COMES FROM
 *   admin-theme.js's loadThemeSettings(): current_event_year(), the same
 *   function every RLS policy and column default uses (ADR-008). The panel
 *   needs only the year: it's what the new year must come after, and what
 *   the new year defaults to (+ 1).
 *
 * THE RULES (validateNewYearForm)
 *   - The new year is four digits, after this year (the database refuses
 *     anything else with 22023), and at most MAX_YEARS_AHEAD years ahead.
 *     That last limit is the panel's own typo guard, not the database's:
 *     years only go forward, so "2207" for "2027" could never be put right
 *     from the site, and typing it twice wouldn't catch it.
 *   - The date, title and description are the Theme panel's rules, reused
 *     as they are (validateThemeSettings and its limits, ADR-038), because
 *     they fill the same event_settings row. No maxlength: browsers count
 *     UTF-16 units, Postgres counts code points.
 *   - The year field is a text box with a numeric keyboard, not
 *     type="number": a number box changes when the mouse wheel or an arrow
 *     key nudges it, and a year isn't a quantity.
 *
 * TYPING THE YEAR TO CONFIRM (confirmationMatches)
 *   Start stays disabled until the confirmation box holds exactly what the
 *   year field holds (ignoring spaces around either), and that is a year.
 *   Changing the year afterwards disables it again, and the box's label
 *   always names the year to type. It's a deliberate speed bump for an
 *   action that touches every profile and can't be undone. A submit that
 *   gets past the button some other way (Enter in a field) is checked
 *   again and does nothing.
 *
 * STARTING
 *   - Press Start: the form is checked; anything to fix is shown by its
 *     field, focus goes to the first, and nothing is sent.
 *   - While the call is out, Start says "Starting 2027…" and ignores more
 *     presses.
 *   - It fails: what was typed stays, and Start works again. A 22023 means
 *     the current year moved since the panel loaded (another tab started
 *     it, or an earlier press got through but its answer was lost), so the
 *     message says to reload rather than to try again. Anything else is
 *     "Couldn't start the new year".
 *   - It works: the "started" view replaces the form, so it can't be
 *     pressed twice, and focus moves to its heading.
 *
 * AFTERWARDS: THE SIDEBAR, NOT THE PAGE
 *   The member layout keeps one sidebar per page load (sidebar.js,
 *   ADR-027). After the year starts, this panel swaps it for a fresh one,
 *   exactly as the Theme panel does after a save (refreshSidebar, ADR-038),
 *   so the admin sees the new date and theme at once. ISSUE-025's note
 *   suggested app.js's retry() instead. retry() reloads the account and
 *   redraws the whole page from "Loading…", which would wipe the "started"
 *   view and its pointer to the RSVP follow-up, so it isn't used; ADR-038
 *   rejected it for the same reason. Nothing else on the page shows a
 *   country, flag, RSVP or year from this visit's account.
 *   Everyone else sees the new year the next time they open or reload the
 *   site (A9: nothing is live). A member with the board open keeps seeing
 *   last year's list until then; anything they post goes into the new year
 *   (ISSUE-016's note).
 *
 * SECURITY
 *   Only the admin reaches this panel (router.js), but that is convenience.
 *   start_new_year() checks for an active admin itself (42501), EXECUTE is
 *   granted to signed-in callers only, and it's tested in
 *   tests/db/test_028_new_year.sql. What the admin typed is shown back as
 *   text, never as HTML (util.js's createElement).
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS entry for `new-year` calls renderNewYearPanel()
 *   with app.js's view context. The shell draws the card and the "New Year"
 *   heading; this returns what goes under it. It reuses admin-theme.js's
 *   loadThemeSettings, validateThemeSettings and limits, registration.js's
 *   field-error helpers, sidebar.js's renderSidebar, and the login and
 *   registration styles (styles.css).
 */

import { createElement as create, formatEventDate } from './util.js';
import { fieldError, showFieldErrors } from './registration.js';
import { MAX_THEME_DESC_LENGTH, MAX_THEME_TITLE_LENGTH, loadThemeSettings, validateThemeSettings } from './admin-theme.js';
import { SIDEBAR_ID, renderSidebar } from './sidebar.js';

/** The database function that starts a year (009_start_new_year.sql). */
const START_NEW_YEAR_RPC = 'start_new_year';

/**
 * The furthest ahead a new year may be, counted from this year. A typo
 * guard (see THE RULES in the header): the event is yearly, and a skipped
 * year or two is plausible, a decade isn't.
 */
export const MAX_YEARS_AHEAD = 5;

/** A year as the form takes it: exactly four ASCII digits. (\d without the u flag is [0-9] only.) */
const YEAR_PATTERN = /^\d{4}$/;

/** Postgres's SQLSTATE for invalid_parameter_value: start_new_year's "the new year must come after …". */
const INVALID_PARAMETER = '22023';

/** All display text is English (ADR-022), so numbers like 1,000 are written the en-US way. */
const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

/** Panels the "started" view links to. admin.js isn't imported: it imports this file. */
const PANEL_HASH = Object.freeze({
  EMAILS: '#/admin/emails',
  INVITATIONS: '#/admin/invitations',
  THEME: '#/admin/theme',
});

/** The feedback line's tone: styles.css colours its bar by it. */
const TONE = Object.freeze({ ERROR: 'error' });

/** The description box's height in lines, as on the Theme panel. */
const DESCRIPTION_ROWS = 6;

/** ids inside the panel. Only one admin panel is ever showing. */
const ID = Object.freeze({
  EFFECTS_HEADING: 'admin-new-year-effects-heading',
  YEAR: 'admin-new-year-year',
  YEAR_HINT: 'admin-new-year-year-hint',
  YEAR_ERROR: 'admin-new-year-year-error',
  DATE: 'admin-new-year-date',
  DATE_HINT: 'admin-new-year-date-hint',
  DATE_ERROR: 'admin-new-year-date-error',
  TITLE: 'admin-new-year-title',
  TITLE_HINT: 'admin-new-year-title-hint',
  TITLE_ERROR: 'admin-new-year-title-error',
  DESCRIPTION: 'admin-new-year-description',
  DESCRIPTION_HINT: 'admin-new-year-description-hint',
  DESCRIPTION_ERROR: 'admin-new-year-description-error',
  CONFIRM: 'admin-new-year-confirm',
  CONFIRM_HINT: 'admin-new-year-confirm-hint',
});

/** Everything the panel says. Functions take the years they name. */
export const NEW_YEAR_TEXT = Object.freeze({
  LOADING: "Loading this year's event…",
  LOAD_FAILED: "Couldn't load this year's event. Check your internet connection, then try again.",
  TRY_AGAIN: 'Try again',

  intro: (year) =>
    `Start New Year closes the ${year} event and sets up the next one. Do it once a year, when you're ready to announce the next event.`,
  EFFECTS_HEADING: 'What happens',
  effects: (year) => [
    `${year}'s messages, meeples, country claims and invitations stay in the database, but nobody sees them on the site any more.`,
    'Everyone\'s country and flag are cleared, and every RSVP goes back to "no response". Old flag images stay in storage.',
    'Everyone keeps their account. Returning guests sign in as before, with no new invitation and no registration form. Roles, and anyone removed, stay as they are.',
    `Unused invitations from ${year} stop working. Invite new guests from the Invitations panel afterwards.`,
    "It can't be undone from the site.",
  ],

  YEAR_LABEL: 'New year',
  yearHint: (year) => `Usually ${year + 1}. It must come after ${year}.`,
  DATE_LABEL: 'Event date',
  DATE_HINT: 'Shown in the sidebar, and on the home page for visitors. You can change it later in the Theme panel.',
  TITLE_LABEL: 'Theme title',
  TITLE_HINT: `The sidebar's heading, such as "Medieval Mayhem". Up to ${NUMBER_FORMAT.format(MAX_THEME_TITLE_LENGTH)} characters.`,
  DESCRIPTION_LABEL: 'Theme description (optional)',
  DESCRIPTION_HINT: `A short blurb on how the theme applies this year. Up to ${NUMBER_FORMAT.format(MAX_THEME_DESC_LENGTH)} characters; line breaks are kept.`,

  yearInvalid: (year) => `Enter the new year as four digits, such as ${year + 1}.`,
  yearNotAfter: (year) => `The new year must come after ${year}.`,
  yearTooFar: (year) => `That's more than ${MAX_YEARS_AHEAD} years ahead. Check for a typo: the next event is usually ${year + 1}.`,

  // Names the year only when the year field holds one: never "Type next to confirm".
  confirmLabel: (yearText) => {
    const year = parseYear(yearText);
    return year === null ? 'Type the new year to confirm' : `Type ${year} to confirm`;
  },
  CONFIRM_HINT: "Start stays off until this matches the new year above, so nobody starts a year by accident.",
  startLabel: (yearText) => {
    const year = parseYear(yearText);
    return year === null ? 'Start the new year' : `Start ${year}`;
  },
  starting: (year) => `Starting ${year}…`,
  START_FAILED: "Couldn't start the new year. Check your internet connection, then try again.",
  ALREADY_STARTED:
    'The current year has changed since this page loaded: a new year may have just been started in another tab. Reload the page to see which year is current.',

  started: (year) => `${year} has started`,
  SUMMARY_DATE: 'Event date',
  SUMMARY_THEME: 'Theme',
  STARTED_SIDEBAR: 'Your sidebar shows the new event now. Everyone else sees it the next time they open or reload the site.',
  NEXT_HEADING: 'What to do next',
  EMAILS_STEP:
    'Tell your returning guests. Everyone\'s RSVP is back to "no response", so the Emails panel\'s RSVP follow-up now goes to every active guest.',
  EMAILS_LINK: 'Open the Emails panel',
  INVITATIONS_STEP: "Invite new guests. Last year's unused invitations no longer work.",
  INVITATIONS_LINK: 'Open the Invitations panel',
  THEME_STEP: 'Change the date or theme whenever you need to.',
  THEME_LINK: 'Open the Theme panel',
});

/** The "started" view's next steps, in order: the email first, because it's what tells returning guests. */
const NEXT_STEPS = Object.freeze([
  Object.freeze({ text: NEW_YEAR_TEXT.EMAILS_STEP, link: NEW_YEAR_TEXT.EMAILS_LINK, href: PANEL_HASH.EMAILS }),
  Object.freeze({ text: NEW_YEAR_TEXT.INVITATIONS_STEP, link: NEW_YEAR_TEXT.INVITATIONS_LINK, href: PANEL_HASH.INVITATIONS }),
  Object.freeze({ text: NEW_YEAR_TEXT.THEME_STEP, link: NEW_YEAR_TEXT.THEME_LINK, href: PANEL_HASH.THEME }),
]);

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The year the form suggests: the one after this year.
 *
 * @param {number} currentYear  current_event_year().
 * @returns {number}
 */
export function defaultNewYear(currentYear) {
  return currentYear + 1;
}

/**
 * Reads a year from a text box.
 *
 * @param {*} text  What the box holds.
 * @returns {number|null}  The year, or null unless it's exactly four digits (spaces around are fine).
 */
export function parseYear(text) {
  if (typeof text !== 'string') {
    return null;
  }
  const trimmed = text.trim();
  return YEAR_PATTERN.test(trimmed) ? Number(trimmed) : null;
}

/**
 * Whether the confirmation box holds the year in the year field: exactly,
 * ignoring spaces around either, and only when that is a year. Start is
 * enabled only while this is true.
 *
 * @param {*} typed  The confirmation box.
 * @param {*} yearText  The year field.
 * @returns {boolean}
 */
export function confirmationMatches(typed, yearText) {
  return parseYear(yearText) !== null && typeof typed === 'string' && typed.trim() === yearText.trim();
}

/**
 * The new year's rule: four digits, after this year, at most
 * MAX_YEARS_AHEAD ahead (see THE RULES in the header).
 *
 * @param {*} text  The year field.
 * @param {number} currentYear  current_event_year().
 * @returns {{ok: true, value: number}|{ok: false, error: string}}
 */
export function validateNewYear(text, currentYear) {
  const year = parseYear(text);
  if (year === null) {
    return { ok: false, error: NEW_YEAR_TEXT.yearInvalid(currentYear) };
  }
  if (year <= currentYear) {
    return { ok: false, error: NEW_YEAR_TEXT.yearNotAfter(currentYear) };
  }
  if (year > currentYear + MAX_YEARS_AHEAD) {
    return { ok: false, error: NEW_YEAR_TEXT.yearTooFar(currentYear) };
  }
  return { ok: true, value: year };
}

/**
 * Checks the whole form before anything is sent. The database checks the
 * year and the table's limits again (009_start_new_year.sql).
 *
 * @param {{new_year?: *, event_date?: *, theme_title?: *, theme_desc?: *}} fields  What the admin entered.
 * @param {number} currentYear  current_event_year().
 * @returns {{ok: true, value: {new_year: number, event_date: string, theme_title: string, theme_desc: string}}
 *   |{ok: false, errors: {new_year?: string, event_date?: string, theme_title?: string, theme_desc?: string}}}
 *   The values to send (the year as a number; the rest trimmed, as validateThemeSettings gives them),
 *   or a message per field to fix. The keys are start_new_year()'s argument names.
 */
export function validateNewYearForm({ new_year: yearText, ...theme } = {}, currentYear) {
  const year = validateNewYear(yearText, currentYear);
  const settings = validateThemeSettings(theme);
  const errors = { ...(year.ok ? {} : { new_year: year.error }), ...(settings.ok ? {} : settings.errors) };
  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: { new_year: year.value, ...settings.value } };
}

/* ------------------------------------------------------------------------- */
/* The database                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Starts the new year: one call to start_new_year(), which does everything
 * in one transaction (009_start_new_year.sql).
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @param {{new_year: number, event_date: string, theme_title: string, theme_desc: string}} value
 *   From validateNewYearForm(). Nothing else is sent.
 * @returns {Promise<object|null>}  The new event_settings row.
 * @throws The PostgREST error as it came: 22023 when the year isn't after the current one (already
 *   started), 42501 when the caller isn't an active admin. Or whatever the request threw.
 */
export async function startNewYear(client, value) {
  const args = {
    new_year: value.new_year,
    event_date: value.event_date,
    theme_title: value.theme_title,
    theme_desc: value.theme_desc,
  };
  const { data, error } = await client.rpc(START_NEW_YEAR_RPC, args);
  if (error) {
    throw error;
  }
  // The function raises on every refusal, so no error means the year started,
  // whatever the body holds. The row is returned for whoever wants it.
  return data ?? null;
}

/* ------------------------------------------------------------------------- */
/* The panel                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The New Year panel's content. Shows "Loading this year's event…" until
 * the year is known, then the form; a failed load shows Try again.
 *
 * @param {object} context  admin.js's panel context (app.js's view context plus subpath).
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client.
 * @param {object} [context.account]  app.js's account; see forgetRememberedFlag.
 * @returns {HTMLElement}  A <div class="admin-new-year">, for the shell's card.
 */
export function renderNewYearPanel({ doc, client, account }) {
  const root = create(doc, 'div', { class: 'admin-new-year' });

  const load = async () => {
    root.replaceChildren(create(doc, 'p', { class: 'admin-new-year-status', role: 'status' }, NEW_YEAR_TEXT.LOADING));
    let currentYear;
    try {
      ({ year: currentYear } = await loadThemeSettings(client));
    } catch (error) {
      console.error("New Year: couldn't load this year's event.", error);
      root.replaceChildren(renderLoadFailed(doc, load));
      return;
    }
    root.replaceChildren(
      create(doc, 'p', { class: 'admin-new-year-intro' }, NEW_YEAR_TEXT.intro(currentYear)),
      renderEffects(doc, currentYear),
      renderForm(doc, {
        client,
        currentYear,
        onStarted: (value) => {
          forgetRememberedFlag(account);
          refreshSidebar(doc, client);
          const started = renderStarted(doc, value);
          root.replaceChildren(started.element);
          started.heading.focus();
        },
      })
    );
  };
  load();

  return root;
}

/** "Couldn't load this year's event", with Try again. role="alert": announced as it appears. */
function renderLoadFailed(doc, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, NEW_YEAR_TEXT.TRY_AGAIN);
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'admin-new-year-load-error', role: 'alert' }, create(doc, 'p', {}, NEW_YEAR_TEXT.LOAD_FAILED), button);
}

/** "What happens": the list of effects, a region named by its heading. */
function renderEffects(doc, currentYear) {
  return create(
    doc,
    'section',
    { class: 'admin-new-year-effects', 'aria-labelledby': ID.EFFECTS_HEADING },
    create(doc, 'h3', { id: ID.EFFECTS_HEADING }, NEW_YEAR_TEXT.EFFECTS_HEADING),
    create(doc, 'ul', {}, ...NEW_YEAR_TEXT.effects(currentYear).map((line) => create(doc, 'li', {}, line)))
  );
}

/** One labelled field: label, control, hint and error line, as the registration form lays them out. */
function field(doc, { id, label, control, hintId, hint, error }) {
  return create(
    doc,
    'div',
    { class: 'registration-field' },
    create(doc, 'label', { class: 'login-label', for: id }, label),
    control,
    create(doc, 'p', { id: hintId, class: 'login-hint' }, hint),
    error
  );
}

/**
 * The form: new year, date, title, description, the typed confirmation, and
 * Start. It reuses the registration form's layout and field-error handling.
 *
 * @param {Document} doc
 * @param {object} options
 * @param {object} options.client
 * @param {number} options.currentYear  current_event_year(), as loaded.
 * @param {(value: object) => void} options.onStarted  Called with what was sent, once the year has started.
 */
function renderForm(doc, { client, currentYear, onStarted }) {
  const yearInput = create(doc, 'input', {
    id: ID.YEAR,
    class: 'login-input admin-new-year-year',
    // Text with a numeric keyboard, not type="number": see THE RULES in the header.
    type: 'text',
    inputmode: 'numeric',
    name: 'new_year',
    autocomplete: 'off',
    required: true,
    value: String(defaultNewYear(currentYear)),
    'aria-describedby': ID.YEAR_HINT,
  });
  const dateInput = create(doc, 'input', {
    id: ID.DATE,
    class: 'login-input admin-new-year-date',
    type: 'date',
    name: 'event_date',
    required: true,
    'aria-describedby': ID.DATE_HINT,
  });
  const titleInput = create(doc, 'input', {
    id: ID.TITLE,
    class: 'login-input',
    type: 'text',
    name: 'theme_title',
    autocomplete: 'off',
    required: true,
    'aria-describedby': ID.TITLE_HINT,
  });
  const descriptionInput = create(doc, 'textarea', {
    id: ID.DESCRIPTION,
    class: 'login-input admin-new-year-description',
    name: 'theme_desc',
    rows: DESCRIPTION_ROWS,
    'aria-describedby': ID.DESCRIPTION_HINT,
  });
  const confirmInput = create(doc, 'input', {
    id: ID.CONFIRM,
    class: 'login-input admin-new-year-confirm-input',
    type: 'text',
    inputmode: 'numeric',
    name: 'confirm_year',
    // Typed by hand on purpose: no browser suggestions.
    autocomplete: 'off',
    'aria-describedby': ID.CONFIRM_HINT,
  });
  const confirmLabel = create(doc, 'label', { class: 'login-label', for: ID.CONFIRM });

  const yearError = fieldError(doc, ID.YEAR_ERROR);
  const dateError = fieldError(doc, ID.DATE_ERROR);
  const titleError = fieldError(doc, ID.TITLE_ERROR);
  const descriptionError = fieldError(doc, ID.DESCRIPTION_ERROR);
  const start = create(doc, 'button', { type: 'submit', class: 'login-submit admin-new-year-start', disabled: true });
  // role="status": a failure is read out without interrupting.
  const feedback = create(doc, 'p', { class: 'login-feedback admin-new-year-feedback', role: 'status' });

  // Each field, in the order the form shows them (registration.js's showFieldErrors).
  const fields = [
    { key: 'new_year', error: yearError, described: yearInput, hintId: ID.YEAR_HINT, invalid: [yearInput], focus: yearInput },
    { key: 'event_date', error: dateError, described: dateInput, hintId: ID.DATE_HINT, invalid: [dateInput], focus: dateInput },
    { key: 'theme_title', error: titleError, described: titleInput, hintId: ID.TITLE_HINT, invalid: [titleInput], focus: titleInput },
    {
      key: 'theme_desc',
      error: descriptionError,
      described: descriptionInput,
      hintId: ID.DESCRIPTION_HINT,
      invalid: [descriptionInput],
      focus: descriptionInput,
    },
  ];

  // True while start_new_year() is on its way.
  let busy = false;

  /** The confirmation's label and Start follow the year field; Start is on only while the typed year matches. */
  const refreshConfirmation = () => {
    confirmLabel.textContent = NEW_YEAR_TEXT.confirmLabel(yearInput.value);
    if (busy) {
      return; // Start keeps saying "Starting…" and stays off until the answer comes.
    }
    start.textContent = NEW_YEAR_TEXT.startLabel(yearInput.value);
    start.disabled = !confirmationMatches(confirmInput.value, yearInput.value);
  };

  const setBusy = (isBusy, year) => {
    busy = isBusy;
    if (isBusy) {
      start.disabled = true;
      start.textContent = NEW_YEAR_TEXT.starting(year);
      start.setAttribute('aria-busy', 'true');
    } else {
      start.removeAttribute('aria-busy');
      refreshConfirmation();
    }
  };

  const setFeedback = (text = '', tone = null) => {
    feedback.textContent = text;
    if (tone) {
      feedback.dataset.tone = tone;
    } else {
      delete feedback.dataset.tone;
    }
  };

  // novalidate: the browser's own bubbles differ in every browser and some
  // screen readers miss them, so the form checks itself (as the Theme panel's does).
  const form = create(
    doc,
    'form',
    { class: 'registration-form admin-new-year-form', novalidate: true },
    field(doc, { id: ID.YEAR, label: NEW_YEAR_TEXT.YEAR_LABEL, control: yearInput, hintId: ID.YEAR_HINT, hint: NEW_YEAR_TEXT.yearHint(currentYear), error: yearError }),
    field(doc, { id: ID.DATE, label: NEW_YEAR_TEXT.DATE_LABEL, control: dateInput, hintId: ID.DATE_HINT, hint: NEW_YEAR_TEXT.DATE_HINT, error: dateError }),
    field(doc, { id: ID.TITLE, label: NEW_YEAR_TEXT.TITLE_LABEL, control: titleInput, hintId: ID.TITLE_HINT, hint: NEW_YEAR_TEXT.TITLE_HINT, error: titleError }),
    field(doc, {
      id: ID.DESCRIPTION,
      label: NEW_YEAR_TEXT.DESCRIPTION_LABEL,
      control: descriptionInput,
      hintId: ID.DESCRIPTION_HINT,
      hint: NEW_YEAR_TEXT.DESCRIPTION_HINT,
      error: descriptionError,
    }),
    create(
      doc,
      'div',
      { class: 'registration-field admin-new-year-confirm' },
      confirmLabel,
      confirmInput,
      create(doc, 'p', { id: ID.CONFIRM_HINT, class: 'login-hint' }, NEW_YEAR_TEXT.CONFIRM_HINT)
    ),
    start,
    feedback
  );

  // Typing anywhere: a failure no longer describes the form, and the confirmation may now match, or not.
  form.addEventListener('input', () => {
    setFeedback();
    refreshConfirmation();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (busy || !confirmationMatches(confirmInput.value, yearInput.value)) {
      return; // Already starting, or not confirmed (Enter in a field gets here even with Start off).
    }
    const checked = validateNewYearForm(
      {
        new_year: yearInput.value,
        event_date: dateInput.value,
        theme_title: titleInput.value,
        theme_desc: descriptionInput.value,
      },
      currentYear
    );
    setFeedback();
    showFieldErrors(fields, checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      return;
    }

    setBusy(true, checked.value.new_year);
    try {
      await startNewYear(client, checked.value);
    } catch (error) {
      // What was typed stays in the form, so trying again is one press.
      console.error("New Year: couldn't start the new year.", error);
      setBusy(false);
      // The year moved on since loading: trying again would be refused the same way (see STARTING).
      setFeedback(error?.code === INVALID_PARAMETER ? NEW_YEAR_TEXT.ALREADY_STARTED : NEW_YEAR_TEXT.START_FAILED, TONE.ERROR);
      return;
    }
    onStarted(checked.value);
  });

  refreshConfirmation();
  return form;
}

/**
 * "2027 has started": the new date and theme, a word about the sidebar, and
 * what to do next, each with a link to its panel.
 *
 * @param {Document} doc
 * @param {{new_year: number, event_date: string, theme_title: string}} value  What was sent.
 * @returns {{element: HTMLElement, heading: HTMLElement}}  The view, and its heading for focus.
 */
function renderStarted(doc, { new_year: year, event_date: eventDate, theme_title: title }) {
  // tabindex="-1": focus moves here from the Start button that's gone, so a screen reader hears it.
  const heading = create(doc, 'h3', { tabindex: '-1' }, NEW_YEAR_TEXT.started(year));
  const element = create(
    doc,
    'div',
    { class: 'admin-new-year-done' },
    heading,
    create(
      doc,
      'dl',
      { class: 'admin-new-year-summary' },
      create(doc, 'dt', {}, NEW_YEAR_TEXT.SUMMARY_DATE),
      // formatEventDate, never new Date(): the same day in every time zone (ADR-022), as the sidebar writes it.
      create(doc, 'dd', {}, create(doc, 'time', { datetime: eventDate }, formatEventDate(eventDate))),
      create(doc, 'dt', {}, NEW_YEAR_TEXT.SUMMARY_THEME),
      create(doc, 'dd', {}, title)
    ),
    create(doc, 'p', {}, NEW_YEAR_TEXT.STARTED_SIDEBAR),
    create(doc, 'h4', {}, NEW_YEAR_TEXT.NEXT_HEADING),
    create(
      doc,
      'ul',
      { class: 'admin-new-year-next' },
      ...NEXT_STEPS.map((step) =>
        create(doc, 'li', {}, create(doc, 'p', {}, step.text), create(doc, 'a', { class: 'admin-new-year-next-link', href: step.href }, step.link))
      )
    )
  );
  return { element, heading };
}

/**
 * Swaps the sidebar beside the panel for a new one, which reads the
 * settings again, so the admin sees the new year at once (see AFTERWARDS in
 * the header). The same swap as admin-theme.js's refreshSidebar (ADR-038).
 * The sidebar never throws, and shows its own message if that read fails.
 * With no sidebar on the page (the panel drawn on its own, as in tests) it
 * does nothing.
 */
function refreshSidebar(doc, client) {
  doc.getElementById(SIDEBAR_ID)?.replaceWith(renderSidebar({ doc, client }));
}

/**
 * The reset cleared the admin's own flag too. profile.js and the Users
 * panel remember a flag they set in account.profile.flag_url, for anything
 * that shows the signed-in member's flag; if one did this visit, forget it.
 * claim_membership's profile has no flag_url of its own, so otherwise there
 * is nothing to forget.
 */
function forgetRememberedFlag(account) {
  const profile = account?.profile;
  if (profile && 'flag_url' in profile) {
    profile.flag_url = null;
  }
}
