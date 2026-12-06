/**
 * tests/js/test_021_admin_invitations.js: the admin's Invitations panel
 * (ISSUE-021, ADR-037).
 *
 * Covers:
 *  1. buildInviteUrl: the link a guest gets is the site's address plus
 *     ?invite=<token>, exactly what app.js reads back (parseInviteToken) and
 *     claim_membership expects.
 *  2. Status labels, type labels and the order of the list.
 *  3. selectNonResponders: active guests whose RSVP is still "no response".
 *     ISSUE-027 reuses it for the RSVP follow-up.
 *  4. validateMaxUses: how many people a link is for.
 *  5. copyText: the Clipboard API, and selecting the text when it isn't there
 *     or refuses.
 *  6. The database calls: what loadInvitations, createLinkInvitation,
 *     revokeInvitation and loadGuests send, and how failures come back.
 *  7. The panel: making a link (copied straight away), the list with Copy
 *     link and Revoke, revoking (confirmed, refused when used up), the
 *     non-responders, where ISSUE-023's email form sits, loading and
 *     failures. The email form itself, and Send again, are
 *     test_023_email_invites.js.
 *  8. In admin.js, and the layout with the real stylesheet on a phone.
 *
 * Nothing touches the network: the Supabase client, the clipboard and the
 * confirm dialog are fakes. What the database itself allows (only the admin
 * makes and revokes invitations, tokens, used-up invitations can't be
 * revoked, max_uses) is tests/db/test_021_invitations.sql.
 */

import { describe, it, assert, assertEqual, assertThrows } from '../harness.js';
import {
  COPY_RESULT,
  INVITATION_COLUMNS,
  INVITATIONS_TEXT,
  MAX_LINK_USES,
  GUEST_COLUMNS,
  buildInviteUrl,
  copyText,
  createLinkInvitation,
  invitationStatusLabel,
  invitationTypeLabel,
  loadGuests,
  loadInvitations,
  renderInvitationsPanel,
  revokeInvitation,
  selectNonResponders,
  sortInvitations,
  validateMaxUses,
} from '../../public/js/admin-invitations.js';
import { ADMIN_PANELS, renderAdmin } from '../../public/js/admin.js';
import { parseInviteToken } from '../../public/js/auth.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';
import { formatFullTimestamp } from '../../public/js/util.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
/** An iframe just wide enough for the panel to be a table: 48rem of panel, plus the card's padding and the body's margin. */
const TIGHT_TABLE_WIDTH_PX = 840;
const MIN_TOUCH_TARGET_PX = 44;

/** Where the site is served locally (app.js's baseUrl), and in production. */
const LOCAL_SITE = 'http://localhost:8000/public/';
const LIVE_SITE = 'https://boardgameolympics.net/';

const YEAR = 2026;
const NOW = new Date('2026-12-06T18:00:00Z');

/** 64 lowercase hex characters, like the database's tokens. */
const token = (digit) => digit.repeat(64);

/** An invitation row as PostgREST returns it, with INVITATION_COLUMNS. */
function invitation(overrides = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'link',
    email: null,
    token: token('a'),
    status: 'pending',
    max_uses: 1,
    use_count: 0,
    event_year: YEAR,
    created_at: '2026-12-01T10:00:00.123456+00:00',
    accepted_at: null,
    revoked_at: null,
    ...overrides,
  };
}

/** The panel's sample list, in no particular order. */
const PENDING_LINK = invitation({ id: '00000000-0000-4000-8000-0000000000a1', token: token('1'), created_at: '2026-12-04T10:00:00.5+00:00' });
const PENDING_EMAIL = invitation({
  id: '00000000-0000-4000-8000-0000000000a2',
  type: 'email',
  email: 'pat@example.com',
  token: token('2'),
  created_at: '2026-12-05T10:00:00.5+00:00',
});
const PART_USED_LINK = invitation({
  id: '00000000-0000-4000-8000-0000000000a3',
  token: token('3'),
  max_uses: 5,
  use_count: 2,
  accepted_at: '2026-12-03T12:00:00.5+00:00',
  created_at: '2026-12-02T10:00:00.5+00:00',
});
const ACCEPTED_EMAIL = invitation({
  id: '00000000-0000-4000-8000-0000000000a4',
  type: 'email',
  email: 'sam@example.com',
  token: token('4'),
  status: 'accepted',
  use_count: 1,
  accepted_at: '2026-12-02T09:00:00.5+00:00',
  created_at: '2026-12-01T10:00:00.5+00:00',
});
const REVOKED_LINK = invitation({
  id: '00000000-0000-4000-8000-0000000000a5',
  token: token('5'),
  status: 'revoked',
  revoked_at: '2026-12-05T11:00:00.5+00:00',
  created_at: '2026-12-05T09:00:00.5+00:00',
});
const LIST = [ACCEPTED_EMAIL, REVOKED_LINK, PENDING_LINK, PART_USED_LINK, PENDING_EMAIL];

/** A guest row as admin_list_users() returns it, with GUEST_COLUMNS. */
function guest(overrides = {}) {
  return {
    id: '10000000-0000-4000-8000-000000000001',
    name: 'Guest',
    email: 'guest@example.com',
    rsvp: 'no_response',
    is_active: true,
    registered_at: '2026-11-01T10:00:00.5+00:00',
    ...overrides,
  };
}

const GUESTS = [
  guest({ id: '10000000-0000-4000-8000-000000000001', name: 'Zoe', email: 'zoe@example.com' }),
  guest({ id: '10000000-0000-4000-8000-000000000002', name: 'Al', email: 'al@example.com', rsvp: 'attending' }),
  guest({ id: '10000000-0000-4000-8000-000000000003', name: 'bea', email: 'bea@example.com', registered_at: null }),
  guest({ id: '10000000-0000-4000-8000-000000000004', name: 'Cy', email: 'cy@example.com', rsvp: 'not_attending' }),
  guest({ id: '10000000-0000-4000-8000-000000000005', name: 'Dee', email: 'dee@example.com', is_active: false }),
];

const ADMIN_PROFILE = Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000021', name: 'Robin', role: ROLE.ADMIN });
const ADMIN_ACCOUNT = Object.freeze({
  state: ACCOUNT.MEMBER,
  session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000021', email: 'robin@example.com' } },
  profile: ADMIN_PROFILE,
});

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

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

