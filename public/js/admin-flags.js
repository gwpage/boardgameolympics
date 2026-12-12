/**
 * admin-flags.js: the admin's Flags panel at #/admin/flags (ISSUE-037,
 * ADR-046; SPEC § Admin Panel → Flag Export): download every guest's flag
 * for this year as one ZIP file.
 *
 * FILE LAYOUT
 *   One file per admin panel (SPEC § Project Structure, ADR-041). admin.js
 *   is the admin page's shell (ADR-034) and imports this panel's render
 *   function into its ADMIN_PANELS entry. The ZIP format itself is zip.js.
 *
 * WHAT IT SHOWS
 *   When it opens: a line naming the year and saying to download before
 *   Start New Year, how many guests have a flag, the Download all flags
 *   button, and the active guests who have no flag yet, with their RSVP,
 *   each linked to their page on the Users panel (where the admin can add
 *   one for them). Pressing the button fetches each flag, showing "12 of 30"
 *   as it goes, then saves board-game-olympics-flags-<year>.zip and says
 *   how many flags it holds, with "Save it again" in case the browser didn't
 *   save it. Flags that couldn't be included are listed with the reason.
 *
 * WHO'S IN IT (selectFlagGuests)
 *   "This year's flags" are the flag_urls on profiles now: Start New Year
 *   (ISSUE-028) clears them, so a past year's flags can't be exported here.
 *   Every active guest (is_active) with a flag is fetched: the admin too,
 *   and whatever their RSVP, because the flags are for the event's signs and
 *   slides, not a head count. Active guests without one are listed as
 *   missing. Removed guests are neither.
 *
 * FETCHING A FLAG (fetchFlags)
 *   1. Where it is: flags.js's flagPathFromUrl(flag_url, id), the same rule
 *      that decides which files the flag picker may delete. It gives the
 *      path in the bucket only for a file flags.js could have made, in that
 *      guest's own folder. Anything else (an image elsewhere on the web,
 *      another guest's file) "isn't in the site's own flag storage": it's
 *      listed, never fetched. Keep this rule in flags.js, not here: ISSUE-033
 *      changes flag URLs to go through the site's own /api, and flags.js
 *      reads both forms.
 *   2. The URL fetched is the client's getPublicUrl(path), not the stored
 *      flag_url, so it always goes wherever this client sends storage
 *      requests: straight to Supabase on dev, through /api once ISSUE-033 is
 *      in. A stored URL of either form works.
 *   3. fetch() with no credentials (the files are public, ADR-018) and no
 *      cache: a copy the page's own <img> tags left in the cache can lack
 *      the CORS header a fetch() from another origin needs.
 *   4. The type comes from the first bytes (JPEG or PNG), never from the
 *      path's extension or the server's Content-Type. Anything else is
 *      listed as "isn't a JPEG or PNG".
 *   One at a time, in the guest list's order. A flag is at most 2 MB, so 50
 *   of them is at most about 100 MB held in memory while the ZIP is built;
 *   in practice far less. A flag that fails is listed and the rest carry on.
 *   If none could be fetched at all, no ZIP is saved.
 *
 * FILE NAMES (flagFileName, numberDuplicateNames)
 *   "<Country> - <Name>.<ext>", e.g. "Genovia - Casey Jones.png", or
 *   "No country - <Name>.<ext>". Each part is made safe for Windows and
 *   macOS: / \ : * ? " < > | and control characters become _, leading and
 *   trailing dots and spaces go, and it's cut to 50 characters. Accents
 *   stay, in their composed form. Names that differ only in case (or only
 *   in how an accent is encoded) count as the same, as on Windows and
 *   macOS: the second gets " (2)", the third " (3)". Windows' reserved
 *   names (CON, NUL…) can't occur: every name has " - " in it.
 *   If a name would still be too long for macOS (255 bytes in UTF-8,
 *   reachable only with long names in Chinese, Japanese or emoji), the
 *   longer part is cut further. The Boss chose this, and SPEC says so
 *   (2026-12-07).
 *
 * MISSING-FLAGS.TXT (buildMissingFlagsText)
 *   The ZIP's last file: who has no flag (with country and RSVP), then whose
 *   flag couldn't be included and why. Each says so when it's no one.
 *   UTF-8 with a byte order mark and Windows line endings, so TextEdit,
 *   Quick Look and Notepad all show the accents and the lines right.
 *
 * SAVING (saveBlob)
 *   The ZIP is a Blob. A hidden link to an object URL (blob:…) with the
 *   download attribute is clicked, which saves it rather than opening it.
 *   The URL is kept for "Save it again" and released when the admin leaves
 *   the panel or makes a new ZIP. A Content Security Policy doesn't block
 *   this: following a link is navigation, not a fetch, so it needs nothing
 *   in connect-src or img-src (checked under the real CSP, ADR-046).
 *
 * SECURITY
 *   Only the admin reaches this panel, but that's convenience (admin.js).
 *   admin_list_users() checks for an active admin itself (ADR-015). The flag
 *   files are public URLs anyway (ADR-018). Names and countries go into the
 *   page as text, never as HTML (util.js's createElement), and into file
 *   names only after safeFileNamePart. Nothing is written to the database.
 *
 * HOW IT FITS
 *   admin.js's ADMIN_PANELS entry for `flags` calls renderFlagsPanel() with
 *   app.js's view context plus the subpath. The shell draws the card and its
 *   "Flags" heading (h2); the sections here use h3. It uses flags.js's
 *   FLAG_BUCKET and flagPathFromUrl, zip.js's buildZip, and the login
 *   panel's button and feedback styles (styles.css).
 */

