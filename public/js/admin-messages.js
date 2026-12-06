/**
 * admin-messages.js: the admin panel's Messages section at #/admin/messages
 * (ISSUE-026, ADR-039; SPEC § Message Moderation).
 *
 * SPEC DEVIATION: SPEC § Project Structure has one admin.js. That file is the
 * admin page's shell (ADR-034), and each panel with real code gets its own
 * admin-<panel>.js, as admin-theme.js does (ADR-038).
 *
 * WHAT IT SHOWS
 *   A line saying what deleting does, then this year's messages, newest
 *   first, 20 at a time as the admin scrolls (the board's own paging), each
 *   drawn as on the board (messages.js's renderMessage) with a Delete button
 *   (moderation.js) in place of the meeple. There's no compose box: this is
 *   for clearing things out, and the board is for posting.
 *
 * WHY A SECOND LIST WHEN THE BOARD HAS DELETE TOO
 *   ISSUE-026 asks for both. The board shows the admin's Delete beside each
 *   meeple; this list is a quieter place to go through messages without the
 *   activity feed and the compose box around them. Both use the same control
 *   and the same request.
 *
 * WHERE THE DATA COMES FROM
 *   current_event_year() (messages.js's loadCurrentYear), then messages with
 *   the author embedded (no likes: nothing here shows them), filtered to that
 *   year and paged with applyKeysetPage, exactly as the board pages. Row
 *   Level Security shows members, the admin included, only this year's
 *   messages; earlier years are the archive (ADR-017).
 *
 * SECURITY
 *   Only the admin reaches this panel (router.js), but that is convenience.
 *   The database decides who may delete (moderation.js's SECURITY).
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS entry for `messages` calls renderModerationPanel()
 *   with app.js's view context. The shell draws the card and the "Messages"
 *   heading; this returns what goes under it. onLeave() stops the list's
 *   scrolling when the admin switches panels or pages.
 */

import { applyKeysetPage, createElement as create, createInfiniteScroll } from './util.js';
import { loadCurrentYear, renderMessage } from './messages.js';
import { removeMessageFromList, renderDeleteControl } from './moderation.js';

/** The panel's words. */
export const MODERATION_PANEL_TEXT = Object.freeze({
  INTRO:
    "This year's messages, newest first. Deleting one also removes its meeples and its line in the activity feed, and can't be undone.",
  EMPTY: 'No messages this year.',
});

const MESSAGES_TABLE = 'messages';
/** The message and its author. The board also asks for likes; nothing here shows them. */
const PANEL_COLUMNS = 'id,text,created_at,author:users(id,name,flag_url)';

/**
 * The Messages panel's content.
 *
 * @param {object} context  admin.js's panel context (app.js's view context plus subpath).
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client, signed in as the admin.
 * @param {(callback: () => void) => void} context.onLeave  Stops the list when the panel goes.
 * @param {object} [options]
 * @param {Function} [options.createObserver]  Passed to createInfiniteScroll; tests pass a fake.
 * @param {(question: string) => boolean} [options.confirm]  Asks before a delete (default: the browser's confirm()).
 * @returns {HTMLElement}  A div.moderation-panel, for the shell's card.
 */
export function renderModerationPanel(
  { doc, client, onLeave },
  { createObserver, confirm = (question) => globalThis.confirm(question) } = {}
) {
  // Same classes as the board's list, so messages look the same in both places.
  const list = create(doc, 'ul', { class: 'board-list moderation-list' });
  const sentinel = create(doc, 'div');
  let year = null;

  const onDeleted = (messageId) => removeMessageFromList(list, messageId);
  const renderOne = (message) =>
    renderMessage(doc, message, new Date(), [renderDeleteControl(doc, { client, message, confirm, onDeleted })]);

  const scroller = createInfiniteScroll({
    sentinel,
    text: { empty: MODERATION_PANEL_TEXT.EMPTY },
    createObserver,
    async loadBatch(lastMessage, batchSize) {
      // Asked for again on Try again if it failed the first time.
      year ??= await loadCurrentYear(client);
      const query = client.from(MESSAGES_TABLE).select(PANEL_COLUMNS).eq('event_year', year);
      const { data, error } = await applyKeysetPage(query, { after: lastMessage, limit: batchSize });
      if (error) {
        throw error;
      }
      return data;
    },
    renderBatch(messages) {
      // Built in full first, so a bad message can't leave half a batch on the page.
      list.append(...messages.map(renderOne));
    },
  });

  onLeave(() => scroller.destroy());
  scroller.start();
  return create(
    doc,
    'div',
    { class: 'moderation-panel' },
    create(doc, 'p', { class: 'moderation-intro' }, MODERATION_PANEL_TEXT.INTRO),
    list,
    sentinel
  );
}