/** A promise you settle by hand, to hold a request open. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Puts `element` on the test page while `fn` runs, so focus and selection behave as in the browser. */
async function attached(element, fn) {
  document.body.append(element);
  try {
    await fn();
  } finally {
    element.remove();
  }
}

/**
 * A stand-in for the supabase-js client, answering the panel's requests the
 * way PostgREST would. Each kind of request takes its answers from a queue;
 * the last answer repeats. An answer is a result ({ data, error }), a
 * function of the request giving one, or a promise of one.
 *   year     rpc('current_event_year')
 *   list     from('invitations').select(…).eq(…).order(…)
 *   insert   from('invitations').insert(…).select(…).single()
 *   update   from('invitations').update(…).eq(…).select(…).maybeSingle()
 *   guests   rpc('admin_list_users').select(…)
 * `requests` records every request: { kind, table|rpc, steps }.
 */
function createFakeClient(answers = {}) {
  const requests = [];
  let saved = 0;
  const defaults = {
    year: [{ data: YEAR, error: null }],
    list: [{ data: LIST.map((row) => ({ ...row })), error: null }],
    insert: [
      (request) => {
        saved += 1;
        const values = request.steps.find((step) => step[0] === 'insert')[1];
        return {
          data: invitation({
            id: `20000000-0000-4000-8000-${String(saved).padStart(12, '0')}`,
            token: String(saved % 10).repeat(64),
            created_at: `2026-12-06T17:59:5${saved % 10}.5+00:00`,
            ...values,
          }),
          error: null,
        };
      },
    ],
    update: [
      (request) => {
        const id = request.steps.find((step) => step[0] === 'eq' && step[1] === 'id')[2];
        const row = LIST.find((candidate) => candidate.id === id) ?? invitation({ id });
        return { data: { ...row, status: 'revoked', revoked_at: '2026-12-06T18:00:00.5+00:00' }, error: null };
      },
    ],
    guests: [{ data: GUESTS.map((row) => ({ ...row })), error: null }],
  };
  const queues = Object.fromEntries(Object.entries({ ...defaults, ...answers }).map(([kind, queue]) => [kind, [...queue]]));
  const answer = (kind, request) => {
    requests.push(request);
    const queue = queues[kind];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return Promise.resolve()
      .then(() => (typeof next === 'function' ? next(request) : next));
  };

  const builderFor = (request, finish) => {
    const step = (name) => (...args) => {
      request.steps.push([name, ...args]);
      return builder;
    };
    const builder = {
      select: step('select'),
      eq: step('eq'),
      order: step('order'),
      insert: step('insert'),
      update: step('update'),
      single: () => {
        request.steps.push(['single']);
        return finish();
      },
      maybeSingle: () => {
        request.steps.push(['maybeSingle']);
        return finish();
      },
      then: (resolve, reject) => finish().then(resolve, reject),
    };
    return builder;
  };

  return {
    requests,
    ofKind: (kind) => requests.filter((request) => request.kind === kind),
    rpc(name) {
      const kind = name === 'current_event_year' ? 'year' : name === 'admin_list_users' ? 'guests' : 'unknown';
      const request = { kind, rpc: name, steps: [] };
      return builderFor(request, () => answer(kind, request));
    },
    from(table) {
      const request = { kind: null, table, steps: [] };
      return builderFor(request, () => {
        const names = request.steps.map((step) => step[0]);
        request.kind = names.includes('insert') ? 'insert' : names.includes('update') ? 'update' : 'list';
        return answer(request.kind, request);
      });
    },
  };
}

/** A clipboard that records what it's given, or refuses. */
function fakeClipboard({ refuse = false } = {}) {
  const written = [];
  return {
    written,
    writeText(text) {
      if (refuse) {
        return Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
      }
      written.push(text);
      return Promise.resolve();
    },
  };
}

/** The view context the panel gets from admin.js (app.js's context plus subpath). */
function panelContext(overrides = {}) {
  const leaveCallbacks = [];
  return {
    doc: document,
    client: createFakeClient(),
    account: ADMIN_ACCOUNT,
    route: { page: PAGE.ADMIN, subpath: ['invitations'], known: true },
    subpath: [],
    baseUrl: LOCAL_SITE,
    retry() {},
    onLeave(callback) {
      leaveCallbacks.push(callback);
    },
    leave() {
      for (const callback of leaveCallbacks.splice(0)) {
        callback();
      }
    },
    logOut() {},
    ...overrides,
  };
}

/** Renders the panel with fakes, waits for both lists, and returns its parts. */
async function renderLoaded({ client = createFakeClient(), clipboard = fakeClipboard(), confirm = () => true, context = {} } = {}) {
  const confirmations = [];
  const fullContext = panelContext({ client, ...context });
  const panel = renderInvitationsPanel(fullContext, {
    clipboard,
    confirm: (message) => {
      confirmations.push(message);
      return confirm(message);
    },
    now: () => NOW,
  });
  await waitFor(() => !panel.querySelector('[data-state="loading"]'), 'the lists to load');
  return { panel, client, clipboard, confirmations, context: fullContext };
}

/** The rows of the invitation table, as { id, cells: { label: text }, buttons: [labels] }. */
function tableRows(panel) {
  return [...panel.querySelectorAll('.invitations-table tbody tr')].map((row) => ({
    id: row.dataset.invitationId,
    row,
    cells: Object.fromEntries([...row.querySelectorAll('td[data-label]')].map((cell) => [cell.dataset.label, cell.textContent.trim()])),
    buttons: [...row.querySelectorAll('button')].map((button) => button.textContent),
  }));
}

function buttonIn(element, label) {
  return [...element.querySelectorAll('button')].find((button) => button.textContent === label);
}

/** The link form's parts. */
function linkForm(panel) {
  const form = panel.querySelector('.invitations-link-form');
  return {
    form,
    input: form.querySelector('input[name="max_uses"]'),
    submit: form.querySelector('button[type="submit"]'),
    error: form.querySelector('.login-field-error'),
    feedback: form.querySelector('.login-feedback'),
  };
}

