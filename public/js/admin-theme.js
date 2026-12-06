/**
 * admin-theme.js: the admin panel's Theme section at #/admin/theme
 * (ISSUE-025, ADR-038; SPEC § Theme Management, § Sidebar — Yearly Theme).
 *
 * SPEC DEVIATION: SPEC § Project Structure has one admin.js. That file is the
 * admin page's shell (ADR-034), and six panels with their own forms and
 * queries would make it very long, so each panel that needs real code gets
 * its own admin-<panel>.js. The shell imports it into ADMIN_PANELS.
 *
 * WHAT IT SHOWS
 *   The year being edited, then a form: the event date, the theme title and
 *   the theme description, prefilled from this year's event_settings row,
 *   and a Save button. If this year has no row yet (a fresh install), it says
 *   so and starts empty.
 *
 * WHERE THE DATA COMES FROM
 *   The year comes from current_event_year(), the function every column
 *   default and RLS policy uses (ADR-008). Then that year's row is read by
 *   year. When rows exist, that's the newest row, which is exactly what the
 *   sidebar shows (sidebar.js reads the row with the highest year). Before
 *   any row exists, the function gives the calendar year, so the panel knows
 *   which year to create.
 *
 * SAVING (ADR-038)
 *   - validateThemeSettings(): the database's own limits (001_schema.sql's
 *     event_settings checks): a real date; a title that isn't blank and is at
 *     most 100 characters; a description of at most 1,000. Characters are
 *     counted as Postgres's char_length counts them, by code point, so an
 *     emoji is one, as the message board and profile do. That's also why the
 *     fields have no maxlength attribute: browsers count UTF-16 units.
 *   - The date must also be one formatEventDate() can show (util.js). That
 *     rules out years 0000 to 0099, which Postgres would take but the sidebar
 *     couldn't display.
 *   - "Upsert" is done as two plain statements, because the admin's grants
 *     allow nothing else (002_rls.sql): UPDATE of event_date, theme_title and
 *     theme_desc only, and INSERT of a new year's row. PostgREST's upsert
 *     would also SET year on conflict, which is refused.
 *       * The row exists: update only the fields that changed
 *         (buildThemeUpdate), filtered to that year.
 *       * No row yet: insert the year with all three fields.
 *     Either way the row comes back (.select(…).maybeSingle()). Row Level
 *     Security turns an update the caller may not make into one that matches
 *     no row and "succeeds", so no row back means it failed. The row that
 *     comes back is the baseline for the next save, so nothing is sent twice.
 *   - Nothing changed sends nothing ("Nothing to save").
 *   - The database stamps updated_at itself (the set_updated_at trigger).
 *
 * WHEN EVERYONE SEES IT (SPEC § Theme Management, assumption A9)
 *   The member layout keeps one sidebar per page load (sidebar.js, ADR-027),
 *   so without help the admin would see the old date on Home until a reload.
 *   After a save, this panel redraws the sidebar beside it (refreshSidebar),
 *   so the admin sees the change at once, as SPEC § Theme Management says.
 *   Everyone else's sidebar catches up the next time they open or reload the
 *   site (A9: nothing is live), and the confirmation says so. The Boss asked
 *   for this after testing on dev (2026-12-06).
 *
 * SECURITY
 *   Only the admin reaches this panel (router.js), but that is convenience.
 *   What stops anyone else is the database: only an active admin passes the
 *   event_settings UPDATE and INSERT policies, the column grants keep `year`
 *   and `updated_at` out of reach, and nobody may delete settings
 *   (002_rls.sql; tests/db/test_025_event_settings.sql). Text from the
 *   database goes into the fields as values, never as HTML.
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS entry for `theme` calls renderThemePanel() with
 *   app.js's view context. The shell draws the card and the "Theme" heading;
 *   this returns what goes under it. The form reuses the registration form's
 *   layout and field-error helpers (registration.js) and the login panel's
 *   field styles, like the profile page.
 */

import { createElement as create, formatEventDate } from './util.js';
import { fieldError, showFieldErrors } from './registration.js';
import { SIDEBAR_ID, renderSidebar } from './sidebar.js';

