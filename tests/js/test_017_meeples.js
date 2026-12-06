/**
 * tests/js/test_017_meeples.js: meeple likes on the message board (ISSUE-017,
 * ADR-036). The message_likes table, its one-like-per-person rule and its Row
 * Level Security have their own SQL tests (tests/db/test_002_schema.sql,
 * test_003_rls.sql); tests/manual/test_017_meeples.md checks the real thing
 * on dev.
 *
 * Covers:
 *  1. toggleLike: adds or removes the viewer's like; the count follows.
 *  2. Who gave meeples: names, "You", removed members, and the empty prompt.
 *  3. The button: a real <button>, aria-pressed, a label with the count, the
 *     icon painted with currentColor, and the likers tied to it.
 *  4. Toggling: optimistic, saved with only message_id and user_id, rolled
 *     back with a message on failure, and one request at a time.
 *  5. Showing the likers on a tap, and hiding them again (Escape too).
 *  6. On the board: the likes come with the messages and with a new post, and
 *     the signed-in member's likes are theirs.
 *  7. The look, with the real stylesheet: the meeple tokens in both themes, a
 *     44px touch target, and the likers shown on focus without widening a
 *     phone screen.
 *
 * Nothing touches the network: the Supabase client is a fake.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  LIKES_COLUMNS,
  MEEPLE_TEXT,
  likersText,
  renderMeeple,
  summarizeLikes,
  toggleLike,
} from '../../public/js/meeples.js';
import { renderBoard, renderMessage } from '../../public/js/messages.js';
import { startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;

const NOW = new Date('2025-02-14T20:30:05Z');
const YEAR = 2025;

/** What the board selects: ISSUE-016's columns plus the likes, each with the liker's name. */
const BOARD_COLUMNS = 'id,text,created_at,author:users(id,name,flag_url),likes:message_likes(user_id,liker:users(name))';

/** Postgres's unique_violation: this person already likes this message. */
const UNIQUE_VIOLATION = '23505';

/** The signed-in member. */
const ME = Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000017', name: 'Alex', role: ROLE.USER });

const SAM = Object.freeze({ user_id: '7a7a7a7a-1111-4a3b-9c1d-000000000017', liker: Object.freeze({ name: 'Sam' }) });
const PRIYA = Object.freeze({ user_id: '8b8b8b8b-1111-4a3b-9c1d-000000000017', liker: Object.freeze({ name: 'Priya' }) });
/** A like from someone the host removed: Row Level Security hides their profile, so the name is null. */
const FORMER = Object.freeze({ user_id: '9c9c9c9c-1111-4a3b-9c1d-000000000017', liker: null });
const MINE = Object.freeze({ user_id: ME.id, liker: Object.freeze({ name: ME.name }) });

const MESSAGE = Object.freeze({
  id: '0b6f0f0e-6a3e-4c55-9d43-2f1f7d0c9a17',
  text: 'Who is bringing Catan?',
  created_at: '2025-02-14T20:25:00.123456+00:00',
  author: Object.freeze({ id: SAM.user_id, name: 'Sam', flag_url: null }),
  likes: Object.freeze([SAM]),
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

/** A promise with its resolve function, to hold a request until the test lets it go. */
function gate() {
  let open;
  const promise = new Promise((resolve) => { open = resolve; });
  return { promise, open };
}

/**
 * A stand-in client for message_likes, as PostgREST would answer it:
 *   insert(row)               → { error } (no row back: nothing is selected)
 *   delete().eq().eq()        → { error }
 * `results` are the errors to answer with, one per request, in order (null
 * is success; past the end, every request succeeds). `hold` keeps each request
 * waiting until the test opens it. `inFlight`/`maxInFlight` count requests
 * that have been sent and not yet answered.
 */
function createLikeClient({ results = [], hold = null } = {}) {
  const requests = [];
  const queue = [...results];
  const counts = { inFlight: 0, maxInFlight: 0 };

  return {
    requests,
    counts,
    from(table) {
      const request = { table, filters: {} };
      const send = async () => {
        requests.push(request);
        counts.inFlight += 1;
        counts.maxInFlight = Math.max(counts.maxInFlight, counts.inFlight);
        try {
          await hold?.promise;
          return { data: null, error: queue.length > 0 ? queue.shift() : null };
        } finally {
          counts.inFlight -= 1;
        }
      };
      const builder = {
        insert: (row) => { request.action = 'insert'; request.row = row; return builder; },
        delete: () => { request.action = 'delete'; return builder; },
        eq: (column, value) => { request.filters[column] = value; return builder; },
        select: (columns) => { request.columns = columns; return builder; },
        then: (resolve, reject) => send().then(resolve, reject),
      };
      return builder;
    },
  };
}

/** One meeple for `message`, as the viewer ME, with a fake client. */
function meepleFor(message = MESSAGE, clientOptions = {}) {
  const client = createLikeClient(clientOptions);
  const element = renderMeeple(document, { client, message, viewer: ME });
  return { client, element, ...parts(element) };
}

/** A meeple's parts. */
function parts(element) {
  return {
    button: element.querySelector('button'),
    count: element.querySelector('.meeple-count'),
    likers: element.querySelector('.meeple-likers'),
    feedback: element.querySelector('.meeple-feedback'),
  };
}

/** A tap on a touch screen: the pointer goes down, then the click. */
function tap(button) {
  button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
  button.click();
}

/** A mouse click: the pointer goes down, then the click. */
function mouseClick(button) {
  button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true }));
  button.click();
}

