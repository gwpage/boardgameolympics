/**
 * tests/js/test_024_admin_users.js: the admin's Users panel at
 * #/admin/users (ISSUE-024, ADR-040).
 *
 * Covers:
 *  1. validateNewUser: "register someone" needs a name and an email address
 *     (the database's own rules: users_name_check, users_email_format);
 *     country and RSVP are optional.
 *  2. filterUsers: the RSVP filter and the name-or-email search.
 *  3. loadUsers, loadUser, saveUser, createUser, deactivateUser and
 *     reactivateUser: the requests they send and how failures come back.
 *  4. The list: everyone in a table, the filter and search, loading and
 *     failure.
 *  5. Register someone: the form, its errors, and opening the new person's
 *     page afterwards, where their flag can be added.
 *  6. A person's page: their details, the flag picker for their flag, the
 *     edit form, and Remove (after confirmation) and Bring back. The admin
 *     can't remove themselves.
 *  7. In the admin page: the Users panel replaces its placeholder.
 *  8. The look, with the real stylesheet: on a phone the table scrolls
 *     inside its frame and the page doesn't scroll sideways; on a wider
 *     screen long addresses wrap so the table fits; Remove is the theme's
 *     red and a 44 px touch target.
 *
 * Nothing touches the network: the Supabase client is a fake that keeps the
 * users in memory. The database's side (who may list, create, edit, remove
 * and bring back; what removal does to the invitation) is in
 * tests/db/test_024_admin_users.sql.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  MAX_EMAIL_LENGTH,
  RSVP_FILTER_ALL,
  USERS_COLUMNS,
  USERS_TEXT,
  createUser,
  deactivateUser,
  filterUsers,
  loadUser,
  loadUsers,
  reactivateUser,
  renderUsersPanel,
  saveUser,
  validateNewUser,
} from '../../public/js/admin-users.js';
import { renderAdmin } from '../../public/js/admin.js';
import { avatarUrl } from '../../public/js/util.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh, for reading the migration. */
const REPO_ROOT = new URL('../../', import.meta.url);

const ADMIN_ID = '0a0a0a0a-0000-4000-8000-000000000024';
const SAM_ID = '1b1b1b1b-0000-4000-8000-000000000024';
const PRIYA_ID = '2c2c2c2c-0000-4000-8000-000000000024';
const DANA_ID = '3d3d3d3d-0000-4000-8000-000000000024';
const LEE_ID = '4e4e4e4e-0000-4000-8000-000000000024';
const MORGAN_ID = '5f5f5f5f-0000-4000-8000-000000000024';
const NEW_ID = '6a6a6a6a-0000-4000-8000-000000000024';

/** Everyone, as admin_list_users() returns them: sorted by name. */
const USERS = Object.freeze(
  [
    {
      id: DANA_ID,
      name: 'Dana Wu',
      email: 'dana@example.test',
      country: null,
      flag_url: null,
      rsvp: 'no_response',
      role: 'user',
      is_active: true,
      deactivated_at: null,
      registered_at: null, // signed in, hasn't sent the registration form
      auth_user_id: 'aaaa0003-0000-4000-8000-000000000024',
      created_at: '2026-01-03T10:00:00+00:00',
    },
    {
      id: LEE_ID,
      name: 'Lee Park',
      email: 'lee@example.test',
      country: 'Freedonia',
      flag_url: null,
      rsvp: 'attending',
      role: 'user',
      is_active: false,
      deactivated_at: '2026-01-20T12:00:00+00:00',
      registered_at: '2026-01-04T10:00:00+00:00',
      auth_user_id: 'aaaa0004-0000-4000-8000-000000000024',
      created_at: '2026-01-04T10:00:00+00:00',
    },
    {
      id: MORGAN_ID,
      name: 'Morgan Ellis',
      email: 'morgan@example.test',
      country: null,
      flag_url: null,
      rsvp: 'no_response',
      role: 'user',
      is_active: true,
      deactivated_at: null,
      registered_at: '2026-01-05T10:00:00+00:00',
      auth_user_id: null, // registered by the admin, hasn't signed in
      created_at: '2026-01-05T10:00:00+00:00',
    },
    {
      id: PRIYA_ID,
      name: 'Priya Natarajan',
      email: 'priya@example.test',
      country: null,
      flag_url: null,
      rsvp: 'not_attending',
      role: 'user',
      is_active: true,
      deactivated_at: null,
      registered_at: '2026-01-02T10:00:00+00:00',
      auth_user_id: 'aaaa0002-0000-4000-8000-000000000024',
      created_at: '2026-01-02T10:00:00+00:00',
    },
    {
      id: ADMIN_ID,
      name: 'Robin Host',
      email: 'robin@example.test',
      country: 'Ruritania',
      flag_url: null,
      rsvp: 'attending',
      role: 'admin',
      is_active: true,
      deactivated_at: null,
      registered_at: '2026-01-01T10:00:00+00:00',
      auth_user_id: 'aaaa0000-0000-4000-8000-000000000024',
      created_at: '2026-01-01T10:00:00+00:00',
    },
    {
      id: SAM_ID,
      name: 'Sam Jones',
      email: 'Sam.Jones@Example.test',
      country: 'Genovia',
      flag_url: 'https://example.test/flags/sam.png',
      rsvp: 'attending',
      role: 'user',
      is_active: true,
      deactivated_at: null,
      registered_at: '2026-01-02T11:00:00+00:00',
      auth_user_id: 'aaaa0001-0000-4000-8000-000000000024',
      created_at: '2026-01-02T11:00:00+00:00',
    },
  ].map((user) => Object.freeze(user))
);

const ADMIN_ACCOUNT = Object.freeze({
  state: ACCOUNT.MEMBER,
  session: { user: { id: 'aaaa0000-0000-4000-8000-000000000024', email: 'robin@example.test' } },
  profile: { id: ADMIN_ID, name: 'Robin Host', role: ROLE.ADMIN },
});

