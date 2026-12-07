/**
 * admin-invitations.js: the admin's Invitations panel at #/admin/invitations
 * (ISSUE-021, ADR-037; email invitations ISSUE-023, ADR-042; SPEC §
 * Invitation Management).
 *
 * FILE LAYOUT
 *   One file per admin panel (SPEC § Project Structure, ADR-041). admin.js
 *   is the admin page's shell (ADR-034) and imports this panel's render
 *   function into its ADMIN_PANELS entry.
 *
 * WHAT IT SHOWS
 *   Four sections, top to bottom:
 *     Invite link            How many people may join with it (1 by default),
 *                            and Create link. The new link is copied at once
 *                            and shown, with Copy link to copy it again.
 *     Email invitations      A box for addresses, and Send invitations. A
 *                            result for each address underneath (see EMAIL
 *                            INVITATIONS below).
 *     This year's invitations  Every invitation for the current event year:
 *                            type, who it's for, status, when it was made and
 *                            first used, and its uses ("2 of 5"). Pending
 *                            ones first, newest first. A pending link has
 *                            Copy link; a pending email invitation has Send
 *                            again; anything pending has Revoke.
 *     Non-responders         Active guests whose RSVP is still "no response",
 *                            with their email addresses (SPEC A13).
 *
 * THE INVITE LINK
 *   buildInviteUrl(siteUrl, token): the site's address plus ?invite=<token>,
 *   built with auth.js's buildRedirectUrl, so it's exactly what app.js reads
 *   back (parseInviteToken) and claim_membership expects (ISSUE-012).
 *   siteUrl is app.js's baseUrl: https://boardgameolympics.net/ in
 *   production, http://localhost:8000/public/ locally. The admin page's own
 *   #/admin/invitations is never part of it.
 *   Only links are copied. An email invitation's token is no use to anyone
 *   else: claim_membership matches it by the guest's address (ADR-031).
 *
 * WHERE THE DATA COMES FROM, AND WHAT IT WRITES
 *   - Email invitations: see EMAIL INVITATIONS below.
 *   - Making a link is a plain INSERT of { type: 'link', max_uses }. The
 *     database makes the token (two v4 UUIDs: 244 random bits, ADR-009) and
 *     refuses one sent from here (column grant, ADR-015). There's no
 *     create_link_invitation() RPC, because this INSERT already is one: admin
 *     only, token made on the server, row back (ADR-037).
 *   - Revoking is a plain UPDATE of { status: 'revoked' }. Migration 006's
 *     trigger lets it go from pending to revoked and nowhere else, and sets
 *     revoked_at from the server's clock. A used-up invitation can't be
 *     revoked (55000): the panel says so and reloads the list, since it was
 *     out of date.
 *   - The list reads invitations for current_event_year() (the same year the
 *     database uses, ADR-033), naming its columns.
 *   - Guests come from admin_list_users(), the admin's only way to read
 *     email addresses (ADR-015). selectNonResponders() picks the
 *     non-responders. ISSUE-027 reuses it for the RSVP follow-up email.
 *
 * NON-RESPONDERS (SPEC A13, ADR-037)
 *   Active guests whose RSVP is still no_response. That includes someone
 *   who signed in with an invitation but hasn't sent the registration form
 *   (users.registered_at is null): they haven't answered either, and their
 *   invitation already shows as accepted, so they'd otherwise appear
 *   nowhere. They're marked "hasn't sent the registration form yet".
 *
 * COPYING
 *   copyText() uses the Clipboard API. Where there isn't one (an http://
 *   page that isn't localhost, an old browser) or it refuses (Safari after a
 *   network request, a page without focus), it shows the text selected in a
 *   read-only field and asks for Ctrl+C. document.execCommand('copy') isn't
 *   used: browsers have deprecated it.
 *
 * EMAIL INVITATIONS (ISSUE-023, ADR-042)
 *   1. The admin types or pastes addresses, separated by commas, spaces or
 *      new lines (tabs and semicolons work too, for lists pasted from a mail
 *      app). parseEmailList() trims and lowercases them, keeps one of each,
 *      and flags anything that isn't an address, using the sign-in form's
 *      rule (auth.js's validateEmail). Anything flagged is named under the
 *      box and nothing is sent until it's fixed. Up to MAX_EMAILS_PER_BATCH
 *      at a time.
 *   2. One call to create_email_invitations(emails) (008_email_invitations.sql)
 *      creates the invitations that are needed and says, for each address,
 *      why any was skipped: already on the guest list, removed from it, or
 *      already invited this year. Only a database function can do this,
 *      because only it can read users.email (ADR-015).
 *   3. Each new invitation is emailed through email.js's sendInvitation()
 *      (the invite-user Edge Function, ISSUE-022), one at a time, in order.
 *      The email's link comes back to buildInviteUrl(siteUrl, token): the
 *      site's address plus ?invite=<this invitation's token>, built as a
 *      shareable link's is (ISSUE-022's notes). The token isn't what lets
 *      them in, though: claim_membership accepts an email invitation by the
 *      address someone signs in with (ADR-031).
 *   4. Each address gets a result: Sent, Skipped (and why), or Not sent (and
 *      email.js's reason). A failed send leaves its invitation pending, and
 *      Retry sends it again. Someone who already has a login (they tried to
 *      sign in before being invited) can't be emailed by Supabase, but the
 *      invitation still lets them in when they next sign in, so they get
 *      that explanation and no Retry.
 *   The database doesn't record whether an invitation's email went out, so
 *   a pending email invitation in the list has Send again, which emails the
 *   same link again (a lost email, or a failed send after a reload).
 *   If the admin leaves the panel halfway through a batch, the rest are
 *   still emailed (the invitations exist, and the admin asked for them to
 *   be sent), but the panel that's gone isn't touched.
 *
 * SECURITY
 *   Only the admin reaches this panel, but that's convenience (admin.js).
 *   The database refuses everyone else: invitations are admin-only by Row
 *   Level Security, admin_list_users() and create_email_invitations() check
 *   for the admin themselves, the invite-user function checks again, and the
 *   token and the revoke rule are the database's. Text from the database
 *   goes in as text nodes, never as HTML (util.js's createElement).
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS calls renderInvitationsPanel() with the view
 *   context (doc, client, baseUrl, onLeave, …). onLeave stops late answers
 *   from touching a panel that's gone. The panel's form reuses the login
 *   panel's fields, hints, errors and buttons (styles.css) and
 *   registration.js's field-error helpers.
 */

import { createElement as create, formatFullTimestamp, formatRelativeTime } from './util.js';
import { buildRedirectUrl, isInviteToken, siteBaseUrl, validateEmail } from './auth.js';
import { INVITE_MESSAGE, sendInvitation } from './email.js';
import { fieldError, showFieldErrors } from './registration.js';

const INVITATIONS_TABLE = 'invitations';
const CURRENT_YEAR_RPC = 'current_event_year';
const LIST_USERS_RPC = 'admin_list_users';
const CREATE_EMAIL_INVITATIONS_RPC = 'create_email_invitations';

/** The list's columns: every column of invitations. The token rebuilds a link; nothing here is select=*. */
export const INVITATION_COLUMNS = 'id,type,email,token,status,max_uses,use_count,event_year,created_at,accepted_at,revoked_at';
const INVITATION_KEYS = INVITATION_COLUMNS.split(',');

/** What create_email_invitations() is asked for: why, and the invitation's columns (null when there's none). */
const EMAIL_RESULT_COLUMNS = `outcome,${INVITATION_COLUMNS}`;

