/**
 * meeples.js: meeple likes on the message board (ISSUE-017, ADR-036;
 * SPEC § Message Board "Meeple likes", COLORS.md meeple tokens).
 *
 * SPEC DEVIATION
 *   SPEC § Project Structure lists no file for likes; they'd go in
 *   messages.js. They have their own file because the toggle, its rollback
 *   and the likers list are a feature of their own, and messages.js stays
 *   about posting and reading.
 *
 * WHAT IT SHOWS
 *   Under each message, a meeple button with the number of meeples (likes).
 *   The meeple is gray (--meeple-inactive) until the viewer gives one, then
 *   warm orange (--meeple-active). It also gets an outline and a bold count,
 *   so the state isn't shown by colour alone. Pressing it again takes the
 *   meeple back. Pointing at it, focusing it with the keyboard, or tapping
 *   it shows who gave meeples: "You, Priya, and Sam", with removed members
 *   counted as "1 former member", or "No meeples yet…" when there are none.
 *
 * WHERE THE DATA COMES FROM
 *   The board's own query: messages.js adds LIKES_COLUMNS to its column
 *   list, so every message arrives with its likes, as
 *   [{ user_id, liker: { name } }]. The post's insert asks for the same
 *   columns, so a new message arrives with likes: [] and renders the same
 *   way. liker is null when the viewer can't see that profile: the host
 *   removed them (ADR-017). Their likes still count, by number, not by name.
 *
 * SAVING (ADR-036)
 *   - Optimistic: a press changes the button at once, then saves. If saving
 *     fails, the button goes back to how it was and a line beside it says
 *     so; the console has Supabase's error.
 *   - Giving is an insert of only message_id and user_id (the viewer's own
 *     profile id): the only columns members may write (002_rls.sql). Taking
 *     back is a delete of the viewer's own like on that message; the policy
 *     only lets members delete their own.
 *   - One request at a time per button. Presses while one is on its way are
 *     ignored, so a double-click gives one meeple, not a meeple and its
 *     removal (and UNIQUE (message_id, user_id) refuses a second like anyway).
 *   - "Already liked" (unique_violation, 23505: given in another tab, say)
 *     means the meeple is there, which is what was asked, so it counts as
 *     saved.
 *   - Nothing is live (SPEC § Non-Goals): other people's meeples show on the
 *     next visit to the dashboard.
 *
 * WHO GAVE MEEPLES (the "likers")
 *   A tooltip element (role="tooltip"), tied to the button by
 *   aria-describedby so screen readers read it with the button. The
 *   stylesheet shows it on hover (devices that can hover) and on keyboard
 *   focus (:focus-visible). Touch screens can't hover, so a tap marks it
 *   open (data-open) until the next tap elsewhere. Escape hides it until the
 *   pointer or focus leaves (data-dismissed), as WCAG 1.4.13 asks of content
 *   that appears on hover or focus.
 *
 * HOW IT FITS
 *   messages.js's renderBoard() calls renderMeeple() for each message and
 *   passes it to renderMessage(), which puts it in the message's
 *   .board-actions row after the text. ISSUE-026's delete control goes in
 *   the same row. Names go in as text, never as HTML (util.js's
 *   createElement). The icon is public/assets/images/meeple.svg, referenced
 *   with <use>, so replacing that file's art changes every button.
 */

import { createElement as create } from './util.js';

/**
 * The likes to embed in the board's query, each with the liker's name.
 * messages.js appends this to MESSAGE_COLUMNS.
 */
export const LIKES_COLUMNS = 'likes:message_likes(user_id,liker:users(name))';

/** The meeples' words. */
export const MEEPLE_TEXT = Object.freeze({
  /** The button's label, before its count: "Give a meeple (3 so far)". aria-pressed says whether it's given. */
  label: 'Give a meeple',
  /** The viewer, in the list of who gave meeples. */
  you: 'You',
  /** The list when there are none. */
  none: 'No meeples yet. Be the first!',
  likeFailed: "Couldn't give your meeple. Check your connection, then try again.",
  unlikeFailed: "Couldn't take back your meeple. Check your connection, then try again.",
});

const LIKES_TABLE = 'message_likes';

/** Postgres's unique_violation: UNIQUE (message_id, user_id) says this like already exists. */
const UNIQUE_VIOLATION = '23505';

/**
 * The meeple art, resolved from this file's location (like util.js's
 * DEFAULT_AVATAR_URL), so it's right at / in production, at /public/
 * locally, and from the test page. #meeple is the shape's id in the file.
 */
