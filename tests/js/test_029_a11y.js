/**
 * tests/js/test_029_a11y.js: responsive design and accessibility (ISSUE-029;
 * SPEC § Responsive Design, COLORS.md).
 *
 * Covers:
 *  1. Contrast, computed from the colour tokens in public/css/styles.css:
 *     every text colour the site uses against every background it sits on
 *     (WCAG 1.4.3, AA), and the colours of focus rings, field borders and
 *     icons (WCAG 1.4.11). A coverage check makes sure every `color:` in the
 *     stylesheet is one of the colours checked here, so a new text colour
 *     can't slip in unchecked.
 *  2. Every view, rendered for real. The real app (app.js's startApp) runs
 *     inside an iframe holding index.html's markup, without its scripts, and
 *     the real stylesheet, against a fake Supabase client full of
 *     deliberately long names, addresses and words. Each view is then checked
 *     the way a phone and a keyboard would meet it:
 *       - every image has alt text; every form field has a label; every
 *         button and link has a name;
 *       - click handlers sit only on buttons, links and form controls, and
 *         every disclosure (aria-expanded) is a real button;
 *       - no sideways scrolling at 320, 375, 768, 1024 or 1280 px wide;
 *       - touch targets at least 44 × 44 px on a 320 px screen (links inside
 *         a sentence are exempt, as WCAG 2.5.8 allows);
 *       - every control keyboard users can reach shows the site's focus ring.
 *     The iframe is the viewport, so the stylesheet's media queries see its
 *     width, just as they'd see a phone's. It has a classic scrollbar, as
 *     desktop Chrome does, so at 320px the page gets about 305px: a little
 *     stricter than a phone, whose scrollbars float over the page.
 *
 * The phone, tablet and screen-reader checks that need eyes and hands are in
 * tests/manual/test_029_responsive_a11y.md.
 *
 * Nothing touches the network: Supabase is a fake, every person has the
 * default avatar (a local file), and the frame loads only repo files.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import { startApp } from '../../public/js/app.js';
import { initTheme, LIGHT } from '../../public/js/theme.js';

/* ------------------------------------------------------------------------- */
/* Constants                                                                 */
/* ------------------------------------------------------------------------- */

const REPO_ROOT = new URL('../../', import.meta.url);
const PUBLIC_ROOT = new URL('public/', REPO_ROOT);
const STYLESHEET_PATH = 'public/css/styles.css';

const LIGHT_TOKEN_SELECTOR = ':root';
const DARK_TOKEN_SELECTOR = '[data-theme="dark"]';

/** WCAG 2.2 AA minimums. */
const AA_NORMAL_TEXT = 4.5;
const AA_LARGE_TEXT = 3; // 24px, or 18.66px bold, and up (WCAG 1.4.3)
const AA_NON_TEXT = 3; // focus rings, field borders, icons (WCAG 1.4.11)

/** Widths checked for sideways scrolling: the smallest phone the spec names, a common phone, a tablet, a small laptop, a desktop. */
const LAYOUT_WIDTHS_PX = Object.freeze([320, 375, 768, 1024, 1280]);
const PHONE_WIDTH_PX = 320;
const FRAME_HEIGHT_PX = 900;

/** HTTP statuses the fake Supabase client answers with. */
const HTTP_UNAUTHORIZED = 401;
const HTTP_SERVER_ERROR = 500;

/** The issue's touch-target minimum (ISSUE-029 § Acceptance Criteria). */
const MIN_TARGET_PX = 44;
/** Layout rounding: a 44px box can measure 43.99. */
const LAYOUT_TOLERANCE_PX = 0.5;

/** The site's focus ring is a 2px outline in --text-link (styles.css). */
const MIN_FOCUS_RING_PX = 2;

/** How long a view may take to finish its (fake, instant) loads. */
const VIEW_READY_TIMEOUT_MS = 3000;
const POLL_INTERVAL_MS = 10;

/** Pointer and mouse events: a handler for any of these is a click handler for this test's purposes. */
const POINTER_EVENT_TYPES = new Set(['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend']);

/** Elements that are keyboard-operable on their own, so a click handler on them is fine. */
const INTERACTIVE_SELECTOR = 'a[href], button, input, select, textarea, summary';

/** Everything a keyboard or a finger might be expected to reach. */
const CONTROL_SELECTOR = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/** Form fields that need a label. */
const FIELD_SELECTOR = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]), select, textarea';

/** A checkbox or radio can be tapped on its label too, so the box and its labels together are what's measured. */
const CHOICE_INPUT_TYPES = new Set(['checkbox', 'radio']);

/* ------------------------------------------------------------------------- */
/* Contrast                                                                  */
/* ------------------------------------------------------------------------- */

/*
 * Text colours and what they sit on, as styles.css uses them. `fg` or `bg`
 * may differ by theme ({ light, dark }) where the stylesheet overrides one
 * for the dark theme.
 */
const TEXT_PAIRS = Object.freeze([
  ...['--bg-page', '--bg-card', '--bg-subtle'].flatMap((bg) => [
    { fg: '--text-primary', bg, min: AA_NORMAL_TEXT, what: 'body text' },
    { fg: '--text-secondary', bg, min: AA_NORMAL_TEXT, what: 'secondary text: timestamps, hints, nav links' },
    { fg: '--text-link', bg, min: AA_NORMAL_TEXT, what: 'links and link-styled buttons' },
  ]),
  { fg: '--btn-secondary', bg: '--bg-card', min: AA_NORMAL_TEXT, what: 'red button labels: Delete, Remove, Start the new year' },
  { fg: '--btn-secondary-hover', bg: '--bg-subtle', min: AA_NORMAL_TEXT, what: 'red button labels while hovered (.login-submit:hover is --bg-subtle)' },
  { fg: '--bg-card', bg: '--text-primary', min: AA_NORMAL_TEXT, what: "the meeple likers' tooltip (the page's colours swapped)" },
  {
    fg: { light: '--bg-card', dark: '--text-primary' },
    bg: '--btn-primary',
    min: AA_LARGE_TEXT,
    what: 'the landing page\'s filled "Log in or register" button (20px bold, so large text)',
  },
  {
    fg: { light: '--bg-card', dark: '--text-primary' },
    bg: '--btn-primary-hover',
    min: AA_LARGE_TEXT,
    what: 'the same button while hovered',
  },
]);

