// @ts-nocheck: plain JavaScript on purpose (see TESTING below).
/**
 * invite-user: the Supabase Edge Function that emails an invitation
 * (ISSUE-022, ADR-002, ADR-029). It is the project's only server code.
 *
 * THIS IS THE REFERENCE COPY
 *   The running copy lives in Supabase. It's created and updated by pasting
 *   this whole file into the dashboard's editor, which keeps no history
 *   (SETUP_SUPABASE.md Step 8). Change it here first, run tests/run.sh, then
 *   paste it into dev, then prod.
 *
 * WHY IT EXISTS
 *   Sending an invitation needs the secret key, which must never reach a
 *   browser (ADR-014). Supabase Auth then sends the "Invite" email template
 *   through the project's SMTP settings.
 *
 * REQUEST   POST, from the admin panel through public/js/email.js, with the
 *           admin's access token in Authorization: Bearer.
 *           { "email": "guest@example.com", "redirectTo": "https://…/?invite=<token>" }
 *           Supabase ignores a redirectTo that isn't on the project's redirect
 *           allow list, and the invite token is lost with it.
 * ANSWER    200 { "ok": true }, or { "error": <code> }:
 *             401 unauthorized        no valid access token
 *             403 forbidden           signed in, but not an active admin
 *             400 invalid_email, invalid_redirect, invalid_request
 *             405 method_not_allowed
 *             409 already_registered  the address already has an account
 *             429 rate_limited        too many emails in a short time
 *             500, 502 send_failed    anything else; details are in the function's log
 *
 * WHO MAY CALL IT
 *   Only an active admin, checked here on every call. It asks the database's
 *   is_admin() as the caller. PostgREST verifies the token's signature and
 *   expiry, so one request checks both. "Verify JWT" stays on for the function
 *   too, but this check doesn't depend on it.
 *
 * NO DEPENDENCIES
 *   It calls the same Auth endpoint that supabase-js's
 *   auth.admin.inviteUserByEmail() calls, with fetch. So there's no library to
 *   keep up to date in a project that sits untouched for a year.
 *
 * TESTING
 *   There's no Deno on the dev machine. The file is valid JavaScript with no
 *   imports, so tests/js/test_022_email.js loads this exact source in the
 *   browser and runs handleRequest() with a fake fetch.
 *   tests/deploy/test_022_invite_function.sh checks the deployed copy.
 */

/** The keys' name inside SUPABASE_PUBLISHABLE_KEYS and SUPABASE_SECRET_KEYS, which are JSON objects. */
const KEY_NAME = 'default';

/** Makes Auth answer with its error code as a string in `code`. */
const AUTH_API_VERSION = '2024-01-01';

/** The same rule as the database's check on invitations.email (001_schema.sql). */
const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+$/;
const MAX_EMAIL_LENGTH = 254;

/**
 * Any site may send a request: access is decided by the token, which the
 * browser never attaches by itself. The header list is what supabase-js sends.
 */
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-retry-count',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

/** Auth's error codes that the admin can act on → our answer. */
const AUTH_REFUSALS = new Map([
  ['email_exists', [409, 'already_registered']],
  ['user_already_exists', [409, 'already_registered']],
  ['email_address_invalid', [400, 'invalid_email']],
  ['validation_failed', [400, 'invalid_email']],
  ['over_email_send_rate_limit', [429, 'rate_limited']],
  ['over_request_rate_limit', [429, 'rate_limited']],
]);

function answer(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

const refuse = (status, error) => answer(status, { error });

/** One key from a JSON object of keys. The error names the variable, never its value. */
function readKey(getEnv, variable) {
  let key;
  try {
    key = JSON.parse(getEnv(variable))[KEY_NAME];
  } catch {
    key = undefined; // Missing or not JSON; reported below without its contents.
  }
  if (!key) {
    throw new Error(`${variable} has no key named "${KEY_NAME}"`);
  }
  return key;
}

function isWebAddress(value) {
  return typeof value === 'string' && /^https?:\/\//.test(value) && URL.canParse(value);
}

/**
 * Whether the caller is an active admin: true, false, or null if Supabase
 * refused their token.
 */
async function callerIsAdmin(authorization, { fetch, getEnv }) {
  const response = await fetch(`${getEnv('SUPABASE_URL')}/rest/v1/rpc/is_admin`, {
    method: 'POST',
    headers: {
      apikey: readKey(getEnv, 'SUPABASE_PUBLISHABLE_KEYS'),
      Authorization: authorization,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`is_admin answered HTTP ${response.status}`);
  }
  // Exactly true: anything unexpected counts as "no".
  return (await response.json()) === true;
}

/** Asks Auth to send the invitation, and returns our answer. */
async function invite({ email, redirectTo }, { fetch, getEnv }) {
  const url = new URL(`${getEnv('SUPABASE_URL')}/auth/v1/invite`);
  url.searchParams.set('redirect_to', redirectTo);
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      // The secret key goes in apikey only. It isn't a JWT, so it doesn't belong in Authorization (ADR-014).
      apikey: readKey(getEnv, 'SUPABASE_SECRET_KEYS'),
      'Content-Type': 'application/json',
      'X-Supabase-Api-Version': AUTH_API_VERSION,
    },
    body: JSON.stringify({ email }),
  });
  if (response.ok) {
    return answer(200, { ok: true });
  }

  const problem = await response.json().catch(() => ({}));
  const code = typeof problem?.code === 'string' ? problem.code : problem?.error_code;
  const refusal = AUTH_REFUSALS.get(code) ?? (response.status === 429 ? [429, 'rate_limited'] : null);
  if (refusal) {
    return refuse(...refusal);
  }
  // SMTP settings, a wrong key, an outage: for the log, not for the browser.
  console.error(`invite-user: Auth answered HTTP ${response.status}, code ${code ?? 'none'}`);
  return refuse(502, 'send_failed');
}

/**
 * Handles one request. Never throws.
 *
 * @param {Request} request
 * @param {{fetch: typeof fetch, getEnv: (name: string) => string|undefined}} platform
 *   Deno's, or a test's.
 * @returns {Promise<Response>}
 */
export async function handleRequest(request, platform) {
  if (request.method === 'OPTIONS') {
    return answer(200, { ok: true }); // The browser's CORS preflight.
  }
  if (request.method !== 'POST') {
    return refuse(405, 'method_not_allowed');
  }
  const authorization = request.headers.get('Authorization') ?? '';
  if (!/^Bearer \S+$/i.test(authorization)) {
    return refuse(401, 'unauthorized');
  }

  try {
    const isAdmin = await callerIsAdmin(authorization, platform);
    if (isAdmin === null) {
      return refuse(401, 'unauthorized');
    }
    if (!isAdmin) {
      return refuse(403, 'forbidden');
    }

    // Only now is the body read, so nobody but an admin learns anything about it.
    const body = await request.json().catch(() => null);
    if (body === null || typeof body !== 'object') {
      return refuse(400, 'invalid_request');
    }
    const { email, redirectTo } = body;
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) {
      return refuse(400, 'invalid_email');
    }
    if (!isWebAddress(redirectTo)) {
      return refuse(400, 'invalid_redirect');
    }
    return await invite({ email, redirectTo }, platform);
  } catch (error) {
    // Supabase unreachable, or a missing key. The messages above never contain a key.
    console.error('invite-user: failed.', error);
    return refuse(500, 'send_failed');
  }
}

// Only in Supabase. In the test page there's no Deno, so importing starts nothing.
if (typeof Deno !== 'undefined') {
  Deno.serve((request) => handleRequest(request, { fetch, getEnv: (name) => Deno.env.get(name) }));
}
