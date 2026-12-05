/**
 * rules.js: the Rules page at #/rules (ISSUE-019; SPEC § Page Structure).
 *
 * WHAT IT SHOWS
 *   The event rules, schedule, code of conduct and FAQ, plus a link to the
 *   Google Sheet with the game list and point values. Members only: app.js
 *   shows the landing page to anyone signed out. The text ships in this file,
 *   which anyone can download, so don't put anything private in it.
 *
 * DELIVERING THE COPY (CONTENT_CHECKLIST.md § Copy — Rules Page)
 *   - Replace a section's `paragraphs` (and `questions`), then set its
 *     `placeholder` to false. While it's true, the text shows as
 *     "[Placeholder: …]" and the section carries data-placeholder, like the
 *     landing page's copy (ADR-024), so none can slip into production.
 *   - The code of conduct and FAQ are optional. To drop one, delete its entry
 *     here and its id from REQUIRED_SECTIONS in tests/js/test_019_rules.js.
 *   - Game list: put the sheet's address in GAME_LIST.url and set
 *     `placeholder` to false. Until then the page says "Game list coming soon"
 *     instead of showing a broken link. Share the sheet as "Anyone with the
 *     link can view".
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
  url: 'https://docs.google.com/spreadsheets/d/your-sheet-id/edit',
  placeholder: true,
});

/**
 * The page's sections, in order. `questions` is optional: each has a question
 * and an answer, shown after the paragraphs.
 */
export const RULES_SECTIONS = Object.freeze([
  {
    id: 'rules',
    heading: 'Event rules',
    placeholder: true,
    paragraphs: ['How scoring works, how winners are decided, and the format: tournament, round-robin or free play.'],
  },
  {
    id: 'schedule',
    heading: 'Schedule and format',
    placeholder: true,
    paragraphs: ['What happens on the day: start time, rounds, breaks and finals.'],
  },
  {
    id: 'conduct',
    heading: 'Code of conduct',
    placeholder: true,
    paragraphs: ['House rules, such as good sportsmanship and helping to clean up.'],
  },
  {
    id: 'faq',
    heading: 'FAQ',
    placeholder: true,
    paragraphs: ['Common questions from past years.'],
    questions: [
      { question: 'Can I bring my own games?', answer: 'Answer to come.' },
      { question: 'Is food provided?', answer: 'Answer to come.' },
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

function sectionBody(doc, { placeholder, paragraphs, questions = [] }) {
  return [
    ...paragraphs.map((text) => create(doc, 'p', {}, placeholder ? `[Placeholder: ${text}]` : text)),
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
    { href: url, target: '_blank', rel: 'noopener noreferrer' },
    linkText,
    create(doc, 'span', { class: 'visually-hidden' }, ' (opens in a new tab)')
  );
  return [create(doc, 'p', {}, intro), create(doc, 'p', {}, link)];
}