/** The longest theme title and description the database allows (event_settings_theme_title_check, _desc_check). */
export const MAX_THEME_TITLE_LENGTH = 100;
export const MAX_THEME_DESC_LENGTH = 1000;

/** The table, and the columns the panel reads and asks back after a write. Never select=*. */
const SETTINGS_TABLE = 'event_settings';
export const THEME_COLUMNS = 'id,year,event_date,theme_title,theme_desc,updated_at';

/** The function that says which year is "this year" (001_schema.sql). */
const CURRENT_YEAR_RPC = 'current_event_year';

/** The columns the admin may change on a year's row (002_rls.sql's column grants). */
const EDITABLE_FIELDS = Object.freeze(['event_date', 'theme_title', 'theme_desc']);

/** Postgres's SQLSTATE for a unique key violation: here, a second row for the same year. */
const UNIQUE_VIOLATION = '23505';

/** All display text is English (ADR-022), so numbers like 1,000 are written the en-US way. */
const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

/** Everything the panel can tell the admin. */
export const THEME_MESSAGE = Object.freeze({
  LOADING: "Loading this year's event…",
  LOAD_FAILED: "Couldn't load this year's event. Check your internet connection, then try again.",
  NOT_SET_YET: "Nothing has been set for this year yet. Fill in the date and title, then save to create it.",
  DATE_REQUIRED: 'Enter the full event date.',
  DATE_INVALID: "That isn't a real date. Check the year, month and day.",
  TITLE_REQUIRED: 'Enter a theme title.',
  TITLE_TOO_LONG: `The theme title can be at most ${NUMBER_FORMAT.format(MAX_THEME_TITLE_LENGTH)} characters.`,
  DESC_TOO_LONG: `The description can be at most ${NUMBER_FORMAT.format(MAX_THEME_DESC_LENGTH)} characters.`,
  SAVED: 'Saved. Your sidebar shows it now; everyone else sees it the next time they open or reload the site.',
  NO_CHANGES: "Nothing to save: you haven't changed anything.",
  SAVE_FAILED: "Couldn't save. Check your internet connection, then try again.",
  ALREADY_CREATED: "This year's event was just set up somewhere else. Reload the page to see it, then make your changes again.",
});

/** The feedback line's tones: styles.css colours its bar by them. */
const TONE = Object.freeze({ SUCCESS: 'success', ERROR: 'error', INFO: 'info' });

/** The submit button, and what it says while saving. */
const SUBMIT_LABEL = 'Save';
const SUBMIT_BUSY_LABEL = 'Saving…';

/** The description box's height in lines: room for a short blurb without scrolling. */
const DESCRIPTION_ROWS = 6;

/** ids inside the panel. Only one admin panel is ever showing. */
const ID = Object.freeze({
  DATE: 'admin-theme-date',
  DATE_HINT: 'admin-theme-date-hint',
  DATE_ERROR: 'admin-theme-date-error',
  TITLE: 'admin-theme-title',
  TITLE_HINT: 'admin-theme-title-hint',
  TITLE_ERROR: 'admin-theme-title-error',
  DESCRIPTION: 'admin-theme-description',
  DESCRIPTION_HINT: 'admin-theme-description-hint',
  DESCRIPTION_ERROR: 'admin-theme-description-error',
});

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Characters as Postgres's char_length counts them: Unicode code points, so
 * "🎲" is one, not the two UTF-16 units that String#length counts.
 */
function characterCount(text) {
  return [...text].length;
}

/** The text of a field, trimmed; anything that isn't a string counts as empty. */
function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The date rule: required, and a real calendar date written YYYY-MM-DD, as
 * a date field gives it and Postgres stores it.
 */
function validateEventDate(value) {
  const date = trimmed(value);
  if (date === '') {
    // Also what a date field gives for a half-typed date: it hides partial input.
    return { value: date, error: THEME_MESSAGE.DATE_REQUIRED };
  }
  try {
    // The sidebar's own formatter: it refuses anything that isn't YYYY-MM-DD,
    // a day that doesn't exist, and a year it can't show. Whatever it accepts,
    // the sidebar and the landing page can display.
    formatEventDate(date);
  } catch {
    // Not a failure to report: it's the answer ("not a date"), shown by the field.
    return { value: date, error: THEME_MESSAGE.DATE_INVALID };
  }
  return { value: date, error: null };
}