import { createElement as create } from './util.js';
import { FLAG_BUCKET, flagPathFromUrl } from './flags.js';
import { buildZip } from './zip.js';

/* ------------------------------------------------------------------------- */
/* Constants                                                                 */
/* ------------------------------------------------------------------------- */

const LIST_USERS_RPC = 'admin_list_users';
const CURRENT_YEAR_RPC = 'current_event_year';

/** What the panel reads from admin_list_users(): no email addresses, which it has no use for. */
export const FLAG_EXPORT_COLUMNS = 'id,name,country,flag_url,rsvp,is_active';

/** The list of who's missing, inside the ZIP. */
export const MISSING_FLAGS_FILE = 'missing-flags.txt';

/** The ZIP's name is this, the year, then ZIP_EXTENSION: board-game-olympics-flags-2026.zip. */
const ZIP_NAME_PREFIX = 'board-game-olympics-flags-';
const ZIP_EXTENSION = '.zip';

/** Each of a file name's two parts (country, name) is cut to this many characters (SPEC). */
export const MAX_NAME_PART_LENGTH = 50;

/**
 * macOS (APFS) allows 255 bytes of UTF-8 in a file name; Windows, 255
 * UTF-16 units, which is never fewer characters. Room is kept for a
 * duplicate's number, up to " (999)".
 */
const MAX_FILE_NAME_BYTES = 255;
const DUPLICATE_NUMBER_ROOM = ' (999)'.length;

/** Between the country and the name in a file name. */
const NAME_SEPARATOR = ' - ';

/** A file name's first part when the guest has no country yet (SPEC). */
const NO_COUNTRY_PART = 'No country';

/** What an unsafe character becomes, and what a part that would be empty is. */
const SAFE_REPLACEMENT = '_';

/**
 * Characters Windows refuses in file names (macOS refuses "/" and treats
 * ":" oddly), and control characters (\p{Cc}: U+0000–U+001F and
 * U+007F–U+009F), which could break a line or hide in a name.
 */
