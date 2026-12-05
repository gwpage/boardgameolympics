/**
 * tests/js/test_018_feed.js: the dashboard's activity feed (ISSUE-018,
 * ADR-028). The activity_feed view has its own SQL tests
 * (tests/db/test_018_activity_feed.sql).
 *
 * Covers:
 *  1. public/js/feed.js: describeActivity, one rendered item, and the feed
 *     loading page by page from a fake activity_feed.
 *  2. The dashboard in app.js: the feed is on the home page, and leaving the
 *     page stops it.
 *  3. The layout at phone and desktop widths, with the real stylesheet.
 */

import { describe, it, assert, assertEqual, assertThrows } from '../harness.js';
import { ACTIVITY, FEED_TEXT, FORMER_MEMBER, describeActivity, renderActivityItem, renderFeed } from '../../public/js/feed.js';
import { startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE } from '../../public/js/router.js';
import { DEFAULT_AVATAR_URL, DEFAULT_BATCH_SIZE } from '../../public/js/util.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const DESKTOP_WIDTH_PX = 1280;

const NOW = new Date('2025-02-14T20:30:05Z');

const CLAIM = Object.freeze({
  id: '0b6f0f0e-6a3e-4c55-9d43-2f1f7d0c9a11',
  kind: 'claim',
  occurred_at: '2025-02-14T18:30:00.123456+00:00',
  actor_name: 'Alex',
  actor_flag_url: 'https://example.test/flag.png',
  country: 'Genovia',
  message_preview: null,
});
const MESSAGE = Object.freeze({
  id: '0b6f0f0e-6a3e-4c55-9d43-2f1f7d0c9a12',
  kind: 'message',
  occurred_at: '2025-02-14T20:25:00.5+00:00',
  actor_name: 'Sam',
  actor_flag_url: null,
  country: null,
  message_preview: 'Who is bringing Catan?',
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
const newestFirst = (a, b) => compare(b.occurred_at, a.occurred_at) || compare(b.id, a.id);

/** 45 items: claims and messages mixed, three sharing each time, with ids in no particular order. */
function mixedItems() {
  return Array.from({ length: 45 }, (_, index) => ({
    ...(index % 2 === 0 ? CLAIM : MESSAGE),
    id: `${((index * 7919) % 4096).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`,
    occurred_at: `2025-02-${String(10 + Math.floor(index / 3)).padStart(2, '0')}T09:00:00.5+00:00`,
  }));
}

/**
 * A stand-in client that answers queries on activity_feed the way PostgREST
 * would: the cursor filter, the newest-first order and the limit. Every time
 * in `rows` has the same format, so comparing strings compares times. Other
 * tables answer "no row" or an empty list, and current_event_year a year, so
 * the message board beside the feed (ISSUE-016) loads quietly.
 *
 * `failures` is how many activity_feed requests to fail first.
 */
function createFakeClient({ rows = [], failures = 0 } = {}) {
  const requests = [];
  let failuresLeft = failures;
  const run = (request) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      return { data: null, error: { message: 'Failed to fetch' } };
    }
    let visible = rows;
    if (request.or) {
      const match = /^occurred_at\.lt\."([^"]+)",and\(occurred_at\.eq\."([^"]+)",id\.lt\."([^"]+)"\)$/.exec(request.or);
      assert(match, `unexpected filter: ${request.or}`);
      const [, before, tieTime, tieId] = match;
      visible = rows.filter((row) => row.occurred_at < before || (row.occurred_at === tieTime && row.id < tieId));
    }
    return { data: [...visible].sort(newestFirst).slice(0, request.limit), error: null };
  };
  return {
    requests,
    auth: {
      getSession: async () => ({ data: { session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000018' } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    rpc: () => ({ then: (resolve, reject) => Promise.resolve({ data: 2025, error: null }).then(resolve, reject) }),
    from(table) {
      const request = { table, order: [] };
      const builder = {
        select: (columns) => { request.columns = columns; return builder; },
        eq: () => builder,
        order: (column, { ascending }) => { request.order.push(`${column} ${ascending ? 'asc' : 'desc'}`); return builder; },
        limit: (count) => { request.limit = count; return builder; },
        or: (filter) => { request.or = filter; return builder; },
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve, reject) =>
          Promise.resolve(table === 'activity_feed' ? run(request) : { data: [], error: null }).then(resolve, reject),
      };
      if (table === 'activity_feed') {
        requests.push(request);
      }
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

/** Renders the feed with fakes and waits for the first page. */
async function renderWith(options) {
  const client = createFakeClient(options);
  const observer = fakeObserver();
  const leaveCallbacks = [];
  const feed = renderFeed({ doc: document, client, onLeave: (callback) => leaveCallbacks.push(callback) }, { createObserver: observer.create });
  await settle();
  return { feed, client, observer, leave: () => leaveCallbacks.forEach((callback) => callback()) };
}

const itemIds = (feed) => [...feed.querySelectorAll('[data-activity-id]')].map((item) => item.dataset.activityId);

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
    loadMembership: async () => ({
      state: ACCOUNT.MEMBER,
      profile: { id: '5d1c2b3a-2222-4c3d-8e9f-000000000018', name: 'Alex', role: ROLE.USER },
    }),
  });
  await settle();
  return { app, appRoot, navigate: (next) => { location.hash = next; listeners.hashchange(); } };
}

/* ------------------------------------------------------------------------- */
/* 1. feed.js                                                                */
/* ------------------------------------------------------------------------- */

describe('feed: describeActivity', () => {
  it('says who claimed which country, and who posted a message', () => {
    assertEqual(describeActivity(CLAIM), 'Alex claimed Genovia');
    assertEqual(describeActivity(MESSAGE), 'Sam posted a message');
  });

  it('calls someone whose profile is hidden (a removed member) "Former member"', () => {
    assertEqual(describeActivity({ ...CLAIM, actor_name: null }), `${FORMER_MEMBER} claimed Genovia`);
    assertEqual(describeActivity({ ...MESSAGE, actor_name: null }), 'Former member posted a message');
  });

  it('an unknown kind is a bug, and throws', () => {
    assertThrows(() => describeActivity({ ...CLAIM, kind: 'like' }), TypeError);
    assertEqual(ACTIVITY, { CLAIM: 'claim', MESSAGE: 'message' });
  });
});

describe('feed: one item', () => {
  it('shows the text, how long ago with the full date on hover, and the flag', () => {
    const item = renderActivityItem(document, CLAIM, NOW);
    assertEqual(item.tagName, 'LI');
    assertEqual(item.querySelector('.feed-text').textContent, 'Alex claimed Genovia');
    const time = item.querySelector('time');
    assertEqual(time.textContent, '2 hours ago');
    assertEqual(time.getAttribute('datetime'), CLAIM.occurred_at);
    assert(/February 1[45], 2025 at /.test(time.title), time.title);
    assertEqual(item.querySelector('img').getAttribute('src'), CLAIM.actor_flag_url);
    assertEqual(item.querySelector('img').getAttribute('alt'), '', 'the name is right beside it');
    assertEqual(item.querySelector('.feed-preview'), null, 'a claim has no preview');
  });

  it('a message has a short preview, and someone without a flag gets the default avatar', () => {
    const item = renderActivityItem(document, MESSAGE, NOW);
    assertEqual(item.querySelector('time').textContent, '5 minutes ago');
    assertEqual(item.querySelector('.feed-preview').textContent, 'Who is bringing Catan?');
    assertEqual(item.querySelector('img').getAttribute('src'), DEFAULT_AVATAR_URL);
  });

  it('shows HTML in names, countries and previews as text', () => {
    const html = '<img src=x onerror="window.__xss=1"><b>bold</b>';
    const claim = renderActivityItem(document, { ...CLAIM, actor_name: html, country: html }, NOW);
    assertEqual(claim.querySelector('.feed-text').textContent, `${html} claimed ${html}`);
    const message = renderActivityItem(document, { ...MESSAGE, message_preview: html }, NOW);
    assertEqual(message.querySelector('.feed-preview').textContent, html);
    for (const item of [claim, message]) {
      assertEqual(item.querySelectorAll('img').length, 1, 'only the avatar');
      assertEqual(item.querySelectorAll('b').length, 0);
    }
  });
});

describe('feed: loading', () => {
  it('asks for the first 20 items, newest first, naming its columns', async () => {
    const { client } = await renderWith({ rows: mixedItems() });
    assertEqual(client.requests, [
      {
        table: 'activity_feed',
        columns: 'id,kind,occurred_at,actor_name,actor_flag_url,country,message_preview',
        order: ['occurred_at desc', 'id desc'],
        limit: DEFAULT_BATCH_SIZE,
      },
    ]);
  });

  it('scrolling loads the rest: every item once, newest first, with ties broken by id across both kinds', async () => {
    const rows = mixedItems();
    const { feed, client, observer } = await renderWith({ rows });
    assertEqual(itemIds(feed).length, 20);
    observer.fire();
    await settle();
    assertEqual(itemIds(feed).length, 40);
    observer.fire();
    await settle();
    assertEqual(itemIds(feed), [...rows].sort(newestFirst).map((row) => row.id));
    assertEqual(client.requests.length, 3);
    assert(observer.record.disconnected, 'a short page is the last one');
  });

  it('new items arriving at the top while someone scrolls neither repeat nor skip older ones', async () => {
    const rows = mixedItems();
    const expected = [...rows].sort(newestFirst).map((row) => row.id);
    const { feed, observer } = await renderWith({ rows });
    rows.push({ ...MESSAGE, id: 'ffffffff-0000-4000-8000-000000000000', occurred_at: '2025-03-01T09:00:00.5+00:00' });
    observer.fire();
    await settle();
    observer.fire();
    await settle();
    assertEqual(itemIds(feed), expected);
  });

  it('with nothing to show, says so', async () => {
    const { feed } = await renderWith({ rows: [] });
    assertEqual(itemIds(feed), []);
    assert(feed.textContent.includes(FEED_TEXT.empty), feed.textContent);
  });

  it('a failed load is logged and offers Try again, which recovers', async () => {
    let run;
    const errors = await captureErrors(async () => {
      run = await renderWith({ rows: [CLAIM], failures: 1 });
    });
    assertEqual(errors.length, 1);
    assertEqual(errors[0].at(-1)?.message, 'Failed to fetch', "Supabase's own error is logged, not a follow-on one");
    assertEqual(itemIds(run.feed), []);
    run.feed.querySelector('.scroll-status-retry').click();
    await settle();
    assertEqual(itemIds(run.feed), [CLAIM.id]);
  });

  it('scrolls inside its own box, so the message board below stays reachable', async () => {
    const { feed, observer } = await renderWith({ rows: mixedItems() });
    const box = observer.record.options.root;
    assert(box instanceof Element && feed.contains(box), 'the observer watches a box inside the feed, not the page');
    assert(box.contains(feed.querySelector('[data-activity-id]')) && box.contains(feed.querySelector('.scroll-status')));
    assertEqual(box.getAttribute('tabindex'), '0', 'and it can be scrolled from the keyboard');
    assert(box.getAttribute('role') === 'region' && box.getAttribute('aria-label'), 'and has a name');
  });

  it('leaving the page stops the scroller', async () => {
    const { feed, client, observer, leave } = await renderWith({ rows: mixedItems() });
    const sentinel = [...observer.record.observed][0];
    leave();
    assert(observer.record.disconnected);
    observer.record.callback([{ target: sentinel, isIntersecting: true }]);
    await settle();
    assertEqual(client.requests.length, 1, 'no more requests');
    assertEqual(itemIds(feed).length, 20);
  });
});

/* ------------------------------------------------------------------------- */
/* 2. In the app                                                             */
/* ------------------------------------------------------------------------- */

describe('feed: in the app', () => {
  it('is in the dashboard\'s Activity section, beside the message board', async () => {
    const { app, appRoot } = await launchApp(createFakeClient({ rows: [CLAIM, MESSAGE] }));
    try {
      const section = appRoot.querySelector('#activity-feed');
      assertEqual(itemIds(section), [MESSAGE.id, CLAIM.id]);
      assertEqual(section.querySelector('h2').textContent, 'Activity');
      assert(appRoot.querySelector('#message-board'), 'the board is still there');
      assertEqual(appRoot.querySelectorAll('#activity-feed .placeholder').length, 0);
    } finally {
      app.stop();
    }
  });

  it('navigating away, and stopping the app, each stop the feed; coming back loads it afresh', async () => {
    const original = window.IntersectionObserver;
    const observers = [];
    window.IntersectionObserver = class {
      constructor(callback, options) {
        this.disconnected = false;
        // Only the feed's: it watches its own scrolling box. The message board's (ISSUE-016) watches the viewport.
        if (options?.root) {
          observers.push(this);
        }
      }
      observe() {}
      unobserve() {}
      disconnect() { this.disconnected = true; }
    };
    const client = createFakeClient({ rows: mixedItems() }); // 45 items, so the first page doesn't finish the list
    const { app, appRoot, navigate } = await launchApp(client);
    try {
      assertEqual(observers.map((observer) => observer.disconnected), [false]);
      navigate('#/profile');
      assertEqual(observers.map((observer) => observer.disconnected), [true], 'stopped on leaving');
      navigate('#/');
      await settle();
      assertEqual(itemIds(appRoot).length, 20);
      assertEqual(observers.map((observer) => observer.disconnected), [true, false]);
    } finally {
      app.stop();
      window.IntersectionObserver = original;
    }
    assertEqual(observers.map((observer) => observer.disconnected), [true, true], 'stopped with the app');
  });
});

/* ------------------------------------------------------------------------- */
/* 3. Layout, with the real stylesheet                                       */
/* ------------------------------------------------------------------------- */

describe('feed: layout', () => {
  /** The dashboard's two sections, measured at a given width. */
  async function sectionsAt(width) {
    const { app, appRoot } = await launchApp(createFakeClient({ rows: mixedItems() }));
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
      doc.body.append(doc.adoptNode(appRoot));
      const rect = (selector) => appRoot.querySelector(selector).getBoundingClientRect();
      const box = appRoot.querySelector('.feed-scroll');
      return {
        feed: rect('#activity-feed'),
        board: rect('#message-board'),
        boxScrolls: box.scrollHeight > box.clientHeight,
        pageOverflows: doc.documentElement.scrollWidth > width,
      };
    } finally {
      frame.remove();
      app.stop();
    }
  }

  it('on a desktop the feed and board are side by side', async () => {
    const { feed, board } = await sectionsAt(DESKTOP_WIDTH_PX);
    assertEqual(feed.top, board.top, 'same row');
    assert(feed.right <= board.left || board.right <= feed.left, 'not overlapping');
  });

  it('on a phone they are stacked, the feed scrolls in its own box, and nothing is too wide', async () => {
    const { feed, board, boxScrolls, pageOverflows } = await sectionsAt(PHONE_WIDTH_PX);
    assert(board.top >= feed.bottom, 'the board is below the feed');
    assert(boxScrolls, '20 items scroll inside the feed');
    assert(feed.height < 600, `the feed stays short enough to scroll past: ${feed.height}px`);
    assertEqual(pageOverflows, false);
  });
});