/** What the non-responder list reads from admin_list_users(): only what the filter and the list need. */
export const GUEST_COLUMNS = 'id,name,email,rsvp,is_active,registered_at';

/**
 * The most people one link may let in, from this form. A typo guard: a link
 * is a secret, and anyone it's passed on to can use it. The database allows
 * any number from 1, so raising this needs no migration.
 */
export const MAX_LINK_USES = 50;

/**
 * The most addresses one press of Send invitations takes. A typo guard
 * against pasting a whole address book: each one is an invitation and an
 * email, and Supabase limits how many emails a project sends an hour
 * (failed sends stay pending for Retry or Send again). The database has no
 * limit, so changing this needs no migration.
 */
export const MAX_EMAILS_PER_BATCH = 50;

/** create_email_invitations()'s answer for each address (008_email_invitations.sql). */
export const EMAIL_OUTCOME = Object.freeze({
  CREATED: 'created',
  ALREADY_INVITED: 'already_invited',
  REGISTERED: 'registered',
  REMOVED: 'removed',
  INVALID: 'invalid',
});

/** Where each address's result stands. data-state on its line, for styling and tests. */
export const RESULT_STATE = Object.freeze({
  WAITING: 'waiting',
  SENDING: 'sending',
  SENT: 'sent',
  FAILED: 'failed',
  SKIPPED: 'skipped',
});

/**
 * What separates addresses in the box: white space of any kind (spaces, new
 * lines, tabs), commas, and semicolons (how Outlook joins a list).
 */
const EMAIL_SEPARATORS = /[\s,;]+/;

/**
 * Characters no address we'd send to has, but that pasting "Pat <pat@…>", a
 * quoted name or a mailto: link leaves behind. Refused here, so the admin
 * fixes the entry instead of Supabase refusing the send.
 */
const PASTE_DEBRIS_PATTERN = /[<>()[\]"\\:]/;

/** invitations.type and invitations.status (001_schema.sql). */
export const INVITATION_TYPE = Object.freeze({ EMAIL: 'email', LINK: 'link' });
export const INVITATION_STATUS = Object.freeze({ PENDING: 'pending', ACCEPTED: 'accepted', REVOKED: 'revoked' });

/** users.rsvp before the guest has answered (SPEC § Required Fields). */
const RSVP_NO_RESPONSE = 'no_response';

/** The database's code for "used up, nothing to revoke" (006_invitation_revocation.sql). */
const USED_UP_CODE = '55000';

/** copyText()'s two answers. */
export const COPY_RESULT = Object.freeze({ COPIED: 'copied', SELECTED: 'selected' });

/** A whole number written in digits, nothing else (validateMaxUses). */
const WHOLE_NUMBER_PATTERN = /^\d+$/;

/** Everything the panel says. */
export const INVITATIONS_TEXT = Object.freeze({
  LINK_HEADING: 'Invite link',
  LINK_HINT:
    "Make a link to send by text or group chat. Whoever opens it can sign in and join, until it's used up or you revoke it.",
  MAX_USES_LABEL: 'How many people can join with it?',
  MAX_USES_HINT: `1 to ${MAX_LINK_USES}. One is safest: anyone the link is passed on to can use it.`,
  MAX_USES_INVALID: `Enter a whole number from 1 to ${MAX_LINK_USES}.`,
  CREATE: 'Create link',
  CREATING: 'Creating…',
  CREATED_AND_COPIED: 'Link created and copied. Paste it into a text or a group chat.',
  CREATED_SELECT: 'Link created. Press Ctrl+C (⌘C on a Mac) to copy it.',
  CREATE_FAILED: "Couldn't create the link. Check your internet connection, then try again.",
  NEW_LINK_LABEL: 'The new link',
  LINK_FIELD_LABEL: 'Invite link',
  COPY: 'Copy link',
  COPIED: 'Copied.',
  SELECTED: 'Press Ctrl+C (⌘C on a Mac) to copy the selected link.',

  EMAIL_HEADING: 'Email invitations',
  EMAIL_HINT: "Each person gets an email with a link to join. It works only when they sign in with that address, so it can't be passed on.",
  EMAILS_LABEL: 'Email addresses',
  EMAILS_HINT: `Separate them with commas, spaces or new lines. Up to ${MAX_EMAILS_PER_BATCH} at a time.`,
  EMAILS_EMPTY: 'Enter at least one email address.',
  emailsInvalid: (entries) =>
    entries.length === 1
      ? `This doesn't look like an email address: ${entries[0]}. Fix it or take it out, then send again.`
      : `These don't look like email addresses: ${entries.join(', ')}. Fix them or take them out, then send again.`,
  emailsTooMany: (count) => `That's ${count} addresses. Send at most ${MAX_EMAILS_PER_BATCH} at a time.`,
  SEND: 'Send invitations',
  SENDING: 'Sending…',
  CREATE_EMAILS_FAILED: "Couldn't create the invitations, so nothing was sent. Check your internet connection, then try again.",
  RESULTS_LABEL: 'What happened to each address',
  RESULT_WAITING: 'Waiting',
  RESULT_SENDING: 'Sending…',
  RESULT_SENT: 'Sent',
  RESULT_FAILED: 'Not sent',
  RESULT_SKIPPED: 'Skipped',
  SKIPPED_ALREADY_INVITED: 'Already invited this year, and not used yet. To email it again, use Send again in the list below.',
  SKIPPED_REGISTERED: 'Already on the guest list.',
  SKIPPED_REMOVED: 'Removed from the guest list. To let them back in, use Bring back on their page under Users.',
  SKIPPED_INVALID: "The database won't take this address. Check it for typos.",
  SKIPPED_REPEAT: 'Listed more than once, so invited once.',
  skippedUnknown: (outcome) => `The database answered "${outcome}", which this page doesn't know. Reload the page and check the list.`,
  HAS_LOGIN:
    "They already have a login here, so Supabase won't email them an invitation. The invitation is in place: ask them to sign in again with this address.",
  RETRY: 'Retry',
  emailSummary: ({ sent, skipped, failed, waiting }) =>
    waiting > 0 ? `Sending invitations: ${sent + failed} of ${sent + failed + waiting} done…` : `${sent} sent, ${skipped} skipped, ${failed} failed.`,
  SEND_AGAIN: 'Send again',
  SENT_AGAIN: 'Sent.',

  LIST_HEADING: "This year's invitations",
  LOADING: 'Loading…',
  LIST_EMPTY: 'No invitations yet this year.',
  LIST_FAILED: "Couldn't load the invitations. Check your internet connection, then try again.",
  ANYONE_WITH_LINK: 'Anyone with the link',
  NO_DATE: '—',
  ACTIONS: 'Actions',
  REVOKE: 'Revoke',
  REVOKING: 'Revoking…',
  CONFIRM_REVOKE_LINK: 'Revoke this link? Nobody else will be able to join with it. People who already joined keep their accounts.',
  confirmRevokeEmail: (email) => `Revoke the invitation to ${email}? They won't be able to join with it.`,
  REVOKED: "Revoked. It can't be used to join any more.",
  REVOKE_USED_UP: "That invitation was used up before it could be revoked, so there's nothing to revoke. The list has been refreshed.",
  REVOKE_FAILED: "Couldn't revoke the invitation. Check your internet connection, then try again.",

  NON_RESPONDERS_HEADING: 'Non-responders',
  NON_RESPONDERS_HINT: "Guests who haven't said whether they're coming.",
  NON_RESPONDERS_EMPTY: 'Everyone has answered.',
  NON_RESPONDERS_FAILED: "Couldn't load the guest list. Check your internet connection, then try again.",
  NOT_REGISTERED: "Signed in, but hasn't sent the registration form yet",
  nonResponderCount: (count) => (count === 1 ? "1 guest hasn't answered yet." : `${count} guests haven't answered yet.`),

  TRY_AGAIN: 'Try again',
});

/** What each type and status reads as. Maps, so a value like "constructor" finds nothing inherited. */
const TYPE_LABEL = new Map([
  [INVITATION_TYPE.LINK, 'Link'],
  [INVITATION_TYPE.EMAIL, 'Email'],
]);
const STATUS_LABEL = new Map([
  [INVITATION_STATUS.PENDING, 'Pending'],
  [INVITATION_STATUS.ACCEPTED, 'Accepted'],
  [INVITATION_STATUS.REVOKED, 'Revoked'],
]);

/** Each result's state, as its line starts. A Map, like the labels above. */
const RESULT_LABEL = new Map([
  [RESULT_STATE.WAITING, INVITATIONS_TEXT.RESULT_WAITING],
  [RESULT_STATE.SENDING, INVITATIONS_TEXT.RESULT_SENDING],
  [RESULT_STATE.SENT, INVITATIONS_TEXT.RESULT_SENT],
  [RESULT_STATE.FAILED, INVITATIONS_TEXT.RESULT_FAILED],
  [RESULT_STATE.SKIPPED, INVITATIONS_TEXT.RESULT_SKIPPED],
]);

/** Why the database skipped an address. An outcome not here is shown as it is (INVITATIONS_TEXT.skippedUnknown). */
const SKIP_REASON = new Map([
  [EMAIL_OUTCOME.ALREADY_INVITED, INVITATIONS_TEXT.SKIPPED_ALREADY_INVITED],
  [EMAIL_OUTCOME.REGISTERED, INVITATIONS_TEXT.SKIPPED_REGISTERED],
  [EMAIL_OUTCOME.REMOVED, INVITATIONS_TEXT.SKIPPED_REMOVED],
  [EMAIL_OUTCOME.INVALID, INVITATIONS_TEXT.SKIPPED_INVALID],
]);

/** Outcomes whose row carries an invitation, which then goes into the list. */
const OUTCOMES_WITH_INVITATION = new Set([EMAIL_OUTCOME.CREATED, EMAIL_OUTCOME.ALREADY_INVITED]);

/** Which count in summarizeResults() each state adds to. Waiting and sending are both "still to go". */
const SUMMARY_COUNT = new Map([
  [RESULT_STATE.SENT, 'sent'],
  [RESULT_STATE.SKIPPED, 'skipped'],
  [RESULT_STATE.FAILED, 'failed'],
  [RESULT_STATE.WAITING, 'waiting'],
  [RESULT_STATE.SENDING, 'waiting'],
]);

/** The list's order: what the admin can still act on first. A status not here goes last. */
const STATUS_ORDER = [INVITATION_STATUS.PENDING, INVITATION_STATUS.ACCEPTED, INVITATION_STATUS.REVOKED];

/** The list's columns, in order. `label` is the heading, and each cell's data-label (its heading on a phone). */
const COLUMN = Object.freeze({
  TYPE: 'Type',
  SENT_TO: 'Sent to',
  STATUS: 'Status',
  CREATED: 'Created',
  ACCEPTED: 'Accepted',
  USES: 'Uses',
});

/** Names people sort by, as people expect: "bea" between "Al" and "Cy". */
const NAME_ORDER = new Intl.Collator('en-US', { sensitivity: 'base', numeric: true });

/** data-tone values on a feedback line: styles.css colours its bar by them. */
const TONE = Object.freeze({ SUCCESS: 'success', ERROR: 'error', INFO: 'info' });

/** data-state on a list while it loads, for styling and for the tests. */
const LOADING_STATE = 'loading';

/** ids inside the panel. Only one admin panel is ever showing. */
const ID = Object.freeze({
  LINK_HEADING: 'invitations-link-heading',
  MAX_USES: 'invitations-max-uses',
  MAX_USES_HINT: 'invitations-max-uses-hint',
  MAX_USES_ERROR: 'invitations-max-uses-error',
  EMAIL_HEADING: 'invitations-email-heading',
  EMAILS: 'invitations-emails',
  EMAILS_HINT: 'invitations-emails-hint',
  EMAILS_ERROR: 'invitations-emails-error',
  LIST_HEADING: 'invitations-list-heading',
  NON_RESPONDERS_HEADING: 'invitations-non-responders-heading',
});

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The link a guest gets: the site's address plus ?invite=<token>.
 *
 * ISSUE-021 calls the first argument "origin". It's the whole base address,
 * origin and path, so the link also works where the site lives under a path
 * (/public/ locally).
 *
 * @param {string} siteUrl  app.js's baseUrl (auth.js's siteBaseUrl()). Any query or fragment is dropped.
 * @param {string} token  invitations.token: 64 lowercase hex characters.
 * @returns {string}
 * @throws {TypeError} If the token isn't one the database could have made, or siteUrl isn't an
 *   absolute URL. Either is a bug, and a link that can't work must never be handed out.
 */
