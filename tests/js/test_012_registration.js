/**
 * tests/js/test_012_registration.js: joining with an invitation (ISSUE-012, ADR-031).
 *
 * Covers:
 *  1. The invite token: isInviteToken (auth.js), and keeping a token through
 *     sign-in (registration.js): saved from ?invite=, recalled when sign-in
 *     comes back without it, dropped after a day, and forgotten once a claim
 *     succeeds.
 *  2. app.js's loadMembership, now the claim_membership call: what it sends,
 *     and which account state each answer becomes.
 *  3. validateRegistration: the form's rules, the same as the database's.
 *  4. The registration form: prefilled name, field errors, saving through
 *     complete_registration, and what happens when saving fails.
 *  5. Through startApp: the token reaching the claim, the address bar and
 *     storage cleared afterwards, the not-invited view's Log out, the landing
 *     page opening its login options for an invited visitor, and a new guest
 *     going from the form to the dashboard.
 *
 * Nothing touches the network, the test page's URL or its localStorage: the
 * Supabase client, the window and the storage are fakes. The database side is
 * tests/db/test_012_claim_membership.sql.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { isInviteToken, parseInviteToken } from '../../public/js/auth.js';
import {
  INVITE_TOKEN_MAX_AGE_MS,
  INVITE_TOKEN_STORAGE_KEY,
  REGISTRATION_MESSAGE,
  forgetInviteToken,
  recallInviteToken,
  rememberInviteToken,
  renderRegistration,
  validateRegistration,
} from '../../public/js/registration.js';
import { loadMembership, startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE, VIEW } from '../../public/js/router.js';

/** Well-formed invite tokens: 64 lowercase hex characters (ADR-009). */
const TOKEN = '0123456789abcdef'.repeat(4);
const OTHER_TOKEN = 'fedcba9876543210'.repeat(4);

/** Where the fake window starts: the site served locally at /public/, as in development. */
const SITE_URL = 'https://bgo.example/public/';

/** A fixed "now" for the token's age. */
const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

const AUTH_USER = Object.freeze({ id: '0b6f3c1e-1111-4a3b-9c1d-000000000012', email: 'casey@example.com' });
const PROFILE = Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000012', name: 'Casey Jones', role: ROLE.USER });

/** claim_membership's answers, as PostgREST returns its one row. */
const CLAIM = Object.freeze({
  created: { outcome: 'created', ...PROFILE, registered: false },
  linked: { outcome: 'linked', ...PROFILE, registered: true },
  existing: { outcome: 'existing', ...PROFILE, registered: true },
  existingUnregistered: { outcome: 'existing', ...PROFILE, registered: false },
  notInvited: { outcome: 'not_invited', id: null, name: null, role: null, registered: null },
  deactivated: { outcome: 'deactivated', id: null, name: null, role: null, registered: null },
});

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

function sessionFor(user = AUTH_USER) {
  return { access_token: 'access-token', refresh_token: 'refresh-token', user: { ...user } };
}

/** A Storage stand-in backed by a Map. `failing` makes every call throw, like blocked site data. */
function createMemoryStorage({ failing = false } = {}) {
  const items = new Map();
  const guard = () => {
    if (failing) {
      throw new DOMException('The operation is insecure.', 'SecurityError');
    }
  };
  return {
    items,
    getItem(key) {
      guard();
      return items.has(key) ? items.get(key) : null;
    },
    setItem(key, value) {
      guard();
      items.set(key, String(value));
    },
    removeItem(key) {
      guard();
      items.delete(key);
    },
  };
}

