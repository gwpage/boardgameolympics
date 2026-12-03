/**
 * feed.js: the activity feed on the dashboard (ISSUE-018, ADR-028;
 * SPEC § Activity Feed).
 *
 * WHAT IT SHOWS
 *   What's happening this year, newest first: "Alex claimed Genovia" and "Sam
 *   posted a message", each with the person's flag, how long ago (the full
 *   date on hover) and, for messages, a short preview.
 *
 * WHERE THE DATA COMES FROM
 *   The activity_feed view (db/migrations/004_activity_feed.sql) merges
 *   country claims and messages. Row Level Security applies to it, and it only
 *   holds the current event year. A deleted message is gone the next time the
 *   feed loads. Nothing here is live (SPEC § Non-Goals).
 *
 * SCROLLING
 *   20 items at a time (util.js's createInfiniteScroll), inside the feed's own
 *   scrolling box. On a phone the message board sits below the feed; if the
 *   whole page scrolled, the feed would keep growing and the board would stay
 *   out of reach.
 *
 * HOW IT FITS
 *   app.js's renderHome() puts renderFeed()'s element in the #activity-feed
 *   section. The context's onLeave() stops the scroller when the member leaves
 *   the page. Text goes in as text nodes, never as HTML.
 */

import {
  applyKeysetPage,
  avatarUrl,
  createElement as create,
  createInfiniteScroll,
  formatFullTimestamp,
  formatRelativeTime,
} from './util.js';

/** activity_feed.kind values (004_activity_feed.sql). */
export const ACTIVITY = Object.freeze({ CLAIM: 'claim', MESSAGE: 'message' });

/** Stands in for the name of someone whose profile the viewer can't see: they were removed (ADR-017). */
export const FORMER_MEMBER = 'Former member';

/** Status text that differs from util.js's INFINITE_SCROLL_TEXT. */
export const FEED_TEXT = Object.freeze({ empty: 'Nothing yet. Claim a country or post a message to get things started.' });

const FEED_VIEW = 'activity_feed';
const FEED_COLUMNS = 'id,kind,occurred_at,actor_name,actor_flag_url,country,message_preview';
const FEED_TIME_COLUMN = 'occurred_at';

/** Pixel size of the avatar, so the list doesn't jump as images load. Matches .feed-avatar in styles.css. */
const AVATAR_SIZE_PX = 32;

/**
 * What an item says: "Alex claimed Genovia" or "Sam posted a message".
 * Plain text: show it as text, never as HTML.
 *
 * @param {{kind: string, actor_name: string|null, country: string|null}} item  An activity_feed row.
 * @returns {string}
 * @throws {TypeError} For a kind this doesn't know: the view and this file disagree.
 */
export function describeActivity({ kind, actor_name: actorName, country }) {
  const actor = actorName ?? FORMER_MEMBER;
  switch (kind) {
    case ACTIVITY.CLAIM:
      return `${actor} claimed ${country}`;
    case ACTIVITY.MESSAGE:
      return `${actor} posted a message`;
    default:
      throw new TypeError(`Unknown activity kind: ${JSON.stringify(kind)}`);
  }
}

/**
 * One line of the feed.
 *
 * @param {Document} doc
 * @param {object} item  An activity_feed row.
 * @param {Date} [now]   For "2 hours ago". Tests pass a fixed one.
 * @returns {HTMLLIElement}
 */
export function renderActivityItem(doc, item, now = new Date()) {
  const body = create(
    doc,
    'div',
    { class: 'feed-body' },
    create(doc, 'p', { class: 'feed-text' }, describeActivity(item)),
    create(
      doc,
      'time',
      { class: 'feed-time', datetime: item.occurred_at, title: formatFullTimestamp(item.occurred_at) },
      formatRelativeTime(item.occurred_at, now)
    )
  );
  if (item.message_preview) {
    body.append(create(doc, 'p', { class: 'feed-preview' }, item.message_preview));
  }
  return create(
    doc,
    'li',
    { class: 'feed-item', 'data-activity-id': item.id },
    create(doc, 'img', {
      class: 'feed-avatar',
      src: avatarUrl(item.actor_flag_url),
      // The text beside it names the person.
      alt: '',
      width: AVATAR_SIZE_PX,
      height: AVATAR_SIZE_PX,
    }),
    body
  );
}

/**
 * Renders the feed and starts loading it.
 *
 * @param {{doc: Document, client: object, onLeave: (callback: () => void) => void}} context
 *   From app.js's view context.
 * @param {object} [options]
 * @param {Function} [options.createObserver]  Passed to createInfiniteScroll; tests pass a fake.
 * @returns {HTMLElement}
 */
export function renderFeed({ doc, client, onLeave }, { createObserver } = {}) {
  const list = create(doc, 'ul', { class: 'feed-list' });
  const sentinel = create(doc, 'div');
  const box = create(
    doc,
    'div',
    // Focusable, so it can be scrolled from the keyboard. Screen readers then need a name for it.
    { class: 'feed-scroll', tabindex: '0', role: 'region', 'aria-label': 'Activity list' },
    list,
    sentinel
  );

  const scroller = createInfiniteScroll({
    sentinel,
    root: box,
    text: FEED_TEXT,
    createObserver,
    async loadBatch(lastItem, batchSize) {
      const query = client.from(FEED_VIEW).select(FEED_COLUMNS);
      const { data, error } = await applyKeysetPage(query, {
        after: lastItem,
        timeColumn: FEED_TIME_COLUMN,
        limit: batchSize,
      });
      if (error) {
        throw error;
      }
      return data;
    },
    renderBatch(items) {
      // Built in full first, so a bad item can't leave half a batch on the page.
      list.append(...items.map((item) => renderActivityItem(doc, item)));
    },
  });
  onLeave(() => scroller.destroy());
  scroller.start();
  return box;
}
