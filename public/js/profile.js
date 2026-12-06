/**
 * profile.js: the #/profile page (ISSUE-014, ADR-032; SPEC § User
 * Registration & Profile, § RSVP Flow, § Page Structure). Flag upload comes
 * in ISSUE-015.
 *
 * WHAT IT SHOWS
 *   Your name, your email (read only), your country, a slot for your flag,
 *   and whether you're coming. One Save button sends whatever you changed.
 *
 * WHERE THE DATA COMES FROM
 *   - Your own `users` row, read by the member id app.js got from
 *     claim_membership (account.profile.id). The columns are listed, because
 *     the column grants refuse select=* (ADR-015).
 *   - The email comes from the Auth session, not the table: members can't
 *     read users.email at all, not even their own (ADR-015). Only the admin
 *     sees it, through admin_list_users().
 *
 * SAVING
 *   - validateProfile(): the registration form's name and country rules,
 *     imported from registration.js so the two forms can't drift apart.
 *   - buildProfileUpdate(): only what changed, and only name, country and
 *     rsvp. Members may also update flag_url (ISSUE-015) and nothing else;
 *     the database refuses any other column anyway (002_rls.sql).
 *   - A country change becomes a claim on the activity feed through the
 *     users_record_country_claim trigger (001_schema.sql), so this module
 *     never writes claims. Clearing the country isn't a claim.
 *   - The update asks for the row back. Row Level Security turns an update
 *     the member may not make (say they were deactivated a minute ago) into
 *     one that matches no row and "succeeds", so no row back means it failed.
 *   - The next save compares with the row that came back, not with what was
 *     first loaded, so nothing is sent twice.
 *
 * RSVP
 *   Two choices, as at registration: coming or not (SPEC § RSVP Flow).
 *   "No response" is where everyone starts each year (ISSUE-028 resets it).
 *   The page shows it as neither chosen and says so; saving other changes
 *   keeps it. There's deliberately no way back to "no response" here. The
 *   Boss decided this on 2026-12-06: "maybes don't get seats" (ADR-032).
 *
 * HOW IT FITS
 *   app.js's VIEWS table calls renderProfile() with the view context for
 *   #/profile, inside the member layout. After a save it sets
 *   account.profile.name to the saved name, so anything reading the
 *   signed-in member's name from the account sees the new one without a
 *   reload. Nothing else on the page shows the name, so it doesn't reload
 *   the account (which would wipe the confirmation). ISSUE-015 fills the
 *   flag slot (.profile-flag) with the upload component, which the admin
 *   panel reuses (ISSUE-024). Text goes in as text nodes, never as HTML
 *   (util.js's createElement).
 */

import { DEFAULT_AVATAR_URL, avatarUrl, createElement as create } from './util.js';
import { VIEW } from './router.js';
import { REGISTRATION_MESSAGE, RSVP_CHOICES, fieldError, showFieldErrors, validateCountry, validateName } from './registration.js';

/** The table, and the columns the page reads: all readable by members (002_rls.sql), so no select=*. */
const USERS_TABLE = 'users';
export const PROFILE_COLUMNS = 'id,name,country,flag_url,rsvp';

/** The columns this page may change. flag_url is ISSUE-015's; nothing else is a member's to change. */
const EDITABLE_FIELDS = Object.freeze(['name', 'country', 'rsvp']);

/** users.rsvp before the member has answered (SPEC § Required Fields). */
const RSVP_NO_RESPONSE = 'no_response';

/** Every value users.rsvp can hold: the two choices, and "no response" kept as it is. */
const RSVP_VALUES = new Set([...RSVP_CHOICES.map((choice) => choice.value), RSVP_NO_RESPONSE]);

/** Everything the page can tell a member. Name and country errors are REGISTRATION_MESSAGE's. */
export const PROFILE_MESSAGE = Object.freeze({
  LOADING: 'Loading your profile…',
  LOAD_FAILED: "Couldn't load your profile. Check your internet connection, then try again.",
  // Only reachable if something other than the two choices is sent: the form can't produce one.
  RSVP_INVALID: REGISTRATION_MESSAGE.RSVP_REQUIRED,
  RSVP_UNANSWERED: "You haven't said yet.",
  RSVP_ANSWERED: 'You can change your answer any time.',
  NO_EMAIL: 'No email address on this sign-in.',
  SAVED: 'Saved.',
  SAVED_WITH_CLAIM: 'Saved. Your country claim is on the activity feed.',
  NO_CHANGES: "Nothing to save: you haven't changed anything.",
  SAVE_FAILED: "Couldn't save your changes. Check your internet connection, then try again.",
});

