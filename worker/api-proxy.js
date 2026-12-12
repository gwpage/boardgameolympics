/**
 * worker/api-proxy.js: the site's one Worker script, the same-origin API proxy
 * (ISSUE-033, ADR-026; SPEC § Design Principles).
 *
 * WHY IT EXISTS
 *   Some ad blockers filter traffic for the whole device. AdGuard's Stealth
 *   Mode option "Block third-party Authorization header" is one. With it on,
 *   the browser's requests to <ref>.supabase.co lose their Authorization
 *   header, because that's a different site from the page. Sign-in works, but
 *   every request after it reaches the database as signed out. So in
 *   production the browser sends every Supabase request to the site's own
 *   address, under /api/ (config.js's SUPABASE_URL is '/api'), and this script
 *   passes it on to Supabase. Nothing is third-party, so nothing is stripped.
 *
 * WHAT IT DOES
 *   - /api/<path>?<query> goes to <SUPABASE_URL>/<path>?<query>, but only when
 *     <path> starts with auth/v1/, rest/v1/, storage/v1/ or functions/v1/.
 *     Everything else gets a 404 and Supabase isn't contacted: this is not an
 *     open proxy. Realtime is left out because the app doesn't use it.
 *   - The path is checked after the URL parser has resolved `..` and `%2e%2e`.
 *     An encoded slash or backslash (%2F, %5C) is refused too, because a server
 *     further along could decode it into a path this check never saw.
 *   - The method, the query string, the body (streamed, never read) and the
 *     headers go on as they are, except:
 *       Cookie   the site's own session cookies (ADR-021). They ride on every
 *                same-origin request now, and must never leave the site;
 *       Host     it names this site. fetch() sets Supabase's from the URL;
 *       hop-by-hop headers, which describe one connection, not the request
 *                (RFC 9110 § 7.6.1): Connection and any header it names,
 *                Keep-Alive, Proxy-Connection, TE, Transfer-Encoding, Upgrade.
 *   - Supabase's answer comes back as it is (status, headers, body, streamed),
 *     except Set-Cookie. Supabase's Cloudflare front adds a __cf_bm cookie for
 *     supabase.co, which the browser would refuse on this host anyway, and the
 *     site needs no cookie from Supabase.
 *   - Redirects are passed back, never followed (redirect: 'manual').
 *     Workers' fetch() follows them by default, which would fetch Google's
 *     sign-in page from here instead of sending the browser there.
 *   - If Supabase can't be reached, the answer is a 502. If SUPABASE_URL is
 *     missing or isn't a Project URL, every /api request gets a 500 that says
 *     so, and nobody is contacted.
 *
 * WHAT IT NEVER DOES
 *   - Log a header, a body or a URL. OAuth's /authorize URL carries the invite
 *     token, and Authorization carries the session. Workers Logs is switched
 *     off in wrangler.jsonc (observability) for the same reason.
 *   - Cache anything (no Cache API, no KV). Browsers still cache what
 *     Supabase's own Cache-Control allows, such as flag pictures.
 *   - Add logic. SPEC § Design Principles allows forwarding and nothing more:
 *     anything else belongs in Supabase.
 *
 * SETTINGS (wrangler.jsonc)
 *   - `main` points here. `assets.run_worker_first: ["/api/*"]` makes /api/*
 *     run this script; every other request is a static file from public/ when
 *     one matches, and only reaches this script (for its 404) when none does.
 *   - `vars.SUPABASE_URL` is the Project URL, https://<ref>.supabase.co. It's
 *     a runtime variable, read from `env`: the build variables that
 *     scripts/write-config.sh uses aren't visible to a running Worker. The
 *     build stops if the two name different projects. Previews read
 *     `previews.vars.SUPABASE_URL` instead, a copy with the same value,
 *     because Worker Previews don't inherit `vars`.
 *
 * COST
 *   Every /api request runs this script. The Workers Free plan allows 100,000
 *   a day, and 10 ms of CPU each; waiting on fetch() doesn't count. Bodies are
 *   streamed, never read, so even a 2 MB flag upload uses almost no CPU.
 *   ADR-026 has the sums.
 *
 * FORMAT AND TESTS
 *   One plain ES module with no imports, no dependencies and no build step of
 *   ours (Wrangler packs it on Cloudflare's machine). It exports only its
 *   handler: Cloudflare treats a Worker's other exports as entry points.
 *   tests/js/test_033_api_proxy.js runs this file in the browser against a
 *   fake fetch() and Response, so it uses only fetch(), new Response(body,
 *   init), Headers and URL. tests/deploy/test_033_api_proxy.sh checks a
 *   deployed copy.
 */

/** Requests for Supabase come in under this. */
const API_PATH_PREFIX = '/api/';

/** Supabase's API paths the app uses: sign-in, the database, Storage and Edge Functions. */
const ALLOWED_API_PATHS = Object.freeze(['auth/v1/', 'rest/v1/', 'storage/v1/', 'functions/v1/']);