export function buildInviteUrl(siteUrl, token) {
  if (!isInviteToken(token)) {
    throw new TypeError(`Not an invite token: ${JSON.stringify(token)}`);
  }
  return buildRedirectUrl(siteUrl, token);
}

/**
 * @param {{type: string}} invitation
 * @returns {string}  "Link" or "Email"; a type the panel doesn't know, as it is.
 */
export function invitationTypeLabel(invitation) {
  return TYPE_LABEL.get(invitation.type) ?? String(invitation.type);
}

/**
 * "Pending", "Accepted" or "Revoked". A link with uses left is still
 * pending; the Uses column says how many are left.
 *
 * @param {{status: string}} invitation
 * @returns {string}  A status the panel doesn't know is shown as it is, never hidden.
 */
export function invitationStatusLabel(invitation) {
  return STATUS_LABEL.get(invitation.status) ?? String(invitation.status);
}

/**
 * The list's order: pending, then accepted, then revoked (anything else
 * last), newest first within each, ties broken by id. Timestamps are
 * compared as PostgREST sends them, which sorts as text in time order.
 *
 * @param {object[]} invitations  Rows with INVITATION_COLUMNS.
 * @returns {object[]}  A new array; the input is left alone.
 */
export function sortInvitations(invitations) {
  const rank = (status) => {
    const index = STATUS_ORDER.indexOf(status);
    return index === -1 ? STATUS_ORDER.length : index;
  };
  const descending = (a, b) => (a < b ? 1 : a > b ? -1 : 0);
  return [...invitations].sort(
    (a, b) => rank(a.status) - rank(b.status) || descending(a.created_at, b.created_at) || descending(a.id, b.id)
  );
}

/**
 * Checks "How many people can join with it?".
 *
 * @param {*} value  What was typed (a number input's value is a string).
 * @returns {{ok: true, value: number} | {ok: false, error: string}}
 */
export function validateMaxUses(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const number = WHOLE_NUMBER_PATTERN.test(text) ? Number(text) : NaN;
  if (!Number.isInteger(number) || number < 1 || number > MAX_LINK_USES) {
    return { ok: false, error: INVITATIONS_TEXT.MAX_USES_INVALID };
  }
  return { ok: true, value: number };
}

