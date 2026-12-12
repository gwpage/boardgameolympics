/**
 * tests/js/test_028_new_year.js: the admin's New Year panel at
 * #/admin/new-year (ISSUE-028, ADR-045; SPEC § Yearly Lifecycle).
 *
 * Covers:
 *  1. The rules: the new year defaults to this year + 1, must be four digits,
 *     after this year and not absurdly far ahead; the confirmation matches
 *     only the year as typed in the year field; the date, title and
 *     description follow the Theme panel's rules (validateThemeSettings and
 *     its limits, reused from admin-theme.js, ADR-038).
 *  2. startNewYear: the one call it makes, start_new_year(new_year,
 *     event_date, theme_title, theme_desc), whose argument names are read
 *     out of db/migrations/009_start_new_year.sql so the two can't drift.
 *  3. The panel: loading, what it says will happen, the form, Start enabled
 *     only while the typed year matches, field errors, the call, the
 *     "started" view pointing to the Emails panel's RSVP follow-up, the
 *     sidebar redrawn, failures, a load failure.
 *  4. In the admin page: the New Year entry draws this panel, not a
 *     placeholder.
 *  5. The look: on a phone nothing is wider than the screen and every button
 *     is a 44px touch target.
 *
 * Nothing touches the network: the Supabase client is a fake that keeps the
 * event_settings rows in memory. The database's side (admin only, one
 * transaction, profiles reset, archive kept, last year's invitations
 * refused) is in tests/db/test_028_new_year.sql.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  MAX_YEARS_AHEAD,
  NEW_YEAR_TEXT,
  confirmationMatches,
  defaultNewYear,
  parseYear,
  renderNewYearPanel,
  startNewYear,
  validateNewYear,
  validateNewYearForm,
} from '../../public/js/admin-new-year.js';
import { MAX_THEME_DESC_LENGTH, MAX_THEME_TITLE_LENGTH, THEME_MESSAGE } from '../../public/js/admin-theme.js';
import { ADMIN_PANELS, adminPanelHash, renderAdmin } from '../../public/js/admin.js';
import { SIDEBAR_ID, renderSidebar } from '../../public/js/sidebar.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh, for reading the migration and the stylesheet. */
const REPO_ROOT = new URL('../../', import.meta.url);

const CURRENT_YEAR = 2026;
const NEXT_YEAR = CURRENT_YEAR + 1;
const CURRENT_YEAR_RPC = 'current_event_year';
const START_RPC = 'start_new_year';

/** Postgres's SQLSTATE for invalid_parameter_value: start_new_year's "the year must come after …". */
const INVALID_PARAMETER = '22023';

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;

/** This year's event_settings row, as the Theme panel's loader reads it. */
const THIS_YEAR_ROW = Object.freeze({
  id: '7c0e2d4a-3333-4b5c-9d6e-000000000028',
  year: CURRENT_YEAR,
  event_date: '2026-02-14',
  theme_title: 'Medieval Mayhem',
  theme_desc: 'Grab your sword.',
  updated_at: '2026-01-05T10:00:00.123456+00:00',
});

/** The id and updated_at the fake gives the new year's row. */
const NEW_ROW_ID = '7c0e2d4a-3333-4b5c-9d6e-000000000029';
const WRITE_TIME = '2026-12-07T12:00:00.000000+00:00';

/** A valid set of form values for next year. */
const NEXT_YEAR_VALUES = Object.freeze({
  new_year: String(NEXT_YEAR),
  event_date: '2027-02-13',
  theme_title: 'Space Race',
  theme_desc: 'Rockets.\nAstronauts.',
});

function adminAccount() {
  return {
    state: ACCOUNT.MEMBER,
    session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000028', email: 'robin@example.com' } },
    profile: { id: '5d1c2b3a-2222-4c3d-8e9f-000000000028', name: 'Robin', role: ROLE.ADMIN },
  };
}

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

/** A promise you settle by hand, to hold a load or a call open. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * A stand-in for the supabase-js client with the event_settings rows in
 * memory.
 *
 * current_event_year() answers the newest row's year. A read filtered by
 * year gives that year's row (the Theme panel's loader); a read ordered by
 * year gives the newest (the sidebar). start_new_year() adds the new year's
 * row and returns it, as the database does, unless `starts` overrides its
 * answers, in order; the last answer repeats. `years` does the same for
 * current_event_year(). An answer is a result, a function of the arguments
 * giving one, or a promise.
 *
 * `queries` records every call as a list of steps, e.g.
 * [['rpc', 'start_new_year', {…}]] or [['from', 'event_settings'], ['select', '…'], ['eq', 'year', 2026], ['maybeSingle']].
 */