const UNSAFE_FILE_NAME_CHARACTERS = /[/\\:*?"<>|\p{Cc}]/gu;

/** Leading and trailing dots and spaces: Windows drops trailing ones, and a leading dot hides a file on a Mac. */
const EDGE_DOTS_AND_SPACES = /^[. ]+|[. ]+$/g;

/** Control characters in missing-flags.txt's lines become a space, so a name can't add a line. */
const CONTROL_CHARACTERS = /\p{Cc}/gu;

/** missing-flags.txt: Windows line endings, and a UTF-8 byte order mark (see the header). */
const TEXT_LINE_END = '\r\n';
const UTF8_BOM = '﻿';

/**
 * How each kind of flag starts, and the extension it's saved with. The same
 * signatures as flags.js's upload check (FLAG_FORMATS there), which isn't
 * exported, so they're repeated here.
 */
const IMAGE_SIGNATURES = Object.freeze([
  Object.freeze({ extension: 'jpg', bytes: Object.freeze([0xff, 0xd8, 0xff]) }),
  Object.freeze({ extension: 'png', bytes: Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }),
]);

/**
 * Public files need no cookies; "no-store" skips the browser's cache, whose
 * copy (from an <img>) may lack the CORS header (see FETCHING A FLAG).
 */
const FETCH_OPTIONS = Object.freeze({ credentials: 'omit', cache: 'no-store' });

/** Why a flag was left out of the ZIP. */
export const FLAG_FAILURE = Object.freeze({
  DOWNLOAD: 'download', // fetch() failed, or the server answered with an error
  NOT_IMAGE: 'not_image', // its first bytes aren't a JPEG's or a PNG's
  NOT_OURS: 'not_ours', // flagPathFromUrl found no file of the site's own for it
});

/** A guest's page on the Users panel (admin-users.js). */
const personHash = (id) => `#/admin/users/${id}`;

/** id of the missing list's heading, which names its section. One panel shows at a time. */
const MISSING_HEADING_ID = 'admin-flags-missing-heading';
const FAILURES_HEADING_ID = 'admin-flags-failures-heading';

const plural = (count, one, many) => (count === 1 ? one : many);

/** The panel's words, and missing-flags.txt's. */
export const FLAGS_TEXT = Object.freeze({
  LOADING: 'Loading the guest list…',
  LOAD_FAILED: "Couldn't load the guest list. Check your internet connection, then try again.",
  TRY_AGAIN: 'Try again',
  INTRO: (year) =>
    `Download every guest's flag for ${year} as one ZIP file. Each file is named for the guest's country and name, such as "Genovia - Casey Jones.png".`,
  BEFORE_NEW_YEAR: "Download them before Start New Year: it clears every guest's flag, and past years' flags can't be downloaded here.",
  HAVE_FLAGS: (count) => `${count} ${plural(count, 'guest has', 'guests have')} a flag.`,
  NONE_HAVE_FLAGS: "No one has a flag yet, so there's nothing to download.",
  DOWNLOAD: 'Download all flags',
  NOTHING_TO_DOWNLOAD: 'No flags to download',
  DOWNLOADING: 'Downloading…',
  // Reads right while it works and once it's done, when it stays on the page.
  PROGRESS: (done, total) => `Flags downloaded: ${done} of ${total}`,
  SAVED: (fileName, count) => `Saved ${fileName}, with ${count} ${plural(count, 'flag', 'flags')}.`,
  SAVE_AGAIN: 'Save it again',
  SAVE_AGAIN_HINT: "If your browser didn't save it, or you want another copy.",
  NOTHING_SAVED: 'None of the flags could be included, so no ZIP file was saved. The list below says why.',
  NOTHING_SAVED_OFFLINE: 'None of the flags could be downloaded, so no ZIP file was saved. Check your internet connection, then try again.',
  EXPORT_FAILED: "Something went wrong making the ZIP file, so nothing was saved. Try again; if it keeps happening, the browser console says what failed.",
  LEFT_OUT_HEADING: (count) => `${count} ${plural(count, "flag couldn't", "flags couldn't")} be included`,
  LEFT_OUT_HINT: "Open someone's page to see their flag, or upload it again.",
  MISSING_HEADING: (count) => `No flag yet (${count})`,
  MISSING_HINT: "Active guests who haven't uploaded a flag. Open someone's page to add one for them.",
  EVERYONE_HAS_ONE: 'Everyone on the guest list has a flag.',
  NO_COUNTRY: 'No country',
  /** How each users.rsvp value reads, as on the Users panel. */
  RSVP: Object.freeze({ attending: 'Coming', not_attending: 'Not coming', no_response: 'No answer' }),
  /** Why a flag was left out, as the end of a sentence: "Casey Jones, Genovia: couldn't be downloaded". */
  FAILURE: Object.freeze({
    [FLAG_FAILURE.DOWNLOAD]: "couldn't be downloaded",
    [FLAG_FAILURE.NOT_IMAGE]: "isn't a JPEG or PNG",
    [FLAG_FAILURE.NOT_OURS]: "isn't in the site's own flag storage",
  }),
  // missing-flags.txt
  FILE_TITLE: (year) => `Board Game Olympics ${year}: flags missing from this ZIP`,
  FILE_NO_COUNTRY: 'no country',
  FILE_MISSING_HEADING: 'No flag yet:',
  FILE_NONE_MISSING: 'No one: every guest has uploaded a flag.',
  FILE_LEFT_OUT_HEADING: "Has a flag, but it couldn't be included:",
  FILE_NONE_LEFT_OUT: 'No one: every flag is in this ZIP.',
});

const textEncoder = new TextEncoder();

/* ------------------------------------------------------------------------- */
/* Who's in it                                                               */
/* ------------------------------------------------------------------------- */

/** Whether a value has text in it, not just spaces. */
function hasText(value) {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * Splits the guest list into who's fetched and who's listed as missing
 * (WHO'S IN IT in the header). Keeps the order it was given.
 *
 * @param {object[]} guests  Rows from admin_list_users(), with at least is_active and flag_url.
 * @returns {{withFlag: object[], missing: object[]}}
 *   withFlag: active guests with a flag_url. missing: active guests without one.
 */
export function selectFlagGuests(guests) {
  // === true, so a row missing the column never counts as active.
  const active = guests.filter((guest) => guest.is_active === true);
  return {
    withFlag: active.filter((guest) => hasText(guest.flag_url)),
    missing: active.filter((guest) => !hasText(guest.flag_url)),
  };
}

/**
 * The year and the guest list, asked for together.
 *
 * @param {object} client  The Supabase client, signed in as the admin.
 * @returns {Promise<{year: number, guests: object[]}>}  Guests with FLAG_EXPORT_COLUMNS, sorted by name.
 * @throws The PostgREST error as it came (42501 for anyone but an active
 *   admin), or a TypeError if the year isn't a whole number.
 */
export async function loadFlagGuests(client) {
  const [yearAnswer, listAnswer] = await Promise.all([client.rpc(CURRENT_YEAR_RPC), client.rpc(LIST_USERS_RPC).select(FLAG_EXPORT_COLUMNS)]);
  if (listAnswer.error) {
    throw listAnswer.error;
  }
  if (yearAnswer.error) {
    throw yearAnswer.error;
  }
  if (!Number.isInteger(yearAnswer.data)) {
    // The year goes into the ZIP's name; a guess could overwrite last year's file in the Downloads folder.
    throw new TypeError(`${CURRENT_YEAR_RPC}() should return a year, got ${JSON.stringify(yearAnswer.data)}`);
  }
  return { year: yearAnswer.data, guests: listAnswer.data ?? [] };
}

/* ------------------------------------------------------------------------- */
/* File names                                                                */
/* ------------------------------------------------------------------------- */

/** The ZIP's file name for an event year, e.g. "board-game-olympics-flags-2026.zip". */
export function flagZipName(year) {
  return `${ZIP_NAME_PREFIX}${year}${ZIP_EXTENSION}`;
}

/** How many bytes a string takes in UTF-8, as macOS counts a file name. */
function utf8Length(text) {
  return textEncoder.encode(text).length;
}

/** Drops leading and trailing dots and spaces. */
function trimDotsAndSpaces(text) {
  return text.replace(EDGE_DOTS_AND_SPACES, '');
}

/**
 * The first `count` characters. Counts code points, as Postgres counts the
 * name and country limits, so an emoji (two UTF-16 units) is never cut in half.
 */
function firstCharacters(text, count) {
  return [...text].slice(0, count).join('');
}

/**
 * One part of a file name (a country or a name) made safe for Windows and
 * macOS (FILE NAMES in the header): composed accents, unsafe and control
 * characters as "_", no dots or spaces at either end, at most 50
 * characters. A part left empty (it was all dots, say) becomes "_".
 *
 * @param {*} text  Usually a string; null and undefined count as empty.
 * @returns {string}  Never empty.
 */
export function safeFileNamePart(text) {
  const cleaned = trimDotsAndSpaces(
    String(text ?? '')
      .normalize('NFC')
      .trim()
      .replace(UNSAFE_FILE_NAME_CHARACTERS, SAFE_REPLACEMENT)
  );
  // Cutting can leave a space or dot at the new end, so trim again.
  const cut = trimDotsAndSpaces(firstCharacters(cleaned, MAX_NAME_PART_LENGTH));
  return cut === '' ? SAFE_REPLACEMENT : cut;
}

/** A part one character shorter, still with no dot or space at its end. */
function shortenPart(part) {
  const shorter = trimDotsAndSpaces([...part].slice(0, -1).join(''));
  return shorter === '' ? SAFE_REPLACEMENT : shorter;
}

/**
 * A flag's file name in the ZIP, before duplicates are numbered:
 * "<Country> - <Name>.<ext>", or "No country - <Name>.<ext>".
 *
 * @param {{country?: string|null, name?: string}} guest
 * @param {string} extension  'jpg' or 'png', from flagImageExtension().
 * @returns {string}  e.g. "Genovia - Casey Jones.png".
 */
export function flagFileName({ country, name } = {}, extension) {
  let countryPart = hasText(country) ? safeFileNamePart(country) : NO_COUNTRY_PART;
  let namePart = safeFileNamePart(name);
  const suffix = `.${extension}`;
  // macOS's 255-byte limit (see FILE NAMES): only long names in 3- and 4-byte letters get here.
  const budget = MAX_FILE_NAME_BYTES - DUPLICATE_NUMBER_ROOM - utf8Length(suffix);
  while (utf8Length(`${countryPart}${NAME_SEPARATOR}${namePart}`) > budget) {
    if (utf8Length(countryPart) >= utf8Length(namePart)) {
      countryPart = shortenPart(countryPart);
    } else {
      namePart = shortenPart(namePart);
    }
  }
  return `${countryPart}${NAME_SEPARATOR}${namePart}${suffix}`;
}

/**
 * What makes two file names "the same" on Windows and macOS: case doesn't
 * count, and macOS doesn't tell a composed accent (ë) from a decomposed one
 * (e + ¨) either.
 */
function sameNameKey(name) {
  return name.normalize('NFC').toLowerCase();
}

/** "A (2).png" from "A.png" and 2: the number goes before the extension. */
function numberedName(name, number) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${number})${name.slice(dot)}` : `${name} (${number})`;
}

/**
 * Numbers names that are the same ignoring case: the first keeps its name,
 * the second gets " (2)", the third " (3)". A number another name already
 * has is skipped, so no two names end up the same.
 *
 * @param {string[]} names  In the order the files go in.
 * @returns {string[]}  The names to use, in the same order.
 */
export function numberDuplicateNames(names) {
  // Every name as given is reserved first, so a numbered name never takes one a later file has.
  const reserved = new Set(names.map(sameNameKey));
  const used = new Set();
  return names.map((name) => {
    if (!used.has(sameNameKey(name))) {
      used.add(sameNameKey(name));
      return name;
    }
    for (let number = 2; ; number += 1) {
      const candidate = numberedName(name, number);
      const key = sameNameKey(candidate);
      if (!used.has(key) && !reserved.has(key)) {
        used.add(key);
        return candidate;
      }
    }
  });
}

/* ------------------------------------------------------------------------- */
/* Fetching                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The extension a flag's bytes call for: 'jpg' for a JPEG, 'png' for a PNG,
 * or null for anything else.
 *
 * @param {Uint8Array} bytes
 * @returns {'jpg'|'png'|null}
 */
export function flagImageExtension(bytes) {
  const match = IMAGE_SIGNATURES.find(({ bytes: signature }) => signature.every((byte, index) => bytes[index] === byte));
  return match?.extension ?? null;
}

/** "Casey Jones (1b1b…)", for the console. */
function describeGuest(guest) {
  return `${guest.name} (${guest.id})`;
}

/**
 * Fetches one guest's flag (FETCHING A FLAG in the header). Never throws.
 *
 * @returns {Promise<{ok: true, extension: string, data: Uint8Array}|{ok: false, reason: string}>}
 */
async function fetchOneFlag(bucket, guest, { fetch, signal }) {
  const path = flagPathFromUrl(guest.flag_url, guest.id);
  if (!path) {
    console.warn(`Flags: left out ${describeGuest(guest)}'s flag, which isn't in the site's own flag storage:`, guest.flag_url);
    return { ok: false, reason: FLAG_FAILURE.NOT_OURS };
  }
  // getPublicUrl() only builds the URL; it doesn't ask the server anything.
  const url = bucket.getPublicUrl(path).data.publicUrl;
  let data;
  try {
    const response = await fetch(url, { ...FETCH_OPTIONS, signal });
    if (!response.ok) {
      console.error(`Flags: couldn't download ${describeGuest(guest)}'s flag from ${url} (HTTP ${response.status}).`);
      return { ok: false, reason: FLAG_FAILURE.DOWNLOAD };
    }
    data = new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    if (!signal?.aborted) {
      // A network failure, or a missing CORS header (the browser reports both alike).
      console.error(`Flags: couldn't download ${describeGuest(guest)}'s flag from ${url}.`, error);
    }
    return { ok: false, reason: FLAG_FAILURE.DOWNLOAD };
  }
  const extension = flagImageExtension(data);
  if (!extension) {
    console.warn(`Flags: left out ${describeGuest(guest)}'s flag from ${url}: it isn't a JPEG or PNG.`);
    return { ok: false, reason: FLAG_FAILURE.NOT_IMAGE };
  }
  return { ok: true, extension, data };
}

