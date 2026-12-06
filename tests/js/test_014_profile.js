/**
 * tests/js/test_014_profile.js: the profile page at #/profile (ISSUE-014,
 * ADR-032).
 *
 * Covers:
 *  1. validateProfile: the same name and country rules as the registration
 *     form (registration.js), and an RSVP the database knows.
 *  2. buildProfileUpdate: only what changed, and only name, country and RSVP,
 *     the columns a member may update (002_rls.sql). Never role, email or
 *     is_active.
 *  3. loadProfile and saveProfile: the queries they send to the member's own
 *     `users` row, and how failures come back.
 *  4. The page: loading, the form (name, email shown read-only, country, RSVP,
 *     the flag slot), field errors, saving, the confirmation, and what
 *     happens when loading or saving fails. The flag upload in the slot is
 *     ISSUE-015's, tested in test_015_flag_upload.js.
 *  5. Through startApp: a member on #/profile sees their own profile.
 *
 * Nothing touches the network: the Supabase client and the window are fakes.
 * The database side (a member may update only those four columns of their own
 * row, and a country change logs a feed claim through the trigger) is already
 * checked by tests/db/test_003_rls.sql [profiles-write].
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  PROFILE_COLUMNS,
  PROFILE_MESSAGE,
  buildProfileUpdate,
  loadProfile,
  renderProfile,
  saveProfile,
  validateProfile,
} from '../../public/js/profile.js';
import { REGISTRATION_MESSAGE, validateRegistration } from '../../public/js/registration.js';
import { startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE, VIEW } from '../../public/js/router.js';
import { DEFAULT_AVATAR_URL } from '../../public/js/util.js';

/** Where the fake window starts: the site served locally at /public/, as in development. */
const SITE_URL = 'https://bgo.example/public/';

const MEMBER_ID = '5d1c2b3a-2222-4c3d-8e9f-000000000014';
const AUTH_USER = Object.freeze({ id: '0b6f3c1e-1111-4a3b-9c1d-000000000014', email: 'casey@example.com' });

/** The member's row as loadProfile reads it. */
const ROW = Object.freeze({ id: MEMBER_ID, name: 'Casey Jones', country: 'Genovia', flag_url: null, rsvp: 'attending' });

/** The columns `authenticated` may read on users (002_rls.sql). */
const READABLE_COLUMNS = ['id', 'name', 'country', 'flag_url', 'rsvp', 'role', 'created_at'];

/** The columns a member may update on their own row (002_rls.sql). */
const MEMBER_WRITABLE_COLUMNS = ['name', 'country', 'rsvp', 'flag_url'];

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

function sessionFor(user = AUTH_USER) {
  return { access_token: 'access-token', refresh_token: 'refresh-token', user: { ...user } };
}

function memberAccount({ session = sessionFor(), profile = { id: MEMBER_ID, name: ROW.name, role: ROLE.USER } } = {}) {
  return { state: ACCOUNT.MEMBER, session, profile: { ...profile } };
}

/** A promise you settle by hand, to hold a load or save open. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * A stand-in for the supabase-js client, with what the profile page and the
 * member layout use.
 *
 * `loads` answers each read of `users` (select … maybeSingle) in order, and
 * `saves` each update (update … select … maybeSingle); the last answer of each
 * repeats. An answer is a result, a function of the update giving one, or a
 * promise. The default save answers with the saved row, as PostgREST does.
 * Every other table (the sidebar, the activity feed) has nothing to show.
 *
 * `queries` records each `users` query as a list of steps, e.g.
 * [['select', '…'], ['eq', 'id', '…'], ['maybeSingle']].
 */
