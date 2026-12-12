/**
 * admin-emails.js: the admin's Emails panel at #/admin/emails (ISSUE-027,
 * ADR-043; SPEC § Email Actions): the RSVP follow-up and the event reminder.
 *
 * FILE LAYOUT
 *   One file per admin panel (SPEC § Project Structure, ADR-041). admin.js
 *   is the admin page's shell (ADR-034) and imports this panel's render
 *   function into its ADMIN_PANELS entry.
 *
 * WHAT IT SHOWS
 *   A line saying how sending works, then one section per email:
 *     RSVP follow-up   Active guests whose RSVP is still "no response".
 *     Event reminder   Active guests who said they're coming.
 *   Each section shows how many people it goes to and who they are (name and
 *   address), then the subject and message, prefilled from a template and
 *   editable, and a button: "Email 3 guests". With nobody to send to, the
 *   button is disabled and the section says why.
 *
 * WHO GETS WHICH EMAIL (selectRecipients)
 *   The RSVP follow-up uses the Invitations panel's own rule,
 *   selectNonResponders() (admin-invitations.js, ADR-037), so the two panels
 *   can never disagree about who hasn't answered. That rule includes people
 *   who signed in but haven't sent the registration form (registered_at is
 *   null); they're marked in the list. The Boss may narrow it (ADR-037), and
 *   narrowing it there narrows it here too.
 *   The event reminder goes to active guests whose RSVP is "attending",
 *   sorted the same way. Removed (deactivated) guests never get either.
 *
 * SENDING (ISSUE-022, ADR-002, ADR-029)
 *   Nothing here sends email. Pressing the button:
 *     1. checks the subject and message aren't blank;
 *     2. builds the email with email.js's buildBulkEmail(): everyone in BCC.
 *        An address it can't use comes back as a RangeError naming it, which
 *        is shown, and nothing more happens;
 *     3. asks for confirmation (the browser's confirm(), as Revoke and Delete
 *        do), naming the email and how many guests it goes to;
 *     4. then either opens the mailto: link, which starts the admin's mail app
 *        with the email ready, or, when the link would be too long for the
 *        browser to hand over safely, shows the addresses, subject and message
 *        to copy and paste into a new email.
 *   The admin presses Send in the mail app; until then nothing has gone out.
 *   After a link opens, the link and copy-and-paste stay on offer, for when
 *   no mail app opened (for instance, mail read in Gmail in the browser).
 *
 * THE TEMPLATES (CONTENT_CHECKLIST § RSVP Follow-Up / § Event Reminder)
 *   EMAIL_TEMPLATES builds each subject and message from the year, the event
 *   date (current_event_year()'s event_settings row, as the Theme panel reads
 *   it), the site's address (app.js's baseUrl) and the location.
 *   - The data model has no location. The event's location is the landing
 *     page's (LANDING_COPY.location in landing.js, CONTENT_CHECKLIST § Copy —
 *     Landing Page), so delivering it there fills it in here too.
 *   - The RSVP follow-up is the Boss's wording (ISSUE-040, 2026-12-12).
 *   - The event reminder keeps one marked gap on purpose: its last-minute
 *     details, which the Boss writes each time it's sent (2026-12-12). So it
 *     still says `placeholder: true`. tests/js/test_040_content.js allows
 *     that one gap and no other.
 *   - A template with text still to write says `placeholder: true`, and that
 *     text reads "[Placeholder: …]" (README § Placeholder content). test_027
 *     checks the two always go together.
 *   - With no event date set yet, the date's place reads "[Placeholder: …]"
 *     too, and the panel says to set it in the Theme panel.
 *   - While the subject or message still has "[Placeholder: …]" in it, the
 *     panel says so beside the button and in the confirmation question.
 *   - This file is served to anyone who asks, like all of public/. Keep
 *     private details (a home address, a phone number) out of the templates:
 *     type them into the message before sending instead.
 *
 * SECURITY
 *   Only the admin reaches this panel, but that's convenience (admin.js).
 *   admin_list_users(), the only way to read guests' addresses, checks for
 *   the admin itself (ADR-015), and event_settings is members only (ADR-017).
 *   The panel writes nothing to the database. Names and addresses go in as
 *   text nodes, never as HTML (util.js's createElement).
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS entry for `emails` calls renderEmailsPanel() with
 *   app.js's view context (doc, client, baseUrl, onLeave, …). It reuses
 *   admin-invitations.js's loadGuests, selectNonResponders and copyText,
 *   admin-theme.js's loadThemeSettings, email.js's buildBulkEmail, and
 *   registration.js's field-error helpers; the form reuses the login panel's
 *   fields, hints, errors and buttons (styles.css).
 */