/*
 * Colours that aren't text but must still be seen (WCAG 1.4.11). Like
 * TEXT_PAIRS, but `themes` limits a pair to the theme it appears in.
 */
const NON_TEXT_PAIRS = Object.freeze([
  ...['--bg-page', '--bg-card', '--bg-subtle'].map((bg) => ({ fg: '--text-link', bg, min: AA_NON_TEXT, what: 'the focus ring' })),
  { fg: '--text-muted', bg: '--bg-card', min: AA_NON_TEXT, what: "text fields' borders (.login-input)" },
  { fg: '--meeple-active', bg: '--bg-card', min: AA_NON_TEXT, what: "a given meeple's icon and outline" },
  { fg: '--meeple-active', bg: '--bg-subtle', min: AA_NON_TEXT, what: "a given meeple's icon and outline, hovered" },
  { fg: '--meeple-inactive', bg: '--bg-card', min: AA_NON_TEXT, what: 'a meeple not yet given (icon)' },
  { fg: '--meeple-inactive', bg: '--bg-subtle', min: AA_NON_TEXT, what: 'a meeple not yet given (icon), hovered' },
  { fg: '--color-gold', bg: '--bg-card', min: AA_NON_TEXT, what: "the theme toggle's sun", themes: ['dark'] },
]);

/*
 * Shortfalls the Boss has accepted (2026-12-09; ADR-036, ADR-047). The meeple
 * icons are under 3:1, but the count beside each icon and the pill around it
 * keep the button findable, and a given meeple's orange pill and bold count
 * mark it too. "theme: foreground on background", as shortfalls() names them.
 */
const ACCEPTED_SHORTFALLS = new Set([
  'light: --meeple-active on --bg-subtle',
  'light: --meeple-inactive on --bg-card',
  'light: --meeple-inactive on --bg-subtle',
  'dark: --meeple-inactive on --bg-card',
  'dark: --meeple-inactive on --bg-subtle',
]);

/*
 * Tokens styles.css may use as `color:` besides the text colours above:
 * each says why it isn't checked as text.
 */
const NON_TEXT_COLOR_USES = Object.freeze({
  '--meeple-inactive': { selector: /\.meeple-icon\b/, why: 'paints the meeple icon (checked as non-text)' },
  '--meeple-active': { selector: /\.meeple-icon\b/, why: 'paints the meeple icon (checked as non-text)' },
  '--color-gold': { selector: /\.theme-toggle\[data-icon="sun"\]/, why: "paints the toggle's sun icon (checked as non-text)" },
  '--text-muted': { selector: /:disabled\b/, why: "labels a disabled control, which WCAG 1.4.3 exempts" },
});

/** Strips comments, keeping offsets, so a rule's line number can still be found. */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

/** Every rule as { selector, body, line }. Nested blocks (media queries) are flattened to their inner rules. */
function cssRules(css) {
  const clean = stripComments(css);
  const rules = [];
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].replace(/^[\s\S]*\{/, '').trim().replace(/\s+/g, ' ');
    rules.push({ selector, body: match[2], line: clean.slice(0, match.index).split('\n').length });
  }
  return rules;
}

/** The token declarations of the block with exactly this selector. */
function tokenValues(css, selector) {
  const rule = cssRules(css).find((candidate) => candidate.selector === selector);
  assert(rule, `styles.css has no ${selector} block`);
  return new Map([...rule.body.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-f]{6})\b/gi)].map(([, token, hex]) => [token, hex.toUpperCase()]));
}