/**
 * Fetches each guest's flag, one at a time, in order.
 *
 * @param {object} client  The Supabase client (only its storage URL is used).
 * @param {object[]} guests  From selectFlagGuests().withFlag.
 * @param {object} options
 * @param {typeof fetch} options.fetch  The browser's fetch(); tests pass a fake.
 * @param {(done: number, total: number) => void} [options.onProgress]  Called after each flag, failures included.
 * @param {AbortSignal|null} [options.signal]  Stops the fetching (the admin left the panel).
 * @returns {Promise<{flags: {guest: object, extension: string, data: Uint8Array}[],
 *   failures: {guest: object, reason: string}[]}|null>}
 *   Both in the guests' order; reason is one of FLAG_FAILURE. null if stopped.
 */
export async function fetchFlags(client, guests, { fetch, onProgress = () => {}, signal = null }) {
  const bucket = client.storage.from(FLAG_BUCKET);
  const flags = [];
  const failures = [];
  for (const [index, guest] of guests.entries()) {
    if (signal?.aborted) {
      return null;
    }
    const outcome = await fetchOneFlag(bucket, guest, { fetch, signal });
    if (signal?.aborted) {
      return null;
    }
    if (outcome.ok) {
      flags.push({ guest, extension: outcome.extension, data: outcome.data });
    } else {
      failures.push({ guest, reason: outcome.reason });
    }
    onProgress(index + 1, guests.length);
  }
  return { flags, failures };
}

