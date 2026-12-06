/**
 * tests/js/test_016_messages.js: the dashboard's message board (ISSUE-016,
 * ADR-033). The messages table, its limits and its Row Level Security have
 * their own SQL tests (tests/db/test_002_schema.sql, test_003_rls.sql).
 *
 * Covers:
 *  1. validateMessage: 1 to 1000 characters, counted the way Postgres counts.
 *  2. renderMessage: one message, its text shown as text, line breaks kept.
 *  3. Loading: the year, then 20 at a time with a (created_at, id) cursor.
 *  4. Posting: the counter, the Post button, and the new message on top.
 *  5. The dashboard in app.js: the board is on the home page, and leaving
 *     the page stops it.
 *  6. The layout with the real stylesheet.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  BOARD_TEXT,
  MAX_MESSAGE_LENGTH,
  MESSAGE_ERROR,
  renderBoard,
  renderMessage,
  validateMessage,
} from '../../public/js/messages.js';
import { FORMER_MEMBER } from '../../public/js/feed.js';
import { startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE } from '../../public/js/router.js';
import { DEFAULT_AVATAR_URL, DEFAULT_BATCH_SIZE } from '../../public/js/util.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;

const NOW = new Date('2025-02-14T20:30:05Z');
const YEAR = 2025;

/**
 * What the board selects, and what an insert must return to be shown the same
 * way. The likes are ISSUE-017's (tests/js/test_017_meeples.js).
 */
const COLUMNS = 'id,text,created_at,author:users(id,name,flag_url),likes:message_likes(user_id,liker:users(name))';

/** The signed-in member. */
const ME = Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000016', name: 'Alex', role: ROLE.USER });

const MESSAGE = Object.freeze({
  id: '0b6f0f0e-6a3e-4c55-9d43-2f1f7d0c9a16',
  text: 'Who is bringing Catan?',
  created_at: '2025-02-14T20:25:00.123456+00:00',
  author: Object.freeze({ id: '7a7a7a7a-1111-4a3b-9c1d-000000000016', name: 'Sam', flag_url: 'https://example.test/flag.png' }),
});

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

/** Code-point order, as Postgres compares these timestamps and uuids. */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const newestFirst = (a, b) => compare(b.created_at, a.created_at) || compare(b.id, a.id);

/** 45 messages, three sharing each time, with ids in no particular order. */
function manyMessages() {
  return Array.from({ length: 45 }, (_, index) => ({
    ...MESSAGE,
    id: `${((index * 7919) % 4096).toString(16).padStart(8, '0')}-0000-4000-8000-000000000016`,
    text: `Message ${index}`,
    created_at: `2025-02-${String(10 + Math.floor(index / 3)).padStart(2, '0')}T09:00:00.5+00:00`,
  }));
}

/** A promise with its resolve function, to hold a request until the test lets it go. */
function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

/**
 * A stand-in client that answers the board the way PostgREST would.
 *   rpc('current_event_year')  → `year` (the first `yearFailures` calls fail)
 *   from('messages') select    → `rows`, with the cursor filter, newest first, and the limit
 *                                (the first `failures` requests fail; `hold` delays them)
 *   from('messages') insert    → the saved row, with the author embedded, or `postError`
 * Every time in `rows` has the same format, so comparing strings compares times.
 * Other tables (the sidebar, the feed) answer "nothing yet".
 */