function createFakeClient({ rows = [THIS_YEAR_ROW], years = null, starts = null } = {}) {
  const queries = [];
  const state = { rows: rows.map((row) => ({ ...row })) };
  const next = (answers) => (answers.length > 1 ? answers.shift() : answers[0]);
  const answerWith = (answer, payload) =>
    Promise.resolve()
      .then(() => answer)
      .then((settled) => (typeof settled === 'function' ? settled(payload) : settled));
  const newest = () => state.rows.reduce((best, row) => (!best || row.year > best.year ? row : best), null);

  const yearAnswers = years ? [...years] : null;
  const startAnswers = starts ? [...starts] : null;

  const defaultStart = (args) => {
    const row = {
      id: NEW_ROW_ID,
      year: args.new_year,
      event_date: args.event_date,
      theme_title: args.theme_title,
      theme_desc: args.theme_desc ?? '',
      updated_at: WRITE_TIME,
    };
    state.rows.push(row);
    return { data: { ...row }, error: null };
  };

  const builderFor = (table) => {
    const steps = [['from', table]];
    queries.push(steps);
    const builder = {};
    for (const method of ['select', 'eq', 'order', 'limit']) {
      builder[method] = (...args) => {
        steps.push([method, ...args]);
        return builder;
      };
    }
    const finish = (finalStep) => {
      steps.push([finalStep]);
      const yearFilter = steps.find((step) => step[0] === 'eq' && step[1] === 'year');
      const row = yearFilter ? state.rows.find((candidate) => candidate.year === yearFilter[2]) : newest();
      return Promise.resolve({ data: row ? { ...row } : null, error: null });
    };
    builder.maybeSingle = () => finish('maybeSingle');
    builder.single = () => finish('single');
    return builder;
  };

  return {
    queries,
    get rows() {
      return state.rows;
    },
    /** Every start_new_year call's arguments, in order. */
    starts: () => queries.filter((steps) => steps[0][0] === 'rpc' && steps[0][1] === START_RPC).map((steps) => steps[0][2]),
    rpc(name, args) {
      const steps = [['rpc', name, ...(args === undefined ? [] : [args])]];
      queries.push(steps);
      const result = () => {
        if (name === CURRENT_YEAR_RPC) {
          return answerWith(yearAnswers ? next(yearAnswers) : { data: newest()?.year ?? CURRENT_YEAR, error: null }, args);
        }
        if (name === START_RPC) {
          return answerWith(startAnswers ? next(startAnswers) : defaultStart, args);
        }
        return answerWith({ data: null, error: { code: '42883', message: `function ${name} does not exist` } }, args);
      };
      return { then: (resolve, reject) => result().then(resolve, reject), single: result, maybeSingle: result };
    },
    from: builderFor,
  };
}

/** Swaps console[method] for a recorder while `fn` runs. Returns the recorded calls. */
async function captureConsole(method, fn) {
  const original = console[method];
  const calls = [];
  console[method] = (...args) => calls.push(args);
  try {
    await fn();
  } finally {
    console[method] = original;
  }
  return calls;
}

/** Lets pending promise callbacks and zero-delay timers run. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Waits until `check()` is true, or fails after about a second. */
async function waitFor(check, what) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Puts `element` on the test page while `fn` runs, so focus and id lookups behave as in the browser. */
async function attached(element, fn) {
  document.body.append(element);
  try {
    await fn();
  } finally {
    element.remove();
  }
}

/** The view context admin.js gives the panel: app.js's, plus subpath. */
function panelContext({ client = createFakeClient(), account = adminAccount() } = {}) {
  return {
    doc: document,
    client,
    account,
    route: { page: PAGE.ADMIN, subpath: ['new-year'], known: true },
    subpath: [],
    retry: () => {
      throw new Error('the New Year panel must not reload the whole page: it would wipe the "started" message');
    },
    onLeave: () => {},
    logOut: () => {},
  };
}

/** Renders the panel and waits for the form. */
async function renderLoaded(context = panelContext()) {
  const root = renderNewYearPanel(context);
  await waitFor(() => root.querySelector('form'), 'the New Year form');
  return root;
}

/** The panel's parts. */
function parts(root) {
  return {
    form: root.querySelector('form'),
    year: root.querySelector('input[name="new_year"]'),
    date: root.querySelector('input[name="event_date"]'),
    title: root.querySelector('input[name="theme_title"]'),
    description: root.querySelector('textarea[name="theme_desc"]'),
    confirm: root.querySelector('input[name="confirm_year"]'),
    start: root.querySelector('button[type="submit"]'),
    feedback: root.querySelector('.admin-new-year-feedback'),
    done: root.querySelector('.admin-new-year-done'),
  };
}

/** A field's label text. */
function labelOf(root, field) {
  return root.querySelector(`label[for="${field.id}"]`)?.textContent ?? '';
}

