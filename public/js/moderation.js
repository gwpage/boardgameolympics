/**
 * moderation.js: the admin's Delete control for a message (ISSUE-026,
 * ADR-039; SPEC § Message Moderation, § Message Board "Admin moderation").
 *
 * SPEC DEVIATION: SPEC § Project Structure puts moderation in admin.js. The
 * same Delete control is used on the message board (messages.js) and in the
 * admin panel's Messages section (admin-messages.js), so it lives here,
 * where both can import it without the board depending on the admin page.
 *
 * WHAT IT DOES
 *   renderDeleteControl() makes a "Delete" button for one message, with a
 *   line for errors. Pressing it asks "Delete this message by Sam? …" with
 *   the browser's confirm(). If the admin agrees, it deletes the message and
 *   calls onDeleted(id), and the page removes the message
 *   (removeMessageFromList). If they cancel, nothing is sent.
 *
 * WHAT A DELETE TAKES WITH IT (all in the database, nothing here)
 *   The message's meeples go with it (message_likes ON DELETE CASCADE,
 *   001_schema.sql), and its line in the activity feed, which is a view over
 *   the messages (004_activity_feed.sql). It can't be undone: there's no
 *   "deleted" flag, the row is gone. tests/db/test_026_moderation.sql checks
 *   all of this.
 *
 * SAVING (deleteMessage)
 *   .delete().eq('id', …).select('id'): the id comes back for a row that was
 *   deleted. Row Level Security turns a delete the caller may not make into
 *   one that matches no row and "succeeds", so no row back is a failure, as
 *   for profile.js's and admin-theme.js's updates. That also covers a message
 *   already deleted in another tab; the message says to reload in that case.
 *   One request at a time per button: presses while one is on its way are
 *   ignored, so a double click asks once and sends once.
 *
 * SECURITY
 *   The board shows the control only to the admin (account.profile.role),
 *   and only the admin reaches the admin panel. That's convenience. What
 *   stops anyone else is the database: only an active admin passes the
 *   messages_delete policy (002_rls.sql), members' deletes match nothing,
 *   anon has no grant, and earlier years' messages can't be deleted through
 *   the API at all (their rows fail the SELECT policy). Names go into the
 *   page as text, never as HTML (util.js's createElement).
 *
 * HOW IT FITS
 *   messages.js's renderBoard() adds the control to each message's
 *   .board-actions row, after the meeple, when the viewer is the admin.
 *   admin-messages.js's panel adds it to every message it lists.
 */

import { createElement as create } from './util.js';
import { FORMER_MEMBER } from './feed.js';

const MESSAGES_TABLE = 'messages';

/** The words. */
export const MODERATION_TEXT = Object.freeze({
  DELETE: 'Delete',
  DELETING: 'Deleting…',
  /** The button's accessible name, so a screen reader says whose message it is. */
  LABEL: (author) => `Delete the message by ${author}`,
  CONFIRM: (author) => `Delete this message by ${author}? Its meeples go with it, and it can't be undone.`,
  FAILED: "Couldn't delete that message. Check your connection, then try again. If it keeps failing, reload the page: it may already be gone.",
});

/** Every Delete button has this class: removeMessageFromList() moves focus to the next one. */
const DELETE_BUTTON_CLASS = 'moderation-delete-button';

/**
 * Deletes one message. Its meeples and its feed line go with it (see WHAT A
 * DELETE TAKES WITH IT in the header).
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @param {string} messageId
 * @returns {Promise<void>}
 * @throws The PostgREST error as it came, or an Error if no row was deleted
 *   (Row Level Security refused it, or it was already gone).
 */
export async function deleteMessage(client, messageId) {
  const { data, error } = await client.from(MESSAGES_TABLE).delete().eq('id', messageId).select('id');
  if (error) {
    throw error;
  }
  if (!Array.isArray(data) || data.length === 0) {
    throw new Error(`Moderation: deleting message ${messageId} deleted no row (not allowed, or already gone).`);
  }
}

/**
 * The Delete button for one message, and a line for errors.
 *
 * @param {Document} doc
 * @param {object} options
 * @param {object} options.client  The Supabase client.
 * @param {{id: string, author: {name: string}|null}} options.message  A row as the board's query returns it.
 * @param {(question: string) => boolean} options.confirm  The browser's confirm(); tests pass a fake.
 * @param {(messageId: string) => void} options.onDeleted  Called once the message is deleted, to take it off the page.
 * @returns {HTMLDivElement}  A div.moderation-delete.
 */
export function renderDeleteControl(doc, { client, message, confirm, onDeleted }) {
  const author = message.author?.name ?? FORMER_MEMBER;
  let deleting = false;

  const button = create(
    doc,
    'button',
    { type: 'button', class: `${DELETE_BUTTON_CLASS} login-submit`, 'aria-label': MODERATION_TEXT.LABEL(author) },
    MODERATION_TEXT.DELETE
  );
  // role="alert": a failed delete is announced the moment it appears. It stays
  // in the page while empty, so screen readers are already watching it.
  const feedback = create(doc, 'p', { class: 'login-feedback moderation-feedback', role: 'alert' });

  const setDeleting = (busy) => {
    deleting = busy;
    button.textContent = busy ? MODERATION_TEXT.DELETING : MODERATION_TEXT.DELETE;
    // Not `disabled`: a disabled button drops keyboard focus.
    if (busy) {
      button.setAttribute('aria-busy', 'true');
    } else {
      button.removeAttribute('aria-busy');
    }
  };

  const setFeedback = (text) => {
    feedback.textContent = text;
    if (text) {
      feedback.dataset.tone = 'error';
    } else {
      delete feedback.dataset.tone;
    }
  };

  button.addEventListener('click', async () => {
    if (deleting) {
      return; // One request at a time: see SAVING in the header.
    }
    if (!confirm(MODERATION_TEXT.CONFIRM(author))) {
      return; // Cancelled: nothing is sent.
    }
    setFeedback('');
    setDeleting(true);
    try {
      await deleteMessage(client, message.id);
    } catch (error) {
      console.error(`Moderation: message ${message.id} was not deleted.`, error);
      setDeleting(false);
      setFeedback(MODERATION_TEXT.FAILED);
      return;
    }
    onDeleted(message.id);
  });

  return create(doc, 'div', { class: 'moderation-delete' }, button, feedback);
}

/**
 * Takes a deleted message off a list (the board's, or the panel's). If focus
 * was inside it, it moves to the next message's Delete button, or the
 * previous one's when it was the last, so a keyboard user isn't dropped back
 * at the top of the page.
 *
 * @param {Element} list  The <ul> holding li[data-message-id] items.
 * @param {string} messageId
 */
export function removeMessageFromList(list, messageId) {
  const item = [...list.children].find((child) => child.dataset.messageId === messageId);
  if (!item) {
    return;
  }
  const hadFocus = item.contains(item.ownerDocument.activeElement);
  const neighbour = item.nextElementSibling ?? item.previousElementSibling;
  item.remove();
  if (hadFocus) {
    neighbour?.querySelector(`.${DELETE_BUTTON_CLASS}`)?.focus();
  }
}
