/**
 * tests/js/test_027_bulk_email.js: the admin's Emails panel, the RSVP
 * follow-up and the event reminder (ISSUE-027, ADR-043).
 *
 * Covers:
 *  1. selectRecipients: who gets each email. The RSVP follow-up's rule is the
 *     Invitations panel's selectNonResponders (ISSUE-021, ADR-037), so the two
 *     can't disagree; the event reminder goes to active guests who are coming.
 *  2. buildEmailDraft: the templates fill in the year, the event date, the
 *     site's address and the location; copy that hasn't been delivered is
 *     marked "[Placeholder: …]" (README § Placeholder content).
 *  3. loadEmailData: what it asks the database for.
 *  4. The panel: loading and failure, the recipient count and list, the
 *     prefilled and editable subject and message, Send disabled with nobody
 *     to send to, confirmation first, then ISSUE-022's buildBulkEmail(): a
 *     mailto: link opened in the mail app, or text to copy when the link would
 *     be too long, and its RangeError shown.
 *  5. In admin.js, and the layout with the real stylesheet on a phone.
 *
 * Nothing touches the network: the Supabase client, confirm(), opening the
 * mail app and the clipboard are fakes. What buildBulkEmail itself does
 * (encoding, the length limit, refusing odd addresses) is test_022_email.js;
 * what admin_list_users() returns, and to whom, is test_003 and test_024.
 */

import { describe, it, assert, assertEqual, assertThrows, assertRejects } from '../harness.js';
import {
  EMAIL_KIND,
  EMAIL_TEMPLATES,
  EMAILS_TEXT,
  EVENT_LOCATION,
  PLACEHOLDER_MARK,
  buildEmailDraft,
  hasPlaceholder,
  loadEmailData,
  renderEmailsPanel,
  selectRecipients,
} from '../../public/js/admin-emails.js';
import { GUEST_COLUMNS, INVITATIONS_TEXT, selectNonResponders } from '../../public/js/admin-invitations.js';
import { THEME_COLUMNS } from '../../public/js/admin-theme.js';
import { ADMIN_PANELS, renderAdmin } from '../../public/js/admin.js';
import { MAX_MAILTO_LENGTH } from '../../public/js/email.js';
import { LANDING_COPY } from '../../public/js/landing.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;

/** Where the site is served locally (app.js's baseUrl), and in production. */
const LOCAL_SITE = 'http://localhost:8000/public/';
const LIVE_SITE = 'https://boardgameolympics.net/';

const YEAR = 2027;
/** A Saturday. formatEventDate writes it the same in every time zone (ADR-022). */
const EVENT_DATE = '2027-02-13';
const EVENT_DATE_TEXT = 'Saturday, February 13, 2027';
const DELIVERED_LOCATION = 'The Grange Hall, Springfield';

/** The Theme panel's address, where a missing event date is set. */
const THEME_PANEL_HASH = '#/admin/theme';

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

/** Everyone, in no particular order: two who haven't answered, three coming, one not, and two removed. */
const GUESTS = Object.freeze([
  guest({ id: '10000000-0000-4000-8000-000000000001', name: 'Zoe', email: 'zoe@example.com' }),
  guest({ id: '10000000-0000-4000-8000-000000000002', name: 'Cy', email: 'cy@example.com', rsvp: 'attending' }),
  guest({ id: '10000000-0000-4000-8000-000000000003', name: 'bea', email: 'bea@example.com', registered_at: null }),
  guest({ id: '10000000-0000-4000-8000-000000000004', name: 'Al', email: 'al@example.com', rsvp: 'attending' }),
  guest({ id: '10000000-0000-4000-8000-000000000005', name: 'Dee', email: 'dee@example.com', rsvp: 'not_attending' }),
  guest({ id: '10000000-0000-4000-8000-000000000006', name: 'Bo', email: 'bo@example.com', rsvp: 'attending' }),
  guest({ id: '10000000-0000-4000-8000-000000000007', name: 'Ex', email: 'ex@example.com', is_active: false }),
  guest({ id: '10000000-0000-4000-8000-000000000008', name: 'Gone', email: 'gone@example.com', rsvp: 'attending', is_active: false }),
]);

/** Who each email should go to, in the order the panel lists them (by name, as people sort names). */
const FOLLOW_UP_NAMES = ['bea', 'Zoe'];
const REMINDER_NAMES = ['Al', 'Bo', 'Cy'];
const REMINDER_EMAILS = ['al@example.com', 'bo@example.com', 'cy@example.com'];

/** This year's event_settings row, with THEME_COLUMNS. */
const SETTINGS = Object.freeze({
  id: '30000000-0000-4000-8000-000000000001',
  year: YEAR,
  event_date: EVENT_DATE,
  theme_title: 'Space Race',
  theme_desc: '',
  updated_at: '2026-12-01T10:00:00.5+00:00',
});