/** The feedback line's tones: styles.css colours its bar by them. */
const TONE = Object.freeze({ SUCCESS: 'success', ERROR: 'error', INFO: 'info' });

/** The submit button, and what it says while saving. */
const SUBMIT_LABEL = 'Save changes';
const SUBMIT_BUSY_LABEL = 'Saving…';

/** The flag slot's image size in pixels, so the card doesn't jump as it loads. Matches .profile-flag-image. */
const FLAG_SIZE_PX = 64;

/** ids inside the page. Only one profile page is ever showing. */
const ID = Object.freeze({
  HEADING: 'profile-heading',
  NAME: 'profile-name',
  NAME_HINT: 'profile-name-hint',
  NAME_ERROR: 'profile-name-error',
  RSVP_HINT: 'profile-rsvp-hint',
  RSVP_ERROR: 'profile-rsvp-error',
  COUNTRY: 'profile-country',
  COUNTRY_HINT: 'profile-country-hint',
  COUNTRY_ERROR: 'profile-country-error',
});

/* ------------------------------------------------------------------------- */
/* Rules                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Checks the form before anything is sent. The database checks the same
 * rules again (001_schema.sql).
 *
 * @param {{name?: *, country?: *, rsvp?: *}} fields  What the member entered.
 * @returns {{ok: true, value: {name: string, rsvp: string, country: string|null}}
 *   |{ok: false, errors: {name?: string, rsvp?: string, country?: string}}}
 *   The cleaned-up values (trimmed; a blank country is null), or a message per field to fix.
 */
export function validateProfile({ name, country, rsvp } = {}) {
  const errors = {};

  const cleanName = validateName(name);
  if (cleanName.error) {
    errors.name = cleanName.error;
  }

  if (!RSVP_VALUES.has(rsvp)) {
    errors.rsvp = PROFILE_MESSAGE.RSVP_INVALID;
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

/**
 * What to send: the editable fields whose value differs from the saved row.
 * Anything else in either argument (role, email, is_active, …) is ignored,
 * and so is a field `value` leaves out.
 *
 * @param {object} saved  The row as last loaded or saved. A missing column counts as null.
 * @param {object} value  From validateProfile().
 * @returns {{name?: string, country?: string|null, rsvp?: string}}  Empty when nothing changed.
 */
export function buildProfileUpdate(saved, value) {
  const update = {};
  for (const field of EDITABLE_FIELDS) {
    if (value?.[field] === undefined) {
      continue; // Not given, so not changed: never send a null the member didn't ask for.
    }
    if (value[field] !== (saved?.[field] ?? null)) {
      update[field] = value[field];
    }
  }
  return update;
}

/* ------------------------------------------------------------------------- */
/* The database                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Reads the member's own profile.
 *
 * @param {object} client  The Supabase client.
 * @param {string} memberId  users.id (account.profile.id).
 * @returns {Promise<{id: string, name: string, country: string|null, flag_url: string|null, rsvp: string}>}
 * @throws The PostgREST error as it came, or an Error if there's no row to read.
 */
export async function loadProfile(client, memberId) {
  const { data, error } = await client.from(USERS_TABLE).select(PROFILE_COLUMNS).eq('id', memberId).maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    // RLS hides the row (the member was just deactivated) or it's gone: either way, nothing to edit.
    throw new Error(`Profile: no readable profile for member ${memberId}.`);
  }
  return data;
}

/**
 * Saves changes to the member's own profile and returns the saved row.
 *
 * @param {object} client  The Supabase client.
 * @param {string} memberId  users.id.
 * @param {object} update  From buildProfileUpdate(): only name, country and rsvp.
 * @returns {Promise<object>}  The row as saved, with PROFILE_COLUMNS.
 * @throws The PostgREST error as it came, or an Error if no row was updated.
 */
export async function saveProfile(client, memberId, update) {
  const { data, error } = await client.from(USERS_TABLE).update(update).eq('id', memberId).select(PROFILE_COLUMNS).maybeSingle();
  if (error) {
    throw error;
  }
  if (!data) {
    // See SAVING in the header: RLS makes a refused update match no row rather than fail.
    throw new Error(`Profile: the update for member ${memberId} changed no row.`);
  }
  return data;
}

/* ------------------------------------------------------------------------- */
/* The page                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The profile page. Shows "Loading your profile…" until the row arrives,
 * then the card; a failed load shows Try again.
 *
 * @param {object} context  From app.js's view context.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client.
 * @param {{session?: object, profile: {id: string, name: string}}} context.account  The signed-in member.
 * @returns {HTMLElement}  A <section data-view="profile">.
 */
export function renderProfile({ doc, client, account }) {
  const body = create(doc, 'div', { class: 'profile-body' });

  const load = async () => {
    body.replaceChildren(create(doc, 'p', { class: 'profile-status', role: 'status' }, PROFILE_MESSAGE.LOADING));
    let row;
    try {
      row = await loadProfile(client, account.profile.id);
    } catch (error) {
      console.error("Profile: couldn't load the member's profile.", error);
      body.replaceChildren(renderLoadFailed(doc, load));
      return;
    }
    body.replaceChildren(
      create(
        doc,
        'div',
        { class: 'profile-card' },
        renderFlagSlot(doc, row.flag_url),
        renderEmail(doc, account.session?.user?.email),
        renderForm(doc, { client, account, row })
      )
    );
  };
  load();

  return create(
    doc,
    'section',
    { class: 'profile', 'data-view': VIEW.PROFILE, 'aria-labelledby': ID.HEADING },
    // tabindex="-1": app.js moves focus to a view's heading after navigation.
    create(doc, 'h1', { id: ID.HEADING, tabindex: '-1' }, 'Your profile'),
    body
  );
}

/** "Couldn't load your profile", with Try again. role="alert": announced as it appears. */
function renderLoadFailed(doc, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, 'Try again');
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'profile-load-error', role: 'alert' }, create(doc, 'p', {}, PROFILE_MESSAGE.LOAD_FAILED), button);
}