/** Relative luminance (WCAG 2.2, § Definitions). */
function luminance(hex) {
  const channels = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
  const [r, g, b] = channels.map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two #RRGGBB colours, from 1 to 21. */
function contrastRatio(first, second) {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

let stylesheetText = null;
async function stylesheet() {
  if (stylesheetText === null) {
    const response = await fetch(new URL(STYLESHEET_PATH, REPO_ROOT));
    assert(response.ok, `couldn't read ${STYLESHEET_PATH}: HTTP ${response.status}`);
    stylesheetText = await response.text();
  }
  return stylesheetText;
}

async function themes() {
  const css = await stylesheet();
  const light = tokenValues(css, LIGHT_TOKEN_SELECTOR);
  // The dark block overrides; a token it leaves out keeps its light value.
  const dark = new Map([...light, ...tokenValues(css, DARK_TOKEN_SELECTOR)]);
  return { light, dark };
}

const forTheme = (token, theme) => (typeof token === 'string' ? token : token[theme]);

/**
 * Each pair that falls short, as a line saying which, where and by how much.
 * An accepted shortfall goes in `accepted` (its key) instead of `problems`.
 */
function shortfalls(pairs, palettes) {
  const problems = [];
  const accepted = [];
  for (const [theme, palette] of Object.entries(palettes)) {
    for (const pair of pairs) {
      if (pair.themes && !pair.themes.includes(theme)) {
        continue;
      }
      const fg = forTheme(pair.fg, theme);
      const bg = forTheme(pair.bg, theme);
      assert(palette.has(fg) && palette.has(bg), `unknown token in pair ${fg} on ${bg}`);
      const ratio = contrastRatio(palette.get(fg), palette.get(bg));
      if (ratio + Number.EPSILON >= pair.min) {
        continue;
      }
      const key = `${theme}: ${fg} on ${bg}`;
      if (ACCEPTED_SHORTFALLS.has(key)) {
        accepted.push(key);
      } else {
        problems.push(`${theme}: ${fg} ${palette.get(fg)} on ${bg} ${palette.get(bg)} is ${ratio.toFixed(2)}:1, needs ${pair.min}:1 (${pair.what})`);
      }
    }
  }
  return Object.assign(problems, { accepted });
}

describe('ISSUE-029 contrast, from the colour tokens', () => {
  it('computes contrast ratios as WCAG defines them', () => {
    assertEqual(contrastRatio('#000000', '#FFFFFF').toFixed(2), '21.00');
    assertEqual(contrastRatio('#FFFFFF', '#FFFFFF').toFixed(2), '1.00');
    // A well-known pair: #767676 on white is the lightest grey that passes AA.
    assertEqual(contrastRatio('#767676', '#FFFFFF').toFixed(2), '4.54');
  });

  it('reads both themes from styles.css', async () => {
    const { light, dark } = await themes();
    for (const token of ['--text-primary', '--text-link', '--bg-card', '--btn-secondary']) {
      assert(light.has(token) && dark.has(token), `${token} is in both themes`);
    }
    assert(light.get('--bg-card') !== dark.get('--bg-card'), 'the dark theme overrides the light one');
  });

  it('text, links and button labels meet WCAG AA in both themes', async () => {
    const problems = shortfalls(TEXT_PAIRS, await themes());
    assertEqual(problems.length, 0, `contrast too low:\n  ${problems.join('\n  ')}`);
  });

  it('focus rings, field borders and icons reach 3:1 in both themes, apart from the accepted meeple colours', async () => {
    const problems = shortfalls(NON_TEXT_PAIRS, await themes());
    assertEqual(problems.length, 0, `contrast too low:\n  ${problems.join('\n  ')}`);
  });

  it('every accepted shortfall still falls short, so a fixed one leaves the list', async () => {
    const palettes = await themes();
    const { accepted } = shortfalls([...TEXT_PAIRS, ...NON_TEXT_PAIRS], palettes);
    const stale = [...ACCEPTED_SHORTFALLS].filter((key) => !accepted.includes(key));
    assertEqual(stale.length, 0, `these pass now; remove them from ACCEPTED_SHORTFALLS: ${stale.join(', ')}`);
  });

  it('every text colour in styles.css is one of the colours checked above', async () => {
    const checked = new Set(TEXT_PAIRS.flatMap(({ fg }) => (typeof fg === 'string' ? [fg] : Object.values(fg))));
    const unchecked = [];
    for (const { selector, body, line } of cssRules(await stylesheet())) {
      for (const [, token] of body.matchAll(/(?<![\w-])color\s*:\s*var\((--[\w-]+)\)/g)) {
        const exception = NON_TEXT_COLOR_USES[token];
        if (checked.has(token) || exception?.selector.test(selector)) {
          continue;
        }
        unchecked.push(`line ${line}: ${selector} { color: var(${token}) }`);
      }
    }
    assertEqual(unchecked.length, 0, `text colours not in TEXT_PAIRS (add the pair, or explain in NON_TEXT_COLOR_USES):\n  ${unchecked.join('\n  ')}`);
  });
});

/* ------------------------------------------------------------------------- */
/* Fake data: long on purpose, to push the layout                            */
/* ------------------------------------------------------------------------- */

const YEAR = 2026;
const EVENT_DATE = '2026-06-13';
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

const ADMIN = Object.freeze({
  id: '5d1c2b3a-2222-4c3d-8e9f-000000000001',
  name: 'Robin Admin',
  email: 'robin@example.com',
  country: 'Freedonia',
  flag_url: null,
  rsvp: 'attending',
  role: 'admin',
  is_active: true,
  deactivated_at: null,
  registered_at: minutesAgo(60 * 24 * 30),
  auth_user_id: '0b6f3c1e-1111-4a3b-9c1d-000000000001',
});

const LONG_NAME = 'Maximiliana Featherstonehaugh-Worthington';
const LONG_EMAIL = 'maximiliana.featherstonehaugh-worthington@example-mail.co.uk';
const LONG_COUNTRY = 'The United Federation of Extraordinarily Long Country Names';
/** One unbroken word, wider than a phone: it must wrap, not widen the page. */
const LONG_WORD = 'https://example.com/a/very/long/address/with/no/spaces/at/all/that/must/wrap/inside/its/box';

const PEOPLE = Object.freeze([
  ADMIN,
  {
    ...ADMIN,
    id: '5d1c2b3a-2222-4c3d-8e9f-000000000002',
    name: LONG_NAME,
    email: LONG_EMAIL,
    country: LONG_COUNTRY,
    rsvp: 'no_response',
    role: 'user',
    auth_user_id: '0b6f3c1e-1111-4a3b-9c1d-000000000002',
  },
  {
    ...ADMIN,
    id: '5d1c2b3a-2222-4c3d-8e9f-000000000003',
    name: 'Sam',
    email: 'sam@example.com',
    country: 'Elbonia',
    rsvp: 'not_attending',
    role: 'user',
    auth_user_id: '0b6f3c1e-1111-4a3b-9c1d-000000000003',
  },
  {
    ...ADMIN,
    id: '5d1c2b3a-2222-4c3d-8e9f-000000000004',
    name: 'Pat Not-Yet-Registered',
    email: 'pat@example.com',
    country: null,
    rsvp: 'no_response',
    role: 'user',
    registered_at: null,
    auth_user_id: null,
  },
  {
    ...ADMIN,
    id: '5d1c2b3a-2222-4c3d-8e9f-000000000005',
    name: 'Former Guest',
    email: 'former@example.com',
    country: null,
    rsvp: 'no_response',
    role: 'user',
    is_active: false,
    deactivated_at: minutesAgo(60 * 24),
    auth_user_id: null,
  },
]);

const SETTINGS = Object.freeze({
  id: 1,
  year: YEAR,
  event_date: EVENT_DATE,
  theme_title: 'Around the World in Eighty Games: The Extraordinarily Long Edition',
  theme_desc: `Bring a game from your country.\nDress up if you like.\n${LONG_WORD}`,
  updated_at: minutesAgo(90),
});

const liker = (person) => ({ user_id: person.id, liker: { name: person.name } });

const MESSAGES = Object.freeze([
  {
    id: 'msg-3',
    text: `Has anyone got a spare copy of the rules? Here's the link: ${LONG_WORD}`,
    created_at: minutesAgo(5),
    author: { id: PEOPLE[1].id, name: LONG_NAME, flag_url: null },
    likes: [liker(PEOPLE[2]), liker(PEOPLE[3]), liker(PEOPLE[1])],
  },
  {
    id: 'msg-2',
    text: 'Looking forward to it!\nSee you all there.',
    created_at: minutesAgo(120),
    author: { id: PEOPLE[2].id, name: 'Sam', flag_url: null },
    likes: [liker(ADMIN)],
  },
  {
    id: 'msg-1',
    text: 'Welcome, everyone.',
    created_at: minutesAgo(60 * 24 * 3),
    author: { id: ADMIN.id, name: ADMIN.name, flag_url: null },
    likes: [],
  },
]);

const FEED = Object.freeze([
  { id: 'feed-2', kind: 'message', occurred_at: minutesAgo(5), actor_name: LONG_NAME, actor_flag_url: null, country: null, message_preview: MESSAGES[0].text },
  { id: 'feed-1', kind: 'claim', occurred_at: minutesAgo(60), actor_name: LONG_NAME, actor_flag_url: null, country: LONG_COUNTRY, message_preview: null },
]);

const invitation = (fields) => ({
  id: 'inv',
  type: 'link',
  email: null,
  token: '8f14e45fceea167a5a36dedd4bea2543'.repeat(2), // 64 hex characters, like the database's (auth.js)
  status: 'pending',
  max_uses: 1,
  use_count: 0,
  event_year: YEAR,
  created_at: minutesAgo(60),
  accepted_at: null,
  revoked_at: null,
  ...fields,
});

const INVITATIONS = Object.freeze([
  invitation({ id: 'inv-4', max_uses: 10, use_count: 3, created_at: minutesAgo(10) }),
  invitation({ id: 'inv-3', type: 'email', email: LONG_EMAIL, token: null, created_at: minutesAgo(20) }),
  invitation({ id: 'inv-2', type: 'email', email: 'sam@example.com', token: null, status: 'accepted', use_count: 1, accepted_at: minutesAgo(30) }),
  invitation({ id: 'inv-1', status: 'revoked', revoked_at: minutesAgo(40) }),
]);

/* ------------------------------------------------------------------------- */
/* A fake Supabase client that answers every view                            */
/* ------------------------------------------------------------------------- */

/**
 * A query that can be narrowed, paged and awaited like supabase-js's.
 * `source` is an array of rows (filtered by eq() on columns they have, and
 * empty for a second page, so infinite scrolls stop), a single value (an
 * RPC's scalar or row), or { error }.
 */
function fakeQuery(source) {
  const filters = [];
  let page = 1;
  let one = false;
  let payload = null;

  const answer = () => {
    if (source && source.error) {
      return { data: null, error: source.error, status: source.status ?? HTTP_SERVER_ERROR };
    }
    if (!Array.isArray(source)) {
      return { data: source, error: null, status: 200 };
    }
    if (payload !== null) {
      // insert / update / delete: echo the row, as `.select()` after a write would.
      const row = Array.isArray(payload) ? payload[0] : payload;
      return { data: one ? { ...source[0], ...row } : [{ ...source[0], ...row }], error: null, status: 200 };
    }
    const rows = page > 1 ? [] : source.filter((row) => filters.every(([column, value]) => !(column in row) || row[column] === value));
    return { data: one ? (rows[0] ?? null) : rows, error: null, status: 200 };
  };

  const builder = {
    select: () => builder,
    order: () => builder,
    limit: () => builder,
    eq(column, value) {
      filters.push([column, value]);
      return builder;
    },
    // applyKeysetPage adds or() only for the pages after the first.
    or() {
      page += 1;
      return builder;
    },
    insert(row) {
      payload = row;
      return builder;
    },
    update(row) {
      payload = row;
      return builder;
    },
    delete() {
      payload = {};
      return builder;
    },
    single() {
      one = true;
      return builder;
    },
    maybeSingle() {
      one = true;
      return builder;
    },
    then(resolve, reject) {
      return Promise.resolve(answer()).then(resolve, reject);
    },
  };
  return builder;
}

/** The answers to claim_membership (ISSUE-012) for each kind of visitor. */
const CLAIMS = Object.freeze({
  admin: { outcome: 'existing', id: ADMIN.id, name: ADMIN.name, role: 'admin', registered: true },
  needsRegistration: { outcome: 'created', id: PEOPLE[3].id, name: PEOPLE[3].name, role: 'user', registered: false },
  notInvited: { outcome: 'not_invited', id: null, name: null, role: null, registered: null },
  unavailable: { error: { message: 'Failed to fetch' } },
  // What PostgREST answers when the sign-in token was stripped on the way
  // (ISSUE-033): the call arrives as anon, which may not run the function.
  tokenBlocked: { status: HTTP_UNAUTHORIZED, error: { code: '42501', message: 'permission denied for function claim_membership' } },
});

function sessionFor(email = ADMIN.email) {
  return { access_token: 'access-token', refresh_token: 'refresh-token', user: { id: ADMIN.auth_user_id, email } };
}

/**
 * @param {object} options
 * @param {object|null} options.session  null: signed out.
 * @param {object} [options.claim]  One of CLAIMS.
 */
function createFakeClient({ session, claim = CLAIMS.admin }) {
  const tables = {
    event_settings: [SETTINGS],
    activity_feed: FEED,
    messages: MESSAGES,
    message_likes: [{}],
    // The profile page reads the signed-in member's own row.
    users: [{ id: ADMIN.id, name: ADMIN.name, country: ADMIN.country, flag_url: null, rsvp: ADMIN.rsvp }],
    invitations: INVITATIONS,
  };
  const rpcs = {
    claim_membership: claim,
    current_event_year: YEAR,
    get_public_event_info: [{ year: YEAR, event_date: EVENT_DATE }],
    admin_list_users: PEOPLE,
  };
  return {
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({ error: null }),
      signInWithOAuth: async () => ({ data: {}, error: null }),
      signInWithOtp: async () => ({ data: {}, error: null }),
    },
    from(table) {
      assert(table in tables, `the fake client has no table ${table}`);
      return fakeQuery(tables[table]);
    },
    rpc(name) {
      assert(name in rpcs, `the fake client has no function ${name}`);
      return fakeQuery(rpcs[name]);
    },
    storage: {
      from: () => ({
        getPublicUrl: (path) => ({ data: { publicUrl: `https://example.supabase.co/storage/v1/object/public/flags/${path}` } }),
        upload: async () => ({ data: {}, error: null }),
        remove: async () => ({ data: [], error: null }),
      }),
    },
    functions: { invoke: async () => ({ data: null, error: null }) },
  };
}

/** A stand-in for `window`: location, history.replaceState, hashchange. */
function createFakeWindow(url) {
  let current = new URL(url);
  const listeners = new Set();
  return {
    location: {
      get hash() {
        return current.hash;
      },
      get pathname() {
        return current.pathname;
      },
      get search() {
        return current.search;
      },
      get href() {
        return current.href;
      },
    },
    history: {
      state: null,
      replaceState(state, unused, next) {
        current = new URL(next, current);
      },
    },
    addEventListener(type, listener) {
      if (type === 'hashchange') {
        listeners.add(listener);
      }
    },
    removeEventListener(type, listener) {
      listeners.delete(listener);
    },
    navigate(hash) {
      current = new URL(hash, current);
      for (const listener of [...listeners]) {
        listener(new Event('hashchange'));
      }
    },
  };
}

/** In-memory Storage, so the test page's own localStorage is never touched. */
function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
}

