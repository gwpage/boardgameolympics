/**
 * rules.js: the Rules page at #/rules (ISSUE-019; SPEC § Page Structure).
 *
 * WHAT IT SHOWS
 *   The event rules and the schedule, plus a link to the Google Sheet with
 *   the game list and point values. The Boss wrote them on 2026-12-12
 *   (ISSUE-040). Members only: app.js
 *   shows the landing page to anyone signed out. The text ships in this file,
 *   which anyone can download, so don't put anything private in it.
 *
 * CHANGING THE COPY (CONTENT_CHECKLIST.md § Copy — Rules Page)
 *   - A section has `paragraphs`, `items` (a bulleted list, shown after the
 *     paragraphs) and `questions`, each optional. Edit them here.
 *   - A new section that isn't written yet can say `placeholder: true`. Its
 *     text then shows as "[Placeholder: …]" and the section carries
 *     data-placeholder, like the landing page's copy (ADR-024), so none can
 *     slip into production: tests/js/test_040_content.js fails until it's
 *     false.
 *   - The Boss dropped ISSUE-019's optional code of conduct and FAQ
 *     (2026-12-12). To bring one back, add its entry here; an FAQ's
 *     `questions` are { question, answer } pairs. A section that must always
 *     be there goes in REQUIRED_SECTIONS in tests/js/test_019_rules.js.
 *   - Game list: GAME_LIST.url is the sheet's address, shared as "Anyone with
 *     the link can view". With `placeholder: true`, the page says "Game list
 *     coming soon" instead of showing a link.
 *   - If the sheet starts changing every year, move its URL into
 *     event_settings so the admin can edit it.
 *
 * HOW IT FITS
 *   app.js's VIEWS table calls renderRules() with the view context. It makes
 *   no database calls. Text goes in as text nodes, never as HTML (util.js's
 *   createElement).
 */

import { createElement as create } from './util.js';
import { VIEW } from './router.js';

/** Shown in place of the link until the sheet's address is delivered. */
export const GAME_LIST_COMING_SOON = 'Game list coming soon.';

/** The Google Sheet with the game list and point values. See DELIVERING THE COPY. */
export const GAME_LIST = Object.freeze({
  id: 'games',
  heading: 'Game list',
  intro: "Every game we'll have, with its points for 1st, 2nd and 3rd place.",
  linkText: 'Open the game list',
  url: 'https://docs.google.com/spreadsheets/d/1ab15YeOXP1Ue6UnrFAa3rZEsgjCI4AGq7TwQ6weYHag/edit?usp=sharing',
  placeholder: false,
});

/**
 * The page's sections, in order. Each shows its `paragraphs`, then its
 * `items` as a bulleted list, then its `questions` (a question and an answer
 * each). All three are optional. See CHANGING THE COPY in the header.
 */
export const RULES_SECTIONS = Object.freeze([
  {
    id: 'rules',
    heading: 'Event rules',
    placeholder: false,
    items: [
      'Games are proposed by participants throughout the day; anyone may join. There is no set gaming schedule.',
      'Following the conclusion of a game, a representative will fill out an index card listing the name of the game, all players, the winner(s), and 2nd and 3rd place (if applicable).',
      'Participants will also be able to play "Board Game Bingo", a meta-game about accomplishing certain in-game and out-of-game tasks for bonus points.',
      'Standings will be updated throughout the day.',
    ],
  },
  {
    id: 'schedule',
    heading: 'Schedule and format',
    placeholder: false,
    paragraphs: [
      'The Games will last from 11am to 9pm. Last call to start a game will be 8pm, and the awards ceremony will occur immediately following the conclusion of the final game.',
    ],
  },
  {
    id: 'foodandalcohol',
    heading: 'Food and Alcohol',
    placeholder: false,
    paragraphs: [
        'Alcohol is BYOB. As such, everyone in attendance must be 21 or over.',
        'There will be a late afternoon meal served, usually chili.',
        'Anyone is welcome to bring any other snacks or food.',
    ],
  },
]);

/**
 * Renders the Rules page.
 *
 * @param {{doc: Document}} context  From app.js's view context.
 * @param {object} [content]  Tests pass their own; the defaults are the real page.
 * @param {ReadonlyArray<object>} [content.sections]
 * @param {object} [content.gameList]
 * @returns {HTMLElement}  A <section data-view="rules">.
 */
export function renderRules({ doc }, { sections = RULES_SECTIONS, gameList = GAME_LIST } = {}) {
  return create(
    doc,
    'section',
    { class: 'page rules', 'data-view': VIEW.RULES },
    // tabindex="-1": app.js moves focus to a page's heading after navigation.
    create(doc, 'h1', { tabindex: '-1' }, 'Rules'),
    ...sections.map((section) => renderSection(doc, section, sectionBody(doc, section))),
    renderSection(doc, gameList, gameListBody(doc, gameList))
  );
}

/** One card: its heading, then `body`. */
function renderSection(doc, { id, heading, placeholder }, body) {
  const headingId = `rules-${id}-heading`;
  return create(
    doc,
    'section',
    { class: 'rules-section', 'data-rules-section': id, 'data-placeholder': placeholder, 'aria-labelledby': headingId },
    create(doc, 'h2', { id: headingId }, heading),
    ...body
  );
}

/** A section's paragraphs, then its bulleted list (only if it has items), then its questions. */
function sectionBody(doc, { placeholder, paragraphs = [], items = [], questions = [] }) {
  const shown = (text) => (placeholder ? `[Placeholder: ${text}]` : text);
  const list = items.length > 0 ? [create(doc, 'ul', {}, ...items.map((text) => create(doc, 'li', {}, shown(text))))] : [];
  return [
    ...paragraphs.map((text) => create(doc, 'p', {}, shown(text))),
    ...list,
    ...questions.flatMap(({ question, answer }) => [create(doc, 'h3', {}, question), create(doc, 'p', {}, answer)]),
  ];
}

function gameListBody(doc, { intro, linkText, url, placeholder }) {
  if (placeholder) {
    return [create(doc, 'p', {}, GAME_LIST_COMING_SOON)];
  }
  const link = create(
    doc,
    'a',
    // noopener: the sheet's tab can't reach back into this one. noreferrer: Google isn't told which page it came from.
    { class: 'rules-game-list-link', href: url, target: '_blank', rel: 'noopener noreferrer' },
    linkText,
    create(doc, 'span', { class: 'visually-hidden' }, ' (opens in a new tab)')
  );
  return [create(doc, 'p', {}, intro), create(doc, 'p', {}, link)];
}
