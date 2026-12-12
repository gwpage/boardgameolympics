/**
 * tests/js/test_033_blocked_token.js: the message for a sign-in token that
 * goes missing (ISSUE-033, ADR-026).
 *
 * Some ad blockers (AdGuard's "Block third-party Authorization header") strip
 * the sign-in token from requests to another site. The visitor is signed in,
 * but the database sees them as signed out. PostgREST then answers the
 * membership check, claim_membership, with HTTP 401 and code 42501 (a refused
 * signed-in caller gets 403 instead). Without this issue the visitor saw
 * "Can't reach Board Game Olympics", and Try again never helped.
 *
 * Covers:
 *  1. router.js: the new account state and view, on every route.
 *  2. app.js's loadMembership and loadAccount: 401 + 42501 for a visitor
 *     with a session gives TOKEN_BLOCKED; a 403 + 42501, another 401, a
 *     network failure and a signed-out visitor don't.
 *  3. startApp end to end, with a fake client and window: the message names
 *     the address to allow, offers Try again, and keeps the invite token.
 *
 * Nothing touches the network.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { ACCOUNT, VIEW, navLinks, parseRoute, resolveView } from '../../public/js/router.js';
import { SITE_NAME, loadAccount, loadMembership, startApp } from '../../public/js/app.js';

const SITE_URL = 'https://boardgameolympics.example/';
const SITE_HOST = 'boardgameolympics.example';
const DEV_HOST = 'abcdefghijklmnopqrst.supabase.co';
const INVITE_TOKEN = 'b2'.repeat(32);

const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;

/** PostgREST's error for a function the caller's role may not run. */
const PERMISSION_DENIED = Object.freeze({
  code: '42501',
  message: 'permission denied for function claim_membership',
  details: null,
  hint: null,
});