/* ------------------------------------------------------------------------- */
/* The frame: index.html's markup and the real stylesheet, at a set width   */
/* ------------------------------------------------------------------------- */

const SITE_URL = 'https://bgo.example/';
/*
 * The host the "something is blocking" message names. Dev's is the longer
 * kind (a 20-letter project ref, unbroken), so it's the one that must fit a
 * 320px screen; production names the site's own host.
 */
const DEV_API_HOST = 'abcdefghijklmnopqrst.supabase.co';

let frame = null; // { iframe, doc, win, clickTargets }
let app = null; // { kind, instance, win }

/** index.html without its scripts, so nothing starts by itself; <base> makes its relative paths load from public/. */
async function frameMarkup() {
  const response = await fetch(new URL('index.html', PUBLIC_ROOT));
  assert(response.ok, `couldn't read public/index.html: HTTP ${response.status}`);
  const parsed = new DOMParser().parseFromString(await response.text(), 'text/html');
  for (const script of parsed.querySelectorAll('script')) {
    script.remove();
  }
  const base = parsed.createElement('base');
  base.href = PUBLIC_ROOT.href;
  parsed.head.prepend(base);
  return `<!doctype html>${parsed.documentElement.outerHTML}`;
}

async function openFrame() {
  if (frame) {
    return frame;
  }
  const iframe = document.createElement('iframe');
  iframe.title = 'ISSUE-029 layout check';
  Object.assign(iframe.style, {
    position: 'absolute',
    left: '-10000px',
    top: '0',
    width: `${PHONE_WIDTH_PX}px`,
    height: `${FRAME_HEIGHT_PX}px`,
    border: '0',
  });
  const loaded = new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
  iframe.srcdoc = await frameMarkup();
  document.body.append(iframe);
  await loaded;

  const win = iframe.contentWindow;
  const doc = iframe.contentDocument;
  assert(win.getComputedStyle(doc.body).marginTop === '0px', 'the stylesheet loaded in the frame');

  // Record every element that gets a pointer or click handler. Views build
  // their elements with the frame's document, so they use its prototypes.
  const clickTargets = new Set();
  const addEventListener = win.EventTarget.prototype.addEventListener;
  win.EventTarget.prototype.addEventListener = function recordClickTarget(type, listener, options) {
    if (POINTER_EVENT_TYPES.has(type)) {
      clickTargets.add(this);
    }
    return addEventListener.call(this, type, listener, options);
  };

  initTheme({
    root: doc.documentElement,
    storage: memoryStorage(),
    mediaQuery: { matches: false },
    button: doc.getElementById('theme-toggle'),
  });
  assertEqual(doc.documentElement.dataset.theme, LIGHT);

  frame = { iframe, doc, win, clickTargets };
  return frame;
}