function createFakeClient({ session = sessionFor(), loads = [{ data: ROW, error: null }], saves = null } = {}) {
  const queries = [];
  const loadAnswers = [...loads];
  let row = { ...ROW };
  const echo = (update) => {
    row = { ...row, ...update };
    return { data: { ...row }, error: null };
  };
  const saveAnswers = saves ? [...saves] : [echo];
  const next = (answers) => (answers.length > 1 ? answers.shift() : answers[0]);

  const usersBuilder = () => {
    const steps = [];
    queries.push(steps);
    const builder = {
      select(columns) {
        steps.push(['select', columns]);
        return builder;
      },
      update(values) {
        steps.push(['update', values]);
        return builder;
      },
      eq(column, value) {
        steps.push(['eq', column, value]);
        return builder;
      },
      maybeSingle() {
        steps.push(['maybeSingle']);
        const update = steps.find((step) => step[0] === 'update')?.[1];
        const answer = update ? next(saveAnswers) : next(loadAnswers);
        return Promise.resolve()
          .then(() => (typeof answer === 'function' ? answer(update) : answer))
          .then((result) => {
            if (!update && result?.data) {
              row = { ...result.data }; // What the default save then updates, like the real row.
            }
            return result;
          });
      },
    };
    return builder;
  };

  // The sidebar and the activity feed: nothing to show yet.
  const emptyBuilder = () => {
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
  };

  return {
    queries,
    updates: () => queries.map((steps) => steps.find((step) => step[0] === 'update')?.[1]).filter(Boolean),
    auth: {
      async getSession() {
        return { data: { session }, error: null };
      },
      async signOut() {
        return { error: null };
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
    // claim_membership: a registered member. Like supabase-js, rpc() can be narrowed with single().
    rpc(name) {
      const result = () =>
        Promise.resolve(
          name === 'claim_membership'
            ? { data: { outcome: 'existing', id: MEMBER_ID, name: ROW.name, role: ROLE.USER, registered: true }, error: null }
            : { data: null, error: null }
        );
      return { then: (resolve, reject) => result().then(resolve, reject), single: result, maybeSingle: result };
    },
    from(table) {
      return table === 'users' ? usersBuilder() : emptyBuilder();
    },
  };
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

/** Puts `element` on the test page while `fn` runs, so focus and form submission behave as in the browser. */
async function attached(element, fn) {
  document.body.append(element);
  try {
    await fn();
  } finally {
    element.remove();
  }
}

/** The view context the profile page gets from app.js. */
function profileContext({ client = createFakeClient(), account = memberAccount() } = {}) {
  return { doc: document, client, account, route: null, retry: () => {}, onLeave: () => {}, logOut: () => {} };
}

/** Renders the page and waits for the form. */
async function renderLoaded(context = profileContext()) {
  const root = renderProfile(context);
  await waitFor(() => root.querySelector('form'), 'the profile form');
  return root;
}

/** The page's parts. */
function parts(root) {
  return {
    form: root.querySelector('form'),
    name: root.querySelector('input[name="name"]'),
    attending: root.querySelector('input[name="rsvp"][value="attending"]'),
    notAttending: root.querySelector('input[name="rsvp"][value="not_attending"]'),
    country: root.querySelector('input[name="country"]'),
    submit: root.querySelector('button[type="submit"]'),
    feedback: root.querySelector('.profile-feedback'),
    email: root.querySelector('.profile-email'),
    flag: root.querySelector('.profile-flag img'),
    flagSlot: root.querySelector('.profile-flag'),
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

/** Everything a field's aria-describedby points at, as text. */
function describedText(element) {
  const ids = (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => element.ownerDocument.getElementById(id)?.textContent ?? '').join(' ');
}

function submit(form) {
  form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
}

/** Types into an input as a person would: the value changes and an input event fires. */
function type(input, value) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Submits and waits for the feedback line to say something. */
async function submitAndWait(root) {
  const { form, feedback } = parts(root);
  submit(form);
  await waitFor(() => feedback.textContent !== '', 'the feedback line');
}

/* ------------------------------------------------------------------------- */
/* 1. validateProfile                                                        */
/* ------------------------------------------------------------------------- */

describe('profile: validateProfile', () => {
  it('trims the name and country, and a blank country means none', () => {
    assertEqual(validateProfile({ name: '  Casey  ', country: '  Genovia ', rsvp: 'attending' }), {
      ok: true,
      value: { name: 'Casey', country: 'Genovia', rsvp: 'attending' },
    });
    for (const country of ['', '   ', undefined, null]) {
      const checked = validateProfile({ name: 'Casey', country, rsvp: 'attending' });
      assert(checked.ok, `country ${JSON.stringify(country)} is fine`);
      assertEqual(checked.value.country, null, `country ${JSON.stringify(country)} is none`);
    }
  });

  it('a blank name is rejected', () => {
    for (const name of ['', '   ', '\n\t', undefined, null]) {
      assertEqual(validateProfile({ name, country: '', rsvp: 'attending' }), { ok: false, errors: { name: REGISTRATION_MESSAGE.NAME_REQUIRED } }, JSON.stringify(name));
    }
  });

  it('the name is at most 100 characters, counted as the database counts them', () => {
    assert(validateProfile({ name: 'n'.repeat(100), rsvp: 'attending' }).ok, '100 characters pass');
    assert(validateProfile({ name: '🎲'.repeat(100), rsvp: 'attending' }).ok, '100 emoji pass (code points, not UTF-16 units)');
    assertEqual(validateProfile({ name: 'n'.repeat(101), rsvp: 'attending' }).errors, { name: REGISTRATION_MESSAGE.NAME_TOO_LONG });
  });

  it('a 101-character country is rejected; 100 characters, or 100 emoji, pass', () => {
    assertEqual(validateProfile({ name: 'Casey', country: 'c'.repeat(101), rsvp: 'attending' }).errors, {
      country: REGISTRATION_MESSAGE.COUNTRY_TOO_LONG,
    });
    assert(validateProfile({ name: 'Casey', country: 'c'.repeat(100), rsvp: 'attending' }).ok, '100 characters pass');
    assert(validateProfile({ name: 'Casey', country: '🎲'.repeat(100), rsvp: 'attending' }).ok, '100 emoji pass');
    assert(validateProfile({ name: 'Casey', country: `  ${'c'.repeat(100)}  `, rsvp: 'attending' }).ok, 'counted after trimming');
  });

  it('the RSVP must be one the database knows; "no response" is allowed so a member who hasn\'t answered can still save', () => {
    for (const rsvp of ['attending', 'not_attending', 'no_response']) {
      assert(validateProfile({ name: 'Casey', rsvp }).ok, `${rsvp} is fine`);
    }
    for (const rsvp of ['maybe', '', 'Attending', ' attending', null, undefined, 1]) {
      assertEqual(validateProfile({ name: 'Casey', rsvp }).errors, { rsvp: PROFILE_MESSAGE.RSVP_INVALID }, JSON.stringify(rsvp));
    }
  });

  it('reports every field that needs fixing at once', () => {
    assertEqual(validateProfile({ name: ' ', country: 'c'.repeat(101), rsvp: 'maybe' }), {
      ok: false,
      errors: { name: REGISTRATION_MESSAGE.NAME_REQUIRED, rsvp: PROFILE_MESSAGE.RSVP_INVALID, country: REGISTRATION_MESSAGE.COUNTRY_TOO_LONG },
    });
  });

  it('judges the name and country exactly as the registration form does', () => {
    const samples = ['', ' ', 'Casey', '  Casey  ', 'n'.repeat(100), 'n'.repeat(101), '🎲'.repeat(100), '🎲'.repeat(101), undefined];
    for (const name of samples) {
      for (const country of samples) {
        const profile = validateProfile({ name, country, rsvp: 'attending' });
        const registration = validateRegistration({ name, country, rsvp: 'attending' });
        assertEqual(profile, registration, `name ${JSON.stringify(name)}, country ${JSON.stringify(country)}`);
      }
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 2. buildProfileUpdate                                                     */
/* ------------------------------------------------------------------------- */

describe('profile: buildProfileUpdate', () => {
  const saved = { id: MEMBER_ID, name: 'Casey', country: 'Genovia', flag_url: null, rsvp: 'no_response' };

  it('includes only the fields that changed', () => {
    assertEqual(buildProfileUpdate(saved, { name: 'Casey', country: 'Genovia', rsvp: 'attending' }), { rsvp: 'attending' });
    assertEqual(buildProfileUpdate(saved, { name: 'Casey J', country: 'Genovia', rsvp: 'no_response' }), { name: 'Casey J' });
    assertEqual(buildProfileUpdate(saved, { name: 'Casey', country: 'Florin', rsvp: 'no_response' }), { country: 'Florin' });
    assertEqual(buildProfileUpdate(saved, { name: 'Casey J', country: 'Florin', rsvp: 'not_attending' }), {
      name: 'Casey J',
      country: 'Florin',
      rsvp: 'not_attending',
    });
  });

  it('nothing changed → an empty update', () => {
    assertEqual(buildProfileUpdate(saved, { name: 'Casey', country: 'Genovia', rsvp: 'no_response' }), {});
  });

  it('a field left out is not sent, never as null (rsvp may not be null)', () => {
    assertEqual(buildProfileUpdate(saved, { name: 'Casey J' }), { name: 'Casey J' });
    assertEqual(buildProfileUpdate(saved, {}), {});
  });

  it('clearing the country sends null; a country that was already none stays out of the update', () => {
    assertEqual(buildProfileUpdate(saved, { name: 'Casey', country: null, rsvp: 'no_response' }), { country: null });
    assertEqual(buildProfileUpdate({ ...saved, country: null }, { name: 'Casey', country: null, rsvp: 'no_response' }), {});
    assertEqual(buildProfileUpdate({ ...saved, country: undefined }, { name: 'Casey', country: null, rsvp: 'no_response' }), {}, 'a missing column counts as none');
  });

  it('never includes role, email, is_active, or anything but name, country and RSVP, whatever the inputs carry', () => {
    const update = buildProfileUpdate(
      { ...saved, role: ROLE.USER, is_active: true },
      { id: 'someone-else', name: 'Casey J', country: 'Florin', rsvp: 'attending', role: ROLE.ADMIN, email: 'x@example.com', is_active: false, flag_url: 'https://example.com/f.png', auth_user_id: 'x' }
    );
    assertEqual(Object.keys(update).sort(), ['country', 'name', 'rsvp']);
    for (const key of Object.keys(update)) {
      assert(MEMBER_WRITABLE_COLUMNS.includes(key), `${key} is a column members may update`);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 3. loadProfile and saveProfile                                            */
/* ------------------------------------------------------------------------- */

describe('profile: loading and saving', () => {
  it("loadProfile reads the member's own row, naming its columns (select=* is refused)", async () => {
    const client = createFakeClient();
    assertEqual(await loadProfile(client, MEMBER_ID), ROW);
    assertEqual(client.queries, [[['select', PROFILE_COLUMNS], ['eq', 'id', MEMBER_ID], ['maybeSingle']]]);
    const columns = PROFILE_COLUMNS.split(',');
    assert(!columns.includes('*'), 'no select=*');
    for (const column of columns) {
      assert(READABLE_COLUMNS.includes(column), `${column} is a column members may read`);
    }
    for (const needed of ['name', 'country', 'flag_url', 'rsvp']) {
      assert(columns.includes(needed), `reads ${needed}`);
    }
  });

  it('loadProfile throws a failed read as it came, and a missing row as an error', async () => {
    const failure = { message: 'TypeError: Failed to fetch', code: '' };
    let caught = null;
    try {
      await loadProfile(createFakeClient({ loads: [{ data: null, error: failure }] }), MEMBER_ID);
    } catch (error) {
      caught = error;
    }
    assert(caught === failure, 'the PostgREST error itself');

    caught = null;
    try {
      await loadProfile(createFakeClient({ loads: [{ data: null, error: null }] }), MEMBER_ID);
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof Error, 'no row (RLS hides it, or it is gone) is an error, never an empty profile');
  });

  it("saveProfile updates only the given fields of the member's own row and returns the saved row", async () => {
    const client = createFakeClient();
    const saved = await saveProfile(client, MEMBER_ID, { country: 'Florin' });
    assertEqual(saved, { ...ROW, country: 'Florin' });
    assertEqual(client.queries, [[['update', { country: 'Florin' }], ['eq', 'id', MEMBER_ID], ['select', PROFILE_COLUMNS], ['maybeSingle']]]);
  });

  it('saveProfile throws a refusal as it came, and a save that changed no row', async () => {
    const refusal = { message: 'permission denied for table users', code: '42501' };
    let caught = null;
    try {
      await saveProfile(createFakeClient({ saves: [{ data: null, error: refusal }] }), MEMBER_ID, { name: 'X' });
    } catch (error) {
      caught = error;
    }
    assert(caught === refusal, 'the PostgREST error itself');

    caught = null;
    try {
      // Row Level Security hides rows the caller may not update: the update "succeeds" on none.
      await saveProfile(createFakeClient({ saves: [{ data: null, error: null }] }), MEMBER_ID, { name: 'X' });
    } catch (error) {
      caught = error;
    }
    assert(caught instanceof Error, 'no row updated is an error, never a silent success');
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The page                                                               */
/* ------------------------------------------------------------------------- */

describe('profile: the page', () => {
  it('shows "Loading" until the profile arrives, then the form: name, email (read only), country, RSVP and a flag slot', async () => {
    const hold = deferred();
    const client = createFakeClient({ loads: [hold.promise] });
    const root = renderProfile(profileContext({ client }));
    assertEqual(root.dataset.view, VIEW.PROFILE);
    assertEqual(root.querySelector('h1')?.getAttribute('tabindex'), '-1', 'a heading app.js can focus');
    assertEqual(root.querySelector('form'), null, 'no form until the profile has loaded');
    assertEqual(root.querySelector('[role="status"]')?.textContent, PROFILE_MESSAGE.LOADING);

    hold.resolve({ data: ROW, error: null });
    await waitFor(() => root.querySelector('form'), 'the form');
    const page = parts(root);
    assertEqual(page.name.value, ROW.name);
    assertEqual(page.country.value, ROW.country);
    assertEqual(page.attending.checked, true, 'the saved RSVP is chosen');
    assertEqual(page.notAttending.checked, false);
    assertEqual(root.querySelector('[role="status"]')?.textContent ?? '', '', 'no loading message once loaded');

    assert(page.email.textContent.includes(AUTH_USER.email), 'the email from the sign-in is shown');
    assertEqual(root.querySelector('input[type="email"], input[name="email"]'), null, 'the email is not an input: it cannot be changed here');

    assertEqual(page.flag.getAttribute('src'), DEFAULT_AVATAR_URL, 'no flag yet: the default avatar');
    assert(page.flag.getAttribute('alt'), 'the flag slot image says what it is');
    assert(page.flagSlot.querySelector('.flag-upload-choose'), 'the flag slot holds the upload (ISSUE-015)');
    assertEqual(page.flagSlot.textContent.includes('Placeholder'), false, 'no placeholder left');

    for (const input of [page.name, page.country, page.attending, page.notAttending]) {
      const label = root.querySelector(`label[for="${input.id}"]`);
      assert(input.id && label && label.textContent.trim(), `${input.name}/${input.value}: has a label`);
    }
    assert(root.querySelector('fieldset legend')?.textContent.trim(), 'the RSVP choices are a fieldset with a legend');
  });

  it("a flag that's set is shown in the flag slot", async () => {
    const flagUrl = 'https://project.supabase.co/storage/v1/object/public/flags/x/1.png';
    const root = await renderLoaded(profileContext({ client: createFakeClient({ loads: [{ data: { ...ROW, flag_url: flagUrl }, error: null }] }) }));
    assertEqual(parts(root).flag.getAttribute('src'), flagUrl);
  });

  it("an RSVP of no response checks neither choice and says it hasn't been answered", async () => {
    const root = await renderLoaded(profileContext({ client: createFakeClient({ loads: [{ data: { ...ROW, rsvp: 'no_response' }, error: null }] }) }));
    const page = parts(root);
    assertEqual(page.attending.checked || page.notAttending.checked, false);
    await attached(root, async () => {
      // On the page, so aria-describedby's ids can be looked up.
      assert(describedText(root.querySelector('fieldset')).includes(PROFILE_MESSAGE.RSVP_UNANSWERED), 'the choice says it is unanswered');
    });
  });

  it('with no response yet, saving other changes leaves the RSVP alone; choosing an answer saves it', async () => {
    const client = createFakeClient({ loads: [{ data: { ...ROW, rsvp: 'no_response' }, error: null }] });
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.country, 'Florin');
      await submitAndWait(root);
      assertEqual(page.attending.checked || page.notAttending.checked, false, 'still unanswered');

      page.attending.checked = true;
      page.attending.dispatchEvent(new Event('input', { bubbles: true }));
      await submitAndWait(root);
      assert(describedText(root.querySelector('fieldset')).includes(PROFILE_MESSAGE.RSVP_ANSWERED), 'the hint no longer says unanswered');
    });
    assertEqual(client.updates(), [{ country: 'Florin' }, { rsvp: 'attending' }], '"no response" is never sent, only an answer');
    assertEqual(page.attending.checked, true);
  });

  it('a member without a country starts with an empty country field', async () => {
    const root = await renderLoaded(profileContext({ client: createFakeClient({ loads: [{ data: { ...ROW, country: null }, error: null }] }) }));
    assertEqual(parts(root).country.value, '');
  });

  it('without an email in the session, it says so instead of showing a blank', async () => {
    const account = memberAccount({ session: sessionFor({ id: AUTH_USER.id }) });
    const root = await renderLoaded(profileContext({ account }));
    assertEqual(parts(root).email.textContent.trim(), PROFILE_MESSAGE.NO_EMAIL);
  });

  it('a failed load says so, logs it, and Try again loads it again', async () => {
    const client = createFakeClient({ loads: [{ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }, { data: ROW, error: null }] });
    let root;
    const errors = await captureConsole('error', async () => {
      root = renderProfile(profileContext({ client }));
      await waitFor(() => root.querySelector('[role="alert"]'), 'the load failure');
    });
    const alert = root.querySelector('[role="alert"]');
    assert(alert.textContent.includes(PROFILE_MESSAGE.LOAD_FAILED), 'says it could not load');
    assertEqual(errors.length, 1, 'logged once');
    assertEqual(root.querySelector('form'), null, 'no form to save over a profile that never loaded');

    alert.querySelector('button').click();
    await waitFor(() => root.querySelector('form'), 'the form after Try again');
    assertEqual(root.querySelector('[role="alert"]'), null, 'the failure is gone');
    assertEqual(client.queries.length, 2, 'loaded again');
  });

  it('saving sends only what changed, confirms it, and shows the saved values', async () => {
    const client = createFakeClient();
    const account = memberAccount();
    const root = await renderLoaded(profileContext({ client, account }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.name, '  Casey J  ');
      page.notAttending.checked = true;
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ name: 'Casey J', rsvp: 'not_attending' }]);
    assertEqual(page.feedback.textContent, PROFILE_MESSAGE.SAVED);
    assertEqual(page.feedback.dataset.tone, 'success');
    assertEqual(page.feedback.getAttribute('role'), 'status', 'announced politely');
    assertEqual(page.name.value, 'Casey J', 'the saved, trimmed name');
    assertEqual(page.submit.disabled, false);
    assertEqual(account.profile.name, 'Casey J', "the signed-in member's name is up to date for other views");
  });

  it('a country change is saved with the rest, which is what posts the claim to the activity feed', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.country, ' Florin ');
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ country: 'Florin' }]);
    assertEqual(page.feedback.textContent, PROFILE_MESSAGE.SAVED_WITH_CLAIM, 'says the claim is on the feed');
    assertEqual(page.country.value, 'Florin');
  });

  it('clearing the country sends none, and says only that it saved', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.country, '   ');
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ country: null }]);
    assertEqual(page.feedback.textContent, PROFILE_MESSAGE.SAVED, 'clearing a country is not a claim');
    assertEqual(page.country.value, '');
  });

  it('saving with nothing changed sends nothing and says so', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.name, `  ${ROW.name} `);
      await submitAndWait(root);
    });
    assertEqual(client.updates(), []);
    assertEqual(page.feedback.textContent, PROFILE_MESSAGE.NO_CHANGES);
  });

  it('the next save compares with what was saved last, not with what was first loaded', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.country, 'Florin');
      await submitAndWait(root);
      type(page.name, 'Casey J');
      await submitAndWait(root);
      await submitAndWait(root);
    });
    assertEqual(client.updates(), [{ country: 'Florin' }, { name: 'Casey J' }], 'the country is not sent again');
    assertEqual(page.feedback.textContent, PROFILE_MESSAGE.NO_CHANGES, 'the third press had nothing new');
  });

  it('typing again clears the last confirmation', async () => {
    const root = await renderLoaded();
    const page = parts(root);
    await attached(root, async () => {
      type(page.country, 'Florin');
      await submitAndWait(root);
      type(page.name, 'Casey J');
    });
    assertEqual(page.feedback.textContent, '', 'a "Saved" no longer describes the form');
    assertEqual(page.feedback.hasAttribute('data-tone'), false);
  });

  it('a submit that needs fixing shows each error by its field, focuses the first one, and sends nothing', async () => {
    const client = createFakeClient();
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.name, '   ');
      type(page.country, 'c'.repeat(101));
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.name), [REGISTRATION_MESSAGE.NAME_REQUIRED]);
      assertEqual(page.name.getAttribute('aria-invalid'), 'true');
      assertEqual(describedErrors(page.country), [REGISTRATION_MESSAGE.COUNTRY_TOO_LONG]);
      assert(document.activeElement === page.name, 'focus is on the first field to fix');
      assertEqual(client.updates(), []);

      type(page.name, 'Casey');
      submit(page.form);
      await settle();
      assertEqual(describedErrors(page.name), [], 'a fixed field loses its error');
      assertEqual(page.name.hasAttribute('aria-invalid'), false);
      assert(document.activeElement === page.country, 'then focus goes to the country');
      assertEqual(client.updates(), []);
    });
  });

  it('a failed save says so, logs it, keeps what was typed, and can be tried again', async () => {
    for (const failure of [
      { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } },
      () => {
        throw new Error('network down');
      },
    ]) {
      const client = createFakeClient({ saves: [failure, (update) => ({ data: { ...ROW, ...update }, error: null })] });
      const account = memberAccount();
      const root = await renderLoaded(profileContext({ client, account }));
      const page = parts(root);
      let errors;
      await attached(root, async () => {
        type(page.name, '  Casey J ');
        type(page.country, 'Florin');
        errors = await captureConsole('error', () => submitAndWait(root));
        assertEqual(page.feedback.textContent, PROFILE_MESSAGE.SAVE_FAILED);
        assertEqual(page.feedback.dataset.tone, 'error');
        assertEqual(errors.length, 1, 'logged once');
        assertEqual(page.submit.disabled, false, 'the button works again');
        assertEqual(page.name.value, '  Casey J ', 'what was typed is kept, as typed');
        assertEqual(page.country.value, 'Florin');
        assertEqual(account.profile.name, ROW.name, 'nothing was saved, so the name is unchanged');

        await submitAndWait(root);
        assertEqual(page.feedback.textContent, PROFILE_MESSAGE.SAVED_WITH_CLAIM, 'the second try saves');
      });
      assertEqual(client.updates(), [
        { name: 'Casey J', country: 'Florin' },
        { name: 'Casey J', country: 'Florin' },
      ], 'the same changes are sent again');
    }
  });

  it('a second submit while saving is ignored', async () => {
    const hold = deferred();
    const client = createFakeClient({ saves: [hold.promise] });
    const root = await renderLoaded(profileContext({ client }));
    const page = parts(root);
    await attached(root, async () => {
      type(page.country, 'Florin');
      submit(page.form);
      await settle();
      assertEqual(page.submit.disabled, true, 'busy while saving');
      assertEqual(page.submit.getAttribute('aria-busy'), 'true');
      submit(page.form);
      await settle();
      assertEqual(client.updates().length, 1, 'sent once');
      hold.resolve({ data: { ...ROW, country: 'Florin' }, error: null });
      await waitFor(() => page.feedback.textContent !== '', 'the confirmation');
    });
    assertEqual(page.submit.disabled, false);
  });
});

