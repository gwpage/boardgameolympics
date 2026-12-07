/**
 * flags.js: uploading, replacing and removing a member's flag (ISSUE-015,
 * ADR-035; SPEC § Optional Fields, § Profile Rules, § File Storage).
 *
 * SPEC DEVIATION: SPEC § Project Structure puts flag upload in profile.js.
 * The admin's user editor (ISSUE-024) sets flags for other members with the
 * same component, so it lives here, where both can import it without the
 * admin panel depending on the profile page.
 *
 * WHAT A FLAG IS
 *   A JPEG or PNG of at most 2 MB (2,097,152 bytes), of any width and height
 *   (SPEC § Optional Fields). There was a 1024 × 1024 pixel limit until the
 *   Boss dropped it on 2026-12-06 (ISSUE-036): it turned away ordinary phone
 *   photos, and 2 MB already caps what's stored and downloaded. It's the
 *   member's picture everywhere on the site, always shown small and cropped
 *   to a circle by CSS. Without one they get the default avatar (util.js's
 *   avatarUrl).
 *
 * WHERE IT'S KEPT (ADR-018, db/migrations/003_storage.sql)
 *   - In the public `flags` bucket, at {member_id}/{epoch-ms}.{jpg|png}.
 *     member_id is users.id (the profile id), NOT the auth user id: the
 *     bucket's policies compare the first folder with current_member_id().
 *     Members may write only in their own folder; the admin, in any.
 *   - users.flag_url holds the file's public URL, from getPublicUrl(). The
 *     bucket is public, so anyone can load that URL; nobody can list the bucket.
 *
 * CHECKS BEFORE UPLOADING (checkFlagFile)
 *   1. The type is JPEG or PNG, as the browser reports it (validateFlagFile).
 *   2. It's at most 2 MB (validateFlagFile).
 *   3. Its first bytes really are a JPEG or PNG of that type. The browser
 *      guesses the type from the file name, so without this a GIF renamed
 *      to .png would be stored labelled as a PNG.
 *   4. The browser can decode it into a picture of at least 1 × 1 pixels
 *      (readImageSize, validateFlagDimensions). This is what catches a
 *      corrupt file, such as one cut short, whose first bytes are fine. Any
 *      width and height passes; see readImageSize for why it still decodes
 *      the whole picture rather than reading the size from the file's header.
 *   The bucket checks 1 and 2 again (allowed_mime_types, file_size_limit).
 *   Nothing on the server can check 3 or 4. Checking first means a clear
 *   message, and nothing sent.
 *
 * THE ORDER OF A CHANGE (uploadFlag, removeFlag)
 *   Upload the new file, then save its URL in flag_url, then delete the old
 *   file. So flag_url never points at a file that isn't there yet, or one
 *   that's already gone. If deleting the old file fails, the only cost is a
 *   file nobody uses (an orphan).
 *   - A failed upload changes nothing.
 *   - A failed save reads the row back, because "failed" can also mean the
 *     save landed and only its answer was lost on the way back:
 *       flag_url is the new URL   it landed: carry on as saved.
 *       flag_url is anything else it didn't: delete the new file, which
 *                                 nothing uses.
 *       can't tell                (offline, or Row Level Security hides the
 *                                 row) leave the new file. An orphan is
 *                                 harmless; deleting a file the row might
 *                                 point at isn't.
 *   - Removing clears flag_url first, then deletes the file.
 *   - Only a file in the member's own folder, with a name this module makes,
 *     is ever deleted (flagPathFromUrl). A flag_url pointing anywhere else
 *     (another member's file, an image elsewhere on the web) is left alone,
 *     even when the admin, who may delete in any folder, makes the change.
 *   - Each upload gets a new name (the time in milliseconds), so nothing is
 *     ever overwritten (no upsert), and browsers may cache each file for a year.
 *
 * THE COMPONENT (renderFlagUpload)
 *   The picture, a label and hint, "Upload a flag" (or "Replace flag"),
 *   "Remove flag", and a status line. profile.js puts it in the profile
 *   page's flag slot. ISSUE-024's admin user editor will put it in its edit
 *   form, with the other member's id and its own wording (`text`). Either
 *   way, onChange(newFlagUrl or null) tells the page after each change.
 *
 * SECURITY
 *   Row Level Security and the bucket's policies are the boundary (ADR-015,
 *   ADR-018). The checks here are for a friendly message, not protection.
 *   Text goes into the page as text (util.js's createElement), and the
 *   picture's src always goes through avatarUrl(), which allows only https://.
 *   Uploaded files are never shown from a blob: URL, so a Content Security
 *   Policy (ISSUE-030) needs nothing extra for this module.
 */