/**
 * Checks the form before anything is sent. The database checks the same
 * limits again (001_schema.sql).
 *
 * @param {{event_date?: *, theme_title?: *, theme_desc?: *}} fields  What the admin entered.
 * @returns {{ok: true, value: {event_date: string, theme_title: string, theme_desc: string}}
 *   |{ok: false, errors: {event_date?: string, theme_title?: string, theme_desc?: string}}}
 *   The cleaned-up values (trimmed; a blank description is ''), or a message per field to fix.
 *   The keys are the table's column names.
 */
export function validateThemeSettings({ event_date: eventDate, theme_title: title, theme_desc: description } = {}) {
  const errors = {};

  const cleanDate = validateEventDate(eventDate);
  if (cleanDate.error) {
    errors.event_date = cleanDate.error;
  }

  const cleanTitle = trimmed(title);
  if (cleanTitle === '') {
    errors.theme_title = THEME_MESSAGE.TITLE_REQUIRED;
  } else if (characterCount(cleanTitle) > MAX_THEME_TITLE_LENGTH) {
    errors.theme_title = THEME_MESSAGE.TITLE_TOO_LONG;
  }

  // Trimming drops stray spaces and blank lines around the blurb; the ones inside stay.
  const cleanDescription = trimmed(description);
  if (characterCount(cleanDescription) > MAX_THEME_DESC_LENGTH) {
    errors.theme_desc = THEME_MESSAGE.DESC_TOO_LONG;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: { event_date: cleanDate.value, theme_title: cleanTitle, theme_desc: cleanDescription } };
}

/**
 * What to send: the editable fields whose value differs from the saved row.
 * Anything else in either argument (year, id, updated_at, …) is ignored, and
 * so is a field `value` leaves out.
 *
 * @param {object} saved  The row as last loaded or saved.
 * @param {object} value  From validateThemeSettings().
 * @returns {{event_date?: string, theme_title?: string, theme_desc?: string}}  Empty when nothing changed.
 */
export function buildThemeUpdate(saved, value) {
  const update = {};
  for (const field of EDITABLE_FIELDS) {
    if (value?.[field] === undefined) {
      continue; // Not given, so not changed. The columns are NOT NULL, so never send a null.
    }
    if (value[field] !== saved?.[field]) {
      update[field] = value[field];
    }
  }
  return update;
}

/* ------------------------------------------------------------------------- */
/* The database                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Reads this year's settings.
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @returns {Promise<{year: number, settings: object|null}>}  The year, and its row with
 *   THEME_COLUMNS, or null when that year has no row yet.
 * @throws The PostgREST error as it came, or a TypeError if the year isn't a whole number.
 */
export async function loadThemeSettings(client) {
  const { data: year, error: yearError } = await client.rpc(CURRENT_YEAR_RPC);
  if (yearError) {
    throw yearError;
  }
  if (!Number.isInteger(year)) {
    throw new TypeError(`${CURRENT_YEAR_RPC}() should return a year, got ${JSON.stringify(year)}`);
  }
  const { data, error } = await client.from(SETTINGS_TABLE).select(THEME_COLUMNS).eq('year', year).maybeSingle();
  if (error) {
    throw error;
  }
  return { year, settings: data };
}

/**
 * Saves changes to a year's row and returns the saved row.
 *
 * @param {object} client  The Supabase client.
 * @param {number} year  The row's year (from loadThemeSettings).
 * @param {object} update  From buildThemeUpdate(): only event_date, theme_title and theme_desc.
 * @returns {Promise<object>}  The row as saved, with THEME_COLUMNS.
 * @throws The PostgREST error as it came, or an Error if no row was updated.
 */
export async function saveThemeSettings(client, year, update) {
  const { data, error } = await client.from(SETTINGS_TABLE).update(update).eq('year', year).select(THEME_COLUMNS).maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    // See SAVING in the header: RLS makes a refused update match no row rather than fail.
    throw new Error(`Theme: the update of the ${year} event settings changed no row.`);
  }
  return data;
}

