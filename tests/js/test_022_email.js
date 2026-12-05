/**
 * tests/js/test_022_email.js: email delivery (ISSUE-022, ADR-002, ADR-029).
 *
 * Covers:
 *  1. public/js/email.js: buildBulkEmail (mailto: links, and the copy fallback)
 *     and sendInvitation (calling the invite-user Edge Function).
 *  2. supabase/functions/invite-user/index.ts itself. The file is plain
 *     JavaScript, so the real source is loaded here and run against a fake
 *     fetch. Deno and Supabase are only involved in
 *     tests/deploy/test_022_invite_function.sh.
 *  3. The reference copy of the Invite email template.
 */

import { describe, it, assert, assertEqual, assertThrows } from '../harness.js';
import { BULK_EMAIL, INVITE_MESSAGE, MAX_MAILTO_LENGTH, buildBulkEmail, sendInvitation } from '../../public/js/email.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);
const FUNCTION_PATH = 'supabase/functions/invite-user/index.ts';
const TEMPLATE_PATH = 'documentation/email-templates/invite.html';

const PROJECT_URL = 'https://abcdefghijklmnopqrst.supabase.co';
const REDIRECT_TO = `https://boardgameolympics.net/?invite=${'a1'.repeat(32)}`;
const ENV = Object.freeze({
  SUPABASE_URL: PROJECT_URL,
  SUPABASE_PUBLISHABLE_KEYS: '{"default":"publishable-for-tests"}',
  SUPABASE_SECRET_KEYS: '{"default":"secret-for-tests"}',
});

async function readRepoFile(path) {
  const response = await fetch(new URL(path, REPO_ROOT));
  assert(response.ok, `fetch ${path}: HTTP ${response.status}`);
  return response.text();
}

/** Records console.error calls while `fn` runs. */
async function captureErrors(fn) {
  const original = console.error;
  const calls = [];
  console.error = (...args) => calls.push(args);
  try {
    await fn();
  } finally {
    console.error = original;
  }
  return calls;
}

/* ------------------------------------------------------------------------- */
/* 1. email.js                                                               */
/* ------------------------------------------------------------------------- */

