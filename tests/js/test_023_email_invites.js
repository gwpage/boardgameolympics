/**
 * tests/js/test_023_email_invites.js: email invitations in the admin's
 * Invitations panel (ISSUE-023, ADR-042).
 *
 * Covers:
 *  1. parseEmailList: splits what the admin typed on commas, spaces and new
 *     lines, trims, lowercases, keeps one of each address and flags entries
 *     that aren't addresses.
 *  2. validateEmailList: the form's check (nothing typed, bad entries, too
 *     many at once).
 *  3. planEmailResults and summarizeResults: a result for each address from
 *     create_email_invitations()'s answer, and the counts the summary shows.
 *  4. The database and the send: what createEmailInvitations and
 *     sendEmailInvitation send.
 *  5. The form in the panel: errors, one call to the database, the sends one
 *     at a time, a result per address, failures kept for Retry, the list
 *     updated, and leaving in the middle.
 *  6. Send again on pending email invitations in the list.
 *  7. The layout with the real stylesheet, on a phone and a wide screen.
 *
 * Nothing touches the network: the Supabase client (its database calls and
 * functions.invoke) is a fake. What the database itself decides (admin only,
 * who's skipped, tokens) is tests/db/test_023_email_invitations.sql. How
 * email.js turns the Edge Function's answers into messages is
 * test_022_email.js.
 */

import { describe, it, assert, assertEqual, assertRejects, assertThrows } from '../harness.js';
import {
  EMAIL_OUTCOME,
  INVITATION_COLUMNS,
  INVITATIONS_TEXT,
  MAX_EMAILS_PER_BATCH,
  RESULT_STATE,
  createEmailInvitations,
  parseEmailList,
  planEmailResults,
  renderInvitationsPanel,
  sendEmailInvitation,
  summarizeResults,
  validateEmailList,
} from '../../public/js/admin-invitations.js';
import { INVITE_MESSAGE } from '../../public/js/email.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const WIDE_WIDTH_PX = 1280;
const MIN_TOUCH_TARGET_PX = 44;

/** Where the site is served locally (app.js's baseUrl), and in production. */
const LOCAL_SITE = 'http://localhost:8000/public/';
const LIVE_SITE = 'https://boardgameolympics.net/';

const YEAR = 2026;
const NOW = new Date('2026-12-06T18:00:00Z');

/** 64 lowercase hex characters, like the database's tokens. */
const token = (digit) => digit.repeat(64);

/** The columns of INVITATION_COLUMNS, in order. */
const INVITATION_KEYS = INVITATION_COLUMNS.split(',');

/** An invitation row as PostgREST returns it, with INVITATION_COLUMNS. */
function invitation(overrides = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'email',
    email: 'pat@example.com',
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

/** A row of create_email_invitations()'s answer: the outcome, the address, and the invitation's columns (null unless there is one). */
function answerRow(outcome, email, overrides = {}) {
  const empty = Object.fromEntries(INVITATION_KEYS.map((key) => [key, null]));
  return { outcome, ...empty, email, ...overrides };
}

/** The list the panel loads: one pending email invitation, one pending link, one accepted email invitation. */
const PENDING_EMAIL = invitation({ id: '00000000-0000-4000-8000-0000000000b1', email: 'pat@example.com', token: token('2'), created_at: '2026-12-05T10:00:00.5+00:00' });
const PENDING_LINK = invitation({ id: '00000000-0000-4000-8000-0000000000b2', type: 'link', email: null, token: token('1'), created_at: '2026-12-04T10:00:00.5+00:00' });
const ACCEPTED_EMAIL = invitation({
  id: '00000000-0000-4000-8000-0000000000b3',
  email: 'sam@example.com',
  token: token('4'),
  status: 'accepted',
  use_count: 1,
  accepted_at: '2026-12-02T09:00:00.5+00:00',
  created_at: '2026-12-01T10:00:00.5+00:00',
});
const LIST = [PENDING_EMAIL, PENDING_LINK, ACCEPTED_EMAIL];

const ADMIN_PROFILE = Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000023', name: 'Robin', role: ROLE.ADMIN });
const ADMIN_ACCOUNT = Object.freeze({
  state: ACCOUNT.MEMBER,
  session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000023', email: 'robin@example.com' } },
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

/** The invite-user function's answers, as supabase-js's functions.invoke() gives them. */
const SENT = () => ({ data: { ok: true }, error: null });
const UNREACHABLE = () => ({ data: null, error: { name: 'FunctionsFetchError', context: new TypeError('Failed to fetch') } });
const HAS_ACCOUNT = () => ({
  data: null,
  error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error: 'already_registered' }), { status: 409 }) },
});

/**
 * create_email_invitations() as the database answers it, for addresses that
 * aren't in `known` (address → outcome): each is created, with a fresh id
 * and token.
 */
function databaseAnswer(known = {}) {
  let made = 0;
  return (request) => {
    const rows = request.args.emails.map((email) => {
      const outcome = known[email] ?? EMAIL_OUTCOME.CREATED;
      if (outcome === EMAIL_OUTCOME.CREATED) {
        made += 1;
        return answerRow(outcome, email, {
          ...invitation({
            id: `30000000-0000-4000-8000-${String(made).padStart(12, '0')}`,
            email,
            token: `${String(made % 10)}c`.repeat(32),
            created_at: `2026-12-06T17:59:5${made % 10}.5+00:00`,
          }),
        });
      }
      if (outcome === EMAIL_OUTCOME.ALREADY_INVITED) {
        return answerRow(outcome, email, { ...PENDING_EMAIL, email });
      }
      return answerRow(outcome, email);
    });
    return { data: rows, error: null };
  };
}