/** Enough guests coming that one link can't hold them all (MAX_MAILTO_LENGTH). */
const CROWD = Object.freeze(
  Array.from({ length: 90 }, (_, index) =>
    guest({
      id: `40000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      name: `Player ${String(index).padStart(2, '0')}`,
      email: `player.number.${index}@example.com`,
      rsvp: 'attending',
    })
  )
);

const ADMIN_ACCOUNT = Object.freeze({
  state: ACCOUNT.MEMBER,
  session: { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000027', email: 'robin@example.com' } },
  profile: Object.freeze({ id: '5d1c2b3a-2222-4c3d-8e9f-000000000027', name: 'Robin', role: ROLE.ADMIN }),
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
 * way PostgREST would. Each kind takes its answers from a queue; the last
 * answer repeats. An answer is a result ({ data, error }) or a promise of one.
 *   year      rpc('current_event_year')
 *   settings  from('event_settings').select(…).eq('year', …).maybeSingle()
 *   guests    rpc('admin_list_users').select(…)
 * `requests` records every request: { kind, table|rpc, steps }.
 */
function createFakeClient(answers = {}) {
  const requests = [];
  const defaults = {
    year: [{ data: YEAR, error: null }],
    settings: [{ data: { ...SETTINGS }, error: null }],
    guests: [{ data: GUESTS.map((row) => ({ ...row })), error: null }],
  };
  const queues = Object.fromEntries(Object.entries({ ...defaults, ...answers }).map(([kind, queue]) => [kind, [...queue]]));
  const answer = (kind, request) => {
    requests.push(request);
    const queue = queues[kind];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return Promise.resolve(next);
  };

  const builderFor = (request, kind) => {
    const step = (name) => (...args) => {
      request.steps.push([name, ...args]);
      return builder;
    };
    const builder = {
      select: step('select'),
      eq: step('eq'),
      order: step('order'),
      limit: step('limit'),
      maybeSingle: () => {
        request.steps.push(['maybeSingle']);
        return answer(kind, request);
      },
      single: () => {
        request.steps.push(['single']);
        return answer(kind, request);
      },
      then: (resolve, reject) => answer(kind, request).then(resolve, reject),
    };
    return builder;
  };

  return {
    requests,
    ofKind: (kind) => requests.filter((request) => request.kind === kind),
    rpc(name) {
      const kind = name === 'current_event_year' ? 'year' : name === 'admin_list_users' ? 'guests' : 'unknown';
      return builderFor({ kind, rpc: name, steps: [] }, kind);
    },
    from(table) {
      const kind = table === 'event_settings' ? 'settings' : 'unknown';
      return builderFor({ kind, table, steps: [] }, kind);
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

/** A confirm() that records each question and gives the answer it was made with. */
function fakeConfirm(answer = true) {
  const asked = [];
  const confirm = (question) => {
    asked.push(question);
    return answer;
  };
  confirm.asked = asked;
  return confirm;
}

/** Stands in for opening a mailto: link, which would start the mail app. */
function fakeOpen() {
  const opened = [];
  const open = (href) => {
    opened.push(href);
  };
  open.opened = opened;
  return open;
}

/** The view context the panel gets from admin.js (app.js's context plus subpath). */
function panelContext(overrides = {}) {
  const leaveCallbacks = [];
  return {
    doc: document,
    client: createFakeClient(),
    account: ADMIN_ACCOUNT,
    route: { page: PAGE.ADMIN, subpath: ['emails'], known: true },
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

/** Draws the panel with fakes and waits for it to finish loading. */
async function renderLoaded({ context = panelContext(), confirm = fakeConfirm(), open = fakeOpen(), clipboard = fakeClipboard() } = {}) {
  const panel = renderEmailsPanel(context, { confirm, open, clipboard });
  await waitFor(() => !panel.querySelector('[data-state="loading"]'), 'the panel to load');
  return { panel, context, confirm, open, clipboard };
}

/** One email's section and its parts. */
function sectionOf(panel, kind) {
  const section = panel.querySelector(`.admin-emails-section[data-email-kind="${kind}"]`);
  assert(section, `the ${kind} section`);
  return {
    section,
    heading: section.querySelector('h3'),
    count: section.querySelector('.admin-emails-count'),
    names: [...section.querySelectorAll('.admin-emails-person-name')].map((element) => element.textContent),
    emails: [...section.querySelectorAll('.admin-emails-person-email')].map((element) => element.textContent),
    form: section.querySelector('form'),
    subject: section.querySelector('input[name="subject"]'),
    body: section.querySelector('textarea[name="body"]'),
    send: section.querySelector('form button[type="submit"]'),
    warning: section.querySelector('.admin-emails-warning'),
    feedback: section.querySelector('form .login-feedback'),
    result: section.querySelector('.admin-emails-result'),
  };
}

/** Presses the form's submit button, as the admin would. */
function submit(form) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

/** Types into a field, as the admin would: the value, then an input event. */
function type(field, value) {
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

/** What a mail app reads from a mailto: link. */
function parseMailto(href) {
  const [path, query] = href.split('?');
  const fields = Object.fromEntries(query.split('&').map((pair) => pair.split('=').map(decodeURIComponent)));
  return { path, fields };
}

/** A button inside `root` by its text. */
function buttonIn(root, text) {
  return [...root.querySelectorAll('button')].find((button) => button.textContent === text) ?? null;
}

/** The ids an element's aria-describedby lists. */
function describedBy(element) {
  return (element.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
}

/* ------------------------------------------------------------------------- */
/* 1. Who gets each email                                                    */
/* ------------------------------------------------------------------------- */

describe('admin emails: selectRecipients', () => {
  it("'rsvp_followup' gives only active guests who haven't answered, sorted by name", () => {
    const recipients = selectRecipients(EMAIL_KIND.RSVP_FOLLOWUP, GUESTS);
    assertEqual(
      recipients.map((person) => person.name),
      FOLLOW_UP_NAMES
    );
    assert(
      recipients.every((person) => person.is_active === true && person.rsvp === 'no_response'),
      'only active no_response'
    );
  });

  it("'rsvp_followup' is exactly the Invitations panel's non-responders, so the two can't disagree (ADR-037)", () => {
    const mixed = [...GUESTS, guest({ id: '10000000-0000-4000-8000-000000000009', name: 'Ann', is_active: null })];
    assertEqual(selectRecipients(EMAIL_KIND.RSVP_FOLLOWUP, mixed), selectNonResponders(mixed));
  });

  it("'rsvp_followup' includes someone who signed in but hasn't sent the registration form (ADR-037)", () => {
    const names = selectRecipients(EMAIL_KIND.RSVP_FOLLOWUP, GUESTS).map((person) => person.name);
    assert(names.includes('bea'), names.join(', '));
  });

  it("'event_reminder' gives only active guests who are coming, sorted by name as people sort names", () => {
    const recipients = selectRecipients(EMAIL_KIND.EVENT_REMINDER, GUESTS);
    assertEqual(
      recipients.map((person) => person.name),
      REMINDER_NAMES
    );
    assert(
      recipients.every((person) => person.is_active === true && person.rsvp === 'attending'),
      'only active attending'
    );
  });

  it("'event_reminder' sorts \"bea\" between \"Al\" and \"Cy\", and ties by id, like the non-responders", () => {
    const people = [
      guest({ id: 'c', name: 'Cy', rsvp: 'attending' }),
      guest({ id: 'b', name: 'bea', rsvp: 'attending' }),
      guest({ id: 'a2', name: 'Al', rsvp: 'attending' }),
      guest({ id: 'a1', name: 'Al', rsvp: 'attending' }),
    ];
    assertEqual(
      selectRecipients(EMAIL_KIND.EVENT_REMINDER, people).map((person) => person.id),
      ['a1', 'a2', 'b', 'c']
    );
  });

  it('removed (deactivated) guests are left out of both, whatever their RSVP', () => {
    for (const kind of Object.values(EMAIL_KIND)) {
      const names = selectRecipients(kind, GUESTS).map((person) => person.name);
      assert(!names.includes('Ex') && !names.includes('Gone'), `${kind}: ${names.join(', ')}`);
    }
    // Only an explicit true counts as active.
    const unclear = [guest({ is_active: null }), guest({ is_active: 'true' }), guest({ rsvp: 'attending', is_active: undefined })];
    for (const kind of Object.values(EMAIL_KIND)) {
      assertEqual(selectRecipients(kind, unclear), [], kind);
    }
  });

  it("guests who said they're not coming get neither email", () => {
    for (const kind of Object.values(EMAIL_KIND)) {
      assert(!selectRecipients(kind, GUESTS).some((person) => person.name === 'Dee'), kind);
    }
  });

  it('leaves the list it was given alone', () => {
    const users = GUESTS.map((row) => ({ ...row }));
    const before = JSON.stringify(users);
    selectRecipients(EMAIL_KIND.EVENT_REMINDER, users);
    selectRecipients(EMAIL_KIND.RSVP_FOLLOWUP, users);
    assertEqual(JSON.stringify(users), before);
  });

  it('an unknown kind of email is a bug, so it throws rather than choosing nobody or everybody', () => {
    assertThrows(() => selectRecipients('newsletter', GUESTS), RangeError);
    assertThrows(() => selectRecipients('constructor', GUESTS), RangeError);
  });
});

/* ------------------------------------------------------------------------- */
/* 2. The templates                                                          */
/* ------------------------------------------------------------------------- */

describe('admin emails: buildEmailDraft', () => {
  const FACTS = Object.freeze({ year: YEAR, eventDate: EVENT_DATE, siteUrl: LIVE_SITE, location: DELIVERED_LOCATION });

  it('both templates fill in the event date (with its weekday) and the site address, and name the year', () => {
    for (const kind of Object.values(EMAIL_KIND)) {
      const { subject, body } = buildEmailDraft(kind, FACTS);
      assert(body.includes(EVENT_DATE_TEXT), `${kind} body: ${body}`);
      assert(body.includes(LIVE_SITE), `${kind} body has the site address`);
      assert(subject.includes(String(YEAR)), `${kind} subject: ${subject}`);
    }
  });

  it('the site address is whichever one the panel is given, so dev and local drafts point at themselves', () => {
    for (const kind of Object.values(EMAIL_KIND)) {
      const { body } = buildEmailDraft(kind, { ...FACTS, siteUrl: LOCAL_SITE });
      assert(body.includes(LOCAL_SITE), kind);
      assert(!body.includes(LIVE_SITE), kind);
    }
  });

  it('the event reminder says where the event is', () => {
    const { body } = buildEmailDraft(EMAIL_KIND.EVENT_REMINDER, FACTS);
    assert(body.includes(DELIVERED_LOCATION), body);
  });

  it("the event reminder's subject has the date, so it reads as a reminder in the inbox", () => {
    const { subject } = buildEmailDraft(EMAIL_KIND.EVENT_REMINDER, FACTS);
    assert(subject.includes(EVENT_DATE_TEXT), subject);
  });

  it("the location defaults to the landing page's (CONTENT_CHECKLIST § Copy — Landing Page), still marked while it's a placeholder", () => {
    const { text, placeholder } = LANDING_COPY.location;
    assertEqual(EVENT_LOCATION, placeholder ? `[Placeholder: ${text}]` : text);
    const { body } = buildEmailDraft(EMAIL_KIND.EVENT_REMINDER, { year: YEAR, eventDate: EVENT_DATE, siteUrl: LIVE_SITE });
    assert(body.includes(EVENT_LOCATION), body);
  });

  it('with no event date set yet, both drafts carry a marked gap that points to the Theme panel, never "null"', () => {
    for (const kind of Object.values(EMAIL_KIND)) {
      const { subject, body } = buildEmailDraft(kind, { ...FACTS, eventDate: null });
      assert(hasPlaceholder(body), `${kind}: the gap is marked`);
      assert(/Theme/.test(body), `${kind}: says where the date is set`);
      for (const text of [subject, body]) {
        assert(!/\b(null|undefined|NaN)\b/.test(text), `${kind}: ${text}`);
      }
    }
  });

  it("copy that hasn't been delivered is marked \"[Placeholder: …]\", exactly while its template says placeholder: true", () => {
    // With the facts all known, only the template's own wording can leave a mark.
    for (const kind of Object.values(EMAIL_KIND)) {
      const { subject, body } = buildEmailDraft(kind, FACTS);
      assertEqual(hasPlaceholder(subject) || hasPlaceholder(body), EMAIL_TEMPLATES[kind].placeholder === true, kind);
    }
  });

  it('a draft is plain text with "\\n" line breaks (buildBulkEmail makes them CRLF), and has no leftover ${…}', () => {
    for (const kind of Object.values(EMAIL_KIND)) {
      const { subject, body } = buildEmailDraft(kind, FACTS);
      assert(!subject.includes('\n'), `${kind}: one-line subject`);
      assert(body.includes('\n') && !body.includes('\r'), kind);
      assert(!/\$\{|<[a-z]/i.test(subject + body), `${kind}: no template syntax or markup`);
    }
  });

  it('an unknown kind of email throws', () => {
    assertThrows(() => buildEmailDraft('newsletter', FACTS), RangeError);
  });

  it('hasPlaceholder finds the mark wherever it is, and nothing else', () => {
    assertEqual(PLACEHOLDER_MARK, '[Placeholder:');
    assertEqual(hasPlaceholder('Hi,\n\n[Placeholder: a nudge]\n'), true);
    assertEqual(hasPlaceholder('[Placeholder: x]'), true);
    assertEqual(hasPlaceholder('Hi all, see you there [soon]'), false);
    assertEqual(hasPlaceholder(''), false);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The database                                                           */
/* ------------------------------------------------------------------------- */

describe('admin emails: loadEmailData', () => {
  it("asks for this year, that year's settings and the guest list, naming the columns", async () => {
    const client = createFakeClient();
    const data = await loadEmailData(client);
    assertEqual(data.year, YEAR);
    assertEqual(data.eventDate, EVENT_DATE);
    assertEqual(
      data.guests.map((row) => row.id),
      GUESTS.map((row) => row.id)
    );

    const [settings] = client.ofKind('settings');
    assertEqual(settings.table, 'event_settings');
    assert(settings.steps.some((step) => step[0] === 'select' && step[1] === THEME_COLUMNS), 'reads the Theme panel\'s columns');
    assert(settings.steps.some((step) => step[0] === 'eq' && step[1] === 'year' && step[2] === YEAR), "this year's row");
    const [guests] = client.ofKind('guests');
    assertEqual(guests.rpc, 'admin_list_users');
    assertEqual(guests.steps, [['select', GUEST_COLUMNS]], "the Invitations panel's columns, which include the address");
    assert(GUEST_COLUMNS.split(',').includes('email'), 'the address is among them');
  });

  it('gives a null date when nothing is set for this year yet', async () => {
    const data = await loadEmailData(createFakeClient({ settings: [{ data: null, error: null }] }));
    assertEqual(data.eventDate, null);
    assertEqual(data.year, YEAR);
  });

  it('rejects with the error as it came when the guest list or the settings fail', async () => {
    const refused = { code: '42501', message: 'permission denied' };
    const guestsFailed = await assertRejects(() => loadEmailData(createFakeClient({ guests: [{ data: null, error: refused }] })));
    assertEqual(guestsFailed, refused);
    const yearFailed = await assertRejects(() => loadEmailData(createFakeClient({ year: [{ data: null, error: refused }] })));
    assertEqual(yearFailed, refused);
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The panel                                                              */
/* ------------------------------------------------------------------------- */

describe('admin emails: the panel', () => {
  it('says it is loading until the guest list arrives, then shows both emails', async () => {
    const hold = deferred();
    const panel = renderEmailsPanel(panelContext({ client: createFakeClient({ guests: [hold.promise] }) }), {
      confirm: fakeConfirm(),
      open: fakeOpen(),
      clipboard: fakeClipboard(),
    });
    assert(panel.querySelector('[data-state="loading"]'), 'loading');
    assertEqual(panel.querySelector('form'), null, 'no form yet');
    hold.resolve({ data: GUESTS.map((row) => ({ ...row })), error: null });
    await waitFor(() => !panel.querySelector('[data-state="loading"]'), 'loaded');
    assertEqual(
      [...panel.querySelectorAll('.admin-emails-section h3')].map((heading) => heading.textContent),
      [EMAILS_TEXT[EMAIL_KIND.RSVP_FOLLOWUP].HEADING, EMAILS_TEXT[EMAIL_KIND.EVENT_REMINDER].HEADING]
    );
    assertEqual(EMAILS_TEXT[EMAIL_KIND.RSVP_FOLLOWUP].HEADING, 'RSVP follow-up');
    assertEqual(EMAILS_TEXT[EMAIL_KIND.EVENT_REMINDER].HEADING, 'Event reminder');
  });

  it('says up front that the email opens in the mail app with everyone in BCC, and nothing goes until Send there', async () => {
    const { panel } = await renderLoaded();
    const intro = panel.querySelector('.admin-emails-intro').textContent;
    assert(/BCC/.test(intro) && /Send/.test(intro), intro);
  });

  it('each section is a region named by its heading', async () => {
    const { panel } = await renderLoaded();
    for (const kind of Object.values(EMAIL_KIND)) {
      const { section, heading } = sectionOf(panel, kind);
      assertEqual(section.getAttribute('aria-labelledby'), heading.id);
    }
  });

  it('shows the count and the list of who gets each email, names and addresses, before anything is sent', async () => {
    const { panel } = await renderLoaded();
    const followUp = sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP);
    assertEqual(followUp.names, FOLLOW_UP_NAMES);
    assertEqual(followUp.emails, ['bea@example.com', 'zoe@example.com']);
    assertEqual(followUp.count.textContent, INVITATIONS_TEXT.nonResponderCount(2), "the Invitations panel's wording");

    const reminder = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    assertEqual(reminder.names, REMINDER_NAMES);
    assertEqual(reminder.emails, REMINDER_EMAILS);
    assertEqual(reminder.count.textContent, EMAILS_TEXT[EMAIL_KIND.EVENT_REMINDER].count(3));
    assert(/3/.test(reminder.count.textContent), reminder.count.textContent);
  });

  it("marks a follow-up recipient who signed in but hasn't sent the registration form, as the Invitations panel does", async () => {
    const { panel } = await renderLoaded();
    const { section } = sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP);
    const people = [...section.querySelectorAll('.admin-emails-person')];
    const bea = people.find((person) => person.textContent.includes('bea@example.com'));
    const zoe = people.find((person) => person.textContent.includes('zoe@example.com'));
    assertEqual(bea.querySelector('.admin-emails-person-note')?.textContent, INVITATIONS_TEXT.NOT_REGISTERED);
    assertEqual(zoe.querySelector('.admin-emails-person-note'), null);
  });

  it('counts one guest in the singular', () => {
    assertEqual(EMAILS_TEXT[EMAIL_KIND.EVENT_REMINDER].count(1), '1 guest is coming.');
    assertEqual(EMAILS_TEXT[EMAIL_KIND.EVENT_REMINDER].count(18), '18 guests are coming.');
    assertEqual(EMAILS_TEXT.sendLabel(1), 'Email 1 guest');
    assertEqual(EMAILS_TEXT.sendLabel(18), 'Email 18 guests');
  });

  it('prefills each subject and message from its template, with the event date and the site address', async () => {
    const { panel } = await renderLoaded();
    for (const kind of Object.values(EMAIL_KIND)) {
      const { subject, body } = sectionOf(panel, kind);
      const draft = buildEmailDraft(kind, { year: YEAR, eventDate: EVENT_DATE, siteUrl: LOCAL_SITE });
      assertEqual(subject.value, draft.subject, kind);
      assertEqual(body.value, draft.body, kind);
      assert(body.value.includes(EVENT_DATE_TEXT) && body.value.includes(LOCAL_SITE), kind);
    }
  });

  it('the subject and message are labelled, editable fields', async () => {
    const { panel } = await renderLoaded();
    for (const kind of Object.values(EMAIL_KIND)) {
      const { section, subject, body } = sectionOf(panel, kind);
      for (const field of [subject, body]) {
        assert(!field.readOnly && !field.disabled, `${kind}: ${field.name} can be edited`);
        const label = section.querySelector(`label[for="${field.id}"]`);
        assert(label && label.textContent.trim() !== '', `${kind}: ${field.name} has a label`);
      }
    }
  });

  it('Send names how many guests it goes to, and asks first, naming the email and the count', async () => {
    const { panel, confirm } = await renderLoaded({ confirm: fakeConfirm(false) });
    const { form, send } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    assertEqual(send.textContent, EMAILS_TEXT.sendLabel(3));
    assertEqual(send.disabled, false);
    submit(form);
    assertEqual(confirm.asked.length, 1, 'asked once');
    assert(confirm.asked[0].includes('event reminder') && confirm.asked[0].includes('3 guests'), confirm.asked[0]);
    assert(/BCC/.test(confirm.asked[0]), 'says everyone goes in BCC');
  });

  it('cancelling the question opens nothing and shows nothing', async () => {
    const { panel, confirm, open } = await renderLoaded({ confirm: fakeConfirm(false) });
    const { form, feedback, result } = sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP);
    submit(form);
    assertEqual(confirm.asked.length, 1);
    assertEqual(open.opened, [], 'nothing opened');
    assertEqual(feedback.textContent, '');
    assertEqual(result.hidden, true);
  });

  it('confirming opens a mailto: link with exactly the recipients in BCC and the subject and message as shown', async () => {
    const { panel, open } = await renderLoaded();
    const { form, subject, body, feedback, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    submit(form);
    assertEqual(open.opened.length, 1, 'opened once');
    const { path, fields } = parseMailto(open.opened[0]);
    assertEqual(path, 'mailto:', 'nobody in To');
    assertEqual(fields.bcc.split(','), REMINDER_EMAILS);
    assertEqual(fields.subject, subject.value);
    assertEqual(fields.body, body.value.replaceAll('\n', '\r\n'));
    assert(fields.body.includes(LOCAL_SITE), 'the site address made it into the email');
    assertEqual(feedback.textContent, EMAILS_TEXT.OPENED);
    assertEqual(feedback.dataset.tone, 'success');
    assertEqual(result.hidden, false);
  });

  it('the follow-up goes only to the non-responders', async () => {
    const { panel, open } = await renderLoaded();
    submit(sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP).form);
    assertEqual(parseMailto(open.opened[0]).fields.bcc.split(','), ['bea@example.com', 'zoe@example.com']);
  });

  it('sends what the admin edited, trimmed, not the template', async () => {
    const { panel, open } = await renderLoaded();
    const { form, subject, body } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    type(subject, '  See you Saturday!  ');
    type(body, '\nBring snacks & dice.\nDoors open at 10.\n\n');
    submit(form);
    const { fields } = parseMailto(open.opened[0]);
    assertEqual(fields.subject, 'See you Saturday!');
    assertEqual(fields.body, 'Bring snacks & dice.\r\nDoors open at 10.');
  });

  it('after opening, offers the link again and copy and paste, in case no mail app opened', async () => {
    const { panel, open, clipboard } = await renderLoaded();
    const { form, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    submit(form);
    const again = result.querySelector('a.admin-emails-open-again');
    assertEqual(again.getAttribute('href'), open.opened[0]);
    const copyBlock = result.querySelector('.admin-emails-copy');
    assertEqual(copyBlock.hidden, true, 'copy and paste waits until asked for');
    await attached(panel, async () => {
      buttonIn(result, EMAILS_TEXT.COPY_INSTEAD).click();
      assertEqual(copyBlock.hidden, false);
      assertEqual(copyBlock.querySelector('[data-copy="recipients"]').value, REMINDER_EMAILS.join(', '));
      buttonIn(copyBlock, EMAILS_TEXT.COPY_RECIPIENTS).click();
      await settle();
      assertEqual(clipboard.written, [REMINDER_EMAILS.join(', ')]);
    });
  });

  it("when the link would be too long, nothing opens: the addresses, subject and message are shown to copy, each with Copy", async () => {
    const client = createFakeClient({ guests: [{ data: CROWD.map((row) => ({ ...row })), error: null }] });
    const { panel, confirm, open, clipboard } = await renderLoaded({ context: panelContext({ client }) });
    const { form, subject, body, feedback, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    const emails = CROWD.map((row) => row.email).sort();
    assert(emails.join(',').length > MAX_MAILTO_LENGTH, 'the crowd is too big for one link');
    submit(form);
    assertEqual(confirm.asked.length, 1, 'still asks first');
    assertEqual(open.opened, [], 'no link opened');
    assertEqual(feedback.textContent, EMAILS_TEXT.TOO_LONG);
    assertEqual(result.hidden, false);
    const copyBlock = result.querySelector('.admin-emails-copy');
    assertEqual(copyBlock.hidden, false);
    assertEqual(result.querySelector('a.admin-emails-open-again'), null, 'no link to open');
    const recipients = copyBlock.querySelector('[data-copy="recipients"]');
    assertEqual(recipients.value.split(', ').sort(), emails);
    assertEqual(copyBlock.querySelector('[data-copy="subject"]').value, subject.value);
    assertEqual(copyBlock.querySelector('[data-copy="body"]').value, body.value);
    for (const field of copyBlock.querySelectorAll('[data-copy]')) {
      assert(field.readOnly, `${field.dataset.copy} is read-only`);
      assert(copyBlock.querySelector(`label[for="${field.id}"]`), `${field.dataset.copy} is labelled`);
    }
    await attached(panel, async () => {
      buttonIn(copyBlock, EMAILS_TEXT.COPY_SUBJECT).click();
      await settle();
      buttonIn(copyBlock, EMAILS_TEXT.COPY_BODY).click();
      await settle();
      assertEqual(clipboard.written, [subject.value, body.value]);
      assert(copyBlock.textContent.includes(EMAILS_TEXT.COPIED), 'says it was copied');
    });
  });

  it('where the clipboard refuses, the text is selected for Ctrl+C instead', async () => {
    const client = createFakeClient({ guests: [{ data: CROWD.map((row) => ({ ...row })), error: null }] });
    const { panel } = await renderLoaded({ context: panelContext({ client }), clipboard: fakeClipboard({ refuse: true }) });
    const { form, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    submit(form);
    await attached(panel, async () => {
      const copyBlock = result.querySelector('.admin-emails-copy');
      await captureConsole('warn', async () => {
        buttonIn(copyBlock, EMAILS_TEXT.COPY_RECIPIENTS).click();
        await settle();
      });
      const field = copyBlock.querySelector('[data-copy="recipients"]');
      assertEqual(document.activeElement, field, 'the addresses are focused');
      assertEqual(field.selectionStart, 0);
      assertEqual(field.selectionEnd, field.value.length, 'and selected');
      assert(copyBlock.textContent.includes(EMAILS_TEXT.SELECTED), 'says to press Ctrl+C');
    });
  });

  it("buildBulkEmail's RangeError for an address that can't be used is shown, and nothing is asked or opened", async () => {
    const bad = 'pat,sam@example.com';
    const client = createFakeClient({ guests: [{ data: [...GUESTS, guest({ id: 'bad', name: 'Pat', email: bad, rsvp: 'attending' })], error: null }] });
    const { panel, confirm, open } = await renderLoaded({ context: panelContext({ client }) });
    const { form, feedback, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    const warnings = await captureConsole('warn', () => submit(form));
    assert(feedback.textContent.includes(`This isn't an email address that can be used: "${bad}"`), feedback.textContent);
    assertEqual(feedback.dataset.tone, 'error');
    assertEqual(confirm.asked, [], 'nothing asked');
    assertEqual(open.opened, [], 'nothing opened');
    assertEqual(result.hidden, true);
    assertEqual(warnings.length, 1, 'logged');
  });

  it('with nobody to send to, says so and Send is disabled; a submit anyway asks and opens nothing', async () => {
    const everyoneAnswered = GUESTS.filter((row) => row.rsvp !== 'no_response');
    const client = createFakeClient({ guests: [{ data: everyoneAnswered, error: null }] });
    const { panel, confirm, open } = await renderLoaded({ context: panelContext({ client }) });
    const { form, send, count, names, feedback } = sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP);
    assertEqual(send.disabled, true);
    assertEqual(send.textContent, EMAILS_TEXT.sendLabel(0));
    assertEqual(count.textContent, EMAILS_TEXT[EMAIL_KIND.RSVP_FOLLOWUP].NONE);
    assertEqual(names, []);
    submit(form);
    assertEqual(confirm.asked, []);
    assertEqual(open.opened, []);
    assertEqual(feedback.textContent, '');
    // The other email is unaffected.
    assertEqual(sectionOf(panel, EMAIL_KIND.EVENT_REMINDER).send.disabled, false);
  });

  it("with nobody coming yet, the reminder says so and can't be sent", async () => {
    const client = createFakeClient({ guests: [{ data: GUESTS.filter((row) => row.rsvp !== 'attending'), error: null }] });
    const { panel } = await renderLoaded({ context: panelContext({ client }) });
    const { send, count } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    assertEqual(send.disabled, true);
    assertEqual(count.textContent, EMAILS_TEXT[EMAIL_KIND.EVENT_REMINDER].NONE);
  });

  it('a blank subject or message is pointed out by its field, with focus on the first, and nothing is asked', async () => {
    const { panel, confirm, open } = await renderLoaded();
    const { form, subject, body } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    await attached(panel, async () => {
      type(subject, '   ');
      type(body, '  \n ');
      submit(form);
      assertEqual(confirm.asked, []);
      assertEqual(open.opened, []);
      assertEqual(subject.getAttribute('aria-invalid'), 'true');
      assertEqual(body.getAttribute('aria-invalid'), 'true');
      const subjectError = document.getElementById(describedBy(subject).at(-1));
      assertEqual(subjectError.textContent, EMAILS_TEXT.SUBJECT_REQUIRED);
      assertEqual(document.getElementById(describedBy(body).at(-1)).textContent, EMAILS_TEXT.BODY_REQUIRED);
      assertEqual(document.activeElement, subject);

      type(subject, 'Hello');
      type(body, 'Hi all');
      submit(form);
      assertEqual(confirm.asked.length, 1, 'fixed, it asks');
      assertEqual(subject.getAttribute('aria-invalid'), null);
    });
  });

  it('warns while the subject or message still has "[Placeholder: …]" text, and the question says so too', async () => {
    const { panel, confirm } = await renderLoaded();
    const { form, subject, body, warning } = sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP);
    const marked = hasPlaceholder(subject.value) || hasPlaceholder(body.value);
    assertEqual(warning.hidden, !marked, 'shown exactly while the draft is marked');
    type(body, 'Hi, [Placeholder: say something]');
    assertEqual(warning.hidden, false);
    assertEqual(warning.textContent, EMAILS_TEXT.PLACEHOLDER_WARNING);
    submit(form);
    assert(confirm.asked[0].includes(EMAILS_TEXT.PLACEHOLDER_QUESTION), confirm.asked[0]);

    type(subject, 'Are you coming?');
    type(body, 'Hi, let us know if you are coming.');
    assertEqual(warning.hidden, true, 'gone once replaced');
    submit(form);
    assert(!confirm.asked[1].includes(EMAILS_TEXT.PLACEHOLDER_QUESTION), confirm.asked[1]);
  });

  it('editing after opening clears the result, which no longer matches the form', async () => {
    const { panel } = await renderLoaded();
    const { form, body, feedback, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    submit(form);
    assertEqual(result.hidden, false);
    type(body, `${body.value} And bring a friend.`);
    assertEqual(feedback.textContent, '');
    assertEqual(result.hidden, true);
  });

  it("a browser that refuses to open the link says so and still offers the link and copy and paste", async () => {
    const refusing = () => {
      throw new DOMException('Blocked', 'SecurityError');
    };
    const { panel } = await renderLoaded({ open: refusing });
    const { form, feedback, result } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    const errors = await captureConsole('error', () => submit(form));
    assertEqual(errors.length, 1, 'logged');
    assertEqual(feedback.textContent, EMAILS_TEXT.OPEN_FAILED);
    assertEqual(result.hidden, false);
    assert(result.querySelector('a.admin-emails-open-again'), 'the link');
    assert(buttonIn(result, EMAILS_TEXT.COPY_INSTEAD), 'copy and paste');
  });

  it('with no event date set, says so with a link to the Theme panel, and the drafts carry the marked gap', async () => {
    const client = createFakeClient({ settings: [{ data: null, error: null }] });
    const { panel } = await renderLoaded({ context: panelContext({ client }) });
    const notice = panel.querySelector('.admin-emails-notice');
    assert(notice, 'a notice');
    assertEqual(notice.querySelector('a')?.getAttribute('href'), THEME_PANEL_HASH);
    for (const kind of Object.values(EMAIL_KIND)) {
      const { body, warning } = sectionOf(panel, kind);
      assert(hasPlaceholder(body.value), kind);
      assertEqual(warning.hidden, false, kind);
    }
  });

  it('with the date set, there is no such notice', async () => {
    const { panel } = await renderLoaded();
    assertEqual(panel.querySelector('.admin-emails-notice'), null);
  });

  it('shows names and addresses from the database as text, never as HTML', async () => {
    const client = createFakeClient({
      guests: [{ data: [guest({ name: '<b>Bold</b> & co', email: 'b@example.com', rsvp: 'attending' })], error: null }],
    });
    const { panel } = await renderLoaded({ context: panelContext({ client }) });
    const { names } = sectionOf(panel, EMAIL_KIND.EVENT_REMINDER);
    assertEqual(names, ['<b>Bold</b> & co']);
    assertEqual(panel.querySelector('.admin-emails-people b'), null);
  });

  it('a failed load says so, logs it, and Try again loads it again', async () => {
    const client = createFakeClient({
      guests: [{ data: null, error: { code: '42501', message: 'permission denied' } }, { data: GUESTS.map((row) => ({ ...row })), error: null }],
    });
    let panel;
    const errors = await captureConsole('error', async () => {
      panel = renderEmailsPanel(panelContext({ client }), { confirm: fakeConfirm(), open: fakeOpen(), clipboard: fakeClipboard() });
      await waitFor(() => panel.querySelector('[role="alert"]'), 'the failure');
    });
    assertEqual(errors.length, 1, 'logged once');
    const alert = panel.querySelector('.admin-emails-load-error[role="alert"]');
    assert(alert.textContent.includes(EMAILS_TEXT.LOAD_FAILED), alert.textContent);
    assertEqual(panel.querySelector('form'), null, 'no form to send from');
    buttonIn(alert, EMAILS_TEXT.TRY_AGAIN).click();
    await waitFor(() => panel.querySelectorAll('form').length === 2, 'both forms after trying again');
    assertEqual(panel.querySelector('[role="alert"]'), null);
  });

  it('after the admin leaves, a late answer changes nothing', async () => {
    const hold = deferred();
    const context = panelContext({ client: createFakeClient({ guests: [hold.promise] }) });
    const panel = renderEmailsPanel(context, { confirm: fakeConfirm(), open: fakeOpen(), clipboard: fakeClipboard() });
    context.leave();
    hold.resolve({ data: GUESTS, error: null });
    await settle();
    await settle();
    assertEqual(panel.querySelector('form'), null, 'no form');
    assert(panel.querySelector('[data-state="loading"]'), 'still as it was left');
  });

  it('after the admin leaves, a late failure changes nothing and logs nothing', async () => {
    const hold = deferred();
    const context = panelContext({ client: createFakeClient({ guests: [hold.promise] }) });
    const panel = renderEmailsPanel(context, { confirm: fakeConfirm(), open: fakeOpen(), clipboard: fakeClipboard() });
    context.leave();
    const errors = await captureConsole('error', async () => {
      hold.resolve({ data: null, error: { message: 'too late' } });
      await settle();
      await settle();
    });
    assertEqual(errors.length, 0);
    assertEqual(panel.querySelector('[role="alert"]'), null);
  });

  it("without app.js's baseUrl, uses this page's address for the site", async () => {
    const context = panelContext();
    delete context.baseUrl;
    const { panel } = await renderLoaded({ context });
    const here = `${location.origin}${location.pathname}`;
    assert(sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP).body.value.includes(here), 'the page address');
  });
});

