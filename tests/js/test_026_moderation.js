/**
 * tests/js/test_026_moderation.js: the admin's message moderation (ISSUE-026,
 * ADR-039). Who may delete, and what a delete takes with it, are checked in
 * the database by tests/db/test_026_moderation.sql.
 *
 * Covers:
 *  1. deleteMessage: the request, and "no row back" counted as a failure.
 *  2. On the board: a Delete button on every message for the admin only;
 *     confirming, cancelling, success, failure, one request at a time, and
 *     where focus goes once the message is gone.
 *  3. The admin panel's Messages section: this year's messages with Delete,
 *     in place of the placeholder.
 *  4. The look, with the real stylesheet.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { MODERATION_TEXT, deleteMessage, renderDeleteControl } from '../../public/js/moderation.js';
import { MODERATION_PANEL_TEXT, renderModerationPanel } from '../../public/js/admin-messages.js';
import { renderBoard, renderMessage } from '../../public/js/messages.js';
import { renderMeeple } from '../../public/js/meeples.js';
import { renderAdmin } from '../../public/js/admin.js';
import { FORMER_MEMBER } from '../../public/js/feed.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;
const YEAR = 2025;

const ADMIN = Object.freeze({ id: '1a1a1a1a-2222-4c3d-8e9f-000000000026', name: 'Wiley', role: ROLE.ADMIN });
const MEMBER = Object.freeze({ id: '2b2b2b2b-2222-4c3d-8e9f-000000000026', name: 'Alex', role: ROLE.USER });

/** Three messages, newest first, one by a removed member. */
const MESSAGES = Object.freeze([
  Object.freeze({
    id: 'aaaaaaaa-0000-4000-8000-000000000026',
    text: 'Who is bringing Catan?',
    created_at: '2025-02-14T20:25:00.123456+00:00',
    author: Object.freeze({ id: '7a7a7a7a-1111-4a3b-9c1d-000000000026', name: 'Sam', flag_url: null }),
    likes: [],
  }),
  Object.freeze({
    id: 'bbbbbbbb-0000-4000-8000-000000000026',
    text: 'Spam, spam, spam',
    created_at: '2025-02-14T19:00:00.5+00:00',
    author: null,
    likes: [],
  }),
  Object.freeze({
    id: 'cccccccc-0000-4000-8000-000000000026',
    text: 'Ticket to Ride is going to crush it this year',
    created_at: '2025-02-13T09:00:00.5+00:00',
    author: Object.freeze({ id: '8b8b8b8b-1111-4a3b-9c1d-000000000026', name: 'Priya', flag_url: null }),
    likes: [],
  }),
]);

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
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * A stand-in client that answers the way PostgREST would.
 *   rpc('current_event_year')      → YEAR
 *   from('messages') select        → the remaining `rows` (one page; the tests have fewer than 20)
 *   from('messages') delete        → the deleted id back, or each of `deleteResults` in turn
 *                                    ({ data, error }); `hold` delays the answer
 * Other tables (the sidebar, the feed) answer "nothing yet".
 */