function submit(form) {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/* ------------------------------------------------------------------------- */
/* 1. buildInviteUrl                                                         */
/* ------------------------------------------------------------------------- */

describe('admin invitations: buildInviteUrl', () => {
  it("is the site's address plus ?invite=<token>, in production and locally", () => {
    assertEqual(buildInviteUrl(LIVE_SITE, token('a')), `https://boardgameolympics.net/?invite=${token('a')}`);
    assertEqual(buildInviteUrl(LOCAL_SITE, token('b')), `http://localhost:8000/public/?invite=${token('b')}`);
  });

  it("drops anything else in the address, such as the admin page's #/admin/invitations", () => {
    assertEqual(buildInviteUrl('https://boardgameolympics.net/?x=1#/admin/invitations', token('c')), `https://boardgameolympics.net/?invite=${token('c')}`);
  });

  it('gives back exactly the token app.js reads from the address and claims', () => {
    const tokens = [token('0'), token('f'), '0123456789abcdef'.repeat(4)];
    for (const value of tokens) {
      assertEqual(parseInviteToken(new URL(buildInviteUrl(LIVE_SITE, value)).search), value);
    }
  });

  it('refuses a token the database could never have made, so a broken link is never handed out', () => {
    for (const bad of [null, undefined, '', token('a').toUpperCase(), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), `${token('a')}&x=1`]) {
      assertThrows(() => buildInviteUrl(LIVE_SITE, bad), TypeError);
    }
  });

  it("refuses a site address that isn't absolute (a bug)", () => {
    assertThrows(() => buildInviteUrl('/public/', token('a')), TypeError);
  });
});

/* ------------------------------------------------------------------------- */
/* 2. Labels and order                                                       */
/* ------------------------------------------------------------------------- */

describe('admin invitations: labels and order', () => {
  it('status labels: Pending, Accepted, Revoked, for links and email invitations alike', () => {
    assertEqual(invitationStatusLabel(PENDING_LINK), 'Pending');
    assertEqual(invitationStatusLabel(PENDING_EMAIL), 'Pending');
    assertEqual(invitationStatusLabel(PART_USED_LINK), 'Pending', 'a link with uses left is still pending');
    assertEqual(invitationStatusLabel(ACCEPTED_EMAIL), 'Accepted');
    assertEqual(invitationStatusLabel(invitation({ status: 'accepted', use_count: 1 })), 'Accepted');
    assertEqual(invitationStatusLabel(REVOKED_LINK), 'Revoked');
  });

  it('a status the panel doesn\'t know is shown as it is, never hidden', () => {
    assertEqual(invitationStatusLabel(invitation({ status: 'expired' })), 'expired');
    assertEqual(invitationStatusLabel(invitation({ status: 'constructor' })), 'constructor');
  });

  it('type labels: Link or Email', () => {
    assertEqual(invitationTypeLabel(PENDING_LINK), 'Link');
    assertEqual(invitationTypeLabel(PENDING_EMAIL), 'Email');
  });

  it('sorts pending first, then accepted, then revoked; newest first within each', () => {
    assertEqual(
      sortInvitations(LIST).map((row) => row.id),
      [PENDING_EMAIL.id, PENDING_LINK.id, PART_USED_LINK.id, ACCEPTED_EMAIL.id, REVOKED_LINK.id]
    );
  });

  it('breaks a tie in time by id, puts an unknown status last, and leaves its input alone', () => {
    const sameTime = '2026-12-04T10:00:00.5+00:00';
    const first = invitation({ id: '00000000-0000-4000-8000-0000000000b2', created_at: sameTime });
    const second = invitation({ id: '00000000-0000-4000-8000-0000000000b1', created_at: sameTime });
    const odd = invitation({ id: '00000000-0000-4000-8000-0000000000b3', status: 'expired', created_at: '2026-12-06T10:00:00.5+00:00' });
    const input = [odd, second, first, REVOKED_LINK];
    const before = input.map((row) => row.id);
    assertEqual(
      sortInvitations(input).map((row) => row.id),
      [first.id, second.id, REVOKED_LINK.id, odd.id]
    );
    assertEqual(input.map((row) => row.id), before, 'the input array is unchanged');
  });
});

/* ------------------------------------------------------------------------- */
/* 3. selectNonResponders                                                    */
/* ------------------------------------------------------------------------- */

describe('admin invitations: selectNonResponders', () => {
  it("keeps only active guests whose RSVP is still no response, sorted by name", () => {
    assertEqual(
      selectNonResponders(GUESTS).map((row) => row.name),
      ['bea', 'Zoe']
    );
  });

  it('leaves out deactivated guests, even when they never answered', () => {
    const removed = guest({ name: 'Gone', is_active: false });
    assertEqual(selectNonResponders([removed]), []);
  });

  it('leaves out everyone who has answered, yes or no', () => {
    assertEqual(selectNonResponders([guest({ rsvp: 'attending' }), guest({ rsvp: 'not_attending' })]), []);
  });

  it("includes someone who signed in but hasn't sent the registration form: they haven't answered either", () => {
    assertEqual(selectNonResponders([guest({ registered_at: null })]).length, 1);
  });

  it('copes with no guests, and leaves its input alone', () => {
    assertEqual(selectNonResponders([]), []);
    const input = [...GUESTS];
    selectNonResponders(input);
    assertEqual(input.map((row) => row.id), GUESTS.map((row) => row.id));
  });

  it('only a guest who is exactly active (true) and exactly no_response counts', () => {
    assertEqual(selectNonResponders([guest({ is_active: null }), guest({ is_active: 'true' }), guest({ rsvp: null }), guest({ rsvp: 'No_Response' })]), []);
  });
});

/* ------------------------------------------------------------------------- */
/* 4. validateMaxUses                                                        */
/* ------------------------------------------------------------------------- */