/** What the fake stamps as deactivated_at. */
const REMOVED_AT = '2026-12-06T12:00:00+00:00';

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

/** Lets pending promise callbacks and zero-delay timers run. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Records console.error calls while `fn` runs. */
async function captureErrors(fn) {
  const original = console.error;
  const calls = [];
  console.error = (...args) => calls.push(args);
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return calls;
}

/** A promise with its resolve function, to hold a request until the test lets it go. */
function gate() {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * A stand-in for the supabase-js client that keeps the users in memory and
 * answers as PostgREST would:
 *   rpc('admin_list_users').select(cols)[.eq('id', x).maybeSingle()]  everyone, or one
 *   rpc('admin_create_user', {name, email, country, rsvp})          the new id; 23505 for a taken address
 *   rpc('admin_deactivate_user' | 'admin_reactivate_user', {target_user_id})  the row as it is now
 *   from('users').update(u).eq('id', x).select(cols).maybeSingle()  the saved row
 * `failures` maps a request name ('admin_list_users', 'admin_create_user',
 * 'admin_deactivate_user', 'admin_reactivate_user', 'update') to a list of
 * answers to give instead, in turn ({ data, error }). `hold` delays every answer.
 * `calls` records each request.
 */
function createFakeClient({ users = USERS, failures = {}, hold = null } = {}) {
  const state = users.map((user) => ({ ...user }));
  const calls = [];
  const scripted = Object.fromEntries(Object.entries(failures).map(([name, answers]) => [name, [...answers]]));
  const pick = (row, columns) =>
    columns ? Object.fromEntries(columns.split(',').map((column) => [column, row[column]])) : { ...row };

  const answer = (name, compute) =>
    Promise.resolve(hold?.promise).then(() => {
      const next = scripted[name]?.shift();
      return next ?? compute();
    });

  const rpcAnswer = (request) => {
    const { name, args } = request;
    if (name === 'admin_list_users') {
      const rows = state.filter((row) => !request.filters.id || row.id === request.filters.id).map((row) => pick(row, request.columns));
      return { data: request.single ? (rows[0] ?? null) : rows, error: null };
    }
    if (name === 'admin_create_user') {
      if (state.some((row) => row.email.toLowerCase() === args.email.toLowerCase())) {
        return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "users_email_lower_key"' } };
      }
      state.push({
        id: NEW_ID,
        name: args.name,
        email: args.email,
        country: args.country,
        flag_url: null,
        rsvp: args.rsvp,
        role: 'user',
        is_active: true,
        deactivated_at: null,
        registered_at: REMOVED_AT,
        auth_user_id: null,
        created_at: REMOVED_AT,
      });
      return { data: NEW_ID, error: null };
    }
    if (name === 'admin_deactivate_user' || name === 'admin_reactivate_user') {
      const row = state.find((candidate) => candidate.id === args.target_user_id);
      if (!row) {
        return { data: null, error: { code: 'P0002', message: 'no such user' } };
      }
      if (name === 'admin_deactivate_user' && row.is_active) {
        Object.assign(row, { is_active: false, deactivated_at: REMOVED_AT });
      }
      if (name === 'admin_reactivate_user') {
        Object.assign(row, { is_active: true, deactivated_at: null });
      }
      return { data: { ...row }, error: null };
    }
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  };

  const updateAnswer = (request) => {
    const row = state.find((candidate) => candidate.id === request.filters.id);
    if (!row) {
      return { data: null, error: null }; // Matched no row, as PostgREST reports it under RLS.
    }
    Object.assign(row, request.update);
    return { data: pick(row, request.columns), error: null };
  };

  const builder = (request, run) => {
    const chain = {
      select: (columns) => {
        request.columns = columns;
        return chain;
      },
      eq: (column, value) => {
        request.filters[column] = value;
        return chain;
      },
      maybeSingle: () => {
        request.single = true;
        return chain;
      },
      single: () => {
        request.single = true;
        return chain;
      },
      then: (resolve, reject) => {
        calls.push(request);
        return answer(request.name, () => run(request)).then(resolve, reject);
      },
    };
    return chain;
  };

  return {
    calls,
    state,
    rpc(name, args = {}) {
      return builder({ kind: 'rpc', name, args, filters: {} }, rpcAnswer);
    },
    from(table) {
      return {
        update(update) {
          return builder({ kind: 'update', name: 'update', table, update, filters: {} }, updateAnswer);
        },
      };
    },
    // flags.js only reaches storage when a file is chosen, which these tests don't do.
    storage: { from: () => ({}) },
  };
}

/** A confirm() stand-in that answers `answer` and records each question. */
function fakeConfirm(answer) {
  const questions = [];
  const confirm = (question) => {
    questions.push(question);
    return answer;
  };
  return { confirm, questions };
}

/** Draws the panel at `subpath` and lets its first load finish. */
async function openPanel(subpath = [], { client = createFakeClient(), confirm = fakeConfirm(true).confirm, account = ADMIN_ACCOUNT } = {}) {
  const hashes = [];
  const leaveCallbacks = [];
  const panel = renderUsersPanel(
    { doc: document, client, account, subpath, onLeave: (callback) => leaveCallbacks.push(callback) },
    { confirm, replaceHash: (hash) => hashes.push(hash) }
  );
  document.body.append(panel);
  await settle();
  await settle();
  return { panel, client, hashes, leaveCallbacks, remove: () => panel.remove() };
}

/** The table's body rows, as {name, cells} with each cell's text. */
function tableRows(panel) {
  return [...panel.querySelectorAll('tbody tr')].map((row) => ({
    id: row.dataset.userId,
    name: row.querySelector('th')?.textContent.trim(),
    cells: [...row.querySelectorAll('td')].map((cell) => cell.textContent.trim()),
  }));
}

/** Sets a field's value and fires `input`, as typing would. */
function type(field, value) {
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Submits a form as pressing its button would. */
function submit(form) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

/** The date the panel shows for a timestamp, in this browser's zone. */
function shownDate(timestamp) {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(timestamp));
}

/** The visible text of the element matching `selector`, or null. */
function textOf(root, selector) {
  return root.querySelector(selector)?.textContent.trim() ?? null;
}

/* ------------------------------------------------------------------------- */
/* 1. validateNewUser                                                        */
/* ------------------------------------------------------------------------- */

describe('admin users: validateNewUser', () => {
  it('needs a name and an email address, and says both at once, about "them"', () => {
    const result = validateNewUser({ name: '   ', email: '' });
    assertEqual(result.ok, false);
    assertEqual(result.errors.name, USERS_TEXT.NAME_REQUIRED);
    assertEqual(result.errors.email, USERS_TEXT.EMAIL_REQUIRED);
    assert(/their/i.test(USERS_TEXT.NAME_REQUIRED) && !/your/i.test(USERS_TEXT.NAME_REQUIRED), 'the admin is entering someone else');
  });

  it('trims everything; country and RSVP are optional (blank country is none, RSVP defaults to no answer)', () => {
    const result = validateNewUser({ name: '  Morgan Ellis ', email: ' morgan@example.test ', country: '   ' });
    assertEqual(result.ok, true);
    assertEqual(JSON.stringify(result.value), JSON.stringify({ name: 'Morgan Ellis', email: 'morgan@example.test', country: null, rsvp: 'no_response' }));
    const full = validateNewUser({ name: 'Sam', email: 'sam@example.test', country: ' Genovia ', rsvp: 'not_attending' });
    assertEqual(full.value.country, 'Genovia');
    assertEqual(full.value.rsvp, 'not_attending');
  });

  it('refuses an RSVP that is not coming, not coming, or no answer', () => {
    const result = validateNewUser({ name: 'Sam', email: 'sam@example.test', rsvp: 'maybe' });
    assertEqual(result.ok, false);
    assert(result.errors.rsvp, 'an RSVP error');
  });

  it('checks the address as the database does: one @, no spaces, at most 254 characters', async () => {
    for (const bad of ['not an email', 'sam@', '@example.test', 'sam@@example.test', 'sam @example.test', 'a@b@c']) {
      assertEqual(validateNewUser({ name: 'Sam', email: bad }).errors?.email, USERS_TEXT.EMAIL_INVALID, `refuses ${JSON.stringify(bad)}`);
    }
    for (const good of ['a@b', 'Sam.Jones+bgo@Example.test']) {
      assertEqual(validateNewUser({ name: 'Sam', email: good }).ok, true, `accepts ${good}`);
    }
    const local = 'x'.repeat(MAX_EMAIL_LENGTH - '@example.test'.length);
    assertEqual(validateNewUser({ name: 'Sam', email: `${local}@example.test` }).ok, true, 'exactly the limit fits');
    assertEqual(validateNewUser({ name: 'Sam', email: `${local}x@example.test` }).errors?.email, USERS_TEXT.EMAIL_TOO_LONG);

    const schema = await (await fetch(new URL('db/migrations/001_schema.sql', REPO_ROOT))).text();
    assert(schema.includes(`char_length(email) <= ${MAX_EMAIL_LENGTH}`), 'the limit matches users_email_format');
  });

  it('counts the name by character, as the database does: 100 fit, 101 do not', () => {
    assertEqual(validateNewUser({ name: '🎲'.repeat(100), email: 'a@b' }).ok, true);
    assertEqual(validateNewUser({ name: '🎲'.repeat(101), email: 'a@b' }).errors?.name, USERS_TEXT.NAME_TOO_LONG);
    assert(validateNewUser({ name: 'Sam', email: 'a@b', country: 'x'.repeat(101) }).errors?.country, 'country limit');
  });
});

/* ------------------------------------------------------------------------- */
/* 2. filterUsers                                                            */
/* ------------------------------------------------------------------------- */

describe('admin users: filterUsers', () => {
  const names = (users) => users.map((user) => user.name);

  it('"Everyone" and a blank search keep everyone, in order', () => {
    assertEqual(JSON.stringify(names(filterUsers(USERS, { rsvp: RSVP_FILTER_ALL, search: '   ' }))), JSON.stringify(names(USERS)));
    assertEqual(filterUsers(USERS).length, USERS.length, 'no options: everyone');
  });

  it('filters by RSVP', () => {
    assertEqual(JSON.stringify(names(filterUsers(USERS, { rsvp: 'attending' }))), JSON.stringify(['Lee Park', 'Robin Host', 'Sam Jones']));
    assertEqual(JSON.stringify(names(filterUsers(USERS, { rsvp: 'not_attending' }))), JSON.stringify(['Priya Natarajan']));
    assertEqual(JSON.stringify(names(filterUsers(USERS, { rsvp: 'no_response' }))), JSON.stringify(['Dana Wu', 'Morgan Ellis']));
  });

  it('searches names and addresses, ignoring case and stray spaces, together with the RSVP filter', () => {
    assertEqual(JSON.stringify(names(filterUsers(USERS, { search: ' JONES ' }))), JSON.stringify(['Sam Jones']));
    assertEqual(JSON.stringify(names(filterUsers(USERS, { search: 'sam.jones@example' }))), JSON.stringify(['Sam Jones']), 'by address');
    assertEqual(JSON.stringify(names(filterUsers(USERS, { search: 'example.test', rsvp: 'no_response' }))), JSON.stringify(['Dana Wu', 'Morgan Ellis']));
    assertEqual(filterUsers(USERS, { search: 'nobody' }).length, 0);
  });

  it("doesn't change the list it was given", () => {
    const copy = [...USERS];
    filterUsers(copy, { rsvp: 'attending', search: 'a' });
    assertEqual(copy.length, USERS.length);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. Requests                                                               */
/* ------------------------------------------------------------------------- */

describe('admin users: requests', () => {
  it('loadUsers asks admin_list_users() for the panel\'s columns', async () => {
    const client = createFakeClient();
    const users = await loadUsers(client);
    assertEqual(users.length, USERS.length);
    assertEqual(client.calls[0].name, 'admin_list_users');
    assertEqual(client.calls[0].columns, USERS_COLUMNS);
    for (const column of ['id', 'name', 'email', 'country', 'flag_url', 'rsvp', 'role', 'is_active', 'deactivated_at', 'registered_at', 'auth_user_id']) {
      assert(USERS_COLUMNS.split(',').includes(column), `reads ${column}`);
    }
  });

  it('loadUser filters to one id, and gives null for someone who is not there', async () => {
    const client = createFakeClient();
    assertEqual((await loadUser(client, SAM_ID)).name, 'Sam Jones');
    assertEqual(client.calls[0].filters.id, SAM_ID);
    assertEqual(client.calls[0].single, true);
    assertEqual(await loadUser(client, NEW_ID), null);
  });

  it('createUser sends exactly name, email, country and RSVP, and returns the new id', async () => {
    const client = createFakeClient();
    const id = await createUser(client, { name: 'Morgan Two', email: 'm2@example.test', country: null, rsvp: 'no_response', extra: 'x' });
    assertEqual(id, NEW_ID);
    assertEqual(client.calls[0].name, 'admin_create_user');
    assertEqual(JSON.stringify(client.calls[0].args), JSON.stringify({ name: 'Morgan Two', email: 'm2@example.test', country: null, rsvp: 'no_response' }));
  });

  it('createUser passes the database error on (23505 for a taken address)', async () => {
    let caught = null;
    try {
      await createUser(createFakeClient(), { name: 'Copy', email: 'SAM.JONES@example.test', country: null, rsvp: 'no_response' });
    } catch (error) {
      caught = error;
    }
    assertEqual(caught?.code, '23505');
  });

  it('deactivateUser and reactivateUser send the id and return the row as it is now', async () => {
    const client = createFakeClient();
    const removed = await deactivateUser(client, SAM_ID);
    assertEqual(client.calls[0].name, 'admin_deactivate_user');
    assertEqual(JSON.stringify(client.calls[0].args), JSON.stringify({ target_user_id: SAM_ID }));
    assertEqual(removed.is_active, false);
    assertEqual(removed.deactivated_at, REMOVED_AT);
    const back = await reactivateUser(client, SAM_ID);
    assertEqual(client.calls[1].name, 'admin_reactivate_user');
    assertEqual(back.is_active, true);
  });

  it('deactivateUser throws on an error, and on no row back', async () => {
    for (const failure of [{ data: null, error: { code: '42501', message: 'nope' } }, { data: null, error: null }]) {
      let caught = null;
      try {
        await deactivateUser(createFakeClient({ failures: { admin_deactivate_user: [failure] } }), SAM_ID);
      } catch (error) {
        caught = error;
      }
      assert(caught, `throws for ${JSON.stringify(failure)}`);
    }
  });

  it('saveUser updates that one profile, asks for it back, and treats no row as a failure', async () => {
    const client = createFakeClient();
    const saved = await saveUser(client, SAM_ID, { rsvp: 'not_attending' });
    assertEqual(saved.rsvp, 'not_attending');
    assertEqual(client.calls[0].table, 'users');
    assertEqual(JSON.stringify(client.calls[0].update), JSON.stringify({ rsvp: 'not_attending' }));
    assertEqual(client.calls[0].filters.id, SAM_ID);
    assert(client.calls[0].columns, 'asks for the row back');
    let caught = null;
    try {
      await saveUser(client, NEW_ID, { rsvp: 'attending' });
    } catch (error) {
      caught = error;
    }
    assert(caught, 'no row back is a failure');
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The list                                                               */
/* ------------------------------------------------------------------------- */

describe('admin users: the list', () => {
  it('shows "Loading…" until the list arrives', async () => {
    const hold = gate();
    const { panel, remove } = await openPanel([], { client: createFakeClient({ hold }) });
    try {
      assertEqual(textOf(panel, '[role="status"]'), USERS_TEXT.LOADING);
      hold.open();
      await settle();
      await settle();
      assertEqual(tableRows(panel).length, USERS.length);
    } finally {
      remove();
    }
  });

  it('shows everyone in a table: flag, name (a link to their page), email, country, RSVP, role, status, registered', async () => {
    const { panel, remove } = await openPanel();
    try {
      const headers = [...panel.querySelectorAll('thead th')].map((th) => th.textContent.trim());
      assertEqual(JSON.stringify(headers), JSON.stringify(['Flag', 'Name', 'Email', 'Country', 'Coming?', 'Role', 'Status', 'Registered']));
      const rows = tableRows(panel);
      assertEqual(JSON.stringify(rows.map((row) => row.name)), JSON.stringify(USERS.map((user) => user.name)), 'in the order given');

      const sam = panel.querySelector(`tr[data-user-id="${SAM_ID}"]`);
      assertEqual(sam.querySelector('th a').getAttribute('href'), `#/admin/users/${SAM_ID}`);
      assertEqual(sam.querySelector('img').getAttribute('src'), avatarUrl(USERS[5].flag_url));
      assertEqual(sam.querySelector('img').getAttribute('alt'), '', "the picture is decoration: the name is next to it");
      const samCells = rows.find((row) => row.id === SAM_ID).cells;
      assertEqual(JSON.stringify(samCells.slice(1)), JSON.stringify(['Sam.Jones@Example.test', 'Genovia', 'Coming', 'Guest', 'Active', shownDate(USERS[5].registered_at)]));

      const cells = (id) => rows.find((row) => row.id === id).cells.slice(1);
      assertEqual(cells(DANA_ID)[1], USERS_TEXT.NONE, 'no country');
      assertEqual(cells(DANA_ID)[2], 'No answer');
      assertEqual(cells(DANA_ID)[5], USERS_TEXT.NOT_YET, "hasn't sent the registration form");
      assertEqual(cells(PRIYA_ID)[2], 'Not coming');
      assertEqual(cells(ADMIN_ID)[3], 'Admin');
      assertEqual(cells(LEE_ID)[4], USERS_TEXT.REMOVED);
    } finally {
      remove();
    }
  });

  it('the table can be scrolled sideways by keyboard on a narrow screen, and is labelled', async () => {
    const { panel, remove } = await openPanel();
    try {
      const wrap = panel.querySelector('.admin-users-table-wrap');
      assertEqual(wrap.getAttribute('tabindex'), '0');
      assertEqual(wrap.getAttribute('role'), 'region');
      assertEqual(wrap.getAttribute('aria-label'), USERS_TEXT.TABLE_LABEL);
    } finally {
      remove();
    }
  });

  it('filters by RSVP and searches as the admin types, and says how many are showing', async () => {
    const { panel, remove } = await openPanel();
    try {
      const status = () => textOf(panel, '.admin-users-count');
      assertEqual(status(), USERS_TEXT.SHOWING(6, 6));
      const select = panel.querySelector('select');
      select.value = 'no_response';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      assertEqual(JSON.stringify(tableRows(panel).map((row) => row.name)), JSON.stringify(['Dana Wu', 'Morgan Ellis']));
      assertEqual(status(), USERS_TEXT.SHOWING(2, 6));

      type(panel.querySelector('input[type="search"]'), 'morgan');
      assertEqual(JSON.stringify(tableRows(panel).map((row) => row.name)), JSON.stringify(['Morgan Ellis']));
      assertEqual(status(), USERS_TEXT.SHOWING(1, 6));

      type(panel.querySelector('input[type="search"]'), 'nobody at all');
      assertEqual(tableRows(panel).length, 0);
      assertEqual(textOf(panel, '.admin-users-empty'), USERS_TEXT.NO_MATCH);
      assertEqual(panel.querySelector('.admin-users-count').getAttribute('aria-live'), 'polite', 'the count is announced');
    } finally {
      remove();
    }
  });

  it('a failed load says so and Try again loads again', async () => {
    const client = createFakeClient({ failures: { admin_list_users: [{ data: null, error: { message: 'offline' } }] } });
    let opened;
    const errors = await captureErrors(async () => {
      opened = await openPanel([], { client });
    });
    const { panel, remove } = opened;
    try {
      assertEqual(errors.length, 1, 'logged once');
      assertEqual(textOf(panel, '[role="alert"] p'), USERS_TEXT.LOAD_FAILED);
      panel.querySelector('[role="alert"] button').click();
      await settle();
      await settle();
      assertEqual(tableRows(panel).length, USERS.length);
    } finally {
      remove();
    }
  });

  it('has a "Register someone" link to #/admin/users/new', async () => {
    const { panel, remove } = await openPanel();
    try {
      const link = [...panel.querySelectorAll('a')].find((a) => a.textContent.trim() === USERS_TEXT.REGISTER_LINK);
      assertEqual(link?.getAttribute('href'), '#/admin/users/new');
    } finally {
      remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 5. Register someone                                                       */
/* ------------------------------------------------------------------------- */

describe('admin users: register someone', () => {
  const fields = (panel) => ({
    form: panel.querySelector('form'),
    name: panel.querySelector('input[name="name"]'),
    email: panel.querySelector('input[name="email"]'),
    country: panel.querySelector('input[name="country"]'),
    radios: [...panel.querySelectorAll('input[name="rsvp"]')],
  });

  it('shows the form, with a way back to everyone, and no flag picker yet', async () => {
    const { panel, remove } = await openPanel(['new']);
    try {
      const { name, email, country, radios } = fields(panel);
      assert(name && email && country, 'name, email and country fields');
      assertEqual(email.type, 'email');
      assertEqual(JSON.stringify(radios.map((radio) => radio.value)), JSON.stringify(['attending', 'not_attending']));
      assert(radios.every((radio) => !radio.checked), 'no answer by default');
      assertEqual(panel.querySelector('a.admin-users-back')?.getAttribute('href'), '#/admin/users');
      assertEqual(panel.querySelector('.flag-upload'), null, 'the flag comes after the profile exists (ISSUE-015 notes)');
    } finally {
      remove();
    }
  });

  it('shows what to fix and sends nothing', async () => {
    const { panel, client, remove } = await openPanel(['new']);
    try {
      const { form, email } = fields(panel);
      type(email, 'not an email');
      submit(form);
      await settle();
      assertEqual(client.calls.length, 0);
      const messages = [...panel.querySelectorAll('.login-field-error:not([hidden])')].map((p) => p.textContent);
      assertEqual(JSON.stringify(messages), JSON.stringify([USERS_TEXT.NAME_REQUIRED, USERS_TEXT.EMAIL_INVALID]));
      assertEqual(document.activeElement, panel.querySelector('input[name="name"]'), 'focus goes to the first field to fix');
    } finally {
      remove();
    }
  });

  it('registers them, then shows their page, where their flag can be added, and puts its address in the bar', async () => {
    const { panel, client, hashes, remove } = await openPanel(['new']);
    try {
      const { form, name, email, country, radios } = fields(panel);
      type(name, ' Morgan Two ');
      type(email, 'm2@example.test');
      type(country, 'Grand Fenwick');
      radios[0].checked = true;
      submit(form);
      await settle();
      await settle();
      await settle();
      const create = client.calls.find((call) => call.name === 'admin_create_user');
      assertEqual(JSON.stringify(create.args), JSON.stringify({ name: 'Morgan Two', email: 'm2@example.test', country: 'Grand Fenwick', rsvp: 'attending' }));
      assertEqual(JSON.stringify(hashes), JSON.stringify([`#/admin/users/${NEW_ID}`]));
      assertEqual(textOf(panel, 'h3'), 'Morgan Two');
      assertEqual(textOf(panel, '.admin-user-flash'), USERS_TEXT.CREATED('Morgan Two'));
      assert(panel.querySelector('.flag-upload'), 'the flag picker, for the new person');
      assertEqual(document.activeElement, panel.querySelector('h3'), 'focus moves to their page');
    } finally {
      remove();
    }
  });

  it('a taken address is an email error, and what was typed stays', async () => {
    const { panel, remove } = await openPanel(['new']);
    try {
      const { form, name, email } = fields(panel);
      type(name, 'Sam Again');
      type(email, 'SAM.JONES@example.test');
      await captureErrors(async () => {
        submit(form);
        await settle();
        await settle();
      });
      assertEqual(textOf(panel, '.login-field-error:not([hidden])'), USERS_TEXT.EMAIL_TAKEN);
      assertEqual(email.getAttribute('aria-invalid'), 'true');
      assertEqual(name.value, 'Sam Again');
    } finally {
      remove();
    }
  });

  it('any other failure says so, logs it, and can be tried again', async () => {
    const client = createFakeClient({ failures: { admin_create_user: [{ data: null, error: { message: 'offline' } }] } });
    const { panel, hashes, remove } = await openPanel(['new'], { client });
    try {
      const { form, name, email } = fields(panel);
      type(name, 'Morgan Two');
      type(email, 'm2@example.test');
      const errors = await captureErrors(async () => {
        submit(form);
        await settle();
        await settle();
      });
      assertEqual(errors.length, 1);
      assertEqual(textOf(panel, '.admin-user-feedback'), USERS_TEXT.CREATE_FAILED);
      assertEqual(hashes.length, 0);
      submit(form);
      await settle();
      await settle();
      await settle();
      assertEqual(JSON.stringify(hashes), JSON.stringify([`#/admin/users/${NEW_ID}`]));
    } finally {
      remove();
    }
  });

  it('a second press while registering is ignored: one request', async () => {
    const hold = gate();
    const client = createFakeClient({ hold });
    const { panel, remove } = await openPanel(['new'], { client });
    try {
      const { form, name, email } = fields(panel);
      type(name, 'Morgan Two');
      type(email, 'm2@example.test');
      submit(form);
      submit(form);
      hold.open();
      await settle();
      await settle();
      assertEqual(client.calls.filter((call) => call.name === 'admin_create_user').length, 1);
    } finally {
      remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 6. A person's page                                                        */
/* ------------------------------------------------------------------------- */

describe("admin users: a person's page", () => {
  it('shows their details, the flag picker for their flag, and the form filled in', async () => {
    const { panel, remove } = await openPanel([SAM_ID]);
    try {
      assertEqual(textOf(panel, 'h3'), 'Sam Jones');
      const facts = textOf(panel, '.admin-user-facts');
      assert(facts.includes('Sam.Jones@Example.test'), 'their address');
      assert(facts.includes(USERS_TEXT.ACTIVE), 'active');
      assert(facts.includes(shownDate(USERS[5].registered_at)), 'registered');
      const picker = panel.querySelector('.flag-upload');
      assert(picker, 'the flag picker');
      assertEqual(picker.querySelector('img').getAttribute('src'), USERS[5].flag_url);
      assert(/their flag/i.test(picker.textContent) && !/your flag/i.test(picker.textContent), 'speaks about them, not "your flag"');
      assertEqual(panel.querySelector('input[name="name"]').value, 'Sam Jones');
      assertEqual(panel.querySelector('input[name="country"]').value, 'Genovia');
      assertEqual(panel.querySelector('input[name="rsvp"]:checked').value, 'attending');
      assertEqual(panel.querySelector('a.admin-users-back')?.getAttribute('href'), '#/admin/users');
    } finally {
      remove();
    }
  });

  it("says when they haven't signed in or sent the registration form", async () => {
    const morgan = await openPanel([MORGAN_ID]);
    try {
      assert(textOf(morgan.panel, '.admin-user-facts').includes(USERS_TEXT.NOT_SIGNED_IN), 'Morgan was registered by the admin');
    } finally {
      morgan.remove();
    }
    const dana = await openPanel([DANA_ID]);
    try {
      assert(textOf(dana.panel, '.admin-user-facts').includes(USERS_TEXT.NOT_REGISTERED), "Dana hasn't sent the form");
      assertEqual(dana.panel.querySelector('input[name="rsvp"]:checked'), null, 'no answer: neither choice');
    } finally {
      dana.remove();
    }
  });

  it('saves only what changed, says so, and mentions the activity feed for a new country', async () => {
    const { panel, client, remove } = await openPanel([SAM_ID]);
    try {
      const form = panel.querySelector('form');
      panel.querySelector('input[name="rsvp"][value="not_attending"]').checked = true;
      type(panel.querySelector('input[name="country"]'), ' Freedonia ');
      submit(form);
      await settle();
      await settle();
      const update = client.calls.find((call) => call.kind === 'update');
      assertEqual(JSON.stringify(update.update), JSON.stringify({ country: 'Freedonia', rsvp: 'not_attending' }));
      assertEqual(update.filters.id, SAM_ID);
      assertEqual(textOf(panel, '.admin-user-feedback'), USERS_TEXT.SAVED_WITH_CLAIM);

      submit(form);
      await settle();
      assertEqual(client.calls.filter((call) => call.kind === 'update').length, 1, 'nothing changed: nothing sent');
      assertEqual(textOf(panel, '.admin-user-feedback'), USERS_TEXT.NO_CHANGES);
    } finally {
      remove();
    }
  });

  it('saving a name for someone who has not answered leaves their RSVP alone', async () => {
    const { panel, client, remove } = await openPanel([DANA_ID]);
    try {
      type(panel.querySelector('input[name="name"]'), 'Dana W.');
      submit(panel.querySelector('form'));
      await settle();
      await settle();
      const update = client.calls.find((call) => call.kind === 'update');
      assertEqual(JSON.stringify(update.update), JSON.stringify({ name: 'Dana W.' }));
      assertEqual(textOf(panel, 'h3'), 'Dana W.', 'the heading follows the saved name');
      assertEqual(textOf(panel, '.admin-user-feedback'), USERS_TEXT.SAVED);
    } finally {
      remove();
    }
  });

  it('a failed save keeps what was typed and says so', async () => {
    const client = createFakeClient({ failures: { update: [{ data: null, error: { message: 'offline' } }] } });
    const { panel, remove } = await openPanel([SAM_ID], { client });
    try {
      type(panel.querySelector('input[name="name"]'), 'Samuel Jones');
      const errors = await captureErrors(async () => {
        submit(panel.querySelector('form'));
        await settle();
        await settle();
      });
      assertEqual(errors.length, 1);
      assertEqual(textOf(panel, '.admin-user-feedback'), USERS_TEXT.SAVE_FAILED);
      assertEqual(panel.querySelector('input[name="name"]').value, 'Samuel Jones');
    } finally {
      remove();
    }
  });

  it('Remove asks first, naming them; cancelling sends nothing', async () => {
    const { confirm, questions } = fakeConfirm(false);
    const { panel, client, remove } = await openPanel([SAM_ID], { confirm });
    try {
      const button = panel.querySelector('.admin-user-remove button');
      assertEqual(button.textContent.trim(), USERS_TEXT.REMOVE_BUTTON('Sam Jones'));
      button.click();
      await settle();
      assertEqual(JSON.stringify(questions), JSON.stringify([USERS_TEXT.REMOVE_CONFIRM('Sam Jones')]));
      assertEqual(client.calls.filter((call) => call.name === 'admin_deactivate_user').length, 0);
      assert(textOf(panel, '.admin-user-facts').includes(USERS_TEXT.ACTIVE), 'still active');
    } finally {
      remove();
    }
  });

  it('confirmed, Remove removes them: the page says so and offers Bring back', async () => {
    const { panel, client, remove } = await openPanel([SAM_ID]);
    try {
      panel.querySelector('.admin-user-remove button').click();
      await settle();
      await settle();
      const call = client.calls.find((request) => request.name === 'admin_deactivate_user');
      assertEqual(JSON.stringify(call.args), JSON.stringify({ target_user_id: SAM_ID }));
      assert(textOf(panel, '.admin-user-facts').includes(USERS_TEXT.REMOVED), 'shown as removed');
      assertEqual(textOf(panel, '.admin-user-remove-note'), USERS_TEXT.REMOVED_NOTE(shownDate(REMOVED_AT)));
      const back = panel.querySelector('.admin-user-remove button');
      assertEqual(back.textContent.trim(), USERS_TEXT.REACTIVATE_BUTTON('Sam Jones'));
      assertEqual(document.activeElement, back, 'focus stays on the section, on its new button');
    } finally {
      remove();
    }
  });

  it('a failed removal says so, logs it, and leaves Remove there to try again', async () => {
    const client = createFakeClient({ failures: { admin_deactivate_user: [{ data: null, error: { message: 'offline' } }] } });
    const { panel, remove } = await openPanel([SAM_ID], { client });
    try {
      const errors = await captureErrors(async () => {
        panel.querySelector('.admin-user-remove button').click();
        await settle();
        await settle();
      });
      assertEqual(errors.length, 1);
      assertEqual(textOf(panel, '.admin-user-remove [role="alert"]'), USERS_TEXT.REMOVE_FAILED);
      assertEqual(panel.querySelector('.admin-user-remove button').textContent.trim(), USERS_TEXT.REMOVE_BUTTON('Sam Jones'));
    } finally {
      remove();
    }
  });

  it('a removed person can be brought back, without a question', async () => {
    const { confirm, questions } = fakeConfirm(true);
    const { panel, client, remove } = await openPanel([LEE_ID], { confirm });
    try {
      assertEqual(textOf(panel, '.admin-user-remove-note'), USERS_TEXT.REMOVED_NOTE(shownDate(USERS[1].deactivated_at)));
      panel.querySelector('.admin-user-remove button').click();
      await settle();
      await settle();
      assertEqual(questions.length, 0, 'bringing back loses nothing, so it asks nothing');
      assert(client.calls.some((call) => call.name === 'admin_reactivate_user' && call.args.target_user_id === LEE_ID));
      assert(textOf(panel, '.admin-user-facts').includes(USERS_TEXT.ACTIVE), 'active again');
      assertEqual(textOf(panel, '.admin-user-remove [role="status"]'), USERS_TEXT.REACTIVATED);
      assertEqual(panel.querySelector('.admin-user-remove button').textContent.trim(), USERS_TEXT.REMOVE_BUTTON('Lee Park'));
    } finally {
      remove();
    }
  });

  it("the admin can't remove themselves: no button, and it says why", async () => {
    const { panel, remove } = await openPanel([ADMIN_ID]);
    try {
      assertEqual(panel.querySelector('.admin-user-remove button'), null);
      assertEqual(textOf(panel, '.admin-user-remove p'), USERS_TEXT.SELF);
      assert(panel.querySelector('form'), 'they can still edit their own details here');
    } finally {
      remove();
    }
  });

  it('someone who is not on the list gets a message and a way back', async () => {
    const { panel, remove } = await openPanel([NEW_ID]);
    try {
      assertEqual(textOf(panel, '.admin-user-missing'), USERS_TEXT.NOT_FOUND);
      assertEqual(panel.querySelector('a.admin-users-back')?.getAttribute('href'), '#/admin/users');
      assertEqual(panel.querySelector('form'), null);
    } finally {
      remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 7. In the admin page                                                      */
/* ------------------------------------------------------------------------- */

describe('admin users: in the admin page', () => {
  it('#/admin/users shows the Users panel, not the placeholder', async () => {
    const page = renderAdmin({
      doc: document,
      client: createFakeClient(),
      account: ADMIN_ACCOUNT,
      route: { page: PAGE.ADMIN, subpath: ['users'], known: true },
      onLeave: () => {},
    });
    document.body.append(page);
    try {
      await settle();
      await settle();
      const panel = page.querySelector('[data-admin-panel="users"]');
      assertEqual(panel.querySelector('.placeholder'), null);
      assertEqual(panel.querySelectorAll('tbody tr').length, USERS.length);
    } finally {
      page.remove();
    }
  });

  it("#/admin/users/<id> opens that person's page", async () => {
    const page = renderAdmin({
      doc: document,
      client: createFakeClient(),
      account: ADMIN_ACCOUNT,
      route: { page: PAGE.ADMIN, subpath: ['users', PRIYA_ID], known: true },
      onLeave: () => {},
    });
    document.body.append(page);
    try {
      await settle();
      await settle();
      assertEqual(page.querySelector('[data-admin-panel="users"] h3')?.textContent.trim(), 'Priya Natarajan');
    } finally {
      page.remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 8. The look                                                               */
/* ------------------------------------------------------------------------- */

const PHONE_WIDTH_PX = 360;
/**
 * A desktop's admin card: the member layout is at most 72rem with a 16rem
 * sidebar and a 1.5rem gap, leaving 872px for the page; this frame gives the
 * table about the same room once the card's padding is taken off.
 */
const DESKTOP_CONTENT_WIDTH_PX = 890;
const MIN_TOUCH_TARGET_PX = 44;

/** A long address, to check that it wraps rather than widening the table. */
const LONG_EMAIL_USERS = Object.freeze(
  USERS.map((user) => (user.id === MORGAN_ID ? { ...user, email: 'morgan.ellis.the.third@a-rather-long-domain.example.test' } : user))
);

/**
 * The admin page at #/admin/users/<subpath…> in an iframe `width` px wide,
 * with styles.css and the given theme, drawn with renderAdmin as app.js
 * draws it (the admin page is a grid, which is what could let a wide table
 * push the page sideways).
 */
async function inFrame({ width, theme, subpath = [] }, check) {
  const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
  assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
  const frame = document.createElement('iframe');
  frame.style.width = `${width}px`;
  frame.style.height = '600px';
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.documentElement.dataset.theme = theme;
    const style = doc.createElement('style');
    style.textContent = await response.text();
    doc.head.append(style);
    doc.body.append(
      renderAdmin({
        doc,
        client: createFakeClient({ users: LONG_EMAIL_USERS }),
        account: ADMIN_ACCOUNT,
        route: { page: PAGE.ADMIN, subpath: ['users', ...subpath], known: true },
        onLeave: () => {},
      })
    );
    await settle();
    await settle();
    await check(doc, frame.contentWindow);
  } finally {
    frame.remove();
  }
}

/** The colour a token resolves to in this document, as getComputedStyle writes colours. */
function tokenColor(doc, win, token) {
  const probe = doc.createElement('span');
  probe.style.color = `var(${token})`;
  doc.body.append(probe);
  const color = win.getComputedStyle(probe).color;
  probe.remove();
  return color;
}

describe('admin users: the look', () => {
  for (const theme of ['light', 'dark']) {
    it(`${theme} theme, phone: the table scrolls inside its frame, and the page doesn't scroll sideways`, async () => {
      await inFrame({ width: PHONE_WIDTH_PX, theme }, (doc) => {
        const wrap = doc.querySelector('.admin-users-table-wrap');
        assert(wrap, 'the table is there');
        assert(wrap.scrollWidth > wrap.clientWidth, 'the table is wider than a phone, so its frame scrolls');
        assert(
          doc.documentElement.scrollWidth <= doc.documentElement.clientWidth,
          `the page is ${doc.documentElement.scrollWidth}px wide in a ${doc.documentElement.clientWidth}px window`
        );
      });
    });

    it(`${theme} theme, phone: a person's page fits, and Remove is a 44px target in the theme's red`, async () => {
      await inFrame({ width: PHONE_WIDTH_PX, theme, subpath: [SAM_ID] }, (doc, win) => {
        const button = doc.querySelector('.admin-user-remove button');
        assert(button, 'the Remove button');
        assert(button.getBoundingClientRect().height >= MIN_TOUCH_TARGET_PX, 'at least 44px tall');
        const red = tokenColor(doc, win, '--btn-secondary');
        assertEqual(win.getComputedStyle(button).color, red, 'red text');
        assertEqual(win.getComputedStyle(button).borderTopColor, red, 'red outline');
        assert(
          doc.documentElement.scrollWidth <= doc.documentElement.clientWidth,
          `the page is ${doc.documentElement.scrollWidth}px wide in a ${doc.documentElement.clientWidth}px window`
        );
      });
    });
  }

  it('wider screen: a long address wraps, so the whole table fits without scrolling', async () => {
    await inFrame({ width: DESKTOP_CONTENT_WIDTH_PX, theme: 'light' }, (doc) => {
      const wrap = doc.querySelector('.admin-users-table-wrap');
      assert(wrap.scrollWidth <= wrap.clientWidth, `the table is ${wrap.scrollWidth}px wide in a ${wrap.clientWidth}px frame`);
      // Without this, a table that widened the page would pass the check above.
      assert(
        doc.documentElement.scrollWidth <= doc.documentElement.clientWidth,
        `the page is ${doc.documentElement.scrollWidth}px wide in a ${doc.documentElement.clientWidth}px window`
      );
    });
  });
});
