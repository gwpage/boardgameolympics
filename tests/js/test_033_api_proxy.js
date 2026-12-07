/**
 * tests/js/test_033_api_proxy.js: the same-origin API proxy (ISSUE-033, ADR-026).
 *
 * Some ad blockers remove the sign-in token from requests to another site. So
 * in production the browser sends every Supabase request to the site's own
 * address, under /api/, and a small Worker script (worker/api-proxy.js)
 * forwards it to Supabase.
 *
 * Covers:
 *  1. The Worker script, run here against a fake runtime:
 *     - each allowed prefix (auth/v1/, rest/v1/, storage/v1/, functions/v1/)
 *       goes to the same path on SUPABASE_URL, with the method, query string,
 *       body and headers intact, but without Cookie, Host or hop-by-hop headers;
 *     - Supabase's answer comes back as it is, without Set-Cookie, and a
 *       redirect is passed back, never followed;
 *     - anything else, path tricks included, gets a 404, and a missing or bad
 *       SUPABASE_URL a 500, without Supabase being contacted;
 *     - Supabase being unreachable gives a 502;
 *     - nothing is logged that holds a header, a body or a URL;
 *     - the file is one plain script: no imports, no cache.
 *  2. The client's URL (public/js/supabase.js): config.js's '/api' becomes the
 *     site's own https://<host>/api, and validateConfig accepts that and a
 *     direct https://<ref>.supabase.co.
 *  3. Flag URLs: flagPathFromUrl reads both forms, and avatarUrl shows every
 *     stored flag through the current client's address, so the CSP's img-src
 *     can be 'self' (ADR-026, Stored flag URLs).
 *
 * wrangler.jsonc's settings for the script (main, run_worker_first, vars,
 * observability) are checked in tests/js/test_034_hosting_config.js, beside
 * the rest of that file. What happens on Cloudflare itself is checked by
 * tests/deploy/test_033_api_proxy.sh against a deployed site.
 *
 * THE FAKE RUNTIME
 *   The script uses only the runtime's fetch(), new Response(body, init),
 *   Headers and URL. A browser can't stand in for the first two as they are:
 *   it silently drops Cookie, Host and the hop-by-hop headers from any
 *   Request it builds, and Set-Cookie from any Response. A test of "drops
 *   Cookie" would then pass even if the script forwarded it. So while the
 *   script runs, runWorker() swaps the page's fetch and Response for
 *   recorders, and the incoming request is a plain object whose headers are a
 *   free-standing Headers (which keeps every name). Each test also checks
 *   that its request really holds the header it expects to see dropped.
 */

import { describe, it, assert, assertEqual } from '../harness.js';
import {
  SAME_ORIGIN_API_PATH,
  configuredSupabaseUrl,
  createSupabaseClient,
  validateConfig,
} from '../../public/js/supabase.js';
import { flagPathFromUrl } from '../../public/js/flags.js';
import { DEFAULT_AVATAR_URL, avatarUrl } from '../../public/js/util.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);
const WORKER_PATH = 'worker/api-proxy.js';

/** Made-up addresses: the deployed site, a branch preview, and the Supabase project. */
const SITE_ORIGIN = 'https://boardgameolympics.example';
const PREVIEW_ORIGIN = 'https://issue-033-boardgameolympics.someone.workers.dev';
const PROJECT_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const ENV = Object.freeze({ SUPABASE_URL: PROJECT_URL });

/** The prefixes ADR-026 allows, each with a real request supabase-js makes under it. */
const ALLOWED_REQUESTS = Object.freeze([
  ['auth/v1/', '/api/auth/v1/token?grant_type=refresh_token'],
  ['rest/v1/', '/api/rest/v1/messages?select=id,text,created_at&event_year=eq.2025&order=created_at.desc&limit=20'],
  ['storage/v1/', '/api/storage/v1/object/flags/5d1c2b3a-2222-4c3d-8e9f-000000000015/1739642400000.png'],
  ['functions/v1/', '/api/functions/v1/invite-user'],
]);

/** Values that must never show up in a log line. */
const ACCESS_TOKEN = 'eyJhbGciOiJFUzI1NiJ9.test-033-access-token.signature';
const SESSION_COOKIE = 'sb-boardgameolympics-auth-token=%7B%22access_token%22%3A%22secret%22%7D';
const INVITE_TOKEN = 'a1'.repeat(32);
const REQUEST_BODY = '{"invite_token":"' + INVITE_TOKEN + '"}';