import { DEFAULT_AVATAR_URL, avatarUrl, createElement as create } from './util.js';

/* ------------------------------------------------------------------------- */
/* Limits and formats                                                        */
/* ------------------------------------------------------------------------- */

/** The storage bucket (db/migrations/003_storage.sql). */
export const FLAG_BUCKET = 'flags';

/**
 * 2 MB, as the bucket's file_size_limit counts it: 2,097,152 bytes. The only
 * size limit: there's no limit in pixels (SPEC § Optional Fields, ISSUE-036).
 */
export const MAX_FLAG_BYTES = 2 * 1024 * 1024;

/**
 * The types the bucket accepts (allowed_mime_types), the extension each is
 * saved with, and the bytes every such file starts with.
 */
const FLAG_FORMATS = Object.freeze({
  'image/jpeg': Object.freeze({ extension: 'jpg', signature: Object.freeze([0xff, 0xd8, 0xff]) }),
  'image/png': Object.freeze({ extension: 'png', signature: Object.freeze([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }),
});

/** The file input's accept list. It also tells a phone's photo picker to hand over a JPEG rather than, say, an iPhone's HEIC. */
export const FLAG_ACCEPT = Object.keys(FLAG_FORMATS).join(',');

/**
 * How long browsers may keep a flag file. A file's name never gets reused,
 * so a year is safe, and it saves loading every flag again on every visit.
 */
const FLAG_CACHE_SECONDS = String(365 * 24 * 60 * 60);

/** Where flag_url lives; members may read and update it on their own row (002_rls.sql). */
const USERS_TABLE = 'users';
const FLAG_COLUMNS = 'id,flag_url';

/** users.id is a uuid (ADR-012). Checked before it becomes part of a storage path. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The part of a public URL just before the object's path. getPublicUrl()
 * gives https://<project>.supabase.co/storage/v1/object/public/flags/<path>,
 * or /api/storage/v1/object/public/flags/<path> on the site's own address
 * once ISSUE-033's proxy is in place. Both end the same way.
 */
const PUBLIC_PATH_MARKER = `/object/public/${FLAG_BUCKET}/`;

/** A file name this module makes: the time in milliseconds and one of the extensions. */
const FLAG_FILE_NAME_PATTERN = new RegExp(`^\\d+\\.(${Object.values(FLAG_FORMATS).map((format) => format.extension).join('|')})$`);

/** For "2.1 MB" in messages. 1 MB is 1,048,576 bytes here, as in the bucket's limit. */
const BYTES_PER_MB = 1024 * 1024;
const MB_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const TENTHS = 10;

/** Between a number and its unit, so "2 MB" never breaks across two lines on a phone. */
const NO_BREAK_SPACE = '\u00a0';

/**
 * A size in MB to one decimal place, rounded UP, so a file one byte over
 * the limit reads "2.1 MB", never "2 MB".
 */
function formatMegabytes(bytes) {
  return `${MB_FORMAT.format(Math.ceil((bytes / BYTES_PER_MB) * TENTHS) / TENTHS)}${NO_BREAK_SPACE}MB`;
}

/** "2 MB", for the hint and the messages. */
const MAX_SIZE_TEXT = formatMegabytes(MAX_FLAG_BYTES);

/**
 * Why a file was refused. The same whoever's flag it is, so the admin's
 * editor uses them unchanged. None is about pixels: any width and height
 * is allowed (ISSUE-036).
 */
export const FLAG_MESSAGE = Object.freeze({
  NO_FILE: 'Choose a picture first.',
  WRONG_TYPE: 'Flags must be JPEG or PNG pictures. Choose a .jpg or .png file.',
  NOT_READABLE: "Couldn't read that file as a picture. Choose a JPEG or PNG.",
  TOO_BIG: (bytes) => `That picture is ${formatMegabytes(bytes)}. Flags can be at most ${MAX_SIZE_TEXT}, so choose a smaller one.`,
});

/**
 * The component's wording, for a member's own flag. The admin's editor
 * (ISSUE-024) passes replacements through renderFlagUpload's `text`; its
 * hint is this one with the opening changed, so it follows any change here.
 */
export const FLAG_TEXT = Object.freeze({
  LABEL: 'Flag',
  HINT: `Your flag is your picture everywhere on the site. JPEG or PNG, up to ${MAX_SIZE_TEXT}.`,
  ALT_FLAG: 'Your flag',
  ALT_DEFAULT: 'No flag yet: the default picture',
  CHOOSE: 'Upload a flag',
  REPLACE: 'Replace flag',
  REMOVE: 'Remove flag',
  UPLOADING: 'Uploading your flag…',
  REMOVING: 'Removing your flag…',
  UPLOADED: 'Flag saved.',
  REMOVED: 'Flag removed. You have the default picture now.',
  UPLOAD_FAILED: "Couldn't upload your flag. Check your internet connection, then try again.",
  SAVE_FAILED: "Couldn't save your new flag. Check your internet connection, then try again.",
  REMOVE_FAILED: "Couldn't remove your flag. Check your internet connection, then try again.",
});

/** Which step a change failed at: uploadFlag's and removeFlag's `problem`. */
export const FLAG_PROBLEM = Object.freeze({
  INVALID: 'invalid', // The file was refused before anything was sent; `message` says why.
  UPLOAD: 'upload', // The upload failed. Nothing changed.
  SAVE: 'save', // flag_url couldn't be saved (or cleared). The flag is as it was.
});

/** What a read-back says about a save that seemed to fail (see THE ORDER OF A CHANGE). */
const SAVE_OUTCOME = Object.freeze({ SAVED: 'saved', NOT_SAVED: 'not_saved', UNKNOWN: 'unknown' });

/* ------------------------------------------------------------------------- */
/* Checks                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * The checks that need only what the browser says about the file: its type
 * and size. Type first, so a big GIF is told it's the wrong kind of picture.
 *
 * @param {*} file  From a file input: a File (a Blob also works).
 * @returns {{ok: true, contentType: string}|{ok: false, error: string}}
 *   contentType is the type to declare when uploading.
 */
export function validateFlagFile(file) {
  if (!(file instanceof Blob)) {
    return { ok: false, error: FLAG_MESSAGE.NO_FILE };
  }
  if (!Object.hasOwn(FLAG_FORMATS, file.type)) {
    return { ok: false, error: FLAG_MESSAGE.WRONG_TYPE };
  }
  if (file.size > MAX_FLAG_BYTES) {
    return { ok: false, error: FLAG_MESSAGE.TOO_BIG(file.size) };
  }
  return { ok: true, contentType: file.type };
}

/**
 * Whether the decoded size is a real picture's: whole pixels, at least 1 × 1.
 * There's no upper limit: any width and height is fine (SPEC § Optional
 * Fields; the 1024 × 1024 limit went in ISSUE-036). This stays as a second
 * guard after the decode, so a file that somehow "decodes" to nothing is
 * refused as unreadable rather than uploaded.
 *
 * @param {{width: number, height: number}} size  From readImageSize().
 * @returns {{ok: true}|{ok: false, error: string}}
 */
export function validateFlagDimensions({ width, height } = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    return { ok: false, error: FLAG_MESSAGE.NOT_READABLE };
  }
  return { ok: true };
}

/**
 * A picture's width and height in pixels, decoded by the browser itself.
 *
 * createImageBitmap rather than an <img> with a blob: URL: it loads no URL,
 * so a Content Security Policy's img-src (ISSUE-030) can't block it.
 *
 * WHY IT DECODES THE WHOLE PICTURE (decided in ISSUE-036, ADR-035)
 *   Decoding briefly needs width × height × 4 bytes: about 48 MB for a
 *   12-megapixel phone photo, 96 MB for 24 megapixels. bitmap.close() hands
 *   it back at once. A current phone should cope; the Boss checks one on dev
 *   (tests/manual/test_015_flag_upload.md).
 *   Reading the size from the file's header instead (PNG's IHDR chunk,
 *   JPEG's SOF marker) would use almost no memory, but it was turned down:
 *   - With no pixel limit, the size itself no longer matters. What this
 *     check is for now is "is it really a picture?", and a header can't
 *     answer that: a file cut short keeps its header (the tests check one).
 *     So the decode would stay anyway, and the header reader would only add
 *     a JPEG marker parser to maintain.
 *   - Every page that shows the flag loads the same file and decodes it too,
 *     so a picture too big to decode here would be a burden there as well.
 *   If a real phone ever can't manage it, shrinking the picture in the
 *   browser before uploading is the better fix, since it would spare every
 *   viewer too. That would be an issue of its own.
 *   A picture the browser can't decode, for lack of memory or anything else,
 *   makes createImageBitmap reject, and checkFlagFile refuses it as unreadable.
 *
 * @param {Blob} blob
 * @returns {Promise<{width: number, height: number}>}
 * @throws (rejects) If the browser can't decode it as a picture.
 */
export async function readImageSize(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    return { width: bitmap.width, height: bitmap.height };
  } finally {
    bitmap.close(); // Frees the decoded pixels now rather than whenever garbage collection gets to them.
  }
}

