/**
 * tests/js/test_025_admin_theme.js: the admin's Theme panel at #/admin/theme
 * (ISSUE-025, ADR-038).
 *
 * Covers:
 *  1. validateThemeSettings: the date is required and must be a real date
 *     the sidebar can show; the title is required and at most 100
 *     characters; the description at most 1,000. Characters are counted as
 *     Postgres's char_length counts them. The limits are checked against
 *     the database's own checks in db/migrations/001_schema.sql.
 *  2. buildThemeUpdate: only what changed, and only the date, title and
 *     description, the columns the admin may update (002_rls.sql). Never the
 *     year.
 *  3. loadThemeSettings, saveThemeSettings and createThemeSettings: the
 *     queries they send for this year's event_settings row, and how
 *     failures come back.
 *  4. The panel: loading, the prefilled form, field errors, saving, the
 *     confirmation, failures, and a year with nothing set yet.
 *  5. In the admin page, and the sidebar: the Theme panel replaces its
 *     placeholder, and the sidebar shows what the panel saved the next time
 *     it loads (A9), without the panel touching the sidebar already showing.
 *
 * Nothing touches the network: the Supabase client is a fake that keeps one
 * event_settings row in memory. The database's side (only the admin may
 * update or create the row, the year can't change, updated_at is bumped, an
 * over-long title is refused) is in tests/db/test_025_event_settings.sql.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  MAX_THEME_DESC_LENGTH,
  MAX_THEME_TITLE_LENGTH,
  THEME_COLUMNS,
  THEME_MESSAGE,
  buildThemeUpdate,
  createThemeSettings,
  loadThemeSettings,
  renderThemePanel,
  saveThemeSettings,
  validateThemeSettings,
} from '../../public/js/admin-theme.js';
import { renderAdmin } from '../../public/js/admin.js';
import { renderSidebar } from '../../public/js/sidebar.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh, for reading the migration. */
const REPO_ROOT = new URL('../../', import.meta.url);

const YEAR = 2026;
const TABLE = 'event_settings';
const CURRENT_YEAR_RPC = 'current_event_year';

/** This year's row as the panel reads it. */
const ROW = Object.freeze({
  id: '7c0e2d4a-3333-4b5c-9d6e-000000000025',
  year: YEAR,
  event_date: '2026-02-14',
  theme_title: 'Medieval Mayhem',
  theme_desc: 'Grab your sword.\nCostumes welcome.',
  updated_at: '2026-01-05T10:00:00.123456+00:00',
});

/** The id the fake gives a row the panel creates. */
const NEW_ROW_ID = '7c0e2d4a-3333-4b5c-9d6e-000000000026';

/** What the fake stamps as updated_at on a write, like the set_updated_at trigger. */
const WRITE_TIME = '2026-12-06T12:00:00.000000+00:00';

/** The columns `authenticated` may update on event_settings (002_rls.sql). */
const ADMIN_UPDATABLE_COLUMNS = ['event_date', 'theme_title', 'theme_desc'];

/** The columns `authenticated` may insert (002_rls.sql). */
const ADMIN_INSERTABLE_COLUMNS = ['year', 'event_date', 'theme_title', 'theme_desc'];

const ADMIN_ACCOUNT = Object.freeze({
  state: ACCOUNT.MEMBER,
  session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000025', email: 'robin@example.com' } },
  profile: { id: '5d1c2b3a-2222-4c3d-8e9f-000000000025', name: 'Robin', role: ROLE.ADMIN },
});

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

/** A promise you settle by hand, to hold a load or save open. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * A stand-in for the supabase-js client with one event_settings row kept in
 * memory, so what the panel saves is what the sidebar then reads.
 *
 * `row` is the stored row (null: nothing set for this year yet). By default
 * an update of the row's year changes it and returns it with a new
 * updated_at, an insert creates it (or fails with 23505 if it exists, like
 * the year's unique key), and reads return it, as PostgREST would.
 * `years`, `loads`, `saves` and `inserts` override the answers to
 * current_event_year(), reads, updates and inserts, in order; the last
 * answer of each repeats. An answer is a result, a function of the payload
 * giving one, or a promise.
 *
 * `queries` records every call as a list of steps, e.g.
 * [['from', 'event_settings'], ['select', '…'], ['eq', 'year', 2026], ['maybeSingle']].
 */