/**
 * The guests who haven't said whether they're coming: active, with an RSVP
 * still exactly "no_response". Deactivated guests never count. Someone who
 * signed in but hasn't sent the registration form does (see NON-RESPONDERS
 * in the header). ISSUE-027 uses this for the RSVP follow-up's recipients.
 *
 * @param {object[]} users  Rows from admin_list_users(), with at least is_active and rsvp.
 * @returns {object[]}  A new array, sorted by name (then id); the input is left alone.
 */
export function selectNonResponders(users) {
  return users
    .filter((user) => user.is_active === true && user.rsvp === RSVP_NO_RESPONSE)
    .sort((a, b) => NAME_ORDER.compare(a.name ?? '', b.name ?? '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Whether a guest's owner has sent the registration form. Only an explicit null means no (ADR-031). */
function hasSentRegistration(user) {
  return user.registered_at !== null;
}

/**
 * Reads the addresses the admin typed or pasted into the email box.
 *
 * Splits on white space, commas and semicolons; drops empty pieces. Each
 * address is lowercased (claim_membership and the database compare
 * addresses ignoring case anyway), and only its first appearance counts.
 * An entry is an address if the sign-in form would take it (auth.js's
 * validateEmail: something@something.something, at most 254 characters)
 * and has none of the debris a pasted name or mailto: link leaves behind.
 *
 * @param {*} text  What's in the box.
 * @returns {{emails: string[], invalid: string[], duplicates: string[]}}
 *   emails: each address once, lowercased, in the order typed.
 *   invalid: entries that aren't addresses, as typed, each once.
 *   duplicates: one entry per repeat of an address (lowercased), to report as skipped.
 */
export function parseEmailList(text) {
  const emails = [];
  const invalid = [];
  const duplicates = [];
  const seen = new Set();
  const pieces = typeof text === 'string' ? text.split(EMAIL_SEPARATORS) : [];
  for (const piece of pieces) {
    if (piece === '') {
      continue; // Separators at the start or end leave an empty piece.
    }
    if (!isInvitableAddress(piece)) {
      if (!invalid.includes(piece)) {
        invalid.push(piece);
      }
      continue;
    }
    const email = piece.toLowerCase();
    if (seen.has(email)) {
      duplicates.push(email);
    } else {
      seen.add(email);
      emails.push(email);
    }
  }
  return { emails, invalid, duplicates };
}

/** Whether one piece of the box is an address worth sending to (see parseEmailList). */
function isInvitableAddress(entry) {
  return validateEmail(entry).ok && !PASTE_DEBRIS_PATTERN.test(entry);
}

/**
 * The email form's check: something to send, nothing that isn't an address,
 * and no more than MAX_EMAILS_PER_BATCH at once (repeats don't count).
 *
 * @param {*} text  What's in the box.
 * @returns {{ok: true, emails: string[], duplicates: string[]} | {ok: false, error: string}}
 */
export function validateEmailList(text) {
  const { emails, invalid, duplicates } = parseEmailList(text);
  if (invalid.length > 0) {
    return { ok: false, error: INVITATIONS_TEXT.emailsInvalid(invalid) };
  }
  if (emails.length === 0) {
    return { ok: false, error: INVITATIONS_TEXT.EMAILS_EMPTY };
  }
  if (emails.length > MAX_EMAILS_PER_BATCH) {
    return { ok: false, error: INVITATIONS_TEXT.emailsTooMany(emails.length) };
  }
  return { ok: true, emails, duplicates };
}

/**
 * One result per address from create_email_invitations()'s answer, in its
 * order, then one per repeat the admin typed. A new invitation starts
 * waiting to be emailed; everything else is skipped, with the reason.
 *
 * @param {object[]} rows  The database's answer: outcome, email and INVITATION_COLUMNS.
 * @param {string[]} duplicates  From validateEmailList().
 * @returns {Array<{email: string, state: string, message: string, invitation: object|null, retry: boolean}>}
 *   invitation: the row with just INVITATION_COLUMNS, for a new invitation or one already pending.
 *   retry: whether Retry is offered (only ever after a failed send).
 */
export function planEmailResults(rows, duplicates) {
  const fromDatabase = rows.map((row) => {
    const invitation = OUTCOMES_WITH_INVITATION.has(row.outcome) ? pickInvitationColumns(row) : null;
    if (row.outcome === EMAIL_OUTCOME.CREATED) {
      return { email: row.email, state: RESULT_STATE.WAITING, message: '', invitation, retry: false };
    }
    const message = SKIP_REASON.get(row.outcome) ?? INVITATIONS_TEXT.skippedUnknown(row.outcome);
    return { email: row.email, state: RESULT_STATE.SKIPPED, message, invitation, retry: false };
  });
  const repeats = duplicates.map((email) => ({
    email,
    state: RESULT_STATE.SKIPPED,
    message: INVITATIONS_TEXT.SKIPPED_REPEAT,
    invitation: null,
    retry: false,
  }));
  return [...fromDatabase, ...repeats];
}

/** An invitation row with just the list's columns, in their order (the database's answer adds `outcome`). */
function pickInvitationColumns(row) {
  return Object.fromEntries(INVITATION_KEYS.map((key) => [key, row[key]]));
}

/**
 * The numbers the summary line shows.
 *
 * @param {Array<{state: string}>} results
 * @returns {{sent: number, skipped: number, failed: number, waiting: number}}  waiting includes sending.
 */
export function summarizeResults(results) {
  const counts = { sent: 0, skipped: 0, failed: 0, waiting: 0 };
  for (const { state } of results) {
    counts[SUMMARY_COUNT.get(state)] += 1;
  }
  return counts;
}

/* ------------------------------------------------------------------------- */
/* Copying                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Copies text to the clipboard, or, when that can't be done, shows it
 * selected in `field` for the admin to copy with Ctrl+C.
 *
 * @param {string} text
 * @param {object} options
 * @param {{writeText: (text: string) => Promise<void>}|null|undefined} options.clipboard  navigator.clipboard, or null for none.
 * @param {HTMLInputElement} options.field  A read-only text field on the page, shown if needed.
 * @returns {Promise<'copied'|'selected'>}  COPY_RESULT. Never rejects.
 */
export async function copyText(text, { clipboard, field }) {
  if (typeof clipboard?.writeText === 'function') {
    try {
      await clipboard.writeText(text);
      return COPY_RESULT.COPIED;
    } catch (error) {
      // Expected now and then (see COPYING in the header), so a warning, and the fallback.
      console.warn('Admin invitations: the clipboard refused, so the link is selected for copying instead.', error);
    }
  }
  field.value = text;
  field.hidden = false;
  field.focus();
  field.select();
  // Selecting scrolls to the end, the token; show the start, the site's address, which is what can be checked by eye.
  field.scrollLeft = 0;
  return COPY_RESULT.SELECTED;
}

/* ------------------------------------------------------------------------- */
/* The database                                                              */
/* ------------------------------------------------------------------------- */

/**
 * This year's invitations, in no particular order (sortInvitations orders them).
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @returns {Promise<object[]>}  Rows with INVITATION_COLUMNS.
 * @throws The PostgREST error as it came, from the year or the list.
 */
export async function loadInvitations(client) {
  const { data: year, error: yearError } = await client.rpc(CURRENT_YEAR_RPC);
  if (yearError) {
    throw yearError;
  }
  const { data, error } = await client
    .from(INVITATIONS_TABLE)
    .select(INVITATION_COLUMNS)
    .eq('event_year', year)
    .order('created_at', { ascending: false });
  if (error) {
    throw error;
  }
  return data ?? [];
}

/**
 * Makes a link invitation. Only the type and the number of uses are sent:
 * the database makes the token and fills in the rest.
 *
 * @param {object} client
 * @param {number} maxUses  From validateMaxUses().
 * @returns {Promise<object>}  The new row, with INVITATION_COLUMNS.
 * @throws The PostgREST error as it came.
 */
export async function createLinkInvitation(client, maxUses) {
  const { data, error } = await client
    .from(INVITATIONS_TABLE)
    .insert({ type: INVITATION_TYPE.LINK, max_uses: maxUses })
    .select(INVITATION_COLUMNS)
    .single();
  if (error) {
    throw error;
  }
  return data;
}

/**
 * Revokes one invitation. Only the status is sent: the database sets
 * revoked_at, and refuses a used-up invitation with code 55000.
 *
 * @param {object} client
 * @param {string} invitationId
 * @returns {Promise<object>}  The updated row, with INVITATION_COLUMNS.
 * @throws The PostgREST error as it came, or an Error if no row came back
 *   (Row Level Security turns a refused update into one that matches nothing).
 */
export async function revokeInvitation(client, invitationId) {
  const { data, error } = await client
    .from(INVITATIONS_TABLE)
    .update({ status: INVITATION_STATUS.REVOKED })
    .eq('id', invitationId)
    .select(INVITATION_COLUMNS)
    .maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    throw new Error(`Admin invitations: revoking invitation ${invitationId} changed no row.`);
  }
  return data;
}

/**
 * Every guest, deactivated ones included, with GUEST_COLUMNS. Only the admin
 * may call admin_list_users(); anyone else gets 42501.
 *
 * @param {object} client
 * @returns {Promise<object[]>}
 * @throws The PostgREST error as it came.
 */
export async function loadGuests(client) {
  const { data, error } = await client.rpc(LIST_USERS_RPC).select(GUEST_COLUMNS);
  if (error) {
    throw error;
  }
  return data ?? [];
}

/**
 * Creates the email invitations that are needed (008_email_invitations.sql).
 * Sends nothing: see sendEmailInvitation().
 *
 * @param {object} client
 * @param {string[]} emails  From validateEmailList(): each once, lowercased.
 * @returns {Promise<object[]>}  One row per address, in order: outcome (EMAIL_OUTCOME), email,
 *   and the invitation's INVITATION_COLUMNS (null unless created or already invited).
 * @throws The PostgREST error as it came (42501 for anyone but an active admin).
 */
export async function createEmailInvitations(client, emails) {
  const { data, error } = await client.rpc(CREATE_EMAIL_INVITATIONS_RPC, { emails }).select(EMAIL_RESULT_COLUMNS);
  if (error) {
    throw error;
  }
  return data ?? [];
}

/**
 * Emails one invitation its link, through the invite-user Edge Function
 * (email.js). Not async, so a bad token throws at once and nothing is sent.
 *
 * @param {object} client
 * @param {string} siteUrl  app.js's baseUrl.
 * @param {{email: string, token: string}} invitation  An email invitation row.
 * @returns {Promise<{ok: true} | {ok: false, message: string}>}  sendInvitation()'s answer. Never rejects.
 * @throws {TypeError} If the token isn't one the database could have made (buildInviteUrl): a bug.
 */
export function sendEmailInvitation(client, siteUrl, invitation) {
  const redirectTo = buildInviteUrl(siteUrl, invitation.token);
  return sendInvitation(client, { email: invitation.email, redirectTo });
}

/**
 * Sends one invitation and says what that means for its result: sent; not
 * sent, with email.js's reason and Retry; or, for someone who already has a
 * login, not sent with the explanation and no Retry (it would fail the same
 * way, and the invitation lets them in when they sign in anyway).
 *
 * @returns {Promise<{state: string, message: string, retry: boolean}>}  Never rejects.
 */
async function deliver(client, siteUrl, invitation) {
  try {
    const answer = await sendEmailInvitation(client, siteUrl, invitation);
    if (answer.ok) {
      return { state: RESULT_STATE.SENT, message: '', retry: false };
    }
    // email.js's advice for this one (the RSVP follow-up) is for guests already on the list, who are never sent one here.
    if (answer.message === INVITE_MESSAGE.ALREADY_REGISTERED) {
      return { state: RESULT_STATE.FAILED, message: INVITATIONS_TEXT.HAS_LOGIN, retry: false };
    }
    return { state: RESULT_STATE.FAILED, message: answer.message, retry: true };
  } catch (error) {
    // Only a bug gets here: sendInvitation never rejects, so it's buildInviteUrl refusing a token.
    console.error("Admin invitations: couldn't email the invitation.", error);
    return { state: RESULT_STATE.FAILED, message: INVITE_MESSAGE.GENERIC, retry: false };
  }
}

/* ------------------------------------------------------------------------- */
/* The panel                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The Invitations panel. admin.js supplies the card and its "Invitations"
 * heading; the sections here use <h3>.
 *
 * @param {object} context  admin.js's panel context: app.js's view context plus subpath.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client, signed in as the admin.
 * @param {string} [context.baseUrl]  The site's address (app.js). Defaults to this page's.
 * @param {(callback: () => void) => void} [context.onLeave]
 * @param {object} [options]  Tests pass fakes.
 * @param {object|null} [options.clipboard]  Default navigator.clipboard; null means none.
 * @param {(message: string) => boolean} [options.confirm]  Default window.confirm.
 * @param {() => Date} [options.now]  The time "5 minutes ago" is counted from.
 * @returns {HTMLElement}
 */
export function renderInvitationsPanel(
  context,
  { clipboard = globalThis.navigator?.clipboard ?? null, confirm = (message) => globalThis.confirm(message), now = () => new Date() } = {}
) {
  const { doc, client, onLeave } = context;
  // app.js always passes baseUrl; the fallback is for a panel drawn on its own.
  const siteUrl = context.baseUrl ?? siteBaseUrl(doc.location.href);
  let active = true;
  onLeave?.(() => {
    active = false;
  });
  const isActive = () => active;
  const shared = { doc, client, siteUrl, clipboard, isActive };

  const list = createInvitationList({ ...shared, confirm, now });
  const linkSection = createLinkSection({ ...shared, onCreated: (row) => list.add([row]) });
  const emailSection = createEmailSection({ ...shared, addInvitations: list.add });
  const nonResponders = createNonResponders(shared);

  list.load();
  nonResponders.load();
  return create(doc, 'div', { class: 'invitations' }, linkSection, emailSection, list.element, nonResponders.element);
}

/** One section of the panel, named by its heading. */
function section(doc, { className, headingId, heading }, ...content) {
  return create(
    doc,
    'section',
    { class: `invitations-section ${className}`, 'aria-labelledby': headingId },
    create(doc, 'h3', { id: headingId }, heading),
    ...content
  );
}

/** A feedback line: kept on the page while empty, so screen readers are already listening when it speaks. */
function feedbackLine(doc, className = '') {
  const line = create(doc, 'p', { class: `login-feedback ${className}`.trim(), role: 'status', tabindex: '-1' });
  const set = (text = '', tone = null) => {
    line.textContent = text;
    if (tone) {
      line.dataset.tone = tone;
    } else {
      delete line.dataset.tone;
    }
  };
  return { line, set };
}

/** "Loading…", marked so styles and tests can tell a list is on its way. */
function loadingLine(doc) {
  return create(doc, 'p', { class: 'invitations-status', role: 'status', 'data-state': LOADING_STATE }, INVITATIONS_TEXT.LOADING);
}

/** A list that couldn't load, with Try again. role="alert": announced as it appears. */
function loadFailed(doc, message, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, INVITATIONS_TEXT.TRY_AGAIN);
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'invitations-load-error', role: 'alert' }, create(doc, 'p', {}, message), button);
}

