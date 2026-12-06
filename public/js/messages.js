/**
 * messages.js: the message board on the dashboard (ISSUE-016, ADR-033;
 * SPEC § Message Board). Meeple likes are meeples.js's (ISSUE-017, ADR-036);
 * the admin's Delete is moderation.js's (ISSUE-026, ADR-039).
 *
 * WHAT IT SHOWS
 *   A box to write a message, with a live character counter and a Post
 *   button, above this year's messages, newest first. Each message shows the
 *   author's flag (or the default avatar), their name, how long ago it was
 *   posted (the full date on hover) and the text, with its line breaks.
 *   Under the text is a row of controls (.board-actions): the meeple button
 *   and, for the admin only, Delete (moderation.js), which asks first and
 *   then takes the message off the board.
 *
 * THE 1,000-CHARACTER LIMIT
 *   Postgres checks it with char_length, which counts characters (code
 *   points). JavaScript's .length counts UTF-16 units, so an emoji is 2 there.
 *   validateMessage() counts code points instead, so 1,000 emoji are allowed
 *   here exactly when the database allows them. That's also why the textarea
 *   has no maxlength: browsers count it in UTF-16 units and would stop at 500
 *   emoji. Spaces and line breaks around a message are dropped before it's
 *   counted and saved, so a stray trailing newline never shows as a blank line.
 *
 * WHERE THE DATA COMES FROM
 *   The messages table, with the author embedded as author:users(id,name,
 *   flag_url). Row Level Security already limits members to the current
 *   event year (ADR-017), but the query also filters on event_year, so it
 *   matches the board's (event_year, created_at, id) index exactly. The year
 *   comes from current_event_year(), the same function the column default and
 *   the policies use, asked once per visit to the page. The author is null
 *   when the viewer can't see their profile: they were removed, and are shown
 *   as "Former member" with the default avatar. Each message also brings its
 *   likes (meeples.js's LIKES_COLUMNS), so the meeples need no request of
 *   their own.
 *
 * POSTING
 *   The insert sends only user_id (the member's own profile id) and the text:
 *   the database fills in the year and the time, and refuses them from the
 *   client (ADR-015). It returns the saved row, author included, which goes
 *   straight to the top of the list: no reload. If the first page is still
 *   loading when someone posts, it may come back with that message in it too,
 *   so each message id is shown once.
 *
 * SCROLLING
 *   20 at a time (util.js's createInfiniteScroll), with the page's own scroll.
 *   The feed scrolls in a box of its own so the board below it stays within
 *   reach on a phone; the board is the last thing on the page, so it can grow.
 *   Nothing is live (SPEC § Non-Goals): other people's new messages show on
 *   the next visit to the page.
 *
 * HOW IT FITS
 *   app.js's renderHome() puts renderBoard()'s element in the #message-board
 *   section, passing the view context. The context's onLeave() stops the
 *   scroller when the member leaves the page. Text goes in as text nodes,
 *   never as HTML (util.js's createElement).
 *
 * ADDING A CONTROL TO EVERY MESSAGE (as ISSUE-026's Delete does)
 *   messageControls() in renderBoard() makes each message's controls, and
 *   renderMessage() puts them in its .board-actions row, after the text. Add
 *   the new control to that list, and any columns it needs to
 *   MESSAGE_COLUMNS. A control keeps itself up to date: the board never
 *   redraws a message once it's shown.
 */

import {
  applyKeysetPage,
  avatarUrl,
  createElement as create,
  createInfiniteScroll,
  formatFullTimestamp,
  formatRelativeTime,
} from './util.js';
import { FORMER_MEMBER } from './feed.js';
import { LIKES_COLUMNS, renderMeeple } from './meeples.js';
import { removeMessageFromList, renderDeleteControl } from './moderation.js';
import { ROLE } from './router.js';

/** The most characters a message may have: messages_text_check in 001_schema.sql. */
export const MAX_MESSAGE_LENGTH = 1000;