/** The visible error text for a field, read through the field's aria-describedby. */
function describedErrors(element) {
  const ids = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids
    .map((id) => element.ownerDocument.getElementById(id))
    .filter((node) => node && !node.hidden && node.classList.contains('login-field-error'))
    .map((node) => node.textContent);
}

function submit(form) {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/** Types into a field as a person would: the value changes and an input event fires. */
function type(input, value) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Fills the form with valid values for next year (the year field is already next year by default). */
function fillValid(page, values = NEXT_YEAR_VALUES) {
  type(page.year, values.new_year);
  type(page.date, values.event_date);
  type(page.title, values.theme_title);
  type(page.description, values.theme_desc);
}

/** Runs `fn` and returns what it threw, or null. */
async function caught(fn) {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  return null;
}

/* ------------------------------------------------------------------------- */
/* 1. The rules                                                              */
/* ------------------------------------------------------------------------- */

describe('admin new year: the rules', () => {
  it('the new year defaults to this year + 1', () => {
    assertEqual(defaultNewYear(2026), 2027);
    assertEqual(defaultNewYear(2099), 2100);
  });

  it('parseYear takes four digits, with spaces around them, and nothing else', () => {
    assertEqual(parseYear('2027'), 2027);
    assertEqual(parseYear(' 2027 '), 2027);
    for (const text of ['', '   ', '27', '20270', '2027.0', '2o27', '+2027', '-2027', '2,027', '2027a', '２０２７', null, undefined, 2027]) {
      assertEqual(parseYear(text), null, JSON.stringify(text));
    }
  });

  it('the confirmation matches only the year in the year field, exactly, ignoring spaces around either', () => {
    assertEqual(confirmationMatches('2027', '2027'), true);
    assertEqual(confirmationMatches(' 2027 ', '2027  '), true);
    assertEqual(confirmationMatches('2028', '2027'), false, 'another year');
    assertEqual(confirmationMatches('202', '2027'), false, 'half typed');
    assertEqual(confirmationMatches('20277', '2027'), false, 'one too many');
    assertEqual(confirmationMatches('', '2027'), false, 'nothing typed');
    assertEqual(confirmationMatches('2027', ''), false, 'no year to match');
    assertEqual(confirmationMatches('', ''), false, 'nothing matches nothing');
    assertEqual(confirmationMatches('next', 'next'), false, 'only a year can be confirmed');
    assertEqual(confirmationMatches(undefined, '2027'), false);
    assertEqual(confirmationMatches('2027', undefined), false);
  });

  it('the new year must come after this year, and at most a few years ahead (a typo guard)', () => {
    assertEqual(validateNewYear('2027', CURRENT_YEAR), { ok: true, value: 2027 });
    assertEqual(validateNewYear(' 2028 ', CURRENT_YEAR), { ok: true, value: 2028 }, 'a skipped year is fine');
    assertEqual(validateNewYear(String(CURRENT_YEAR + MAX_YEARS_AHEAD), CURRENT_YEAR).ok, true, 'the furthest allowed');
    assert(MAX_YEARS_AHEAD >= 2 && MAX_YEARS_AHEAD <= 10, `MAX_YEARS_AHEAD is ${MAX_YEARS_AHEAD}`);

    assertEqual(validateNewYear('2026', CURRENT_YEAR), { ok: false, error: NEW_YEAR_TEXT.yearNotAfter(CURRENT_YEAR) }, 'this year again');
    assertEqual(validateNewYear('2025', CURRENT_YEAR), { ok: false, error: NEW_YEAR_TEXT.yearNotAfter(CURRENT_YEAR) }, 'an earlier year');
    assertEqual(validateNewYear(String(CURRENT_YEAR + MAX_YEARS_AHEAD + 1), CURRENT_YEAR), {
      ok: false,
      error: NEW_YEAR_TEXT.yearTooFar(CURRENT_YEAR),
    });
    assertEqual(validateNewYear('2207', CURRENT_YEAR).error, NEW_YEAR_TEXT.yearTooFar(CURRENT_YEAR), '2207 for 2027');
    for (const text of ['', '27', 'next year', '2027.5', undefined]) {
      assertEqual(validateNewYear(text, CURRENT_YEAR), { ok: false, error: NEW_YEAR_TEXT.yearInvalid(CURRENT_YEAR) }, JSON.stringify(text));
    }
  });

  it('the messages name the years they mean', () => {
    assert(NEW_YEAR_TEXT.yearNotAfter(2026).includes('2026'), NEW_YEAR_TEXT.yearNotAfter(2026));
    assert(NEW_YEAR_TEXT.yearInvalid(2026).includes('2027'), 'the example is next year');
    assert(NEW_YEAR_TEXT.yearTooFar(2026).includes('2027'), 'points to the usual year');
  });

  it("validateNewYearForm checks every field at once, with the database's argument names as keys", () => {
    assertEqual(validateNewYearForm({ ...NEXT_YEAR_VALUES, theme_title: '  Space Race ', theme_desc: '\n Rockets.\n' }, CURRENT_YEAR), {
      ok: true,
      value: { new_year: 2027, event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: 'Rockets.' },
    });
    assertEqual(validateNewYearForm({ new_year: '2026', event_date: '', theme_title: ' ', theme_desc: '' }, CURRENT_YEAR), {
      ok: false,
      errors: {
        new_year: NEW_YEAR_TEXT.yearNotAfter(CURRENT_YEAR),
        event_date: THEME_MESSAGE.DATE_REQUIRED,
        theme_title: THEME_MESSAGE.TITLE_REQUIRED,
      },
    });
    assertEqual(validateNewYearForm(undefined, CURRENT_YEAR).ok, false, 'nothing given is not valid');
  });

  it("the date, title and description follow the Theme panel's rules and limits (validateThemeSettings, ADR-038)", () => {
    const check = (overrides) => validateNewYearForm({ ...NEXT_YEAR_VALUES, ...overrides }, CURRENT_YEAR);
    assertEqual(check({ event_date: '2027-02-30' }).errors, { event_date: THEME_MESSAGE.DATE_INVALID });
    assertEqual(check({ event_date: '0099-12-31' }).errors, { event_date: THEME_MESSAGE.DATE_INVALID }, "a year the sidebar can't show");
    assert(check({ theme_title: '🎲'.repeat(MAX_THEME_TITLE_LENGTH) }).ok, 'the title limit counts code points');
    assertEqual(check({ theme_title: 't'.repeat(MAX_THEME_TITLE_LENGTH + 1) }).errors, { theme_title: THEME_MESSAGE.TITLE_TOO_LONG });
    assertEqual(check({ theme_desc: 'd'.repeat(MAX_THEME_DESC_LENGTH + 1) }).errors, { theme_desc: THEME_MESSAGE.DESC_TOO_LONG });
    assertEqual(check({ theme_desc: '   ' }).value.theme_desc, '', 'the description is optional');
    // No rule ties the date to the year (ADR-038): an event can fall early in the next calendar year.
    assert(check({ event_date: '2028-01-08' }).ok, 'a date in the following January is fine');
  });

  it("start_new_year's arguments in the migration are the keys the panel sends", async () => {
    const response = await fetch(new URL('db/migrations/009_start_new_year.sql', REPO_ROOT));
    assert(response.ok, `the migration can be read (HTTP ${response.status})`);
    const sql = await response.text();
    const signature = /create or replace function public\.start_new_year\(([^)]*)\)/i.exec(sql);
    assert(signature, 'the migration creates public.start_new_year(…)');
    const names = signature[1]
      .split(',')
      .map((argument) => argument.trim().split(/\s+/)[0])
      .filter(Boolean);
    assertEqual(names, Object.keys(validateNewYearForm(NEXT_YEAR_VALUES, CURRENT_YEAR).value));
  });
});