/* ------------------------------------------------------------------------- */
/* The ZIP                                                                   */
/* ------------------------------------------------------------------------- */

/** Text from the database for one line of missing-flags.txt: no control characters, so no new lines. */
function oneLine(text) {
  return String(text ?? '').replace(CONTROL_CHARACTERS, ' ');
}

/** "Dana Wu, Freedonia" or "Priya Natarajan, no country". */
function personWithCountry(guest) {
  return `${oneLine(guest.name)}, ${hasText(guest.country) ? oneLine(guest.country) : FLAGS_TEXT.FILE_NO_COUNTRY}`;
}

/** How a users.rsvp value reads; an unexpected one as it is. */
function rsvpLabel(rsvp) {
  return FLAGS_TEXT.RSVP[rsvp] ?? oneLine(rsvp);
}

/**
 * missing-flags.txt's text (MISSING-FLAGS.TXT in the header), without the
 * byte order mark, which buildFlagZip adds.
 *
 * @param {object} lists
 * @param {number} lists.year
 * @param {object[]} lists.missing  Active guests with no flag (selectFlagGuests).
 * @param {{guest: object, reason: string}[]} lists.failures  From fetchFlags.
 * @returns {string}  Lines ending in CRLF.
 */
export function buildMissingFlagsText({ year, missing, failures }) {
  const missingLines = missing.length
    ? missing.map((guest) => `- ${personWithCountry(guest)} (RSVP: ${rsvpLabel(guest.rsvp)})`)
    : [FLAGS_TEXT.FILE_NONE_MISSING];
  const leftOutLines = failures.length
    ? failures.map(({ guest, reason }) => `- ${personWithCountry(guest)}: ${FLAGS_TEXT.FAILURE[reason]}`)
    : [FLAGS_TEXT.FILE_NONE_LEFT_OUT];
  const lines = [
    FLAGS_TEXT.FILE_TITLE(year),
    '',
    FLAGS_TEXT.FILE_MISSING_HEADING,
    ...missingLines,
    '',
    FLAGS_TEXT.FILE_LEFT_OUT_HEADING,
    ...leftOutLines,
  ];
  return lines.map((line) => `${line}${TEXT_LINE_END}`).join('');
}