const HTTP_OK = 200;
const HTTP_PARTIAL_CONTENT = 206;
const HTTP_FOUND = 302;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;

const MEMBER_ID = '5d1c2b3a-2222-4c3d-8e9f-000000000033';
const FLAG_PATH = `${MEMBER_ID}/1739642400000.png`;
const FLAG_URL_PATH = `/storage/v1/object/public/flags/${FLAG_PATH}`;

async function readRepoFile(path) {
  const response = await fetch(new URL(path, REPO_ROOT));
  assert(response.ok, `fetch ${path}: HTTP ${response.status}`);
  return response.text();
}

/** The Worker's default export, loaded on first use so a missing file fails only these tests. */
async function loadWorker() {
  const module = await import(new URL(WORKER_PATH, REPO_ROOT).href);
  assert(typeof module.default?.fetch === 'function', `${WORKER_PATH} must export default { fetch(request, env) }`);
  return module.default;
}

/**
 * An incoming request as the script sees it. Only method, url, headers and
 * body are used. See THE FAKE RUNTIME in the header for why it isn't a Request.
 */
function incoming(path, { method = 'GET', headers = {}, body = null, origin = SITE_ORIGIN } = {}) {
  return { method, url: `${origin}${path}`, headers: new Headers(headers), body };
}

/** What new Response(body, init) gives while the script runs: what it was given, kept as it was. */
class RecordedResponse {
  constructor(body = null, init = {}) {
    this.body = body;
    this.status = init.status ?? HTTP_OK;
    this.statusText = init.statusText ?? '';
    // Free-standing, so a Set-Cookie the script failed to drop would still be visible here.
    this.headers = new Headers(init.headers);
  }

  /** The script's own error answers are strings of JSON. */
  json() {
    assertEqual(typeof this.body, 'string', 'the script answers with a JSON string');
    return JSON.parse(this.body);
  }
}

/** Supabase's answer, as the runtime's fetch() would give it. */
function upstreamAnswer({ status = HTTP_OK, statusText = 'OK', headers = {}, body = new ReadableStream() } = {}) {
  return { status, statusText, headers: new Headers(headers), body };
}

/**
 * Runs the script on one request with the fake runtime, and returns its
 * answer, every fetch() it made, and anything it logged. `env` defaults to
 * ENV only when it isn't given at all: `{ env: undefined }` means no env.
 */
async function runWorker(request, options = {}) {
  const { upstream = upstreamAnswer(), fetchError = null } = options;
  const env = 'env' in options ? options.env : ENV;
  const worker = await loadWorker();
  const calls = [];
  const logged = [];
  const real = { fetch: globalThis.fetch, Response: globalThis.Response, console: { ...console } };
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (fetchError) {
      throw fetchError;
    }
    return upstream;
  };
  globalThis.Response = RecordedResponse;
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    console[method] = (...args) => logged.push(args.map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : String(arg))).join(' '));
  }
  try {
    const response = await worker.fetch(request, env, { waitUntil() {}, passThroughOnException() {} });
    return { response, calls, logged };
  } finally {
    globalThis.fetch = real.fetch;
    globalThis.Response = real.Response;
    Object.assign(console, real.console);
  }
}