const ICON_URL = `${new URL('../assets/images/meeple.svg', import.meta.url).href}#meeple`;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
/** The art's own coordinate box (meeple.svg's viewBox). */
const ICON_VIEW_BOX = '0 0 24 24';

/** Pointer types that can't hover, so a tap is how they see who gave meeples. */
const TAP_POINTER_TYPES = new Set(['touch', 'pen']);
const ESCAPE_KEY = 'Escape';

/** All display text is English (ADR-022). */
const LOCALE = 'en-US';
/** "You, Priya, and Sam". */
const NAME_LIST = new Intl.ListFormat(LOCALE, { style: 'long', type: 'conjunction' });
/** Alphabetical, ignoring case and accents: "Ángel, bob, and zoe". */
const NAME_ORDER = new Intl.Collator(LOCALE, { sensitivity: 'base' });

/**
 * The likes after the viewer presses the meeple: their like added if it
 * wasn't there, removed if it was. Returns a new list; the one passed in is
 * left alone, so the caller can go back to it if saving fails.
 *
 * @param {Array<{user_id: string, liker: {name: string}|null}>} likes
 * @param {{id: string, name: string}} viewer  account.profile.
 * @returns {Array<{user_id: string, liker: {name: string}|null}>}
 */
export function toggleLike(likes, viewer) {
  if (likes.some((like) => like.user_id === viewer.id)) {
    return likes.filter((like) => like.user_id !== viewer.id);
  }
  return [...likes, { user_id: viewer.id, liker: { name: viewer.name } }];
}

/**
 * What one viewer sees of a message's likes.
 *
 * @param {Array<{user_id: string, liker: {name: string}|null}>} likes
 * @param {string} viewerId  account.profile.id.
 * @returns {{count: number, liked: boolean, names: string[], formerCount: number}}
 *   `count` is every like, removed members' included. `liked` is whether one
 *   of them is the viewer's. `names` are everyone else's that can be seen,
 *   in alphabetical order. `formerCount` is the likes whose liker can't be
 *   seen: members the host removed.
 */
export function summarizeLikes(likes, viewerId) {
  let liked = false;
  let formerCount = 0;
  const names = [];
  for (const like of likes) {
    if (like.user_id === viewerId) {
      liked = true;
    } else if (like.liker) {
      names.push(like.liker.name);
    } else {
      formerCount += 1;
    }
  }
  names.sort(NAME_ORDER.compare);
  return { count: likes.length, liked, names, formerCount };
}

/**
 * Who gave meeples, as one line: "You, Priya, and 1 former member", or the
 * empty-state prompt when nobody has.
 *
 * @param {{liked: boolean, names: string[], formerCount: number}} summary  From summarizeLikes().
 * @returns {string}
 */
export function likersText({ liked, names, formerCount }) {
  const people = liked ? [MEEPLE_TEXT.you, ...names] : [...names];
  if (formerCount > 0) {
    people.push(`${formatCount(formerCount)} former member${formerCount === 1 ? '' : 's'}`);
  }
  return people.length === 0 ? MEEPLE_TEXT.none : NAME_LIST.format(people);
}

/**
 * One message's meeple: the button, who gave meeples, and a line for errors.
 * Pressing the button saves the change; see SAVING in the header.
 *
 * @param {Document} doc
 * @param {object} options
 * @param {object} options.client  The Supabase client, signed in as a member.
 * @param {{id: string, likes?: Array<{user_id: string, liker: {name: string}|null}>}} options.message
 *   A row as the board's query returns it.
 * @param {{id: string, name: string}} options.viewer  account.profile: likes are given as viewer.id.
 * @returns {HTMLDivElement}
 */