/* ------------------------------------------------------------------------- */
/* 2. startNewYear                                                           */
/* ------------------------------------------------------------------------- */

describe('admin new year: startNewYear', () => {
  const value = Object.freeze({ new_year: 2027, event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: '' });

  it('calls start_new_year once, with the year, date, title and description, and returns the new row', async () => {
    const client = createFakeClient();
    const row = await startNewYear(client, value);
    assertEqual(client.queries, [[['rpc', START_RPC, { ...value }]]]);
    assertEqual(row, { id: NEW_ROW_ID, year: 2027, event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: '', updated_at: WRITE_TIME });
  });

  it('sends only those four, whatever else the value carries', async () => {
    const client = createFakeClient();
    await startNewYear(client, { ...value, id: 'x', year: 1999, confirm_year: '2027', updated_at: 'y' });
    assertEqual(client.starts(), [{ ...value }]);
  });

  it('throws a refusal as it came, so the panel can tell "already started" from other failures', async () => {
    for (const refusal of [
      { code: INVALID_PARAMETER, message: 'start_new_year: the new year must come after 2027, not 2027' },
      { code: '42501', message: 'start_new_year: only an active admin may start a new year' },
      { code: '', message: 'TypeError: Failed to fetch' },
    ]) {
      const error = await caught(() => startNewYear(createFakeClient({ starts: [{ data: null, error: refusal }] }), value));
      assert(error === refusal, `the PostgREST error itself (${refusal.code || 'network'})`);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The panel                                                              */
/* ------------------------------------------------------------------------- */

describe('admin new year: the panel', () => {
  it('shows "Loading" until this year is known, then says what will happen and shows the form', async () => {
    const hold = deferred();
    const client = createFakeClient({ years: [hold.promise] });
    const root = renderNewYearPanel(panelContext({ client }));
    assertEqual(root.querySelector('form'), null, 'no form until the year is known');
    assertEqual(root.querySelector('[role="status"]')?.textContent, NEW_YEAR_TEXT.LOADING);
    assertEqual(root.querySelector('h2, h1'), null, "the shell draws the panel's heading, not the panel");

    hold.resolve({ data: CURRENT_YEAR, error: null });
    await waitFor(() => root.querySelector('form'), 'the form');
    assertEqual(client.queries[0], [['rpc', CURRENT_YEAR_RPC]], 'asks current_event_year() first');
    assertEqual(client.starts(), [], 'nothing is started by opening the panel');
    assert(root.textContent.includes(NEW_YEAR_TEXT.intro(CURRENT_YEAR)), 'the intro names this year');
    for (const line of NEW_YEAR_TEXT.effects(CURRENT_YEAR)) {
      assert(root.textContent.includes(line), `says: ${line}`);
    }
    assertEqual(root.querySelector('[role="status"]:not(.admin-new-year-feedback)'), null, 'no loading message once loaded');
  });

  it('what it says will happen covers the archive, the reset, the accounts, last year\'s invitations, and no undo', () => {
    const effects = NEW_YEAR_TEXT.effects(CURRENT_YEAR).join(' ');
    for (const words of [/messages/i, /claims/i, /invitations/i, /country/i, /flag/i, /no response/i, /account/i, /undone/i, String(CURRENT_YEAR)]) {
      assert(typeof words === 'string' ? effects.includes(words) : words.test(effects), `mentions ${words}`);
    }
  });

  it('the year field starts at this year + 1; the date and theme start empty; the confirmation starts empty', async () => {
    const page = parts(await renderLoaded());
    assertEqual(page.year.value, String(NEXT_YEAR));
    assertEqual([page.date.value, page.title.value, page.description.value, page.confirm.value], ['', '', '', '']);
    assertEqual(page.date.type, 'date');
  });

  it('every field has a label, and nothing has a maxlength that would count an emoji as two', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    for (const field of [page.year, page.date, page.title, page.description, page.confirm]) {
      assert(field.id && labelOf(root, field).trim(), `${field.name}: has a label`);
      assertEqual(field.hasAttribute('maxlength'), false, `${field.name}: no maxlength`);
    }
    assertEqual(page.confirm.getAttribute('autocomplete'), 'off', "the browser doesn't offer to fill in the confirmation");
  });

  it('Start is enabled only while the typed year matches the year field', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    assertEqual(page.start.disabled, true, 'nothing typed yet');
    type(page.confirm, '2026');
    assertEqual(page.start.disabled, true, 'this year is not the new year');
    type(page.confirm, '202');
    assertEqual(page.start.disabled, true, 'half typed');
    type(page.confirm, String(NEXT_YEAR));
    assertEqual(page.start.disabled, false, 'it matches');
    type(page.year, '2028');
    assertEqual(page.start.disabled, true, 'the year changed, so the confirmation no longer matches');
    type(page.confirm, '2028');
    assertEqual(page.start.disabled, false, 'it matches again');
    type(page.confirm, '');
    assertEqual(page.start.disabled, true, 'cleared');
  });

  it('the confirmation and the button name the year being started, and follow the year field', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    assertEqual(labelOf(root, page.confirm), NEW_YEAR_TEXT.confirmLabel(String(NEXT_YEAR)));
    assert(labelOf(root, page.confirm).includes(String(NEXT_YEAR)), labelOf(root, page.confirm));
    assertEqual(page.start.textContent, NEW_YEAR_TEXT.startLabel(String(NEXT_YEAR)));
    assert(page.start.textContent.includes(String(NEXT_YEAR)), page.start.textContent);

    type(page.year, '2028');
    assert(labelOf(root, page.confirm).includes('2028'), 'the label follows the year');
    assert(page.start.textContent.includes('2028'), 'so does the button');

    type(page.year, 'next');
    assertEqual(labelOf(root, page.confirm), NEW_YEAR_TEXT.confirmLabel('next'), 'no year, no number to type');
    assert(!labelOf(root, page.confirm).includes('next'), "doesn't ask the admin to type whatever is in the field");
  });

  it('a press with fields to fix shows each error by its field, focuses the first, and starts nothing', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(panelContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.confirm, String(NEXT_YEAR));
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.date), [THEME_MESSAGE.DATE_REQUIRED]);
      assertEqual(describedErrors(page.title), [THEME_MESSAGE.TITLE_REQUIRED]);
      assertEqual(page.date.getAttribute('aria-invalid'), 'true');
      assert(document.activeElement === page.date, 'focus is on the first field to fix');
      assertEqual(client.starts(), []);

      // This year in both boxes: the confirmation matches, but the year is refused.
      type(page.year, String(CURRENT_YEAR));
      type(page.confirm, String(CURRENT_YEAR));
      type(page.date, NEXT_YEAR_VALUES.event_date);
      type(page.title, NEXT_YEAR_VALUES.theme_title);
      assertEqual(page.start.disabled, false);
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.year), [NEW_YEAR_TEXT.yearNotAfter(CURRENT_YEAR)]);
      assert(document.activeElement === page.year, 'focus goes to the year');
      assertEqual(describedErrors(page.date), [], 'a fixed field loses its error');
      assertEqual(client.starts(), []);
    });
  });

  it('a submit while the confirmation doesn\'t match (Enter in a field) starts nothing', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(panelContext({ client }));
    const page = parts(root);
    fillValid(page);
    type(page.confirm, '2028');
    submit(page.form);
    await settle();
    assertEqual(client.starts(), []);
    assertEqual(page.feedback.textContent, '');
  });

  it('starting sends the year, date, title and description, then shows that the year has started', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(panelContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      fillValid(page, { ...NEXT_YEAR_VALUES, theme_title: '  Space Race  ' });
      type(page.confirm, String(NEXT_YEAR));
      submit(page.form);
      await waitFor(() => parts(root).done, 'the started view');
      const done = parts(root).done;
      assertEqual(client.starts(), [{ new_year: NEXT_YEAR, event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: 'Rockets.\nAstronauts.' }]);
      assert(done.textContent.includes(NEW_YEAR_TEXT.started(NEXT_YEAR)), 'says the year has started');
      assert(done.textContent.includes('Saturday, February 13, 2027'), 'the date, as the sidebar writes it');
      assert(done.textContent.includes('Space Race'), 'the theme');
      const heading = done.querySelector('h3');
      assertEqual(heading?.textContent, NEW_YEAR_TEXT.started(NEXT_YEAR));
      assert(document.activeElement === heading, 'focus moves to it, so a screen reader hears it');
      assertEqual(root.querySelector('form'), null, 'the form is gone, so it can\'t be pressed twice');
    });
  });

  it('the started view points to the Emails panel\'s RSVP follow-up, the Invitations panel and the Theme panel', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    fillValid(page);
    type(page.confirm, String(NEXT_YEAR));
    submit(page.form);
    await waitFor(() => parts(root).done, 'the started view');
    const links = [...parts(root).done.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    assertEqual(links, [adminPanelHash('emails'), adminPanelHash('invitations'), adminPanelHash('theme')]);
    const text = parts(root).done.textContent;
    assert(/RSVP follow-up/.test(text), 'names the RSVP follow-up');
    assert(/every active guest/i.test(text), 'says it now goes to everyone');
  });

  it('after starting, the sidebar beside the panel is redrawn with the new year, and the page is not reloaded', async () => {
    const client = createFakeClient();
    const sidebar = renderSidebar({ doc: document, client });
    await waitFor(() => !sidebar.hasAttribute('aria-busy'), 'the sidebar to load');
    assertEqual(sidebar.querySelector('.sidebar-title')?.textContent, THIS_YEAR_ROW.theme_title);
    const root = await renderLoaded(panelContext({ client }));
    const container = document.createElement('div');
    container.append(sidebar, root);
    await attached(container, async () => {
      const page = parts(root);
      fillValid(page);
      type(page.confirm, String(NEXT_YEAR));
      submit(page.form);
      await waitFor(() => parts(root).done, 'the started view');
      const fresh = document.getElementById(SIDEBAR_ID);
      assert(fresh && fresh !== sidebar, 'a new sidebar in place of the old one');
      assert(container.firstElementChild === fresh, 'in the same place');
      await waitFor(() => !fresh.hasAttribute('aria-busy'), 'the new sidebar to load');
      assertEqual(fresh.querySelector('.sidebar-date time')?.getAttribute('datetime'), '2027-02-13');
      assertEqual(fresh.querySelector('.sidebar-title')?.textContent, 'Space Race');
      assert(parts(root).done, 'the started view stays');
    });
  });

  it("forgets a flag this visit's profile page remembered, because the reset cleared it", async () => {
    const account = adminAccount();
    account.profile.flag_url = 'https://example.test/flags/robin.png';
    const root = await renderLoaded(panelContext({ account }));
    const page = parts(root);
    fillValid(page);
    type(page.confirm, String(NEXT_YEAR));
    submit(page.form);
    await waitFor(() => parts(root).done, 'the started view');
    assertEqual(account.profile.flag_url, null);

    // claim_membership's profile has no flag_url; there's nothing to forget, and a frozen profile is left alone.
    const frozen = { ...adminAccount(), profile: Object.freeze({ id: 'p', name: 'Robin', role: ROLE.ADMIN }) };
    const second = await renderLoaded(panelContext({ account: frozen }));
    fillValid(parts(second));
    type(parts(second).confirm, String(NEXT_YEAR));
    submit(parts(second).form);
    await waitFor(() => parts(second).done, 'the started view, with a frozen profile');
  });

  it('shows what the admin typed as text, never as HTML', async () => {
    const hostile = '<img src=x onerror="window.__new_year_xss = 1">';
    const root = await renderLoaded();
    const page = parts(root);
    fillValid(page, { ...NEXT_YEAR_VALUES, theme_title: hostile });
    type(page.confirm, String(NEXT_YEAR));
    submit(page.form);
    await waitFor(() => parts(root).done, 'the started view');
    assert(parts(root).done.textContent.includes(hostile), 'the title, as typed');
    assertEqual(root.querySelector('img'), null);
    assertEqual(window.__new_year_xss, undefined);
  });

  it('while starting, the button is busy and names the year, and a second press is ignored', async () => {
    const hold = deferred();
    const client = createFakeClient({ starts: [hold.promise] });
    const root = await renderLoaded(panelContext({ client }));
    const page = parts(root);
    fillValid(page);
    type(page.confirm, String(NEXT_YEAR));
    submit(page.form);
    await settle();
    assertEqual(page.start.disabled, true, 'busy');
    assertEqual(page.start.getAttribute('aria-busy'), 'true');
    assertEqual(page.start.textContent, NEW_YEAR_TEXT.starting(NEXT_YEAR));
    type(page.confirm, String(NEXT_YEAR)); // Typing again mustn't re-enable it mid-call.
    assertEqual(page.start.disabled, true, 'still busy after typing');
    submit(page.form);
    await settle();
    assertEqual(client.starts().length, 1, 'sent once');
    hold.resolve({ data: { ...THIS_YEAR_ROW, id: NEW_ROW_ID, year: NEXT_YEAR }, error: null });
    await waitFor(() => parts(root).done, 'the started view');
  });

  it('a failed start says so, logs it, keeps everything typed, and can be tried again', async () => {
    for (const failure of [
      { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } },
      { data: null, error: { message: 'start_new_year: only an active admin may start a new year', code: '42501' } },
      () => {
        throw new Error('network down');
      },
    ]) {
      const client = createFakeClient({ starts: [failure, (args) => ({ data: { ...args, id: NEW_ROW_ID, year: args.new_year }, error: null })] });
      const root = await renderLoaded(panelContext({ client }));
      const page = parts(root);
      fillValid(page);
      type(page.confirm, String(NEXT_YEAR));
      const errors = await captureConsole('error', async () => {
        submit(page.form);
        await waitFor(() => page.feedback.textContent !== '', 'the failure');
      });
      assertEqual(page.feedback.textContent, NEW_YEAR_TEXT.START_FAILED);
      assertEqual(page.feedback.dataset.tone, 'error');
      assertEqual(errors.length, 1, 'logged once');
      assertEqual(page.start.disabled, false, 'the button works again');
      assertEqual(page.start.textContent, NEW_YEAR_TEXT.startLabel(String(NEXT_YEAR)));
      assertEqual([page.title.value, page.confirm.value], [NEXT_YEAR_VALUES.theme_title, String(NEXT_YEAR)], 'what was typed is kept');
      assertEqual(parts(root).done, null, 'not started');

      submit(page.form);
      await waitFor(() => parts(root).done, 'the second try');
      assertEqual(client.starts().length, 2, 'sent again');
    }
  });

  it('if the year moved on since the panel loaded (22023), says to reload rather than to try again', async () => {
    const refusal = { code: INVALID_PARAMETER, message: 'start_new_year: the new year must come after 2027, not 2027' };
    const client = createFakeClient({ starts: [{ data: null, error: refusal }] });
    const root = await renderLoaded(panelContext({ client }));
    const page = parts(root);
    fillValid(page);
    type(page.confirm, String(NEXT_YEAR));
    await captureConsole('error', async () => {
      submit(page.form);
      await waitFor(() => page.feedback.textContent !== '', 'the failure');
    });
    assertEqual(page.feedback.textContent, NEW_YEAR_TEXT.ALREADY_STARTED);
    assert(/reload/i.test(NEW_YEAR_TEXT.ALREADY_STARTED), NEW_YEAR_TEXT.ALREADY_STARTED);
    assertEqual(page.feedback.dataset.tone, 'error');
  });

  it('typing again clears the last failure', async () => {
    const client = createFakeClient({ starts: [{ data: null, error: { code: '', message: 'TypeError: Failed to fetch' } }] });
    const root = await renderLoaded(panelContext({ client }));
    const page = parts(root);
    fillValid(page);
    type(page.confirm, String(NEXT_YEAR));
    await captureConsole('error', async () => {
      submit(page.form);
      await waitFor(() => page.feedback.textContent !== '', 'the failure');
    });
    type(page.title, 'Space Race 2');
    assertEqual(page.feedback.textContent, '');
    assertEqual(page.feedback.hasAttribute('data-tone'), false);
  });

  it('a failed load says so, logs it, offers no form, and Try again loads it again', async () => {
    const client = createFakeClient({ years: [{ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }, { data: CURRENT_YEAR, error: null }] });
    let root;
    const errors = await captureConsole('error', async () => {
      root = renderNewYearPanel(panelContext({ client }));
      await waitFor(() => root.querySelector('[role="alert"]'), 'the load failure');
    });
    const alert = root.querySelector('[role="alert"]');
    assert(alert.textContent.includes(NEW_YEAR_TEXT.LOAD_FAILED), 'says it could not load');
    assertEqual(errors.length, 1, 'logged once');
    assertEqual(root.querySelector('form'), null, "no form without knowing which year it is");

    alert.querySelector('button').click();
    await waitFor(() => root.querySelector('form'), 'the form after Try again');
    assertEqual(root.querySelector('[role="alert"]'), null, 'the failure is gone');
    assertEqual(parts(root).year.value, String(NEXT_YEAR));
  });
});