/**
 * Every check, in order (see CHECKS BEFORE UPLOADING in the header). Never
 * throws: a file that can't be read is refused with a message.
 *
 * A file the member chose that turns out not to be a picture isn't logged:
 * it's their file, not a fault in the site, and the message tells them.
 *
 * @param {*} file  From a file input.
 * @returns {Promise<{ok: true, contentType: string}|{ok: false, error: string}>}
 */
export async function checkFlagFile(file) {
  const basic = validateFlagFile(file);
  if (!basic.ok) {
    return basic;
  }

  const { signature } = FLAG_FORMATS[basic.contentType];
  let head;
  try {
    head = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
  } catch {
    // The file was moved or deleted after it was chosen, say.
    return { ok: false, error: FLAG_MESSAGE.NOT_READABLE };
  }
  if (head.length < signature.length) {
    return { ok: false, error: FLAG_MESSAGE.NOT_READABLE }; // Empty, or cut short.
  }
  if (!signature.every((byte, index) => head[index] === byte)) {
    return { ok: false, error: FLAG_MESSAGE.WRONG_TYPE };
  }

  let size;
  try {
    size = await readImageSize(file);
  } catch {
    return { ok: false, error: FLAG_MESSAGE.NOT_READABLE };
  }
  const dimensions = validateFlagDimensions(size);
  return dimensions.ok ? basic : dimensions;
}