import { createElement as create, formatEventDate } from './util.js';
import { siteBaseUrl } from './auth.js';
import { fieldError, showFieldErrors } from './registration.js';
import { BULK_EMAIL, buildBulkEmail } from './email.js';
import { COPY_RESULT, INVITATIONS_TEXT, copyText, loadGuests, selectNonResponders } from './admin-invitations.js';
import { loadThemeSettings } from './admin-theme.js';
import { LANDING_COPY } from './landing.js';

/** The two emails. The values are the names ISSUE-027 uses for them. */
export const EMAIL_KIND = Object.freeze({ RSVP_FOLLOWUP: 'rsvp_followup', EVENT_REMINDER: 'event_reminder' });

/** The order the sections appear in. */
const EMAIL_ORDER = Object.freeze([EMAIL_KIND.RSVP_FOLLOWUP, EMAIL_KIND.EVENT_REMINDER]);

/** users.rsvp for someone coming (SPEC § Required Fields). */
const RSVP_ATTENDING = 'attending';

/** How copy that hasn't been delivered starts (README § Placeholder content). */
export const PLACEHOLDER_MARK = '[Placeholder:';

/** The Theme panel's address, where the event date is set. admin.js isn't imported: it imports this file. */
const THEME_PANEL_HASH = '#/admin/theme';

/** Names sorted as people expect, "bea" between "Al" and "Cy": the same order as the non-responders. */
const NAME_ORDER = new Intl.Collator('en-US', { sensitivity: 'base', numeric: true });

/** The message box's height in lines: room for a short email without scrolling. */
const MESSAGE_ROWS = 12;

/** The copy-and-paste message box's height in lines. */
const COPY_MESSAGE_ROWS = 8;

/** The copy-and-paste address box's height in lines. */
const COPY_RECIPIENTS_ROWS = 3;

/** data-tone values on a feedback line: styles.css colours its bar by them. */
const TONE = Object.freeze({ SUCCESS: 'success', ERROR: 'error', INFO: 'info' });

/** data-state on the panel while it loads, for styling and for the tests. */
const LOADING_STATE = 'loading';

/** "1 guest", "3 guests". */
function guestCount(count) {
  return count === 1 ? '1 guest' : `${count} guests`;
}