/** Why a message can't be posted. */
export const MESSAGE_ERROR = Object.freeze({
  EMPTY: 'Write something first.',
  TOO_LONG: `Messages can be up to ${formatCount(MAX_MESSAGE_LENGTH)} characters.`,
});

/** The board's other words. */
export const BOARD_TEXT = Object.freeze({
  label: 'Post a message',
  post: 'Post',
  posting: 'Posting…',
  empty: 'No messages yet. Be the first to post!',
  postFailed: "Couldn't post your message. Check your connection, then try again.",
});

const MESSAGES_TABLE = 'messages';
/**
 * The board's columns: the message, its author, and its likes with each
 * liker's name (ISSUE-017). The insert asks for the same ones back, so a new
 * message renders like the rest.
 */
const MESSAGE_COLUMNS = `id,text,created_at,author:users(id,name,flag_url),${LIKES_COLUMNS}`;
const CURRENT_YEAR_RPC = 'current_event_year';

/** createInfiniteScroll's state once the list has ended (util.js's STATE.DONE). */
const SCROLL_DONE = 'done';

/** Pixel size of the avatar, so the list doesn't jump as images load. Matches .board-avatar in styles.css. */
const AVATAR_SIZE_PX = 40;

const ID = Object.freeze({
  INPUT: 'board-message',
  COUNTER: 'board-counter',
});

/**
 * Checks a message before it's posted.
 *
 * @param {string} text  What was typed.
 * @returns {{ok: true, value: string, length: number} | {ok: false, error: string, length: number}}
 *   `value` is the text to save, without the spaces and line breaks around it.
 *   `length` is its length in characters, as Postgres counts them; the
 *   counter shows it whether or not the message is valid.
 */
export function validateMessage(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  // Spreading a string splits it by code point, which is what char_length counts.
  const length = [...value].length;
  if (length === 0) {
    return { ok: false, error: MESSAGE_ERROR.EMPTY, length };
  }
  if (length > MAX_MESSAGE_LENGTH) {
    return { ok: false, error: MESSAGE_ERROR.TOO_LONG, length };
  }
  return { ok: true, value, length };
}

/**
 * One message.
 *
 * @param {Document} doc
 * @param {{id: string, text: string, created_at: string, author: {name: string, flag_url: string|null}|null}} message
 *   A row as the board's query returns it.
 * @param {Date} [now]  For "5 minutes ago". Tests pass a fixed one.
 * @param {Element[]} [controls]  Go in a .board-actions row after the text:
 *   the meeple (ISSUE-017) and, for the admin, Delete (ISSUE-026). With
 *   none, there's no row.
 * @returns {HTMLLIElement}
 */
export function renderMessage(doc, message, now = new Date(), controls = []) {
  const { author } = message;
  const actions = controls.length > 0 ? [create(doc, 'div', { class: 'board-actions' }, ...controls)] : [];
  return create(
    doc,
    'li',
    { class: 'board-message', 'data-message-id': message.id },
    create(doc, 'img', {
      class: 'board-avatar',
      src: avatarUrl(author?.flag_url),
      // The name beside it says who it is.
      alt: '',
      width: AVATAR_SIZE_PX,
      height: AVATAR_SIZE_PX,
    }),
    create(
      doc,
      'div',
      { class: 'board-body' },
      create(
        doc,
        'p',
        { class: 'board-meta' },
        create(doc, 'span', { class: 'board-author' }, author?.name ?? FORMER_MEMBER),
        create(
          doc,
          'time',
          { class: 'board-time', datetime: message.created_at, title: formatFullTimestamp(message.created_at) },
          formatRelativeTime(message.created_at, now)
        )
      ),
      // Line breaks are kept by CSS (white-space: pre-wrap on .board-text), not by markup.
      create(doc, 'p', { class: 'board-text' }, message.text),
      ...actions
    )
  );
}