/* ------------------------------------------------------------------------- */
/* Paths                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Where a new flag goes in the bucket: {member_id}/{epoch-ms}.{ext}.
 *
 * @param {string} memberId  users.id of the member whose flag it is.
 * @param {string} contentType  'image/jpeg' or 'image/png', from validateFlagFile().
 * @param {Date} [date]  When it's uploaded (default: now). Tests pass a fixed one.
 * @returns {string}  e.g. '5d1c…0015/1739642400000.png'
 * @throws {TypeError} For a member id that isn't a uuid, another type, or an invalid date: never a bad path.
 */
export function buildFlagPath(memberId, contentType, date = new Date()) {
  if (typeof memberId !== 'string' || !UUID_PATTERN.test(memberId)) {
    throw new TypeError(`buildFlagPath: the member id must be a users.id uuid, got ${JSON.stringify(memberId)}`);
  }
  if (!Object.hasOwn(FLAG_FORMATS, contentType)) {
    throw new TypeError(`buildFlagPath: flags are ${FLAG_ACCEPT}, got ${JSON.stringify(contentType)}`);
  }
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TypeError('buildFlagPath: expected a valid Date');
  }
  return `${memberId}/${date.getTime()}.${FLAG_FORMATS[contentType].extension}`;
}

/**
 * The bucket path of a member's flag, worked out from its public URL: the
 * part after `/object/public/flags/`. Only a path this module could have
 * made, in that member's own folder, comes back. Anything else gives null,
 * which means "don't delete anything" (see THE ORDER OF A CHANGE).
 *
 * The URL parser resolves `..` and `%2e%2e` before the path is read, so a
 * crafted URL can't climb into another folder.
 *
 * @param {string|null|undefined} flagUrl  users.flag_url.
 * @param {string} memberId  users.id of the member it belongs to.
 * @returns {string|null}  e.g. '5d1c…0015/1700000000000.png'
 */