/**
 * A stand-in for the supabase-js client, answering the panel's requests the
 * way PostgREST and the Edge Function would. Each kind of request takes its
 * answers from a queue; the last answer repeats. An answer is a result
 * ({ data, error }), a function of the request giving one, or a promise of one.
 *   year     rpc('current_event_year')
 *   list     from('invitations').select(…).eq(…).order(…)
 *   guests   rpc('admin_list_users').select(…)
 *   create   rpc('create_email_invitations', { emails }).select(…)
 *   send     functions.invoke('invite-user', { body })
 * `requests` records every request: { kind, rpc|table|fn, args, steps }.
 */
function createFakeClient(answers = {}) {
  const requests = [];
  const defaults = {
    year: [{ data: YEAR, error: null }],
    list: [{ data: LIST.map((row) => ({ ...row })), error: null }],
    guests: [{ data: [], error: null }],
    create: [databaseAnswer()],
    send: [SENT],
  };
  const queues = Object.fromEntries(Object.entries({ ...defaults, ...answers }).map(([kind, queue]) => [kind, [...queue]]));
  const answer = (kind, request) => {
    requests.push(request);
    const queue = queues[kind];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return Promise.resolve().then(() => (typeof next === 'function' ? next(request) : next));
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
      single: () => finish(),
      maybeSingle: () => finish(),
      then: (resolve, reject) => finish().then(resolve, reject),
    };
    return builder;
  };

  const RPC_KINDS = new Map([
    ['current_event_year', 'year'],
    ['admin_list_users', 'guests'],
    ['create_email_invitations', 'create'],
  ]);

  return {
    requests,
    ofKind: (kind) => requests.filter((request) => request.kind === kind),
    rpc(name, args) {
      const kind = RPC_KINDS.get(name) ?? 'unknown';
      const request = { kind, rpc: name, args, steps: [] };
      return builderFor(request, () => answer(kind, request));
    },
    from(table) {
      const request = { kind: 'list', table, steps: [] };
      return builderFor(request, () => answer('list', request));
    },
    functions: {
      invoke(fn, options) {
        return answer('send', { kind: 'send', fn, args: options, steps: [] });
      },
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

/** Renders the panel with fakes, waits for its lists, and returns its parts. */
async function renderLoaded({ client = createFakeClient(), context = {} } = {}) {
  const fullContext = panelContext({ client, ...context });
  const panel = renderInvitationsPanel(fullContext, { clipboard: null, confirm: () => true, now: () => NOW });
  await waitFor(() => !panel.querySelector('[data-state="loading"]'), 'the lists to load');
  return { panel, client, context: fullContext };
}

/** The email form's parts. */
function emailForm(panel) {
  const form = panel.querySelector('.invitations-email-form');
  return {
    form,
    input: form.querySelector('textarea[name="emails"]'),
    submit: form.querySelector('button[type="submit"]'),
    error: form.querySelector('.login-field-error'),
    feedback: form.querySelector('.login-feedback'),
  };
}

function submit(form) {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/** Types `text` into the email form and sends it. */
function sendEmails(panel, text) {
  const { form, input } = emailForm(panel);
  input.value = text;
  submit(form);
}

/** The results, as { email, state, text, buttons, item }. */
function results(panel) {
  return [...panel.querySelectorAll('.invitations-result')].map((item) => ({
    item,
    email: item.querySelector('.invitations-result-email').textContent,
    state: item.dataset.state,
    text: item.textContent,
    buttons: [...item.querySelectorAll('button')].map((button) => button.textContent),
  }));
}

function summaryText(panel) {
  return panel.querySelector('.invitations-results-summary')?.textContent ?? '';
}

/** Waits until no result is waiting or sending. */
function allSettled(panel) {
  return waitFor(
    () => results(panel).length > 0 && results(panel).every((result) => result.state !== RESULT_STATE.WAITING && result.state !== RESULT_STATE.SENDING),
    'every send to finish'
  );
}

function buttonIn(element, label) {
  return [...element.querySelectorAll('button')].find((button) => button.textContent === label);
}

/** The rows of the invitation table, as { id, row, status, buttons }. */
function tableRows(panel) {
  return [...panel.querySelectorAll('.invitations-table tbody tr')].map((row) => ({
    id: row.dataset.invitationId,
    row,
    sentTo: row.querySelector('td[data-label="Sent to"]').textContent,
    status: row.querySelector('td[data-label="Status"]').textContent,
    buttons: [...row.querySelectorAll('button')].map((button) => button.textContent),
  }));
}

/** What each functions.invoke() call sent: [{ email, redirectTo }]. */
function sends(client) {
  return client.ofKind('send').map((request) => {
    assertEqual(request.fn, 'invite-user', 'the invite-user function');
    return request.args.body;
  });
}

/* ------------------------------------------------------------------------- */
/* 1. parseEmailList                                                         */
/* ------------------------------------------------------------------------- */

describe('email invitations: parseEmailList', () => {
  it('splits on commas, spaces and new lines (and tabs and semicolons), ignoring empty pieces', () => {
    const parsed = parseEmailList('a@example.com, b@example.com\nc@example.com d@example.com\te@example.com;f@example.com,,\n\n ');
    assertEqual(parsed.emails, ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com', 'e@example.com', 'f@example.com']);
    assertEqual(parsed.invalid, []);
    assertEqual(parsed.duplicates, []);
  });

  it('trims and lowercases each address', () => {
    assertEqual(parseEmailList('  Pat.Smith@Example.COM  \r\n').emails, ['pat.smith@example.com']);
  });

  it('keeps the first of each address, ignoring case, in the order typed, and lists each repeat', () => {
    const parsed = parseEmailList('b@example.com a@example.com B@EXAMPLE.com b@example.com a@example.com');
    assertEqual(parsed.emails, ['b@example.com', 'a@example.com']);
    assertEqual(parsed.duplicates, ['b@example.com', 'b@example.com', 'a@example.com']);
  });

  it("flags entries that aren't addresses, as typed, each once, without stopping the rest", () => {
    const parsed = parseEmailList('pat@example.com Bob@ bob@ @example.com Bob@ sam@example.com');
    assertEqual(parsed.emails, ['pat@example.com', 'sam@example.com']);
    assertEqual(parsed.invalid, ['Bob@', 'bob@', '@example.com']);
  });

  it("uses the sign-in form's rule: something@something.something, at most 254 characters", () => {
    const at254 = `${'x'.repeat(254 - '@example.com'.length)}@example.com`;
    const parsed = parseEmailList(`a@b a@b.co a@.com a@b..com a@@b.com ${at254} x${at254}`);
    assertEqual(parsed.emails, ['a@b.co', at254]);
    assertEqual(parsed.invalid, ['a@b', 'a@.com', 'a@b..com', 'a@@b.com', `x${at254}`]);
  });

  it('refuses what pasting "Name <address>" or a mailto: link leaves behind, rather than sending it', () => {
    const parsed = parseEmailList('Pat <pat@example.com> mailto:sam@example.com "kim"@example.com (lee)@example.com');
    assertEqual(parsed.emails, []);
    assertEqual(parsed.invalid, ['Pat', '<pat@example.com>', 'mailto:sam@example.com', '"kim"@example.com', '(lee)@example.com']);
  });

  it('nothing typed gives nothing', () => {
    for (const text of ['', '   \n\t ', ',;,', undefined, null]) {
      assertEqual(parseEmailList(text), { emails: [], invalid: [], duplicates: [] }, JSON.stringify(text));
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 2. validateEmailList                                                      */
/* ------------------------------------------------------------------------- */

describe('email invitations: validateEmailList', () => {
  it('nothing typed asks for an address', () => {
    assertEqual(validateEmailList('  \n '), { ok: false, error: INVITATIONS_TEXT.EMAILS_EMPTY });
  });

  it('names the entries that need fixing, one or several', () => {
    assertEqual(validateEmailList('pat@example.com bob@'), { ok: false, error: INVITATIONS_TEXT.emailsInvalid(['bob@']) });
    assertEqual(validateEmailList('bob@, kim'), { ok: false, error: INVITATIONS_TEXT.emailsInvalid(['bob@', 'kim']) });
    assert(INVITATIONS_TEXT.emailsInvalid(['bob@']).includes('bob@'), 'names it');
    assert(INVITATIONS_TEXT.emailsInvalid(['bob@', 'kim']).includes('bob@, kim'), 'names both');
    assert(INVITATIONS_TEXT.emailsInvalid(['bob@']) !== INVITATIONS_TEXT.emailsInvalid(['bob@', 'kim']).replace('bob@, kim', 'bob@'), 'one reads as one');
  });

  it(`allows ${MAX_EMAILS_PER_BATCH} addresses at a time; repeats don't count`, () => {
    const addresses = (count) => Array.from({ length: count }, (_, index) => `guest${index}@example.com`);
    const atLimit = validateEmailList([...addresses(MAX_EMAILS_PER_BATCH), 'guest0@example.com'].join(' '));
    assertEqual(atLimit.ok, true);
    assertEqual(atLimit.emails.length, MAX_EMAILS_PER_BATCH);
    assertEqual(atLimit.duplicates, ['guest0@example.com']);
    assertEqual(validateEmailList(addresses(MAX_EMAILS_PER_BATCH + 1).join(' ')), {
      ok: false,
      error: INVITATIONS_TEXT.emailsTooMany(MAX_EMAILS_PER_BATCH + 1),
    });
  });

  it('gives the addresses to invite and the repeats to report', () => {
    assertEqual(validateEmailList('Pat@example.com, sam@example.com pat@example.com'), {
      ok: true,
      emails: ['pat@example.com', 'sam@example.com'],
      duplicates: ['pat@example.com'],
    });
  });
});

/* ------------------------------------------------------------------------- */
/* 3. planEmailResults and summarizeResults                                  */
/* ------------------------------------------------------------------------- */

describe('email invitations: results and the summary', () => {
  const ROWS = [
    answerRow(EMAIL_OUTCOME.CREATED, 'new@example.com', { ...invitation({ id: 'i-new', email: 'new@example.com', token: token('7') }) }),
    answerRow(EMAIL_OUTCOME.ALREADY_INVITED, 'pat@example.com', { ...PENDING_EMAIL }),
    answerRow(EMAIL_OUTCOME.REGISTERED, 'sam@example.com'),
    answerRow(EMAIL_OUTCOME.REMOVED, 'lee@example.com'),
    answerRow(EMAIL_OUTCOME.INVALID, 'odd@example.com'),
  ];

  it('one result per address, in order, then one per repeat', () => {
    const planned = planEmailResults(ROWS, ['new@example.com']);
    assertEqual(
      planned.map((result) => [result.email, result.state]),
      [
        ['new@example.com', RESULT_STATE.WAITING],
        ['pat@example.com', RESULT_STATE.SKIPPED],
        ['sam@example.com', RESULT_STATE.SKIPPED],
        ['lee@example.com', RESULT_STATE.SKIPPED],
        ['odd@example.com', RESULT_STATE.SKIPPED],
        ['new@example.com', RESULT_STATE.SKIPPED],
      ]
    );
  });

  it('says why each was skipped', () => {
    const planned = planEmailResults(ROWS, ['new@example.com']);
    assertEqual(
      planned.map((result) => result.message),
      [
        '',
        INVITATIONS_TEXT.SKIPPED_ALREADY_INVITED,
        INVITATIONS_TEXT.SKIPPED_REGISTERED,
        INVITATIONS_TEXT.SKIPPED_REMOVED,
        INVITATIONS_TEXT.SKIPPED_INVALID,
        INVITATIONS_TEXT.SKIPPED_REPEAT,
      ]
    );
  });

  it('a new invitation, and one already pending, carry the invitation with just the list\'s columns', () => {
    const [created, alreadyInvited, registered] = planEmailResults(ROWS, []);
    assertEqual(Object.keys(created.invitation), INVITATION_KEYS);
    assertEqual(created.invitation.token, token('7'));
    assertEqual(alreadyInvited.invitation.id, PENDING_EMAIL.id);
    assertEqual(registered.invitation, null);
  });

  it('an outcome the panel doesn\'t know is shown as it is, never hidden', () => {
    const [result] = planEmailResults([answerRow('maybe_later', 'kim@example.com')], []);
    assertEqual(result.state, RESULT_STATE.SKIPPED);
    assert(result.message.includes('maybe_later'), result.message);
  });

  it('counts sent, skipped and failed; waiting and sending count as still to go', () => {
    const states = [
      RESULT_STATE.SENT,
      RESULT_STATE.SENT,
      RESULT_STATE.SKIPPED,
      RESULT_STATE.FAILED,
      RESULT_STATE.SKIPPED,
      RESULT_STATE.SKIPPED,
      RESULT_STATE.WAITING,
      RESULT_STATE.SENDING,
    ];
    assertEqual(summarizeResults(states.map((state) => ({ state }))), { sent: 2, skipped: 3, failed: 1, waiting: 2 });
    assertEqual(summarizeResults([]), { sent: 0, skipped: 0, failed: 0, waiting: 0 });
  });

  it('the summary says how far the sending has got, then what happened', () => {
    assertEqual(INVITATIONS_TEXT.emailSummary({ sent: 1, skipped: 2, failed: 1, waiting: 2 }), 'Sending invitations: 2 of 4 done…');
    assertEqual(INVITATIONS_TEXT.emailSummary({ sent: 3, skipped: 2, failed: 1, waiting: 0 }), '3 sent, 2 skipped, 1 failed.');
    assertEqual(INVITATIONS_TEXT.emailSummary({ sent: 0, skipped: 1, failed: 0, waiting: 0 }), '0 sent, 1 skipped, 0 failed.');
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The database and the send                                              */
/* ------------------------------------------------------------------------- */

describe('email invitations: the database and the send', () => {
  it('createEmailInvitations sends the addresses to create_email_invitations and reads the outcome and the list\'s columns', async () => {
    const client = createFakeClient();
    const rows = await createEmailInvitations(client, ['pat@example.com', 'sam@example.com']);
    const [request] = client.ofKind('create');
    assertEqual(request.rpc, 'create_email_invitations');
    assertEqual(request.args, { emails: ['pat@example.com', 'sam@example.com'] });
    assertEqual(request.steps, [['select', `outcome,${INVITATION_COLUMNS}`]]);
    assertEqual(rows.map((row) => [row.outcome, row.email]), [
      [EMAIL_OUTCOME.CREATED, 'pat@example.com'],
      [EMAIL_OUTCOME.CREATED, 'sam@example.com'],
    ]);
  });

  it('createEmailInvitations throws the PostgREST error as it came', async () => {
    const failure = { code: '42501', message: 'create_email_invitations: only an active admin may invite people' };
    const client = createFakeClient({ create: [{ data: null, error: failure }] });
    const error = await assertRejects(createEmailInvitations(client, ['pat@example.com']));
    assertEqual(error, failure);
  });

  it("sendEmailInvitation asks invite-user to email the address the invitation's link", async () => {
    const client = createFakeClient();
    const answer = await sendEmailInvitation(client, LIVE_SITE, invitation({ email: 'pat@example.com', token: token('9') }));
    assertEqual(answer, { ok: true });
    assertEqual(sends(client), [{ email: 'pat@example.com', redirectTo: `https://boardgameolympics.net/?invite=${token('9')}` }]);
  });

  it("sendEmailInvitation gives back email.js's message when the send fails", async () => {
    const client = createFakeClient({ send: [UNREACHABLE] });
    let answer = null;
    await captureConsole('error', async () => {
      answer = await sendEmailInvitation(client, LOCAL_SITE, invitation());
    });
    assertEqual(answer, { ok: false, message: INVITE_MESSAGE.NETWORK });
  });

  it('sendEmailInvitation refuses a token the database could never have made (a bug), sending nothing', () => {
    const client = createFakeClient();
    assertThrows(() => sendEmailInvitation(client, LOCAL_SITE, invitation({ token: 'not-a-token' })), TypeError);
    assertEqual(client.ofKind('send').length, 0);
  });
});

/* ------------------------------------------------------------------------- */
/* 5. The form                                                               */
/* ------------------------------------------------------------------------- */

describe('email invitations: the form', () => {
  it('replaces the placeholder: a heading, a box for addresses with its label and hint, and Send invitations', async () => {
    const { panel } = await renderLoaded();
    const section = panel.querySelector('.invitations-email');
    assertEqual(section.querySelector('h3').textContent, INVITATIONS_TEXT.EMAIL_HEADING);
    assertEqual(section.querySelector('.placeholder'), null, 'no placeholder');
    const { input, submit: button } = emailForm(panel);
    assertEqual(section.querySelector(`label[for="${input.id}"]`).textContent, INVITATIONS_TEXT.EMAILS_LABEL);
    const hint = section.querySelector(`#${input.getAttribute('aria-describedby')}`);
    assertEqual(hint.textContent, INVITATIONS_TEXT.EMAILS_HINT);
    assertEqual(button.textContent, INVITATIONS_TEXT.SEND);
    assert(section.querySelector('.invitations-email-results').hidden, 'no results yet');
  });

  it('nothing typed: says so under the box, marks it and puts the cursor in it, and sends nothing', async () => {
    const { panel, client } = await renderLoaded();
    document.body.append(panel);
    try {
      sendEmails(panel, '   ');
      const { input, error } = emailForm(panel);
      assertEqual(error.hidden, false);
      assertEqual(error.textContent, INVITATIONS_TEXT.EMAILS_EMPTY);
      assertEqual(input.getAttribute('aria-invalid'), 'true');
      assert(input.getAttribute('aria-describedby').includes(error.id), 'the box points at the error');
      assertEqual(document.activeElement, input);
      await settle();
      assertEqual(client.ofKind('create').length, 0);
    } finally {
      panel.remove();
    }
  });

  it("entries that aren't addresses are named under the box, the text is kept, and nothing is sent", async () => {
    const { panel, client } = await renderLoaded();
    sendEmails(panel, 'pat@example.com, bob@  kim');
    const { input, error } = emailForm(panel);
    assertEqual(error.textContent, INVITATIONS_TEXT.emailsInvalid(['bob@', 'kim']));
    assertEqual(input.value, 'pat@example.com, bob@  kim');
    await settle();
    assertEqual(client.ofKind('create').length, 0);
  });

  it('too many at once says so and sends nothing', async () => {
    const { panel, client } = await renderLoaded();
    sendEmails(panel, Array.from({ length: MAX_EMAILS_PER_BATCH + 1 }, (_, index) => `g${index}@example.com`).join('\n'));
    assertEqual(emailForm(panel).error.textContent, INVITATIONS_TEXT.emailsTooMany(MAX_EMAILS_PER_BATCH + 1));
    await settle();
    assertEqual(client.ofKind('create').length, 0);
  });

  it('a fixed entry clears the error', async () => {
    const { panel } = await renderLoaded();
    sendEmails(panel, 'bob@');
    sendEmails(panel, 'bob@example.com');
    const { input, error } = emailForm(panel);
    assertEqual(error.hidden, true);
    assertEqual(input.hasAttribute('aria-invalid'), false);
  });

  it('asks the database once, with each address once, lowercased', async () => {
    const { panel, client } = await renderLoaded();
    sendEmails(panel, 'Pat@Example.com, sam@example.com\npat@example.com');
    await allSettled(panel);
    assertEqual(client.ofKind('create').length, 1);
    assertEqual(client.ofKind('create')[0].args, { emails: ['pat@example.com', 'sam@example.com'] });
  });

  it('while it works, Send invitations is busy, and pressing again sends nothing more', async () => {
    const hold = deferred();
    const client = createFakeClient({ create: [hold.promise] });
    const { panel } = await renderLoaded({ client });
    sendEmails(panel, 'pat@example.com');
    const { form, submit: button } = emailForm(panel);
    assertEqual(button.disabled, true);
    assertEqual(button.textContent, INVITATIONS_TEXT.SENDING);
    assertEqual(button.getAttribute('aria-busy'), 'true');
    submit(form);
    hold.resolve(databaseAnswer()({ args: { emails: ['pat@example.com'] } }));
    await allSettled(panel);
    assertEqual(client.ofKind('create').length, 1, 'asked once');
    assertEqual(button.disabled, false);
    assertEqual(button.textContent, INVITATIONS_TEXT.SEND);
    assertEqual(button.hasAttribute('aria-busy'), false);
  });

  it('emails each new invitation, one at a time and in order, with its own link; skipped addresses get no email', async () => {
    const first = deferred();
    const client = createFakeClient({
      create: [databaseAnswer({ 'sam@example.com': EMAIL_OUTCOME.REGISTERED })],
      send: [() => first.promise, SENT],
    });
    const { panel } = await renderLoaded({ client });
    sendEmails(panel, 'kim@example.com sam@example.com lee@example.com');
    await waitFor(() => client.ofKind('send').length === 1, 'the first send');
    await settle();
    assertEqual(client.ofKind('send').length, 1, 'the second waits for the first');
    assertEqual(results(panel).map((result) => result.state), [RESULT_STATE.SENDING, RESULT_STATE.SKIPPED, RESULT_STATE.WAITING]);
    first.resolve(SENT());
    await allSettled(panel);

    // databaseAnswer() makes the first invitation's token "1c1c…" and the second's "2c2c…" (sam made none).
    assertEqual(sends(client), [
      { email: 'kim@example.com', redirectTo: `${LOCAL_SITE}?invite=${'1c'.repeat(32)}` },
      { email: 'lee@example.com', redirectTo: `${LOCAL_SITE}?invite=${'2c'.repeat(32)}` },
    ]);
  });

  it("shows a result for each address, why any was skipped, and a summary", async () => {
    const client = createFakeClient({
      create: [
        databaseAnswer({
          'pat@example.com': EMAIL_OUTCOME.ALREADY_INVITED,
          'sam@example.com': EMAIL_OUTCOME.REGISTERED,
          'lee@example.com': EMAIL_OUTCOME.REMOVED,
        }),
      ],
    });
    const { panel } = await renderLoaded({ client });
    sendEmails(panel, 'kim@example.com pat@example.com sam@example.com lee@example.com kim@example.com');
    await allSettled(panel);
    const shown = results(panel);
    assertEqual(
      shown.map((result) => [result.email, result.state]),
      [
        ['kim@example.com', RESULT_STATE.SENT],
        ['pat@example.com', RESULT_STATE.SKIPPED],
        ['sam@example.com', RESULT_STATE.SKIPPED],
        ['lee@example.com', RESULT_STATE.SKIPPED],
        ['kim@example.com', RESULT_STATE.SKIPPED],
      ]
    );
    assert(shown[0].text.includes(INVITATIONS_TEXT.RESULT_SENT), 'Sent');
    assert(shown[1].text.includes(INVITATIONS_TEXT.SKIPPED_ALREADY_INVITED), 'already invited');
    assert(shown[2].text.includes(INVITATIONS_TEXT.SKIPPED_REGISTERED), 'on the guest list');
    assert(shown[3].text.includes(INVITATIONS_TEXT.SKIPPED_REMOVED), 'removed');
    assert(shown[4].text.includes(INVITATIONS_TEXT.SKIPPED_REPEAT), 'listed twice');
    assertEqual(summaryText(panel), INVITATIONS_TEXT.emailSummary({ sent: 1, skipped: 4, failed: 0, waiting: 0 }));
    assertEqual(panel.querySelector('.invitations-results-summary').getAttribute('role'), 'status', 'announced');
    assertEqual(panel.querySelector('.invitations-email-results').hidden, false);
  });

  it('puts the new invitations into the list, and empties the box', async () => {
    const { panel } = await renderLoaded();
    sendEmails(panel, 'kim@example.com');
    await allSettled(panel);
    const kim = tableRows(panel).find((row) => row.sentTo === 'kim@example.com');
    assert(kim, 'in the list');
    assertEqual(kim.status, 'Pending');
    assertEqual(tableRows(panel)[0].id, kim.id, 'at the top: newest first');
    assertEqual(emailForm(panel).input.value, '');
  });

  it("if the database refuses, says so, logs it, sends nothing and keeps what was typed", async () => {
    const failure = { message: 'Failed to fetch' };
    const client = createFakeClient({ create: [{ data: null, error: failure }] });
    const { panel } = await renderLoaded({ client });
    const errors = await captureConsole('error', async () => {
      sendEmails(panel, 'kim@example.com');
      await waitFor(() => emailForm(panel).feedback.textContent !== '', 'the failure');
    });
    const { input, submit: button, feedback } = emailForm(panel);
    assertEqual(feedback.textContent, INVITATIONS_TEXT.CREATE_EMAILS_FAILED);
    assertEqual(feedback.dataset.tone, 'error');
    assert(errors.some((call) => call.includes(failure)), 'logged');
    assertEqual(client.ofKind('send').length, 0, 'nothing sent');
    assertEqual(input.value, 'kim@example.com');
    assertEqual(button.disabled, false);
    assertEqual(results(panel).length, 0);
  });

  it("a failed send says why and offers Retry; the invitation stays pending; Retry sends the same link again", async () => {
    const client = createFakeClient({ send: [UNREACHABLE, SENT] });
    const { panel } = await renderLoaded({ client });
    await captureConsole('error', async () => {
      sendEmails(panel, 'kim@example.com');
      await allSettled(panel);
    });
    let [kim] = results(panel);
    assertEqual(kim.state, RESULT_STATE.FAILED);
    assert(kim.text.includes(INVITE_MESSAGE.NETWORK), "email.js's message");
    assertEqual(kim.buttons, [INVITATIONS_TEXT.RETRY]);
    assertEqual(summaryText(panel), INVITATIONS_TEXT.emailSummary({ sent: 0, skipped: 0, failed: 1, waiting: 0 }));
    assertEqual(tableRows(panel).find((row) => row.sentTo === 'kim@example.com').status, 'Pending');

    buttonIn(kim.item, INVITATIONS_TEXT.RETRY).click();
    await waitFor(() => results(panel)[0].state === RESULT_STATE.SENT, 'the retry');
    [kim] = results(panel);
    assertEqual(kim.buttons, []);
    const [firstTry, secondTry] = sends(client);
    assertEqual(secondTry, firstTry, 'the same address and link');
    assertEqual(summaryText(panel), INVITATIONS_TEXT.emailSummary({ sent: 1, skipped: 0, failed: 0, waiting: 0 }));
  });

  it('Retry pressed twice sends once', async () => {
    const hold = deferred();
    const client = createFakeClient({ send: [UNREACHABLE, () => hold.promise] });
    const { panel } = await renderLoaded({ client });
    await captureConsole('error', async () => {
      sendEmails(panel, 'kim@example.com');
      await allSettled(panel);
    });
    const retry = buttonIn(results(panel)[0].item, INVITATIONS_TEXT.RETRY);
    retry.click();
    retry.click();
    await settle();
    assertEqual(client.ofKind('send').length, 2, 'the first try and one retry');
    assertEqual(results(panel)[0].state, RESULT_STATE.SENDING);
    hold.resolve(SENT());
    await allSettled(panel);
  });

  it('someone who already has a login: not emailed, told why, and no Retry (it would fail the same way)', async () => {
    const client = createFakeClient({ send: [HAS_ACCOUNT] });
    const { panel } = await renderLoaded({ client });
    await captureConsole('error', async () => {
      sendEmails(panel, 'kim@example.com');
      await allSettled(panel);
    });
    const [kim] = results(panel);
    assertEqual(kim.state, RESULT_STATE.FAILED);
    assert(kim.text.includes(INVITATIONS_TEXT.HAS_LOGIN), 'explains');
    assert(!kim.text.includes(INVITE_MESSAGE.ALREADY_REGISTERED), "not email.js's RSVP follow-up advice, which is for guests already on the list");
    assertEqual(kim.buttons, []);
  });

  it('a new batch replaces the last one\'s results', async () => {
    const { panel } = await renderLoaded();
    sendEmails(panel, 'kim@example.com lee@example.com');
    await allSettled(panel);
    sendEmails(panel, 'ann@example.com');
    await waitFor(() => results(panel).length === 1 && results(panel)[0].state === RESULT_STATE.SENT, 'the new batch');
    assertEqual(results(panel)[0].email, 'ann@example.com');
  });

  it('text from the database goes in as text, never as markup', async () => {
    const odd = '<b>bold</b>@example.com';
    const client = createFakeClient({ create: [{ data: [answerRow(EMAIL_OUTCOME.REGISTERED, odd)], error: null }] });
    const { panel } = await renderLoaded({ client });
    sendEmails(panel, 'kim@example.com');
    await allSettled(panel);
    assertEqual(results(panel)[0].email, odd);
    assertEqual(panel.querySelector('.invitations-results b'), null);
  });

  it('after the admin leaves, the rest of the batch is still emailed, but the panel is left alone', async () => {
    const first = deferred();
    const client = createFakeClient({ send: [() => first.promise, SENT] });
    const { panel, context } = await renderLoaded({ client });
    sendEmails(panel, 'kim@example.com lee@example.com');
    await waitFor(() => client.ofKind('send').length === 1, 'the first send');
    context.leave();
    first.resolve(SENT());
    await waitFor(() => client.ofKind('send').length === 2, 'the second send');
    await settle();
    assertEqual(results(panel).map((result) => result.state), [RESULT_STATE.SENDING, RESULT_STATE.WAITING], 'as it was left');
  });

  it('if the admin leaves before the database answers, the invitations are still emailed, and the list is left alone', async () => {
    const hold = deferred();
    const client = createFakeClient({ create: [hold.promise] });
    const { panel, context } = await renderLoaded({ client });
    sendEmails(panel, 'kim@example.com');
    context.leave();
    hold.resolve(databaseAnswer()({ args: { emails: ['kim@example.com'] } }));
    await waitFor(() => client.ofKind('send').length === 1, 'the send');
    await settle();
    assertEqual(tableRows(panel).some((row) => row.sentTo === 'kim@example.com'), false, 'not drawn');
    assertEqual(results(panel).length, 0);
  });
});

/* ------------------------------------------------------------------------- */
/* 6. Send again                                                             */
/* ------------------------------------------------------------------------- */

describe('email invitations: Send again in the list', () => {
  it('a pending email invitation has Send again and Revoke; links keep Copy link; used ones have nothing', async () => {
    const { panel } = await renderLoaded();
    const byId = Object.fromEntries(tableRows(panel).map((row) => [row.id, row.buttons]));
    assertEqual(byId[PENDING_EMAIL.id], [INVITATIONS_TEXT.SEND_AGAIN, INVITATIONS_TEXT.REVOKE]);
    assertEqual(byId[PENDING_LINK.id], [INVITATIONS_TEXT.COPY, INVITATIONS_TEXT.REVOKE]);
    assertEqual(byId[ACCEPTED_EMAIL.id], []);
  });

  it("emails that invitation's link to its address again, and says so", async () => {
    const { panel, client } = await renderLoaded();
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_EMAIL.id).row;
    buttonIn(row, INVITATIONS_TEXT.SEND_AGAIN).click();
    await waitFor(() => row.textContent.includes(INVITATIONS_TEXT.SENT_AGAIN), 'the confirmation');
    assertEqual(sends(client), [{ email: 'pat@example.com', redirectTo: `${LOCAL_SITE}?invite=${PENDING_EMAIL.token}` }]);
    assertEqual(buttonIn(row, INVITATIONS_TEXT.SEND_AGAIN).disabled, false, 'can be pressed again');
  });

  it("a failed send says why, and Send again can be pressed again", async () => {
    const client = createFakeClient({ send: [UNREACHABLE] });
    const { panel } = await renderLoaded({ client });
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_EMAIL.id).row;
    const errors = await captureConsole('error', async () => {
      buttonIn(row, INVITATIONS_TEXT.SEND_AGAIN).click();
      await waitFor(() => row.textContent.includes(INVITE_MESSAGE.NETWORK), 'the failure');
    });
    assert(errors.length > 0, 'logged');
    const button = buttonIn(row, INVITATIONS_TEXT.SEND_AGAIN);
    assert(button && !button.disabled, 'there to press again');
  });

  it('someone who already has a login is explained, as in the results', async () => {
    const client = createFakeClient({ send: [HAS_ACCOUNT] });
    const { panel } = await renderLoaded({ client });
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_EMAIL.id).row;
    await captureConsole('error', async () => {
      buttonIn(row, INVITATIONS_TEXT.SEND_AGAIN).click();
      await waitFor(() => row.textContent.includes(INVITATIONS_TEXT.HAS_LOGIN), 'the explanation');
    });
  });

  it('pressed twice, sends once', async () => {
    const hold = deferred();
    const client = createFakeClient({ send: [() => hold.promise] });
    const { panel } = await renderLoaded({ client });
    const row = tableRows(panel).find((candidate) => candidate.id === PENDING_EMAIL.id).row;
    const button = buttonIn(row, INVITATIONS_TEXT.SEND_AGAIN);
    button.click();
    button.click();
    await settle();
    assertEqual(client.ofKind('send').length, 1);
    assertEqual(button.disabled, true);
    assertEqual(button.textContent, INVITATIONS_TEXT.SENDING);
    hold.resolve(SENT());
    await waitFor(() => row.textContent.includes(INVITATIONS_TEXT.SENT_AGAIN), 'the confirmation');
  });
});

/* ------------------------------------------------------------------------- */
/* 7. On a phone, and on a wide screen                                       */
/* ------------------------------------------------------------------------- */

describe('email invitations: layout', () => {
  /**
   * Renders the panel after a batch (one failed send, so Retry shows) in an
   * iframe of the given width with styles.css, inside the card admin.js puts
   * it in, and runs `measure(doc)` while it's there.
   */
  async function afterBatchAt(width, measure) {
    const client = createFakeClient({ send: [UNREACHABLE, SENT], create: [databaseAnswer({ 'a-very-long-address-for-a-phone-screen@example.com': EMAIL_OUTCOME.REGISTERED })] });
    const { panel } = await renderLoaded({ client });
    await captureConsole('error', async () => {
      sendEmails(panel, 'kim@example.com a-very-long-address-for-a-phone-screen@example.com lee@example.com');
      await allSettled(panel);
    });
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
      measure(doc, panel);
    } finally {
      frame.remove();
    }
  }

  /** Whether the addresses box is as wide as its section. */
  function boxFillsSection(panel) {
    const section = panel.querySelector('.invitations-email').getBoundingClientRect();
    const box = emailForm(panel).input.getBoundingClientRect();
    return Math.abs(box.width - section.width) < 1;
  }

  it('on a phone nothing is wider than the screen, the box fills the width, and every button is a 44px touch target', async () => {
    await afterBatchAt(PHONE_WIDTH_PX, (doc, panel) => {
      assertEqual(doc.documentElement.scrollWidth > PHONE_WIDTH_PX, false, 'nothing is wider than the phone');
      assert(boxFillsSection(panel), 'the box fills the section');
      assert(emailForm(panel).input.getBoundingClientRect().height >= 3 * MIN_TOUCH_TARGET_PX, 'room for several addresses');
      const buttons = [...panel.querySelectorAll('button')].filter((button) => button.offsetParent);
      assert(buttons.some((button) => button.textContent === INVITATIONS_TEXT.RETRY), 'measured Retry');
      assert(buttons.some((button) => button.textContent === INVITATIONS_TEXT.SEND_AGAIN), 'measured Send again');
      for (const button of buttons) {
        assert(button.getBoundingClientRect().height >= MIN_TOUCH_TARGET_PX, `"${button.textContent}" is ${button.getBoundingClientRect().height}px tall`);
      }
    });
  });

  it('on a wide screen the box still fills the section, though its hint is short, and Send invitations keeps its own width', async () => {
    await afterBatchAt(WIDE_WIDTH_PX, (doc, panel) => {
      assertEqual(doc.documentElement.scrollWidth > WIDE_WIDTH_PX, false, 'nothing is wider than the window');
      assert(boxFillsSection(panel), 'the box fills the section');
      const send = emailForm(panel).submit.getBoundingClientRect().width;
      assert(send < panel.querySelector('.invitations-email').getBoundingClientRect().width / 2, `Send invitations is ${send}px wide`);
    });
  });
});