/**
 * The ZIP: each fetched flag under its file name, then missing-flags.txt.
 * A flag's name always ends .jpg or .png, so it can never be
 * missing-flags.txt.
 *
 * @param {object} contents
 * @param {number} contents.year
 * @param {{guest: object, extension: string, data: Uint8Array}[]} contents.flags  From fetchFlags.
 * @param {object[]} contents.missing
 * @param {{guest: object, reason: string}[]} contents.failures
 * @param {Date} [contents.modified]  The files' date in the ZIP (default: now).
 * @returns {Blob}  application/zip.
 */
export function buildFlagZip({ year, flags, missing, failures, modified = new Date() }) {
  const names = numberDuplicateNames(flags.map((flag) => flagFileName(flag.guest, flag.extension)));
  const entries = flags.map((flag, index) => ({ name: names[index], data: flag.data }));
  entries.push({ name: MISSING_FLAGS_FILE, data: textEncoder.encode(`${UTF8_BOM}${buildMissingFlagsText({ year, missing, failures })}`) });
  return buildZip(entries, { modified });
}

/**
 * Saves a Blob as a file (SAVING in the header): clicks a hidden download
 * link to an object URL, then takes the link away.
 *
 * @param {Document} doc
 * @param {Blob} blob
 * @param {string} fileName  What the browser saves it as.
 * @returns {string}  The object URL, still valid; revoke it with URL.revokeObjectURL when done.
 */
export function saveBlob(doc, blob, fileName) {
  const url = URL.createObjectURL(blob);
  // In the page while it's clicked: Firefox ignores a click on a link that isn't.
  const link = create(doc, 'a', { href: url, download: fileName, hidden: true });
  doc.body.append(link);
  link.click();
  link.remove();
  return url;
}

/* ------------------------------------------------------------------------- */
/* The panel                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * The Flags panel. admin.js supplies the card and its "Flags" heading; the
 * sections here use <h3>.
 *
 * @param {object} context  admin.js's panel context: app.js's view context plus subpath.
 * @param {Document} context.doc
 * @param {object} context.client  The Supabase client, signed in as the admin.
 * @param {(callback: () => void) => void} [context.onLeave]
 * @param {object} [options]  Tests pass fakes.
 * @param {typeof fetch} [options.fetch]  Default: the browser's fetch().
 * @param {(blob: Blob, fileName: string) => string} [options.save]  Saves the ZIP and
 *   returns an object URL for "Save it again". Default: saveBlob.
 * @param {() => Date} [options.now]  The clock, for the files' date in the ZIP.
 * @returns {HTMLElement}  A div.admin-flags, for the shell's card.
 */