export function flagPathFromUrl(flagUrl, memberId) {
  if (typeof flagUrl !== 'string' || !URL.canParse(flagUrl)) {
    return null;
  }
  const { pathname } = new URL(flagUrl);
  const markerAt = pathname.indexOf(PUBLIC_PATH_MARKER);
  if (markerAt === -1) {
    return null;
  }
  const path = pathname.slice(markerAt + PUBLIC_PATH_MARKER.length);
  const [folder, fileName, ...more] = path.split('/');
  if (folder !== memberId || more.length > 0 || !FLAG_FILE_NAME_PATTERN.test(fileName ?? '')) {
    return null;
  }
  return path;
}

/* ------------------------------------------------------------------------- */
/* Changing the flag                                                         */
/* ------------------------------------------------------------------------- */

/**
 * Checks, uploads and saves a new flag, then deletes the old file. See THE
 * ORDER OF A CHANGE in the header. Never throws for a refused file or a
 * failed request: those come back as { ok: false }, already logged.
 *
 * Works for any member the caller may change: their own flag, or (for the
 * admin, ISSUE-024) anyone's. Row Level Security decides.
 *
 * @param {object} client  The Supabase client.
 * @param {object} options
 * @param {string} options.memberId  users.id of the member whose flag it is.
 * @param {File} options.file  From the file input.
 * @param {string|null} [options.currentFlagUrl]  Their flag_url now, whose file is deleted once the new one is saved.
 * @param {() => Date} [options.now]  The clock, for the file name. Tests pass a fixed one.
 * @returns {Promise<{ok: true, flagUrl: string}|{ok: false, problem: string, message?: string}>}
 *   problem is one of FLAG_PROBLEM; message (for INVALID only) says what's wrong with the file.
 * @throws {TypeError} Only for a memberId that isn't a uuid, which is a bug in the caller.
 */
