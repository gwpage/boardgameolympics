/**
 * registration.js: joining with an invitation (ISSUE-012, ADR-031; SPEC
 * § Invitation-Only Access, § RSVP Flow, § Required Fields).
 *
 * SPEC DEVIATION: SPEC § Project Structure has no registration.js; the form
 * would otherwise sit in app.js or profile.js. It has its own rules, its own
 * database call and the invite token's storage, so it gets its own file, as
 * the spec allows.
 *
 * WHAT IT DOES
 *   - Keeps an invite link's token through sign-in. Signing in leaves the site
 *     (for the email app, Google or Facebook) and comes back with
 *     ?invite=<token> in the address (auth.js). But if the project's redirect
 *     URLs are wrong, Supabase sends the visitor to the Site URL instead, and
 *     the token is lost on the way. So rememberInviteToken() saves it in
 *     localStorage when the visitor arrives, and recallInviteToken() finds it
 *     again: the address's own token first, otherwise the saved one, for up
 *     to a day. app.js forgets it once claim_membership has let them in.
 *   - validateRegistration(): the form's rules, the same as the database's.
 *   - renderRegistration(): the form a new guest fills in once: their name
 *     (prefilled with the one their provider gave), whether they're coming,
 *     and an optional country. It saves through complete_registration(), then
 *     asks app.js to reload the account, which then shows the dashboard.
 *
 * WHY THE SAVED TOKEN EXPIRES
 *   A token in localStorage outlives the visit. On a shared computer, the next
 *   person to sign in would otherwise claim it, and a multi-use link would let
 *   them in. A sign-in round trip takes minutes (a magic link lasts an hour),
 *   so a day is plenty.
 *
 * SECURITY
 *   Nothing here decides who gets in. claim_membership() checks the token, the
 *   address and the invitation in the database (db/migrations/005_membership.sql),
 *   and Row Level Security does the rest. A tampered token in storage just
 *   fails. Names and countries go into the page as text, never as HTML.
 *
 * HOW IT FITS
 *   app.js calls rememberInviteToken() at start-up, gives recallInviteToken()'s
 *   answer to claim_membership and to the sign-in views, forgets the token
 *   after a successful claim, and shows renderRegistration() to visitors whose
 *   account state is NEEDS_REGISTRATION. The profile page (profile.js,
 *   ISSUE-014) edits the same fields afterwards, so it imports the limits,
 *   the RSVP choices, validateName(), validateCountry(), and the field-error
 *   helpers from here rather than keeping a second copy that could drift.
 */

import { createElement as create } from './util.js';
import { VIEW } from './router.js';
import { isInviteToken, parseInviteToken } from './auth.js';

/** localStorage key for the saved invite token: JSON { token, savedAt } (savedAt in ms since 1970). */
export const INVITE_TOKEN_STORAGE_KEY = 'inviteToken';

/** How long a saved token is kept (see WHY THE SAVED TOKEN EXPIRES). */
export const INVITE_TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** The longest name and country the database allows (users_name_check, users_country_check). */
export const MAX_NAME_LENGTH = 100;
export const MAX_COUNTRY_LENGTH = 100;

/**
 * The two answers the form offers, in order. `value` is users.rsvp. The third
 * value, no_response, is what the form exists to replace (SPEC § RSVP Flow).
 */
export const RSVP_CHOICES = Object.freeze([
  Object.freeze({ value: 'attending', label: "Yes, I'm coming" }),
  Object.freeze({ value: 'not_attending', label: "No, I can't make it" }),
]);

const RSVP_VALUES = new Set(RSVP_CHOICES.map((choice) => choice.value));

/** Everything the form can tell a guest. */
export const REGISTRATION_MESSAGE = Object.freeze({
  NAME_REQUIRED: 'Enter your name.',
  NAME_TOO_LONG: `Your name can be at most ${MAX_NAME_LENGTH} characters.`,
  RSVP_REQUIRED: "Choose whether you're coming.",
  COUNTRY_TOO_LONG: `The country can be at most ${MAX_COUNTRY_LENGTH} characters.`,
  SAVE_FAILED: "Couldn't save your details. Check your internet connection, then try again.",
});

/** The database function that saves the form (005_membership.sql). */
const COMPLETE_REGISTRATION_RPC = 'complete_registration';

/** The submit button, and what it says while saving. */
const SUBMIT_LABEL = 'Join';
const SUBMIT_BUSY_LABEL = 'Saving…';