export function renderMeeple(doc, { client, message, viewer }) {
  // A message from the board's query always has likes; [] covers a row
  // built without them (ISSUE-016's tests of the message's own markup).
  let likes = message.likes ?? [];
  let saving = false;
  // The kind of pointer that pressed last, cleared once its click is handled,
  // so a later key press isn't taken for a tap.
  let pressedWith = null;

  const likersId = `meeple-likers-${message.id}`;
  const count = create(doc, 'span', { class: 'meeple-count' });
  const button = create(
    doc,
    'button',
    { type: 'button', class: 'meeple-toggle', 'aria-describedby': likersId },
    meepleIcon(doc),
    count
  );
  const likers = create(doc, 'p', { id: likersId, class: 'meeple-likers', role: 'tooltip' });
  // role="alert": a failed save is announced the moment it appears. It stays
  // in the page while empty, so screen readers are already watching it.
  const feedback = create(doc, 'p', { class: 'login-feedback meeple-feedback', role: 'alert' });
  const meeple = create(doc, 'div', { class: 'meeple' }, button, likers, feedback);

  /** The button, its label and the likers, from `likes`. */
  const show = () => {
    const summary = summarizeLikes(likes, viewer.id);
    button.setAttribute('aria-pressed', String(summary.liked));
    // The visible count is in the label too, so speech and sight agree (WCAG 2.5.3).
    button.setAttribute('aria-label', `${MEEPLE_TEXT.label} (${formatCount(summary.count)} so far)`);
    count.textContent = formatCount(summary.count);
    likers.textContent = likersText(summary);
  };

  const setFeedback = (text) => {
    feedback.textContent = text;
    if (text) {
      feedback.dataset.tone = 'error';
    } else {
      delete feedback.dataset.tone;
    }
  };

  const setSaving = (busy) => {
    saving = busy;
    // Not `disabled`: a disabled button drops keyboard focus.
    if (busy) {
      button.setAttribute('aria-busy', 'true');
    } else {
      button.removeAttribute('aria-busy');
    }
  };

  /**
   * A tap anywhere outside this meeple closes the likers it opened. It and
   * closeLikers (below) refer to each other; both exist before either runs.
   */
  const closeOnTapOutside = (event) => {
    if (!meeple.contains(event.target)) {
      closeLikers();
    }
  };

  const openLikers = () => {
    meeple.dataset.open = 'true';
    // Capture phase, so it runs even where something stops the event; added
    // only while open, so a page of meeples doesn't keep a listener each.
    doc.addEventListener('pointerdown', closeOnTapOutside, true);
  };

  const closeLikers = () => {
    delete meeple.dataset.open;
    doc.removeEventListener('pointerdown', closeOnTapOutside, true);
  };

  const undismiss = () => {
    delete meeple.dataset.dismissed;
  };

  button.addEventListener('pointerdown', (event) => {
    pressedWith = event.pointerType;
  });

  button.addEventListener('click', async () => {
    const tapped = TAP_POINTER_TYPES.has(pressedWith);
    pressedWith = null;
    undismiss();
    if (tapped) {
      openLikers();
    }
    if (saving) {
      return; // One request at a time: see SAVING in the header.
    }
    const before = likes;
    const giving = !summarizeLikes(before, viewer.id).liked;
    likes = toggleLike(before, viewer);
    setFeedback('');
    setSaving(true);
    show();
    try {
      await saveLike(client, { messageId: message.id, viewerId: viewer.id, giving });
    } catch (error) {
      console.error(`Meeples: the meeple was not ${giving ? 'given' : 'taken back'}.`, error);
      likes = before;
      show();
      setFeedback(giving ? MEEPLE_TEXT.likeFailed : MEEPLE_TEXT.unlikeFailed);
    } finally {
      setSaving(false);
    }
  });

  meeple.addEventListener('keydown', (event) => {
    if (event.key === ESCAPE_KEY) {
      closeLikers();
      meeple.dataset.dismissed = 'true';
    }
  });
  meeple.addEventListener('pointerleave', undismiss);
  meeple.addEventListener('focusout', undismiss);

  show();
  return meeple;
}

/**
 * Gives or takes back the viewer's meeple.
 *
 * @throws Supabase's error, unless it says the like being given already exists.
 */
async function saveLike(client, { messageId, viewerId, giving }) {
  const table = client.from(LIKES_TABLE);
  const { error } = giving
    ? await table.insert({ message_id: messageId, user_id: viewerId })
    : await table.delete().eq('message_id', messageId).eq('user_id', viewerId);
  if (error && !(giving && error.code === UNIQUE_VIOLATION)) {
    throw error;
  }
}

/**
 * The meeple art as an inline <svg> that <use>s meeple.svg's shape. Inline,
 * because only an SVG in the page takes its colour from CSS: the shape is
 * painted with currentColor, which follows the `color` the stylesheet gives
 * .meeple-icon. An <img> would always be black. Hidden from screen readers:
 * the button's label says what it is.
 */
function meepleIcon(doc) {
  const svg = doc.createElementNS(SVG_NAMESPACE, 'svg');
  svg.setAttribute('class', 'meeple-icon');
  svg.setAttribute('viewBox', ICON_VIEW_BOX);
  svg.setAttribute('aria-hidden', 'true');
  const use = doc.createElementNS(SVG_NAMESPACE, 'use');
  use.setAttribute('href', ICON_URL);
  svg.append(use);
  return svg;
}

/** 1234 → "1,234". */
function formatCount(count) {
  return count.toLocaleString(LOCALE);
}