export async function uploadFlag(client, { memberId, file, currentFlagUrl = null, now = () => new Date() } = {}) {
  const checked = await checkFlagFile(file);
  if (!checked.ok) {
    return { ok: false, problem: FLAG_PROBLEM.INVALID, message: checked.error };
  }

  const path = buildFlagPath(memberId, checked.contentType, now());
  const bucket = client.storage.from(FLAG_BUCKET);
  try {
    // contentType is declared explicitly (ADR-018). For a File, supabase-js
    // sends it as a form part with the file's own type instead; checkFlagFile
    // has made sure the two are the same, and that the bytes agree.
    const { error } = await bucket.upload(path, file, { contentType: checked.contentType, upsert: false, cacheControl: FLAG_CACHE_SECONDS });
    if (error) {
      throw error;
    }
  } catch (error) {
    console.error(`Flags: couldn't upload ${FLAG_BUCKET}/${path}. The flag is unchanged.`, error);
    return { ok: false, problem: FLAG_PROBLEM.UPLOAD };
  }

  // getPublicUrl() only builds the URL; it doesn't ask the server anything.
  const flagUrl = bucket.getPublicUrl(path).data.publicUrl;
  const outcome = await saveFlagUrl(client, memberId, flagUrl);
  if (outcome !== SAVE_OUTCOME.SAVED) {
    if (outcome === SAVE_OUTCOME.NOT_SAVED) {
      await deleteFlagFile(client, path, 'the new flag, whose URL could not be saved');
    }
    return { ok: false, problem: FLAG_PROBLEM.SAVE };
  }

  const oldPath = flagPathFromUrl(currentFlagUrl, memberId);
  if (oldPath && oldPath !== path) {
    await deleteFlagFile(client, oldPath, 'the previous flag');
  }
  return { ok: true, flagUrl };
}

/**
 * Removes a member's flag: clears flag_url, then deletes the file. They get
 * the default avatar. Never throws: a failure comes back as { ok: false },
 * already logged, with the flag as it was.
 *
 * @param {object} client  The Supabase client.
 * @param {object} options
 * @param {string} options.memberId  users.id of the member whose flag it is.
 * @param {string|null} [options.currentFlagUrl]  Their flag_url now: the file to delete.
 * @returns {Promise<{ok: true}|{ok: false, problem: string}>}  problem is FLAG_PROBLEM.SAVE.
 */
export async function removeFlag(client, { memberId, currentFlagUrl = null } = {}) {
  const outcome = await saveFlagUrl(client, memberId, null);
  if (outcome !== SAVE_OUTCOME.SAVED) {
    return { ok: false, problem: FLAG_PROBLEM.SAVE };
  }
  const oldPath = flagPathFromUrl(currentFlagUrl, memberId);
  if (oldPath) {
    await deleteFlagFile(client, oldPath, 'the removed flag');
  }
  return { ok: true };
}

/**
 * Sets users.flag_url for one member, and says whether it's saved. When the
 * update seems to fail, the row is read back (THE ORDER OF A CHANGE).
 *
 * The update asks for the row back: Row Level Security turns an update the
 * caller may not make into one that matches no row and "succeeds", so no row
 * back means it failed (as profile.js's saveProfile does).
 *
 * @returns {Promise<string>}  One of SAVE_OUTCOME.
 */
async function saveFlagUrl(client, memberId, flagUrl) {
  try {
    const { data, error } = await client.from(USERS_TABLE).update({ flag_url: flagUrl }).eq('id', memberId).select(FLAG_COLUMNS).maybeSingle();
    if (error) {
      throw error;
    }
    if (!data) {
      throw new Error(`Flags: the update of member ${memberId}'s flag_url changed no row.`);
    }
    return SAVE_OUTCOME.SAVED;
  } catch (error) {
    console.error(`Flags: couldn't save member ${memberId}'s flag_url. Reading it back to see whether it landed.`, error);
  }
  return confirmFlagUrl(client, memberId, flagUrl);
}

/** Reads a member's flag_url back after a save that seemed to fail: is it the value that was sent? */
async function confirmFlagUrl(client, memberId, flagUrl) {
  try {
    const { data, error } = await client.from(USERS_TABLE).select(FLAG_COLUMNS).eq('id', memberId).maybeSingle();
    if (error) {
      throw error;
    }
    if (!data) {
      console.warn(`Flags: member ${memberId}'s row can't be read, so it isn't known whether their flag_url was saved.`);
      return SAVE_OUTCOME.UNKNOWN;
    }
    return (data.flag_url ?? null) === flagUrl ? SAVE_OUTCOME.SAVED : SAVE_OUTCOME.NOT_SAVED;
  } catch (error) {
    console.warn(`Flags: couldn't read member ${memberId}'s flag_url back, so it isn't known whether it was saved.`, error);
    return SAVE_OUTCOME.UNKNOWN;
  }
}