export function renderFlagsPanel(
  context,
  {
    fetch = (...args) => globalThis.fetch(...args),
    save = (blob, fileName) => saveBlob(context.doc, blob, fileName),
    now = () => new Date(),
  } = {}
) {
  const { doc, client, onLeave } = context;
  // What outlives a single press: whether the panel is still showing, the
  // download in progress, and the last ZIP's object URL.
  const session = { active: true, controller: null, savedUrl: null };
  onLeave?.(() => {
    session.active = false;
    session.controller?.abort();
    releaseSavedZip(session);
  });

  const content = create(doc, 'div', { class: 'admin-flags-content' });
  const load = async () => {
    content.replaceChildren(create(doc, 'p', { class: 'admin-flags-status', role: 'status' }, FLAGS_TEXT.LOADING));
    let loaded;
    try {
      loaded = await loadFlagGuests(client);
    } catch (error) {
      if (!session.active) {
        return; // The admin has moved on; this panel is no longer on the page.
      }
      console.error("Admin flags: couldn't load the guest list or the year.", error);
      content.replaceChildren(renderLoadFailed(doc, load));
      return;
    }
    if (session.active) {
      content.replaceChildren(...renderLoaded(doc, loaded, { client, fetch, save, now, session }));
    }
  };
  load();

  return create(doc, 'div', { class: 'admin-flags' }, content);
}

/** Frees the last ZIP's memory: its object URL kept it alive for "Save it again". */
function releaseSavedZip(session) {
  if (session.savedUrl) {
    URL.revokeObjectURL(session.savedUrl);
    session.savedUrl = null;
  }
}

/** "Couldn't load…", with Try again. role="alert": announced as it appears. */
function renderLoadFailed(doc, tryAgain) {
  const button = create(doc, 'button', { type: 'button', class: 'app-message-button' }, FLAGS_TEXT.TRY_AGAIN);
  button.addEventListener('click', () => {
    tryAgain();
  });
  return create(doc, 'div', { class: 'admin-flags-load-error', role: 'alert' }, create(doc, 'p', {}, FLAGS_TEXT.LOAD_FAILED), button);
}

/** The button's busy state: disabled, with "Downloading…", while it works. */
function setBusy(button, busy) {
  button.disabled = busy;
  button.textContent = busy ? FLAGS_TEXT.DOWNLOADING : FLAGS_TEXT.DOWNLOAD;
  if (busy) {
    button.setAttribute('aria-busy', 'true');
  } else {
    button.removeAttribute('aria-busy');
  }
}

/** The loaded panel: the intro, the count, the button, progress, the result, and who's missing. */
function renderLoaded(doc, { year, guests }, { client, fetch, save, now, session }) {
  const { withFlag, missing } = selectFlagGuests(guests);
  const nothing = withFlag.length === 0;

  const button = create(
    doc,
    'button',
    { type: 'button', class: 'login-submit admin-flags-download', disabled: nothing },
    nothing ? FLAGS_TEXT.NOTHING_TO_DOWNLOAD : FLAGS_TEXT.DOWNLOAD
  );
  // Kept on the page while empty, so screen readers are already listening when it speaks.
  const progress = create(doc, 'p', { class: 'admin-flags-progress', role: 'status' });
  // The bar says what the line says, so screen readers skip it.
  const meter = create(doc, 'progress', { class: 'admin-flags-meter', 'aria-hidden': 'true', hidden: true });
  // aria-live: what a press ends with is read out as it appears.
  const result = create(doc, 'div', { class: 'admin-flags-result', 'aria-live': 'polite' });

  const showProgress = (done, total) => {
    progress.textContent = FLAGS_TEXT.PROGRESS(done, total);
    meter.max = total;
    meter.value = done;
    meter.hidden = false;
  };

  const download = async () => {
    if (session.controller) {
      return; // Already working: the button is disabled, but a stray event shouldn't start a second run.
    }
    releaseSavedZip(session);
    result.replaceChildren();
    const controller = new AbortController();
    session.controller = controller;
    setBusy(button, true);
    showProgress(0, withFlag.length);
    try {
      const fetched = await fetchFlags(client, withFlag, { fetch, signal: controller.signal, onProgress: showProgress });
      if (!fetched || !session.active) {
        return; // Stopped: the admin left the panel.
      }
      result.replaceChildren(...renderResult(doc, { year, missing, fetched, save, now, session }));
    } catch (error) {
      // fetchFlags never throws, so this is building or saving the ZIP.
      console.error("Admin flags: couldn't make or save the ZIP file.", error);
      if (session.active) {
        result.replaceChildren(create(doc, 'p', { class: 'login-feedback admin-flags-nothing-saved', role: 'alert', 'data-tone': 'error' }, FLAGS_TEXT.EXPORT_FAILED));
      }
    } finally {
      session.controller = null;
      if (session.active) {
        setBusy(button, false);
      }
    }
  };
  button.addEventListener('click', () => {
    download();
  });

  return [
    create(doc, 'p', { class: 'admin-flags-intro' }, FLAGS_TEXT.INTRO(year)),
    create(doc, 'p', { class: 'login-hint admin-flags-warning' }, FLAGS_TEXT.BEFORE_NEW_YEAR),
    create(doc, 'p', { class: 'admin-flags-count' }, nothing ? FLAGS_TEXT.NONE_HAVE_FLAGS : FLAGS_TEXT.HAVE_FLAGS(withFlag.length)),
    create(doc, 'div', { class: 'admin-flags-action' }, button, progress, meter),
    result,
    renderMissing(doc, missing),
  ];
}