/** The flag, or the default avatar, and a marker until ISSUE-015 adds the upload here. */
function renderFlagSlot(doc, flagUrl) {
  const src = avatarUrl(flagUrl);
  return create(
    doc,
    'div',
    { class: 'profile-flag' },
    create(doc, 'img', {
      class: 'profile-flag-image',
      src,
      alt: src === DEFAULT_AVATAR_URL ? 'No flag yet: the default picture' : 'Your flag',
      width: FLAG_SIZE_PX,
      height: FLAG_SIZE_PX,
    }),
    create(
      doc,
      'div',
      { class: 'profile-flag-text' },
      create(doc, 'p', { class: 'login-label' }, 'Flag'),
      create(doc, 'p', { class: 'login-hint' }, 'Your flag is your picture everywhere on the site.'),
      // Same marker as app.js's placeholders, so the unbuilt part can't go unnoticed.
      create(doc, 'p', { class: 'placeholder' }, '[Placeholder: uploading a flag, built in ISSUE-015]')
    )
  );
}

/** The sign-in address, as text: it can't be edited, so it isn't an input. */
function renderEmail(doc, email) {
  return create(
    doc,
    'div',
    { class: 'registration-field profile-email-field' },
    create(doc, 'p', { class: 'login-label' }, 'Email'),
    create(doc, 'p', { class: 'profile-email' }, email || PROFILE_MESSAGE.NO_EMAIL),
    create(doc, 'p', { class: 'login-hint' }, "The address you sign in with. Only the host can see it, and it can't be changed here.")
  );
}

/**
 * The form: name, "Are you coming?", country, Save. It reuses the
 * registration form's layout and field-error handling (registration.js).
 */