/** supabase-js's answers to the membership check, as { data, error, status }. */
const ANSWERS = Object.freeze({
  tokenMissing: { data: null, error: PERMISSION_DENIED, status: HTTP_UNAUTHORIZED },
  refused: { data: null, error: PERMISSION_DENIED, status: HTTP_FORBIDDEN },
  expiredToken: { data: null, error: { code: 'PGRST303', message: 'JWT expired', details: null, hint: null }, status: HTTP_UNAUTHORIZED },
  offline: { data: null, error: { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' }, status: 0 },
  notInvited: { data: { outcome: 'not_invited', id: null, name: null, role: null, registered: null }, error: null, status: 200 },
});

const SESSION = Object.freeze({ access_token: 'access-token', refresh_token: 'refresh-token', user: { id: 'auth-user-033', email: 'guest@example.com' } });

/** Every route a visitor might be on. */
const HASHES = ['', '#/', '#/rules', '#/profile', '#/admin', '#/admin/users', '#/nope'];

/**
 * Just enough of supabase-js for app.js: auth.getSession, auth.signOut,
 * auth.onAuthStateChange, and rpc(name, args).single(). `answers` answer the
 * claim_membership calls in order; the last one repeats.
 */
function createFakeClient({ session = SESSION, answers = [ANSWERS.tokenMissing] } = {}) {
  const calls = [];
  const queue = [...answers];
  return {
    calls,
    auth: {
      async getSession() {
        calls.push('getSession');
        return { data: { session }, error: null };
      },
      async signOut() {
        calls.push('signOut');
        return { error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
    rpc(name, args) {
      calls.push(`rpc:${name}`);
      const answer = queue.length > 1 ? queue.shift() : queue[0];
      const result = Promise.resolve(answer);
      return { single: () => result, maybeSingle: () => result, then: (resolve, reject) => result.then(resolve, reject), args };
    },
  };
}

/** A stand-in for window: location, history.replaceState, and add/removeEventListener. */
function createFakeWindow(url = SITE_URL) {
  let current = new URL(url);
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
    addEventListener() {},
    removeEventListener() {},
  };
}

/** The header and #app as index.html has them, attached so focus can move. */
function createShell() {
  const container = document.createElement('div');
  const nav = document.createElement('nav');
  nav.hidden = true;
  const logoutButton = document.createElement('button');
  logoutButton.type = 'button';
  logoutButton.hidden = true;
  const appRoot = document.createElement('main');
  container.append(nav, logoutButton, appRoot);
  document.body.append(container);
  return { nav, logoutButton, appRoot, remove: () => container.remove() };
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

/** Starts the app against fakes, runs `check`, and always cleans up. */
async function withApp({ client, url = SITE_URL, apiHost = SITE_HOST }, check) {
  const shell = createShell();
  const win = createFakeWindow(url);
  const doc = { title: 'before' };
  let app = null;
  try {
    await captureConsole('warn', async () => {
      app = await startApp({ client, appRoot: shell.appRoot, nav: shell.nav, logoutButton: shell.logoutButton, win, doc, storage: null, apiHost });
    });
    await check({ shell, win, doc, app });
  } finally {
    app?.stop();
    shell.remove();
  }
}

/* ------------------------------------------------------------------------- */
/* 1. router.js                                                              */
/* ------------------------------------------------------------------------- */

describe('blocked token: the account state and view', () => {
  it('TOKEN_BLOCKED is an account state with a view of its own', () => {
    assertEqual(ACCOUNT.TOKEN_BLOCKED, 'token_blocked');
    assertEqual(VIEW.TOKEN_BLOCKED, 'token_blocked');
  });

  it('shows on every route, leaves known routes alone, and gives no nav links', () => {
    const account = { state: ACCOUNT.TOKEN_BLOCKED, session: SESSION };
    for (const hash of HASHES) {
      const route = parseRoute(hash);
      const { view, hash: correction } = resolveView(route, account);
      assertEqual(view, VIEW.TOKEN_BLOCKED, hash);
      assertEqual(correction, route.known ? null : '#/', `${hash}: corrected only if unknown`);
      assertEqual(navLinks(route, account), [], hash);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 2. loadMembership and loadAccount                                         */
/* ------------------------------------------------------------------------- */

describe('blocked token: telling it apart', () => {
  it('loadMembership: 401 + 42501 → TOKEN_BLOCKED, with a console warning that says why', async () => {
    const client = createFakeClient();
    let membership;
    const warnings = await captureConsole('warn', async () => {
      membership = await loadMembership(client, SESSION);
    });
    assertEqual(membership, { state: ACCOUNT.TOKEN_BLOCKED, profile: null });
    assertEqual(warnings.length, 1);
    const text = warnings[0].map(String).join(' ');
    assert(/Authorization/.test(text) && /ad blocker/i.test(text), `the warning explains: ${text}`);
  });

  it('loadAccount: a session whose membership check is answered 401 + 42501 → TOKEN_BLOCKED, session kept', async () => {
    let account;
    await captureConsole('warn', async () => {
      account = await loadAccount(createFakeClient());
    });
    assertEqual(account.state, ACCOUNT.TOKEN_BLOCKED);
    assert(account.session === SESSION, 'still signed in, so Log out stays available');
    assertEqual(account.profile, null);
  });

  it("a 403 + 42501 (a signed-in caller refused), another 401 and a network failure → still \"Can't reach…\"", async () => {
    for (const answer of [ANSWERS.refused, ANSWERS.expiredToken, ANSWERS.offline]) {
      let account;
      await captureConsole('error', async () => {
        account = await loadAccount(createFakeClient({ answers: [answer] }));
      });
      assertEqual(account.state, ACCOUNT.UNAVAILABLE, `HTTP ${answer.status} ${answer.error.code}`);
    }
  });

  it('a 401 + 42501 thrown by a membership loader is no different from any other failure', async () => {
    // Only loadMembership reads the status. A custom loader that throws gets "Can't reach…".
    let account;
    await captureConsole('error', async () => {
      account = await loadAccount(createFakeClient(), {
        loadMembership: async () => {
          throw PERMISSION_DENIED;
        },
      });
    });
    assertEqual(account.state, ACCOUNT.UNAVAILABLE);
  });

  it('a signed-out visitor is signed out, and the database is never asked', async () => {
    const client = createFakeClient({ session: null });
    assertEqual(await loadAccount(client), { state: ACCOUNT.SIGNED_OUT, session: null });
    assertEqual(client.calls, ['getSession']);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The message                                                            */
/* ------------------------------------------------------------------------- */

describe('blocked token: the message', () => {
  it('says something on this device is blocking the site, names the address to allow, and offers Try again', async () => {
    await withApp({ client: createFakeClient() }, async ({ shell, doc }) => {
      const view = shell.appRoot.querySelector('[data-view]');
      assertEqual(view?.dataset.view, VIEW.TOKEN_BLOCKED);
      assertEqual(view.getAttribute('role'), 'alert', 'announced to screen readers, like "Can\'t reach…"');
      assert(view.classList.contains('app-message'), "uses the same card as the other messages");
      const heading = view.querySelector('h1');
      assert(heading && /blocking/i.test(heading.textContent), `heading: ${heading?.textContent}`);
      const text = view.textContent;
      assert(/on this device/i.test(text), 'it is something on this device');
      assert(/ad blocker/i.test(text), 'probably an ad blocker');
      assert(/Authorization header/.test(text), "names the option to turn off");
      assertEqual(view.querySelector('strong')?.textContent, SITE_HOST, 'names the address to allow: the site itself in production');
      const button = view.querySelector('button');
      assertEqual(button?.textContent, 'Try again');
      assert(!/can't reach/i.test(text), 'not the "Can\'t reach" message');
      assertEqual(doc.title, `Sign-in blocked · ${SITE_NAME}`);
    });
  });

  it("keeps the header's Log out (they're signed in) and shows no nav", async () => {
    await withApp({ client: createFakeClient() }, async ({ shell }) => {
      assertEqual(shell.logoutButton.hidden, false);
      assertEqual(shell.nav.hidden, true);
    });
  });

  it("on dev, the address to allow is the Supabase project's", async () => {
    await withApp({ client: createFakeClient(), apiHost: DEV_HOST }, async ({ shell }) => {
      assertEqual(shell.appRoot.querySelector('strong')?.textContent, DEV_HOST);
    });
  });

  it('without a known address, it says "this site\'s address" and never shows null', async () => {
    await withApp({ client: createFakeClient(), apiHost: null }, async ({ shell }) => {
      const text = shell.appRoot.textContent;
      assert(!/null|undefined/.test(text), text);
      assert(/this site's address/.test(text), text);
    });
  });

  it('the address goes in as text, never as HTML', async () => {
    await withApp({ client: createFakeClient(), apiHost: '<img src=x onerror="window.__xss033 = 1">' }, async ({ shell }) => {
      assertEqual(shell.appRoot.querySelector('img'), null);
      assertEqual(window.__xss033, undefined);
    });
  });

  it('Try again asks again: once the blocker lets the token through, the right view shows', async () => {
    const client = createFakeClient({ answers: [ANSWERS.tokenMissing, ANSWERS.notInvited] });
    await withApp({ client }, async ({ shell }) => {
      assertEqual(shell.appRoot.querySelector('[data-view]').dataset.view, VIEW.TOKEN_BLOCKED);
      shell.appRoot.querySelector('button').click();
      await settle();
      await settle();
      assertEqual(shell.appRoot.querySelector('[data-view]').dataset.view, VIEW.NOT_INVITED);
      assertEqual(client.calls.filter((call) => call === 'rpc:claim_membership').length, 2);
    });
  });

  it('keeps the invite token in the address bar, for the Try again that works', async () => {
    await withApp({ client: createFakeClient(), url: `${SITE_URL}?invite=${INVITE_TOKEN}` }, async ({ win, shell }) => {
      assertEqual(shell.appRoot.querySelector('[data-view]').dataset.view, VIEW.TOKEN_BLOCKED);
      assertEqual(new URLSearchParams(win.location.search).get('invite'), INVITE_TOKEN);
    });
  });

  it('a 403 still shows "Can\'t reach…", not this message', async () => {
    await captureConsole('error', async () => {
      await withApp({ client: createFakeClient({ answers: [ANSWERS.refused] }) }, async ({ shell }) => {
        assertEqual(shell.appRoot.querySelector('[data-view]').dataset.view, VIEW.UNAVAILABLE);
      });
    });
  });
});