function createFakeClient({ rows = MESSAGES, deleteResults = [], hold = null } = {}) {
  const remaining = rows.map((row) => ({ ...row }));
  const deletes = [];
  const selects = [];
  const results = [...deleteResults];

  const answerDelete = (request) => {
    deletes.push(request);
    const scripted = results.shift();
    if (scripted) {
      return scripted;
    }
    const index = remaining.findIndex((row) => row.id === request.filters.id);
    if (index === -1) {
      return { data: [], error: null };
    }
    remaining.splice(index, 1);
    return { data: [{ id: request.filters.id }], error: null };
  };

  return {
    deletes,
    selects,
    rpc(name) {
      const answer = () => {
        assertEqual(name, 'current_event_year', 'only current_event_year is called');
        return { data: YEAR, error: null };
      };
      return { then: (resolve, reject) => Promise.resolve().then(answer).then(resolve, reject) };
    },
    from(table) {
      const request = { table, filters: {}, order: [] };
      const builder = {
        select: (columns) => {
          request.columns = columns;
          return builder;
        },
        eq: (column, value) => {
          request.filters[column] = value;
          return builder;
        },
        order: (column, { ascending }) => {
          request.order.push(`${column} ${ascending ? 'asc' : 'desc'}`);
          return builder;
        },
        limit: (count) => {
          request.limit = count;
          return builder;
        },
        or: (filter) => {
          request.or = filter;
          return builder;
        },
        delete: () => {
          request.delete = true;
          return builder;
        },
        insert: () => builder,
        single: async () => ({ data: null, error: { message: 'not expected in these tests' } }),
        maybeSingle: async () => ({ data: null, error: null }),
        then: (resolve, reject) => {
          if (table !== 'messages') {
            return Promise.resolve({ data: [], error: null }).then(resolve, reject);
          }
          if (request.delete) {
            return Promise.resolve(hold?.promise)
              .then(() => answerDelete(request))
              .then(resolve, reject);
          }
          selects.push(request);
          // The keyset cursor would ask for older rows; one page holds them all here.
          const data = request.or ? [] : remaining.filter(() => request.filters.event_year === YEAR);
          return Promise.resolve({ data, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

/** An IntersectionObserver that never fires: the first page loads on start. */
const quietObserver = () => ({ observe() {}, unobserve() {}, disconnect() {} });

/** A confirm() stand-in that answers `answer` and records each question. */
function fakeConfirm(answer) {
  const questions = [];
  const confirm = (question) => {
    questions.push(question);
    return answer;
  };
  return { confirm, questions };
}

/** The board as `profile` would see it, on the test page, with the first page loaded. */
async function boardFor(profile, { client = createFakeClient(), confirm = fakeConfirm(true).confirm } = {}) {
  const leaveCallbacks = [];
  const board = renderBoard(
    {
      doc: document,
      client,
      account: { state: ACCOUNT.MEMBER, profile },
      onLeave: (callback) => leaveCallbacks.push(callback),
    },
    { createObserver: quietObserver, confirm }
  );
  document.body.append(board);
  await settle();
  await settle();
  return {
    board,
    client,
    cleanUp: () => {
      leaveCallbacks.forEach((callback) => callback());
      board.remove();
    },
  };
}

const messageIds = (root) => [...root.querySelectorAll('[data-message-id]')].map((item) => item.dataset.messageId);
const deleteButtonOf = (root, id) => root.querySelector(`[data-message-id="${id}"] .moderation-delete-button`);
const feedbackOf = (root, id) => root.querySelector(`[data-message-id="${id}"] .moderation-feedback`);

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

/* ------------------------------------------------------------------------- */
/* 1. deleteMessage                                                          */
/* ------------------------------------------------------------------------- */

describe('moderation: deleteMessage', () => {
  it('deletes by id and asks for the id back', async () => {
    const client = createFakeClient();
    await deleteMessage(client, MESSAGES[0].id);
    assertEqual(client.deletes.length, 1);
    const [request] = client.deletes;
    assertEqual(request.table, 'messages');
    assertEqual(JSON.stringify(request.filters), JSON.stringify({ id: MESSAGES[0].id }), 'filtered to that one message, nothing else');
    assertEqual(request.columns, 'id', 'asks for the id back, to know a row was deleted');
  });

  it("rejects with Supabase's error when the delete fails", async () => {
    const error = { code: '42501', message: 'permission denied for table messages' };
    const client = createFakeClient({ deleteResults: [{ data: null, error }] });
    let caught = null;
    try {
      await deleteMessage(client, MESSAGES[0].id);
    } catch (thrown) {
      caught = thrown;
    }
    assert(caught === error, 'the PostgREST error as it came');
  });

  it('rejects when no row comes back: Row Level Security refused it, or it was already gone', async () => {
    const client = createFakeClient({ deleteResults: [{ data: [], error: null }] });
    let caught = null;
    try {
      await deleteMessage(client, MESSAGES[0].id);
    } catch (thrown) {
      caught = thrown;
    }
    assert(caught instanceof Error, 'an Error');
    assert(caught.message.includes(MESSAGES[0].id), caught.message);
  });
});

/* ------------------------------------------------------------------------- */
/* 2. On the board                                                           */
/* ------------------------------------------------------------------------- */

describe('moderation: on the board', () => {
  it('the admin gets a Delete button on every message, after the meeple', async () => {
    const { board, cleanUp } = await boardFor(ADMIN);
    try {
      assertEqual(messageIds(board).join(), MESSAGES.map((message) => message.id).join());
      for (const message of MESSAGES) {
        const button = deleteButtonOf(board, message.id);
        assert(button, `a Delete button on ${message.id}`);
        assertEqual(button.tagName, 'BUTTON');
        assertEqual(button.type, 'button', 'never submits anything');
        assertEqual(button.textContent, MODERATION_TEXT.DELETE);
        const actions = button.closest('.board-actions');
        assert(actions, 'in the message’s .board-actions row');
        assert(actions.firstElementChild.classList.contains('meeple'), 'the meeple comes first');
      }
      // Its accessible name says whose message it deletes; a removed author is "Former member".
      assertEqual(deleteButtonOf(board, MESSAGES[0].id).getAttribute('aria-label'), 'Delete the message by Sam');
      assertEqual(deleteButtonOf(board, MESSAGES[1].id).getAttribute('aria-label'), `Delete the message by ${FORMER_MEMBER}`);
    } finally {
      cleanUp();
    }
  });

  it('members get no Delete button', async () => {
    const { board, cleanUp } = await boardFor(MEMBER);
    try {
      assertEqual(messageIds(board).length, MESSAGES.length);
      assertEqual(board.querySelectorAll('.moderation-delete-button').length, 0);
      assert(board.querySelector('.meeple'), 'the meeples are still there');
    } finally {
      cleanUp();
    }
  });

  it('asks first, naming the author; cancelling sends no request and keeps the message', async () => {
    const asked = fakeConfirm(false);
    const { board, client, cleanUp } = await boardFor(ADMIN, { confirm: asked.confirm });
    try {
      deleteButtonOf(board, MESSAGES[0].id).click();
      await settle();
      assertEqual(asked.questions.length, 1);
      assertEqual(asked.questions[0], MODERATION_TEXT.CONFIRM('Sam'));
      assert(asked.questions[0].includes("can't be undone"), asked.questions[0]);
      assertEqual(client.deletes.length, 0, 'no request');
      assertEqual(messageIds(board).length, MESSAGES.length, 'the message stays');
    } finally {
      cleanUp();
    }
  });

  it('a confirmed delete removes the message from the page', async () => {
    const { board, client, cleanUp } = await boardFor(ADMIN);
    try {
      deleteButtonOf(board, MESSAGES[1].id).click();
      await waitFor(() => messageIds(board).length === MESSAGES.length - 1, 'the message to go');
      assertEqual(client.deletes.length, 1);
      assertEqual(client.deletes[0].filters.id, MESSAGES[1].id);
      assertEqual(messageIds(board).join(), [MESSAGES[0].id, MESSAGES[2].id].join());
    } finally {
      cleanUp();
    }
  });

  it("focus moves to the next message's Delete (or the previous one, at the end), not to the page", async () => {
    const { board, cleanUp } = await boardFor(ADMIN);
    try {
      const first = deleteButtonOf(board, MESSAGES[0].id);
      first.focus();
      first.click();
      await waitFor(() => messageIds(board).length === 2, 'the first message to go');
      assert(document.activeElement === deleteButtonOf(board, MESSAGES[1].id), 'the next message’s Delete has focus');

      const last = deleteButtonOf(board, MESSAGES[2].id);
      last.focus();
      last.click();
      await waitFor(() => messageIds(board).length === 1, 'the last message to go');
      assert(document.activeElement === deleteButtonOf(board, MESSAGES[1].id), 'the previous message’s Delete has focus');
    } finally {
      cleanUp();
    }
  });

  it('a failed delete keeps the message, says so, logs the error, and can be tried again', async () => {
    const error = { code: '08006', message: 'Failed to fetch' };
    const client = createFakeClient({ deleteResults: [{ data: null, error }] });
    const { board, cleanUp } = await boardFor(ADMIN, { client });
    try {
      const button = deleteButtonOf(board, MESSAGES[0].id);
      const errors = await captureErrors(async () => {
        button.click();
        await waitFor(() => feedbackOf(board, MESSAGES[0].id)?.textContent, 'the failure message');
      });
      assertEqual(messageIds(board).length, MESSAGES.length, 'the message stays');
      const feedback = feedbackOf(board, MESSAGES[0].id);
      assertEqual(feedback.textContent, MODERATION_TEXT.FAILED);
      assertEqual(feedback.getAttribute('role'), 'alert', 'announced as it appears');
      assertEqual(errors.length, 1, 'one console.error');
      assert(errors[0].includes(error), "Supabase's error is logged");
      assertEqual(button.textContent, MODERATION_TEXT.DELETE, 'the button is back to normal');

      button.click();
      await waitFor(() => messageIds(board).length === MESSAGES.length - 1, 'the retry to delete it');
      assertEqual(client.deletes.length, 2);
    } finally {
      cleanUp();
    }
  });

  it('no row back (already deleted elsewhere, or no longer an admin) is a failure, and the message stays', async () => {
    const client = createFakeClient({ deleteResults: [{ data: [], error: null }] });
    const { board, cleanUp } = await boardFor(ADMIN, { client });
    try {
      await captureErrors(async () => {
        deleteButtonOf(board, MESSAGES[0].id).click();
        await waitFor(() => feedbackOf(board, MESSAGES[0].id)?.textContent, 'the failure message');
      });
      assertEqual(messageIds(board).length, MESSAGES.length);
      assertEqual(feedbackOf(board, MESSAGES[0].id).textContent, MODERATION_TEXT.FAILED);
    } finally {
      cleanUp();
    }
  });

  it('presses while a delete is on its way are ignored: one question, one request', async () => {
    const hold = gate();
    const asked = fakeConfirm(true);
    const client = createFakeClient({ hold });
    const { board, cleanUp } = await boardFor(ADMIN, { client, confirm: asked.confirm });
    try {
      const button = deleteButtonOf(board, MESSAGES[0].id);
      button.click();
      await settle();
      assertEqual(button.textContent, MODERATION_TEXT.DELETING);
      assertEqual(button.getAttribute('aria-busy'), 'true');
      assert(!button.disabled, 'not disabled: a disabled button drops keyboard focus');
      button.click();
      button.click();
      await settle();
      assertEqual(asked.questions.length, 1, 'asked once');
      hold.open();
      await waitFor(() => messageIds(board).length === MESSAGES.length - 1, 'the message to go');
      assertEqual(client.deletes.length, 1, 'one request');
    } finally {
      cleanUp();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The admin panel's Messages section                                     */
/* ------------------------------------------------------------------------- */

/** The panel, as admin.js would draw it, on the test page with its first page loaded. */
async function panelWith({ client = createFakeClient(), confirm = fakeConfirm(true).confirm } = {}) {
  const leaveCallbacks = [];
  const panel = renderModerationPanel(
    {
      doc: document,
      client,
      account: { state: ACCOUNT.MEMBER, profile: ADMIN },
      onLeave: (callback) => leaveCallbacks.push(callback),
      subpath: [],
    },
    { createObserver: quietObserver, confirm }
  );
  document.body.append(panel);
  await settle();
  await settle();
  return {
    panel,
    client,
    leaveCallbacks,
    cleanUp: () => {
      leaveCallbacks.forEach((callback) => callback());
      panel.remove();
    },
  };
}

describe('moderation: the admin panel', () => {
  it("#/admin/messages shows the moderation list, not the placeholder", async () => {
    const view = renderAdmin({
      doc: document,
      client: createFakeClient(),
      account: { state: ACCOUNT.MEMBER, profile: ADMIN },
      route: { page: PAGE.ADMIN, subpath: ['messages'], known: true },
      retry() {},
      onLeave() {},
      logOut() {},
    });
    const panel = view.querySelector('.admin-panel[data-admin-panel="messages"]');
    assert(panel, 'the Messages panel is open');
    assertEqual(panel.querySelector('.placeholder'), null, 'no placeholder');
    assert(panel.querySelector('.moderation-panel'), 'the moderation list');
    await waitFor(() => panel.querySelectorAll('[data-message-id]').length === MESSAGES.length, 'the messages');
  });

  it("lists this year's messages, newest first, each with Delete, and no compose box or meeples", async () => {
    const { panel, client, cleanUp } = await panelWith();
    try {
      assert(panel.textContent.includes(MODERATION_PANEL_TEXT.INTRO), 'the intro says what deleting does');
      assertEqual(messageIds(panel).join(), MESSAGES.map((message) => message.id).join());
      assertEqual(panel.querySelectorAll('.moderation-delete-button').length, MESSAGES.length);
      assertEqual(panel.querySelector('form'), null, 'no compose box');
      assertEqual(panel.querySelector('.meeple'), null, 'no meeples');
      const [request] = client.selects;
      assertEqual(request.filters.event_year, YEAR, 'this year only');
      assertEqual(request.order.join(), 'created_at desc,id desc', 'newest first, with the keyset order');
      assert(!request.columns.includes('likes'), 'likes are not needed here');
      assert(request.columns.includes('author:users(id,name,flag_url)'), request.columns);
    } finally {
      cleanUp();
    }
  });

  it('deleting from the panel asks first and removes the message', async () => {
    const asked = fakeConfirm(true);
    const { panel, client, cleanUp } = await panelWith({ confirm: asked.confirm });
    try {
      deleteButtonOf(panel, MESSAGES[2].id).click();
      await waitFor(() => messageIds(panel).length === MESSAGES.length - 1, 'the message to go');
      assertEqual(asked.questions[0], MODERATION_TEXT.CONFIRM('Priya'));
      assertEqual(client.deletes[0].filters.id, MESSAGES[2].id);
    } finally {
      cleanUp();
    }
  });

  it('says so when there are no messages this year', async () => {
    const { panel, cleanUp } = await panelWith({ client: createFakeClient({ rows: [] }) });
    try {
      await waitFor(() => panel.textContent.includes(MODERATION_PANEL_TEXT.EMPTY), 'the empty text');
    } finally {
      cleanUp();
    }
  });

  it('leaving the panel stops its list', async () => {
    const { leaveCallbacks, cleanUp } = await panelWith();
    try {
      assertEqual(leaveCallbacks.length, 1, 'one teardown registered with onLeave');
    } finally {
      cleanUp();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 4. The look                                                               */
/* ------------------------------------------------------------------------- */

/**
 * One board message as the admin sees it (the meeple, then Delete), in a
 * 360 px iframe with styles.css and the given theme. It's drawn with
 * renderMessage rather than renderBoard: the board's scroller checks its
 * elements against this window's Element, which an iframe's aren't
 * (test_017's look tests do the same).
 */
async function inPhoneFrame(theme, check) {
  const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
  assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
  const frame = document.createElement('iframe');
  frame.style.width = `${PHONE_WIDTH_PX}px`;
  frame.style.height = '400px';
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.documentElement.dataset.theme = theme;
    const style = doc.createElement('style');
    style.textContent = await response.text();
    doc.head.append(style);
    const client = createFakeClient();
    const message = MESSAGES[0];
    const list = doc.createElement('ul');
    list.className = 'board-list';
    list.append(
      renderMessage(doc, message, new Date(), [
        renderMeeple(doc, { client, message, viewer: ADMIN }),
        renderDeleteControl(doc, { client, message, confirm: () => false, onDeleted() {} }),
      ])
    );
    doc.body.append(list);
    await check(doc, frame.contentWindow);
  } finally {
    frame.remove();
  }
}

/** The colour a token resolves to in this document, as getComputedStyle writes colours. */
function tokenColor(doc, win, token) {
  const probe = doc.createElement('span');
  probe.style.color = `var(${token})`;
  doc.body.append(probe);
  const color = win.getComputedStyle(probe).color;
  probe.remove();
  return color;
}

describe('moderation: the look', () => {
  for (const theme of ['light', 'dark']) {
    it(`${theme} theme: Delete is a 44px touch target beside the meeple, in the theme's red, on a phone`, async () => {
      await inPhoneFrame(theme, async (doc, win) => {
        const button = doc.querySelector('.moderation-delete-button');
        const meeple = doc.querySelector('.meeple-toggle');
        const box = button.getBoundingClientRect();
        assert(box.height >= MIN_TOUCH_TARGET_PX, `height ${box.height}`);
        assert(box.width >= MIN_TOUCH_TARGET_PX, `width ${box.width}`);
        assertEqual(Math.round(box.top), Math.round(meeple.getBoundingClientRect().top), 'on the same row as the meeple');
        assert(doc.documentElement.scrollWidth <= PHONE_WIDTH_PX, `nothing wider than the phone: ${doc.documentElement.scrollWidth}`);
        const red = tokenColor(doc, win, '--btn-secondary');
        assertEqual(win.getComputedStyle(button).color, red, "its text is the theme's red (--btn-secondary)");
        assertEqual(win.getComputedStyle(button).borderTopColor, red, 'and so is its outline');
      });
    });
  }

  it('a failure message goes on its own line under the buttons, inside the message, and Delete stays beside the meeple', async () => {
    await inPhoneFrame('light', async (doc) => {
      const feedback = doc.querySelector('.moderation-feedback');
      feedback.textContent = MODERATION_TEXT.FAILED;
      feedback.dataset.tone = 'error';
      assert(doc.documentElement.scrollWidth <= PHONE_WIDTH_PX, `nothing wider than the phone: ${doc.documentElement.scrollWidth}`);
      const item = doc.querySelector('.board-message').getBoundingClientRect();
      const message = feedback.getBoundingClientRect();
      assert(message.right <= item.right + 0.5, 'inside the message');
      const button = doc.querySelector('.moderation-delete-button').getBoundingClientRect();
      const meeple = doc.querySelector('.meeple-toggle').getBoundingClientRect();
      assertEqual(Math.round(button.top), Math.round(meeple.top), 'Delete is still on the meeple’s row');
      assert(message.top >= button.bottom - 0.5, 'the message is below the buttons');
    });
  });
});