/** ids inside the form. Only one registration form is ever on the page. */
const ID = Object.freeze({
  HEADING: 'registration-heading',
  NAME: 'registration-name',
  NAME_HINT: 'registration-name-hint',
  NAME_ERROR: 'registration-name-error',
  RSVP_ERROR: 'registration-rsvp-error',
  COUNTRY: 'registration-country',
  COUNTRY_HINT: 'registration-country-hint',
  COUNTRY_ERROR: 'registration-country-error',
});

/* ------------------------------------------------------------------------- */
/* The invite token                                                          */
/* ------------------------------------------------------------------------- */

/**
 * window.localStorage, or null where even reading the property throws (for
 * example Chrome with site data blocked). Then only the address carries the token.
 *
 * @returns {Storage|null}
 */
export function browserStorage() {
  try {
    return window.localStorage;
  } catch (error) {
    console.warn('Invite: localStorage is blocked, so an invite token only works while it is in the address.', error);
    return null;
  }
}

/**
 * Saves the address's invite token, if it has a well-formed one, with the
 * time. Without one it does nothing, so a plain visit keeps a saved token.
 * Never throws: storage that refuses is logged.
 *
 * @param {string} search  location.search.
 * @param {{storage?: Storage|null, now?: number}} [options]  now: ms since 1970 (default: the current time).
 */
export function rememberInviteToken(search, { storage = null, now = Date.now() } = {}) {
  const token = parseInviteToken(search);
  if (!token || !storage) {
    return;
  }
  try {
    storage.setItem(INVITE_TOKEN_STORAGE_KEY, JSON.stringify({ token, savedAt: now }));
  } catch (error) {
    console.warn("Invite: couldn't save the invite token, so it only works while it is in the address.", error);
  }
}

/**
 * The invite token to claim with: the address's, otherwise one saved within
 * the last day, otherwise null. A saved value that's too old, dated in the
 * future (the clock moved), or not one of ours is removed. Never throws.
 *
 * @param {string} search  location.search.
 * @param {{storage?: Storage|null, now?: number}} [options]
 * @returns {string|null}
 */
export function recallInviteToken(search, { storage = null, now = Date.now() } = {}) {
  const fromAddress = parseInviteToken(search);
  if (fromAddress) {
    return fromAddress;
  }
  if (!storage) {
    return null;
  }
  let saved;
  try {
    saved = storage.getItem(INVITE_TOKEN_STORAGE_KEY);
  } catch (error) {
    console.warn("Invite: couldn't read the saved invite token.", error);
    return null;
  }
  if (saved === null) {
    return null;
  }
  const token = readSavedToken(saved, now);
  if (token === null) {
    forgetInviteToken({ storage });
  }
  return token;
}

/**
 * Removes the saved invite token. app.js calls it once a claim has succeeded.
 * Never throws.
 *
 * @param {{storage?: Storage|null}} [options]
 */
export function forgetInviteToken({ storage = null } = {}) {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(INVITE_TOKEN_STORAGE_KEY);
  } catch (error) {
    console.warn("Invite: couldn't remove the saved invite token.", error);
  }
}

