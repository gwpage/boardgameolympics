/**
 * tests/js/test_019_rules.js: the Rules page (ISSUE-019).
 *
 * Covers:
 *  1. public/js/rules.js: the sections, their paragraphs and bulleted lists,
 *     how placeholder copy is marked, and the link to the game list.
 *  2. The page in the app: a member opening #/rules gets it.
 *
 * Tests that depend on whether copy has been delivered pass their own copy or
 * link to renderRules(), so delivering the real ones doesn't break them.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { GAME_LIST, GAME_LIST_COMING_SOON, RULES_SECTIONS, renderRules } from '../../public/js/rules.js';
import { SITE_NAME, startApp } from '../../public/js/app.js';
import { ACCOUNT, ROLE, VIEW } from '../../public/js/router.js';

/**
 * The sections the page must have, by the id each carries in
 * data-rules-section. ISSUE-019 also built a code of conduct and an FAQ,
 * both optional; the Boss dropped them (ISSUE-040, 2026-12-12).
 */
const REQUIRED_SECTIONS = ['rules', 'schedule'];

const SHEET_URL = 'https://docs.google.com/spreadsheets/d/test-sheet/edit';
const SHEET_URL_PREFIX = 'https://docs.google.com/spreadsheets/';

/**
 * Made-up copy: a delivered section with HTML-like text in it, a delivered
 * list with no paragraphs, and a placeholder with a paragraph, a list item
 * and a question.
 */
const TEST_SECTIONS = [
  { id: 'rules', heading: 'Event rules', placeholder: false, paragraphs: ['First <b>bold</b> paragraph.', 'Second paragraph.'] },
  { id: 'list', heading: 'A list', placeholder: false, items: ['First <b>item</b>.', 'Second item.'] },
  {
    id: 'faq',
    heading: 'FAQ',
    placeholder: true,
    paragraphs: ['Common questions.'],
    items: ['A rule to come.'],
    questions: [{ question: 'Can I bring <i>snacks</i>?', answer: 'Yes & please do.' }],
  },
];

function sectionElement(view, id) {
  return view.querySelector(`[data-rules-section="${id}"]`);
}

describe('rules: sections', () => {
  it('has a page heading that can take focus after navigation', () => {
    const view = renderRules({ doc: document });
    assertEqual(view.dataset.view, VIEW.RULES);
    const heading = view.querySelector('h1');
    assertEqual(heading?.textContent, 'Rules');
    assertEqual(heading.getAttribute('tabindex'), '-1');
  });

  it('renders every section heading: rules, schedule and the game list', () => {
    const view = renderRules({ doc: document });
    for (const id of REQUIRED_SECTIONS) {
      assert(RULES_SECTIONS.some((section) => section.id === id), `RULES_SECTIONS has ${id}`);
    }
    for (const { id, heading } of [...RULES_SECTIONS, GAME_LIST]) {
      const section = sectionElement(view, id);
      assert(section, `${id} is rendered`);
      const headingElement = section.querySelector('h2');
      assertEqual(headingElement?.textContent, heading);
      assertEqual(section.getAttribute('aria-labelledby'), headingElement.id, `${id} is labelled by its heading`);
    }
    assertEqual(view.querySelectorAll('h2').length, RULES_SECTIONS.length + 1, 'and no others');
  });

  it('renders every paragraph, question and answer as text, never as HTML', () => {
    const view = renderRules({ doc: document }, { sections: TEST_SECTIONS });
    assertEqual(
      [...sectionElement(view, 'rules').querySelectorAll('p')].map((paragraph) => paragraph.textContent),
      ['First <b>bold</b> paragraph.', 'Second paragraph.']
    );
    const faq = sectionElement(view, 'faq');
    assertEqual(faq.querySelector('h3').textContent, 'Can I bring <i>snacks</i>?');
    assert(faq.textContent.includes('Yes & please do.'));
    assertEqual(view.querySelectorAll('b, i').length, 0);
  });

  it('renders `items` as one bulleted list, after the paragraphs, as text', () => {
    const view = renderRules({ doc: document }, { sections: TEST_SECTIONS });
    const list = sectionElement(view, 'list');
    assertEqual(list.querySelectorAll('ul').length, 1, 'one list');
    assertEqual(
      [...list.querySelectorAll('ul > li')].map((item) => item.textContent),
      ['First <b>item</b>.', 'Second item.']
    );
    assertEqual(list.querySelectorAll('p').length, 0, 'no empty paragraphs when there are none');
    assertEqual(sectionElement(view, 'rules').querySelectorAll('ul').length, 0, 'no empty list when there are no items');
    const faq = sectionElement(view, 'faq');
    assertEqual(faq.querySelector('ul').previousElementSibling.tagName, 'P', 'the list comes after the paragraphs');
    assertEqual(faq.querySelector('ul').nextElementSibling.tagName, 'H3', 'and before the questions');
  });

  it('marks placeholder sections on the page and with data-placeholder, and delivered ones with neither', () => {
    const view = renderRules({ doc: document }, { sections: TEST_SECTIONS });
    const delivered = sectionElement(view, 'rules');
    assertEqual(delivered.hasAttribute('data-placeholder'), false);
    assert(!delivered.textContent.includes('[Placeholder'));
    const waiting = sectionElement(view, 'faq');
    assertEqual(waiting.hasAttribute('data-placeholder'), true);
    assert(waiting.querySelector('p').textContent.startsWith('[Placeholder: '), waiting.textContent);
    assertEqual(waiting.querySelector('li').textContent, '[Placeholder: A rule to come.]');
    const deliveredList = sectionElement(view, 'list');
    assertEqual(deliveredList.hasAttribute('data-placeholder'), false);
    assert(!deliveredList.textContent.includes('[Placeholder'));
  });

  it('the copy in the repo is marked the same way, and no section is empty', () => {
    const view = renderRules({ doc: document });
    for (const { id, placeholder } of RULES_SECTIONS) {
      const section = sectionElement(view, id);
      assertEqual(section.hasAttribute('data-placeholder'), placeholder, id);
      assertEqual(section.textContent.includes('[Placeholder: '), placeholder, id);
      assert(section.querySelector('p, li')?.textContent.trim(), `${id} has text`);
    }
  });
});