/**
 * Deletes one file from the bucket, best effort: a failure is logged and
 * leaves an unused file behind, never an error for the member.
 *
 * The Storage API skips a file the caller may not delete (or that's already
 * gone) without reporting an error, so the list of files it did delete is
 * checked too.
 *
 * @param {object} client  The Supabase client.
 * @param {string} path  The file's path in the bucket.
 * @param {string} what  Which file this is, for the log.
 * @returns {Promise<boolean>}  Whether it was deleted.
 */
async function deleteFlagFile(client, path, what) {
  const where = `${FLAG_BUCKET}/${path}`;
  try {
    const { data, error } = await client.storage.from(FLAG_BUCKET).remove([path]);
    if (error) {
      throw error;
    }
    if (!Array.isArray(data) || !data.some((file) => file?.name === path)) {
      console.warn(`Flags: ${what} (${where}) wasn't deleted: not allowed, or already gone. If it's still in the bucket, nothing uses it.`);
      return false;
    }
    return true;
  } catch (error) {
    console.warn(`Flags: couldn't delete ${what} (${where}). It stays in the bucket, unused.`, error);
    return false;
  }
}

/* ------------------------------------------------------------------------- */
/* The component                                                             */
/* ------------------------------------------------------------------------- */

/** The picture's size in pixels, so the layout doesn't jump as it loads. Matches .flag-upload-image. */
const FLAG_PREVIEW_PX = 64;

/** The status line's tones: styles.css colours its bar by them (as on the profile form). */
const TONE = Object.freeze({ SUCCESS: 'success', ERROR: 'error', INFO: 'info' });

/** Counts components made, so two on one page (the admin's editor, say) never share an id. */
let componentCount = 0;

/**
 * The flag picker: the flag (or the default picture), what's allowed, and
 * buttons to upload, replace or remove it. Each change is checked, saved and
 * tidied up by uploadFlag() or removeFlag(), one at a time.
 *
 * Its buttons are type="button", so inside a form they never submit it.
 *
 * @param {object} options
 * @param {Document} options.doc
 * @param {object} options.client  The Supabase client.
 * @param {string} options.memberId  users.id of the member whose flag it is: the member's own
 *   (account.profile.id) on the profile page, or the edited member's in the admin panel.
 * @param {string|null} [options.flagUrl]  Their flag_url as loaded.
 * @param {(flagUrl: string|null) => void} [options.onChange]  Called after each saved change with
 *   the new flag_url (null once removed), so the page can update anything else that shows it.
 * @param {Partial<typeof FLAG_TEXT>} [options.text]  Replacement wording, e.g. for the admin.
 * @returns {HTMLElement}  A div.flag-upload, labelled as a group.
 */