/* ------------------------------------------------------------------------- */
/* 5. Through startApp                                                       */
/* ------------------------------------------------------------------------- */

/** A stand-in for `window`: location, history.replaceState and add/removeEventListener. */
function createFakeWindow(url) {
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

describe('profile: through startApp', () => {
  it('a member on #/profile sees their own profile in the member layout, with the email from their sign-in', async () => {
    const client = createFakeClient();
    const container = document.createElement('div');
    const nav = document.createElement('nav');
    nav.hidden = true;
    const logoutButton = document.createElement('button');
    logoutButton.hidden = true;
    const appRoot = document.createElement('main');
    container.append(nav, logoutButton, appRoot);
    document.body.append(container);
    const doc = { title: '' };
    let app = null;
    try {
      // storage: null, so the test page's own localStorage can't leak an invite token in (ISSUE-012).
      app = await startApp({ client, appRoot, nav, logoutButton, win: createFakeWindow(`${SITE_URL}#/profile`), doc, storage: null });
      await waitFor(() => appRoot.querySelector('.member-layout form'), 'the profile form in the member layout');
      assertEqual(appRoot.querySelector('.member-page [data-view]')?.dataset.view, VIEW.PROFILE);
      assertEqual(parts(appRoot).name.value, ROW.name);
      assert(parts(appRoot).email.textContent.includes(AUTH_USER.email));
      assertEqual(client.queries[0], [['select', PROFILE_COLUMNS], ['eq', 'id', MEMBER_ID], ['maybeSingle']], "the claim's member id picks the row");
      assert(doc.title.startsWith('Profile'), 'the page title names the page');
    } finally {
      app?.stop();
      container.remove();
    }
  });
});
