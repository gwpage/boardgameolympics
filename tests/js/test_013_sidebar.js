/**
 * tests/js/test_013_sidebar.js: the sidebar with the event date and this
 * year's theme (ISSUE-013, ADR-027).
 *
 * Covers:
 *  1. public/js/sidebar.js: the query, the date, title and description, the
 *     empty and error states, and the toggle for the description.
 *  2. The layout at phone and desktop widths, with the real stylesheet, in an
 *     iframe: what is actually visible, and whether line breaks show.
 *  3. The sidebar in the app: on every member page, fetched once.
 *
 * The date tests run in all three of run.sh's time zones (ADR-022).
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { SIDEBAR_TEXT, renderSidebar } from '../../public/js/sidebar.js';
import { startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

/** Either side of styles.css's 48rem breakpoint. */
const PHONE_WIDTH_PX = 360;
const DESKTOP_WIDTH_PX = 1024;

const SETTINGS = Object.freeze({
  event_date: '2025-02-15',
  theme_title: 'Medieval Mayhem',
  theme_desc: 'Grab your sword.\nCostumes welcome.',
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

/**
 * A stand-in client whose from() records each step and answers with `result`
 * (an object, or a function returning a promise) at maybeSingle().
 */
function createFakeClient(result = { data: SETTINGS, error: null }) {
  const queries = [];
  return {
    queries,
    from(table) {
      const steps = [`from ${table}`];
      queries.push(steps);
      const builder = {};
      for (const method of ['select', 'order', 'limit']) {
        builder[method] = (...args) => {
          steps.push(`${method} ${JSON.stringify(args)}`);
          return builder;
        };
      }
      builder.maybeSingle = () => {
        steps.push('maybeSingle');
        return typeof result === 'function' ? result() : Promise.resolve(result);
      };
      return builder;
    },
  };
}

async function renderWith(settings) {
  const sidebar = renderSidebar({ doc: document, client: createFakeClient({ data: settings, error: null }) });
  await settle();
  return sidebar;
}

const dateText = (sidebar) => sidebar.querySelector('.sidebar-date')?.textContent;
const titleText = (sidebar) => sidebar.querySelector('.sidebar-title')?.textContent;
const description = (sidebar) => sidebar.querySelector('.sidebar-description');
const toggle = (sidebar) => sidebar.querySelector('button.sidebar-toggle');

/** Puts `element` in an iframe of the given width, with the site's stylesheet, while `check` runs. */
async function atWidth(width, element, check) {
  const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
  assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
  const frame = document.createElement('iframe');
  frame.style.width = `${width}px`;
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    const style = doc.createElement('style');
    style.textContent = await response.text();
    doc.head.append(style);
    doc.body.append(doc.adoptNode(element));
    await check(frame.contentWindow);
  } finally {
    frame.remove();
  }
}

/** Whether the element takes up space on the page. */
const isVisible = (element) => element.getClientRects().length > 0;

/* ------------------------------------------------------------------------- */
/* 1. sidebar.js                                                             */
/* ------------------------------------------------------------------------- */

describe('sidebar: content', () => {
  it('shows the date, theme title and description, with the date first', async () => {
    const sidebar = await renderWith(SETTINGS);
    assertEqual(sidebar.tagName, 'ASIDE');
    assert(sidebar.getAttribute('aria-label'), 'labelled for screen readers');
    assertEqual(dateText(sidebar), 'Saturday, February 15, 2025');
    assertEqual(sidebar.querySelector('.sidebar-date time')?.getAttribute('datetime'), '2025-02-15');
    assertEqual(titleText(sidebar), 'Medieval Mayhem');
    assertEqual(description(sidebar).textContent, SETTINGS.theme_desc);
    assert(sidebar.firstElementChild.matches('.sidebar-date'), 'the date is at the top');
  });

  it('asks only for the newest year\'s date, title and description', async () => {
    const client = createFakeClient();
    renderSidebar({ doc: document, client });
    await settle();
    assertEqual(client.queries, [
      [
        'from event_settings',
        'select ["event_date,theme_title,theme_desc"]',
        'order ["year",{"ascending":false}]',
        'limit [1]',
        'maybeSingle',
      ],
    ]);
  });

  it('shows HTML in the title and description as text', async () => {
    const html = '<img src=x onerror="window.__xss=1"><b>bold</b>';
    const sidebar = await renderWith({ ...SETTINGS, theme_title: html, theme_desc: html });
    assertEqual(titleText(sidebar), html);
    assertEqual(description(sidebar).textContent, html);
    assertEqual(sidebar.querySelectorAll('img, b').length, 0);
  });

  it('says it is loading until the settings arrive', async () => {
    let answer;
    const client = createFakeClient(() => new Promise((resolve) => { answer = resolve; }));
    const sidebar = renderSidebar({ doc: document, client });
    await settle();
    assertEqual(sidebar.textContent, SIDEBAR_TEXT.loading);
    assertEqual(sidebar.getAttribute('aria-busy'), 'true');
    answer({ data: SETTINGS, error: null });
    await settle();
    assertEqual(titleText(sidebar), 'Medieval Mayhem');
    assertEqual(sidebar.hasAttribute('aria-busy'), false);
  });

  it('shows the empty state, quietly, when no event has been set up', async () => {
    let sidebar;
    const errors = await captureErrors(async () => {
      sidebar = await renderWith(null);
    });
    assertEqual(sidebar.textContent, SIDEBAR_TEXT.empty);
    assertEqual(sidebar.hasAttribute('aria-busy'), false);
    assertEqual(errors, []);
  });

  it('shows an error message, and logs it, when the query fails, throws, or returns a bad date', async () => {
    const results = [
      { data: null, error: { code: '42501', message: 'permission denied' } },
      () => Promise.reject(new TypeError('network down')),
      { data: { ...SETTINGS, event_date: 'soon' }, error: null },
    ];
    for (const result of results) {
      let sidebar;
      const errors = await captureErrors(async () => {
        sidebar = renderSidebar({ doc: document, client: createFakeClient(result) });
        await settle();
      });
      assertEqual(sidebar.textContent, SIDEBAR_TEXT.error);
      assertEqual(sidebar.hasAttribute('aria-busy'), false);
      assertEqual(errors.length, 1);
    }
  });
});

describe('sidebar: the description toggle', () => {
  it('flips aria-expanded on each click, and controls the description', async () => {
    const sidebar = await renderWith(SETTINGS);
    const button = toggle(sidebar);
    assertEqual(button.getAttribute('type'), 'button');
    assertEqual(button.getAttribute('aria-controls'), description(sidebar).id);
    assert(description(sidebar).id, 'the description has an id to point at');
    assertEqual(button.getAttribute('aria-expanded'), 'false');
    button.click();
    assertEqual(button.getAttribute('aria-expanded'), 'true');
    button.click();
    assertEqual(button.getAttribute('aria-expanded'), 'false');
  });

  it('is left out, with the description, when there is no description', async () => {
    for (const theme_desc of ['', '  \n ']) {
      const sidebar = await renderWith({ ...SETTINGS, theme_desc });
      assertEqual(toggle(sidebar), null);
      assertEqual(description(sidebar), null);
      assertEqual(titleText(sidebar), 'Medieval Mayhem');
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 2. Layout, with the real stylesheet                                       */
/* ------------------------------------------------------------------------- */

describe('sidebar: layout', () => {
  it('on a phone: a banner with the date and title, and the description behind the toggle', async () => {
    const sidebar = await renderWith(SETTINGS);
    await atWidth(PHONE_WIDTH_PX, sidebar, () => {
      assert(isVisible(sidebar.querySelector('.sidebar-date')), 'date');
      assert(isVisible(sidebar.querySelector('.sidebar-title')), 'title');
      assert(isVisible(toggle(sidebar)), 'toggle');
      assert(!isVisible(description(sidebar)), 'description closed to start with');
      toggle(sidebar).click();
      assert(isVisible(description(sidebar)), 'open after a click');
      toggle(sidebar).click();
      assert(!isVisible(description(sidebar)), 'closed again');
    });
  });

  it('on a desktop: everything shows and there is no toggle, even if it was closed on a narrow screen', async () => {
    const sidebar = await renderWith(SETTINGS);
    await atWidth(DESKTOP_WIDTH_PX, sidebar, () => {
      assert(!isVisible(toggle(sidebar)), 'no toggle');
      assert(isVisible(description(sidebar)), 'the description always shows');
    });
  });

  it('keeps the line breaks in the description', async () => {
    const sidebar = await renderWith({ ...SETTINGS, theme_desc: 'One.\nTwo.\nThree.' });
    const single = await renderWith({ ...SETTINGS, theme_desc: 'One. Two. Three.' });
    const heightOf = async (element) => {
      let height;
      await atWidth(DESKTOP_WIDTH_PX, element, () => {
        height = description(element).getBoundingClientRect().height;
      });
      return height;
    };
    const oneLine = await heightOf(single);
    const threeLines = await heightOf(sidebar);
    assert(oneLine > 0 && Math.abs(threeLines - 3 * oneLine) < 1, `3 lines should be 3 × ${oneLine}px tall, got ${threeLines}px`);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. In the app                                                             */
/* ------------------------------------------------------------------------- */

describe('sidebar: in the app', () => {
  it('is on every member page, admin included, and is fetched once per page load', async () => {
    const client = createFakeClient();
    client.auth = {
      getSession: async () => ({ data: { session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000013' } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    };
    const listeners = {};
    const location = { hash: '#/', pathname: '/public/', search: '', href: 'https://bgo.example/public/#/' };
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
        profile: { id: '5d1c2b3a-2222-4c3d-8e9f-000000000013', name: 'Robin', role: ROLE.ADMIN },
      }),
    });
    try {
      await settle();
      for (const hash of ['#/', '#/rules', '#/profile', '#/admin']) {
        location.hash = hash;
        listeners.hashchange();
        const sidebars = appRoot.querySelectorAll('aside.sidebar');
        assertEqual(sidebars.length, 1, hash);
        assertEqual(dateText(sidebars[0]), 'Saturday, February 15, 2025', hash);
      }
      assertEqual(client.queries.filter(([from]) => from === 'from event_settings').length, 1, 'one fetch');
    } finally {
      app.stop();
    }
  });
});