export function renderFlagUpload({ doc, client, memberId, flagUrl = null, onChange = () => {}, text = {} }) {
  const words = { ...FLAG_TEXT, ...text };
  componentCount += 1;
  const idPrefix = `flag-upload-${componentCount}`;
  let current = flagUrl || null;
  let busy = false;

  const image = create(doc, 'img', { class: 'flag-upload-image', width: FLAG_PREVIEW_PX, height: FLAG_PREVIEW_PX });
  const label = create(doc, 'p', { id: `${idPrefix}-label`, class: 'login-label flag-upload-label' }, words.LABEL);
  const hint = create(doc, 'p', { id: `${idPrefix}-hint`, class: 'login-hint flag-upload-hint' }, words.HINT);
  // A browser's own file input can't be styled and reads differently in each
  // one. So it stays hidden and the button opens it: input.click() works on
  // a hidden file input in every current browser.
  const input = create(doc, 'input', { type: 'file', accept: FLAG_ACCEPT, class: 'flag-upload-input', hidden: true });
  const choose = create(doc, 'button', { type: 'button', class: 'login-submit flag-upload-choose', 'aria-describedby': hint.id });
  const remove = create(doc, 'button', { type: 'button', class: 'login-submit flag-upload-remove' }, words.REMOVE);
  // role="status": progress and results are read out without interrupting.
  const feedback = create(doc, 'p', { class: 'login-feedback flag-upload-feedback', role: 'status' });

  const root = create(
    doc,
    'div',
    { class: 'flag-upload', role: 'group', 'aria-labelledby': label.id },
    image,
    create(doc, 'div', { class: 'flag-upload-text' }, label, hint, create(doc, 'div', { class: 'flag-upload-actions' }, choose, remove), input, feedback)
  );

  /** Shows `current`: the picture and its description, and which buttons make sense. */
  const showFlag = () => {
    const src = avatarUrl(current);
    image.src = src;
    image.alt = src === DEFAULT_AVATAR_URL ? words.ALT_DEFAULT : words.ALT_FLAG;
    choose.textContent = current ? words.REPLACE : words.CHOOSE;
    remove.hidden = !current;
  };

  const setFeedback = (message, tone) => {
    feedback.textContent = message;
    feedback.dataset.tone = tone;
  };

  const setBusy = (on) => {
    busy = on;
    choose.disabled = on;
    remove.disabled = on;
    if (on) {
      root.setAttribute('aria-busy', 'true');
    } else {
      root.removeAttribute('aria-busy');
    }
  };

  /** Whether focus has fallen out of a control: to the page, or onto a button that's now hidden or disabled. */
  const focusLost = () => {
    const active = doc.activeElement;
    return !active || active === doc.body || (root.contains(active) && (active.hidden || active.disabled));
  };

  /**
   * Runs one change (upload or remove) with the buttons disabled, then shows
   * the result. Disabling a button, or hiding Remove, drops focus to the
   * page, so it goes back to the upload button if it was here to begin with.
   */
  const change = async ({ pending, perform, succeeded, failed }) => {
    const focusWasHere = root.contains(doc.activeElement);
    setBusy(true);
    setFeedback(pending, TONE.INFO);
    let result;
    try {
      result = await perform();
    } catch (error) {
      // uploadFlag and removeFlag don't throw for failed requests, so this is a bug. Say so rather than stay busy.
      console.error('Flags: the change failed unexpectedly.', error);
      result = { ok: false };
    }
    setBusy(false);
    if (result.ok) {
      current = result.flagUrl ?? null;
    }
    showFlag();
    if (focusWasHere && focusLost()) {
      choose.focus();
    }
    setFeedback(result.ok ? succeeded : failed(result), result.ok ? TONE.SUCCESS : TONE.ERROR);
    if (result.ok) {
      onChange(current);
    }
  };

  choose.addEventListener('click', () => {
    if (!busy) {
      input.click();
    }
  });

  input.addEventListener('change', () => {
    const file = input.files?.[0] ?? null;
    input.value = ''; // So choosing the same file again (after fixing it, say) still counts as a change.
    if (busy || !file) {
      return;
    }
    change({
      pending: words.UPLOADING,
      perform: () => uploadFlag(client, { memberId, file, currentFlagUrl: current }),
      succeeded: words.UPLOADED,
      failed: (result) => {
        if (result.problem === FLAG_PROBLEM.INVALID) {
          return result.message;
        }
        return result.problem === FLAG_PROBLEM.SAVE ? words.SAVE_FAILED : words.UPLOAD_FAILED;
      },
    });
  });

  remove.addEventListener('click', () => {
    if (busy || !current) {
      return;
    }
    change({
      pending: words.REMOVING,
      perform: () => removeFlag(client, { memberId, currentFlagUrl: current }),
      succeeded: words.REMOVED,
      failed: () => words.REMOVE_FAILED,
    });
  });

  showFlag();
  return root;
}