function setFrameWidth(widthPx) {
  frame.iframe.style.width = `${widthPx}px`;
  // Reading layout makes the frame reflow at its new width before anything is measured.
  void frame.doc.documentElement.offsetWidth;
}

function closeFrame() {
  app?.instance.stop();
  app = null;
  frame?.iframe.remove();
  frame = null;
}

/** Still fetching: a busy region, or a "Loading…" status. */
function isLoading(doc) {
  if (doc.querySelector('[aria-busy="true"]')) {
    return true;
  }
  return [...doc.querySelectorAll('[role="status"], .scroll-status')].some((element) => /loading/i.test(element.textContent));
}

async function waitFor(condition, what) {
  const deadline = Date.now() + VIEW_READY_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() > deadline) {
      // What the page says instead, so a fake that answers wrongly is easy to spot.
      const page = frame?.doc.querySelector('.member-page') ?? frame?.doc.getElementById('app');
      const showing = page?.textContent.replace(/\s+/g, ' ').trim().slice(-600);
      throw new Error(`timed out waiting for ${what}; the page shows: ${showing}`);
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/* ------------------------------------------------------------------------- */
/* The views                                                                 */
/* ------------------------------------------------------------------------- */

/** How each kind of visitor is faked. */
const VISITORS = Object.freeze({
  signedOut: () => createFakeClient({ session: null }),
  needsRegistration: () => createFakeClient({ session: sessionFor(PEOPLE[3].email), claim: CLAIMS.needsRegistration }),
  notInvited: () => createFakeClient({ session: sessionFor('stranger@example.com'), claim: CLAIMS.notInvited }),
  unavailable: () => createFakeClient({ session: sessionFor(), claim: CLAIMS.unavailable }),
  tokenBlocked: () => createFakeClient({ session: sessionFor(), claim: CLAIMS.tokenBlocked }),
  admin: () => createFakeClient({ session: sessionFor(), claim: CLAIMS.admin }),
});

/** Opens the likers of the first meeple others have given, as a tap does. */
function tapOpenLikers(doc, win) {
  const button = doc.querySelector('.meeple-toggle[aria-pressed="false"]');
  button.dispatchEvent(new win.PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true }));
  button.click();
}