/** Everything the panel says. Each email's own wording is under its EMAIL_KIND. */
export const EMAILS_TEXT = Object.freeze({
  INTRO:
    "These emails open in your own mail app, ready to send, with every guest in BCC so nobody sees the others' addresses. Nothing goes out until you press Send there.",
  LOADING: 'Loading the guest list…',
  LOAD_FAILED: "Couldn't load the guest list and the event date. Check your internet connection, then try again.",
  TRY_AGAIN: 'Try again',
  DATE_NOT_SET_BEFORE: "The event date isn't set yet, so the emails have a gap where it goes. Set it in the ",
  DATE_NOT_SET_LINK: 'Theme panel',
  DATE_NOT_SET_AFTER: ', then come back.',

  [EMAIL_KIND.RSVP_FOLLOWUP]: Object.freeze({
    HEADING: 'RSVP follow-up',
    NAME: 'RSVP follow-up',
    HINT: "For guests who haven't said whether they're coming. After Start New Year that's everyone, so for returning guests this is the year's invitation.",
    // The Invitations panel's words for the same people.
    count: INVITATIONS_TEXT.nonResponderCount,
    NONE: "Everyone has answered, so there's nobody to send this to.",
  }),
  [EMAIL_KIND.EVENT_REMINDER]: Object.freeze({
    HEADING: 'Event reminder',
    NAME: 'event reminder',
    HINT: "For guests who said they're coming. Send it whenever you like: about a week before, and again a couple of days before, works well.",
    count: (count) => (count === 1 ? '1 guest is coming.' : `${count} guests are coming.`),
    NONE: "Nobody has said they're coming yet, so there's nobody to send this to.",
  }),

  SUBJECT_LABEL: 'Subject',
  BODY_LABEL: 'Message',
  BODY_HINT: 'Plain text. Line breaks are kept.',
  SUBJECT_REQUIRED: 'Enter a subject.',
  BODY_REQUIRED: 'Write a message.',
  PLACEHOLDER_WARNING: 'This email still has "[Placeholder: …]" text in it. Replace it with your own words before you send.',
  sendLabel: (count) => (count === 0 ? 'Nobody to email' : `Email ${guestCount(count)}`),

  confirmSend: ({ name, count, placeholder }) =>
    [
      `Email the ${name} to ${guestCount(count)}?`,
      '',
      "Everyone goes in BCC, so nobody sees the others' addresses. Nothing is sent until you press Send in your mail app.",
      ...(placeholder ? ['', EMAILS_TEXT.PLACEHOLDER_QUESTION] : []),
    ].join('\n'),
  PLACEHOLDER_QUESTION: 'It still has "[Placeholder: …]" text in it.',

  OPENED: 'Your mail app should be open now, with the email ready. Check it, then press Send there.',
  OPEN_FAILED: "Your browser didn't open your mail app. Try the link below, or copy and paste the email instead.",
  FALLBACK: 'Nothing opened, or the wrong app (say you use Gmail in the browser)?',
  OPEN_AGAIN: 'Open the email again',
  COPY_INSTEAD: 'Copy and paste instead',
  TOO_LONG: 'There are too many guests to fit in a link, so copy this email into your mail app instead.',
  COPY_INTRO: "Paste these into a new email. The addresses go in BCC, not To, so nobody sees the others'.",
  COPY_RECIPIENTS_LABEL: 'BCC',
  COPY_SUBJECT_LABEL: 'Subject',
  COPY_BODY_LABEL: 'Message',
  COPY_RECIPIENTS: 'Copy addresses',
  COPY_SUBJECT: 'Copy subject',
  COPY_BODY: 'Copy message',
  COPIED: 'Copied.',
  SELECTED: 'Press Ctrl+C (⌘C on a Mac) to copy the selected text.',
  BAD_ADDRESS_HINT: 'Nothing was opened. That address has to be corrected in Supabase (the users table) before this email can go to everyone.',
  BUILD_FAILED: "Couldn't prepare the email. Reload the page and try again; if it keeps happening, the browser console says what failed.",
});

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

/** The two kinds of email, checked: anything else is a bug. A Set, so "constructor" isn't one. */
const KNOWN_KINDS = new Set(EMAIL_ORDER);

function checkKind(kind) {
  if (!KNOWN_KINDS.has(kind)) {
    throw new RangeError(`Not a kind of bulk email: ${JSON.stringify(kind)}`);
  }
}