/** A Headers object as a plain { lowercase name: value } object, for comparing. */
function headerObject(headers) {
  return Object.fromEntries([...headers.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/** Checks the script refused without contacting Supabase. */
function assertRefused({ response, calls }, status, label) {
  assertEqual(response.status, status, `${label}: status`);
  assertEqual(calls.length, 0, `${label}: Supabase must not be contacted`);
  assert(/^application\/json/.test(response.headers.get('content-type') ?? ''), `${label}: answers with JSON, as Supabase does`);
  assertEqual(response.headers.get('cache-control'), 'no-store', `${label}: not cached`);
  const { message } = response.json();
  assert(typeof message === 'string' && message.includes('API proxy'), `${label}: says it's the API proxy answering, got ${message}`);
}

/* ------------------------------------------------------------------------- */
/* 1. The Worker script                                                      */
/* ------------------------------------------------------------------------- */

describe('api proxy: forwarding', () => {
  for (const [prefix, path] of ALLOWED_REQUESTS) {
    it(`forwards /api/${prefix}… to the same path on SUPABASE_URL, query string included`, async () => {
      const { response, calls } = await runWorker(incoming(path));
      assertEqual(calls.length, 1, 'one request to Supabase');
      assertEqual(calls[0].url, `${PROJECT_URL}${path.slice('/api'.length)}`);
      assertEqual(response.status, HTTP_OK);
    });
  }

  it('keeps the method, the body (the same stream, never read or copied) and the other headers', async () => {
    const body = new ReadableStream();
    const headers = {
      apikey: 'sb_publishable_test_033',
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      Accept: 'application/vnd.pgrst.object+json',
      'X-Client-Info': 'supabase-js-web/2.118.0',
    };
    const { calls } = await runWorker(incoming('/api/rest/v1/rpc/claim_membership', { method: 'POST', headers, body }));
    const { init } = calls[0];
    assertEqual(init.method, 'POST');
    assert(init.body === body, 'the incoming body stream is passed on as it is, so a 2 MB flag upload is streamed');
    assertEqual(headerObject(new Headers(init.headers)), headerObject(new Headers(headers)));
  });

  it('PATCH and DELETE keep their bodies too; GET and HEAD send none', async () => {
    for (const method of ['PATCH', 'DELETE', 'PUT']) {
      const body = new ReadableStream();
      const { calls } = await runWorker(incoming('/api/rest/v1/users?id=eq.1', { method, body }));
      assertEqual(calls[0].init.method, method);
      assert(calls[0].init.body === body, `${method} keeps its body`);
    }
    for (const method of ['GET', 'HEAD']) {
      const { calls } = await runWorker(incoming('/api/rest/v1/users?id=eq.1', { method }));
      assertEqual(calls[0].init.method, method);
      assertEqual(calls[0].init.body ?? null, null, `${method} has no body`);
    }
  });

  it("drops Cookie, so the site's own session cookies never leave it", async () => {
    const request = incoming('/api/rest/v1/rpc/claim_membership', {
      method: 'POST',
      headers: { Cookie: SESSION_COOKIE, apikey: 'sb_publishable_test_033' },
      body: new ReadableStream(),
    });
    assert(request.headers.has('cookie'), 'the test request really carries a cookie');
    const { calls } = await runWorker(request);
    const forwarded = new Headers(calls[0].init.headers);
    assertEqual(forwarded.has('cookie'), false);
    assertEqual(forwarded.get('apikey'), 'sb_publishable_test_033');
  });

  it("drops Host, which names this site: fetch() sets Supabase's from the URL", async () => {
    const request = incoming('/api/auth/v1/user', { headers: { Host: 'boardgameolympics.example', apikey: 'k' } });
    assert(request.headers.has('host'), 'the test request really carries a Host header');
    const { calls } = await runWorker(request);
    assertEqual(new Headers(calls[0].init.headers).has('host'), false);
  });

  it('drops hop-by-hop headers, and any header Connection names (RFC 9110 § 7.6.1)', async () => {
    const hopByHop = {
      Connection: 'keep-alive, X-Hop-Test',
      'Keep-Alive': 'timeout=5',
      'Proxy-Connection': 'keep-alive',
      TE: 'trailers',
      'Transfer-Encoding': 'chunked',
      Upgrade: 'websocket',
      'X-Hop-Test': 'named by Connection',
    };
    const request = incoming('/api/rest/v1/rpc/claim_membership', {
      method: 'POST',
      headers: { ...hopByHop, 'X-End-To-End': 'kept' },
      body: new ReadableStream(),
    });
    for (const name of Object.keys(hopByHop)) {
      assert(request.headers.has(name), `the test request really carries ${name}`);
    }
    const { calls } = await runWorker(request);
    assertEqual(headerObject(new Headers(calls[0].init.headers)), { 'x-end-to-end': 'kept' });
  });

  it("a Connection header naming something that isn't a header name doesn't break the request", async () => {
    const { response, calls } = await runWorker(incoming('/api/auth/v1/user', { headers: { Connection: 'close, not a header, ,' } }));
    assertEqual(calls.length, 1);
    assertEqual(response.status, HTTP_OK);
  });

  it('a trailing slash on SUPABASE_URL makes no double slash', async () => {
    const { calls } = await runWorker(incoming('/api/auth/v1/settings'), { env: { SUPABASE_URL: `${PROJECT_URL}/` } });
    assertEqual(calls[0].url, `${PROJECT_URL}/auth/v1/settings`);
  });

  it('the upstream address comes only from SUPABASE_URL, never from the request', async () => {
    const { calls } = await runWorker(incoming('/api/rest/v1/users', { headers: { 'X-Forwarded-Host': 'evil.example' }, origin: 'https://evil.example' }));
    assertEqual(new URL(calls[0].url).origin, PROJECT_URL);
  });
});

describe('api proxy: answers', () => {
  it("returns Supabase's status, status text, headers and body as they are, except Set-Cookie", async () => {
    const body = new ReadableStream();
    const kept = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Range': '0-19/42',
      'Cache-Control': 'public, max-age=31536000',
      'Sb-Gateway-Version': '1',
    };
    const upstream = upstreamAnswer({
      status: HTTP_PARTIAL_CONTENT,
      statusText: 'Partial Content',
      headers: { ...kept, 'Set-Cookie': '__cf_bm=abc; Domain=supabase.co; Path=/; Secure; HttpOnly' },
      body,
    });
    assert(upstream.headers.has('set-cookie'), "the test answer really carries Supabase's cookie");

    const { response } = await runWorker(incoming('/api/rest/v1/messages?select=*'), { upstream });

    assertEqual(response.status, HTTP_PARTIAL_CONTENT);
    assertEqual(response.statusText, 'Partial Content');
    assert(response.body === body, 'the body is streamed back as it is');
    assertEqual(headerObject(response.headers), headerObject(new Headers(kept)), 'every header but Set-Cookie');
  });

  it("passes OAuth's redirect back with its Location untouched, and never follows it", async () => {
    const location = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&redirect_uri=https%3A%2F%2Fabcdefghijklmnopqrst.supabase.co%2Fauth%2Fv1%2Fcallback';
    const upstream = upstreamAnswer({ status: HTTP_FOUND, statusText: 'Found', headers: { Location: location }, body: null });
    const { response, calls } = await runWorker(incoming(`/api/auth/v1/authorize?provider=google&redirect_to=${encodeURIComponent(`${SITE_ORIGIN}/?invite=${INVITE_TOKEN}`)}`), { upstream });
    assertEqual(calls[0].init.redirect, 'manual', "Workers' fetch() follows redirects unless told not to");
    assertEqual(response.status, HTTP_FOUND);
    assertEqual(response.headers.get('location'), location);
  });

  it('every request is fetched with redirect: manual', async () => {
    for (const [, path] of ALLOWED_REQUESTS) {
      const { calls } = await runWorker(incoming(path));
      assertEqual(calls[0].init.redirect, 'manual', path);
    }
  });

  it("502 when Supabase can't be reached, and the error says so", async () => {
    const result = await runWorker(incoming('/api/rest/v1/rpc/get_public_event_info', { method: 'POST', body: new ReadableStream() }), {
      fetchError: new TypeError('Network connection lost.'),
    });
    assertEqual(result.response.status, HTTP_BAD_GATEWAY);
    assertEqual(result.calls.length, 1);
    assertEqual(result.response.headers.get('cache-control'), 'no-store');
    assert(result.response.json().message.includes('API proxy'), 'says the proxy answered');
  });
});

describe('api proxy: refusals', () => {
  it('404, without contacting Supabase, for any path outside the four prefixes', async () => {
    const paths = [
      '/api/elsewhere',
      '/api/realtime/v1/websocket',
      '/api/graphql/v1',
      '/api/pg/query',
      '/api/rest/v1',
      '/api/auth/v1',
      '/api/',
      '/api',
      '/apis/rest/v1/users',
      '/api//rest/v1/users',
      '/api/REST/v1/users',
      '/rest/v1/users',
      '/wp-login.php',
      '/',
      '/worker/api-proxy.js',
    ];
    for (const path of paths) {
      assertRefused(await runWorker(incoming(path)), HTTP_NOT_FOUND, path);
    }
  });

  it('404 for a path that climbs out of an allowed prefix (.., %2e%2e), checked after the URL parser resolves it', async () => {
    const paths = [
      '/api/rest/v1/../../elsewhere',
      '/api/rest/v1/%2e%2e/%2e%2e/pg/query',
      '/api/storage/v1/%2E%2E/%2E%2E/%2E%2E/wrangler.jsonc',
      '/api/%2e%2e/rest/v1/users',
      '/api/auth/v1/.%2e/.%2e/graphql/v1',
    ];
    for (const path of paths) {
      assertRefused(await runWorker(incoming(path)), HTTP_NOT_FOUND, path);
    }
  });

  it('404 for an encoded slash or backslash, which a server further along could decode into a path the check never saw', async () => {
    const paths = [
      '/api/rest/v1/..%2f..%2fpg/query',
      '/api/rest%2Fv1/users',
      '/api/storage/v1/object/public/flags/..%5C..%5Cx',
    ];
    for (const path of paths) {
      assertRefused(await runWorker(incoming(path)), HTTP_NOT_FOUND, path);
    }
  });

  it('500, contacting nobody, when SUPABASE_URL is missing, empty, not https://, has a path, or is the placeholder', async () => {
    const envs = [
      undefined,
      {},
      { SUPABASE_URL: '' },
      { SUPABASE_URL: '   ' },
      { SUPABASE_URL: 'not a url' },
      { SUPABASE_URL: 'http://abcdefghijklmnopqrst.supabase.co' },
      { SUPABASE_URL: `${PROJECT_URL}/rest/v1` },
      { SUPABASE_URL: `${PROJECT_URL}?x=1` },
      { SUPABASE_URL: 'https://user:password@abcdefghijklmnopqrst.supabase.co' },
      { SUPABASE_URL: 'https://your-project.supabase.co' },
    ];
    for (const env of envs) {
      const result = await runWorker(incoming('/api/rest/v1/rpc/get_public_event_info', { method: 'POST', body: new ReadableStream() }), { env });
      assertRefused(result, HTTP_SERVER_ERROR, JSON.stringify(env));
      assert(result.response.json().message.includes('SUPABASE_URL'), 'names the setting to fix');
    }
  });

  it('a path outside the prefixes gets its 404 even when SUPABASE_URL is missing', async () => {
    assertRefused(await runWorker(incoming('/api/elsewhere'), { env: {} }), HTTP_NOT_FOUND, '/api/elsewhere');
  });
});

describe('api proxy: logging and the file itself', () => {
  it('logs no header, body or URL, whatever happens', async () => {
    const secretHeaders = { Authorization: `Bearer ${ACCESS_TOKEN}`, Cookie: SESSION_COOKIE, apikey: 'sb_publishable_test_033' };
    const runs = [
      await runWorker(incoming(`/api/rest/v1/rpc/claim_membership?invite=${INVITE_TOKEN}`, { method: 'POST', headers: secretHeaders, body: new Blob([REQUEST_BODY]).stream() })),
      await runWorker(incoming(`/api/rest/v1/rpc/claim_membership?invite=${INVITE_TOKEN}`, { method: 'POST', headers: secretHeaders, body: new Blob([REQUEST_BODY]).stream() }), {
        fetchError: new TypeError('Network connection lost.'),
      }),
      await runWorker(incoming(`/api/elsewhere?invite=${INVITE_TOKEN}`, { headers: secretHeaders })),
      await runWorker(incoming(`/api/auth/v1/user?invite=${INVITE_TOKEN}`, { headers: secretHeaders }), { env: {} }),
    ];
    const everything = runs.flatMap((run) => run.logged).join('\n');
    for (const secret of [ACCESS_TOKEN, SESSION_COOKIE, INVITE_TOKEN, 'sb_publishable_test_033', REQUEST_BODY, SITE_ORIGIN, PROJECT_URL]) {
      assert(!everything.includes(secret), `the log must not contain ${secret}: ${everything}`);
    }
  });

  it('is one plain JavaScript file: no import, and exports only its default handler', async () => {
    const source = await readRepoFile(WORKER_PATH);
    assert(!/^\s*import\b/m.test(source) && !/\bimport\s*\(/.test(source), 'no import statements: no dependencies, no build step of ours');
    assert(!/\brequire\s*\(/.test(source), 'no require()');
    const exports = source.match(/^\s*export\b.*$/gm) ?? [];
    assertEqual(exports.length, 1, `one export, the default handler; found: ${exports.join(' | ')}`);
    assert(/^\s*export default\b/.test(exports[0]), exports[0]);
  });

  it('caches nothing: no Cache API and no KV', async () => {
    const code = (await readRepoFile(WORKER_PATH)).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    assert(!/\bcaches\b/.test(code), 'no Cache API (caches.default, caches.open)');
    assert(!/\bKV\b|\.put\s*\(/.test(code), 'no KV');
  });
});

/* ------------------------------------------------------------------------- */
/* 2. The client's URL                                                       */
/* ------------------------------------------------------------------------- */

const PUBLISHABLE_KEY = 'sb_publishable_test_033_key';

/** Records what createClient was given, like supabase-js but without the network. */
function createFakeLibrary() {
  const calls = [];
  return {
    calls,
    createClient(url, key, options) {
      calls.push({ url, key, options });
      return { url, key };
    },
  };
}

/** A storage that keeps nothing, so no cookie is written by these tests. */
const NO_STORAGE = Object.freeze({ getItem: () => null, setItem() {}, removeItem() {} });

describe("api proxy: the client's URL (supabase.js)", () => {
  it("SAME_ORIGIN_API_PATH is '/api', what write-config.sh writes for production", () => {
    assertEqual(SAME_ORIGIN_API_PATH, '/api');
  });

  it("config.js's '/api' becomes the site's own https://<host>/api, on the live site and on a preview", () => {
    for (const origin of [SITE_ORIGIN, PREVIEW_ORIGIN]) {
      const library = createFakeLibrary();
      createSupabaseClient({
        config: { SUPABASE_URL: '/api', SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY },
        supabaseLibrary: library,
        storage: NO_STORAGE,
        origin,
      });
      assertEqual(library.calls.length, 1);
      assertEqual(library.calls[0].url, `${origin}/api`, 'supabase-js accepts only an absolute http(s) URL');
      assertEqual(library.calls[0].key, PUBLISHABLE_KEY);
    }
  });

  it("a direct Project URL (dev's config.js) is used as it is", () => {
    const library = createFakeLibrary();
    createSupabaseClient({
      config: { SUPABASE_URL: PROJECT_URL, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY },
      supabaseLibrary: library,
      storage: NO_STORAGE,
      origin: SITE_ORIGIN,
    });
    assertEqual(library.calls[0].url, PROJECT_URL);
  });

  it("validateConfig accepts '/api' and a direct https://<ref>.supabase.co", () => {
    for (const url of ['/api', ' /api ', PROJECT_URL, `${PROJECT_URL}/`]) {
      assertEqual(validateConfig({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY }), [], JSON.stringify(url));
    }
  });

  it("refuses any other path, which no Worker answers: it must be exactly '/api'", () => {
    for (const url of ['api', '/api/', '/apis', '/api/rest/v1', '/elsewhere', '//evil.example/api', '/', './api']) {
      const problems = validateConfig({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY });
      assertEqual(problems.length, 1, JSON.stringify(url));
      assert(problems[0].includes('SUPABASE_URL') && problems[0].includes('/api'), `says what's allowed: ${problems[0]}`);
    }
  });

  it('configuredSupabaseUrl: where requests go, for the views and avatarUrl, or null without a usable config', () => {
    const config = (url) => ({ SUPABASE_URL: url, SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY });
    assertEqual(configuredSupabaseUrl({ config: config('/api'), origin: SITE_ORIGIN }), `${SITE_ORIGIN}/api`);
    assertEqual(configuredSupabaseUrl({ config: config(PROJECT_URL), origin: SITE_ORIGIN }), PROJECT_URL);
    assertEqual(configuredSupabaseUrl({ config: config(`${PROJECT_URL}/`), origin: SITE_ORIGIN }), PROJECT_URL, 'no trailing slash');
    assertEqual(configuredSupabaseUrl({ config: config('https://your-project.supabase.co'), origin: SITE_ORIGIN }), null);
    assertEqual(configuredSupabaseUrl({ config: config('/elsewhere'), origin: SITE_ORIGIN }), null);
    assertEqual(configuredSupabaseUrl({ config: null, origin: SITE_ORIGIN }), null);
    assertEqual(configuredSupabaseUrl({ config: config('/api'), origin: 'null' }), null, 'a page opened from file:// has no origin');
  });

  it('configuredSupabaseUrl() with no arguments reads the CONFIG global; the test page has none', () => {
    assertEqual(typeof CONFIG, 'undefined', 'the test page defines no CONFIG');
    assertEqual(configuredSupabaseUrl(), null);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. Flag URLs                                                              */
/* ------------------------------------------------------------------------- */

describe('api proxy: flag URLs', () => {
  // getPublicUrl() builds `${client URL}/storage/v1/object/public/flags/<path>`, without asking the server.
  const proxied = (origin) => `${origin}/api${FLAG_URL_PATH}`;
  const direct = `${PROJECT_URL}${FLAG_URL_PATH}`;

  // ISSUE-037's flag export relies on this: it fetches each flag with
  // client.storage.from('flags').getPublicUrl(flagPathFromUrl(flag_url, id)),
  // and flag_url can be in either form.
  it('flagPathFromUrl reads the path from both forms: through /api on any host, and direct', () => {
    for (const url of [proxied(SITE_ORIGIN), proxied(PREVIEW_ORIGIN), direct]) {
      assertEqual(flagPathFromUrl(url, MEMBER_ID), FLAG_PATH, url);
    }
  });

  it("so the path rebuilt with the current client's getPublicUrl() points at the same file, whichever form was stored", () => {
    // What supabase-js's getPublicUrl(path) builds, without asking the server.
    const getPublicUrl = (clientUrl, path) => `${clientUrl}/storage/v1/object/public/flags/${path}`;
    for (const stored of [direct, proxied(SITE_ORIGIN), proxied(PREVIEW_ORIGIN)]) {
      assertEqual(getPublicUrl(`${SITE_ORIGIN}/api`, flagPathFromUrl(stored, MEMBER_ID)), `${SITE_ORIGIN}/api${FLAG_URL_PATH}`, stored);
      assertEqual(getPublicUrl(PROJECT_URL, flagPathFromUrl(stored, MEMBER_ID)), direct, `${stored} on dev`);
    }
  });

  it("and still refuses another member's file, or one it didn't name, in either form", () => {
    const otherMember = '7a7a7a7a-1111-4a3b-9c1d-000000000033';
    for (const url of [
      proxied(SITE_ORIGIN).replace(MEMBER_ID, otherMember),
      direct.replace(MEMBER_ID, otherMember),
      `${SITE_ORIGIN}/api/storage/v1/object/public/flags/${MEMBER_ID}/../${otherMember}/1.png`,
      `${SITE_ORIGIN}/api/storage/v1/object/public/flags/${MEMBER_ID}/my-flag.png`,
    ]) {
      assertEqual(flagPathFromUrl(url, MEMBER_ID), null, url);
    }
  });

  it("avatarUrl shows a stored flag through the current client's address, whatever host it was saved on", () => {
    const supabaseUrl = `${SITE_ORIGIN}/api`;
    const expected = `${SITE_ORIGIN}/api${FLAG_URL_PATH}`;
    for (const stored of [direct, proxied(PREVIEW_ORIGIN), proxied(SITE_ORIGIN)]) {
      assertEqual(avatarUrl(stored, { supabaseUrl }), expected, stored);
    }
  });

  it("on dev (a direct client URL), a flag saved through a proxy comes from dev's own address", () => {
    assertEqual(avatarUrl(proxied(SITE_ORIGIN), { supabaseUrl: PROJECT_URL }), direct);
    assertEqual(avatarUrl(direct, { supabaseUrl: PROJECT_URL }), direct);
  });

  it("leaves anything that isn't a public flag in Storage as it is, and still refuses what isn't https://", () => {
    const supabaseUrl = `${SITE_ORIGIN}/api`;
    for (const url of ['https://example.com/my-flag.png', `${PROJECT_URL}/storage/v1/object/public/avatars/${FLAG_PATH}`]) {
      assertEqual(avatarUrl(url, { supabaseUrl }), url, url);
    }
    assertEqual(avatarUrl(null, { supabaseUrl }), DEFAULT_AVATAR_URL);
    const original = console.warn;
    console.warn = () => {};
    try {
      assertEqual(avatarUrl(`javascript:alert(1)//${FLAG_URL_PATH}`, { supabaseUrl }), DEFAULT_AVATAR_URL);
      assertEqual(avatarUrl(`http://abcdefghijklmnopqrst.supabase.co${FLAG_URL_PATH}`, { supabaseUrl }), DEFAULT_AVATAR_URL);
    } finally {
      console.warn = original;
    }
  });

  it('with no client address known (no config.js, or the test page), a flag URL is shown as stored', () => {
    assertEqual(avatarUrl(direct, { supabaseUrl: null }), direct);
    assertEqual(avatarUrl(direct), direct, 'the default reads config.js, which the test page has none of');
  });
});