/* ------------------------------------------------------------------------- */
/* 4. In the admin page                                                      */
/* ------------------------------------------------------------------------- */

describe('admin new year: in the admin page', () => {
  it("#/admin/new-year shows this panel, not a placeholder, under the shell's one heading", async () => {
    const entry = ADMIN_PANELS.find((panel) => panel.key === 'new-year');
    assertEqual(entry?.label, 'New Year');
    assertEqual(entry.render, renderNewYearPanel);
    const view = renderAdmin(panelContext());
    const card = view.querySelector('.admin-panel[data-admin-panel="new-year"]');
    assert(card, 'the New Year panel is open');
    assertEqual(card.querySelector('.placeholder'), null, 'no placeholder');
    await waitFor(() => card.querySelector('form'), 'the form in the panel');
    assertEqual(card.querySelectorAll('h2').length, 1, "only the shell's heading");
  });
});

/* ------------------------------------------------------------------------- */
/* 5. The look                                                               */
/* ------------------------------------------------------------------------- */

describe('admin new year: layout', () => {
  /**
   * Renders the loaded panel (form, or started view) in an iframe of the
   * given width with styles.css, inside the card admin.js puts it in, and
   * measures it.
   */
  async function panelAt(width, { started = false } = {}) {
    const root = await renderLoaded();
    if (started) {
      fillValid(parts(root));
      type(parts(root).confirm, String(NEXT_YEAR));
      submit(parts(root).form);
      await waitFor(() => parts(root).done, 'the started view');
    } else {
      type(parts(root).confirm, String(NEXT_YEAR));
    }
    const card = document.createElement('section');
    card.className = 'admin-panel';
    card.append(root);
    const frame = document.createElement('iframe');
    frame.style.width = `${width}px`;
    try {
      const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
      assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
      document.body.append(frame);
      const doc = frame.contentDocument;
      const style = doc.createElement('style');
      style.textContent = await response.text();
      doc.head.append(style);
      doc.body.append(doc.adoptNode(card));
      const visible = (element) => element.getClientRects().length > 0;
      const touchTargets = [...root.querySelectorAll('button, .admin-new-year-done a')].filter(visible);
      return {
        pageOverflows: doc.documentElement.scrollWidth > width,
        targetHeights: touchTargets.map((element) => element.getBoundingClientRect().height),
        fieldsFit: [...root.querySelectorAll('input, textarea')].filter(visible).every((field) => field.getBoundingClientRect().right <= width),
      };
    } finally {
      frame.remove();
    }
  }

  it('on a phone the form fits the screen, and Start is a 44px touch target', async () => {
    const { pageOverflows, targetHeights, fieldsFit } = await panelAt(PHONE_WIDTH_PX);
    assertEqual(pageOverflows, false, 'nothing is wider than the phone');
    assertEqual(fieldsFit, true, 'every field fits');
    assertEqual(targetHeights.length, 1, 'one button: Start');
    assert(targetHeights[0] >= MIN_TOUCH_TARGET_PX, `Start is ${targetHeights[0]}px tall`);
  });

  it('on a phone the started view fits, and its links are 44px touch targets', async () => {
    const { pageOverflows, targetHeights } = await panelAt(PHONE_WIDTH_PX, { started: true });
    assertEqual(pageOverflows, false, 'nothing is wider than the phone');
    assertEqual(targetHeights.length, 3, 'three links');
    for (const height of targetHeights) {
      assert(height >= MIN_TOUCH_TARGET_PX, `a link is ${height}px tall`);
    }
  });
});