/*
 * Every view. `ready` lists what shows once its data is in. `prepare` runs
 * at phone width after that, to open what a visitor would open. `logs`
 * allows a view that is meant to log a failure.
 */
const VIEWS = Object.freeze([
  {
    name: 'landing page, sign-in options open',
    visitor: 'signedOut',
    hash: '',
    ready: ['.landing-date time'],
    prepare: (doc) => doc.querySelector('.landing-login-button').click(),
    readyAfter: ['.login-options:not([hidden]) .login-email-form'],
  },
  { name: 'registration form', visitor: 'needsRegistration', hash: '', ready: ['.registration-form'] },
  { name: '"You\'re not on the guest list"', visitor: 'notInvited', hash: '', ready: ['[data-view="not_invited"]'] },
  { name: '"Can\'t reach Board Game Olympics"', visitor: 'unavailable', hash: '', ready: ['[data-view="unavailable"]'], logs: true },
  {
    name: '"Something on this device is blocking Board Game Olympics"',
    visitor: 'tokenBlocked',
    hash: '',
    ready: ['[data-view="token_blocked"]'],
    logs: true,
    apiHost: DEV_API_HOST,
  },
  { name: 'dashboard', visitor: 'admin', hash: '#/', ready: ['.sidebar-date', '.feed-item', '.board-message .meeple-toggle'] },
  {
    name: 'dashboard on a phone, theme opened and likers showing',
    visitor: 'admin',
    hash: '#/',
    ready: ['.sidebar-date', '.feed-item', '.board-message .meeple-toggle'],
    prepare: (doc, win) => {
      doc.querySelector('.sidebar-toggle').click();
      tapOpenLikers(doc, win);
    },
    readyAfter: ['.sidebar-toggle[aria-expanded="true"]', '.meeple[data-open]'],
  },
  { name: 'rules', visitor: 'admin', hash: '#/rules', ready: ['.rules-section'] },
  { name: 'profile', visitor: 'admin', hash: '#/profile', ready: ['.profile-form', '.flag-upload'] },
  { name: 'admin: invitations', visitor: 'admin', hash: '#/admin/invitations', ready: ['.invitations-table'] },
  { name: 'admin: users', visitor: 'admin', hash: '#/admin/users', ready: ['.admin-users-table'] },
  { name: "admin: a person's page", visitor: 'admin', hash: `#/admin/users/${PEOPLE[1].id}`, ready: ['.admin-user-facts'] },
  { name: 'admin: register someone', visitor: 'admin', hash: '#/admin/users/new', ready: ['.admin-user-form'] },
  { name: 'admin: flags', visitor: 'admin', hash: '#/admin/flags', ready: ['.admin-flags-download'] },
  { name: 'admin: theme', visitor: 'admin', hash: '#/admin/theme', ready: ['.admin-theme-form'] },
  { name: 'admin: emails', visitor: 'admin', hash: '#/admin/emails', ready: ['.admin-emails-section'] },
  { name: 'admin: messages', visitor: 'admin', hash: '#/admin/messages', ready: ['.moderation-list .board-message'] },
  { name: 'admin: new year', visitor: 'admin', hash: '#/admin/new-year', ready: ['.admin-new-year-effects'] },
]);

const shownView = { name: null, logged: [] };

/**
 * Shows `view` in the frame, reusing the running app when the visitor is the
 * same, and records anything logged while it loaded.
 */