/** A moment as "2 days ago", with the full date and time on hover. */
function timeElement(doc, timestamp, now) {
  return create(doc, 'time', { datetime: timestamp, title: formatFullTimestamp(timestamp) }, formatRelativeTime(timestamp, now()));
}

/**
 * Copy link, with a read-only field for the select-text fallback (shown
 * from the start when `showField`), and a line saying what happened.
 */
function createCopyControl(doc, { clipboard, showField }) {
  let url = '';
  const field = create(doc, 'input', {
    type: 'text',
    class: 'login-input invitations-url',
    readonly: true,
    spellcheck: 'false',
    'aria-label': INVITATIONS_TEXT.LINK_FIELD_LABEL,
    hidden: !showField,
  });
  const button = create(doc, 'button', { type: 'button', class: 'login-submit invitations-copy' }, INVITATIONS_TEXT.COPY);
  const status = create(doc, 'p', { class: 'invitations-copy-status', role: 'status' });
  button.addEventListener('click', async () => {
    const result = await copyText(url, { clipboard, field });
    status.textContent = result === COPY_RESULT.COPIED ? INVITATIONS_TEXT.COPIED : INVITATIONS_TEXT.SELECTED;
  });
  return {
    element: create(doc, 'div', { class: 'invitations-copy-control' }, field, button, status),
    field,
    setUrl(next) {
      url = next;
      field.value = next;
      status.textContent = '';
    },
  };
}