/**
 * What a finished press shows: the ZIP saved (with "Save it again") and any
 * flags left out, or, when no flag could be fetched, why nothing was saved.
 * Saving happens here, so it's only ever done with something to save.
 */
function renderResult(doc, { year, missing, fetched, save, now, session }) {
  const { flags, failures } = fetched;
  const leftOut = failures.length ? renderFailures(doc, failures) : null;
  if (flags.length === 0) {
    const offline = failures.some((failure) => failure.reason === FLAG_FAILURE.DOWNLOAD);
    return [
      create(
        doc,
        'p',
        { class: 'login-feedback admin-flags-nothing-saved', role: 'alert', 'data-tone': 'error' },
        offline ? FLAGS_TEXT.NOTHING_SAVED_OFFLINE : FLAGS_TEXT.NOTHING_SAVED
      ),
      leftOut,
    ].filter(Boolean);
  }

  const fileName = flagZipName(year);
  const zip = buildFlagZip({ year, flags, missing, failures, modified: now() });
  session.savedUrl = save(zip, fileName);
  return [
    create(doc, 'p', { class: 'login-feedback admin-flags-saved', 'data-tone': 'success' }, FLAGS_TEXT.SAVED(fileName, flags.length)),
    create(
      doc,
      'p',
      { class: 'admin-flags-again' },
      create(doc, 'a', { class: 'admin-flags-save-again', href: session.savedUrl, download: fileName }, FLAGS_TEXT.SAVE_AGAIN),
      create(doc, 'span', { class: 'login-hint' }, FLAGS_TEXT.SAVE_AGAIN_HINT)
    ),
    leftOut,
  ].filter(Boolean);
}

/** One person in a list: their name, linked to their page, then a detail line. */
function personItem(doc, guest, detail) {
  return create(
    doc,
    'li',
    { class: 'admin-flags-person', 'data-user-id': guest.id },
    create(doc, 'a', { class: 'admin-flags-person-name', href: personHash(guest.id) }, guest.name),
    create(doc, 'span', { class: 'admin-flags-person-detail' }, detail)
  );
}

/** A guest's country for the lists, or "No country". */
function countryLabel(guest) {
  return hasText(guest.country) ? guest.country : FLAGS_TEXT.NO_COUNTRY;
}

/** The flags left out of the ZIP, with why. */
function renderFailures(doc, failures) {
  return create(
    doc,
    'section',
    { class: 'admin-flags-failures', 'aria-labelledby': FAILURES_HEADING_ID },
    create(doc, 'h3', { id: FAILURES_HEADING_ID }, FLAGS_TEXT.LEFT_OUT_HEADING(failures.length)),
    create(doc, 'p', { class: 'login-hint' }, FLAGS_TEXT.LEFT_OUT_HINT),
    create(
      doc,
      'ul',
      { class: 'admin-flags-people' },
      ...failures.map(({ guest, reason }) => personItem(doc, guest, `${countryLabel(guest)} · ${FLAGS_TEXT.FAILURE[reason]}`))
    )
  );
}

/** The active guests without a flag, with their RSVP, or a line saying everyone has one. */
function renderMissing(doc, missing) {
  const body = missing.length
    ? [
        create(doc, 'p', { class: 'login-hint' }, FLAGS_TEXT.MISSING_HINT),
        create(
          doc,
          'ul',
          { class: 'admin-flags-people' },
          ...missing.map((guest) => personItem(doc, guest, `${countryLabel(guest)} · ${FLAGS_TEXT.RSVP[guest.rsvp] ?? guest.rsvp}`))
        ),
      ]
    : [create(doc, 'p', { class: 'admin-flags-everyone' }, FLAGS_TEXT.EVERYONE_HAS_ONE)];
  return create(
    doc,
    'section',
    { class: 'admin-flags-missing', 'aria-labelledby': MISSING_HEADING_ID },
    create(doc, 'h3', { id: MISSING_HEADING_ID }, FLAGS_TEXT.MISSING_HEADING(missing.length)),
    ...body
  );
}