describe('email: buildBulkEmail', () => {
  /** What a mail app reads from the link. */
  const parse = (href) => {
    const [path, query] = href.split('?');
    const fields = Object.fromEntries(query.split('&').map((pair) => pair.split('=').map(decodeURIComponent)));
    return { path, fields };
  };

  it('puts every recipient in BCC, nobody in To, and encodes the subject and body', () => {
    const recipients = ['alex@example.test', 'sam+games@example.test', "o'neil@example.test"];
    const subject = 'Are you coming? 50% off & more = fun #1';
    const body = 'Hi all,\n\nRSVP at https://boardgameolympics.net/?a=1&b=2\nCafé 🏰';
    const email = buildBulkEmail({ recipients, subject, body });
    assertEqual(email.mode, BULK_EMAIL.MAILTO);
    const { path, fields } = parse(email.href);
    assertEqual(path, 'mailto:', 'nobody in To');
    assertEqual(Object.keys(fields), ['bcc', 'subject', 'body'], 'no stray fields from unescaped & or ?');
    assertEqual(fields.bcc, recipients.join(','));
    assertEqual(fields.subject, subject);
    assertEqual(fields.body, body.replaceAll('\n', '\r\n'), 'mailto: line breaks are CRLF (RFC 6068)');
    assert(!email.href.includes('+'), 'spaces are %20 and "+" is %2B: mail apps don\'t read "+" as a space');
    assert(!/[\s#]/.test(email.href), email.href);
  });

  it('keeps existing CRLF line breaks as they are', () => {
    const { fields } = parse(buildBulkEmail({ recipients: ['a@example.test'], subject: 's', body: 'one\r\ntwo' }).href);
    assertEqual(fields.body, 'one\r\ntwo');
  });

  it('falls back to copying when the link would be longer than the limit, and not before', () => {
    const base = { recipients: ['a@example.test'], subject: 's' };
    const overhead = buildBulkEmail({ ...base, body: '' }).href.length;
    const atLimit = buildBulkEmail({ ...base, body: 'x'.repeat(MAX_MAILTO_LENGTH - overhead) });
    assertEqual(atLimit.mode, BULK_EMAIL.MAILTO);
    assertEqual(atLimit.href.length, MAX_MAILTO_LENGTH);

    const body = 'x'.repeat(MAX_MAILTO_LENGTH - overhead + 1);
    assertEqual(buildBulkEmail({ ...base, body }), { mode: BULK_EMAIL.COPY, recipients: 'a@example.test', subject: 's', body });
  });

  it('in copy mode the recipients are one pasteable list, with everybody in it', () => {
    const recipients = Array.from({ length: 200 }, (_, index) => `guest${index}@example.test`);
    const email = buildBulkEmail({ recipients, subject: 'Hello', body: 'See you there' });
    assertEqual(email.mode, BULK_EMAIL.COPY);
    assertEqual(email.recipients.split(', '), recipients);
  });

  it('refuses an empty list, and an address that could smuggle in another recipient or field', () => {
    assertThrows(() => buildBulkEmail({ recipients: [], subject: 's', body: 'b' }), RangeError);
    for (const bad of ['a@example.test,b@example.test', 'a@example.test;b@example.test', 'a@example.test\r\nBcc: b@example.test', 'nobody', '']) {
      assertThrows(() => buildBulkEmail({ recipients: ['ok@example.test', bad], subject: 's', body: 'b' }), RangeError);
    }
  });
});

describe('email: sendInvitation', () => {
  /** A client whose functions.invoke answers with `result` and records the call. */
  const clientAnswering = (result) => {
    const calls = [];
    return { calls, functions: { invoke: async (...args) => { calls.push(args); return result; } } };
  };
  /** What supabase-js returns when the function answers with an HTTP error. */
  const httpError = (status, body) => ({
    data: null,
    error: { name: 'FunctionsHttpError', context: new Response(JSON.stringify(body), { status }) },
  });
  const invitation = { email: 'alex@example.test', redirectTo: REDIRECT_TO };

  it('calls invite-user with the address and the link, and reports success', async () => {
    const client = clientAnswering({ data: { ok: true }, error: null });
    assertEqual(await sendInvitation(client, invitation), { ok: true });
    assertEqual(client.calls, [['invite-user', { body: invitation }]]);
  });

  it('turns each refusal into its own message', async () => {
    const cases = {
      unauthorized: INVITE_MESSAGE.SIGN_IN_AGAIN,
      forbidden: INVITE_MESSAGE.NOT_ADMIN,
      invalid_email: INVITE_MESSAGE.INVALID_EMAIL,
      already_registered: INVITE_MESSAGE.ALREADY_REGISTERED,
      rate_limited: INVITE_MESSAGE.RATE_LIMITED,
      send_failed: INVITE_MESSAGE.GENERIC,
      constructor: INVITE_MESSAGE.GENERIC,
    };
    for (const [code, message] of Object.entries(cases)) {
      let result;
      await captureErrors(async () => {
        result = await sendInvitation(clientAnswering(httpError(400, { error: code })), invitation);
      });
      assertEqual(result, { ok: false, message }, code);
    }
  });

  it('never rejects: a network failure, an unreadable answer and a thrown error are logged and reported', async () => {
    const clients = {
      network: [clientAnswering({ data: null, error: { name: 'FunctionsFetchError', context: new TypeError('Failed to fetch') } }), INVITE_MESSAGE.NETWORK],
      unreadable: [clientAnswering({ data: null, error: { name: 'FunctionsHttpError', context: new Response('<html>', { status: 502 }) } }), INVITE_MESSAGE.GENERIC],
      thrown: [{ functions: { invoke: () => Promise.reject(new Error('boom')) } }, INVITE_MESSAGE.GENERIC],
    };
    for (const [name, [client, message]] of Object.entries(clients)) {
      let result;
      const errors = await captureErrors(async () => {
        result = await sendInvitation(client, invitation);
      });
      assertEqual(result, { ok: false, message }, name);
      assertEqual(errors.length, 1, `${name} is logged`);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 2. The Edge Function                                                      */
/* ------------------------------------------------------------------------- */

/** Loads the function's real source. Outside Deno it only exports its handler. */
async function loadFunction() {
  const url = URL.createObjectURL(new Blob([await readRepoFile(FUNCTION_PATH)], { type: 'text/javascript' }));
  try {
    return await import(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Sends one request to the function, with Supabase played by `answers`:
 *   isAdmin: the is_admin RPC's [status, body];  invite: Auth's [status, body].
 * Either can be an Error, for a connection failure. Returns the response and
 * every request the function made.
 */
async function callFunction({ method = 'POST', token = 'caller-token', body = { email: 'alex@example.test', redirectTo: REDIRECT_TO }, answers = {}, env = ENV } = {}) {
  const { handleRequest } = await loadFunction();
  const { isAdmin = [200, true], invite = [200, { id: 'new-user' }] } = answers;
  const requests = [];
  const fakeFetch = async (url, options) => {
    requests.push({ url: String(url), method: options.method, headers: Object.fromEntries(new Headers(options.headers)), body: JSON.parse(options.body) });
    const answer = String(url).includes('/rest/v1/rpc/is_admin') ? isAdmin : invite;
    if (answer instanceof Error) {
      throw answer;
    }
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  };
  const request = new Request(`${PROJECT_URL}/functions/v1/invite-user`, {
    method,
    headers: token === null ? {} : { Authorization: token.startsWith('Basic') ? token : `Bearer ${token}` },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  let response;
  const errors = await captureErrors(async () => {
    response = await handleRequest(request, { fetch: fakeFetch, getEnv: (name) => env[name] });
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null, requests, errors };
}

describe('invite-user function', () => {
  it('checks the caller with is_admin as themselves, then invites with the secret key and the invite link', async () => {
    const { status, body, requests } = await callFunction();
    assertEqual([status, body], [200, { ok: true }]);
    assertEqual(requests.length, 2);

    const [check, invite] = requests;
    assertEqual([check.method, check.url], ['POST', `${PROJECT_URL}/rest/v1/rpc/is_admin`]);
    assertEqual(check.headers.apikey, 'publishable-for-tests');
    assertEqual(check.headers.authorization, 'Bearer caller-token');

    const url = new URL(invite.url);
    assertEqual([invite.method, url.origin + url.pathname], ['POST', `${PROJECT_URL}/auth/v1/invite`]);
    assertEqual(url.searchParams.get('redirect_to'), REDIRECT_TO);
    assertEqual(invite.body, { email: 'alex@example.test' });
    assertEqual(invite.headers.apikey, 'secret-for-tests');
    assertEqual(invite.headers.authorization, undefined, 'the secret key goes in apikey only (ADR-014)');
  });

  it('no token, or not a Bearer one → 401, without asking Supabase anything', async () => {
    for (const token of [null, '', 'Basic abc']) {
      const { status, body, requests } = await callFunction({ token });
      assertEqual([status, body, requests.length], [401, { error: 'unauthorized' }, 0]);
    }
  });

  it('a token Supabase refuses → 401; a member who is not an admin → 403; neither sends an invitation', async () => {
    const refused = await callFunction({ answers: { isAdmin: [401, { code: 'PGRST301' }] } });
    assertEqual([refused.status, refused.body, refused.requests.length], [401, { error: 'unauthorized' }, 1]);
    for (const notAdmin of [false, null, 'true', { is_admin: true }]) {
      const member = await callFunction({ answers: { isAdmin: [200, notAdmin] } });
      assertEqual([member.status, member.body, member.requests.length], [403, { error: 'forbidden' }, 1]);
    }
  });

  it('an invalid email, link or body → 400, with nothing sent; a non-admin still gets 403 first', async () => {
    const long = `${'a'.repeat(250)}@example.test`;
    for (const email of ['nobody', '', null, 42, 'two words@example.test', long]) {
      const { status, body, requests } = await callFunction({ body: { email, redirectTo: REDIRECT_TO } });
      assertEqual([status, body, requests.length], [400, { error: 'invalid_email' }, 1], String(email));
    }
    for (const redirectTo of [undefined, '', '/relative', 'javascript:alert(1)']) {
      const { status, body, requests } = await callFunction({ body: { email: 'alex@example.test', redirectTo } });
      assertEqual([status, body, requests.length], [400, { error: 'invalid_redirect' }, 1], String(redirectTo));
    }
    for (const body of ['not json', 'null']) {
      assertEqual((await callFunction({ body })).status, 400);
    }
    const member = await callFunction({ body: { email: 'nobody' }, answers: { isAdmin: [200, false] } });
    assertEqual(member.status, 403);
  });

  it("maps Auth's refusals, and keeps anything unexpected to itself but logs it", async () => {
    const cases = [
      [[422, { code: 'email_exists' }], 409, 'already_registered'],
      [[422, { code: 422, error_code: 'email_exists' }], 409, 'already_registered'], // the older response format
      [[429, { code: 'over_email_send_rate_limit' }], 429, 'rate_limited'],
      [[429, {}], 429, 'rate_limited'],
      [[400, { code: 'email_address_invalid' }], 400, 'invalid_email'],
      [[500, { code: 'unexpected_failure', msg: 'smtp password wrong' }], 502, 'send_failed'],
      [[401, { message: 'Invalid API key' }], 502, 'send_failed'],
    ];
    for (const [invite, status, error] of cases) {
      const result = await callFunction({ answers: { invite } });
      assertEqual([result.status, result.body], [status, { error }], JSON.stringify(invite));
    }
    const unexpected = await callFunction({ answers: { invite: [500, { code: 'unexpected_failure' }] } });
    assertEqual(unexpected.errors.length, 1);
  });

  it("can't reach Supabase, or a missing key → an error, never a crash, and never a key in the answer or the log", async () => {
    const failures = [
      { answers: { isAdmin: new TypeError('network') } },
      { answers: { isAdmin: [500, {}] } },
      { answers: { invite: new TypeError('network') } },
      { env: { ...ENV, SUPABASE_SECRET_KEYS: undefined } },
      { env: { ...ENV, SUPABASE_SECRET_KEYS: '{"other":"secret-for-tests"}' } },
    ];
    for (const failure of failures) {
      const { status, body, errors } = await callFunction(failure);
      assert(status >= 500, `HTTP ${status}`);
      assertEqual(body, { error: 'send_failed' });
      assertEqual(errors.length, 1);
      assert(!JSON.stringify([body, errors.map((args) => args.map(String))]).includes('secret-for-tests'));
    }
  });

  it('answers the browser\'s preflight, refuses other methods, and sends CORS headers every time', async () => {
    const preflight = await callFunction({ method: 'OPTIONS', token: null });
    assertEqual([preflight.status, preflight.requests.length], [200, 0]);
    const allowed = preflight.headers.get('access-control-allow-headers').split(', ');
    for (const header of ['authorization', 'x-client-info', 'apikey', 'content-type', 'x-retry-count']) {
      assert(allowed.includes(header), `preflight allows ${header}`);
    }
    const get = await callFunction({ method: 'GET' });
    assertEqual([get.status, get.requests.length], [405, 0]);
    for (const { headers } of [preflight, get, await callFunction(), await callFunction({ token: null })]) {
      assertEqual(headers.get('access-control-allow-origin'), '*');
    }
  });

  it('has no dependencies and no key in its source', async () => {
    const source = await readRepoFile(FUNCTION_PATH);
    assert(!/^\s*import\b/m.test(source) && !/\bimport\(/.test(source), 'no imports');
    assert(!/sb_(secret|publishable)_[A-Za-z0-9]{6,}/.test(source), 'no key');
    assert(source.includes('Deno.serve('), 'it starts itself in Deno');
  });
});

/* ------------------------------------------------------------------------- */
/* 3. The email template                                                     */
/* ------------------------------------------------------------------------- */

describe('invite email template', () => {
  it('links with {{ .ConfirmationURL }}, the only link that carries the invite token', async () => {
    const doc = new DOMParser().parseFromString(await readRepoFile(TEMPLATE_PATH), 'text/html');
    const links = [...doc.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    assert(links.length > 0, 'there is a link');
    assertEqual([...new Set(links)], ['{{ .ConfirmationURL }}']);
  });
});