/**
 * Renders the board and starts loading it.
 *
 * @param {object} context  From app.js's view context.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client, signed in as a member.
 * @param {{profile: {id: string, name: string, role: string}}} context.account  Posts and meeples go out as
 *   account.profile.id; the admin (role) also gets Delete on every message.
 * @param {(callback: () => void) => void} context.onLeave  Stops the scroller when the page goes.
 * @param {object} [options]
 * @param {Function} [options.createObserver]  Passed to createInfiniteScroll; tests pass a fake.
 * @param {(question: string) => boolean} [options.confirm]  Asks before a delete (default: the browser's confirm()).
 * @returns {HTMLElement}
 */
export function renderBoard(
  { doc, client, account, onLeave },
  { createObserver, confirm = (question) => globalThis.confirm(question) } = {}
) {
  const list = create(doc, 'ul', { class: 'board-list' });
  const sentinel = create(doc, 'div');
  // Ids already on the page. See POSTING in the header.
  const shown = new Set();
  let year = null;

  // Only the admin gets Delete. The database refuses anyone else's delete anyway (moderation.js, SECURITY).
  const isAdmin = account.profile.role === ROLE.ADMIN;
  /** A deleted message stays in `shown`, so a page that was already on its way can't bring it back. */
  const onDeleted = (messageId) => removeMessageFromList(list, messageId);

  /** Each message's controls, under its text. See ADDING A CONTROL in the header. */
  const messageControls = (message) => [
    renderMeeple(doc, { client, message, viewer: account.profile }),
    ...(isAdmin ? [renderDeleteControl(doc, { client, message, confirm, onDeleted })] : []),
  ];
  const renderOne = (message) => renderMessage(doc, message, new Date(), messageControls(message));

  const scroller = createInfiniteScroll({
    sentinel,
    text: { empty: BOARD_TEXT.empty },
    createObserver,
    async loadBatch(lastMessage, batchSize) {
      // Asked for again on Try again if it failed the first time.
      year ??= await loadCurrentYear(client);
      const query = client.from(MESSAGES_TABLE).select(MESSAGE_COLUMNS).eq('event_year', year);
      const { data, error } = await applyKeysetPage(query, { after: lastMessage, limit: batchSize });
      if (error) {
        throw error;
      }
      return data;
    },
    renderBatch(messages) {
      const fresh = messages.filter((message) => !shown.has(message.id));
      // Built in full first, so a bad message can't leave half a batch on the page.
      list.append(...fresh.map(renderOne));
      fresh.forEach((message) => shown.add(message.id));
    },
  });

  const showPosted = (message) => {
    if (shown.has(message.id)) {
      return;
    }
    if (scroller.state === SCROLL_DONE) {
      // The list had ended, perhaps with "No messages yet", which is no longer true.
      sentinel.replaceChildren();
    }
    list.prepend(renderOne(message));
    shown.add(message.id);
  };

  const form = renderComposer({ doc, client, account, onPosted: showPosted });
  onLeave(() => scroller.destroy());
  scroller.start();
  return create(doc, 'div', { class: 'board' }, form, list, sentinel);
}

/**
 * The current event year, from the same function the database uses. The
 * admin panel's Messages section (admin-messages.js) uses it too.
 *
 * @param {object} client  The Supabase client.
 * @returns {Promise<number>}
 * @throws The PostgREST error, or a TypeError if the answer isn't a year.
 */
export async function loadCurrentYear(client) {
  const { data, error } = await client.rpc(CURRENT_YEAR_RPC);
  if (error) {
    throw error;
  }
  if (!Number.isInteger(data)) {
    throw new TypeError(`${CURRENT_YEAR_RPC}() should return a year, got ${JSON.stringify(data)}`);
  }
  return data;
}

