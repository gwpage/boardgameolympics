/**
 * tests/js/test_034_hosting_config.js: the Cloudflare hosting config (ISSUE-034, ADR-030).
 *
 * The site is hosted as a Cloudflare Worker that only serves static files
 * ("static assets"). Cloudflare reads wrangler.jsonc at the repo root to know
 * what to upload. A mistake there either breaks the deploy or publishes files
 * that must stay private, and nobody would notice until the site was live. So
 * these tests read the real file and check the settings that matter:
 *
 *  1. It parses. JSONC is JSON plus comments; the stripper below is tested too.
 *  2. Only public/ is served (assets.directory), and it holds the site.
 *  3. One Worker script runs, the API proxy (ISSUE-033, ADR-026), and only
 *     where it must: `main` is worker/api-proxy.js, outside public/ so it's
 *     never served; it runs first only for /api/*; vars.SUPABASE_URL says where
 *     it forwards, on a line scripts/write-config.sh can read; Workers Logs is
 *     off. Every other request is a free static-asset request.
 *     Previews (Cloudflare's Worker Previews, for branches other than master)
 *     don't inherit `vars`, so the `previews` block repeats them, with the
 *     same values, and keeps Workers Logs off too.
 *  4. `name` is a valid Worker name and is the one SETUP_CLOUDFLARE.md tells the
 *     Boss to type. Workers Builds fails the build if the two differ.
 *  5. compatibility_date and workers_dev are set and well-formed.
 *
 * What happens on Cloudflare itself is checked by tests/deploy/test_034_workers_site.sh.
 */

import { describe, it, assert, assertEqual, assertThrows } from '../harness.js';

/** The repo root, as served by tests/run.sh (or `python3 -m http.server` at the root). */
const REPO_ROOT = new URL('../../', import.meta.url);

const CONFIG_PATH = 'wrangler.jsonc';
const SETUP_GUIDE_PATH = 'documentation/SETUP_CLOUDFLARE.md';

/** The only folder Cloudflare may serve (ADR-003). Written the way Cloudflare's docs write it. */
const EXPECTED_ASSETS_DIRECTORY = './public';

/** The API proxy (ISSUE-033): the one Worker script, outside the served folder. */
const EXPECTED_MAIN = './worker/api-proxy.js';

/** The only paths the script runs first for. Everything else is a static file if one matches. */
const EXPECTED_RUN_WORKER_FIRST = ['/api/*'];

/** config.example.js's placeholder, allowed in vars.SUPABASE_URL until the Boss sets the real one. */
const PLACEHOLDER_SUPABASE_URL = 'https://your-project.supabase.co';

/** A Project URL: https:// and a host name, nothing after it (the same rule as write-config.sh). */
const PROJECT_URL_PATTERN = /^https:\/\/[A-Za-z0-9.-]+$/;

/**
 * How scripts/write-config.sh finds vars.SUPABASE_URL without a JSON parser:
 * a line holding "SUPABASE_URL": "<value>", not commented out. Keep the same
 * pattern as its WRANGLER_URL_LINE.
 */
const SUPABASE_URL_LINE_PATTERN = /^\s*"SUPABASE_URL"\s*:\s*"([^"]*)"/;

/** The Worker name chosen on 2026-12-05. Also the start of the free *.workers.dev address. */
const EXPECTED_WORKER_NAME = 'boardgameolympics';

/**
 * Cloudflare's rule for Worker names: lowercase letters, digits and dashes,
 * starting and ending with a letter or digit, at most 63 characters.
 */
const WORKER_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** SETUP_CLOUDFLARE.md's table row, e.g. "| Project name (Worker name) | `boardgameolympics` | …". Captures the name. */
const PROJECT_NAME_ROW_PATTERN = /^\s*\|\s*Project name[^|]*\|\s*`([^`]+)`/m;

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;

/** Fetches a repo file as text, failing with a clear message if it is missing. */
async function readRepoFile(path) {
  const response = await fetch(new URL(path, REPO_ROOT));
  assert(response.ok, `Expected ${path} to exist (HTTP ${response.status})`);
  return response.text();
}

/**
 * Removes // and /* *\/ comments from JSONC text, leaving strings untouched, so
 * the result can go to JSON.parse. A URL such as "https://…" contains `//` and
 * must survive.
 *
 * Trailing commas are not removed. Wrangler would accept them, but JSON.parse
 * won't, so keep wrangler.jsonc free of them (its header comment says so).
 *
 * @param {string} text  JSONC source.
 * @returns {string}     The same text with comments removed.
 */