/** By name as people sort names, then by id, so the order never depends on the database's. */
function byName(a, b) {
  return NAME_ORDER.compare(a.name ?? '', b.name ?? '') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * Who gets an email.
 *
 * @param {'rsvp_followup'|'event_reminder'} kind  EMAIL_KIND.
 * @param {object[]} users  Rows from admin_list_users(), with at least id, name, rsvp and is_active.
 * @returns {object[]}  A new array, sorted by name; the input is left alone.
 *   rsvp_followup: selectNonResponders(users), the Invitations panel's rule (ADR-037).
 *   event_reminder: active guests whose RSVP is "attending".
 *   Only an explicit is_active === true counts, so removed guests get neither.
 * @throws {RangeError} For any other kind: a bug, and guessing could email the wrong people.
 */
export function selectRecipients(kind, users) {
  checkKind(kind);
  if (kind === EMAIL_KIND.RSVP_FOLLOWUP) {
    return selectNonResponders(users);
  }
  return users.filter((user) => user.is_active === true && user.rsvp === RSVP_ATTENDING).sort(byName);
}

/** Whether text still has copy that hasn't been delivered, or a gap, in it. */
export function hasPlaceholder(text) {
  return text.includes(PLACEHOLDER_MARK);
}

/** A placeholder as it reads on the page (README § Placeholder content). */
function placeholder(text) {
  return `${PLACEHOLDER_MARK} ${text}]`;
}

/**
 * Where the event is: the landing page's location (CONTENT_CHECKLIST § Copy —
 * Landing Page), marked while that's still a placeholder. There's no location
 * in the database.
 */
export const EVENT_LOCATION = LANDING_COPY.location.placeholder ? placeholder(LANDING_COPY.location.text) : LANDING_COPY.location.text;

/** The date's place in a draft when the Theme panel hasn't set one. */
const DATE_NOT_SET = placeholder("the event date, which isn't set yet: set it in Admin → Theme");

/**
 * The two emails' wording. Each subject and body is a function of the facts:
 *   year      the event year, e.g. 2027
 *   date      the event date as the sidebar shows it ("Saturday, February 13,
 *             2027"), or null when it isn't set
 *   siteUrl   the site's address
 *   location  where the event is
 * `placeholder: true` while a template has text still to write (see THE
 * TEMPLATES in the header). Lines are joined with "\n"; buildBulkEmail makes
 * them CRLF.
 */
export const EMAIL_TEMPLATES = Object.freeze({
  [EMAIL_KIND.RSVP_FOLLOWUP]: Object.freeze({
    placeholder: false,
    subject: ({ year }) => `Are you coming to Board Game Olympics ${year}?`,
    body: ({ year, date, siteUrl }) =>
      [
        'Hi,',
        '',
        "Just wanted to see if you were going to be able to make it to this year's Board Game Olympics.",
        '',
        `BGO ${year} is on ${date ?? DATE_NOT_SET}.`,
        '',
        `Let us know whether you can make it: sign in at ${siteUrl} and answer "Are you coming?" on your Profile page. It only takes a minute.`,
      ].join('\n'),
  }),
  // The last-minute details stay a marked gap on purpose: see THE TEMPLATES in the header.
  [EMAIL_KIND.EVENT_REMINDER]: Object.freeze({
    placeholder: true,
    subject: ({ year, date }) => (date ? `Reminder: Board Game Olympics ${year} is on ${date}` : `Reminder: Board Game Olympics ${year}`),
    body: ({ year, date, siteUrl, location }) =>
      [
        'Hi,',
        '',
        `A reminder that Board Game Olympics ${year} is on ${date ?? DATE_NOT_SET}.`,
        '',
        `Where: ${location}`,
        '',
        placeholder('any last-minute details: when to arrive, what to bring, where to park.'),
        '',
        `See you there! The latest news and messages are at ${siteUrl}`,
      ].join('\n'),
  }),
});

/**
 * An email's subject and message, filled in from its template.
 *
 * @param {'rsvp_followup'|'event_reminder'} kind  EMAIL_KIND.
 * @param {object} facts
 * @param {number} facts.year  The event year (current_event_year()).
 * @param {string|null} facts.eventDate  event_settings.event_date ('YYYY-MM-DD'), or null if not set.
 * @param {string} facts.siteUrl  The site's address (app.js's baseUrl).
 * @param {string} [facts.location]  Where the event is (default EVENT_LOCATION).
 * @returns {{subject: string, body: string}}  Plain text, "\n" line breaks.
 * @throws {RangeError} For an unknown kind, or a date formatEventDate can't show.
 */
export function buildEmailDraft(kind, { year, eventDate, siteUrl, location = EVENT_LOCATION }) {
  checkKind(kind);
  const template = EMAIL_TEMPLATES[kind];
  // formatEventDate, never new Date(): the same day in every time zone (ADR-022), as the sidebar shows it.
  const facts = { year, date: eventDate === null ? null : formatEventDate(eventDate), siteUrl, location };
  return { subject: template.subject(facts), body: template.body(facts) };
}

/* ------------------------------------------------------------------------- */
/* The database                                                              */
/* ------------------------------------------------------------------------- */

/**
 * What the panel needs: this year and its event date (as the Theme panel
 * reads them), and every guest with their address (as the Invitations panel
 * reads them). The two requests go out together.
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @returns {Promise<{year: number, eventDate: string|null, guests: object[]}>}
 *   eventDate is null when this year has no settings row yet.
 * @throws The PostgREST error as it came, from whichever request failed first.
 */
export async function loadEmailData(client) {
  const [{ year, settings }, guests] = await Promise.all([loadThemeSettings(client), loadGuests(client)]);
  return { year, eventDate: settings?.event_date ?? null, guests };
}

/* ------------------------------------------------------------------------- */
/* The panel                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The Emails panel. admin.js supplies the card and its "Emails" heading; the
 * sections here use <h3>.
 *
 * @param {object} context  admin.js's panel context: app.js's view context plus subpath.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client, signed in as the admin.
 * @param {string} [context.baseUrl]  The site's address (app.js). Defaults to this page's.
 * @param {(callback: () => void) => void} [context.onLeave]
 * @param {object} [options]  Tests pass fakes.
 * @param {(message: string) => boolean} [options.confirm]  Default window.confirm.
 * @param {(href: string) => void} [options.open]  Opens a mailto: link. Default location.assign,
 *   which hands it to the mail app and leaves this page where it is.
 * @param {object|null} [options.clipboard]  Default navigator.clipboard; null means none.
 * @returns {HTMLElement}
 */
export function renderEmailsPanel(
  context,
  {
    confirm = (message) => globalThis.confirm(message),
    open = (href) => globalThis.location.assign(href),
    clipboard = globalThis.navigator?.clipboard ?? null,
  } = {}
) {
  const { doc, client, onLeave } = context;
  // app.js always passes baseUrl; the fallback is for a panel drawn on its own.
  const siteUrl = context.baseUrl ?? siteBaseUrl(doc.location.href);
  let active = true;
  onLeave?.(() => {
    active = false;
  });

  const content = create(doc, 'div', { class: 'admin-emails-content' });

  const load = async () => {
    content.replaceChildren(create(doc, 'p', { class: 'admin-emails-status', role: 'status', 'data-state': LOADING_STATE }, EMAILS_TEXT.LOADING));
    try {
      const data = await loadEmailData(client);
      if (!active) {
        return; // The admin has moved on; this panel is no longer on the page.
      }
      content.replaceChildren(...renderLoaded(doc, data, { siteUrl, confirm, open, clipboard }));
    } catch (error) {
      if (!active) {
        return;
      }
      console.error("Admin emails: couldn't load the guest list or the event date.", error);
      content.replaceChildren(renderLoadFailed(doc, load));
    }
  };
  load();

  return create(doc, 'div', { class: 'admin-emails' }, create(doc, 'p', { class: 'admin-emails-intro' }, EMAILS_TEXT.INTRO), content);
}

/** "Couldn't load…", with Try again. role="alert": announced as it appears. */
function renderLoadFailed(doc, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, EMAILS_TEXT.TRY_AGAIN);
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'admin-emails-load-error', role: 'alert' }, create(doc, 'p', {}, EMAILS_TEXT.LOAD_FAILED), button);
}