/** A storage holding a saved token, as rememberInviteToken leaves it. */
function storageWith(token, savedAt = NOW) {
  const storage = createMemoryStorage();
  storage.setItem(INVITE_TOKEN_STORAGE_KEY, JSON.stringify({ token, savedAt }));
  return storage;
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

/**
 * A stand-in for the supabase-js client, with what app.js and the views use.
 * `claims` are claim_membership's answers in order; the last one repeats.
 * `register` answers complete_registration: a result, or a function giving one.
 * `calls` records every auth and rpc call in order.
 */
function createFakeClient({ session = null, claims = [{ data: CLAIM.existing, error: null }], register = { data: null, error: null } } = {}) {
  let currentSession = session;
  const listeners = new Set();
  const calls = [];
  const claimAnswers = [...claims];

  const answerRpc = (name) => {
    if (name === 'claim_membership') {
      return claimAnswers.length > 1 ? claimAnswers.shift() : claimAnswers[0];
    }
    if (name === 'complete_registration') {
      return typeof register === 'function' ? register() : register;
    }
    if (name === 'get_public_event_info') {
      return { data: null, error: null }; // The landing page's date: no event yet.
    }
    throw new Error(`fake client: unexpected rpc ${name}`);
  };

  return {
    calls,
    auth: {
      async getSession() {
        calls.push(['getSession']);
        return { data: { session: currentSession }, error: null };
      },
      async signOut(options) {
        calls.push(['signOut', options]);
        currentSession = null;
        for (const listener of [...listeners]) {
          listener('SIGNED_OUT', null);
        }
        return { error: null };
      },
      onAuthStateChange(callback) {
        listeners.add(callback);
        return { data: { subscription: { unsubscribe: () => listeners.delete(callback) } } };
      },
    },
    // Like supabase-js, rpc() returns a builder that can be awaited or narrowed with single().
    rpc(name, args) {
      calls.push(['rpc', name, args]);
      const result = () => Promise.resolve().then(() => answerRpc(name));
      return {
        then: (resolve, reject) => result().then(resolve, reject),
        single: () => result(),
        maybeSingle: () => result(),
      };
    },
    // The dashboard's sidebar and activity feed: nothing to show yet.
    from() {
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: () => builder,
        or: () => builder,
        maybeSingle: () => Promise.resolve({ data: null, error: null }),
        then: (resolve, reject) => Promise.resolve({ data: [], error: null }).then(resolve, reject),
      };
      return builder;
    },
  };
}

function rpcCalls(client, name) {
  return client.calls.filter((call) => call[0] === 'rpc' && call[1] === name);
}

/** A stand-in for `window`: location, history.replaceState and add/removeEventListener. */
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
  };
}

/**
 * Starts the app against fakes, with the header and #app attached to the test
 * page (so focus and form submission work). Always call `cleanup()`.
 */
async function launch({ client, url = SITE_URL, storage = createMemoryStorage() }) {
  const container = document.createElement('div');
  const nav = document.createElement('nav');
  nav.hidden = true;
  const logoutButton = document.createElement('button');
  logoutButton.type = 'button';
  logoutButton.hidden = true;
  const appRoot = document.createElement('main');
  container.append(nav, logoutButton, appRoot);
  document.body.append(container);
  const win = createFakeWindow(url);
  let app = null;
  const cleanup = () => {
    app?.stop();
    container.remove();
  };
  try {
    app = await startApp({ client, appRoot, nav, logoutButton, win, doc: { title: '' }, storage });
    await settle();
  } catch (error) {
    cleanup();
    throw error;
  }
  return { app, win, appRoot, storage, cleanup };
}

/** The view showing in #app: the data-view of the page, not the layout around it. */
function currentView(appRoot) {
  const views = appRoot.querySelectorAll('[data-view]');
  return views.length === 1 ? views[0].dataset.view : `(${views.length} views)`;
}

/** Puts `element` on the test page while `fn` runs, so focus and form submission behave as in the browser. */
async function attached(element, fn) {
  document.body.append(element);
  try {
    await fn();
  } finally {
    element.remove();
  }
}