function stripJsonComments(text) {
  let output = '';
  let index = 0;
  let inString = false;

  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];

    if (inString) {
      output += char;
      if (char === '\\') {
        // Copy the escaped character as well, so an escaped quote doesn't end the string.
        output += next ?? '';
        index += 2;
        continue;
      }
      if (char === '"') inString = false;
      index += 1;
    } else if (char === '"') {
      inString = true;
      output += char;
      index += 1;
    } else if (char === '/' && next === '/') {
      // Line comment: skip to the end of the line, keeping the newline.
      while (index < text.length && text[index] !== '\n') index += 1;
    } else if (char === '/' && next === '*') {
      const end = text.indexOf('*/', index + 2);
      if (end === -1) throw new SyntaxError('Unterminated /* comment in JSONC');
      index = end + 2;
    } else {
      output += char;
      index += 1;
    }
  }
  return output;
}

/** Parses JSONC text into an object. */
function parseJsonc(text) {
  return JSON.parse(stripJsonComments(text));
}

/** Reads and parses the real wrangler.jsonc. */
async function readHostingConfig() {
  return parseJsonc(await readRepoFile(CONFIG_PATH));
}

/* ------------------------------------------------------------------------- */
/* 1. Parsing                                                                */
/* ------------------------------------------------------------------------- */

describe('hosting config: JSONC parsing', () => {
  it('strips line and block comments but leaves // and /* inside strings alone', () => {
    const text = [
      '// leading comment',
      '{',
      '  /* block',
      '     comment */',
      '  "url": "https://example.com/a//b", // trailing comment',
      '  "glob": "/* not a comment */",',
      '  "quote": "say \\"hi\\" // still a string"',
      '}',
    ].join('\n');

    assertEqual(parseJsonc(text), {
      url: 'https://example.com/a//b',
      glob: '/* not a comment */',
      quote: 'say "hi" // still a string',
    });
  });

  it('rejects an unterminated block comment instead of guessing', () => {
    // Called on the stripper itself: JSON.parse would throw on the leftovers anyway, which would prove nothing.
    assertThrows(() => stripJsonComments('{ /* never closed }'), SyntaxError);
  });

  it('wrangler.jsonc exists at the repo root and parses to an object', async () => {
    const config = await readHostingConfig();
    assert(config !== null && typeof config === 'object' && !Array.isArray(config), 'top level is an object');
  });
});

/* ------------------------------------------------------------------------- */
/* 2. What gets served                                                       */
/* ------------------------------------------------------------------------- */