/** The "date isn't set" notice (if so), and a section per email. */
function renderLoaded(doc, { year, eventDate, guests }, options) {
  const notice =
    eventDate === null
      ? create(
          doc,
          'p',
          { class: 'admin-emails-notice' },
          EMAILS_TEXT.DATE_NOT_SET_BEFORE,
          create(doc, 'a', { href: THEME_PANEL_HASH }, EMAILS_TEXT.DATE_NOT_SET_LINK),
          EMAILS_TEXT.DATE_NOT_SET_AFTER
        )
      : null;
  const sections = EMAIL_ORDER.map((kind) =>
    renderEmailSection(doc, kind, {
      ...options,
      recipients: selectRecipients(kind, guests),
      draft: buildEmailDraft(kind, { year, eventDate, siteUrl: options.siteUrl }),
    })
  );
  return [notice, ...sections].filter(Boolean);
}

/** ids inside one email's section. Only one admin panel is ever showing, and each kind appears once. */
function idsFor(kind) {
  const prefix = `admin-emails-${kind}`;
  return Object.freeze({
    HEADING: `${prefix}-heading`,
    SUBJECT: `${prefix}-subject`,
    SUBJECT_ERROR: `${prefix}-subject-error`,
    BODY: `${prefix}-body`,
    BODY_HINT: `${prefix}-body-hint`,
    BODY_ERROR: `${prefix}-body-error`,
    COPY_RECIPIENTS: `${prefix}-copy-recipients`,
    COPY_SUBJECT: `${prefix}-copy-subject`,
    COPY_BODY: `${prefix}-copy-body`,
  });
}

