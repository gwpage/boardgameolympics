/**
 * tests/js/test_020_admin_shell.js: the admin panel's shell (ISSUE-020).
 *
 * Covers:
 *  1. public/js/admin.js: the six panels, which one an address opens, and
 *     the page it draws (the heading, the links to the panels, exactly one
 *     panel, an unknown panel, a panel that fails to draw).
 *  2. The page in the app: an admin on #/admin/<panel>, and switching panels
 *     by following a panel's link.
 *
 * Already covered by tests/js/test_009_router.js, so not repeated here:
 *  - the Admin link in the header shows only for the admin (navLinks, renderNav);
 *  - a member who isn't the admin, on #/admin or #/admin/<panel>, is sent to
 *    #/ and the admin view is never drawn.
 *
 * The panels' own content (invitations, users, …) belongs to ISSUE-021 to
 * ISSUE-028. These tests don't depend on it: a panel that's still a
 * placeholder only has to say which issue builds it, and the tests that look
 * inside a panel bring their own.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  ADMIN_MESSAGE,
  ADMIN_NAV_LABEL,
  ADMIN_PANELS,
  DEFAULT_ADMIN_PANEL,
  adminPanelHash,
  renderAdmin,
  selectAdminPanel,
} from '../../public/js/admin.js';
import { SITE_NAME, startApp } from '../../public/js/app.js';
import { ACCOUNT, PAGE, ROLE, VIEW, parseRoute } from '../../public/js/router.js';

const SITE_URL = 'https://bgo.example/public/';

/** The panels SPEC § Admin Panel and ISSUE-020 list, in order. */
const EXPECTED_LABELS = ['Invitations', 'Users', 'Flags', 'Theme', 'Emails', 'Messages', 'New Year'];
const EXPECTED_KEYS = ['invitations', 'users', 'flags', 'theme', 'emails', 'messages', 'new-year'];