/**
 * Creates a year's row, for a year that has none yet, and returns it.
 *
 * @param {object} client  The Supabase client.
 * @param {number} year  The year to create (from loadThemeSettings).
 * @param {{event_date: string, theme_title: string, theme_desc: string}} value  From validateThemeSettings().
 * @returns {Promise<object>}  The new row, with THEME_COLUMNS.
 * @throws The PostgREST error as it came (23505 if the year got a row meanwhile), or an Error if no row came back.
 */
export async function createThemeSettings(client, year, value) {
  // Only the columns the admin may insert: the year and the three fields. id and updated_at are the database's.
  const row = { year, event_date: value.event_date, theme_title: value.theme_title, theme_desc: value.theme_desc };
  const { data, error } = await client.from(SETTINGS_TABLE).insert(row).select(THEME_COLUMNS).maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    throw new Error(`Theme: creating the ${year} event settings returned no row.`);
  }
  return data;
}

/* ------------------------------------------------------------------------- */
/* The panel                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The Theme panel's content. Shows "Loading this year's event…" until the
 * settings arrive, then the form; a failed load shows Try again.
 *
 * @param {object} context  admin.js's panel context (app.js's view context plus subpath).
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client.
 * @returns {HTMLElement}  A <div class="admin-theme">, for the shell's card.
 */
export function renderThemePanel({ doc, client }) {
  const root = create(doc, 'div', { class: 'admin-theme' });

  const load = async () => {
    root.replaceChildren(create(doc, 'p', { class: 'admin-theme-status', role: 'status' }, THEME_MESSAGE.LOADING));
    let loaded;
    try {
      loaded = await loadThemeSettings(client);
    } catch (error) {
      console.error("Theme: couldn't load this year's event settings.", error);
      root.replaceChildren(renderLoadFailed(doc, load));
      return;
    }
    root.replaceChildren(...renderLoaded(doc, client, loaded));
  };
  load();

  return root;
}

/** "Couldn't load this year's event", with Try again. role="alert": announced as it appears. */
function renderLoadFailed(doc, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, 'Try again');
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'admin-theme-load-error', role: 'alert' }, create(doc, 'p', {}, THEME_MESSAGE.LOAD_FAILED), button);
}

/** The year line, the "nothing set yet" notice if there's no row, and the form. */
function renderLoaded(doc, client, { year, settings }) {
  const intro = create(doc, 'p', { class: 'admin-theme-intro' }, `The date and theme of the ${year} event.`);
  const notice = settings ? null : create(doc, 'p', { class: 'admin-theme-notice' }, THEME_MESSAGE.NOT_SET_YET);
  const form = renderForm(doc, {
    client,
    year,
    settings,
    onCreated: () => notice?.remove(),
  });
  return [intro, notice, form].filter(Boolean);
}

/**
 * The form: date, title, description, Save. It reuses the registration
 * form's layout and field-error handling (registration.js).
 *
 * @param {Document} doc
 * @param {object} options
 * @param {object} options.client
 * @param {number} options.year  The year being edited.
 * @param {object|null} options.settings  That year's row, or null if it has none yet.
 * @param {() => void} options.onCreated  Called once the row has been created.
 */