/** A feedback line: kept on the page while empty, so screen readers are already listening when it speaks. */
function feedbackLine(doc) {
  const line = create(doc, 'p', { class: 'login-feedback', role: 'status' });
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

/** Who an email goes to: the count, then each name and address. */
function renderRecipients(doc, kind, recipients) {
  const text = EMAILS_TEXT[kind];
  const count = create(doc, 'p', { class: 'admin-emails-count' }, recipients.length === 0 ? text.NONE : text.count(recipients.length));
  if (recipients.length === 0) {
    return create(doc, 'div', { class: 'admin-emails-recipients' }, count);
  }
  const people = recipients.map((person) =>
    create(
      doc,
      'li',
      { class: 'admin-emails-person' },
      create(doc, 'span', { class: 'admin-emails-person-name' }, person.name ?? ''),
      create(doc, 'span', { class: 'admin-emails-person-email' }, person.email ?? ''),
      // Only an explicit null means "hasn't sent the form" (ADR-031), as on the Invitations panel.
      person.registered_at === null ? create(doc, 'span', { class: 'admin-emails-person-note' }, INVITATIONS_TEXT.NOT_REGISTERED) : ''
    )
  );
  return create(doc, 'div', { class: 'admin-emails-recipients' }, count, create(doc, 'ul', { class: 'admin-emails-people' }, ...people));
}

/**
 * One email: who it goes to, the editable subject and message, the button,
 * and what happened.
 */
function renderEmailSection(doc, kind, { recipients, draft, confirm, open, clipboard }) {
  const text = EMAILS_TEXT[kind];
  const ids = idsFor(kind);

  const subjectInput = create(doc, 'input', {
    id: ids.SUBJECT,
    class: 'login-input',
    type: 'text',
    name: 'subject',
    // An email's subject, not something the browser should offer to fill in from elsewhere.
    autocomplete: 'off',
    required: true,
  });
  subjectInput.value = draft.subject;
  const bodyInput = create(doc, 'textarea', {
    id: ids.BODY,
    class: 'login-input admin-emails-message',
    name: 'body',
    rows: MESSAGE_ROWS,
    required: true,
    'aria-describedby': ids.BODY_HINT,
  });
  bodyInput.value = draft.body;

  const subjectError = fieldError(doc, ids.SUBJECT_ERROR);
  const bodyError = fieldError(doc, ids.BODY_ERROR);
  const fields = [
    { key: 'subject', error: subjectError, described: subjectInput, hintId: null, invalid: [subjectInput], focus: subjectInput },
    { key: 'body', error: bodyError, described: bodyInput, hintId: ids.BODY_HINT, invalid: [bodyInput], focus: bodyInput },
  ];

  const warning = create(doc, 'p', { class: 'admin-emails-warning', hidden: true }, EMAILS_TEXT.PLACEHOLDER_WARNING);
  const nobody = recipients.length === 0;
  const send = create(
    doc,
    'button',
    { type: 'submit', class: 'login-submit admin-emails-send', disabled: nobody },
    EMAILS_TEXT.sendLabel(recipients.length)
  );
  const feedback = feedbackLine(doc);
  const result = create(doc, 'div', { class: 'admin-emails-result', hidden: true });

  const updateWarning = () => {
    warning.hidden = !(hasPlaceholder(subjectInput.value) || hasPlaceholder(bodyInput.value));
  };
  const clearResult = () => {
    feedback.set();
    result.hidden = true;
    result.replaceChildren();
  };

  // novalidate: the form checks itself, the same in every browser (as the others do).
  const form = create(
    doc,
    'form',
    { class: 'registration-form admin-emails-form', novalidate: true },
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ids.SUBJECT }, EMAILS_TEXT.SUBJECT_LABEL),
      subjectInput,
      subjectError
    ),
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ids.BODY }, EMAILS_TEXT.BODY_LABEL),
      bodyInput,
      create(doc, 'p', { id: ids.BODY_HINT, class: 'login-hint' }, EMAILS_TEXT.BODY_HINT),
      bodyError
    ),
    warning,
    send,
    feedback.line,
    result
  );

  // What's shown after a press no longer matches the form once the admin edits it.
  form.addEventListener('input', () => {
    updateWarning();
    clearResult();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (nobody) {
      return; // The button is disabled; this is a submit some other way (Enter in a field).
    }
    clearResult();
    const subject = subjectInput.value.trim();
    const body = bodyInput.value.trim();
    const errors = {};
    if (subject === '') {
      errors.subject = EMAILS_TEXT.SUBJECT_REQUIRED;
    }
    if (body === '') {
      errors.body = EMAILS_TEXT.BODY_REQUIRED;
    }
    showFieldErrors(fields, errors);
    if (Object.keys(errors).length > 0) {
      return;
    }

    const addresses = recipients.map((person) => person.email);
    let email;
    try {
      email = buildBulkEmail({ recipients: addresses, subject, body });
    } catch (error) {
      if (error instanceof RangeError) {
        // An address a mail app could misread (ADR-029). Its message names it, so the admin can find whose it is.
        console.warn('Admin emails: an address was refused, so the email was not opened.', error);
        feedback.set(`${error.message} ${EMAILS_TEXT.BAD_ADDRESS_HINT}`, TONE.ERROR);
      } else {
        console.error("Admin emails: couldn't prepare the email.", error);
        feedback.set(EMAILS_TEXT.BUILD_FAILED, TONE.ERROR);
      }
      return;
    }

    const question = EMAILS_TEXT.confirmSend({
      name: text.NAME,
      count: recipients.length,
      placeholder: hasPlaceholder(subject) || hasPlaceholder(body),
    });
    if (!confirm(question)) {
      return; // "No" sends nothing.
    }

    const copyParts = { recipients: addresses.join(', '), subject, body };
    if (email.mode === BULK_EMAIL.COPY) {
      feedback.set(EMAILS_TEXT.TOO_LONG, TONE.INFO);
      result.replaceChildren(renderCopyBlock(doc, ids, email, clipboard));
      result.hidden = false;
      return;
    }
    let opened = true;
    try {
      open(email.href);
    } catch (error) {
      opened = false;
      console.error("Admin emails: the browser wouldn't open the mailto: link.", error);
    }
    feedback.set(opened ? EMAILS_TEXT.OPENED : EMAILS_TEXT.OPEN_FAILED, opened ? TONE.SUCCESS : TONE.ERROR);
    result.replaceChildren(...renderFallback(doc, ids, email.href, copyParts, clipboard));
    result.hidden = false;
  });

  updateWarning();
  return create(
    doc,
    'section',
    { class: 'admin-emails-section', 'data-email-kind': kind, 'aria-labelledby': ids.HEADING },
    create(doc, 'h3', { id: ids.HEADING }, text.HEADING),
    create(doc, 'p', { class: 'login-hint' }, text.HINT),
    renderRecipients(doc, kind, recipients),
    form
  );
}