/** The token in a saved value, if it's well-formed and young enough; otherwise null. */
function readSavedToken(saved, now) {
  let parsed;
  try {
    parsed = JSON.parse(saved);
  } catch {
    return null; // Not ours: something else wrote this key.
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const { token, savedAt } = parsed;
  if (!isInviteToken(token) || !Number.isFinite(savedAt)) {
    return null;
  }
  const age = now - savedAt;
  return age >= 0 && age <= INVITE_TOKEN_MAX_AGE_MS ? token : null;
}

/* ------------------------------------------------------------------------- */
/* Validation                                                                */
/* ------------------------------------------------------------------------- */

/**
 * Characters as Postgres's char_length counts them: Unicode code points, so
 * "🎲" is one, not the two UTF-16 units that String#length counts.
 */
function characterCount(text) {
  return [...text].length;
}

/**
 * The name rule, shared with the profile page (profile.js, ISSUE-014):
 * required, and at most MAX_NAME_LENGTH characters once trimmed.
 *
 * @param {*} name  What was typed.
 * @returns {{value: string, error: string|null}}  The trimmed name, and a message if it needs fixing.
 */
export function validateName(name) {
  const value = typeof name === 'string' ? name.trim() : '';
  if (value === '') {
    return { value, error: REGISTRATION_MESSAGE.NAME_REQUIRED };
  }
  if (characterCount(value) > MAX_NAME_LENGTH) {
    return { value, error: REGISTRATION_MESSAGE.NAME_TOO_LONG };
  }
  return { value, error: null };
}

/**
 * The country rule, shared with the profile page: optional, and at most
 * MAX_COUNTRY_LENGTH characters once trimmed. Blank means none (null), which
 * is what the database stores (users_country_check refuses blanks).
 *
 * @param {*} country  What was typed.
 * @returns {{value: string|null, error: string|null}}
 */
export function validateCountry(country) {
  const trimmed = typeof country === 'string' ? country.trim() : '';
  const error = characterCount(trimmed) > MAX_COUNTRY_LENGTH ? REGISTRATION_MESSAGE.COUNTRY_TOO_LONG : null;
  return { value: trimmed === '' ? null : trimmed, error };
}

/**
 * Checks the form before anything is sent. The database checks the same
 * rules again (005_membership.sql, 001_schema.sql).
 *
 * @param {{name?: *, rsvp?: *, country?: *}} fields  What the guest entered.
 * @returns {{ok: true, value: {name: string, rsvp: string, country: string|null}}
 *   |{ok: false, errors: {name?: string, rsvp?: string, country?: string}}}
 *   The cleaned-up values (trimmed; a blank country is null), or a message per field to fix.
 */
export function validateRegistration({ name, rsvp, country } = {}) {
  const errors = {};

  const cleanName = validateName(name);
  if (cleanName.error) {
    errors.name = cleanName.error;
  }

  if (!RSVP_VALUES.has(rsvp)) {
    errors.rsvp = REGISTRATION_MESSAGE.RSVP_REQUIRED;
  }

  const cleanCountry = validateCountry(country);
  if (cleanCountry.error) {
    errors.country = cleanCountry.error;
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: { name: cleanName.value, rsvp, country: cleanCountry.value } };
}

/* ------------------------------------------------------------------------- */
/* Saving                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Saves the form to the guest's own profile. Never throws: a refusal or a
 * failure is logged and comes back as false.
 *
 * @param {object} client  The Supabase client.
 * @param {{name: string, rsvp: string, country: string|null}} value  From validateRegistration().
 * @returns {Promise<boolean>}  true once saved.
 */
async function saveRegistration(client, { name, rsvp, country }) {
  try {
    const { error } = await client.rpc(COMPLETE_REGISTRATION_RPC, { name, rsvp, country });
    if (error) {
      console.error('Registration: complete_registration failed or was refused.', error);
      return false;
    }
    return true;
  } catch (error) {
    console.error('Registration: saving the form failed unexpectedly.', error);
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* The form                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The registration view: a short welcome and the form. Nothing is sent until
 * the guest submits it.
 *
 * @param {object} context  From app.js's view context.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client.
 * @param {{profile?: {name?: string}|null}} context.account  The name the claim gave is prefilled.
 * @param {() => void} context.retry  Reloads the account; called once the form is saved.
 * @returns {HTMLElement}  A <section data-view="registration">.
 */
export function renderRegistration({ doc, client, account, retry }) {
  const nameInput = create(doc, 'input', {
    id: ID.NAME,
    class: 'login-input',
    type: 'text',
    name: 'name',
    autocomplete: 'name',
    required: true,
    'aria-describedby': ID.NAME_HINT,
  });
  nameInput.value = account?.profile?.name ?? '';

  const radios = RSVP_CHOICES.map(({ value }) =>
    create(doc, 'input', { id: `registration-rsvp-${value}`, type: 'radio', name: 'rsvp', value })
  );
  const rsvpError = fieldError(doc, ID.RSVP_ERROR);
  const rsvpFieldset = create(
    doc,
    'fieldset',
    { class: 'registration-rsvp' },
    create(doc, 'legend', { class: 'login-label' }, 'Are you coming?'),
    ...RSVP_CHOICES.map(({ label }, index) =>
      create(doc, 'div', { class: 'registration-choice' }, radios[index], create(doc, 'label', { for: radios[index].id }, label))
    ),
    rsvpError
  );

  const countryInput = create(doc, 'input', {
    id: ID.COUNTRY,
    class: 'login-input',
    type: 'text',
    name: 'country',
    // Real or made up, so the browser's list of real countries would only get in the way.
    autocomplete: 'off',
    'aria-describedby': ID.COUNTRY_HINT,
  });

  const nameError = fieldError(doc, ID.NAME_ERROR);
  const countryError = fieldError(doc, ID.COUNTRY_ERROR);
  const submit = create(doc, 'button', { type: 'submit', class: 'login-submit' }, SUBMIT_LABEL);
  // role="alert": a failed save is announced the moment it appears.
  const feedback = create(doc, 'p', { class: 'login-feedback registration-feedback', role: 'alert' });

  // Each field, in the order the form shows them (see showFieldErrors).
  const fields = [
    { key: 'name', error: nameError, described: nameInput, hintId: ID.NAME_HINT, invalid: [nameInput], focus: nameInput },
    { key: 'rsvp', error: rsvpError, described: rsvpFieldset, hintId: null, invalid: radios, focus: radios[0] },
    { key: 'country', error: countryError, described: countryInput, hintId: ID.COUNTRY_HINT, invalid: [countryInput], focus: countryInput },
  ];
  const showErrors = (errors) => showFieldErrors(fields, errors);

  const setBusy = (busy) => {
    submit.disabled = busy;
    submit.textContent = busy ? SUBMIT_BUSY_LABEL : SUBMIT_LABEL;
    if (busy) {
      submit.setAttribute('aria-busy', 'true');
    } else {
      submit.removeAttribute('aria-busy');
    }
  };

  const setFeedback = (text) => {
    feedback.textContent = text;
    if (text) {
      feedback.dataset.tone = 'error';
    } else {
      delete feedback.dataset.tone;
    }
  };

  // novalidate: the browser's own bubbles differ in every browser and some
  // screen readers miss them, so the form checks itself (as auth.js's does).
  const form = create(
    doc,
    'form',
    { class: 'registration-form', novalidate: true },
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.NAME }, 'Your name'),
      nameInput,
      create(doc, 'p', { id: ID.NAME_HINT, class: 'login-hint' }, 'How the other guests will see you.'),
      nameError
    ),
    rsvpFieldset,
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.COUNTRY }, 'Country (optional)'),
      countryInput,
      create(doc, 'p', { id: ID.COUNTRY_HINT, class: 'login-hint' }, 'The country you represent: real or made up. You can add it later.'),
      countryError
    ),
    submit,
    feedback
  );

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (submit.disabled) {
      return; // Already saving.
    }
    const checked = validateRegistration({
      name: nameInput.value,
      rsvp: radios.find((radio) => radio.checked)?.value ?? null,
      country: countryInput.value,
    });
    setFeedback('');
    showErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      return;
    }
    setBusy(true);
    if (await saveRegistration(client, checked.value)) {
      // Stays busy: reloading the account replaces this view with the dashboard.
      retry();
      return;
    }
    setBusy(false);
    setFeedback(REGISTRATION_MESSAGE.SAVE_FAILED);
  });

  return create(
    doc,
    'section',
    { class: 'app-message registration', 'data-view': VIEW.REGISTRATION, 'aria-labelledby': ID.HEADING },
    // tabindex="-1": app.js moves focus to a view's heading after navigation.
    create(doc, 'h1', { id: ID.HEADING, tabindex: '-1' }, "You're on the guest list"),
    create(doc, 'p', {}, "Welcome! Tell the other guests who you are, and let the host know whether you're coming. You can change any of this later on your profile."),
    form
  );
}