/**
 * The compose form: label, textarea, counter, Post, and a line for errors.
 * Post is enabled only while the text would be accepted.
 *
 * @param {object} options
 * @param {(message: object) => void} options.onPosted  Gets the saved row, to show it.
 * @returns {HTMLFormElement}
 */
function renderComposer({ doc, client, account, onPosted }) {
  const input = create(doc, 'textarea', {
    id: ID.INPUT,
    class: 'board-input',
    name: 'text',
    rows: '3',
    'aria-describedby': ID.COUNTER,
  });
  const counter = create(doc, 'p', { id: ID.COUNTER, class: 'board-counter' });
  const post = create(doc, 'button', { type: 'submit', class: 'login-submit board-post' }, BOARD_TEXT.post);
  // role="alert": a failed post is announced the moment it appears.
  const feedback = create(doc, 'p', { class: 'login-feedback board-feedback', role: 'alert' });
  let posting = false;

  /** The counter, the warning state and the Post button, from what's in the box now. */
  const update = () => {
    const checked = validateMessage(input.value);
    const over = checked.length > MAX_MESSAGE_LENGTH;
    counter.textContent = counterText(checked.length);
    if (over) {
      counter.dataset.over = 'true';
      input.setAttribute('aria-invalid', 'true');
    } else {
      delete counter.dataset.over;
      input.removeAttribute('aria-invalid');
    }
    post.disabled = posting || !checked.ok;
  };

  const setFeedback = (text) => {
    feedback.textContent = text;
    if (text) {
      feedback.dataset.tone = 'error';
    } else {
      delete feedback.dataset.tone;
    }
  };

  const setPosting = (busy) => {
    posting = busy;
    post.textContent = busy ? BOARD_TEXT.posting : BOARD_TEXT.post;
    if (busy) {
      post.setAttribute('aria-busy', 'true');
    } else {
      post.removeAttribute('aria-busy');
    }
    update();
  };

  /** Back to the box after posting, unless the member has moved on to something else meanwhile. */
  const refocus = () => {
    const active = doc.activeElement;
    // A button loses focus while it's disabled, which leaves it on <body>.
    if (!active || active === doc.body || form.contains(active)) {
      input.focus();
    }
  };

  // novalidate: the form checks itself, as auth.js's and registration.js's do.
  const form = create(
    doc,
    'form',
    { class: 'board-compose', novalidate: true },
    create(doc, 'label', { class: 'login-label', for: ID.INPUT }, BOARD_TEXT.label),
    input,
    create(doc, 'div', { class: 'board-compose-footer' }, counter, post),
    feedback
  );

  input.addEventListener('input', () => {
    setFeedback('');
    update();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (posting) {
      return; // A second press while the first is on its way.
    }
    const checked = validateMessage(input.value);
    if (!checked.ok) {
      setFeedback(checked.error);
      return;
    }
    setFeedback('');
    setPosting(true);
    let saved;
    try {
      const { data, error } = await client
        .from(MESSAGES_TABLE)
        .insert({ user_id: account.profile.id, text: checked.value })
        .select(MESSAGE_COLUMNS)
        .single();
      if (error) {
        throw error;
      }
      saved = data;
    } catch (error) {
      console.error('Message board: the message was not posted.', error);
      setFeedback(BOARD_TEXT.postFailed); // The text stays in the box, to try again.
      return;
    } finally {
      setPosting(false);
      refocus();
    }
    input.value = '';
    update();
    onPosted(saved);
  });

  update();
  return form;
}

/** "250 / 1,000", or "1,012 / 1,000: 12 too many". */
function counterText(length) {
  const text = `${formatCount(length)} / ${formatCount(MAX_MESSAGE_LENGTH)}`;
  const over = length - MAX_MESSAGE_LENGTH;
  return over > 0 ? `${text}: ${formatCount(over)} too many` : text;
}

/** 1000 → "1,000". All display text is English (ADR-022). */
function formatCount(count) {
  return count.toLocaleString('en-US');
}