/**
 * After a link opened (or should have): the link again, and copy and paste
 * behind a button, for when no mail app opened or the wrong one did.
 */
function renderFallback(doc, ids, href, copyParts, clipboard) {
  const copyBlock = renderCopyBlock(doc, ids, copyParts, clipboard);
  copyBlock.hidden = true;
  const copyInstead = create(doc, 'button', { type: 'button', class: 'login-submit admin-emails-copy-instead' }, EMAILS_TEXT.COPY_INSTEAD);
  copyInstead.addEventListener('click', () => {
    copyBlock.hidden = false;
    copyInstead.hidden = true;
    // The button is gone, so focus goes to the first thing to press in what replaced it.
    copyBlock.querySelector('button')?.focus();
  });
  return [
    create(
      doc,
      'div',
      { class: 'admin-emails-fallback' },
      create(doc, 'p', {}, EMAILS_TEXT.FALLBACK),
      create(doc, 'a', { class: 'admin-emails-open-again', href }, EMAILS_TEXT.OPEN_AGAIN),
      copyInstead
    ),
    copyBlock,
  ];
}

/**
 * The email in three read-only fields, each with its own Copy button: the
 * addresses for BCC, the subject and the message.
 *
 * @param {{recipients: string, subject: string, body: string}} parts  As buildBulkEmail's copy mode gives them.
 */
