/**
 * tests/js/test_040_content.js: no placeholder copy is left (ISSUE-040).
 *
 * Covers what README § Placeholder content lists as marked placeholders:
 *  1. The landing page: LANDING_COPY in public/js/landing.js, and the page it
 *     renders. The tagline is gone, not just filled in (the Boss, 2026-12-12).
 *  2. The Rules page: RULES_SECTIONS and GAME_LIST in public/js/rules.js, and
 *     the page it renders.
 *  3. The bulk emails: EMAIL_TEMPLATES in public/js/admin-emails.js.
 *  4. public/index.html's meta tags, and the Invite email's reference copy,
 *     documentation/email-templates/invite.html.
 *
 * THE ONE EXCEPTION, ON PURPOSE
 *   The event reminder keeps one marked gap, its last-minute details, because
 *   the Boss writes them each time it's sent (2026-12-12). The Emails panel
 *   already warns while a draft has "[Placeholder: …]" in it. The test pins
 *   the exception to that one gap, so nothing else can hide behind it.
 *
 * The other modules' own tests (test_010, test_019, test_027) check how marks
 * are shown. This file only checks that the real copy has none left.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { LANDING_COPY, renderLanding } from '../../public/js/landing.js';
import { GAME_LIST, RULES_SECTIONS, renderRules } from '../../public/js/rules.js';
import { EMAIL_KIND, EMAIL_TEMPLATES, PLACEHOLDER_MARK, buildEmailDraft } from '../../public/js/admin-emails.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);
const INDEX_PATH = 'public/index.html';
const INVITE_TEMPLATE_PATH = 'documentation/email-templates/invite.html';

/** Every bit of the facts known, so only a template's own wording can leave a mark. */
const KNOWN_FACTS = Object.freeze({
  year: 2027,
  eventDate: '2027-02-20',
  siteUrl: 'https://boardgameolympics.net/',
});

/** The emails that must have no gap at all: every kind but the event reminder. */
const COMPLETE_EMAILS = Object.values(EMAIL_KIND).filter((kind) => kind !== EMAIL_KIND.EVENT_REMINDER);

async function readRepoFile(path) {
  const response = await fetch(new URL(path, REPO_ROOT));
  assert(response.ok, `fetch ${path}: HTTP ${response.status}`);
  return response.text();
}

/** How many times `text` has the placeholder mark in it. */
function countMarks(text) {
  return text.split(PLACEHOLDER_MARK).length - 1;
}

/** A stand-in client: get_public_event_info() answers "no event yet". The page needs nothing else. */
function createQuietClient() {
  const answer = { maybeSingle: () => Promise.resolve({ data: null, error: null }) };
  return { rpc: () => answer };
}

describe('content: the landing page', () => {
  it('every entry in LANDING_COPY has been delivered', () => {
    for (const [name, entry] of Object.entries(LANDING_COPY)) {
      assertEqual(entry.placeholder, false, `${name} is still a placeholder`);
      assert(entry.text.trim() !== '', `${name} has text`);
    }
  });

  it('has no tagline: the Boss chose none', () => {
    assertEqual(Object.hasOwn(LANDING_COPY, 'tagline'), false, 'LANDING_COPY has no tagline entry');
    const view = renderLanding({ doc: document, client: createQuietClient() });
    assertEqual(view.querySelector('.landing-tagline, [data-copy="tagline"]'), null);
  });

  it('renders no "[Placeholder: …]" text and nothing marked data-placeholder', () => {
    const view = renderLanding({ doc: document, client: createQuietClient() });
    assertEqual(countMarks(view.textContent), 0, view.textContent);
    assertEqual(view.querySelectorAll('[data-placeholder]').length, 0);
  });
});

describe('content: the Rules page', () => {
  it('every section and the game list have been delivered', () => {
    for (const { id, placeholder } of [...RULES_SECTIONS, GAME_LIST]) {
      assertEqual(placeholder, false, `${id} is still a placeholder`);
    }
  });

  it('renders no "[Placeholder: …]" text, nothing marked data-placeholder, and the link to the game list', () => {
    const view = renderRules({ doc: document });
    assertEqual(countMarks(view.textContent), 0, view.textContent);
    assertEqual(view.querySelectorAll('[data-placeholder]').length, 0);
    assert(view.querySelector(`a[href="${GAME_LIST.url}"]`), 'the game list is a link');
  });
});

describe('content: the bulk emails', () => {
  it('every email but the event reminder has been delivered, with no gap in its subject or message', () => {
    for (const kind of COMPLETE_EMAILS) {
      assertEqual(EMAIL_TEMPLATES[kind].placeholder, false, `${kind} is still a placeholder`);
      const { subject, body } = buildEmailDraft(kind, KNOWN_FACTS);
      assertEqual(countMarks(subject) + countMarks(body), 0, `${kind}: ${subject}\n${body}`);
    }
  });

  it('the event reminder keeps exactly one gap, its last-minute details, for the Boss to write when sending', () => {
    assertEqual(EMAIL_TEMPLATES[EMAIL_KIND.EVENT_REMINDER].placeholder, true);
    const { subject, body } = buildEmailDraft(EMAIL_KIND.EVENT_REMINDER, KNOWN_FACTS);
    assertEqual(countMarks(subject), 0, subject);
    assertEqual(countMarks(body), 1, body);
    assert(/last-minute details/.test(body), body);
  });
});

describe('content: index.html and the Invite email', () => {
  it('index.html has no element marked data-placeholder', async () => {
    const doc = new DOMParser().parseFromString(await readRepoFile(INDEX_PATH), 'text/html');
    const marked = [...doc.querySelectorAll('[data-placeholder]')].map((element) => element.outerHTML);
    assertEqual(marked, []);
  });

  it('the Invite email has no "[Placeholder: …]" text left', async () => {
    const template = await readRepoFile(INVITE_TEMPLATE_PATH);
    assertEqual(countMarks(template), 0, template);
  });
});