function renderForm(doc, { client, year, settings, onCreated }) {
  // The row as last loaded or saved; null until this year has one.
  let saved = settings ? { ...settings } : null;

  const dateInput = create(doc, 'input', {
    id: ID.DATE,
    class: 'login-input admin-theme-date',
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
    // A theme name, not something the browser should offer to fill in from elsewhere.
    autocomplete: 'off',
    required: true,
    'aria-describedby': ID.TITLE_HINT,
  });
  const descriptionInput = create(doc, 'textarea', {
    id: ID.DESCRIPTION,
    class: 'login-input admin-theme-description',
    name: 'theme_desc',
    rows: DESCRIPTION_ROWS,
    'aria-describedby': ID.DESCRIPTION_HINT,
  });

  const dateError = fieldError(doc, ID.DATE_ERROR);
  const titleError = fieldError(doc, ID.TITLE_ERROR);
  const descriptionError = fieldError(doc, ID.DESCRIPTION_ERROR);
  const submit = create(doc, 'button', { type: 'submit', class: 'login-submit' }, SUBMIT_LABEL);
  // role="status": a confirmation or a failure is read out without interrupting.
  const feedback = create(doc, 'p', { class: 'login-feedback admin-theme-feedback', role: 'status' });

  // Each field, in the order the form shows them (registration.js's showFieldErrors).
  const fields = [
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

  /** Puts a row's values in the form: on first show, and after each save. */
  const fill = (row) => {
    dateInput.value = row?.event_date ?? '';
    titleInput.value = row?.theme_title ?? '';
    descriptionInput.value = row?.theme_desc ?? '';
  };

  const setBusy = (busy) => {
    submit.disabled = busy;
    submit.textContent = busy ? SUBMIT_BUSY_LABEL : SUBMIT_LABEL;
    if (busy) {
      submit.setAttribute('aria-busy', 'true');
    } else {
      submit.removeAttribute('aria-busy');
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
  // screen readers miss them, so the form checks itself (as the profile's does).
  const form = create(
    doc,
    'form',
    { class: 'registration-form admin-theme-form', novalidate: true },
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.DATE }, 'Event date'),
      dateInput,
      create(doc, 'p', { id: ID.DATE_HINT, class: 'login-hint' }, "Shown at the top of the sidebar, and on the home page for visitors who aren't signed in."),
      dateError
    ),
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.TITLE }, 'Theme title'),
      titleInput,
      create(
        doc,
        'p',
        { id: ID.TITLE_HINT, class: 'login-hint' },
        `The sidebar's heading, such as "Medieval Mayhem". Up to ${NUMBER_FORMAT.format(MAX_THEME_TITLE_LENGTH)} characters.`
      ),
      titleError
    ),
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.DESCRIPTION }, 'Theme description (optional)'),
      descriptionInput,
      create(
        doc,
        'p',
        { id: ID.DESCRIPTION_HINT, class: 'login-hint' },
        `A short blurb on how the theme applies this year. Up to ${NUMBER_FORMAT.format(MAX_THEME_DESC_LENGTH)} characters; line breaks are kept.`
      ),
      descriptionError
    ),
    submit,
    feedback
  );

  // A "Saved." no longer describes the form once the admin edits it again.
  form.addEventListener('input', () => {
    setFeedback();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (submit.disabled) {
      return; // Already saving.
    }
    const checked = validateThemeSettings({
      event_date: dateInput.value,
      theme_title: titleInput.value,
      theme_desc: descriptionInput.value,
    });
    setFeedback();
    showFieldErrors(fields, checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      return;
    }

    // This year's row exists: send what changed. It doesn't yet: create it with everything.
    const creating = !saved;
    const update = creating ? null : buildThemeUpdate(saved, checked.value);
    if (update && Object.keys(update).length === 0) {
      fill(saved); // Tidies stray spaces, which aren't a change.
      setFeedback(THEME_MESSAGE.NO_CHANGES, TONE.INFO);
      return;
    }

    setBusy(true);
    try {
      saved = creating ? await createThemeSettings(client, year, checked.value) : await saveThemeSettings(client, year, update);
    } catch (error) {
      // What was typed stays in the form, so trying again is one press.
      console.error("Theme: couldn't save this year's event settings.", error);
      setBusy(false);
      // A second row for the year can't be fixed by trying again: the page needs the row that now exists.
      setFeedback(creating && error?.code === UNIQUE_VIOLATION ? THEME_MESSAGE.ALREADY_CREATED : THEME_MESSAGE.SAVE_FAILED, TONE.ERROR);
      return;
    }
    setBusy(false);
    fill(saved);
    if (creating) {
      onCreated();
    }
    refreshSidebar(doc, client);
    setFeedback(THEME_MESSAGE.SAVED, TONE.SUCCESS);
  });

  fill(saved);
  return form;
}

/**
 * Swaps the sidebar beside the panel for a new one, which reads the settings
 * again, so the admin sees a save at once (see WHEN EVERYONE SEES IT). The
 * sidebar never throws, and shows its own message if that read fails. With no
 * sidebar on the page (the panel drawn on its own, as in tests) it does nothing.
 * app.js keeps no reference to the old sidebar: it finds the page slot by class
 * each time, so replacing the element is safe.
 */
function refreshSidebar(doc, client) {
  doc.getElementById(SIDEBAR_ID)?.replaceWith(renderSidebar({ doc, client }));
}