async function show(view) {
  if (shownView.name === view.name) {
    return frame;
  }
  const { doc } = await openFrame();
  setFrameWidth(PHONE_WIDTH_PX);
  const logged = [];
  const original = { error: console.error, warn: console.warn };
  console.error = (...args) => logged.push(`error: ${args.map(String).join(' ')}`);
  console.warn = (...args) => logged.push(`warn: ${args.map(String).join(' ')}`);
  try {
    if (app?.kind !== view.visitor || view.prepare || shownView.prepared) {
      app?.instance.stop();
      const win = createFakeWindow(`${SITE_URL}${view.hash}`);
      const instance = await startApp({
        client: VISITORS[view.visitor](),
        appRoot: doc.getElementById('app'),
        nav: doc.getElementById('site-nav'),
        logoutButton: doc.getElementById('logout-button'),
        win,
        doc,
        storage: memoryStorage(),
        apiHost: view.apiHost, // undefined: startApp's default
      });
      app = { kind: view.visitor, instance, win };
    } else {
      app.win.navigate(view.hash || '#/');
    }
    const ready = (selectors) => () => selectors.every((selector) => doc.querySelector(selector)) && !isLoading(doc);
    await waitFor(ready(view.ready), `${view.name}: ${view.ready.join(', ')}`);
    if (view.prepare) {
      view.prepare(doc, frame.win);
      await waitFor(ready(view.readyAfter), `${view.name}: ${view.readyAfter.join(', ')}`);
    }
  } catch (error) {
    // What the view logged usually says why it never got there.
    error.message += logged.length > 0 ? `\n  logged:\n  ${logged.join('\n  ')}` : '';
    throw error;
  } finally {
    console.error = original.error;
    console.warn = original.warn;
  }
  shownView.name = view.name;
  shownView.prepared = Boolean(view.prepare);
  shownView.logged = logged;
  return frame;
}

/* ------------------------------------------------------------------------- */
/* What's checked in each view                                              */
/* ------------------------------------------------------------------------- */

/** Laid out and not hidden: what a sighted visitor could see or touch. */
function isRendered(element) {
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  return element.getClientRects().length > 0 && style.visibility !== 'hidden';
}

/** The visually-hidden pattern (1px, clipped): there for screen readers only. */
function isVisuallyHidden(element) {
  const rect = element.getBoundingClientRect();
  return rect.width <= 1 && rect.height <= 1;
}