/* The invite link ----------------------------------------------------------- */

/**
 * "Invite link": the form, and the new link once it's made. A new link is
 * copied straight away; if the clipboard refuses (Safari does, after the
 * request), it's selected instead.
 */
function createLinkSection({ doc, client, siteUrl, clipboard, isActive, onCreated }) {
  const input = create(doc, 'input', {
    id: ID.MAX_USES,
    class: 'login-input invitations-max-uses',
    type: 'number',
    name: 'max_uses',
    inputmode: 'numeric',
    min: 1,
    max: MAX_LINK_USES,
    step: 1,
    value: 1,
    required: true,
    'aria-describedby': ID.MAX_USES_HINT,
  });
  const error = fieldError(doc, ID.MAX_USES_ERROR);
  const submit = create(doc, 'button', { type: 'submit', class: 'login-submit' }, INVITATIONS_TEXT.CREATE);
  const feedback = feedbackLine(doc);
  const copier = createCopyControl(doc, { clipboard, showField: true });
  const newLink = create(
    doc,
    'div',
    { class: 'invitations-new-link', hidden: true },
    create(doc, 'p', { class: 'login-label' }, INVITATIONS_TEXT.NEW_LINK_LABEL),
    copier.element
  );
  const fields = [{ key: 'max_uses', error, described: input, hintId: ID.MAX_USES_HINT, invalid: [input], focus: input }];

  const setBusy = (busy) => {
    submit.disabled = busy;
    submit.textContent = busy ? INVITATIONS_TEXT.CREATING : INVITATIONS_TEXT.CREATE;
    if (busy) {
      submit.setAttribute('aria-busy', 'true');
    } else {
      submit.removeAttribute('aria-busy');
    }
  };

  // novalidate: the form checks itself, the same in every browser (as registration's does).
  const form = create(
    doc,
    'form',
    { class: 'registration-form invitations-link-form', novalidate: true },
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.MAX_USES }, INVITATIONS_TEXT.MAX_USES_LABEL),
      input,
      create(doc, 'p', { id: ID.MAX_USES_HINT, class: 'login-hint' }, INVITATIONS_TEXT.MAX_USES_HINT),
      error
    ),
    submit,
    feedback.line
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (submit.disabled) {
      return; // Already creating one.
    }
    const checked = validateMaxUses(input.value);
    feedback.set();
    showFieldErrors(fields, checked.ok ? {} : { max_uses: checked.error });
    if (!checked.ok) {
      return;
    }

    setBusy(true);
    let row;
    let url;
    try {
      row = await createLinkInvitation(client, checked.value);
      // Can't throw for a row the database made (its CHECK is the same rule), but it's checked anyway.
      url = buildInviteUrl(siteUrl, row.token);
    } catch (failure) {
      if (!isActive()) {
        return;
      }
      console.error("Admin invitations: couldn't create the invite link.", failure);
      setBusy(false);
      feedback.set(INVITATIONS_TEXT.CREATE_FAILED, TONE.ERROR);
      return;
    }
    if (!isActive()) {
      return;
    }
    setBusy(false);
    onCreated(row);
    copier.setUrl(url);
    newLink.hidden = false;
    const result = await copyText(url, { clipboard, field: copier.field });
    if (isActive()) {
      feedback.set(result === COPY_RESULT.COPIED ? INVITATIONS_TEXT.CREATED_AND_COPIED : INVITATIONS_TEXT.CREATED_SELECT, TONE.SUCCESS);
    }
  });

  return section(
    doc,
    { className: 'invitations-link', headingId: ID.LINK_HEADING, heading: INVITATIONS_TEXT.LINK_HEADING },
    create(doc, 'p', { class: 'login-hint' }, INVITATIONS_TEXT.LINK_HINT),
    form,
    newLink
  );
}

/* Email invitations (ISSUE-023) ------------------------------------------- */

/**
 * "Email invitations": the box, Send invitations, and a result for each
 * address (see EMAIL INVITATIONS in the header).
 *
 * @param {object} options
 * @param {(rows: object[]) => void} options.addInvitations  Puts invitation rows (INVITATION_COLUMNS) into the list.
 * @returns {HTMLElement}
 */