describe('rules: the game list link', () => {
  it('opens the sheet in a new tab, with rel="noopener noreferrer", and says so to screen readers', () => {
    const view = renderRules({ doc: document }, { gameList: { ...GAME_LIST, url: SHEET_URL, placeholder: false } });
    const link = sectionElement(view, GAME_LIST.id).querySelector('a');
    assert(link, 'there is a link');
    assertEqual(link.getAttribute('href'), SHEET_URL);
    assertEqual(link.getAttribute('target'), '_blank');
    assertEqual(link.getAttribute('rel'), 'noopener noreferrer');
    assert(/new tab/i.test(link.textContent), link.textContent);
    assert(!view.textContent.includes(GAME_LIST_COMING_SOON));
  });

  it('while the URL is a placeholder, says "Game list coming soon" and has no link', () => {
    const view = renderRules({ doc: document }, { gameList: { ...GAME_LIST, url: SHEET_URL, placeholder: true } });
    const section = sectionElement(view, GAME_LIST.id);
    assert(GAME_LIST_COMING_SOON.includes('Game list coming soon'));
    assert(section.textContent.includes(GAME_LIST_COMING_SOON));
    assertEqual(section.querySelectorAll('a').length, 0);
    assertEqual(section.hasAttribute('data-placeholder'), true);
  });

  it('the repo\'s own link: either still a placeholder, or a real Google Sheets address', () => {
    assert(
      GAME_LIST.placeholder || GAME_LIST.url.startsWith(SHEET_URL_PREFIX),
      `GAME_LIST.placeholder is false, so url must start with ${SHEET_URL_PREFIX}: ${GAME_LIST.url}`
    );
    const view = renderRules({ doc: document });
    const link = sectionElement(view, GAME_LIST.id).querySelector('a');
    assertEqual(link?.getAttribute('href') ?? null, GAME_LIST.placeholder ? null : GAME_LIST.url);
  });
});

describe('rules: in the app', () => {
  it('a member on #/rules gets this page, titled "Rules", in the member layout', async () => {
    const session = { user: { id: '0b6f3c1e-1111-4a3b-9c1d-000000000019', email: 'alex@example.com' } };
    // Answers the calls app.js makes. Anything the sidebar asks for resolves to "no row".
    const builder = new Proxy(
      {},
      {
        get: (target, property) =>
          property === 'then' ? undefined : property === 'maybeSingle' ? () => Promise.resolve({ data: null, error: null }) : () => builder,
      }
    );
    const client = {
      auth: {
        getSession: () => Promise.resolve({ data: { session }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      },
      from: () => builder,
      rpc: () => builder,
    };
    const appRoot = document.createElement('main');
    const doc = { title: '' };
    const app = await startApp({
      client,
      appRoot,
      nav: document.createElement('nav'),
      logoutButton: document.createElement('button'),
      doc,
      storage: null, // storage: null keeps the test page's own localStorage out of it (the invite token store, ISSUE-012).
      win: {
        location: { hash: '#/rules', pathname: '/public/', search: '', href: 'https://bgo.example/public/#/rules' },
        history: { state: null, replaceState() {} },
        addEventListener() {},
        removeEventListener() {},
      },
      loadMembership: async () => ({ state: ACCOUNT.MEMBER, profile: { id: '5d1c2b3a-2222-4c3d-8e9f-000000000019', name: 'Alex', role: ROLE.USER } }),
    });
    try {
      const page = appRoot.querySelector(`[data-view="${VIEW.RULES}"]`);
      assertEqual(page?.querySelectorAll('[data-rules-section]').length, RULES_SECTIONS.length + 1);
      assert(appRoot.querySelector('aside'), 'beside the sidebar');
      assertEqual(doc.title, `Rules · ${SITE_NAME}`);
    } finally {
      app.stop();
    }
  });
});