const ADMIN_PROFILE = Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000020', name: 'Robin', role: ROLE.ADMIN });
const ADMIN_SESSION = Object.freeze({ user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000020', email: 'robin@example.com' } });
const ADMIN_ACCOUNT = Object.freeze({ state: ACCOUNT.MEMBER, session: ADMIN_SESSION, profile: ADMIN_PROFILE });

/**
 * A Supabase client that answers every query with "no row". The placeholder
 * panels make no calls; the sidebar around member pages does.
 */
function createQuietClient() {
  const builder = new Proxy(
    {},
    {
      get: (target, property) =>
        property === 'then' ? undefined : property === 'maybeSingle' ? () => Promise.resolve({ data: null, error: null }) : () => builder,
    }
  );
  return {
    auth: {
      getSession: () => Promise.resolve({ data: { session: ADMIN_SESSION }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: () => builder,
    rpc: () => builder,
  };
}

/** The view context app.js would pass for an admin on #/admin/<subpath…>. */
function adminContext(subpath, overrides = {}) {
  return {
    doc: document,
    client: createQuietClient(),
    account: ADMIN_ACCOUNT,
    route: { page: PAGE.ADMIN, subpath, known: true },
    retry() {},
    onLeave() {},
    logOut() {},
    ...overrides,
  };
}

function navLinksOf(view) {
  const nav = view.querySelector(`nav[aria-label="${ADMIN_NAV_LABEL}"]`);
  return nav ? [...nav.querySelectorAll('a')] : [];
}

function currentPanelLinks(view) {
  return navLinksOf(view)
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent);
}

/** Replaces console.error for one call of `run`, and returns what it was called with. */
function capturingConsoleError(run) {
  const calls = [];
  const original = console.error;
  console.error = (...args) => {
    calls.push(args);
  };
  try {
    run();
  } finally {
    console.error = original;
  }
  return calls;
}

describe('admin: the panels', () => {
  it('are the seven the spec lists, in order', () => {
    assertEqual(
      ADMIN_PANELS.map((panel) => panel.label),
      EXPECTED_LABELS
    );
    assertEqual(
      ADMIN_PANELS.map((panel) => panel.key),
      EXPECTED_KEYS
    );
  });

  it("each panel's address is a route the router sends to the admin page, carrying the panel's key", () => {
    for (const { key } of ADMIN_PANELS) {
      assertEqual(adminPanelHash(key), `#/admin/${key}`);
      assertEqual(parseRoute(adminPanelHash(key)), { page: PAGE.ADMIN, subpath: [key], known: true });
    }
  });

  it('the admin page opens on Invitations', () => {
    assertEqual(DEFAULT_ADMIN_PANEL, 'invitations');
    assertEqual(ADMIN_PANELS[0].key, DEFAULT_ADMIN_PANEL);
  });

  it("can't be changed at run time", () => {
    assert(Object.isFrozen(ADMIN_PANELS), 'the list is frozen');
    assert(
      ADMIN_PANELS.every((panel) => Object.isFrozen(panel)),
      'each panel is frozen'
    );
  });
});

describe('admin: choosing the panel from the address', () => {
  it('#/admin, with no panel named, opens the first panel', () => {
    const { panel, rest } = selectAdminPanel([]);
    assertEqual(panel?.key, DEFAULT_ADMIN_PANEL);
    assertEqual(rest, []);
  });

  it("a panel's key opens that panel, and anything after it is passed on to the panel", () => {
    assertEqual(selectAdminPanel(['users']).panel?.key, 'users');
    assertEqual(selectAdminPanel(['new-year']).panel?.key, 'new-year');
    const { panel, rest } = selectAdminPanel(['users', '42', 'edit']);
    assertEqual(panel?.key, 'users');
    assertEqual(rest, ['42', 'edit']);
  });

  it('keys match exactly; anything else is an unknown panel', () => {
    for (const subpath of [['Users'], ['bogus'], ['new_year'], ['invitation'], ['constructor'], ['__proto__']]) {
      assertEqual(selectAdminPanel(subpath).panel, null, `${JSON.stringify(subpath)} is unknown`);
    }
  });
});

describe('admin: the page', () => {
  it('is the admin view, with one heading, "Admin", that the app can move focus to', () => {
    const view = renderAdmin(adminContext([]));
    assertEqual(view.dataset.view, VIEW.ADMIN);
    const headings = view.querySelectorAll('h1');
    assertEqual(headings.length, 1);
    assertEqual(headings[0].textContent, 'Admin');
    assertEqual(headings[0].getAttribute('tabindex'), '-1');
  });

  it("links to every panel's address, in order, in a labelled nav", () => {
    const links = navLinksOf(renderAdmin(adminContext([])));
    assertEqual(
      links.map((link) => link.textContent),
      EXPECTED_LABELS
    );
    assertEqual(
      links.map((link) => link.getAttribute('href')),
      EXPECTED_KEYS.map((key) => `#/admin/${key}`)
    );
  });

  it("for each panel's address, shows exactly that panel, headed with its name, and marks only its link", () => {
    for (const { key, label } of ADMIN_PANELS) {
      const view = renderAdmin(adminContext([key]));
      const panels = view.querySelectorAll('.admin-panel');
      assertEqual(panels.length, 1, `#/admin/${key} shows one panel`);
      assertEqual(panels[0].dataset.adminPanel, key);
      assertEqual(panels[0].querySelector('h2')?.textContent, label);
      // The panel is a region named by its heading, so screen readers can jump to it.
      assertEqual(panels[0].getAttribute('aria-labelledby'), panels[0].querySelector('h2')?.id);
      assertEqual(currentPanelLinks(view), [label]);
    }
  });

  it('#/admin shows the first panel and marks its link', () => {
    const view = renderAdmin(adminContext([]));
    assertEqual(
      [...view.querySelectorAll('.admin-panel')].map((panel) => panel.dataset.adminPanel),
      [DEFAULT_ADMIN_PANEL]
    );
    assertEqual(currentPanelLinks(view), ['Invitations']);
  });

  it('a panel still waiting for its issue says which issue builds it', () => {
    for (const { key } of ADMIN_PANELS) {
      const marker = renderAdmin(adminContext([key])).querySelector('.admin-panel .placeholder');
      if (marker) {
        assert(/^\[Placeholder: .+, built in ISSUE-\d{3}/.test(marker.textContent), `${key}: ${marker.textContent}`);
      }
    }
  });

  it("an unknown panel says so, marks no link, and doesn't repeat what was in the address", () => {
    // Harmless markup on purpose. A script payload (<img onerror=alert…>)
    // would block the test page if the name were ever parsed as HTML, so the
    // run would hang instead of this test failing (ISSUE-038). Parsed, this
    // markup still makes an element and adds its text, which the last two
    // checks catch.
    const view = renderAdmin(adminContext(['<b data-from-address>sneaky</b>']));
    const panels = view.querySelectorAll('.admin-panel');
    assertEqual(panels.length, 1);
    assertEqual(panels[0].dataset.adminPanel, undefined);
    assertEqual(panels[0].querySelector('h2')?.textContent, ADMIN_MESSAGE.UNKNOWN_PANEL_HEADING);
    assert(panels[0].textContent.includes(ADMIN_MESSAGE.UNKNOWN_PANEL), 'explains, and points to the links');
    assertEqual(currentPanelLinks(view), []);
    assertEqual(navLinksOf(view).length, ADMIN_PANELS.length);
    assert(!view.textContent.includes('sneaky'), "the address's text isn't shown, as text or as markup");
    assertEqual(view.querySelector('[data-from-address]'), null, 'no element was made from the address');
  });

  it('draws only the open panel, giving it the view context and the rest of the address', () => {
    const calls = [];
    const panel = (key) =>
      Object.freeze({
        key,
        label: `Panel ${key}`,
        render(context) {
          calls.push({ key, context });
          return context.doc.createElement('form');
        },
      });
    const context = adminContext(['second', 'x', 'y']);
    const view = renderAdmin(context, { panels: [panel('first'), panel('second'), panel('third')] });

    assertEqual(
      calls.map((call) => call.key),
      ['second']
    );
    const given = calls[0].context;
    for (const name of ['doc', 'client', 'account', 'retry', 'onLeave', 'logOut']) {
      assertEqual(given[name], context[name], `passes ${name} on`);
    }
    assertEqual(given.subpath, ['x', 'y']);
    const shown = view.querySelector('.admin-panel');
    assertEqual(shown.dataset.adminPanel, 'second');
    assert(shown.querySelector('form'), "the panel's own content is inside it");
    assertEqual(currentPanelLinks(view), ['Panel second']);
  });

  it('a panel that fails to draw shows a message and logs the error, and the links to the others still show', () => {
    const failure = new Error('panel bug');
    const broken = Object.freeze({
      key: 'broken',
      label: 'Broken',
      render() {
        throw failure;
      },
    });
    const other = Object.freeze({ key: 'other', label: 'Other', render: ({ doc }) => doc.createElement('p') });
    let view = null;
    const logged = capturingConsoleError(() => {
      view = renderAdmin(adminContext(['broken']), { panels: [broken, other] });
    });

    const shown = view.querySelector('.admin-panel');
    assertEqual(shown.dataset.adminPanel, 'broken');
    assertEqual(shown.querySelector('h2')?.textContent, 'Broken');
    assert(shown.textContent.includes(ADMIN_MESSAGE.PANEL_FAILED), 'says the panel failed');
    assertEqual(
      navLinksOf(view).map((link) => link.textContent),
      ['Broken', 'Other']
    );
    assertEqual(logged.length, 1, 'logged once');
    assert(logged[0].includes(failure), 'with the error');
  });
});

/* ------------------------------------------------------------------------- */
/* In the app                                                                */
/* ------------------------------------------------------------------------- */

/**
 * A stand-in for `window`, like test_009's: replaceState changes the URL
 * without a hashchange; navigate(hash) changes it and fires hashchange, as
 * following a link does.
 */
function createFakeWindow(url) {
  let current = new URL(url);
  const listeners = new Map();
  return {
    location: {
      get hash() {
        return current.hash;
      },
      get pathname() {
        return current.pathname;
      },
      get search() {
        return current.search;
      },
      get href() {
        return current.href;
      },
    },
    history: {
      state: null,
      replaceState(state, unused, next) {
        current = new URL(next, current);
      },
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    navigate(hash) {
      current = new URL(hash, current);
      for (const listener of [...(listeners.get('hashchange') ?? [])]) {
        listener(new Event('hashchange'));
      }
    },
  };
}

/**
 * Starts the app for the admin at `hash`, with the header and #app attached
 * to the test page (so focus can move). Always call cleanup() in a finally.
 */
async function launchAsAdmin(hash) {
  const container = document.createElement('div');
  const nav = document.createElement('nav');
  const logoutButton = document.createElement('button');
  const appRoot = document.createElement('main');
  container.append(nav, logoutButton, appRoot);
  document.body.append(container);
  const win = createFakeWindow(`${SITE_URL}${hash}`);
  const doc = { title: '' };
  let app = null;
  try {
    app = await startApp({
      client: createQuietClient(),
      appRoot,
      nav,
      logoutButton,
      win,
      doc,
      storage: null, // storage: null keeps the test page's own localStorage out of it (the invite token store, ISSUE-012).
      loadMembership: async () => ({ state: ACCOUNT.MEMBER, profile: ADMIN_PROFILE }),
    });
  } catch (error) {
    container.remove();
    throw error;
  }
  return {
    container,
    nav,
    appRoot,
    win,
    doc,
    cleanup() {
      app.stop();
      container.remove();
    },
  };
}

function shownPanels(appRoot) {
  return [...appRoot.querySelectorAll('.admin-panel')].map((panel) => panel.dataset.adminPanel);
}

describe('admin: in the app', () => {
  it('an admin on #/admin/users gets the Users panel, in the member layout, with Admin marked in the header', async () => {
    const run = await launchAsAdmin('#/admin/users');
    try {
      const views = run.appRoot.querySelectorAll('[data-view]');
      assertEqual(
        [...views].map((view) => view.dataset.view),
        [VIEW.ADMIN]
      );
      assertEqual(shownPanels(run.appRoot), ['users']);
      assert(run.appRoot.querySelector('aside'), 'beside the sidebar');
      assertEqual(
        [...run.nav.querySelectorAll('a[aria-current="page"]')].map((link) => link.textContent),
        ['Admin']
      );
      assertEqual(run.doc.title, `Admin · ${SITE_NAME}`);
      assertEqual(run.win.location.hash, '#/admin/users', 'the address is left alone');
    } finally {
      run.cleanup();
    }
  });

  it("switching panels: a panel's link goes to its address, which then shows exactly that panel", async () => {
    const run = await launchAsAdmin('#/admin');
    // Stands in for the browser following the link: notes where it goes, and
    // stops the test page itself from navigating.
    let followed = null;
    const followLink = (event) => {
      const link = event.target.closest('a');
      if (link && !event.defaultPrevented) {
        followed = link.getAttribute('href');
      }
      event.preventDefault();
    };
    run.container.addEventListener('click', followLink);
    try {
      assertEqual(shownPanels(run.appRoot), [DEFAULT_ADMIN_PANEL]);
      const themeLink = navLinksOf(run.appRoot).find((link) => link.textContent === 'Theme');
      themeLink.click();
      assertEqual(followed, '#/admin/theme', 'the link goes to the Theme address');

      run.win.navigate(followed);
      assertEqual(run.win.location.hash, '#/admin/theme');
      assertEqual(shownPanels(run.appRoot), ['theme']);
      assertEqual(currentPanelLinks(run.appRoot), ['Theme']);
      assertEqual(document.activeElement?.textContent, 'Admin', "focus moves to the page's heading, as for any navigation");

      run.win.navigate('#/admin/new-year');
      assertEqual(shownPanels(run.appRoot), ['new-year']);
      assertEqual(currentPanelLinks(run.appRoot), ['New Year']);
    } finally {
      run.container.removeEventListener('click', followLink);
      run.cleanup();
    }
  });

  it('an unknown panel in the address shows the not-found panel and leaves the address alone', async () => {
    const run = await launchAsAdmin('#/admin/settings');
    try {
      assertEqual(run.appRoot.querySelectorAll('.admin-panel').length, 1);
      assertEqual(run.appRoot.querySelector('.admin-panel h2')?.textContent, ADMIN_MESSAGE.UNKNOWN_PANEL_HEADING);
      assertEqual(run.win.location.hash, '#/admin/settings');
    } finally {
      run.cleanup();
    }
  });
});