/** An encoded "/" or "\", which a server further along could decode into a path separator. */
const ENCODED_SEPARATOR = /%2f|%5c/i;

/** Headers that are never sent on: the site's cookies, the site's host name, and hop-by-hop headers. */
const DROPPED_REQUEST_HEADERS = Object.freeze([
  'cookie',
  'host',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'transfer-encoding',
  'upgrade',
]);

/** Headers never passed back: Supabase's cookies (see the header). */
const DROPPED_RESPONSE_HEADERS = Object.freeze(['set-cookie']);

/** A header name, as HTTP defines one. Anything else in Connection is ignored. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i;

/** Methods that never carry a body. Workers' fetch() refuses one for them. */
const BODYLESS_METHODS = new Set(['GET', 'HEAD']);

/** config.example.js's placeholder, in case it's copied into wrangler.jsonc as it is. */
const PLACEHOLDER_URL = 'https://your-project.supabase.co';

const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;

/**
 * The script's own answers. JSON with a `message`, the shape supabase-js
 * reads from Supabase's errors. Each says "API proxy", so an answer from here
 * can be told from Supabase's (tests/deploy/test_033_api_proxy.sh relies on it).
 */
const MESSAGE = Object.freeze({
  NOT_FOUND: 'Not found. The API proxy forwards only /api/auth/v1/, /api/rest/v1/, /api/storage/v1/ and /api/functions/v1/.',
  NOT_SET_UP:
    "The API proxy isn't set up: the Worker's SUPABASE_URL must be the Project URL, https://<ref>.supabase.co " +
    '(vars in wrangler.jsonc, SETUP_CLOUDFLARE.md Step 4).',
  UNREACHABLE: "The API proxy couldn't reach Supabase. Try again in a moment.",
});

export default {
  /**
   * Handles one request. Never throws.
   *
   * @param {Request} request  The browser's request.
   * @param {{SUPABASE_URL?: string}} env  The Worker's runtime variables (wrangler.jsonc vars).
   * @returns {Promise<Response>}
   */
  async fetch(request, env) {
    const url = new URL(request.url);
    const apiPath = allowedApiPath(url.pathname);
    if (apiPath === null) {
      return proxyAnswer(HTTP_NOT_FOUND, MESSAGE.NOT_FOUND);
    }
    const projectUrl = projectOrigin(env?.SUPABASE_URL);
    if (projectUrl === null) {
      return proxyAnswer(HTTP_SERVER_ERROR, MESSAGE.NOT_SET_UP);
    }

    let upstream;
    try {
      upstream = await fetch(`${projectUrl}/${apiPath}${url.search}`, {
        method: request.method,
        headers: forwardedHeaders(request.headers),
        body: BODYLESS_METHODS.has(request.method) ? null : request.body,
        redirect: 'manual',
      });
    } catch (error) {
      // The error's name only: a message might hold the URL, and the URL can hold an invite token.
      console.error(`api-proxy: couldn't reach Supabase (${error?.name ?? 'unknown error'}).`);
      return proxyAnswer(HTTP_BAD_GATEWAY, MESSAGE.UNREACHABLE);
    }

    const headers = new Headers(upstream.headers);
    for (const name of DROPPED_RESPONSE_HEADERS) {
      headers.delete(name);
    }
    return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
  },
};

/**
 * The part of the path after /api/, if it starts with one of the allowed
 * Supabase paths. Otherwise null.
 *
 * `pathname` comes from the URL parser, which has already resolved `..`
 * and `%2e%2e`, so a path can't climb out of an allowed prefix after this check.
 */
function allowedApiPath(pathname) {
  if (!pathname.startsWith(API_PATH_PREFIX) || ENCODED_SEPARATOR.test(pathname)) {
    return null;
  }
  const apiPath = pathname.slice(API_PATH_PREFIX.length);
  return ALLOWED_API_PATHS.some((allowed) => apiPath.startsWith(allowed)) ? apiPath : null;
}

/**
 * SUPABASE_URL as an origin, https://<host> with no trailing slash, or null if
 * it's missing, the placeholder, or anything but https:// and a host name.
 */
function projectOrigin(value) {
  if (typeof value !== 'string') {
    return null;
  }
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    return null; // Not a URL at all.
  }
  const justAnOrigin = url.pathname === '/' && url.search === '' && url.hash === '' && url.username === '' && url.password === '';
  if (url.protocol !== 'https:' || !justAnOrigin || url.origin === PLACEHOLDER_URL) {
    return null;
  }
  return url.origin;
}

/** The request's headers minus the dropped ones and any header Connection names. */
function forwardedHeaders(incoming) {
  const headers = new Headers(incoming);
  const namedByConnection = (incoming.get('connection') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter((name) => HEADER_NAME.test(name));
  for (const name of [...DROPPED_REQUEST_HEADERS, ...namedByConnection]) {
    headers.delete(name);
  }
  return headers;
}

/** One of the script's own answers: JSON, never cached. */
function proxyAnswer(status, message) {
  return new Response(JSON.stringify({ message }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
