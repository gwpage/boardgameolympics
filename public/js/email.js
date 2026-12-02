/**
 * email.js: the one place the admin panel sends email from (ISSUE-022,
 * ADR-002, ADR-029).
 *
 * SPEC DEVIATION: SPEC § Project Structure has no email.js. Two admin panels
 * use it (ISSUE-023 and ISSUE-027), so it isn't part of admin.js.
 *
 * TWO KINDS OF EMAIL, TWO WAYS TO SEND
 *   Invitations: sendInvitation() calls the invite-user Edge Function, which
 *     makes Supabase Auth send the Invite template. Automatic.
 *   Bulk emails (RSVP follow-up, event reminder): buildBulkEmail() returns a
 *     mailto: link with everyone in BCC. It opens the admin's own mail app,
 *     and the admin clicks Send. When there are too many people for a link,
 *     it returns text to copy and paste instead.
 *
 * HOW IT FITS
 *   The magic-link and sign-in emails aren't here: Supabase Auth sends those
 *   by itself (auth.js). Hiding the panel from non-admins is convenience only.
 *   The Edge Function checks that the caller is an admin.
 */

/* ------------------------------------------------------------------------- */
/* Bulk emails                                                               */
/* ------------------------------------------------------------------------- */

/** buildBulkEmail()'s two answers. */
export const BULK_EMAIL = Object.freeze({ MAILTO: 'mailto', COPY: 'copy' });

/**
 * The longest mailto: link to rely on. Windows cuts off addresses it hands to
 * another app at about 2,080 characters, and silently: the last guests in the
 * list would simply never get the email.
 */
export const MAX_MAILTO_LENGTH = 2000;

/**
 * One plain address. Commas, semicolons, quotes, angle brackets and spaces
 * are refused, because a mail app could read them as a second recipient.
 */
const PLAIN_ADDRESS_PATTERN = /^[^@\s,;:<>()[\]"\\]+@[^@\s,;:<>()[\]"\\]+$/;

/**
 * Prepares one email to many people, each hidden from the others (BCC).
 *
 * @param {{recipients: string[], subject: string, body: string}} email  Plain text.
 * @returns {{mode: 'mailto', href: string} | {mode: 'copy', recipients: string, subject: string, body: string}}
 *   'mailto': a link for the admin to open.
 *   'copy': the link would be too long, so here is the recipient list for the
 *   BCC field, and the subject and body, to copy.
 * @throws {RangeError} With no recipients, or an address that isn't one plain
 *   address. The message names it, so the admin can fix that profile.
 */
export function buildBulkEmail({ recipients, subject, body }) {
  if (recipients.length === 0) {
    throw new RangeError('There is nobody to send this email to.');
  }
  const bad = recipients.find((address) => !PLAIN_ADDRESS_PATTERN.test(address));
  if (bad !== undefined) {
    throw new RangeError(`This isn't an email address that can be used: ${JSON.stringify(bad)}`);
  }

  // encodeURIComponent, never URLSearchParams: that writes spaces as "+", which mail apps show as a plus sign.
  // "@" is allowed as it is (RFC 6068), and keeping it fits more people in the link.
  const bcc = recipients.map((address) => encodeURIComponent(address).replace('%40', '@')).join(',');
  // RFC 6068: line breaks in a mailto: body are CRLF.
  const bodyWithCrlf = body.replace(/\r?\n/g, '\r\n');
  const href = `mailto:?bcc=${bcc}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyWithCrlf)}`;

  return href.length <= MAX_MAILTO_LENGTH
    ? { mode: BULK_EMAIL.MAILTO, href }
    : { mode: BULK_EMAIL.COPY, recipients: recipients.join(', '), subject, body };
}

/* ------------------------------------------------------------------------- */
/* Invitations                                                               */
/* ------------------------------------------------------------------------- */

const INVITE_FUNCTION = 'invite-user';

/** Everything sendInvitation() can report, in plain words. */
export const INVITE_MESSAGE = Object.freeze({
  SIGN_IN_AGAIN: 'Your sign-in has expired. Reload the page, sign in again, then retry.',
  NOT_ADMIN: 'Only the admin can send invitations.',
  INVALID_EMAIL: "Supabase won't send to that address. Check it for typos.",
  ALREADY_REGISTERED: "This person already has an account, so they can't get an invitation email. Use the RSVP follow-up instead.",
  RATE_LIMITED: 'Too many emails in a short time. Wait a while, then retry.',
  NETWORK: "Couldn't reach Supabase. Check your internet connection, then retry.",
  GENERIC: "The invitation couldn't be sent. Retry, and if it keeps failing, check the invite-user function's log in Supabase.",
});

/** The function's error codes → messages. A Map, so "constructor" finds nothing. */
const MESSAGE_FOR_CODE = new Map([
  ['unauthorized', INVITE_MESSAGE.SIGN_IN_AGAIN],
  ['forbidden', INVITE_MESSAGE.NOT_ADMIN],
  ['invalid_email', INVITE_MESSAGE.INVALID_EMAIL],
  ['already_registered', INVITE_MESSAGE.ALREADY_REGISTERED],
  ['rate_limited', INVITE_MESSAGE.RATE_LIMITED],
]);

/** supabase-js's error name when the function couldn't be reached at all. */
const FUNCTION_UNREACHABLE = 'FunctionsFetchError';

/**
 * Emails one invitation.
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @param {{email: string, redirectTo: string}} invitation
 *   `redirectTo` is the site's address with the invitation's ?invite=<token>
 *   (buildRedirectUrl() in auth.js).
 * @returns {Promise<{ok: true} | {ok: false, message: string}>}
 *   Never rejects. Failures are logged, and the message says what to do.
 */
export async function sendInvitation(client, { email, redirectTo }) {
  try {
    const { error } = await client.functions.invoke(INVITE_FUNCTION, { body: { email, redirectTo } });
    if (!error) {
      return { ok: true };
    }
    console.error('Invitation: the invite-user function refused or failed.', error);
    if (error.name === FUNCTION_UNREACHABLE) {
      return { ok: false, message: INVITE_MESSAGE.NETWORK };
    }
    return { ok: false, message: MESSAGE_FOR_CODE.get(await readErrorCode(error)) ?? INVITE_MESSAGE.GENERIC };
  } catch (error) {
    console.error('Invitation: could not call the invite-user function.', error);
    return { ok: false, message: INVITE_MESSAGE.GENERIC };
  }
}

/** The { error } code in the function's answer, which supabase-js leaves unread in error.context. */
async function readErrorCode(error) {
  try {
    return (await error.context.json()).error;
  } catch {
    return null; // Not our JSON, e.g. a gateway's error page. The caller has already logged the error.
  }
}