describe('hosting config: what Cloudflare serves', () => {
  it(`serves ${EXPECTED_ASSETS_DIRECTORY} and nothing else, so docs, db, tests and scripts stay private`, async () => {
    const config = await readHostingConfig();
    assertEqual(config.assets?.directory, EXPECTED_ASSETS_DIRECTORY);
  });

  it('the assets directory holds the site: public/index.html exists', async () => {
    const config = await readHostingConfig();
    const directory = config.assets.directory.replace(/^\.\//, '');
    const html = await readRepoFile(`${directory}/index.html`);
    assert(html.includes('<title>Board Game Olympics</title>'), 'index.html is the site page');
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The API proxy's settings (ISSUE-033, ADR-026)                          */
/* ------------------------------------------------------------------------- */

describe('hosting config: the API proxy script', () => {
  it(`\`main\` is the API proxy, ${EXPECTED_MAIN}, outside the served folder so its source is never published`, async () => {
    const config = await readHostingConfig();
    assertEqual(config.main, EXPECTED_MAIN);
    const served = config.assets.directory.replace(/^\.\//, '').replace(/\/$/, '');
    assert(!config.main.replace(/^\.\//, '').startsWith(`${served}/`), `main must not be inside ${served}/`);
    const source = await readRepoFile(config.main.replace(/^\.\//, ''));
    assert(/^\s*export default\b/m.test(source), 'the file exists and has a default export');
  });

  it("the script runs first only for /api/*: every other request is a static file, free and unlimited", async () => {
    const config = await readHostingConfig();
    assertEqual(config.assets.run_worker_first, EXPECTED_RUN_WORKER_FIRST);
  });

  it("vars.SUPABASE_URL is where the script forwards: a Project URL with nothing after it, or the placeholder until it's set", async () => {
    const config = await readHostingConfig();
    for (const [where, url] of [
      ['vars', config.vars?.SUPABASE_URL],
      ['previews.vars', config.previews?.vars?.SUPABASE_URL],
    ]) {
      assert(typeof url === 'string', `${where}.SUPABASE_URL is set`);
      assert(url === PLACEHOLDER_SUPABASE_URL || PROJECT_URL_PATTERN.test(url), `${where}: "${url}" is https://<host> and nothing more`);
      assert(!url.includes('sb_'), `${where}: no key in it`);
    }
  });

  it("previews repeat vars, with the same values: Worker Previews don't inherit vars, and the build has one key, for one project", async () => {
    const config = await readHostingConfig();
    assert(config.previews && typeof config.previews === 'object', 'a previews block (Wrangler stops a preview build without one)');
    assertEqual(config.previews.vars, config.vars, 'previews.vars is a copy of vars');
  });

  it('previews keep Workers Logs off too: their logs are configured apart from production', async () => {
    const config = await readHostingConfig();
    assertEqual(config.previews?.observability?.enabled, false);
  });

  it('each SUPABASE_URL sits on one line of its own, the way scripts/write-config.sh reads them', async () => {
    const config = await readHostingConfig();
    const lines = (await readRepoFile(CONFIG_PATH)).split('\n').filter((line) => SUPABASE_URL_LINE_PATTERN.test(line));
    assertEqual(lines.length, 2, 'exactly two "SUPABASE_URL": "…" lines outside comments, in vars and in previews.vars');
    const values = lines.map((line) => line.match(SUPABASE_URL_LINE_PATTERN)[1]);
    assertEqual(values, [config.vars.SUPABASE_URL, config.previews.vars.SUPABASE_URL], 'and they hold the values Cloudflare reads');
  });

  it('variables come only from this file: keep_vars is not set, so a deploy removes any set in the dashboard', async () => {
    const config = await readHostingConfig();
    assert(!config.keep_vars, 'keep_vars must be absent or false');
  });

  it("Workers Logs is off: its logs would record each request's URL and headers, and OAuth's URL holds the invite token", async () => {
    const config = await readHostingConfig();
    assertEqual(config.observability?.enabled, false);
  });
});

/* ------------------------------------------------------------------------- */
/* 4-5. Name, dates and flags                                                */
/* ------------------------------------------------------------------------- */

describe('hosting config: name and settings', () => {
  it(`is named ${EXPECTED_WORKER_NAME}, a valid Worker name`, async () => {
    const config = await readHostingConfig();
    assertEqual(config.name, EXPECTED_WORKER_NAME);
    assert(WORKER_NAME_PATTERN.test(config.name), `"${config.name}" is a valid Worker name`);
  });

  it('SETUP_CLOUDFLARE.md tells the Boss to use the same name, since a mismatch fails the build', async () => {
    const config = await readHostingConfig();
    const guide = await readRepoFile(SETUP_GUIDE_PATH);
    // The value the Boss types comes from the "Project name" row of Step 3's table.
    // The name appears elsewhere in the guide too, so this test reads that row and nothing else.
    const row = guide.match(PROJECT_NAME_ROW_PATTERN);
    assert(row, `${SETUP_GUIDE_PATH} must have a "| Project name … | \`name\` |" row in its setup table`);
    assertEqual(row[1], config.name, 'the setup table gives the Worker name from wrangler.jsonc');
  });

  it('compatibility_date is a real calendar date that is not in the future', async () => {
    const config = await readHostingConfig();
    const date = config.compatibility_date;
    assert(typeof date === 'string' && ISO_DATE_PATTERN.test(date), `"${date}" looks like YYYY-MM-DD`);

    // Round-tripping through Date catches impossible dates such as 2026-02-30.
    const roundTrip = new Date(`${date}T00:00:00Z`).toISOString().slice(0, ISO_DATE_LENGTH);
    assertEqual(roundTrip, date, 'compatibility_date is a real date');

    // Compared in UTC, which is never behind any local date, so this can't fail just because of the time zone.
    const todayUtc = new Date().toISOString().slice(0, ISO_DATE_LENGTH);
    assert(date <= todayUtc, `compatibility_date ${date} must not be after today (${todayUtc} UTC)`);
  });

  it('workers_dev is set explicitly, so the *.workers.dev address is a choice written in the repo', async () => {
    const config = await readHostingConfig();
    assertEqual(typeof config.workers_dev, 'boolean');
  });
});