function createFakeClient({ rows = [], year = YEAR, yearFailures = 0, failures = 0, postError = null, hold = null } = {}) {
  const requests = [];
  const inserts = [];
  const rpcs = [];
  let yearFailuresLeft = yearFailures;
  let failuresLeft = failures;
  let saved = 0;

  const select = (request) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      return { data: null, error: { message: 'Failed to fetch' } };
    }
    let visible = rows.filter((row) => request.filters.event_year === year);
    if (request.or) {
      const match = /^created_at\.lt\."([^"]+)",and\(created_at\.eq\."([^"]+)",id\.lt\."([^"]+)"\)$/.exec(request.or);
      assert(match, `unexpected filter: ${request.or}`);
      const [, before, tieTime, tieId] = match;
      visible = visible.filter((row) => row.created_at < before || (row.created_at === tieTime && row.id < tieId));
    }
    return { data: [...visible].sort(newestFirst).slice(0, request.limit), error: null };
  };

  const insert = (request) => {
    inserts.push({ row: request.insert, columns: request.columns });
    if (postError) {
      return { data: null, error: postError };
    }
    saved += 1;
    const row = {
      id: `ffffff${String(saved).padStart(2, '0')}-0000-4000-8000-000000000016`,
      text: request.insert.text,
      created_at: `2025-03-01T09:00:0${saved}.654321+00:00`,
      author: { id: request.insert.user_id, name: ME.name, flag_url: null },
      likes: [], // A new message has none yet; PostgREST returns an empty embed as [].
    };
    rows.push(row);
    return { data: row, error: null };
  };

  return {
    requests,
    inserts,
    rpcs,
    auth: {
      getSession: async () => ({ data: { session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000016', email: 'alex@example.test' } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    rpc(name) {
      rpcs.push(name);
      const answer = () => {
        assertEqual(name, 'current_event_year', 'the board calls only current_event_year');
        if (yearFailuresLeft > 0) {
          yearFailuresLeft -= 1;
          return { data: null, error: { message: 'Failed to fetch' } };
        }
        return { data: year, error: null };
      };
      return { then: (resolve, reject) => Promise.resolve().then(answer).then(resolve, reject) };
    },
    from(table) {
      const request = { table, filters: {}, order: [] };
      const builder = {
        select: (columns) => { request.columns = columns; return builder; },
        eq: (column, value) => { request.filters[column] = value; return builder; },
        order: (column, { ascending }) => { request.order.push(`${column} ${ascending ? 'asc' : 'desc'}`); return builder; },
        limit: (count) => { request.limit = count; return builder; },
        or: (filter) => { request.or = filter; return builder; },
        insert: (row) => { request.insert = row; return builder; },
        single: () => Promise.resolve().then(() => insert(request)),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve, reject) => {
          if (table !== 'messages') {
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          }
          requests.push(request);
          return Promise.resolve(hold?.promise).then(() => select(request)).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

/** Stands in for IntersectionObserver. fire() reports the observed sentinel as visible. */
function fakeObserver() {
  const record = { callback: null, options: null, observed: new Set(), disconnected: false };
  return {
    record,
    create(callback, options) {
      Object.assign(record, { callback, options });
      return {
        observe: (element) => record.observed.add(element),
        unobserve: (element) => record.observed.delete(element),
        disconnect: () => { record.observed.clear(); record.disconnected = true; },
      };
    },
    fire() {
      const entries = [...record.observed].map((target) => ({ target, isIntersecting: true }));
      if (entries.length > 0) {
        record.callback(entries);
      }
    },
  };
}

/** Renders the board with fakes and waits for the first page. */
async function renderWith(options = {}) {
  const client = options.client ?? createFakeClient(options);
  const observer = fakeObserver();
  const leaveCallbacks = [];
  const board = renderBoard(
    { doc: document, client, account: { state: ACCOUNT.MEMBER, profile: ME }, onLeave: (callback) => leaveCallbacks.push(callback) },
    { createObserver: observer.create }
  );
  await settle();
  return { board, client, observer, leave: () => leaveCallbacks.forEach((callback) => callback()) };
}

const messageIds = (root) => [...root.querySelectorAll('[data-message-id]')].map((item) => item.dataset.messageId);

/** The compose form's parts. */
function composer(board) {
  return {
    form: board.querySelector('form'),
    input: board.querySelector('textarea'),
    counter: board.querySelector('.board-counter'),
    post: board.querySelector('button[type="submit"]'),
    feedback: board.querySelector('.board-feedback'),
  };
}

/** Types into the textarea as a person would: sets the value and fires input. */
function type(input, text) {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Submits the form as pressing Post would, even if the button is disabled. */
function submit(form) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

/** Starts the app as a member on `hash`, against fakes. `navigate` acts like clicking a nav link. */
async function launchApp(client, hash = '#/') {
  const listeners = {};
  const location = { hash, pathname: '/public/', search: '', href: `https://bgo.example/public/${hash}` };
  const appRoot = document.createElement('main');
  const app = await startApp({
    client,
    appRoot,
    nav: document.createElement('nav'),
    logoutButton: document.createElement('button'),
    doc: { title: '' },
    storage: null, // storage: null keeps the test page's own localStorage out of it (the invite token store, ISSUE-012).
    win: {
      location,
      history: { state: null, replaceState() {} },
      addEventListener: (type, listener) => { listeners[type] = listener; },
      removeEventListener() {},
    },
    loadMembership: async () => ({ state: ACCOUNT.MEMBER, profile: ME }),
  });
  await settle();
  return { app, appRoot, navigate: (next) => { location.hash = next; listeners.hashchange(); } };
}

/* ------------------------------------------------------------------------- */
/* 1. validateMessage                                                        */
/* ------------------------------------------------------------------------- */

describe('messages: validateMessage', () => {
  it('nothing, or only spaces and line breaks, is not a message', () => {
    for (const text of ['', ' ', '\n\n', ' \t\n  ', ' ', null, undefined]) {
      const result = validateMessage(text);
      assertEqual(result.ok, false, JSON.stringify(text));
      assertEqual(result.error, MESSAGE_ERROR.EMPTY, JSON.stringify(text));
      assertEqual(result.length, 0, JSON.stringify(text));
    }
  });

  it('1000 characters pass; 1001 do not', () => {
    assertEqual(MAX_MESSAGE_LENGTH, 1000);
    assertEqual(validateMessage('a'.repeat(1000)), { ok: true, value: 'a'.repeat(1000), length: 1000 });
    assertEqual(validateMessage('a'.repeat(1001)), { ok: false, error: MESSAGE_ERROR.TOO_LONG, length: 1001 });
    assertEqual(validateMessage('a'), { ok: true, value: 'a', length: 1 });
  });

  it('counts characters as Postgres char_length does, so 1000 emoji pass', () => {
    const emoji = '🎲'.repeat(1000);
    assertEqual(emoji.length, 2000, 'JavaScript .length counts each emoji twice');
    assertEqual(validateMessage(emoji), { ok: true, value: emoji, length: 1000 });
    assertEqual(validateMessage(`${emoji}🎲`).ok, false);
    assertEqual(validateMessage(`${emoji}🎲`).length, 1001);
  });

  it('drops spaces and line breaks around the message, and does not count them', () => {
    assertEqual(validateMessage('  \n Hello\nthere \n\n'), { ok: true, value: 'Hello\nthere', length: 11 });
    const padded = ` ${'a'.repeat(1000)}\n`;
    assertEqual(validateMessage(padded).ok, true, 'the 1000 characters that are saved are what count');
  });
});

/* ------------------------------------------------------------------------- */
/* 2. renderMessage                                                          */
/* ------------------------------------------------------------------------- */

describe('messages: one message', () => {
  it('shows the author, their flag, how long ago with the full date on hover, and the text', () => {
    const item = renderMessage(document, MESSAGE, NOW);
    assertEqual(item.tagName, 'LI');
    assertEqual(item.dataset.messageId, MESSAGE.id);
    assertEqual(item.querySelector('.board-author').textContent, 'Sam');
    const time = item.querySelector('time');
    assertEqual(time.textContent, '5 minutes ago');
    assertEqual(time.getAttribute('datetime'), MESSAGE.created_at);
    assert(/February 1[45], 2025 at /.test(time.title), time.title);
    const avatar = item.querySelector('img');
    assertEqual(avatar.getAttribute('src'), MESSAGE.author.flag_url);
    assertEqual(avatar.getAttribute('alt'), '', 'the name is right beside it');
    assertEqual(item.querySelector('.board-text').textContent, 'Who is bringing Catan?');
  });

  it('someone without a flag gets the default avatar', () => {
    const item = renderMessage(document, { ...MESSAGE, author: { ...MESSAGE.author, flag_url: null } }, NOW);
    assertEqual(item.querySelector('img').getAttribute('src'), DEFAULT_AVATAR_URL);
  });

  it('a removed author, whose profile is hidden, is "Former member" with the default avatar', () => {
    const item = renderMessage(document, { ...MESSAGE, author: null }, NOW);
    assertEqual(item.querySelector('.board-author').textContent, FORMER_MEMBER);
    assertEqual(item.querySelector('img').getAttribute('src'), DEFAULT_AVATAR_URL);
  });

  it('shows <script> and <img onerror> in the text and the name as text, and runs nothing', async () => {
    const html = '<script>window.__xss016 = 1</script><img src=x onerror="window.__xss016 = 1"><b>bold</b>';
    const item = renderMessage(document, { ...MESSAGE, text: html, author: { ...MESSAGE.author, name: html } }, NOW);
    document.body.append(item);
    try {
      await settle();
      assertEqual(item.querySelector('.board-text').textContent, html);
      assertEqual(item.querySelector('.board-author').textContent, html);
      assertEqual(item.querySelectorAll('script').length, 0);
      assertEqual(item.querySelectorAll('img').length, 1, 'only the avatar');
      assertEqual(item.querySelectorAll('b').length, 0);
      assertEqual(window.__xss016, undefined);
    } finally {
      item.remove();
    }
  });

  it('keeps line breaks and spacing exactly as written', () => {
    const text = 'Line one\nLine two\n\n    indented';
    const item = renderMessage(document, { ...MESSAGE, text }, NOW);
    assertEqual(item.querySelector('.board-text').textContent, text);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. Loading                                                                */
/* ------------------------------------------------------------------------- */

describe('messages: loading', () => {
  it('asks for the current year, then the newest 20 messages of that year, naming its columns', async () => {
    const { client } = await renderWith({ rows: manyMessages() });
    assertEqual(client.rpcs, ['current_event_year']);
    assertEqual(client.requests, [
      {
        table: 'messages',
        columns: COLUMNS,
        filters: { event_year: YEAR },
        order: ['created_at desc', 'id desc'],
        limit: DEFAULT_BATCH_SIZE,
      },
    ]);
  });

  it('scrolling loads the rest with a (created_at, id) cursor: every message once, newest first', async () => {
    const rows = manyMessages();
    const expected = [...rows].sort(newestFirst);
    const { board, client, observer } = await renderWith({ rows });
    assertEqual(messageIds(board).length, 20);
    observer.fire();
    await settle();
    const twentieth = expected[19];
    assertEqual(
      client.requests[1].or,
      `created_at.lt."${twentieth.created_at}",and(created_at.eq."${twentieth.created_at}",id.lt."${twentieth.id}")`,
      'the cursor is the last message shown, with its time exactly as sent'
    );
    assertEqual(client.requests[1].filters, { event_year: YEAR }, 'still this year only');
    observer.fire();
    await settle();
    assertEqual(messageIds(board), expected.map((row) => row.id));
    assertEqual(client.requests.length, 3);
    assertEqual(client.rpcs.length, 1, 'the year is asked for once');
    assert(observer.record.disconnected, 'a short page is the last one');
  });

  it('grows with the page rather than scrolling in a box of its own', async () => {
    const { observer } = await renderWith({ rows: manyMessages() });
    assertEqual(observer.record.options.root, null, 'the observer watches the viewport');
  });

  it('with no messages, says so', async () => {
    const { board } = await renderWith({ rows: [] });
    assertEqual(messageIds(board), []);
    assert(board.textContent.includes(BOARD_TEXT.empty), board.textContent);
  });

  it('a failed load is logged and offers Try again, which recovers', async () => {
    let run;
    const errors = await captureErrors(async () => {
      run = await renderWith({ rows: [MESSAGE], failures: 1 });
    });
    assertEqual(errors.length, 1);
    assertEqual(errors[0].at(-1)?.message, 'Failed to fetch', "Supabase's own error is logged, not a follow-on one");
    assertEqual(messageIds(run.board), []);
    run.board.querySelector('.scroll-status-retry').click();
    await settle();
    assertEqual(messageIds(run.board), [MESSAGE.id]);
  });

  it('if the year cannot be had, it is the same: logged, Try again, and then it loads', async () => {
    let run;
    const errors = await captureErrors(async () => {
      run = await renderWith({ rows: [MESSAGE], yearFailures: 1 });
    });
    assertEqual(errors.length, 1);
    assertEqual(errors[0].at(-1)?.message, 'Failed to fetch');
    assertEqual(run.client.requests.length, 0, 'no messages asked for without a year');
    run.board.querySelector('.scroll-status-retry').click();
    await settle();
    assertEqual(messageIds(run.board), [MESSAGE.id]);
  });

  it('leaving the page stops the scroller', async () => {
    const { board, client, observer, leave } = await renderWith({ rows: manyMessages() });
    const sentinel = [...observer.record.observed][0];
    leave();
    assert(observer.record.disconnected);
    observer.record.callback([{ target: sentinel, isIntersecting: true }]);
    await settle();
    assertEqual(client.requests.length, 1, 'no more requests');
    assertEqual(messageIds(board).length, 20);
  });
});

/* ------------------------------------------------------------------------- */
/* 4. Posting                                                                */
/* ------------------------------------------------------------------------- */

describe('messages: the compose box', () => {
  it('has a labelled box, a counter it points to, and Post, which starts disabled', async () => {
    const { board } = await renderWith({ rows: [MESSAGE] });
    const { input, counter, post } = composer(board);
    const label = board.querySelector(`label[for="${input.id}"]`);
    assert(label && label.textContent.trim(), 'the box has a visible label');
    assertEqual(counter.textContent, '0 / 1,000');
    assert(input.getAttribute('aria-describedby').split(' ').includes(counter.id), 'screen readers hear the count');
    assertEqual(post.textContent, 'Post');
    assertEqual(post.disabled, true, 'nothing to post yet');
    assertEqual(input.hasAttribute('maxlength'), false, 'maxlength counts emoji twice, so it would stop at 500 of them');
  });

  it('the counter follows typing, counting emoji as one, and Post is enabled only for 1 to 1000 characters', async () => {
    const { board } = await renderWith({ rows: [MESSAGE] });
    const { input, counter, post } = composer(board);

    type(input, 'Hi 🎲');
    assertEqual(counter.textContent, '4 / 1,000');
    assertEqual(post.disabled, false);

    type(input, '   \n ');
    assertEqual(counter.textContent, '0 / 1,000');
    assertEqual(post.disabled, true, 'spaces alone are not a message');

    type(input, 'a'.repeat(1000));
    assertEqual(counter.textContent, '1,000 / 1,000');
    assertEqual(post.disabled, false);
    assertEqual(input.getAttribute('aria-invalid'), null);

    type(input, 'a'.repeat(1001));
    assertEqual(counter.textContent, '1,001 / 1,000: 1 too many');
    assertEqual(post.disabled, true);
    assertEqual(input.getAttribute('aria-invalid'), 'true');
    assertEqual(counter.dataset.over, 'true', 'styled as a warning');

    type(input, 'a'.repeat(999));
    assertEqual(input.getAttribute('aria-invalid'), null);
    assertEqual(counter.dataset.over, undefined);
  });

  it('posting sends only the author and the trimmed text, and puts the message on top without reloading', async () => {
    const { board, client } = await renderWith({ rows: manyMessages() });
    const { form, input, counter, post } = composer(board);
    type(input, '  Bringing Twilight Imperium!\nClear your weekend.  \n');
    submit(form);
    await settle();

    assertEqual(client.inserts, [{ row: { user_id: ME.id, text: 'Bringing Twilight Imperium!\nClear your weekend.' }, columns: COLUMNS }]);
    assertEqual(client.requests.length, 1, 'no reload');
    const ids = messageIds(board);
    assertEqual(ids.length, 21);
    const top = board.querySelector('[data-message-id]');
    assertEqual(top.querySelector('.board-text').textContent, 'Bringing Twilight Imperium!\nClear your weekend.');
    assertEqual(top.querySelector('.board-author').textContent, ME.name);
    assertEqual(input.value, '', 'the box is cleared');
    assertEqual(counter.textContent, '0 / 1,000');
    assertEqual(post.disabled, true);
    assertEqual(post.textContent, 'Post');
  });

  it('the first post on an empty board replaces "no messages yet"', async () => {
    const { board } = await renderWith({ rows: [] });
    const { form, input } = composer(board);
    assert(board.textContent.includes(BOARD_TEXT.empty));
    type(input, 'First!');
    submit(form);
    await settle();
    assertEqual(messageIds(board).length, 1);
    assertEqual(board.textContent.includes(BOARD_TEXT.empty), false, board.textContent);
  });

  it('while posting, Post says so and a second press sends nothing more', async () => {
    const { board, client } = await renderWith({ rows: [MESSAGE] });
    const { form, input, post } = composer(board);
    type(input, 'Once only');
    submit(form);
    assertEqual(post.disabled, true);
    assertEqual(post.textContent, BOARD_TEXT.posting);
    assertEqual(post.getAttribute('aria-busy'), 'true');
    submit(form);
    await settle();
    assertEqual(client.inserts.length, 1);
    assertEqual(messageIds(board).filter((id) => id !== MESSAGE.id).length, 1);
    assertEqual(post.getAttribute('aria-busy'), null);
  });

  it('a failed post keeps the text, says why, logs the error, and lets you try again', async () => {
    const postError = { code: '42501', message: 'new row violates row-level security policy' };
    let run;
    const errors = await captureErrors(async () => {
      run = await renderWith({ rows: [MESSAGE], postError });
      const { form, input } = composer(run.board);
      type(input, 'Did this send?');
      submit(form);
      await settle();
    });
    const { input, post, feedback } = composer(run.board);
    assertEqual(errors.length, 1);
    assertEqual(errors[0].at(-1), postError, "Supabase's own error is logged");
    assertEqual(feedback.textContent, BOARD_TEXT.postFailed);
    assertEqual(feedback.getAttribute('role'), 'alert', 'announced as it appears');
    assertEqual(input.value, 'Did this send?');
    assertEqual(post.disabled, false);
    assertEqual(post.textContent, 'Post');
    assertEqual(messageIds(run.board), [MESSAGE.id]);

    type(input, 'Did this send? Again');
    assertEqual(feedback.textContent, '', 'typing again clears the error');
  });

  it('a form submitted with nothing valid in it sends nothing', async () => {
    const { board, client } = await renderWith({ rows: [MESSAGE] });
    const { form, input, feedback } = composer(board);
    type(input, '   ');
    submit(form);
    type(input, 'b'.repeat(1001));
    submit(form);
    await settle();
    assertEqual(client.inserts, []);
    assertEqual(feedback.textContent, MESSAGE_ERROR.TOO_LONG);
  });

  it('a message posted while the first page is loading is shown once, on top', async () => {
    const hold = gate();
    const rows = [MESSAGE];
    const client = createFakeClient({ rows, hold });
    const { board } = await renderWith({ client });
    const { form, input } = composer(board);
    type(input, 'Quick!');
    submit(form);
    await settle();
    hold.open(); // The first page now includes the new message.
    await settle();
    const ids = messageIds(board);
    assertEqual(ids.length, 2, ids.join(', '));
    assertEqual(board.querySelector('[data-message-id] .board-text').textContent, 'Quick!');
    assertEqual(ids[1], MESSAGE.id);
  });
});

/* ------------------------------------------------------------------------- */
/* 5. In the app                                                             */
/* ------------------------------------------------------------------------- */

describe('messages: in the app', () => {
  it('is in the dashboard\'s Message board section, posting as the signed-in member', async () => {
    const client = createFakeClient({ rows: [MESSAGE] });
    const { app, appRoot } = await launchApp(client);
    try {
      const section = appRoot.querySelector('#message-board');
      assertEqual(section.querySelector('h2').textContent, 'Message board');
      assertEqual(messageIds(section), [MESSAGE.id]);
      assertEqual(section.querySelectorAll('.placeholder').length, 0);
      const { form, input } = composer(section);
      type(input, 'Hello from the dashboard');
      submit(form);
      await settle();
      assertEqual(client.inserts.map((insert) => insert.row), [{ user_id: ME.id, text: 'Hello from the dashboard' }]);
      assertEqual(messageIds(section).length, 2);
    } finally {
      app.stop();
    }
  });

  it('navigating away, and stopping the app, each stop the board', async () => {
    const original = window.IntersectionObserver;
    const boardObservers = [];
    window.IntersectionObserver = class {
      constructor(callback, options) {
        this.disconnected = false;
        // The feed's scroller watches its own box; the board's watches the viewport.
        if (options?.root === null) {
          boardObservers.push(this);
        }
      }
      observe() {}
      unobserve() {}
      disconnect() { this.disconnected = true; }
    };
    const { app, appRoot, navigate } = await launchApp(createFakeClient({ rows: manyMessages() }));
    try {
      assertEqual(boardObservers.map((observer) => observer.disconnected), [false]);
      navigate('#/rules');
      assertEqual(boardObservers.map((observer) => observer.disconnected), [true], 'stopped on leaving');
      navigate('#/');
      await settle();
      assertEqual(messageIds(appRoot).length, 20);
    } finally {
      app.stop();
      window.IntersectionObserver = original;
    }
    assertEqual(boardObservers.map((observer) => observer.disconnected), [true, true], 'stopped with the app');
  });
});

/* ------------------------------------------------------------------------- */
/* 6. Layout, with the real stylesheet                                       */
/* ------------------------------------------------------------------------- */

describe('messages: layout', () => {
  /**
   * Renders a board in an iframe of the given width with styles.css, and
   * measures it before the frame goes: each message's text height by id, the
   * compose box and Post, and whether anything is wider than the frame.
   */
  async function boardAt(width, rows) {
    const { board } = await renderWith({ rows });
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
      doc.body.append(doc.adoptNode(board));
      const heights = Object.fromEntries(
        rows.map(({ id }) => [id, board.querySelector(`[data-message-id="${id}"] .board-text`).getBoundingClientRect().height])
      );
      const { input, post } = composer(board);
      return {
        heights,
        input: input.getBoundingClientRect(),
        post: post.getBoundingClientRect(),
        pageOverflows: doc.documentElement.scrollWidth > width,
      };
    } finally {
      frame.remove();
    }
  }

  it('line breaks show as line breaks, and long words wrap instead of widening a phone screen', async () => {
    const oneLine = { ...MESSAGE, id: '00000000-0000-4000-8000-000000000001', text: 'one two three' };
    const threeLines = { ...MESSAGE, id: '00000000-0000-4000-8000-000000000002', text: 'one\ntwo\nthree' };
    const longWord = { ...MESSAGE, id: '00000000-0000-4000-8000-000000000003', text: 'x'.repeat(300) };
    const { heights, input, post, pageOverflows } = await boardAt(PHONE_WIDTH_PX, [oneLine, threeLines, longWord]);
    assert(heights[oneLine.id] > 0, 'measured');
    assert(heights[threeLines.id] > heights[oneLine.id] * 2, `three lines are taller: ${heights[threeLines.id]} vs ${heights[oneLine.id]}`);
    assertEqual(pageOverflows, false, 'nothing is wider than the phone');
    assert(input.width > PHONE_WIDTH_PX / 2, `the box uses the width: ${input.width}px`);
    assert(post.height >= MIN_TOUCH_TARGET_PX, `Post is a 44px touch target: ${post.height}px`);
  });
});