/** The registration form's parts. */
function formParts(root) {
  return {
    form: root.querySelector('form'),
    name: root.querySelector('input[name="name"]'),
    attending: root.querySelector('input[name="rsvp"][value="attending"]'),
    notAttending: root.querySelector('input[name="rsvp"][value="not_attending"]'),
    country: root.querySelector('input[name="country"]'),
    submit: root.querySelector('button[type="submit"]'),
    feedback: root.querySelector('.registration-feedback'),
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

function submit(form) {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/** The view context the registration form gets from app.js. */
function registrationContext({ client = createFakeClient(), profile = PROFILE, retry = () => {} } = {}) {
  return {
    doc: document,
    client,
    account: { state: ACCOUNT.NEEDS_REGISTRATION, session: sessionFor(), profile },
    route: null,
    retry,
    onLeave: () => {},
  };
}

/* ------------------------------------------------------------------------- */
/* 1. The invite token                                                       */
/* ------------------------------------------------------------------------- */

describe('registration: the invite token', () => {
  it('isInviteToken accepts exactly 64 lowercase hex characters, the format the database enforces', () => {
    assert(isInviteToken(TOKEN), 'a well-formed token');
    for (const value of [null, undefined, '', 'abc', TOKEN.toUpperCase(), `${TOKEN}0`, TOKEN.slice(1), ` ${TOKEN}`, 42, {}]) {
      assertEqual(isInviteToken(value), false, `rejects ${JSON.stringify(value)}`);
    }
    assertEqual(parseInviteToken(`?invite=${TOKEN}`), TOKEN, 'parseInviteToken still reads it from the query string');
    assertEqual(parseInviteToken('?invite=abc'), null, 'and still ignores a malformed one');
  });

  it("rememberInviteToken saves a well-formed token from the address, with when it was saved", () => {
    const storage = createMemoryStorage();
    rememberInviteToken(`?invite=${TOKEN}`, { storage, now: NOW });
    assertEqual(JSON.parse(storage.getItem(INVITE_TOKEN_STORAGE_KEY)), { token: TOKEN, savedAt: NOW });
  });

  it('rememberInviteToken leaves storage alone without a well-formed token, so an older one survives a plain visit', () => {
    const storage = storageWith(TOKEN);
    const before = storage.getItem(INVITE_TOKEN_STORAGE_KEY);
    for (const search of ['', '?invite=', '?invite=abc', `?invite=${TOKEN.toUpperCase()}`]) {
      rememberInviteToken(search, { storage, now: NOW + 1 });
      assertEqual(storage.getItem(INVITE_TOKEN_STORAGE_KEY), before, `after ${JSON.stringify(search)}`);
    }
  });

  it("recallInviteToken prefers the address's token, then the saved one, else none", () => {
    assertEqual(recallInviteToken(`?invite=${OTHER_TOKEN}`, { storage: storageWith(TOKEN), now: NOW }), OTHER_TOKEN);
    assertEqual(recallInviteToken('', { storage: storageWith(TOKEN), now: NOW }), TOKEN, 'sign-in came back without it');
    assertEqual(recallInviteToken('?invite=abc', { storage: storageWith(TOKEN), now: NOW }), TOKEN, 'a malformed one is no token');
    assertEqual(recallInviteToken('', { storage: createMemoryStorage(), now: NOW }), null);
  });

  it('a saved token is kept for a day; after that, or dated in the future, it is ignored and removed', () => {
    assertEqual(recallInviteToken('', { storage: storageWith(TOKEN), now: NOW + INVITE_TOKEN_MAX_AGE_MS }), TOKEN, 'exactly a day old');
    for (const [label, savedAt] of [
      ['over a day old', NOW - INVITE_TOKEN_MAX_AGE_MS - 1],
      ['from the future (the clock moved)', NOW + 60_000],
    ]) {
      const storage = storageWith(TOKEN, savedAt);
      assertEqual(recallInviteToken('', { storage, now: NOW }), null, label);
      assertEqual(storage.getItem(INVITE_TOKEN_STORAGE_KEY), null, `${label}: removed`);
    }
  });

  it("anything else under the key (not JSON, the wrong shape, a malformed token) is ignored and removed", () => {
    for (const raw of ['not json', 'null', '"just a string"', '{}', JSON.stringify({ token: 'abc', savedAt: NOW }), JSON.stringify({ token: TOKEN, savedAt: 'yesterday' })]) {
      const storage = createMemoryStorage();
      storage.setItem(INVITE_TOKEN_STORAGE_KEY, raw);
      assertEqual(recallInviteToken('', { storage, now: NOW }), null, raw);
      assertEqual(storage.getItem(INVITE_TOKEN_STORAGE_KEY), null, `${raw}: removed`);
    }
  });

  it('forgetInviteToken removes the saved token', () => {
    const storage = storageWith(TOKEN);
    forgetInviteToken({ storage });
    assertEqual(storage.getItem(INVITE_TOKEN_STORAGE_KEY), null);
  });

  it('without storage (none, or blocked) the address still works, nothing throws, and blocked storage is logged', async () => {
    assertEqual(recallInviteToken(`?invite=${TOKEN}`, { storage: null, now: NOW }), TOKEN);
    assertEqual(recallInviteToken('', { storage: null, now: NOW }), null);
    rememberInviteToken(`?invite=${TOKEN}`, { storage: null, now: NOW });
    forgetInviteToken({ storage: null });

    const blocked = createMemoryStorage({ failing: true });
    const warnings = await captureConsole('warn', () => {
      rememberInviteToken(`?invite=${TOKEN}`, { storage: blocked, now: NOW });
      assertEqual(recallInviteToken(`?invite=${TOKEN}`, { storage: blocked, now: NOW }), TOKEN);
      assertEqual(recallInviteToken('', { storage: blocked, now: NOW }), null);
      forgetInviteToken({ storage: blocked });
    });
    assertEqual(warnings.length, 3, 'saving, reading and removing each warn once');
  });
});

/* ------------------------------------------------------------------------- */
/* 2. loadMembership: the claim                                              */
/* ------------------------------------------------------------------------- */

describe('registration: loadMembership claims the membership', () => {
  it('calls claim_membership with the invite token, or null without one, and asks for its single row', async () => {
    const client = createFakeClient();
    await loadMembership(client, sessionFor(), { inviteToken: TOKEN });
    await loadMembership(client, sessionFor());
    assertEqual(rpcCalls(client, 'claim_membership'), [
      ['rpc', 'claim_membership', { invite_token: TOKEN }],
      ['rpc', 'claim_membership', { invite_token: null }],
    ]);
  });

  it('a new profile still needs the form → registration, with its id, name and role', async () => {
    const client = createFakeClient({ claims: [{ data: CLAIM.created, error: null }] });
    assertEqual(await loadMembership(client, sessionFor()), { state: ACCOUNT.NEEDS_REGISTRATION, profile: PROFILE });
    const again = createFakeClient({ claims: [{ data: CLAIM.existingUnregistered, error: null }] });
    assertEqual(await loadMembership(again, sessionFor()), { state: ACCOUNT.NEEDS_REGISTRATION, profile: PROFILE }, 'until the form is sent, even after a reload');
  });

  it('a linked or existing registered profile → member (the dashboard)', async () => {
    for (const answer of [CLAIM.linked, CLAIM.existing]) {
      const client = createFakeClient({ claims: [{ data: answer, error: null }] });
      assertEqual(await loadMembership(client, sessionFor()), { state: ACCOUNT.MEMBER, profile: PROFILE }, answer.outcome);
    }
  });

  it('not_invited → the not-invited view; deactivated → its own message; neither has a profile', async () => {
    const notInvited = createFakeClient({ claims: [{ data: CLAIM.notInvited, error: null }] });
    assertEqual(await loadMembership(notInvited, sessionFor()), { state: ACCOUNT.NOT_INVITED, profile: null });
    const deactivated = createFakeClient({ claims: [{ data: CLAIM.deactivated, error: null }] });
    assertEqual(await loadMembership(deactivated, sessionFor()), { state: ACCOUNT.DEACTIVATED, profile: null });
  });

  it('a failed call is thrown as it came, so the app shows "Can\'t reach", never "not invited"', async () => {
    const failure = { message: 'TypeError: Failed to fetch', code: '' };
    const client = createFakeClient({ claims: [{ data: null, error: failure }] });
    let thrown = null;
    try {
      await loadMembership(client, sessionFor());
    } catch (error) {
      thrown = error;
    }
    assert(thrown === failure, 'the PostgREST error itself');
  });

  it('an answer it doesn\'t understand (an old or newer database) is an error too', async () => {
    for (const data of [null, {}, { outcome: 'welcome' }]) {
      const client = createFakeClient({ claims: [{ data, error: null }] });
      let thrown = null;
      try {
        await loadMembership(client, sessionFor());
      } catch (error) {
        thrown = error;
      }
      assert(thrown instanceof Error, `throws for ${JSON.stringify(data)}`);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 3. validateRegistration                                                   */
/* ------------------------------------------------------------------------- */

describe('registration: validateRegistration', () => {
  it('trims the name and country, and a blank country means none', () => {
    assertEqual(validateRegistration({ name: '  Casey Jones ', rsvp: 'attending', country: '  Genovia ' }), {
      ok: true,
      value: { name: 'Casey Jones', rsvp: 'attending', country: 'Genovia' },
    });
    for (const country of ['', '   ', undefined, null]) {
      assertEqual(validateRegistration({ name: 'Casey', rsvp: 'not_attending', country }), {
        ok: true,
        value: { name: 'Casey', rsvp: 'not_attending', country: null },
      }, `country ${JSON.stringify(country)}`);
    }
  });

  it('the name is required and at most 100 characters, counted as the database counts them', () => {
    for (const name of ['', '   ', undefined, null]) {
      assertEqual(validateRegistration({ name, rsvp: 'attending' }), { ok: false, errors: { name: REGISTRATION_MESSAGE.NAME_REQUIRED } }, JSON.stringify(name));
    }
    assertEqual(validateRegistration({ name: 'x'.repeat(100), rsvp: 'attending' }).ok, true, '100 characters');
    assertEqual(validateRegistration({ name: 'x'.repeat(101), rsvp: 'attending' }), { ok: false, errors: { name: REGISTRATION_MESSAGE.NAME_TOO_LONG } });
    // 🎲 is two UTF-16 units but one character to Postgres's char_length.
    assertEqual(validateRegistration({ name: '🎲'.repeat(100), rsvp: 'attending' }).ok, true, '100 emoji');
  });

  it('the RSVP must be attending or not attending: "no response" is what the form is for', () => {
    for (const rsvp of [undefined, null, '', 'no_response', 'maybe', 'Attending']) {
      assertEqual(validateRegistration({ name: 'Casey', rsvp }), { ok: false, errors: { rsvp: REGISTRATION_MESSAGE.RSVP_REQUIRED } }, JSON.stringify(rsvp));
    }
  });

  it('the country is at most 100 characters', () => {
    assertEqual(validateRegistration({ name: 'Casey', rsvp: 'attending', country: 'y'.repeat(100) }).ok, true);
    assertEqual(validateRegistration({ name: 'Casey', rsvp: 'attending', country: 'y'.repeat(101) }), {
      ok: false,
      errors: { country: REGISTRATION_MESSAGE.COUNTRY_TOO_LONG },
    });
  });

  it('reports every field that needs fixing at once', () => {
    assertEqual(validateRegistration({ name: ' ', rsvp: null, country: 'z'.repeat(101) }), {
      ok: false,
      errors: {
        name: REGISTRATION_MESSAGE.NAME_REQUIRED,
        rsvp: REGISTRATION_MESSAGE.RSVP_REQUIRED,
        country: REGISTRATION_MESSAGE.COUNTRY_TOO_LONG,
      },
    });
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The registration form                                                  */
/* ------------------------------------------------------------------------- */

describe('registration: the form', () => {
  it('shows a labelled form: the name prefilled from the profile, no RSVP chosen, country empty', () => {
    const root = renderRegistration(registrationContext());
    const parts = formParts(root);
    assertEqual(root.dataset.view, VIEW.REGISTRATION);
    assert(root.querySelector('h1'), 'has a heading');
    assertEqual(parts.name.value, PROFILE.name, 'the name the provider gave, ready to correct');
    assertEqual(parts.attending.checked || parts.notAttending.checked, false, 'nobody is signed up as attending by default');
    assertEqual(parts.country.value, '');
    for (const input of [parts.name, parts.country, parts.attending, parts.notAttending]) {
      const label = root.querySelector(`label[for="${input.id}"]`);
      assert(input.id && label && label.textContent.trim(), `${input.name}/${input.value}: has a label`);
    }
    assert(root.querySelector('fieldset legend')?.textContent.trim(), 'the RSVP choices are a fieldset with a legend');
  });

  it('a profile without a name (none given) starts with an empty name field', () => {
    const root = renderRegistration(registrationContext({ profile: null }));
    assertEqual(formParts(root).name.value, '');
  });

  it('a submit that needs fixing shows each error by its field, focuses the first one, and sends nothing', async () => {
    const client = createFakeClient();
    const root = renderRegistration(registrationContext({ client }));
    const parts = formParts(root);
    await attached(root, async () => {
      parts.name.value = '   ';
      submit(parts.form);
      await settle();
      assertEqual(describedErrors(parts.name), [REGISTRATION_MESSAGE.NAME_REQUIRED]);
      assertEqual(parts.name.getAttribute('aria-invalid'), 'true');
      assertEqual(describedErrors(root.querySelector('fieldset')), [REGISTRATION_MESSAGE.RSVP_REQUIRED]);
      assert(document.activeElement === parts.name, 'focus is on the first field to fix');
      assertEqual(rpcCalls(client, 'complete_registration'), []);

      parts.name.value = 'Casey';
      parts.country.value = 'c'.repeat(101);
      submit(parts.form);
      await settle();
      assertEqual(describedErrors(parts.name), [], 'a fixed field loses its error');
      assertEqual(parts.name.hasAttribute('aria-invalid'), false);
      assertEqual(describedErrors(parts.country), [REGISTRATION_MESSAGE.COUNTRY_TOO_LONG]);
      assert(document.activeElement === parts.attending, 'then focus goes to the RSVP choice');
    });
  });

  it('a good submit saves through complete_registration, then reloads the account', async () => {
    const client = createFakeClient();
    let retries = 0;
    const root = renderRegistration(registrationContext({ client, retry: () => { retries += 1; } }));
    const parts = formParts(root);
    await attached(root, async () => {
      parts.name.value = '  Casey J  ';
      parts.notAttending.checked = true;
      parts.country.value = ' Freedonia ';
      submit(parts.form);
      assertEqual(parts.submit.disabled, true, 'busy while saving');
      await waitFor(() => retries === 1, 'the account to reload');
    });
    assertEqual(rpcCalls(client, 'complete_registration'), [
      ['rpc', 'complete_registration', { name: 'Casey J', rsvp: 'not_attending', country: 'Freedonia' }],
    ]);
  });

  it('a blank country is sent as none', async () => {
    const client = createFakeClient();
    let retries = 0;
    const root = renderRegistration(registrationContext({ client, retry: () => { retries += 1; } }));
    const parts = formParts(root);
    await attached(root, async () => {
      parts.attending.checked = true;
      submit(parts.form);
      await waitFor(() => retries === 1, 'the account to reload');
    });
    assertEqual(rpcCalls(client, 'complete_registration')[0][2], { name: PROFILE.name, rsvp: 'attending', country: null });
  });

  it('a failed save says so, logs it, keeps what was typed, and can be tried again', async () => {
    for (const register of [
      { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } },
      () => {
        throw new Error('network down');
      },
    ]) {
      const client = createFakeClient({ register });
      let retries = 0;
      const root = renderRegistration(registrationContext({ client, retry: () => { retries += 1; } }));
      const parts = formParts(root);
      let errors;
      await attached(root, async () => {
        parts.attending.checked = true;
        errors = await captureConsole('error', async () => {
          submit(parts.form);
          await waitFor(() => parts.feedback.textContent !== '', 'the failure message');
        });
      });
      assertEqual(parts.feedback.textContent, REGISTRATION_MESSAGE.SAVE_FAILED);
      assertEqual(parts.feedback.getAttribute('role'), 'alert');
      assertEqual(errors.length, 1, 'logged once');
      assertEqual(retries, 0, 'the account is not reloaded');
      assertEqual(parts.submit.disabled, false, 'the button works again');
      assertEqual(parts.name.value, PROFILE.name, 'what was typed is kept');
    }
  });

  it('a second submit while saving is ignored', async () => {
    let finish;
    const client = createFakeClient({
      register: () =>
        new Promise((resolve) => {
          finish = () => resolve({ data: null, error: null });
        }),
    });
    let retries = 0;
    const root = renderRegistration(registrationContext({ client, retry: () => { retries += 1; } }));
    const parts = formParts(root);
    await attached(root, async () => {
      parts.attending.checked = true;
      submit(parts.form);
      await waitFor(() => typeof finish === 'function', 'the save to start');
      submit(parts.form);
      await settle();
      assertEqual(rpcCalls(client, 'complete_registration').length, 1, 'sent once');
      finish();
      await waitFor(() => retries === 1, 'the account to reload');
    });
  });
});

/* ------------------------------------------------------------------------- */
/* 5. Through startApp                                                       */
/* ------------------------------------------------------------------------- */

describe('registration: through startApp', () => {
  it('a signed-out visitor from an invite link: the token is saved, and the login options open with an invitation note', async () => {
    const client = createFakeClient();
    const run = await launch({ client, url: `${SITE_URL}?invite=${TOKEN}` });
    try {
      assertEqual(currentView(run.appRoot), VIEW.LANDING);
      assertEqual(JSON.parse(run.storage.getItem(INVITE_TOKEN_STORAGE_KEY)).token, TOKEN, 'kept in case sign-in comes back without it');
      const loginButton = run.appRoot.querySelector('.landing-login-button');
      assertEqual(loginButton.getAttribute('aria-expanded'), 'true', 'the login options start open');
      assert(run.appRoot.querySelector('.landing-invited')?.textContent.includes('invited'), 'and say the visitor has been invited');
      assertEqual(rpcCalls(client, 'claim_membership'), [], 'nothing is claimed before sign-in');
    } finally {
      run.cleanup();
    }
  });

  it('a plain visit keeps the login options closed, with no invitation note', async () => {
    const run = await launch({ client: createFakeClient() });
    try {
      assertEqual(run.appRoot.querySelector('.landing-login-button').getAttribute('aria-expanded'), 'false');
      assertEqual(run.appRoot.querySelector('.landing-invited'), null);
    } finally {
      run.cleanup();
    }
  });

  it('sign-in that comes back without the token still claims with the saved one, then forgets it', async () => {
    const client = createFakeClient({ session: sessionFor(), claims: [{ data: CLAIM.created, error: null }] });
    const run = await launch({ client, storage: storageWith(TOKEN, Date.now()) });
    try {
      assertEqual(rpcCalls(client, 'claim_membership'), [['rpc', 'claim_membership', { invite_token: TOKEN }]]);
      assertEqual(currentView(run.appRoot), VIEW.REGISTRATION);
      assertEqual(run.storage.getItem(INVITE_TOKEN_STORAGE_KEY), null, 'forgotten after a successful claim');
    } finally {
      run.cleanup();
    }
  });

  it("the address's token is claimed, then removed from the address bar, keeping the route", async () => {
    const client = createFakeClient({ session: sessionFor(), claims: [{ data: CLAIM.existing, error: null }] });
    const run = await launch({ client, url: `${SITE_URL}?invite=${TOKEN}#/rules` });
    try {
      assertEqual(rpcCalls(client, 'claim_membership'), [['rpc', 'claim_membership', { invite_token: TOKEN }]]);
      assertEqual(currentView(run.appRoot), VIEW.RULES);
      assertEqual(run.win.location.href, `${SITE_URL}#/rules`, 'a copied address can no longer pass the invitation on');
      assertEqual(run.storage.getItem(INVITE_TOKEN_STORAGE_KEY), null);
    } finally {
      run.cleanup();
    }
  });

  it('other query parameters stay when the token is removed', async () => {
    const client = createFakeClient({ session: sessionFor(), claims: [{ data: CLAIM.existing, error: null }] });
    const run = await launch({ client, url: `${SITE_URL}?utm_source=chat&invite=${TOKEN}` });
    try {
      assertEqual(run.win.location.href, `${SITE_URL}?utm_source=chat`);
    } finally {
      run.cleanup();
    }
  });

  it('not invited: the token is kept for another try, the message mentions the link, and Log out returns to the landing page', async () => {
    const client = createFakeClient({ session: sessionFor(), claims: [{ data: CLAIM.notInvited, error: null }] });
    const run = await launch({ client, url: `${SITE_URL}?invite=${TOKEN}` });
    try {
      const view = run.appRoot.querySelector('[data-view]');
      assertEqual(view.dataset.view, VIEW.NOT_INVITED);
      assertEqual(view.dataset.reason, ACCOUNT.NOT_INVITED);
      assert(view.textContent.includes('invite link'), 'explains that the invite link didn\'t work');
      assert(view.textContent.includes(AUTH_USER.email), 'says which address is signed in');
      assertEqual(run.win.location.search, `?invite=${TOKEN}`, 'the token stays in the address');
      assertEqual(JSON.parse(run.storage.getItem(INVITE_TOKEN_STORAGE_KEY)).token, TOKEN, 'and in storage, for signing in with another address');

      const logOutButton = [...view.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Log out');
      assert(logOutButton, 'has a Log out button');
      logOutButton.click();
      await waitFor(() => currentView(run.appRoot) === VIEW.LANDING, 'the landing page');
      assertEqual(client.calls.filter((call) => call[0] === 'signOut').length, 1, 'signed out once');
    } finally {
      run.cleanup();
    }
  });

  it('not invited without a token: the guest-list message, and Log out', async () => {
    const client = createFakeClient({ session: sessionFor(), claims: [{ data: CLAIM.notInvited, error: null }] });
    const run = await launch({ client });
    try {
      const view = run.appRoot.querySelector('[data-view]');
      assert(!view.textContent.includes('invite link'), 'no mention of a link the visitor never used');
      assert([...view.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Log out'), 'has a Log out button');
    } finally {
      run.cleanup();
    }
  });

  it('deactivated: its own message, with Log out', async () => {
    const client = createFakeClient({ session: sessionFor(), claims: [{ data: CLAIM.deactivated, error: null }] });
    const run = await launch({ client });
    try {
      const view = run.appRoot.querySelector('[data-view]');
      assertEqual(view.dataset.view, VIEW.NOT_INVITED);
      assertEqual(view.dataset.reason, ACCOUNT.DEACTIVATED);
      assert([...view.querySelectorAll('button')].some((button) => button.textContent.trim() === 'Log out'), 'has a Log out button');
    } finally {
      run.cleanup();
    }
  });

  it('a new guest fills in the form and lands on the dashboard', async () => {
    const client = createFakeClient({
      session: sessionFor(),
      claims: [
        { data: CLAIM.created, error: null },
        { data: { ...CLAIM.existing, name: 'Casey J' }, error: null },
      ],
    });
    const run = await launch({ client, url: `${SITE_URL}?invite=${TOKEN}` });
    try {
      assertEqual(currentView(run.appRoot), VIEW.REGISTRATION);
      const parts = formParts(run.appRoot);
      parts.name.value = 'Casey J';
      parts.attending.checked = true;
      submit(parts.form);
      await waitFor(() => currentView(run.appRoot) === VIEW.HOME, 'the dashboard');
      assertEqual(rpcCalls(client, 'complete_registration').length, 1);
      assertEqual(run.app.account.state, ACCOUNT.MEMBER);
      assertEqual(run.app.account.profile.name, 'Casey J');
      assertEqual(rpcCalls(client, 'claim_membership').map((call) => call[2]), [{ invite_token: TOKEN }, { invite_token: null }], 'the second claim needs no token');
    } finally {
      run.cleanup();
    }
  });
});