function createEmailSection({ doc, client, siteUrl, isActive, addInvitations }) {
  const input = create(doc, 'textarea', {
    id: ID.EMAILS,
    class: 'login-input invitations-emails',
    name: 'emails',
    rows: 4,
    // Addresses, not prose: no spelling marks, no capital first letter, and the @ key on phones.
    spellcheck: 'false',
    autocapitalize: 'off',
    autocomplete: 'off',
    inputmode: 'email',
    'aria-describedby': ID.EMAILS_HINT,
  });
  const error = fieldError(doc, ID.EMAILS_ERROR);
  const submit = create(doc, 'button', { type: 'submit', class: 'login-submit' }, INVITATIONS_TEXT.SEND);
  const feedback = feedbackLine(doc);
  const summary = create(doc, 'p', { class: 'invitations-results-summary', role: 'status' });
  const list = create(doc, 'ul', { class: 'invitations-results', 'aria-label': INVITATIONS_TEXT.RESULTS_LABEL });
  const resultsBox = create(doc, 'div', { class: 'invitations-email-results', hidden: true }, summary, list);
  const fields = [{ key: 'emails', error, described: input, hintId: ID.EMAILS_HINT, invalid: [input], focus: input }];

  // The batch on show, and each result's line. Results from an earlier batch
  // (a Retry still going when a new batch starts) are no longer drawn.
  let results = [];
  const lines = new Map();

  const setBusy = (busy) => {
    submit.disabled = busy;
    submit.textContent = busy ? INVITATIONS_TEXT.SENDING : INVITATIONS_TEXT.SEND;
    if (busy) {
      submit.setAttribute('aria-busy', 'true');
    } else {
      submit.removeAttribute('aria-busy');
    }
  };

  const showSummary = () => {
    summary.textContent = INVITATIONS_TEXT.emailSummary(summarizeResults(results));
  };

  const showBatch = (batch) => {
    results = batch;
    lines.clear();
    list.replaceChildren(
      ...batch.map((result) => {
        const line = renderResult(doc, result, () => retry(result));
        lines.set(result, line);
        return line;
      })
    );
    resultsBox.hidden = false;
    showSummary();
  };

  /** Redraws one result's line and the summary, unless the admin has left or a new batch replaced it. */
  const redraw = (result) => {
    if (!isActive() || !lines.has(result)) {
      return;
    }
    const line = renderResult(doc, result, () => retry(result));
    lines.get(result).replaceWith(line);
    lines.set(result, line);
    showSummary();
  };

  const sendOne = async (result) => {
    Object.assign(result, { state: RESULT_STATE.SENDING, message: '', retry: false });
    redraw(result);
    Object.assign(result, await deliver(client, siteUrl, result.invitation));
    redraw(result);
  };

  async function retry(result) {
    // Only a failed send that another try could fix. Anything else (already sending again after a double
    // press, or sent) is ignored; this is the one guard, whatever happens to the buttons.
    if (result.state !== RESULT_STATE.FAILED || !result.retry) {
      return;
    }
    await sendOne(result);
  }

  // novalidate: the form checks itself, the same in every browser (as the link form does).
  const form = create(
    doc,
    'form',
    { class: 'registration-form invitations-email-form', novalidate: true },
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.EMAILS }, INVITATIONS_TEXT.EMAILS_LABEL),
      input,
      create(doc, 'p', { id: ID.EMAILS_HINT, class: 'login-hint' }, INVITATIONS_TEXT.EMAILS_HINT),
      error
    ),
    submit,
    feedback.line
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (submit.disabled) {
      return; // A batch is already on its way.
    }
    const checked = validateEmailList(input.value);
    feedback.set();
    showFieldErrors(fields, checked.ok ? {} : { emails: checked.error });
    if (!checked.ok) {
      return;
    }

    setBusy(true);
    let rows;
    try {
      rows = await createEmailInvitations(client, checked.emails);
    } catch (failure) {
      if (!isActive()) {
        return;
      }
      console.error("Admin invitations: couldn't create the email invitations.", failure);
      setBusy(false);
      // Nothing was created, so what was typed stays, ready to send again.
      feedback.set(INVITATIONS_TEXT.CREATE_EMAILS_FAILED, TONE.ERROR);
      return;
    }

    const batch = planEmailResults(rows, checked.duplicates);
    if (isActive()) {
      // The addresses now live in the results, and sending the same box again would only skip them all.
      input.value = '';
      addInvitations(batch.map((result) => result.invitation).filter(Boolean));
      showBatch(batch);
    }
    // One at a time, in order: a steady pace for Supabase's email limits, and results that fill in from the top.
    // This goes on after the admin leaves (see EMAIL INVITATIONS in the header); redraw() then draws nothing.
    for (const result of batch) {
      if (result.state === RESULT_STATE.WAITING) {
        await sendOne(result);
      }
    }
    if (isActive()) {
      setBusy(false);
    }
  });

  return section(
    doc,
    { className: 'invitations-email', headingId: ID.EMAIL_HEADING, heading: INVITATIONS_TEXT.EMAIL_HEADING },
    create(doc, 'p', { class: 'login-hint' }, INVITATIONS_TEXT.EMAIL_HINT),
    form,
    resultsBox
  );
}

/** One address's result: the address, what happened, and Retry after a failed send that another try could fix. */
function renderResult(doc, result, onRetry) {
  let retryButton = '';
  if (result.state === RESULT_STATE.FAILED && result.retry) {
    retryButton = create(doc, 'button', { type: 'button', class: 'login-submit invitations-retry' }, INVITATIONS_TEXT.RETRY);
    // No need to disable it: Retry redraws this line at once, without the button, and retry() ignores a second press.
    retryButton.addEventListener('click', () => {
      onRetry();
    });
  }
  return create(
    doc,
    'li',
    { class: 'invitations-result', 'data-state': result.state },
    create(doc, 'span', { class: 'invitations-result-email' }, result.email ?? ''),
    create(
      doc,
      'span',
      { class: 'invitations-result-status' },
      create(doc, 'strong', {}, RESULT_LABEL.get(result.state) ?? String(result.state)),
      result.message ? `: ${result.message}` : ''
    ),
    retryButton
  );
}

/* This year's invitations ------------------------------------------------- */

/**
 * The list. Keeps the rows it last loaded, so a new or revoked invitation
 * updates it without a reload.
 *
 * @returns {{element: HTMLElement, load: () => Promise<void>, add: (rows: object[]) => void}}
 */
function createInvitationList({ doc, client, siteUrl, clipboard, confirm, now, isActive }) {
  let invitations = [];
  const feedback = feedbackLine(doc, 'invitations-feedback');
  const body = create(doc, 'div', { class: 'invitations-list-body' });

  const show = () => {
    body.replaceChildren(
      invitations.length === 0
        ? create(doc, 'p', { class: 'invitations-status' }, INVITATIONS_TEXT.LIST_EMPTY)
        : renderTable(doc, sortInvitations(invitations), { siteUrl, clipboard, now, isActive, onRevoke: revoke, onResend: resend })
    );
  };

  /** Send again: emails a pending email invitation its link once more (see EMAIL INVITATIONS in the header). */
  const resend = (invitation) => deliver(client, siteUrl, invitation);

  const load = async () => {
    body.replaceChildren(loadingLine(doc));
    try {
      const rows = await loadInvitations(client);
      if (!isActive()) {
        return;
      }
      invitations = rows;
      show();
    } catch (error) {
      if (!isActive()) {
        return;
      }
      console.error("Admin invitations: couldn't load the invitations.", error);
      body.replaceChildren(loadFailed(doc, INVITATIONS_TEXT.LIST_FAILED, load));
    }
  };

  /** Puts rows into the list, replacing any with the same id. */
  const add = (rows) => {
    const incoming = new Map(rows.map((row) => [row.id, row]));
    invitations = [...invitations.filter((row) => !incoming.has(row.id)), ...incoming.values()];
    show();
  };

  async function revoke(invitation, button) {
    const question =
      invitation.type === INVITATION_TYPE.EMAIL ? INVITATIONS_TEXT.confirmRevokeEmail(invitation.email) : INVITATIONS_TEXT.CONFIRM_REVOKE_LINK;
    if (!confirm(question)) {
      return;
    }
    button.disabled = true;
    button.textContent = INVITATIONS_TEXT.REVOKING;
    feedback.set();
    let updated;
    try {
      updated = await revokeInvitation(client, invitation.id);
    } catch (error) {
      if (!isActive()) {
        return;
      }
      if (error?.code === USED_UP_CODE) {
        // Someone joined with it after the list loaded: not a fault, but the list is stale.
        console.warn('Admin invitations: the invitation was used up before it could be revoked.', error);
        feedback.set(INVITATIONS_TEXT.REVOKE_USED_UP, TONE.INFO);
        feedback.line.focus();
        await load();
        return;
      }
      console.error("Admin invitations: couldn't revoke the invitation.", error);
      button.disabled = false;
      button.textContent = INVITATIONS_TEXT.REVOKE;
      feedback.set(INVITATIONS_TEXT.REVOKE_FAILED, TONE.ERROR);
      return;
    }
    if (!isActive()) {
      return;
    }
    add([updated]);
    feedback.set(INVITATIONS_TEXT.REVOKED, TONE.SUCCESS);
    // The row was redrawn without its button, so focus would be lost: keep it next to the news.
    feedback.line.focus();
  }

  const element = section(
    doc,
    { className: 'invitations-list', headingId: ID.LIST_HEADING, heading: INVITATIONS_TEXT.LIST_HEADING },
    feedback.line,
    body
  );
  return { element, load, add };
}