function renderForm(doc, { client, account, row }) {
  let saved = { ...row };

  const nameInput = create(doc, 'input', {
    id: ID.NAME,
    class: 'login-input',
    type: 'text',
    name: 'name',
    autocomplete: 'name',
    required: true,
    'aria-describedby': ID.NAME_HINT,
  });

  const radios = RSVP_CHOICES.map(({ value }) => create(doc, 'input', { id: `profile-rsvp-${value}`, type: 'radio', name: 'rsvp', value }));
  const rsvpHint = create(doc, 'p', { id: ID.RSVP_HINT, class: 'login-hint' });
  const rsvpError = fieldError(doc, ID.RSVP_ERROR);
  const rsvpFieldset = create(
    doc,
    'fieldset',
    { class: 'registration-rsvp', 'aria-describedby': ID.RSVP_HINT },
    create(doc, 'legend', { class: 'login-label' }, 'Are you coming?'),
    rsvpHint,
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
  // role="status": a confirmation or a failure is read out without interrupting.
  const feedback = create(doc, 'p', { class: 'login-feedback profile-feedback', role: 'status' });

  // Each field, in the order the form shows them (registration.js's showFieldErrors).
  const fields = [
    { key: 'name', error: nameError, described: nameInput, hintId: ID.NAME_HINT, invalid: [nameInput], focus: nameInput },
    { key: 'rsvp', error: rsvpError, described: rsvpFieldset, hintId: ID.RSVP_HINT, invalid: radios, focus: radios[0] },
    { key: 'country', error: countryError, described: countryInput, hintId: ID.COUNTRY_HINT, invalid: [countryInput], focus: countryInput },
  ];

  /** Puts a row's values in the form: on first show, and after each save. */
  const fill = ({ name, country, rsvp }) => {
    nameInput.value = name ?? '';
    countryInput.value = country ?? '';
    for (const radio of radios) {
      radio.checked = radio.value === rsvp;
    }
    rsvpHint.textContent = radios.some((radio) => radio.checked) ? PROFILE_MESSAGE.RSVP_ANSWERED : PROFILE_MESSAGE.RSVP_UNANSWERED;
  };

  const setBusy = (busy) => {
    submit.disabled = busy;
    submit.textContent = busy ? SUBMIT_BUSY_LABEL : SUBMIT_LABEL;
    if (busy) {
      submit.setAttribute('aria-busy', 'true');
    } else {
      submit.removeAttribute('aria-busy');
    }
  };

  const setFeedback = (text = '', tone = null) => {
    feedback.textContent = text;
    if (tone) {
      feedback.dataset.tone = tone;
    } else {
      delete feedback.dataset.tone;
    }
  };

  // novalidate: the browser's own bubbles differ in every browser and some
  // screen readers miss them, so the form checks itself (as registration's does).
  const form = create(
    doc,
    'form',
    { class: 'registration-form profile-form', novalidate: true },
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.NAME }, 'Your name'),
      nameInput,
      create(doc, 'p', { id: ID.NAME_HINT, class: 'login-hint' }, 'How the other guests see you.'),
      nameError
    ),
    rsvpFieldset,
    create(
      doc,
      'div',
      { class: 'registration-field' },
      create(doc, 'label', { class: 'login-label', for: ID.COUNTRY }, 'Country (optional)'),
      countryInput,
      create(
        doc,
        'p',
        { id: ID.COUNTRY_HINT, class: 'login-hint' },
        'The country you represent: real or made up. A new country shows on the activity feed. Leave it blank for none.'
      ),
      countryError
    ),
    submit,
    feedback
  );

  // A "Saved." no longer describes the form once the member edits it again.
  form.addEventListener('input', () => {
    setFeedback();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault(); // Never a real form submission: the page would reload.
    if (submit.disabled) {
      return; // Already saving.
    }
    const checked = validateProfile({
      name: nameInput.value,
      country: countryInput.value,
      // Neither choice ticked means still unanswered, which saving other changes keeps.
      rsvp: radios.find((radio) => radio.checked)?.value ?? saved.rsvp ?? RSVP_NO_RESPONSE,
    });
    setFeedback();
    showFieldErrors(fields, checked.ok ? {} : checked.errors);
    if (!checked.ok) {
      return;
    }

    const update = buildProfileUpdate(saved, checked.value);
    if (Object.keys(update).length === 0) {
      fill(saved); // Tidies stray spaces, which aren't a change.
      setFeedback(PROFILE_MESSAGE.NO_CHANGES, TONE.INFO);
      return;
    }

    setBusy(true);
    try {
      saved = await saveProfile(client, account.profile.id, update);
    } catch (error) {
      // What was typed stays in the form, so trying again is one press.
      console.error("Profile: couldn't save the member's changes.", error);
      setBusy(false);
      setFeedback(PROFILE_MESSAGE.SAVE_FAILED, TONE.ERROR);
      return;
    }
    setBusy(false);
    fill(saved);
    account.profile.name = saved.name; // See HOW IT FITS in the header.
    // The trigger logs a claim only for a new, non-blank country.
    setFeedback(update.country ? PROFILE_MESSAGE.SAVED_WITH_CLAIM : PROFILE_MESSAGE.SAVED, TONE.SUCCESS);
  });

  fill(saved);
  return form;
}