describe('admin invitations: validateMaxUses', () => {
  it(`accepts whole numbers from 1 to ${MAX_LINK_USES}, as typed into the box`, () => {
    assertEqual(validateMaxUses('1'), { ok: true, value: 1 });
    assertEqual(validateMaxUses(' 7 '), { ok: true, value: 7 });
    assertEqual(validateMaxUses(String(MAX_LINK_USES)), { ok: true, value: MAX_LINK_USES });
  });

  it('refuses anything else with one message', () => {
    for (const bad of ['', ' ', '0', '-1', String(MAX_LINK_USES + 1), '2.5', '1e1', 'abc', '3 people', null, undefined]) {
      assertEqual(validateMaxUses(bad), { ok: false, error: INVITATIONS_TEXT.MAX_USES_INVALID }, JSON.stringify(bad));
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 5. copyText                                                               */
/* ------------------------------------------------------------------------- */

describe('admin invitations: copyText', () => {
  function field() {
    return Object.assign(document.createElement('input'), { type: 'text', readOnly: true, hidden: true });
  }

  it('uses the Clipboard API when there is one', async () => {
    const clipboard = fakeClipboard();
    const input = field();
    await attached(input, async () => {
      assertEqual(await copyText('https://example.test/?invite=x', { clipboard, field: input }), COPY_RESULT.COPIED);
    });
    assertEqual(clipboard.written, ['https://example.test/?invite=x']);
    assertEqual(input.hidden, true, 'the fallback field stays hidden');
  });

  it('with no Clipboard API, shows the text selected in the field, ready for Ctrl+C', async () => {
    const input = field();
    await attached(input, async () => {
      assertEqual(await copyText('https://example.test/?invite=y', { clipboard: undefined, field: input }), COPY_RESULT.SELECTED);
      assertEqual(input.hidden, false, 'the field shows');
      assertEqual(input.value, 'https://example.test/?invite=y');
      assertEqual(document.activeElement, input, 'focus is in the field');
      assertEqual([input.selectionStart, input.selectionEnd], [0, input.value.length], 'all of it is selected');
    });
  });

  it('when the Clipboard API refuses (no permission, page not focused), falls back the same way and logs why', async () => {
    const input = field();
    const warnings = await captureConsole('warn', async () => {
      await attached(input, async () => {
        assertEqual(await copyText('https://example.test/?invite=z', { clipboard: fakeClipboard({ refuse: true }), field: input }), COPY_RESULT.SELECTED);
        assertEqual([input.selectionStart, input.selectionEnd], [0, input.value.length]);
      });
    });
    assertEqual(warnings.length, 1, 'one warning');
  });

  it('a clipboard without writeText counts as none', async () => {
    const input = field();
    await attached(input, async () => {
      assertEqual(await copyText('t', { clipboard: {}, field: input }), COPY_RESULT.SELECTED);
    });
  });
});

/* ------------------------------------------------------------------------- */
/* 6. The database calls                                                     */
/* ------------------------------------------------------------------------- */

describe('admin invitations: database calls', () => {
  it("loadInvitations asks for this year, then reads that year's invitations with the panel's columns", async () => {
    const client = createFakeClient();
    const rows = await loadInvitations(client);
    assertEqual(rows.length, LIST.length);
    assertEqual(client.requests.map((request) => request.kind), ['year', 'list']);
    assertEqual(client.ofKind('list')[0].table, 'invitations');
    assertEqual(client.ofKind('list')[0].steps.slice(0, 2), [['select', INVITATION_COLUMNS], ['eq', 'event_year', YEAR]]);
    assert(!INVITATION_COLUMNS.includes('*'), 'columns are named');
    for (const column of ['id', 'type', 'email', 'token', 'status', 'max_uses', 'use_count', 'created_at', 'accepted_at', 'revoked_at']) {
      assert(INVITATION_COLUMNS.split(',').includes(column), `reads ${column}`);
    }
  });

  it('loadInvitations throws a failed year or list as it came', async () => {
    const failure = { message: 'Failed to fetch' };
    for (const answers of [{ year: [{ data: null, error: failure }] }, { list: [{ data: null, error: failure }] }]) {
      let caught = null;
      try {
        await loadInvitations(createFakeClient(answers));
      } catch (error) {
        caught = error;
      }
      assert(caught === failure, `${Object.keys(answers)[0]}: the error itself`);
    }
  });

  it('createLinkInvitation inserts only the type and how many people, and returns the row the database made', async () => {
    const client = createFakeClient();
    const row = await createLinkInvitation(client, 3);
    assertEqual(client.ofKind('insert')[0].steps, [['insert', { type: 'link', max_uses: 3 }], ['select', INVITATION_COLUMNS], ['single']]);
    assertEqual(row.max_uses, 3);
    assert(/^[0-9a-f]{64}$/.test(row.token), 'the token came from the database');
  });

  it('revokeInvitation sends only the status, for that one id, and returns the updated row', async () => {
    const client = createFakeClient();
    const row = await revokeInvitation(client, PENDING_LINK.id);
    assertEqual(client.ofKind('update')[0].steps, [['update', { status: 'revoked' }], ['eq', 'id', PENDING_LINK.id], ['select', INVITATION_COLUMNS], ['maybeSingle']]);
    assertEqual(row.status, 'revoked');
  });

  it("revokeInvitation throws a refusal as it came, and no row back (RLS hid it) as an error", async () => {
    const refusal = { code: '55000', message: 'used up' };
    let caught = null;
    try {
      await revokeInvitation(createFakeClient({ update: [{ data: null, error: refusal }] }), PENDING_LINK.id);
    } catch (error) {
      caught = error;
    }
    assert(caught === refusal, 'the PostgREST error itself');
    caught = null;
    try {
      await revokeInvitation(createFakeClient({ update: [{ data: null, error: null }] }), PENDING_LINK.id);
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof Error, 'no row is an error, never a silent success');
  });

  it("loadGuests reads everyone through admin_list_users(), with only the columns the filter needs", async () => {
    const client = createFakeClient();
    const rows = await loadGuests(client);
    assertEqual(rows.length, GUESTS.length);
    assertEqual(client.ofKind('guests')[0].rpc, 'admin_list_users');
    assertEqual(client.ofKind('guests')[0].steps, [['select', GUEST_COLUMNS]]);
    for (const column of ['name', 'email', 'rsvp', 'is_active', 'registered_at']) {
      assert(GUEST_COLUMNS.split(',').includes(column), `reads ${column}`);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 7. The panel                                                              */
/* ------------------------------------------------------------------------- */

describe('admin invitations: the list', () => {
  it('shows "Loading…" in both lists until they arrive', async () => {
    const hold = deferred();
    const client = createFakeClient({ year: [hold.promise] });
    const panel = renderInvitationsPanel(panelContext({ client }), { clipboard: fakeClipboard(), confirm: () => true, now: () => NOW });
    assertEqual(panel.querySelectorAll('[data-state="loading"]').length >= 1, true);
    assert(panel.textContent.includes(INVITATIONS_TEXT.LOADING), 'says Loading…');
    hold.resolve({ data: YEAR, error: null });
    await waitFor(() => !panel.querySelector('[data-state="loading"]'), 'the lists');
  });

  it("lists this year's invitations in order, with type, who it's for, status, dates and uses", async () => {
    const { panel } = await renderLoaded();
    const rows = tableRows(panel);
    assertEqual(
      rows.map((row) => row.id),
      sortInvitations(LIST).map((row) => row.id)
    );
    const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
    assertEqual(byId[PENDING_EMAIL.id].cells, {
      Type: 'Email',
      'Sent to': 'pat@example.com',
      Status: 'Pending',
      Created: byId[PENDING_EMAIL.id].cells.Created,
      Accepted: '—',
      Uses: '0 of 1',
    });
    assertEqual(byId[PENDING_LINK.id].cells['Sent to'], INVITATIONS_TEXT.ANYONE_WITH_LINK);
    assertEqual(byId[PART_USED_LINK.id].cells.Uses, '2 of 5');
    assertEqual(byId[ACCEPTED_EMAIL.id].cells.Status, 'Accepted');
    assertEqual(byId[REVOKED_LINK.id].cells.Status, 'Revoked');

    const created = byId[PART_USED_LINK.id].row.querySelector('td[data-label="Created"] time');
    assertEqual(created.getAttribute('datetime'), PART_USED_LINK.created_at);
    assertEqual(created.getAttribute('title'), formatFullTimestamp(PART_USED_LINK.created_at));
    const accepted = byId[PART_USED_LINK.id].row.querySelector('td[data-label="Accepted"] time');
    assertEqual(accepted.getAttribute('datetime'), PART_USED_LINK.accepted_at);
    assert(panel.querySelector('.invitations-table thead th[scope="col"]'), 'column headers');
  });

  it('pending links have Copy link and Revoke; pending email invitations Send again (ISSUE-023) and Revoke; the rest nothing', async () => {
    const { panel } = await renderLoaded();
    const byId = Object.fromEntries(tableRows(panel).map((row) => [row.id, row.buttons]));
    assertEqual(byId[PENDING_LINK.id], [INVITATIONS_TEXT.COPY, INVITATIONS_TEXT.REVOKE]);
    assertEqual(byId[PART_USED_LINK.id], [INVITATIONS_TEXT.COPY, INVITATIONS_TEXT.REVOKE]);
    assertEqual(byId[PENDING_EMAIL.id], [INVITATIONS_TEXT.SEND_AGAIN, INVITATIONS_TEXT.REVOKE]);
    assertEqual(byId[ACCEPTED_EMAIL.id], []);
    assertEqual(byId[REVOKED_LINK.id], []);
  });

  it("a row's Copy link copies that link: the site's address with its token", async () => {
    const { panel, clipboard } = await renderLoaded();
    const row = tableRows(panel).find((candidate) => candidate.id === PART_USED_LINK.id).row;
    buttonIn(row, INVITATIONS_TEXT.COPY).click();
    await waitFor(() => clipboard.written.length === 1, 'the copy');
    assertEqual(clipboard.written, [buildInviteUrl(LOCAL_SITE, PART_USED_LINK.token)]);
    await waitFor(() => row.textContent.includes(INVITATIONS_TEXT.COPIED), 'the confirmation');
  });

  it("a row's Copy link without a clipboard shows the link selected in that row", async () => {
    // null, not undefined: undefined would mean "use the default" (navigator.clipboard).
    const { panel } = await renderLoaded({ clipboard: null });
    await attached(panel, async () => {
      const row = tableRows(panel).find((candidate) => candidate.id === PENDING_LINK.id).row;
      buttonIn(row, INVITATIONS_TEXT.COPY).click();
      await waitFor(() => row.textContent.includes(INVITATIONS_TEXT.SELECTED), 'the fallback');
      const shown = row.querySelector('input');
      assertEqual(shown.hidden, false);
      assertEqual(shown.value, buildInviteUrl(LOCAL_SITE, PENDING_LINK.token));
      assertEqual(document.activeElement, shown);
    });
  });

  it('says so when there are no invitations this year', async () => {
    const { panel } = await renderLoaded({ client: createFakeClient({ list: [{ data: [], error: null }] }) });
    assertEqual(panel.querySelector('.invitations-table'), null);
    assert(panel.textContent.includes(INVITATIONS_TEXT.LIST_EMPTY), 'the empty message');
  });

  it('a failed load says so, logs the error, and Try again loads it', async () => {
    const failure = { message: 'Failed to fetch' };
    const client = createFakeClient({ list: [{ data: null, error: failure }, { data: LIST, error: null }] });
    let panel = null;
    const errors = await captureConsole('error', async () => {
      ({ panel } = await renderLoaded({ client }));
    });
    assert(errors.some((call) => call.includes(failure)), 'the error is logged');
    const alert = panel.querySelector('.invitations-list [role="alert"]');
    assert(alert?.textContent.includes(INVITATIONS_TEXT.LIST_FAILED), 'says the list failed');
    buttonIn(alert, INVITATIONS_TEXT.TRY_AGAIN).click();
    await waitFor(() => tableRows(panel).length === LIST.length, 'the list after Try again');
  });

  it('text from the database is shown as text, never as markup', async () => {
    // Harmless markup on purpose: a script payload (onerror=alert…) would block
    // the test page if it ever ran, instead of failing this test.
    const sneaky = invitation({ id: '00000000-0000-4000-8000-0000000000c1', type: 'email', email: '<b>bold</b>@x.y' });
    const client = createFakeClient({
      list: [{ data: [sneaky], error: null }],
      guests: [{ data: [guest({ name: '<i>Italic</i> Name', email: '<u>u</u>@x.y' })], error: null }],
    });
    const { panel } = await renderLoaded({ client });
    assertEqual(panel.querySelector('b, i, u'), null, 'no element was made from the text');
    assert(panel.textContent.includes('<b>bold</b>@x.y'), 'the invitation email, as typed');
    assert(panel.textContent.includes('<i>Italic</i> Name'), 'the name, as typed');
    assert(panel.textContent.includes('<u>u</u>@x.y'), "the guest's email, as typed");
  });
});

describe('admin invitations: making a link', () => {
  it('a form for how many people, 1 by default, with a label, a hint and Create link', async () => {
    const { panel } = await renderLoaded();
    const { input, submit: button } = linkForm(panel);
    assertEqual(input.value, '1');
    assertEqual(input.getAttribute('min'), '1');
    assertEqual(input.getAttribute('max'), String(MAX_LINK_USES));
    assert(panel.querySelector(`label[for="${input.id}"]`)?.textContent, 'labelled');
    assert(input.getAttribute('aria-describedby'), 'has a hint');
    assertEqual(button.textContent, INVITATIONS_TEXT.CREATE);
  });

  it('creates the link, copies it straight away, shows it, and puts it at the top of the list', async () => {
    const { panel, client, clipboard } = await renderLoaded();
    const { form, input, feedback } = linkForm(panel);
    input.value = '3';
    submit(form);
    await waitFor(() => feedback.textContent !== '', 'the confirmation');

    const inserted = client.ofKind('insert');
    assertEqual(inserted.length, 1);
    assertEqual(inserted[0].steps[0], ['insert', { type: 'link', max_uses: 3 }]);
    const newToken = '1'.repeat(64);
    const url = buildInviteUrl(LOCAL_SITE, newToken);
    assertEqual(clipboard.written, [url], 'copied to the clipboard without another click');
    assertEqual(feedback.textContent, INVITATIONS_TEXT.CREATED_AND_COPIED);
    assertEqual(feedback.dataset.tone, 'success');
    const box = panel.querySelector('.invitations-new-link');
    assertEqual(box.hidden, false);
    assertEqual(box.querySelector('input').value, url, 'the link is shown');

    const top = tableRows(panel)[0];
    assertEqual(top.cells.Uses, '0 of 3');
    assertEqual(top.cells.Status, 'Pending');

    buttonIn(box, INVITATIONS_TEXT.COPY).click();
    await waitFor(() => clipboard.written.length === 2, 'the second copy');
    assertEqual(clipboard.written[1], url);
  });

  it("when the clipboard refuses after the request (Safari does), the new link is selected instead", async () => {
    let panel = null;
    await captureConsole('warn', async () => {
      ({ panel } = await renderLoaded({ clipboard: fakeClipboard({ refuse: true }) }));
      await attached(panel, async () => {
        const { form, feedback } = linkForm(panel);
        submit(form);
        await waitFor(() => feedback.textContent !== '', 'the confirmation');
        assertEqual(feedback.textContent, INVITATIONS_TEXT.CREATED_SELECT);
        const field = panel.querySelector('.invitations-new-link input');
        assertEqual(document.activeElement, field);
        assertEqual([field.selectionStart, field.selectionEnd], [0, field.value.length]);
      });
    });
  });

  it('an invalid number shows an error on the field and sends nothing', async () => {
    const { panel, client } = await renderLoaded();
    const { form, input, error } = linkForm(panel);
    await attached(panel, async () => {
      for (const bad of ['0', String(MAX_LINK_USES + 1), '', '1.5']) {
        input.value = bad;
        submit(form);
        assertEqual(error.hidden, false, `${JSON.stringify(bad)}: error shows`);
        assertEqual(error.textContent, INVITATIONS_TEXT.MAX_USES_INVALID);
        assertEqual(input.getAttribute('aria-invalid'), 'true');
        assertEqual(document.activeElement, input, 'focus goes to the field');
      }
      input.value = '2';
      submit(form);
      await waitFor(() => client.ofKind('insert').length === 1, 'the insert');
      assertEqual(error.hidden, true, 'the error goes once it is fixed');
      assertEqual(input.getAttribute('aria-invalid'), null);
    });
    assertEqual(client.ofKind('insert').length, 1, 'only the valid one was sent');
  });

  it('a second press while creating sends one insert', async () => {
    const hold = deferred();
    const client = createFakeClient({ insert: [hold.promise] });
    const { panel } = await renderLoaded({ client });
    const { form, submit: button } = linkForm(panel);
    submit(form);
    submit(form);
    await settle();
    assertEqual(button.disabled, true);
    assertEqual(button.textContent, INVITATIONS_TEXT.CREATING);
    hold.resolve({ data: invitation({ id: '30000000-0000-4000-8000-000000000001', token: token('9') }), error: null });
    await waitFor(() => !button.disabled, 'the button back');
    assertEqual(client.ofKind('insert').length, 1);
  });

  it("a failed insert says so, logs Supabase's error, and adds nothing", async () => {
    const refusal = { code: '42501', message: 'new row violates row-level security policy' };
    const { panel } = await renderLoaded({ client: createFakeClient({ insert: [{ data: null, error: refusal }] }) });
    const { form, feedback, submit: button } = linkForm(panel);
    const errors = await captureConsole('error', async () => {
      submit(form);
      await waitFor(() => feedback.textContent !== '', 'the failure');
    });
    assertEqual(feedback.textContent, INVITATIONS_TEXT.CREATE_FAILED);
    assertEqual(feedback.dataset.tone, 'error');
    assert(errors.some((call) => call.includes(refusal)), 'logged');
    assertEqual(tableRows(panel).length, LIST.length);
    assertEqual(panel.querySelector('.invitations-new-link').hidden, true);
    assertEqual(button.disabled, false);
  });
});

describe('admin invitations: revoking', () => {
  it('asks first, then revokes: the row shows Revoked and loses its buttons', async () => {
    const { panel, client, confirmations } = await renderLoaded();
    const row = () => tableRows(panel).find((candidate) => candidate.id === PENDING_LINK.id);
    buttonIn(row().row, INVITATIONS_TEXT.REVOKE).click();
    await waitFor(() => row().cells.Status === 'Revoked', 'the revoked row');
    assertEqual(confirmations.length, 1, 'asked once');
    assertEqual(confirmations[0], INVITATIONS_TEXT.CONFIRM_REVOKE_LINK);
    assertEqual(client.ofKind('update').length, 1);
    assertEqual(client.ofKind('update')[0].steps[1], ['eq', 'id', PENDING_LINK.id]);
    assertEqual(row().buttons, []);
    assert(panel.querySelector('.invitations-list .login-feedback').textContent.includes(INVITATIONS_TEXT.REVOKED), 'says it worked');
  });

  it('the question for an email invitation names the address', async () => {
    const { panel, confirmations } = await renderLoaded({ confirm: () => false });
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_EMAIL.id).row;
    buttonIn(row, INVITATIONS_TEXT.REVOKE).click();
    await settle();
    assertEqual(confirmations, [INVITATIONS_TEXT.confirmRevokeEmail('pat@example.com')]);
  });

  it('saying no sends nothing and changes nothing', async () => {
    const { panel, client } = await renderLoaded({ confirm: () => false });
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_LINK.id).row;
    buttonIn(row, INVITATIONS_TEXT.REVOKE).click();
    await settle();
    assertEqual(client.ofKind('update').length, 0);
    assertEqual(tableRows(panel).find((candidate) => candidate.id === PENDING_LINK.id).cells.Status, 'Pending');
  });

  it('an invitation used up since the list loaded (55000): says so and reloads the list', async () => {
    const usedUp = { ...PENDING_LINK, status: 'accepted', use_count: 1, accepted_at: '2026-12-06T17:00:00.5+00:00' };
    const client = createFakeClient({
      update: [{ data: null, error: { code: '55000', message: 'used up' } }],
      list: [{ data: LIST, error: null }, { data: LIST.map((row) => (row.id === PENDING_LINK.id ? usedUp : row)), error: null }],
    });
    const { panel } = await renderLoaded({ client });
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_LINK.id).row;
    // Not a fault, just a race with a guest: a warning, not an error.
    const warnings = await captureConsole('warn', async () => {
      buttonIn(row, INVITATIONS_TEXT.REVOKE).click();
      await waitFor(() => tableRows(panel).find((candidate) => candidate.id === PENDING_LINK.id)?.cells.Status === 'Accepted', 'the reloaded list');
    });
    assertEqual(warnings.length, 1, 'one warning');
    assertEqual(panel.querySelector('.invitations-list .login-feedback').textContent, INVITATIONS_TEXT.REVOKE_USED_UP);
    assertEqual(client.ofKind('list').length, 2, 'loaded again');
  });

  it("any other failure says so, logs it, and leaves the row as it was, so it can be tried again", async () => {
    const failure = { message: 'Failed to fetch' };
    const { panel } = await renderLoaded({ client: createFakeClient({ update: [{ data: null, error: failure }] }) });
    const find = () => tableRows(panel).find((candidate) => candidate.id === PENDING_EMAIL.id);
    const errors = await captureConsole('error', async () => {
      buttonIn(find().row, INVITATIONS_TEXT.REVOKE).click();
      await waitFor(() => panel.querySelector('.invitations-list .login-feedback').textContent !== '', 'the failure');
    });
    assertEqual(panel.querySelector('.invitations-list .login-feedback').textContent, INVITATIONS_TEXT.REVOKE_FAILED);
    assert(errors.some((call) => call.includes(failure)), 'logged');
    assertEqual(find().cells.Status, 'Pending');
    const button = buttonIn(find().row, INVITATIONS_TEXT.REVOKE);
    assert(button && !button.disabled, 'Revoke is there to press again');
  });
});

describe('admin invitations: non-responders', () => {
  it("lists active guests who haven't answered, with their email, and a count", async () => {
    const { panel } = await renderLoaded();
    const section = panel.querySelector('.invitations-non-responders');
    const items = [...section.querySelectorAll('li')];
    assertEqual(
      items.map((item) => item.querySelector('.invitations-person-name').textContent),
      ['bea', 'Zoe']
    );
    assertEqual(
      items.map((item) => item.querySelector('.invitations-person-email').textContent),
      ['bea@example.com', 'zoe@example.com']
    );
    assert(section.textContent.includes(INVITATIONS_TEXT.nonResponderCount(2)), 'the count');
  });

  it("marks someone who hasn't sent the registration form yet", async () => {
    const { panel } = await renderLoaded();
    const items = [...panel.querySelectorAll('.invitations-non-responders li')];
    assert(items[0].textContent.includes(INVITATIONS_TEXT.NOT_REGISTERED), 'bea is marked');
    assert(!items[1].textContent.includes(INVITATIONS_TEXT.NOT_REGISTERED), 'Zoe is not');
  });

  it('says so when everyone has answered', async () => {
    const { panel } = await renderLoaded({ client: createFakeClient({ guests: [{ data: [guest({ rsvp: 'attending' })], error: null }] }) });
    const section = panel.querySelector('.invitations-non-responders');
    assertEqual(section.querySelector('li'), null);
    assert(section.textContent.includes(INVITATIONS_TEXT.NON_RESPONDERS_EMPTY), 'the empty message');
  });

  it('the count reads naturally for one guest', () => {
    assertEqual(INVITATIONS_TEXT.nonResponderCount(1), "1 guest hasn't answered yet.");
    assertEqual(INVITATIONS_TEXT.nonResponderCount(2), "2 guests haven't answered yet.");
  });

  it('a failed load says so, logs it, and Try again loads it', async () => {
    const failure = { code: '42501', message: 'admin_list_users: only an active admin may list users' };
    const client = createFakeClient({ guests: [{ data: null, error: failure }, { data: GUESTS, error: null }] });
    let panel = null;
    const errors = await captureConsole('error', async () => {
      ({ panel } = await renderLoaded({ client }));
    });
    assert(errors.some((call) => call.includes(failure)), 'logged');
    const section = panel.querySelector('.invitations-non-responders');
    const alert = section.querySelector('[role="alert"]');
    assert(alert?.textContent.includes(INVITATIONS_TEXT.NON_RESPONDERS_FAILED), 'says it failed');
    buttonIn(alert, INVITATIONS_TEXT.TRY_AGAIN).click();
    await waitFor(() => section.querySelectorAll('li').length === 2, 'the list after Try again');
  });
});

describe('admin invitations: the panel', () => {
  it('has sections for the link, email invitations (ISSUE-023), the list and non-responders, each with a heading', async () => {
    const { panel } = await renderLoaded();
    assertEqual(
      [...panel.querySelectorAll('section h3')].map((heading) => heading.textContent),
      [INVITATIONS_TEXT.LINK_HEADING, INVITATIONS_TEXT.EMAIL_HEADING, INVITATIONS_TEXT.LIST_HEADING, INVITATIONS_TEXT.NON_RESPONDERS_HEADING]
    );
    const email = panel.querySelector('.invitations-email');
    assert(email.querySelector('.invitations-email-form'), "ISSUE-023's form, second");
    assertEqual(email.querySelector('.placeholder'), null, 'no placeholder left');
  });

  it("uses the site's address from the view context for links", async () => {
    const { panel, clipboard } = await renderLoaded({ context: { baseUrl: LIVE_SITE } });
    buttonIn(tableRows(panel).find((row) => row.id === PENDING_LINK.id).row, INVITATIONS_TEXT.COPY).click();
    await waitFor(() => clipboard.written.length === 1, 'the copy');
    assertEqual(clipboard.written[0], `${LIVE_SITE}?invite=${PENDING_LINK.token}`);
  });

  it('after the admin leaves, a late list is not drawn', async () => {
    const hold = deferred();
    const context = panelContext({ client: createFakeClient({ list: [hold.promise] }) });
    const panel = renderInvitationsPanel(context, { clipboard: fakeClipboard(), confirm: () => true, now: () => NOW });
    context.leave();
    hold.resolve({ data: LIST, error: null });
    await settle();
    await settle();
    assertEqual(panel.querySelector('.invitations-table'), null, 'no table');
    assert(panel.querySelector('.invitations-list [data-state="loading"]'), 'still as it was left');
  });

  it('after the admin leaves, a late failure changes nothing and logs nothing', async () => {
    const hold = deferred();
    const context = panelContext({ client: createFakeClient({ list: [hold.promise] }) });
    const panel = renderInvitationsPanel(context, { clipboard: fakeClipboard(), confirm: () => true, now: () => NOW });
    context.leave();
    const errors = await captureConsole('error', async () => {
      hold.resolve({ data: null, error: { message: 'too late' } });
      await settle();
      await settle();
    });
    assertEqual(errors.length, 0);
    assertEqual(panel.querySelector('.invitations-list [role="alert"]'), null);
  });
});

/* ------------------------------------------------------------------------- */
/* 8. In admin.js, and on a phone                                            */
/* ------------------------------------------------------------------------- */

describe('admin invitations: in the admin page', () => {
  it('is the Invitations panel, which #/admin opens', async () => {
    const entry = ADMIN_PANELS.find((panel) => panel.key === 'invitations');
    assertEqual(entry.render, renderInvitationsPanel);
    const page = renderAdmin(panelContext({ subpath: undefined, route: { page: PAGE.ADMIN, subpath: [], known: true } }));
    const card = page.querySelector('[data-admin-panel="invitations"]');
    assert(card.querySelector('.invitations-link-form'), 'the panel is drawn in its card');
    await waitFor(() => !card.querySelector('[data-state="loading"]'), 'the lists');
  });
});

describe('admin invitations: layout', () => {
  /**
   * Renders the loaded panel in an iframe of the given width with styles.css,
   * inside the card admin.js puts it in (.admin-panel breaks words anywhere,
   * which the table has to undo), and measures it.
   */
  async function panelAt(width) {
    const { panel } = await renderLoaded();
    const card = document.createElement('section');
    card.className = 'admin-panel';
    card.append(panel);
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
      const linkRow = panel.querySelector(`tr[data-invitation-id="${PENDING_LINK.id}"]`);
      const [copy, revoke] = [INVITATIONS_TEXT.COPY, INVITATIONS_TEXT.REVOKE].map((label) => buttonIn(linkRow, label).getBoundingClientRect());
      const typeText = doc.createRange();
      typeText.selectNodeContents(panel.querySelector(`tr[data-invitation-id="${PENDING_EMAIL.id}"] td[data-label="Type"]`));
      return {
        pageOverflows: doc.documentElement.scrollWidth > width,
        buttonHeights: [...panel.querySelectorAll('button')].filter((button) => button.offsetParent).map((button) => button.getBoundingClientRect().height),
        headerShown: frame.contentWindow.getComputedStyle(panel.querySelector('.invitations-table thead')).position !== 'absolute',
        actionsDisplay: frame.contentWindow.getComputedStyle(linkRow.querySelector('.invitations-actions-cell')).display,
        buttonsOnOneLine: Math.abs(copy.top - revoke.top) < 1 && copy.right <= revoke.left,
        // A short word like "Email" never breaks inside, though the card breaks words anywhere: one line box.
        typeLines: typeText.getClientRects().length,
      };
    } finally {
      frame.remove();
    }
  }

  it('on a phone nothing is wider than the screen, and every button is a 44px touch target', async () => {
    const { pageOverflows, buttonHeights, headerShown } = await panelAt(PHONE_WIDTH_PX);
    assertEqual(pageOverflows, false, 'nothing is wider than the phone');
    assert(buttonHeights.length > 0, 'measured some buttons');
    for (const height of buttonHeights) {
      assert(height >= MIN_TOUCH_TARGET_PX, `a button is ${height}px tall`);
    }
    assertEqual(headerShown, false, 'the column headings give way to a label in each cell');
  });

  it('on a phone Copy link and Revoke sit side by side', async () => {
    const { buttonsOnOneLine } = await panelAt(PHONE_WIDTH_PX);
    assert(buttonsOnOneLine, 'side by side');
  });

  it('on a wide screen the list is a table with its column headings, one row per invitation', async () => {
    // Just wide enough for the table (48rem inside the card): where columns are tightest.
    const { headerShown, pageOverflows, actionsDisplay, buttonsOnOneLine, typeLines } = await panelAt(TIGHT_TABLE_WIDTH_PX);
    assertEqual(headerShown, true);
    assertEqual(pageOverflows, false);
    assertEqual(actionsDisplay, 'table-cell', 'the buttons\' cell is still a table cell');
    assert(buttonsOnOneLine, 'Copy link and Revoke side by side');
    assertEqual(typeLines, 1, '"Email" on one line');
  });
});