function createFakeClient({ year = YEAR, row = ROW, years = null, loads = null, saves = null, inserts = null } = {}) {
  const queries = [];
  const state = { row: row ? { ...row } : null };
  const next = (answers) => (answers.length > 1 ? answers.shift() : answers[0]);
  const answerWith = (answer, payload) =>
    Promise.resolve()
      .then(() => answer)
      .then((settled) => (typeof settled === 'function' ? settled(payload) : settled));

  const yearAnswers = years ? [...years] : [{ data: year, error: null }];
  const loadAnswers = loads ? [...loads] : null;
  const saveAnswers = saves ? [...saves] : null;
  const insertAnswers = inserts ? [...inserts] : null;

  const defaultRead = (steps) => {
    const yearFilter = steps.find((step) => step[0] === 'eq' && step[1] === 'year');
    const matches = state.row && (!yearFilter || state.row.year === yearFilter[2]);
    return { data: matches ? { ...state.row } : null, error: null };
  };
  const defaultUpdate = (steps, update) => {
    const yearFilter = steps.find((step) => step[0] === 'eq' && step[1] === 'year');
    if (!state.row || !yearFilter || state.row.year !== yearFilter[2]) {
      return { data: null, error: null }; // Matched no row, as PostgREST reports it.
    }
    state.row = { ...state.row, ...update, updated_at: WRITE_TIME };
    return { data: { ...state.row }, error: null };
  };
  const defaultInsert = (values) => {
    if (state.row && state.row.year === values.year) {
      return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "event_settings_year_key"' } };
    }
    state.row = { id: NEW_ROW_ID, theme_desc: '', ...values, updated_at: WRITE_TIME };
    return { data: { ...state.row }, error: null };
  };

  const builderFor = (table) => {
    const steps = [['from', table]];
    queries.push(steps);
    const builder = {};
    for (const method of ['select', 'eq', 'order', 'limit', 'update', 'insert']) {
      builder[method] = (...args) => {
        steps.push([method, ...args]);
        return builder;
      };
    }
    const finish = (finalStep) => {
      steps.push([finalStep]);
      const update = steps.find((step) => step[0] === 'update')?.[1];
      const insert = steps.find((step) => step[0] === 'insert')?.[1];
      if (update) {
        return answerWith(saveAnswers ? next(saveAnswers) : (payload) => defaultUpdate(steps, payload), update);
      }
      if (insert) {
        return answerWith(insertAnswers ? next(insertAnswers) : defaultInsert, insert);
      }
      return answerWith(loadAnswers ? next(loadAnswers) : () => defaultRead(steps), null);
    };
    builder.maybeSingle = () => finish('maybeSingle');
    builder.single = () => finish('single');
    return builder;
  };

  return {
    queries,
    get row() {
      return state.row;
    },
    /** Every update's values, in order. */
    updates: () => queries.map((steps) => steps.find((step) => step[0] === 'update')?.[1]).filter(Boolean),
    /** Every insert's values, in order. */
    inserts: () => queries.map((steps) => steps.find((step) => step[0] === 'insert')?.[1]).filter(Boolean),
    rpc(name, args) {
      const steps = [['rpc', name, ...(args === undefined ? [] : [args])]];
      queries.push(steps);
      const result = () => answerWith(name === CURRENT_YEAR_RPC ? next(yearAnswers) : { data: null, error: null }, args);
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

/** Puts `element` on the test page while `fn` runs, so focus and aria-describedby lookups behave as in the browser. */
async function attached(element, fn) {
  document.body.append(element);
  try {
    await fn();
  } finally {
    element.remove();
  }
}

/** The view context admin.js gives the panel: app.js's, plus subpath. */
function themeContext({ client = createFakeClient() } = {}) {
  return {
    doc: document,
    client,
    account: ADMIN_ACCOUNT,
    route: { page: PAGE.ADMIN, subpath: ['theme'], known: true },
    subpath: [],
    retry: () => {},
    onLeave: () => {},
    logOut: () => {},
  };
}

/** Renders the panel and waits for the form. */
async function renderLoaded(context = themeContext()) {
  const root = renderThemePanel(context);
  await waitFor(() => root.querySelector('form'), 'the theme form');
  return root;
}

/** The panel's parts. */
function parts(root) {
  return {
    form: root.querySelector('form'),
    date: root.querySelector('input[name="event_date"]'),
    title: root.querySelector('input[name="theme_title"]'),
    description: root.querySelector('textarea[name="theme_desc"]'),
    submit: root.querySelector('button[type="submit"]'),
    feedback: root.querySelector('.admin-theme-feedback'),
    notice: root.querySelector('.admin-theme-notice'),
  };
}

/** The visible error text for a field, read through the field's aria-describedby. */
function describedErrors(element) {
  const ids = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids
    .map((id) => element.ownerDocument.getElementById(id))
    .filter((node) => node && !node.hidden && node.classList.contains('login-field-error'))
    .map((node) => node.textContent);
}

/** Everything a field's aria-describedby points at, as text. */
function describedText(element) {
  const ids = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => element.ownerDocument.getElementById(id)?.textContent ?? '').join(' ');
}

function submit(form) {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/** Types into a field as a person would: the value changes and an input event fires. */
function type(input, value) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Submits and waits for the feedback line to say something. */
async function submitAndWait(root) {
  const { form, feedback } = parts(root);
  submit(form);
  await waitFor(() => feedback.textContent !== '', 'the feedback line');
}

/** Whatever validateThemeSettings is given: a valid set unless overridden. */
function fields(overrides = {}) {
  return { event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: 'Rockets.', ...overrides };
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
/* 1. validateThemeSettings                                                  */
/* ------------------------------------------------------------------------- */

describe('admin theme: validateThemeSettings', () => {
  it('accepts a date, title and description, trimmed, under the column names the database uses', () => {
    assertEqual(validateThemeSettings({ event_date: ' 2027-02-13 ', theme_title: '  Space Race ', theme_desc: '\n Rockets.\nAstronauts. \n' }), {
      ok: true,
      value: { event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: 'Rockets.\nAstronauts.' },
    });
  });

  it('the date is required', () => {
    for (const eventDate of ['', '   ', undefined, null]) {
      assertEqual(validateThemeSettings(fields({ event_date: eventDate })), { ok: false, errors: { event_date: THEME_MESSAGE.DATE_REQUIRED } }, JSON.stringify(eventDate));
    }
  });

  it('the date must be a real date, written as the date field and the database write it', () => {
    for (const eventDate of ['2027-02-30', '2027-13-01', '2027-00-10', '2026-02-29', '2027-2-3', '2027/02/13', '13/02/2027', 'Feb 13 2027', 'tomorrow', '20270-02-13', '2027-02-13T00:00']) {
      assertEqual(validateThemeSettings(fields({ event_date: eventDate })).errors, { event_date: THEME_MESSAGE.DATE_INVALID }, eventDate);
    }
    for (const eventDate of ['2027-02-13', '2028-02-29', '2026-12-31']) {
      assert(validateThemeSettings(fields({ event_date: eventDate })).ok, `${eventDate} is fine`);
    }
  });

  it("refuses a date the sidebar couldn't show (years 0000–0099), so a saved date never breaks it", () => {
    for (const eventDate of ['0000-01-01', '0025-02-15', '0099-12-31']) {
      assertEqual(validateThemeSettings(fields({ event_date: eventDate })).errors, { event_date: THEME_MESSAGE.DATE_INVALID }, eventDate);
    }
  });

  it('the title is required: blank or only spaces and line breaks is refused, as the database refuses it', () => {
    for (const title of ['', '   ', '\n\t ', undefined, null]) {
      assertEqual(validateThemeSettings(fields({ theme_title: title })), { ok: false, errors: { theme_title: THEME_MESSAGE.TITLE_REQUIRED } }, JSON.stringify(title));
    }
  });

  it('the title is at most 100 characters, counted as Postgres counts them (an emoji is one)', () => {
    assertEqual(MAX_THEME_TITLE_LENGTH, 100);
    assert(validateThemeSettings(fields({ theme_title: 't'.repeat(100) })).ok, '100 characters pass');
    assert(validateThemeSettings(fields({ theme_title: '🎲'.repeat(100) })).ok, '100 emoji pass (code points, not UTF-16 units)');
    assert(validateThemeSettings(fields({ theme_title: `  ${'t'.repeat(100)}  ` })).ok, 'counted after trimming');
    assertEqual(validateThemeSettings(fields({ theme_title: 't'.repeat(101) })).errors, { theme_title: THEME_MESSAGE.TITLE_TOO_LONG });
    assertEqual(validateThemeSettings(fields({ theme_title: '🎲'.repeat(101) })).errors, { theme_title: THEME_MESSAGE.TITLE_TOO_LONG });
  });

  it('the description is optional: blank is saved as empty, which the database allows', () => {
    for (const description of ['', '  \n ', undefined, null]) {
      const checked = validateThemeSettings(fields({ theme_desc: description }));
      assert(checked.ok, `${JSON.stringify(description)} is fine`);
      assertEqual(checked.value.theme_desc, '', `${JSON.stringify(description)} is saved as ''`);
    }
  });

  it('the description is at most 1,000 characters, counted as Postgres counts them, keeping its line breaks', () => {
    assertEqual(MAX_THEME_DESC_LENGTH, 1000);
    assert(validateThemeSettings(fields({ theme_desc: 'd'.repeat(1000) })).ok, '1,000 characters pass');
    assert(validateThemeSettings(fields({ theme_desc: '🎲'.repeat(1000) })).ok, '1,000 emoji pass');
    assert(validateThemeSettings(fields({ theme_desc: `\n${'d'.repeat(1000)}\n` })).ok, 'counted after trimming');
    assertEqual(validateThemeSettings(fields({ theme_desc: 'd'.repeat(1001) })).errors, { theme_desc: THEME_MESSAGE.DESC_TOO_LONG });
    assertEqual(validateThemeSettings(fields({ theme_desc: '🎲'.repeat(1001) })).errors, { theme_desc: THEME_MESSAGE.DESC_TOO_LONG });
    assertEqual(validateThemeSettings(fields({ theme_desc: 'One.\n\nTwo.' })).value.theme_desc, 'One.\n\nTwo.');
  });

  it('reports every field that needs fixing at once', () => {
    assertEqual(validateThemeSettings({ event_date: '', theme_title: ' ', theme_desc: 'd'.repeat(1001) }), {
      ok: false,
      errors: { event_date: THEME_MESSAGE.DATE_REQUIRED, theme_title: THEME_MESSAGE.TITLE_REQUIRED, theme_desc: THEME_MESSAGE.DESC_TOO_LONG },
    });
    assertEqual(validateThemeSettings().ok, false, 'nothing given is not valid');
  });

  it("the limits are the database's own: event_settings' checks in db/migrations/001_schema.sql", async () => {
    const response = await fetch(new URL('db/migrations/001_schema.sql', REPO_ROOT));
    assert(response.ok, `the migration can be read (HTTP ${response.status})`);
    const sql = await response.text();
    const titleLimit = /char_length\(theme_title\)\s*<=\s*(\d+)/.exec(sql);
    const descLimit = /char_length\(theme_desc\)\s*<=\s*(\d+)/.exec(sql);
    assert(titleLimit && descLimit, 'both checks are in the migration');
    assertEqual(Number(titleLimit[1]), MAX_THEME_TITLE_LENGTH, 'title limit');
    assertEqual(Number(descLimit[1]), MAX_THEME_DESC_LENGTH, 'description limit');
    // char_length counts code points, which is what the panel counts too.
    assert(!/length\(theme_(title|desc)\)/.test(sql.replaceAll(/char_length\(theme_(title|desc)\)/g, '')), 'counted with char_length only');
  });

  it("the messages name the limits they enforce", () => {
    assert(THEME_MESSAGE.TITLE_TOO_LONG.includes('100'), THEME_MESSAGE.TITLE_TOO_LONG);
    assert(THEME_MESSAGE.DESC_TOO_LONG.includes('1,000'), THEME_MESSAGE.DESC_TOO_LONG);
  });
});

/* ------------------------------------------------------------------------- */
/* 2. buildThemeUpdate                                                       */
/* ------------------------------------------------------------------------- */

describe('admin theme: buildThemeUpdate', () => {
  const value = { event_date: ROW.event_date, theme_title: ROW.theme_title, theme_desc: ROW.theme_desc };

  it('includes only the fields that changed', () => {
    assertEqual(buildThemeUpdate(ROW, { ...value, event_date: '2026-02-21' }), { event_date: '2026-02-21' });
    assertEqual(buildThemeUpdate(ROW, { ...value, theme_title: 'Space Race' }), { theme_title: 'Space Race' });
    assertEqual(buildThemeUpdate(ROW, { ...value, theme_desc: '' }), { theme_desc: '' });
    assertEqual(buildThemeUpdate(ROW, { event_date: '2027-02-13', theme_title: 'Space Race', theme_desc: 'Rockets.' }), {
      event_date: '2027-02-13',
      theme_title: 'Space Race',
      theme_desc: 'Rockets.',
    });
  });

  it('nothing changed → an empty update', () => {
    assertEqual(buildThemeUpdate(ROW, value), {});
  });

  it('a field left out is not sent, never as null (all three columns are NOT NULL)', () => {
    assertEqual(buildThemeUpdate(ROW, { theme_title: 'Space Race' }), { theme_title: 'Space Race' });
    assertEqual(buildThemeUpdate(ROW, {}), {});
  });

  it("never includes the year, id or updated_at, whatever the inputs carry: the admin may update only the date, title and description", () => {
    const update = buildThemeUpdate(ROW, { ...value, theme_title: 'Space Race', year: YEAR + 1, id: NEW_ROW_ID, updated_at: WRITE_TIME });
    assertEqual(update, { theme_title: 'Space Race' });
    const everything = buildThemeUpdate({}, { event_date: '2027-02-13', theme_title: 'T', theme_desc: 'D', year: 1, id: 'x', updated_at: 'y' });
    assertEqual(Object.keys(everything).sort(), [...ADMIN_UPDATABLE_COLUMNS].sort());
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The database calls                                                     */
/* ------------------------------------------------------------------------- */

describe('admin theme: loading and saving', () => {
  it('THEME_COLUMNS lists what the panel needs, and never *', () => {
    const columns = THEME_COLUMNS.split(',');
    assert(!columns.includes('*'), 'no select=*');
    for (const needed of ['year', 'event_date', 'theme_title', 'theme_desc', 'updated_at']) {
      assert(columns.includes(needed), `reads ${needed}`);
    }
  });

  it("loadThemeSettings asks current_event_year() for the year, then reads that year's row", async () => {
    const client = createFakeClient();
    assertEqual(await loadThemeSettings(client), { year: YEAR, settings: ROW });
    assertEqual(client.queries, [
      [['rpc', CURRENT_YEAR_RPC]],
      [['from', TABLE], ['select', THEME_COLUMNS], ['eq', 'year', YEAR], ['maybeSingle']],
    ]);
  });

  it('loadThemeSettings gives null settings when nothing is set for the year yet', async () => {
    assertEqual(await loadThemeSettings(createFakeClient({ row: null })), { year: YEAR, settings: null });
  });

  it("loadThemeSettings throws a failed call as it came, and a year that isn't a whole number as an error", async () => {
    const failure = { message: 'TypeError: Failed to fetch', code: '' };
    assert((await caught(() => loadThemeSettings(createFakeClient({ years: [{ data: null, error: failure }] })))) === failure, 'the RPC error itself');
    assert((await caught(() => loadThemeSettings(createFakeClient({ loads: [{ data: null, error: failure }] })))) === failure, 'the read error itself');
    for (const data of [null, '2026', 2026.5]) {
      const error = await caught(() => loadThemeSettings(createFakeClient({ years: [{ data, error: null }] })));
      assert(error instanceof TypeError, `${JSON.stringify(data)} is not a year`);
    }
  });

  it("saveThemeSettings updates only the given fields of that year's row and returns the saved row", async () => {
    const client = createFakeClient();
    const saved = await saveThemeSettings(client, YEAR, { theme_title: 'Space Race' });
    assertEqual(saved, { ...ROW, theme_title: 'Space Race', updated_at: WRITE_TIME });
    assertEqual(client.queries, [[['from', TABLE], ['update', { theme_title: 'Space Race' }], ['eq', 'year', YEAR], ['select', THEME_COLUMNS], ['maybeSingle']]]);
  });

  it('saveThemeSettings throws a refusal as it came, and a save that changed no row', async () => {
    const refusal = { message: 'permission denied for table event_settings', code: '42501' };
    assert((await caught(() => saveThemeSettings(createFakeClient({ saves: [{ data: null, error: refusal }] }), YEAR, { theme_title: 'X' }))) === refusal, 'the PostgREST error itself');
    // Row Level Security hides a row the caller may not update: the update "succeeds" on none.
    const error = await caught(() => saveThemeSettings(createFakeClient({ saves: [{ data: null, error: null }] }), YEAR, { theme_title: 'X' }));
    assert(error instanceof Error, 'no row updated is an error, never a silent success');
  });

  it("createThemeSettings inserts the year's row with the date, title and description, and returns it", async () => {
    const client = createFakeClient({ row: null });
    const value = { event_date: '2026-02-14', theme_title: 'Space Race', theme_desc: '' };
    const created = await createThemeSettings(client, YEAR, value);
    assertEqual(created, { id: NEW_ROW_ID, year: YEAR, ...value, updated_at: WRITE_TIME });
    assertEqual(client.queries, [[['from', TABLE], ['insert', { year: YEAR, ...value }], ['select', THEME_COLUMNS], ['maybeSingle']]]);
    assertEqual(Object.keys(client.inserts()[0]).sort(), [...ADMIN_INSERTABLE_COLUMNS].sort(), 'only columns the admin may insert');
  });

  it('createThemeSettings sends only the year and the three fields, whatever else the value carries', async () => {
    const client = createFakeClient({ row: null });
    await createThemeSettings(client, YEAR, { event_date: '2026-02-14', theme_title: 'T', theme_desc: 'D', id: 'x', year: 1999, updated_at: 'y' });
    assertEqual(client.inserts(), [{ year: YEAR, event_date: '2026-02-14', theme_title: 'T', theme_desc: 'D' }]);
  });

  it('createThemeSettings throws a refusal as it came, and an insert that returned no row', async () => {
    const refusal = { message: 'new row violates row-level security policy for table "event_settings"', code: '42501' };
    const value = { event_date: '2026-02-14', theme_title: 'T', theme_desc: '' };
    assert((await caught(() => createThemeSettings(createFakeClient({ row: null, inserts: [{ data: null, error: refusal }] }), YEAR, value))) === refusal, 'the PostgREST error itself');
    const error = await caught(() => createThemeSettings(createFakeClient({ row: null, inserts: [{ data: null, error: null }] }), YEAR, value));
    assert(error instanceof Error, 'no row back is an error');
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The panel                                                              */
/* ------------------------------------------------------------------------- */

describe('admin theme: the panel', () => {
  it("shows \"Loading\" until this year's row arrives, then the form, prefilled, naming the year", async () => {
    const hold = deferred();
    const client = createFakeClient({ loads: [hold.promise] });
    const root = renderThemePanel(themeContext({ client }));
    assertEqual(root.querySelector('form'), null, 'no form until the settings have loaded');
    assertEqual(root.querySelector('[role="status"]')?.textContent, THEME_MESSAGE.LOADING);
    assertEqual(root.querySelector('h2, h1'), null, "the shell draws the panel's heading, not the panel");

    hold.resolve({ data: ROW, error: null });
    await waitFor(() => root.querySelector('form'), 'the form');
    const page = parts(root);
    assertEqual(page.date.value, ROW.event_date);
    assertEqual(page.title.value, ROW.theme_title);
    assertEqual(page.description.value, ROW.theme_desc, 'line breaks and all');
    assert(root.textContent.includes(String(YEAR)), 'says which year it edits');
    assertEqual(page.notice, null, 'no "nothing set yet" notice when the row exists');
    assertEqual(root.querySelector('[role="status"]:not(.admin-theme-feedback)'), null, 'no loading message once loaded');
  });

  it('every field has a label; the date is a date field; nothing has a maxlength that would count emoji as two', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    assertEqual(page.date.type, 'date');
    for (const field of [page.date, page.title, page.description]) {
      const label = root.querySelector(`label[for="${field.id}"]`);
      assert(field.id && label && label.textContent.trim(), `${field.name}: has a label`);
      assertEqual(field.hasAttribute('maxlength'), false, `${field.name}: no maxlength`);
    }
    await attached(root, async () => {
      assert(describedText(page.title).includes(String(MAX_THEME_TITLE_LENGTH)), 'the title hint gives the limit');
      assert(describedText(page.description).includes('1,000'), 'the description hint gives the limit');
    });
  });

  it('shows text from the database as text, never as HTML', async () => {
    const hostile = '<img src=x onerror="window.__theme_xss = 1">';
    const client = createFakeClient({ row: { ...ROW, theme_title: hostile, theme_desc: hostile } });
    const root = await renderLoaded(themeContext({ client }));
    assertEqual(parts(root).title.value, hostile);
    assertEqual(parts(root).description.value, hostile);
    assertEqual(root.querySelector('img'), null);
    assertEqual(window.__theme_xss, undefined);
  });

  it('a failed load says so, logs it, and Try again loads it again', async () => {
    const client = createFakeClient({ years: [{ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }, { data: YEAR, error: null }] });
    let root;
    const errors = await captureConsole('error', async () => {
      root = renderThemePanel(themeContext({ client }));
      await waitFor(() => root.querySelector('[role="alert"]'), 'the load failure');
    });
    const alert = root.querySelector('[role="alert"]');
    assert(alert.textContent.includes(THEME_MESSAGE.LOAD_FAILED), 'says it could not load');
    assertEqual(errors.length, 1, 'logged once');
    assertEqual(root.querySelector('form'), null, 'no form to save over settings that never loaded');

    alert.querySelector('button').click();
    await waitFor(() => root.querySelector('form'), 'the form after Try again');
    assertEqual(root.querySelector('[role="alert"]'), null, 'the failure is gone');
    assertEqual(parts(root).title.value, ROW.theme_title);
  });

  it("saving sends only what changed to this year's row, confirms it, and shows the saved values", async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.date, '2026-02-21');
      type(page.title, '  Space Race  ');
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ event_date: '2026-02-21', theme_title: 'Space Race' }]);
    const update = client.queries.find((steps) => steps.some((step) => step[0] === 'update'));
    assert(update.some((step) => step[0] === 'eq' && step[1] === 'year' && step[2] === YEAR), "filtered to this year's row");
    assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVED);
    assertEqual(page.feedback.dataset.tone, 'success');
    assertEqual(page.feedback.getAttribute('role'), 'status', 'announced politely');
    assertEqual(page.title.value, 'Space Race', 'the saved, trimmed title');
    assertEqual(page.submit.disabled, false);
    assertEqual(client.row.theme_title, 'Space Race', 'the stored row has it');
  });

  it('the confirmation says when everyone, the admin included, will see the change (A9)', () => {
    assert(/sidebar/i.test(THEME_MESSAGE.SAVED), THEME_MESSAGE.SAVED);
    assert(/reload|next time/i.test(THEME_MESSAGE.SAVED), THEME_MESSAGE.SAVED);
  });

  it('can clear the description', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.description, '   ');
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ theme_desc: '' }]);
    assertEqual(page.description.value, '');
  });

  it('saving with nothing changed sends nothing and says so', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.title, ` ${ROW.theme_title}  `);
      await submitAndWait(root);
    });
    assertEqual(client.updates(), []);
    assertEqual(page.feedback.textContent, THEME_MESSAGE.NO_CHANGES);
    assertEqual(page.feedback.dataset.tone, 'info');
    assertEqual(page.title.value, ROW.theme_title, 'the stray spaces are tidied away');
  });

  it('the next save compares with what was saved last, not with what was first loaded', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.title, 'Space Race');
      await submitAndWait(root);
      type(page.description, 'Rockets.');
      await submitAndWait(root);
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ theme_title: 'Space Race' }, { theme_desc: 'Rockets.' }], 'the title is not sent again');
    assertEqual(page.feedback.textContent, THEME_MESSAGE.NO_CHANGES, 'the third press had nothing new');
  });

  it('typing again clears the last confirmation', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    await attached(root, async () => {
      type(page.title, 'Space Race');
      await submitAndWait(root);
      type(page.description, 'More.');
    });
    assertEqual(page.feedback.textContent, '', 'a "Saved" no longer describes the form');
    assertEqual(page.feedback.hasAttribute('data-tone'), false);
  });

  it('a submit that needs fixing shows each error by its field, focuses the first one, and sends nothing', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.date, '');
      type(page.title, 't'.repeat(MAX_THEME_TITLE_LENGTH + 1));
      type(page.description, 'd'.repeat(MAX_THEME_DESC_LENGTH + 1));
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.date), [THEME_MESSAGE.DATE_REQUIRED]);
      assertEqual(page.date.getAttribute('aria-invalid'), 'true');
      assertEqual(describedErrors(page.title), [THEME_MESSAGE.TITLE_TOO_LONG]);
      assertEqual(describedErrors(page.description), [THEME_MESSAGE.DESC_TOO_LONG]);
      assert(document.activeElement === page.date, 'focus is on the first field to fix');
      assertEqual(client.updates(), []);

      type(page.date, '2026-02-21');
      type(page.title, '   ');
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.date), [], 'a fixed field loses its error');
      assertEqual(page.date.hasAttribute('aria-invalid'), false);
      assertEqual(describedErrors(page.title), [THEME_MESSAGE.TITLE_REQUIRED]);
      assert(document.activeElement === page.title, 'then focus goes to the title');
      assertEqual(client.updates(), []);
      assert(describedText(page.title).length > THEME_MESSAGE.TITLE_REQUIRED.length, 'the hint is still described alongside the error');
    });
  });

  it('a failed save says so, logs it, keeps what was typed, and can be tried again', async () => {
    for (const failure of [
      { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } },
      { data: null, error: null }, // RLS: the update matched no row.
      () => {
        throw new Error('network down');
      },
    ]) {
      const client = createFakeClient({ saves: [failure, (update) => ({ data: { ...ROW, ...update, updated_at: WRITE_TIME }, error: null })] });
      const root = await renderLoaded(themeContext({ client }));
      const page = parts(root);
      await attached(root, async () => {
        type(page.title, '  Space Race ');
        const errors = await captureConsole('error', () => submitAndWait(root));
        assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVE_FAILED);
        assertEqual(page.feedback.dataset.tone, 'error');
        assertEqual(errors.length, 1, 'logged once');
        assertEqual(page.submit.disabled, false, 'the button works again');
        assertEqual(page.title.value, '  Space Race ', 'what was typed is kept, as typed');

        await submitAndWait(root);
        assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVED, 'the second try saves');
      });
      assertEqual(client.updates(), [{ theme_title: 'Space Race' }, { theme_title: 'Space Race' }], 'the same change is sent again');
    }
  });

  it('a second submit while saving is ignored', async () => {
    const hold = deferred();
    const client = createFakeClient({ saves: [hold.promise] });
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.title, 'Space Race');
      submit(page.form);
      await settle();
      assertEqual(page.submit.disabled, true, 'busy while saving');
      assertEqual(page.submit.getAttribute('aria-busy'), 'true');
      submit(page.form);
      await settle();
      assertEqual(client.updates().length, 1, 'sent once');
      hold.resolve({ data: { ...ROW, theme_title: 'Space Race', updated_at: WRITE_TIME }, error: null });
      await waitFor(() => page.feedback.textContent !== '', 'the confirmation');
    });
    assertEqual(page.submit.disabled, false);
    assertEqual(page.submit.hasAttribute('aria-busy'), false);
  });

  it("with nothing set for this year yet, says so, starts empty, and saving creates this year's row; the next save updates it", async () => {
    const client = createFakeClient({ row: null });
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    assert(page.notice?.textContent.includes(THEME_MESSAGE.NOT_SET_YET), 'says nothing is set yet');
    assertEqual([page.date.value, page.title.value, page.description.value], ['', '', '']);
    await attached(root, async () => {
      type(page.date, '2026-02-14');
      type(page.title, 'Space Race');
      await submitAndWait(root);
      assertEqual(client.inserts(), [{ year: YEAR, event_date: '2026-02-14', theme_title: 'Space Race', theme_desc: '' }], 'all three fields and the year');
      assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVED);
      assertEqual(parts(root).notice, null, 'the notice goes once the row exists');

      type(page.description, 'Rockets.');
      await submitAndWait(root);
    });
    assertEqual(client.inserts().length, 1, 'created once');
    assertEqual(client.updates(), [{ theme_desc: 'Rockets.' }], 'then updated, with only what changed');
  });

  it('with nothing set yet, an empty form can\'t be saved: the date and title are required', async () => {
    const client = createFakeClient({ row: null });
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.date), [THEME_MESSAGE.DATE_REQUIRED]);
      assertEqual(describedErrors(page.title), [THEME_MESSAGE.TITLE_REQUIRED]);
    });
    assertEqual(client.inserts(), []);
  });

  it("if this year's row was created somewhere else meanwhile, says to reload rather than retrying forever", async () => {
    const conflict = { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "event_settings_year_key"' } };
    const client = createFakeClient({ row: null, inserts: [conflict] });
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.date, '2026-02-14');
      type(page.title, 'Space Race');
      const errors = await captureConsole('error', () => submitAndWait(root));
      assertEqual(errors.length, 1, 'logged');
    });
    assertEqual(page.feedback.textContent, THEME_MESSAGE.ALREADY_CREATED);
    assertEqual(page.feedback.dataset.tone, 'error');
    assertEqual(page.title.value, 'Space Race', 'what was typed is kept');
  });

  it('a refused insert is a failed save', async () => {
    const refusal = { data: null, error: { code: '42501', message: 'new row violates row-level security policy' } };
    const client = createFakeClient({ row: null, inserts: [refusal] });
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.date, '2026-02-14');
      type(page.title, 'Space Race');
      await captureConsole('error', () => submitAndWait(root));
    });
    assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVE_FAILED);
    assertEqual(parts(root).notice?.textContent.includes(THEME_MESSAGE.NOT_SET_YET), true, 'still nothing set');
  });
});