function renderCopyBlock(doc, ids, { recipients, subject, body }, clipboard) {
  const part = ({ key, id, label, buttonLabel, value, multiline, rows }) => {
    const field = create(doc, multiline ? 'textarea' : 'input', {
      id,
      class: `login-input admin-emails-copy-field${multiline ? ' admin-emails-copy-text' : ''}`,
      type: multiline ? null : 'text',
      rows: multiline ? rows : null,
      readonly: true,
      spellcheck: 'false',
      'data-copy': key,
    });
    field.value = value;
    const button = create(doc, 'button', { type: 'button', class: 'login-submit admin-emails-copy-button' }, buttonLabel);
    const status = create(doc, 'p', { class: 'admin-emails-copy-status', role: 'status' });
    button.addEventListener('click', async () => {
      // copyText never rejects: it copies, or selects the text for Ctrl+C where the clipboard refuses.
      const copied = await copyText(value, { clipboard, field });
      status.textContent = copied === COPY_RESULT.COPIED ? EMAILS_TEXT.COPIED : EMAILS_TEXT.SELECTED;
    });
    return create(
      doc,
      'div',
      { class: 'registration-field admin-emails-copy-part' },
      create(doc, 'label', { class: 'login-label', for: id }, label),
      field,
      button,
      status
    );
  };

  return create(
    doc,
    'div',
    { class: 'admin-emails-copy' },
    create(doc, 'p', { class: 'login-hint' }, EMAILS_TEXT.COPY_INTRO),
    part({
      key: 'recipients',
      id: ids.COPY_RECIPIENTS,
      label: EMAILS_TEXT.COPY_RECIPIENTS_LABEL,
      buttonLabel: EMAILS_TEXT.COPY_RECIPIENTS,
      value: recipients,
      multiline: true,
      rows: COPY_RECIPIENTS_ROWS,
    }),
    part({ key: 'subject', id: ids.COPY_SUBJECT, label: EMAILS_TEXT.COPY_SUBJECT_LABEL, buttonLabel: EMAILS_TEXT.COPY_SUBJECT, value: subject }),
    part({
      key: 'body',
      id: ids.COPY_BODY,
      label: EMAILS_TEXT.COPY_BODY_LABEL,
      buttonLabel: EMAILS_TEXT.COPY_BODY,
      value: body,
      multiline: true,
      rows: COPY_MESSAGE_ROWS,
    })
  );
}