/* ------------------------------------------------------------------------- */
/* 5. In admin.js, and on a phone                                            */
/* ------------------------------------------------------------------------- */

describe('admin emails: in the admin page', () => {
  it("#/admin/emails shows this panel, not a placeholder, under the shell's one heading", async () => {
    const entry = ADMIN_PANELS.find((panel) => panel.key === 'emails');
    assertEqual(entry.render, renderEmailsPanel);
    const view = renderAdmin(panelContext({ subpath: undefined }));
    const card = view.querySelector('.admin-panel[data-admin-panel="emails"]');
    assert(card, 'the Emails panel is open');
    assertEqual(card.querySelector('.placeholder'), null, 'no placeholder');
    await waitFor(() => card.querySelectorAll('form').length === 2, 'both forms');
    assertEqual(card.querySelectorAll('h2').length, 1, "only the shell's heading");
  });
});

describe('admin emails: layout', () => {
  /**
   * Renders the loaded panel in an iframe of the given width with styles.css,
   * inside the card admin.js puts it in, with the event reminder in copy mode
   * (the most there is to show), and measures it.
   */
  async function panelAt(width) {
    const client = createFakeClient({ guests: [{ data: [...GUESTS, ...CROWD].map((row) => ({ ...row })), error: null }] });
    const { panel } = await renderLoaded({ context: panelContext({ client }) });
    submit(sectionOf(panel, EMAIL_KIND.EVENT_REMINDER).form);
    submit(sectionOf(panel, EMAIL_KIND.RSVP_FOLLOWUP).form);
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
      const visible = (element) => element.getClientRects().length > 0;
      return {
        pageOverflows: doc.documentElement.scrollWidth > width,
        buttonHeights: [...panel.querySelectorAll('button')].filter(visible).map((button) => button.getBoundingClientRect().height),
        fieldsFit: [...panel.querySelectorAll('input, textarea')].filter(visible).every((field) => field.getBoundingClientRect().right <= width),
        messageRows: sectionOf(panel, EMAIL_KIND.EVENT_REMINDER).body.getBoundingClientRect().height,
        // Each field's width against its form's, and the Send button's.
        widths: Object.values(EMAIL_KIND).map((kind) => {
          const { form, subject, body, send } = sectionOf(panel, kind);
          const width = (element) => element.getBoundingClientRect().width;
          return { form: width(form), subject: width(subject), body: width(body), send: width(send) };
        }),
      };
    } finally {
      frame.remove();
    }
  }

  it('on a phone nothing is wider than the screen, and every button is a 44px touch target', async () => {
    const { pageOverflows, buttonHeights, fieldsFit } = await panelAt(PHONE_WIDTH_PX);
    assertEqual(pageOverflows, false, 'nothing is wider than the phone');
    assertEqual(fieldsFit, true, 'every field fits');
    assert(buttonHeights.length >= 4, `measured ${buttonHeights.length} buttons`);
    for (const height of buttonHeights) {
      assert(height >= MIN_TOUCH_TARGET_PX, `a button is ${height}px tall`);
    }
  });

  it('the subject and message fill the form, and the button keeps its own width', async () => {
    const { widths } = await panelAt(PHONE_WIDTH_PX);
    for (const { form, subject, body, send } of widths) {
      assert(Math.abs(subject - form) < 1, `the subject is ${subject}px in a ${form}px form`);
      assert(Math.abs(body - form) < 1, `the message is ${body}px in a ${form}px form`);
      assert(send < form * 0.75, `the button is ${send}px in a ${form}px form, not stretched across it`);
    }
  });

  it('the message box is tall enough to read a short email without scrolling', async () => {
    const { messageRows } = await panelAt(PHONE_WIDTH_PX);
    assert(messageRows >= 160, `the message box is ${messageRows}px tall`);
  });
});