/** "button.login-submit 'Save'": enough to find the element. */
function describeElement(element) {
  const classes = [...element.classList].map((name) => `.${name}`).join('');
  const text = (element.getAttribute('aria-label') || element.textContent || element.getAttribute('name') || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes}${text ? ` "${text}"` : ''}`;
}

function textOfIds(doc, ids) {
  return (ids ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => doc.getElementById(id)?.textContent.trim() ?? '')
    .join(' ')
    .trim();
}

/** What a screen reader would call a form field. A placeholder doesn't count: it vanishes as you type. */
function fieldLabel(field) {
  return (
    textOfIds(field.ownerDocument, field.getAttribute('aria-labelledby')) ||
    field.getAttribute('aria-label')?.trim() ||
    [...(field.labels ?? [])].map((label) => label.textContent.trim()).join(' ').trim()
  );
}

/** What a screen reader would call a button or link: its words, or its images' alt text. */
function controlName(control) {
  if (fieldLabel(control)) {
    return fieldLabel(control);
  }
  const imageText = [...control.querySelectorAll('img[alt]')].map((image) => image.alt).join(' ');
  return `${control.textContent} ${imageText} ${control.getAttribute('title') ?? ''}`.trim();
}

/** A link inside running text, which WCAG 2.5.8 exempts from the target size. */
function isInlineLink(element) {
  if (element.tagName !== 'A') {
    return false;
  }
  const style = element.ownerDocument.defaultView.getComputedStyle(element);
  const parentText = element.parentElement?.textContent.trim() ?? '';
  return style.display === 'inline' && parentText.length > element.textContent.trim().length;
}

/**
 * The area a tap on `control` lands in. For a checkbox or radio, a tap on its
 * label counts too, so the rectangle around the box and its labels is the
 * target, but only if a tap anywhere in it really reaches the box or a label:
 * the browser is asked what's under each corner, each edge's middle and the
 * centre. Otherwise only the box itself counts.
 */
function targetArea(control) {
  const box = control.getBoundingClientRect();
  if (!CHOICE_INPUT_TYPES.has(control.type)) {
    return box;
  }
  const labels = [...(control.labels ?? [])].filter(isRendered);
  control.scrollIntoView({ block: 'center' });
  const rects = [control, ...labels].map((element) => element.getBoundingClientRect());
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.right));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));
  const inset = 1; // Just inside the edge, where a tap still counts.
  const xs = [left + inset, (left + right) / 2, right - inset];
  const ys = [top + inset, (top + bottom) / 2, bottom - inset];
  const doc = control.ownerDocument;
  const reaches = (x, y) => {
    const hit = doc.elementFromPoint(x, y);
    return hit === control || labels.some((label) => label.contains(hit));
  };
  const whole = xs.every((x) => ys.every((y) => reaches(x, y)));
  return whole ? { width: right - left, height: bottom - top } : control.getBoundingClientRect();
}

/** The outermost elements that stick out past the right edge, outside any box that scrolls or clips them. */
function overflowingElements(doc) {
  const edge = doc.documentElement.clientWidth + LAYOUT_TOLERANCE_PX;
  const win = doc.defaultView;
  const clipped = (element) => {
    for (let ancestor = element.parentElement; ancestor && ancestor !== doc.body; ancestor = ancestor.parentElement) {
      if (win.getComputedStyle(ancestor).overflowX !== 'visible') {
        return true;
      }
    }
    return false;
  };
  const sticksOut = (element) => element.getBoundingClientRect().right > edge && isRendered(element) && !isVisuallyHidden(element);
  return [...doc.body.querySelectorAll('*')]
    .filter((element) => sticksOut(element) && !clipped(element) && !(element.parentElement && sticksOut(element.parentElement)))
    .map(describeElement);
}

for (const view of VIEWS) {
  describe(`ISSUE-029 ${view.name}`, () => {
    it('renders its content without logging an error', async () => {
      await show(view);
      if (!view.logs) {
        assertEqual(shownView.logged.length, 0, `logged while loading:\n  ${shownView.logged.join('\n  ')}`);
      }
    });

    it('every image has alt text (empty for decoration)', async () => {
      const { doc } = await show(view);
      const missing = [...doc.querySelectorAll('img')].filter((image) => !image.hasAttribute('alt')).map((image) => image.getAttribute('src'));
      assertEqual(missing.length, 0, `images without alt: ${missing.join(', ')}`);
    });

    it('every form field has a label, and every button and link a name', async () => {
      const { doc } = await show(view);
      const problems = [
        ...[...doc.querySelectorAll(FIELD_SELECTOR)].filter((field) => isRendered(field) && !fieldLabel(field)).map((field) => `unlabelled field ${describeElement(field)}`),
        ...[...doc.querySelectorAll('a[href], button')].filter((control) => isRendered(control) && !controlName(control)).map((control) => `nameless ${describeElement(control)}`),
      ];
      assertEqual(problems.length, 0, problems.join('\n  '));
    });

    it('click handlers sit only on buttons, links and form controls, and disclosures are buttons', async () => {
      const { doc, clickTargets } = await show(view);
      const onPage = [...clickTargets].filter((target) => target.nodeType === Node.ELEMENT_NODE && target.isConnected && target.ownerDocument === doc);
      const problems = onPage.filter((element) => !element.matches(INTERACTIVE_SELECTOR)).map((element) => `click handler on ${describeElement(element)}`);
      for (const disclosure of doc.querySelectorAll('[aria-expanded]')) {
        if (disclosure.tagName !== 'BUTTON') {
          problems.push(`aria-expanded on a non-button ${describeElement(disclosure)}`);
        }
        const controls = disclosure.getAttribute('aria-controls');
        if (controls && !doc.getElementById(controls)) {
          problems.push(`${describeElement(disclosure)} controls #${controls}, which isn't on the page`);
        }
      }
      // Every element on the page came from the frame's own document, so no click handler went unrecorded.
      const foreign = [...doc.querySelectorAll('*')].filter((element) => !(element instanceof frame.win.Element));
      problems.push(...foreign.slice(0, 5).map((element) => `built with another document, so its handlers can't be checked: ${describeElement(element)}`));
      assertEqual(problems.length, 0, problems.join('\n  '));
    });

    it(`doesn't scroll sideways at ${LAYOUT_WIDTHS_PX.join(', ')} px`, async () => {
      const { doc } = await show(view);
      const problems = [];
      try {
        for (const width of LAYOUT_WIDTHS_PX) {
          setFrameWidth(width);
          const { scrollWidth, clientWidth } = doc.documentElement;
          if (scrollWidth > clientWidth) {
            problems.push(`${width}px: the page is ${scrollWidth}px wide; sticking out: ${overflowingElements(doc).join('; ') || '(none found)'}`);
          }
        }
      } finally {
        setFrameWidth(PHONE_WIDTH_PX);
      }
      assertEqual(problems.length, 0, problems.join('\n  '));
    });

    it(`touch targets are at least ${MIN_TARGET_PX} × ${MIN_TARGET_PX} px on a ${PHONE_WIDTH_PX}px screen`, async () => {
      const { doc } = await show(view);
      const small = [];
      let measured = 0;
      for (const control of doc.querySelectorAll(CONTROL_SELECTOR)) {
        if (!isRendered(control) || isVisuallyHidden(control) || isInlineLink(control)) {
          continue;
        }
        measured += 1;
        const { width, height } = targetArea(control);
        if (width + LAYOUT_TOLERANCE_PX < MIN_TARGET_PX || height + LAYOUT_TOLERANCE_PX < MIN_TARGET_PX) {
          small.push(`${describeElement(control)} is ${width.toFixed(1)} × ${height.toFixed(1)}`);
        }
      }
      assert(measured > 0, 'measured no controls at all: is the view showing?');
      assertEqual(small.length, 0, `too small to tap:\n  ${small.join('\n  ')}`);
    });

    it('every control keyboard users can reach shows the focus ring', async () => {
      const { doc, win } = await show(view);
      const missing = [];
      let focused = 0;
      try {
        for (const control of doc.querySelectorAll(CONTROL_SELECTOR)) {
          if (!isRendered(control) || control.disabled) {
            continue;
          }
          const before = win.getComputedStyle(control).boxShadow;
          control.focus({ preventScroll: true });
          if (doc.activeElement !== control) {
            continue; // Not focusable after all (e.g. inert).
          }
          focused += 1;
          assert(control.matches(':focus-visible'), `${describeElement(control)} should match :focus-visible after focus()`);
          const style = win.getComputedStyle(control);
          const outlined = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= MIN_FOCUS_RING_PX;
          if (!outlined && style.boxShadow === before) {
            missing.push(`${describeElement(control)} (outline: ${style.outlineStyle} ${style.outlineWidth})`);
          }
        }
      } finally {
        doc.activeElement?.blur();
      }
      assert(focused > 0, 'focused no controls at all: is the view showing?');
      assertEqual(missing.length, 0, `no visible focus ring:\n  ${missing.join('\n  ')}`);
    });
  });
}

describe('ISSUE-029 clean-up', () => {
  it('removes its test frame', () => {
    closeFrame();
    shownView.name = null;
    assertEqual(document.querySelector('iframe[title="ISSUE-029 layout check"]'), null);
  });
});