/*
 * Field errors, shared with the profile page (profile.js, ISSUE-014), so both
 * forms show and announce mistakes the same way.
 */

/**
 * A field's error line: empty and hidden until there's something to fix.
 *
 * @param {Document} doc
 * @param {string} id  Unique on the page; aria-describedby points at it.
 * @returns {HTMLParagraphElement}
 */
export function fieldError(doc, id) {
  return create(doc, 'p', { id, class: 'login-field-error', hidden: true });
}

/**
 * Shows each field's message (or clears it), points the field's
 * aria-describedby at its hint and error, marks it aria-invalid, and moves
 * focus to the first field to fix, so screen-reader users hear what's wrong.
 *
 * @param {Array<{key: string, error: HTMLElement, described: HTMLElement, hintId: string|null,
 *   invalid: HTMLElement[], focus: HTMLElement}>} fields  In the order the form shows them:
 *   the key in `errors`, its error line (fieldError), the element it describes, its hint's id,
 *   what gets aria-invalid, and where focus goes to fix it.
 * @param {Object<string, string>} errors  A message per key to fix; keys left out are fine.
 */
export function showFieldErrors(fields, errors) {
  for (const field of fields) {
    const message = errors[field.key];
    field.error.textContent = message ?? '';
    field.error.hidden = !message;
    const describedBy = [field.hintId, message ? field.error.id : null].filter(Boolean).join(' ');
    if (describedBy) {
      field.described.setAttribute('aria-describedby', describedBy);
    } else {
      field.described.removeAttribute('aria-describedby');
    }
    for (const element of field.invalid) {
      if (message) {
        element.setAttribute('aria-invalid', 'true');
      } else {
        element.removeAttribute('aria-invalid');
      }
    }
  }
  fields.find((field) => errors[field.key])?.focus.focus();
}