/* ------------------------------------------------------------------------- */
/* 5. In the admin page, and the sidebar                                     */
/* ------------------------------------------------------------------------- */

describe('admin theme: in the admin page and the sidebar', () => {
  it('#/admin/theme shows this panel, not a placeholder, under the shell\'s one heading', async () => {
    const client = createFakeClient();
    const view = renderAdmin(themeContext({ client }));
    const panel = view.querySelector('.admin-panel[data-admin-panel="theme"]');
    assert(panel, 'the Theme panel is open');
    assertEqual(panel.querySelector('.placeholder'), null, 'no placeholder');
    await waitFor(() => panel.querySelector('form'), 'the form in the panel');
    assertEqual(parts(panel).title.value, ROW.theme_title);
    assertEqual(panel.querySelectorAll('h2').length, 1, "only the shell's heading");
  });

  it('the sidebar shows what the panel saved the next time it loads', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.date, '2027-02-13');
      type(page.title, 'Space Race');
      type(page.description, 'Rockets.\nAstronauts.');
      await submitAndWait(root);
    });

    const sidebar = renderSidebar({ doc: document, client });
    await waitFor(() => !sidebar.hasAttribute('aria-busy'), 'the sidebar to load');
    assertEqual(sidebar.querySelector('.sidebar-date time')?.getAttribute('datetime'), '2027-02-13');
    assertEqual(sidebar.querySelector('.sidebar-title')?.textContent, 'Space Race');
    assertEqual(sidebar.querySelector('.sidebar-description')?.textContent, 'Rockets.\nAstronauts.');
  });

  // The Boss's dev test (2026-12-06): a saved date didn't show on Home until a
  // reload, because the member layout keeps one sidebar per page load. SPEC
  // § Theme Management says the change shows "immediately", so the admin's own
  // sidebar is redrawn after a save. Everyone else's still catches up on their
  // next load (A9): nothing is live.
  /** The sidebar and the panel side by side, as the member layout puts them. */
  async function sidebarBesidePanel(client) {
    const sidebar = renderSidebar({ doc: document, client });
    await waitFor(() => !sidebar.hasAttribute('aria-busy'), 'the sidebar to load');
    const root = await renderLoaded(themeContext({ client }));
    const container = document.createElement('div');
    container.append(sidebar, root);
    return { sidebar, root, container, page: parts(root) };
  }

  /** How many times the sidebar has read the settings (its query is the one that orders by year). */
  const sidebarReads = (client) => client.queries.filter((steps) => steps.some((step) => step[0] === 'order')).length;

  it('saving redraws the sidebar beside the panel, so the admin sees the change at once', async () => {
    const client = createFakeClient();
    const { sidebar, root, container, page } = await sidebarBesidePanel(client);
    await attached(container, async () => {
      type(page.date, '2027-02-13');
      type(page.title, 'Space Race');
      await submitAndWait(root);
      const fresh = document.getElementById('sidebar');
      assert(fresh && fresh !== sidebar, 'a new sidebar in place of the old one');
      assert(container.firstElementChild === fresh, 'in the same place');
      await waitFor(() => !fresh.hasAttribute('aria-busy'), 'the new sidebar to load');
      assertEqual(fresh.querySelector('.sidebar-date time')?.getAttribute('datetime'), '2027-02-13');
      assertEqual(fresh.querySelector('.sidebar-title')?.textContent, 'Space Race');
      assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVED, 'the confirmation stays');
    });
    assertEqual(sidebarReads(client), 2, 'once when the page loaded, once after the save');
  });

  it("creating this year's settings redraws the sidebar too", async () => {
    const client = createFakeClient({ row: null });
    const { sidebar, root, container, page } = await sidebarBesidePanel(client);
    await attached(container, async () => {
      type(page.date, '2027-02-13');
      type(page.title, 'Space Race');
      await submitAndWait(root);
      const fresh = document.getElementById('sidebar');
      assert(fresh && fresh !== sidebar, 'a new sidebar in place of the old one');
      await waitFor(() => !fresh.hasAttribute('aria-busy'), 'the new sidebar to load');
      assertEqual(fresh.querySelector('.sidebar-title')?.textContent, 'Space Race');
    });
  });

  it('a failed save, or nothing to save, leaves the sidebar as it was', async () => {
    const client = createFakeClient({ saves: [{ data: null, error: { code: '08006', message: 'offline' } }] });
    const { sidebar, root, container, page } = await sidebarBesidePanel(client);
    await attached(container, async () => {
      type(page.title, 'Space Race');
      await submitAndWait(root);
      assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVE_FAILED);
      type(page.title, ROW.theme_title);
      await submitAndWait(root);
      assertEqual(page.feedback.textContent, THEME_MESSAGE.NO_CHANGES);
      await settle();
      assert(document.getElementById('sidebar') === sidebar, 'the same sidebar element');
      assertEqual(sidebar.querySelector('.sidebar-title')?.textContent, ROW.theme_title, 'still showing what it loaded');
    });
    assertEqual(sidebarReads(client), 1, 'the sidebar read the settings once, when it was built');
  });

  it('saving with no sidebar on the page (the panel on its own) still works', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(themeContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.title, 'Space Race');
      await submitAndWait(root);
    });
    assertEqual(page.feedback.textContent, THEME_MESSAGE.SAVED);
    assertEqual(sidebarReads(client), 0, 'no sidebar, so nothing to redraw');
  });
});