/**
 * The invitations as a table. On a phone, styles.css turns each row into a
 * block with each cell's data-label as its heading. Changing a table's CSS
 * display makes some browsers stop treating it as a table, so each part
 * also says what it is (role="table", "row", "cell", …).
 */
function renderTable(doc, invitations, options) {
  const headings = [...Object.values(COLUMN), null].map((label) =>
    create(
      doc,
      'th',
      { scope: 'col', role: 'columnheader' },
      label ?? create(doc, 'span', { class: 'visually-hidden' }, INVITATIONS_TEXT.ACTIONS)
    )
  );
  return create(
    doc,
    'table',
    { class: 'invitations-table', role: 'table', 'aria-labelledby': ID.LIST_HEADING },
    create(doc, 'thead', { role: 'rowgroup' }, create(doc, 'tr', { role: 'row' }, ...headings)),
    create(doc, 'tbody', { role: 'rowgroup' }, ...invitations.map((invitation) => renderRow(doc, invitation, options)))
  );
}

/** One invitation. */
function renderRow(doc, invitation, { siteUrl, clipboard, now, isActive, onRevoke, onResend }) {
  const cell = (label, content, attributes = {}) => create(doc, 'td', { role: 'cell', 'data-label': label, ...attributes }, content);
  const isEmail = invitation.type === INVITATION_TYPE.EMAIL;
  // When it was revoked, on hover: the list has no column of its own for it.
  const revokedTitle =
    invitation.status === INVITATION_STATUS.REVOKED && invitation.revoked_at ? `Revoked ${formatFullTimestamp(invitation.revoked_at)}` : null;

  return create(
    doc,
    'tr',
    { role: 'row', 'data-invitation-id': invitation.id },
    // Short values stay on one line (styles.css); an email address may break anywhere, like everything in the card.
    cell(COLUMN.TYPE, invitationTypeLabel(invitation), { class: 'invitations-nowrap' }),
    cell(COLUMN.SENT_TO, isEmail ? invitation.email ?? '' : INVITATIONS_TEXT.ANYONE_WITH_LINK),
    cell(COLUMN.STATUS, invitationStatusLabel(invitation), { class: 'invitations-nowrap', title: revokedTitle }),
    cell(COLUMN.CREATED, timeElement(doc, invitation.created_at, now)),
    cell(COLUMN.ACCEPTED, invitation.accepted_at ? timeElement(doc, invitation.accepted_at, now) : INVITATIONS_TEXT.NO_DATE),
    cell(COLUMN.USES, `${invitation.use_count} of ${invitation.max_uses}`, { class: 'invitations-nowrap' }),
    // The cell stays a table cell; the div inside lays the buttons out (a flex <td> would leave the table).
    create(
      doc,
      'td',
      { role: 'cell', class: 'invitations-actions-cell' },
      create(
        doc,
        'div',
        { class: 'invitations-actions' },
        ...renderActions(doc, invitation, { siteUrl, clipboard, isActive, onRevoke, onResend })
      )
    )
  );
}

/** Copy link (pending links), Send again (pending email invitations) and Revoke (anything pending). */
function renderActions(doc, invitation, { siteUrl, clipboard, isActive, onRevoke, onResend }) {
  if (invitation.status !== INVITATION_STATUS.PENDING) {
    return [];
  }
  const actions = [];
  if (invitation.type === INVITATION_TYPE.LINK) {
    const copier = createCopyControl(doc, { clipboard, showField: false });
    copier.setUrl(buildInviteUrl(siteUrl, invitation.token));
    actions.push(copier.element);
  }
  if (invitation.type === INVITATION_TYPE.EMAIL) {
    actions.push(createSendAgainControl(doc, { isActive, send: () => onResend(invitation) }));
  }
  const revoke = create(doc, 'button', { type: 'button', class: 'login-submit invitations-revoke' }, INVITATIONS_TEXT.REVOKE);
  revoke.addEventListener('click', () => {
    onRevoke(invitation, revoke);
  });
  actions.push(revoke);
  return actions;
}

/**
 * Send again, and a line under the row's buttons saying how it went. No
 * question first: sending again loses nothing. The row isn't redrawn, so
 * the button stays where the admin's focus is.
 */
function createSendAgainControl(doc, { isActive, send }) {
  const button = create(doc, 'button', { type: 'button', class: 'login-submit invitations-send-again' }, INVITATIONS_TEXT.SEND_AGAIN);
  const status = create(doc, 'p', { class: 'invitations-send-status', role: 'status' });
  button.addEventListener('click', async () => {
    if (button.disabled) {
      return; // Already sending.
    }
    button.disabled = true;
    button.textContent = INVITATIONS_TEXT.SENDING;
    status.textContent = '';
    const outcome = await send();
    if (!isActive()) {
      return;
    }
    button.disabled = false;
    button.textContent = INVITATIONS_TEXT.SEND_AGAIN;
    status.textContent = outcome.state === RESULT_STATE.SENT ? INVITATIONS_TEXT.SENT_AGAIN : outcome.message;
  });
  return create(doc, 'div', { class: 'invitations-send-control' }, button, status);
}

/* Non-responders ------------------------------------------------------------ */

/**
 * "Non-responders": who hasn't answered, from admin_list_users().
 *
 * @returns {{element: HTMLElement, load: () => Promise<void>}}
 */
function createNonResponders({ doc, client, isActive }) {
  const body = create(doc, 'div', { class: 'invitations-non-responders-body' });

  const show = (people) => {
    if (people.length === 0) {
      body.replaceChildren(create(doc, 'p', { class: 'invitations-status' }, INVITATIONS_TEXT.NON_RESPONDERS_EMPTY));
      return;
    }
    body.replaceChildren(
      create(doc, 'p', { class: 'invitations-count' }, INVITATIONS_TEXT.nonResponderCount(people.length)),
      create(doc, 'ul', { class: 'invitations-people' }, ...people.map((person) => renderPerson(doc, person)))
    );
  };

  const load = async () => {
    body.replaceChildren(loadingLine(doc));
    try {
      const guests = await loadGuests(client);
      if (!isActive()) {
        return;
      }
      show(selectNonResponders(guests));
    } catch (error) {
      if (!isActive()) {
        return;
      }
      console.error("Admin invitations: couldn't load the guests for the non-responder list.", error);
      body.replaceChildren(loadFailed(doc, INVITATIONS_TEXT.NON_RESPONDERS_FAILED, load));
    }
  };

  const element = section(
    doc,
    { className: 'invitations-non-responders', headingId: ID.NON_RESPONDERS_HEADING, heading: INVITATIONS_TEXT.NON_RESPONDERS_HEADING },
    create(doc, 'p', { class: 'login-hint' }, INVITATIONS_TEXT.NON_RESPONDERS_HINT),
    body
  );
  return { element, load };
}

/** One non-responder: name, email, and a note if they haven't sent the registration form. */
function renderPerson(doc, person) {
  return create(
    doc,
    'li',
    { class: 'invitations-person' },
    create(doc, 'span', { class: 'invitations-person-name' }, person.name ?? ''),
    create(doc, 'span', { class: 'invitations-person-email' }, person.email ?? ''),
    hasSentRegistration(person) ? '' : create(doc, 'span', { class: 'invitations-person-note' }, INVITATIONS_TEXT.NOT_REGISTERED)
  );
}