/** Code-point order, as Postgres compares these timestamps and uuids. */
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const newestFirst = (a, b) => compare(b.created_at, a.created_at) || compare(b.id, a.id);

/**
 * A stand-in client for the whole board: the year, the messages (with their
 * likes, as given), a post that comes back with `likes: []` as PostgREST
 * returns an empty embed, and message_likes as createLikeClient answers it.
 * Other tables (the sidebar, the feed) answer "nothing yet".
 */
function createBoardClient({ rows = [] } = {}) {
  const likes = createLikeClient();
  const selects = [];
  const posts = [];
  let saved = 0;
  return {
    selects,
    posts,
    likeRequests: likes.requests,
    auth: {
      getSession: async () => ({ data: { session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000017', email: 'alex@example.test' } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    rpc: () => ({ then: (resolve, reject) => Promise.resolve({ data: YEAR, error: null }).then(resolve, reject) }),
    from(table) {
      if (table === 'message_likes') {
        return likes.from(table);
      }
      const request = { table, filters: {} };
      const builder = {
        select: (columns) => { request.columns = columns; return builder; },
        eq: (column, value) => { request.filters[column] = value; return builder; },
        order: () => builder,
        limit: (count) => { request.limit = count; return builder; },
        or: () => builder,
        insert: (row) => { request.insert = row; return builder; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => {
          posts.push(request);
          saved += 1;
          return {
            data: {
              id: `ffffff${String(saved).padStart(2, '0')}-0000-4000-8000-000000000017`,
              text: request.insert.text,
              created_at: `2025-03-01T09:00:0${saved}.654321+00:00`,
              author: { id: request.insert.user_id, name: ME.name, flag_url: null },
              likes: [],
            },
            error: null,
          };
        },
        then: (resolve, reject) => {
          if (table !== 'messages') {
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          }
          selects.push(request);
          const page = rows.filter(() => request.filters.event_year === YEAR).sort(newestFirst).slice(0, request.limit);
          return Promise.resolve({ data: page, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

/** An IntersectionObserver that never fires: one page is all these tests need. */
const quietObserver = () => ({ observe() {}, unobserve() {}, disconnect() {} });

/** Renders the board as ME and waits for the first page. */
async function boardWith(rows) {
  const client = createBoardClient({ rows });
  const board = renderBoard(
    { doc: document, client, account: { state: ACCOUNT.MEMBER, profile: ME }, onLeave() {} },
    { createObserver: quietObserver }
  );
  await settle();
  return { board, client };
}

/** The meeple of the message with this id. */
const meepleOf = (root, id) => root.querySelector(`[data-message-id="${id}"] .meeple`);

/* ------------------------------------------------------------------------- */
/* 1. toggleLike                                                             */
/* ------------------------------------------------------------------------- */

describe('meeples: toggleLike', () => {
  it('adds the viewer\'s like, and the count goes up by one', () => {
    const likes = [SAM, PRIYA];
    const after = toggleLike(likes, ME);
    assertEqual(after.length, 3);
    assertEqual(after.filter((like) => like.user_id === ME.id).length, 1);
    assertEqual(after.slice(0, 2), likes, 'everyone else\'s likes are kept');
    assertEqual(summarizeLikes(after, ME.id).count, 3);
    assertEqual(summarizeLikes(after, ME.id).liked, true);
  });

  it('removes only the viewer\'s like, and the count goes down by one', () => {
    const after = toggleLike([SAM, MINE, FORMER], ME);
    assertEqual(after, [SAM, FORMER]);
    assertEqual(summarizeLikes(after, ME.id), { count: 2, liked: false, names: ['Sam'], formerCount: 1 });
  });

  it('twice is back where it started, and the list it was given is never changed', () => {
    const likes = Object.freeze([SAM]);
    const once = toggleLike(likes, ME);
    assert(once !== likes, 'a new list');
    assertEqual(likes, [SAM]);
    assertEqual(toggleLike(once, ME), [SAM]);
    assertEqual(toggleLike([], ME).length, 1, 'the first meeple');
  });
});

/* ------------------------------------------------------------------------- */
/* 2. Who gave meeples                                                       */
/* ------------------------------------------------------------------------- */

describe('meeples: who gave them', () => {
  it('lists the names, in alphabetical order', () => {
    assertEqual(likersText(summarizeLikes([SAM], ME.id)), 'Sam');
    assertEqual(likersText(summarizeLikes([SAM, PRIYA], ME.id)), 'Priya and Sam');
    const names = ['zoe', 'Ángel', 'bob'].map((name, index) => ({ user_id: `id-${index}`, liker: { name } }));
    assertEqual(likersText(summarizeLikes(names, ME.id)), 'Ángel, bob, and zoe', 'letters, not code units, and any case');
  });

  it('the viewer\'s own like is "You", first', () => {
    assertEqual(likersText(summarizeLikes([SAM, MINE, PRIYA], ME.id)), 'You, Priya, and Sam');
    assertEqual(likersText(summarizeLikes([MINE], ME.id)), 'You');
  });

  it('removed members still count, as "former member", after the names', () => {
    assertEqual(summarizeLikes([FORMER, SAM], ME.id), { count: 2, liked: false, names: ['Sam'], formerCount: 1 });
    assertEqual(likersText(summarizeLikes([FORMER, SAM], ME.id)), 'Sam and 1 former member');
    const twoFormer = [FORMER, { ...FORMER, user_id: 'another-removed-member' }];
    assertEqual(likersText(summarizeLikes(twoFormer, ME.id)), '2 former members');
    assertEqual(likersText(summarizeLikes([MINE, ...twoFormer, PRIYA], ME.id)), 'You, Priya, and 2 former members');
  });

  it('with no meeples, invites the first one', () => {
    assertEqual(summarizeLikes([], ME.id), { count: 0, liked: false, names: [], formerCount: 0 });
    assertEqual(likersText(summarizeLikes([], ME.id)), MEEPLE_TEXT.none);
    assert(MEEPLE_TEXT.none.length > 0);
  });

  it('the meeple shows the list, or the prompt when there are none', () => {
    assertEqual(meepleFor({ ...MESSAGE, likes: [SAM, FORMER] }).likers.textContent, 'Sam and 1 former member');
    assertEqual(meepleFor({ ...MESSAGE, likes: [] }).likers.textContent, MEEPLE_TEXT.none);
  });

  it('names are shown as text, and run nothing', async () => {
    const html = '<img src=x onerror="window.__xss017 = 1"><b>bold</b>';
    const { element, likers } = meepleFor({ ...MESSAGE, likes: [{ user_id: 'x', liker: { name: html } }] });
    document.body.append(element);
    try {
      await settle();
      assertEqual(likers.textContent, html);
      assertEqual(element.querySelectorAll('img, b').length, 0);
      assertEqual(window.__xss017, undefined);
    } finally {
      element.remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The button                                                             */
/* ------------------------------------------------------------------------- */

describe('meeples: the button', () => {
  it('is a real button that does not submit, with the count, and aria-pressed off until the viewer gives one', () => {
    const { button, count } = meepleFor({ ...MESSAGE, likes: [SAM, PRIYA] });
    assertEqual(button.tagName, 'BUTTON');
    assertEqual(button.type, 'button');
    assertEqual(button.getAttribute('aria-pressed'), 'false');
    assertEqual(count.textContent, '2');
    const label = button.getAttribute('aria-label');
    assert(/\b2\b/.test(label), `the label has the count: ${label}`);
    assert(/meeple/i.test(label), `the label says what it is: ${label}`);
  });

  it('aria-pressed is on when one of the likes is the viewer\'s', () => {
    const { button, count } = meepleFor({ ...MESSAGE, likes: [SAM, MINE] });
    assertEqual(button.getAttribute('aria-pressed'), 'true');
    assertEqual(count.textContent, '2');
  });

  it('with no likes the count is 0, and the label says so', () => {
    const { button, count } = meepleFor({ ...MESSAGE, likes: [] });
    assertEqual(count.textContent, '0');
    assert(/\b0\b/.test(button.getAttribute('aria-label')), button.getAttribute('aria-label'));
  });

  it('the likers are a tooltip the button points to, so screen readers hear who', () => {
    const { button, likers } = meepleFor();
    assertEqual(likers.getAttribute('role'), 'tooltip');
    assert(likers.id, 'the likers have an id');
    assertEqual(button.getAttribute('aria-describedby'), likers.id);
    const other = meepleFor({ ...MESSAGE, id: '0b6f0f0e-6a3e-4c55-9d43-000000000002' });
    assert(other.likers.id !== likers.id, 'each message\'s likers have their own id');
  });

  it('the icon is the meeple art, drawn with currentColor and hidden from screen readers', async () => {
    const { button } = meepleFor();
    const icon = button.querySelector('svg');
    assert(icon, 'an inline <svg>, which CSS can colour (an <img> cannot)');
    assertEqual(icon.getAttribute('aria-hidden'), 'true');
    const use = icon.querySelector('use');
    const href = new URL(use.getAttribute('href'));
    assertEqual(href.hash, '#meeple');
    assert(href.pathname.endsWith('/public/assets/images/meeple.svg'), href.pathname);
    const response = await fetch(href);
    assert(response.ok, `fetch meeple.svg: HTTP ${response.status}`);
    const art = new DOMParser().parseFromString(await response.text(), 'image/svg+xml');
    const shape = art.getElementById('meeple');
    assert(shape, 'meeple.svg has the #meeple shape');
    assertEqual(shape.getAttribute('fill'), 'currentColor');
  });

  it('a large count is written with a comma', () => {
    const likes = Array.from({ length: 1234 }, (_, index) => ({ user_id: `id-${index}`, liker: { name: `Guest ${index}` } }));
    assertEqual(meepleFor({ ...MESSAGE, likes }).count.textContent, '1,234');
  });
});

/* ------------------------------------------------------------------------- */
/* 4. Toggling                                                               */
/* ------------------------------------------------------------------------- */

describe('meeples: toggling', () => {
  it('a click shows the meeple at once, then saves only message_id and user_id', async () => {
    const hold = gate();
    const { client, button, count, likers } = meepleFor(MESSAGE, { hold });
    button.click();
    assertEqual(button.getAttribute('aria-pressed'), 'true', 'before the server answers');
    assertEqual(count.textContent, '2');
    assert(/\b2\b/.test(button.getAttribute('aria-label')), button.getAttribute('aria-label'));
    assertEqual(likers.textContent, 'You and Sam');
    await settle();
    assertEqual(client.requests, [{ table: 'message_likes', filters: {}, action: 'insert', row: { message_id: MESSAGE.id, user_id: ME.id } }]);
    hold.open();
    await settle();
    assertEqual(button.getAttribute('aria-pressed'), 'true', 'still on once saved');
    assertEqual(count.textContent, '2');
  });

  it('a second click takes it back: a delete of the viewer\'s own like on this message', async () => {
    const { client, button, count, likers } = meepleFor({ ...MESSAGE, likes: [SAM, MINE] });
    button.click();
    assertEqual(button.getAttribute('aria-pressed'), 'false');
    assertEqual(count.textContent, '1');
    assertEqual(likers.textContent, 'Sam');
    await settle();
    assertEqual(client.requests, [{ table: 'message_likes', filters: { message_id: MESSAGE.id, user_id: ME.id }, action: 'delete' }]);
  });

  it('a failed like is rolled back, says so, and logs Supabase\'s error', async () => {
    const failure = { code: '42501', message: 'new row violates row-level security policy for table "message_likes"' };
    let run;
    const errors = await captureErrors(async () => {
      run = meepleFor(MESSAGE, { results: [failure] });
      run.button.click();
      await settle();
    });
    const { button, count, likers, feedback } = run;
    assertEqual(button.getAttribute('aria-pressed'), 'false');
    assertEqual(count.textContent, '1');
    assert(/\b1\b/.test(button.getAttribute('aria-label')), button.getAttribute('aria-label'));
    assertEqual(likers.textContent, 'Sam');
    assertEqual(feedback.textContent, MEEPLE_TEXT.likeFailed);
    assertEqual(feedback.getAttribute('role'), 'alert', 'announced as it appears');
    assertEqual(errors.length, 1);
    assertEqual(errors[0].at(-1), failure, "Supabase's own error is logged");
  });

  it('a failed take-back is rolled back too, and the next click clears the message and tries again', async () => {
    let run;
    await captureErrors(async () => {
      run = meepleFor({ ...MESSAGE, likes: [SAM, MINE] }, { results: [{ message: 'Failed to fetch' }] });
      run.button.click();
      await settle();
    });
    const { client, button, count, feedback } = run;
    assertEqual(button.getAttribute('aria-pressed'), 'true');
    assertEqual(count.textContent, '2');
    assertEqual(feedback.textContent, MEEPLE_TEXT.unlikeFailed);
    button.click();
    assertEqual(feedback.textContent, '', 'cleared as soon as the member tries again');
    await settle();
    assertEqual(client.requests.map((request) => request.action), ['delete', 'delete']);
    assertEqual(button.getAttribute('aria-pressed'), 'false');
    assertEqual(feedback.textContent, '');
  });

  it('a like that is already saved (another tab, say) counts as saved, not as a failure', async () => {
    let run;
    const errors = await captureErrors(async () => {
      run = meepleFor(MESSAGE, { results: [{ code: UNIQUE_VIOLATION, message: 'duplicate key value violates unique constraint' }] });
      run.button.click();
      await settle();
    });
    assertEqual(run.button.getAttribute('aria-pressed'), 'true');
    assertEqual(run.count.textContent, '2');
    assertEqual(run.feedback.textContent, '');
    assertEqual(errors, []);
  });

  it('rapid clicks send one request at a time: clicks while one is on its way are ignored', async () => {
    const hold = gate();
    const { client, button, count } = meepleFor(MESSAGE, { hold });
    button.click();
    button.click();
    button.click();
    await settle();
    assertEqual(client.requests.length, 1, 'one insert, not three requests');
    assertEqual(button.getAttribute('aria-pressed'), 'true', 'the first click is the one that counts');
    assertEqual(count.textContent, '2');
    assertEqual(button.getAttribute('aria-busy'), 'true', 'busy while saving');
    hold.open();
    await settle();
    assertEqual(button.getAttribute('aria-busy'), null);
    button.click();
    await settle();
    assertEqual(client.requests.map((request) => request.action), ['insert', 'delete']);
    assertEqual(client.counts.maxInFlight, 1, 'never two at once');
    assertEqual(button.getAttribute('aria-pressed'), 'false');
    assertEqual(count.textContent, '1');
  });

  it('a double-click (two clicks and a dblclick) gives one meeple', async () => {
    const { client, button } = meepleFor({ ...MESSAGE, likes: [] });
    button.click();
    button.click();
    button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    await settle();
    assertEqual(client.requests.filter((request) => request.action === 'insert').length, 1);
    assertEqual(button.getAttribute('aria-pressed'), 'true');
  });

  it('the button stays enabled while saving, so keyboard focus is not lost', async () => {
    const hold = gate();
    const { element, button } = meepleFor(MESSAGE, { hold });
    document.body.append(element);
    try {
      button.focus();
      button.click();
      assertEqual(button.disabled, false);
      assertEqual(document.activeElement, button);
      hold.open();
      await settle();
      assertEqual(document.activeElement, button);
    } finally {
      element.remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 5. Showing the likers on a tap                                            */
/* ------------------------------------------------------------------------- */

describe('meeples: the likers on touch screens', () => {
  it('a tap gives the meeple and shows who gave them; a tap elsewhere hides them', async () => {
    const { element, button, likers } = meepleFor();
    document.body.append(element);
    try {
      tap(button);
      assertEqual(element.dataset.open, 'true');
      assertEqual(likers.textContent, 'You and Sam');
      await settle();
      document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
      assertEqual(element.dataset.open, undefined);
    } finally {
      element.remove();
    }
  });

  it('a tap inside the open likers leaves them open', async () => {
    const { element, button, likers } = meepleFor();
    document.body.append(element);
    try {
      tap(button);
      await settle();
      likers.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
      assertEqual(element.dataset.open, 'true');
    } finally {
      element.remove();
    }
  });

  it('a mouse click or a key press leaves them to hover and focus (the stylesheet), not held open', async () => {
    const mouse = meepleFor();
    mouseClick(mouse.button);
    assertEqual(mouse.element.dataset.open, undefined);
    const keyboard = meepleFor();
    keyboard.button.click(); // Enter or Space: a click with no pointer before it.
    assertEqual(keyboard.element.dataset.open, undefined);
    // A tap long ago doesn't make a later key press look like a tap.
    const both = meepleFor();
    both.button.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
    both.button.click();
    await settle();
    delete both.element.dataset.open;
    both.button.click();
    assertEqual(both.element.dataset.open, undefined);
    await settle();
  });

  it('Escape hides them until the pointer or focus leaves, as content shown on hover or focus must allow (WCAG 1.4.13)', () => {
    const { element, button } = meepleFor();
    tap(button);
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assertEqual(element.dataset.open, undefined);
    assertEqual(element.dataset.dismissed, 'true');
    element.dispatchEvent(new PointerEvent('pointerleave'));
    assertEqual(element.dataset.dismissed, undefined);

    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assertEqual(element.dataset.dismissed, 'true');
    button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    assertEqual(element.dataset.dismissed, undefined);
  });

  it('other keys leave them alone', () => {
    const { element, button } = meepleFor();
    tap(button);
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    assertEqual(element.dataset.open, 'true');
    assertEqual(element.dataset.dismissed, undefined);
  });
});

/* ------------------------------------------------------------------------- */
/* 6. On the board                                                           */
/* ------------------------------------------------------------------------- */

describe('meeples: on the board', () => {
  it('the board asks for the likes with the messages, each with the liker\'s name', async () => {
    assertEqual(LIKES_COLUMNS, 'likes:message_likes(user_id,liker:users(name))');
    const { client } = await boardWith([MESSAGE]);
    assertEqual(client.selects.map((request) => request.columns), [BOARD_COLUMNS]);
  });

  it('every message has its meeple under the text, with its count, pressed where the like is the member\'s', async () => {
    const other = { ...MESSAGE, id: '0b6f0f0e-6a3e-4c55-9d43-000000000002', created_at: '2025-02-13T10:00:00.5+00:00', likes: [SAM, MINE, FORMER] };
    const { board } = await boardWith([MESSAGE, other]);
    for (const [message, pressed, count] of [[MESSAGE, 'false', '1'], [other, 'true', '3']]) {
      const item = board.querySelector(`[data-message-id="${message.id}"]`);
      const meeple = meepleOf(board, message.id);
      assert(meeple, `message ${message.id} has a meeple`);
      const body = item.querySelector('.board-body');
      const actions = meeple.closest('.board-actions');
      assert(actions && actions.parentElement === body, 'in a row of controls inside .board-body');
      assertEqual(actions.previousElementSibling, body.querySelector('.board-text'), 'right after the text');
      assertEqual(parts(meeple).button.getAttribute('aria-pressed'), pressed);
      assertEqual(parts(meeple).count.textContent, count);
    }
  });

  it('a click on the board likes that message as the signed-in member, and updates only its own button', async () => {
    const other = { ...MESSAGE, id: '0b6f0f0e-6a3e-4c55-9d43-000000000002', created_at: '2025-02-13T10:00:00.5+00:00' };
    const { board, client } = await boardWith([MESSAGE, other]);
    const list = board.querySelector('.board-list');
    const before = list.children.length;
    parts(meepleOf(board, other.id)).button.click();
    await settle();
    assertEqual(client.likeRequests.map((request) => request.row), [{ message_id: other.id, user_id: ME.id }]);
    assertEqual(parts(meepleOf(board, other.id)).count.textContent, '2');
    assertEqual(parts(meepleOf(board, MESSAGE.id)).count.textContent, '1', 'the other message is untouched');
    assertEqual(list.children.length, before, 'no re-render, no reload');
    assertEqual(client.selects.length, 1);
  });

  it('a new post comes back with no likes, gets a meeple at 0, and can be liked', async () => {
    const { board, client } = await boardWith([MESSAGE]);
    const form = board.querySelector('form');
    const input = form.querySelector('textarea');
    input.value = 'Fresh off the press';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await settle();
    assertEqual(client.posts.map((post) => post.columns), [BOARD_COLUMNS], 'the insert asks for the likes back too');
    const top = board.querySelector('[data-message-id]');
    const { button, count, likers } = parts(top.querySelector('.meeple'));
    assertEqual(count.textContent, '0');
    assertEqual(likers.textContent, MEEPLE_TEXT.none);
    button.click();
    await settle();
    assertEqual(client.likeRequests.map((request) => request.row), [{ message_id: top.dataset.messageId, user_id: ME.id }]);
    assertEqual(count.textContent, '1');
  });

  it('renderMessage puts the controls it is given after the text, and none when given none', () => {
    const control = document.createElement('button');
    const item = renderMessage(document, MESSAGE, NOW, [control]);
    assertEqual(control.parentElement.className, 'board-actions');
    assertEqual(control.parentElement.previousElementSibling.className, 'board-text');
    assertEqual(renderMessage(document, MESSAGE, NOW).querySelector('.board-actions'), null);
    assert(item.querySelector('.board-body').contains(control));
  });

  it('through startApp: the dashboard\'s meeples know whose likes are the member\'s', async () => {
    const client = createBoardClient({ rows: [{ ...MESSAGE, likes: [SAM, MINE] }] });
    const appRoot = document.createElement('main');
    const location = { hash: '#/', pathname: '/public/', search: '', href: 'https://bgo.example/public/#/' };
    const app = await startApp({
      client,
      appRoot,
      nav: document.createElement('nav'),
      logoutButton: document.createElement('button'),
      doc: { title: '' },
      // storage: null keeps the test page's own localStorage out of it (the invite token store, ISSUE-012).
      storage: null,
      win: { location, history: { state: null, replaceState() {} }, addEventListener() {}, removeEventListener() {} },
      loadMembership: async () => ({ state: ACCOUNT.MEMBER, profile: ME }),
    });
    try {
      await settle();
      const meeple = meepleOf(appRoot.querySelector('#message-board'), MESSAGE.id);
      assert(meeple, 'the dashboard\'s message has a meeple');
      assertEqual(parts(meeple).button.getAttribute('aria-pressed'), 'true');
      parts(meeple).button.click();
      await settle();
      assertEqual(client.likeRequests, [{ table: 'message_likes', filters: { message_id: MESSAGE.id, user_id: ME.id }, action: 'delete' }]);
    } finally {
      app.stop();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 7. The look, with the real stylesheet                                     */
/* ------------------------------------------------------------------------- */

describe('meeples: the look', () => {
  /**
   * Puts a board message with this meeple's likes in an iframe of the given
   * width and theme, with styles.css, and runs `check(frameDocument, parts)`
   * before the frame goes.
   */
  async function inFrame({ width = PHONE_WIDTH_PX, theme = 'light', likes = [SAM], clientOptions = {} } = {}, check) {
    const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
    assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
    const frame = document.createElement('iframe');
    frame.style.width = `${width}px`;
    frame.style.height = '400px';
    document.body.append(frame);
    try {
      const doc = frame.contentDocument;
      doc.documentElement.dataset.theme = theme;
      const style = doc.createElement('style');
      style.textContent = await response.text();
      doc.head.append(style);
      const message = { ...MESSAGE, likes };
      const meeple = renderMeeple(doc, { client: createLikeClient(clientOptions), message, viewer: ME });
      const list = doc.createElement('ul');
      list.className = 'board-list';
      // Room above the message, where the likers appear.
      list.style.paddingTop = '120px';
      list.append(renderMessage(doc, message, NOW, [meeple]));
      doc.body.append(list);
      await check(doc, { meeple, ...parts(meeple) });
    } finally {
      frame.remove();
    }
  }

  /** The colour a token resolves to in this document, as getComputedStyle writes colours. */
  function tokenColor(doc, token) {
    const probe = doc.createElement('span');
    probe.style.color = `var(${token})`;
    doc.body.append(probe);
    const color = doc.defaultView.getComputedStyle(probe).color;
    probe.remove();
    return color;
  }

  for (const theme of ['light', 'dark']) {
    it(`${theme} theme: the meeple is --meeple-inactive until given, then --meeple-active`, async () => {
      await inFrame({ theme, likes: [SAM] }, async (doc, { button }) => {
        const icon = button.querySelector('svg');
        const inactive = tokenColor(doc, '--meeple-inactive');
        const active = tokenColor(doc, '--meeple-active');
        assert(inactive !== active, `${inactive} vs ${active}`);
        assertEqual(doc.defaultView.getComputedStyle(icon).color, inactive);
        button.click();
        assertEqual(button.getAttribute('aria-pressed'), 'true');
        assertEqual(doc.defaultView.getComputedStyle(icon).color, active);
        await settle();
      });
    });
  }

  it('not by hue alone: a given meeple\'s outline changes too, and its count goes bold (WCAG 1.4.1)', async () => {
    await inFrame({ likes: [SAM] }, async (doc, { button, count }) => {
      const style = () => doc.defaultView.getComputedStyle(button);
      const weight = () => Number(doc.defaultView.getComputedStyle(count).fontWeight);
      const before = { border: style().borderTopColor, weight: weight() };
      button.click();
      await settle();
      assert(style().borderTopColor !== before.border, `the outline shows: ${before.border} → ${style().borderTopColor}`);
      assert(weight() > before.weight, `the count is bolder: ${before.weight} → ${weight()}`);
    });
  });

  it('the button is a 44px touch target, and the icon is visible', async () => {
    await inFrame({}, (doc, { button }) => {
      const box = button.getBoundingClientRect();
      assert(box.width >= MIN_TOUCH_TARGET_PX && box.height >= MIN_TOUCH_TARGET_PX, `${box.width}×${box.height}`);
      const icon = button.querySelector('svg').getBoundingClientRect();
      assert(icon.width >= 16 && icon.height >= 16, `icon ${icon.width}×${icon.height}`);
    });
  });

  it('the likers are hidden until wanted: shown on focus and on a tap, then hidden again by Escape', async () => {
    await inFrame({}, async (doc, { meeple, button, likers }) => {
      const shown = () => doc.defaultView.getComputedStyle(likers).display !== 'none';
      assertEqual(shown(), false, 'hidden at first');
      button.focus();
      assert(button.matches(':focus-visible'), 'focused as if by keyboard');
      assertEqual(shown(), true, 'shown while the button has keyboard focus');
      button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assertEqual(shown(), false, 'Escape hides them');
      button.blur();
      button.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      tap(button);
      assertEqual(meeple.dataset.open, 'true');
      assertEqual(shown(), true, 'shown after a tap');
      await settle();
    });
  });

  it('open, a long list stays on a phone screen, above the button, and over the text rather than pushing it', async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ user_id: `id-${index}`, liker: { name: `Guest Number ${index} Longname` } }));
    await inFrame({ likes: many }, async (doc, { meeple, button, likers }) => {
      const textBefore = doc.querySelector('.board-text').getBoundingClientRect().top;
      meeple.dataset.open = 'true';
      const box = likers.getBoundingClientRect();
      assert(box.width > 0 && box.height > 0, 'shown');
      assert(box.left >= 0 && box.right <= PHONE_WIDTH_PX, `within the screen: ${box.left}–${box.right}`);
      assert(box.bottom <= button.getBoundingClientRect().top, 'above the button');
      assertEqual(doc.documentElement.scrollWidth <= PHONE_WIDTH_PX, true, 'nothing wider than the phone');
      assertEqual(doc.querySelector('.board-text').getBoundingClientRect().top, textBefore, 'nothing moved');
    });
  });

  it('a failed save\'s message shows, styled as an error, and fits on a phone screen', async () => {
    const clientOptions = { results: [{ message: 'Failed to fetch' }] };
    await inFrame({ clientOptions }, async (doc, { button, feedback }) => {
      const emptyHeight = feedback.getBoundingClientRect().height;
      assertEqual(emptyHeight, 0, 'takes no room while empty');
      await captureErrors(async () => {
        button.click();
        await settle();
      });
      assertEqual(feedback.textContent, MEEPLE_TEXT.likeFailed);
      const box = feedback.getBoundingClientRect();
      assert(box.height > 0, 'shown');
      assert(box.left >= 0 && box.right <= PHONE_WIDTH_PX, `within the screen: ${box.left}–${box.right}`);
      assertEqual(doc.documentElement.scrollWidth <= PHONE_WIDTH_PX, true, 'nothing wider than the phone');
      assert(doc.defaultView.getComputedStyle(feedback).borderLeftWidth !== '0px', 'the red bar, as other errors have');
    });
  });
});
