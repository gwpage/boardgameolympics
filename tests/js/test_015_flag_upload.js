/**
 * tests/js/test_015_flag_upload.js: uploading, replacing and removing a
 * member's flag (ISSUE-015, ADR-035). The bucket, its limits and its folder
 * policies have their own SQL test (tests/db/test_004_storage.sql); what the
 * real Storage API does is checked by hand on dev
 * (tests/manual/test_015_flag_upload.md).
 *
 * Covers:
 *  1. validateFlagFile: JPEG or PNG, at most 2,097,152 bytes.
 *  2. validateFlagDimensions: any width and height, as long as the picture
 *     decoded to at least 1 × 1. There's no pixel limit (ISSUE-036, the
 *     Boss's decision of 2026-12-06; it was 1024 × 1024 until then).
 *  3. readImageSize and checkFlagFile: the real browser decodes the file, and
 *     its first bytes must really be a JPEG or a PNG. Big pictures pass; a
 *     file whose header is fine but whose pixels can't be decoded doesn't.
 *  4. buildFlagPath and flagPathFromUrl: {member_id}/{epoch-ms}.{ext}, and
 *     back from a public URL.
 *  5. uploadFlag and removeFlag with a fake client: upload, then save
 *     flag_url, then delete the old file; and what each failure leaves.
 *  6. The upload component (renderFlagUpload).
 *  7. On the profile page (profile.js's flag slot).
 *  8. The layout with the real stylesheet.
 *
 * Nothing touches the network: the Supabase client is a fake. The images
 * are real, drawn on a canvas, so the browser's own decoder is what's tested.
 */

import { describe, it, assert, assertEqual, assertThrows } from '../harness.js';
import {
  FLAG_ACCEPT,
  FLAG_BUCKET,
  FLAG_MESSAGE,
  FLAG_PROBLEM,
  FLAG_TEXT,
  MAX_FLAG_BYTES,
  buildFlagPath,
  checkFlagFile,
  flagPathFromUrl,
  readImageSize,
  removeFlag,
  renderFlagUpload,
  uploadFlag,
  validateFlagDimensions,
  validateFlagFile,
} from '../../public/js/flags.js';
import { renderProfile } from '../../public/js/profile.js';
import { ACCOUNT, ROLE } from '../../public/js/router.js';
import { DEFAULT_AVATAR_URL } from '../../public/js/util.js';

/** The repo root, as served by tests/run.sh. */
const REPO_ROOT = new URL('../../', import.meta.url);

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;

/** 2 MB, as the bucket counts it (003_storage.sql). Written out, so a wrong constant can't pass. */
const TWO_MB = 2097152;

const SUPABASE_URL = 'https://project.supabase.co';
const MEMBER_ID = '5d1c2b3a-2222-4c3d-8e9f-000000000015';
const OTHER_MEMBER_ID = '7a7a7a7a-1111-4a3b-9c1d-000000000015';

/** A fixed "now" for paths: 2025-02-15 18:00:00 UTC. */
const NOW = new Date('2025-02-15T18:00:00.000Z');

/** What supabase-js's getPublicUrl() gives for a path in the flags bucket. */
function publicUrlFor(path, bucket = FLAG_BUCKET) {
  return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}`;
}

/** The member's flag before the test changes it. */
const OLD_PATH = `${MEMBER_ID}/1700000000000.png`;
const OLD_URL = publicUrlFor(OLD_PATH);

/** A 1×1 GIF: a real picture, but not one the bucket takes. */
const GIF_1X1_BASE64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * Sizes in pixels the old 1024 × 1024 limit refused, all allowed since
 * ISSUE-036: one pixel over on either side, a big 3:2 flag image, and a
 * phone photo's 12 megapixels. imageFile() draws them in one colour, so
 * they compress to far under 2 MB, and only their pixels could get them refused.
 */
const OVER_OLD_LIMIT = Object.freeze([Object.freeze({ width: 1025, height: 10 }), Object.freeze({ width: 10, height: 1025 })]);
const LARGE_FLAG = Object.freeze({ width: 3000, height: 2000 });
const PHONE_PHOTO = Object.freeze({ width: 4000, height: 3000 });

/**
 * Where a PNG keeps its width and height: in the IHDR chunk, which always
 * comes first. The 8-byte signature, then the chunk's length (4 bytes) and
 * type (4), then the width (4) and height (4), big-endian. The chunk ends
 * after 13 bytes of data and a 4-byte CRC, 33 bytes into the file.
 */
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
const PNG_HEADER_BYTES = 33;

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

/** A real image of the given size, drawn on a canvas and encoded by the browser. */
async function imageFile(width, height, { type = 'image/png', name = null } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  context.fillStyle = '#c0392b';
  context.fillRect(0, 0, width, height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type));
  assert(blob, `the canvas made a ${type}`);
  return new File([blob], name ?? (type === 'image/png' ? 'flag.png' : 'flag.jpg'), { type });
}

/** A file of `size` zero bytes, labelled with `type`: for the checks that don't read the bytes. */
function bytesFile(size, type, name = 'flag') {
  return new File([new Uint8Array(size)], name, { type });
}

/**
 * The first half of a real picture: a corrupt file, as a download cut off
 * part way leaves. Its header (and so, for a PNG, its width and height) is
 * all there, but most of its pixels aren't. Reading only the header would
 * take it for a good picture; decoding it shouldn't.
 */
async function cutShort(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return new File([bytes.slice(0, Math.floor(bytes.length / 2))], file.name, { type: file.type });
}

/** A real 1×1 GIF, labelled as the given type. */
function gifFile(type = 'image/gif', name = 'flag.gif') {
  const bytes = Uint8Array.from(atob(GIF_1X1_BASE64), (character) => character.charCodeAt(0));
  return new File([bytes], name, { type });
}

/** Text with its non-breaking spaces (kept between a number and its unit) read as spaces. */
function plain(text) {
  return text.replace(/\u00a0/g, ' ');
}

/**
 * Whether wording states a limit in pixels: the old "1024", or any
 * "width × height". Saying a flag may be any size in pixels is fine.
 */
function mentionsPixelLimit(text) {
  return /1024/.test(text) || /\d\s*×\s*\d/.test(plain(text));
}

/** A promise you settle by hand, to hold an upload open. */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * A stand-in for the supabase-js client: storage.from('flags') with upload,
 * getPublicUrl and remove, and from('users') with the update and the read
 * the flag code sends.
 *
 * `state.flagUrl` is the row's flag_url as the database holds it. By default
 * every call succeeds as the real one would: an upload answers with its path,
 * an update changes the row and returns it, a read returns the row, and a
 * remove returns the files it removed. Pass `upload`, `update`, `read` or
 * `remove` to answer differently: a result, a promise of one, or a function
 * (given what was sent, and the state) returning either. A function may throw,
 * like a client with a bug.
 *
 * `calls` records everything in order, e.g. { op: 'upload', bucket, path,
 * body, options }; `ops()` lists just the operations, leaving out
 * getPublicUrl, which never touches the network.
 */
function createFakeClient({ flagUrl = OLD_URL, upload, update, read, remove } = {}) {
  const calls = [];
  const state = { flagUrl };
  const respond = (given, fallback, ...args) => {
    if (given === undefined) {
      return Promise.resolve().then(() => fallback(...args));
    }
    if (typeof given === 'function') {
      return Promise.resolve().then(() => given(...args, state));
    }
    return Promise.resolve(given);
  };

  const bucketApi = (bucket) => ({
    upload(path, body, options) {
      calls.push({ op: 'upload', bucket, path, body, options });
      return respond(upload, () => ({ data: { path, fullPath: `${bucket}/${path}` }, error: null }), { path, body, options });
    },
    getPublicUrl(path) {
      calls.push({ op: 'getPublicUrl', bucket, path });
      return { data: { publicUrl: publicUrlFor(path, bucket) } };
    },
    remove(paths) {
      calls.push({ op: 'remove', bucket, paths });
      return respond(remove, () => ({ data: paths.map((name) => ({ name, bucket_id: bucket })), error: null }), paths);
    },
  });

  const usersQuery = () => {
    const query = { values: undefined, columns: null, filters: [] };
    const builder = {
      update(values) {
        query.values = values;
        return builder;
      },
      select(columns) {
        query.columns = columns;
        return builder;
      },
      eq(column, value) {
        query.filters.push([column, value]);
        return builder;
      },
      maybeSingle() {
        if (query.values !== undefined) {
          calls.push({ op: 'update', values: query.values, columns: query.columns, filters: query.filters });
          return respond(
            update,
            (values) => {
              if ('flag_url' in values) {
                state.flagUrl = values.flag_url;
              }
              return { data: { id: MEMBER_ID, ...values, flag_url: state.flagUrl }, error: null };
            },
            query.values
          );
        }
        calls.push({ op: 'read', columns: query.columns, filters: query.filters });
        return respond(read, () => ({ data: { id: MEMBER_ID, flag_url: state.flagUrl }, error: null }));
      },
    };
    return builder;
  };

  return {
    calls,
    state,
    ops: () => calls.filter((call) => call.op !== 'getPublicUrl').map((call) => call.op),
    storage: { from: bucketApi },
    from(table) {
      if (table !== 'users') {
        throw new Error(`The flag code should only touch users, not ${table}`);
      }
      return usersQuery();
    },
  };
}

/** A failed PostgREST or Storage answer. */
function failure(message = 'Failed to fetch', extra = {}) {
  return { data: null, error: { message, ...extra } };
}

/** Swaps console[method] for a recorder while `fn` runs. Returns { calls, result }. */
async function captureConsole(method, fn) {
  const original = console[method];
  const calls = [];
  console[method] = (...args) => calls.push(args);
  try {
    const result = await fn();
    return { calls, result };
  } finally {
    console[method] = original;
  }
}

/** Runs `fn` with console.error and console.warn recorded. Returns { errors, warnings, result }. */
async function quietly(fn) {
  let errors = [];
  const { calls: warnings, result } = await captureConsole('warn', async () => {
    const captured = await captureConsole('error', fn);
    errors = captured.calls;
    return captured.result;
  });
  return { errors, warnings, result };
}

/** Waits until `check()` is true, or fails after about two seconds. */
async function waitFor(check, what) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

/** Puts `element` on the test page while `fn` runs, so focus behaves as in the browser. */
async function attached(element, fn) {
  document.body.append(element);
  try {
    return await fn();
  } finally {
    element.remove();
  }
}

/** Chooses `file` in a file input, as the browser's file chooser does. */
function chooseFile(input, file) {
  const transfer = new DataTransfer();
  transfer.items.add(file);
  input.files = transfer.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The component's parts. */
function parts(root) {
  return {
    image: root.querySelector('img'),
    input: root.querySelector('input[type="file"]'),
    choose: root.querySelector('.flag-upload-choose'),
    remove: root.querySelector('.flag-upload-remove'),
    feedback: root.querySelector('.flag-upload-feedback'),
    hint: root.querySelector('.flag-upload-hint'),
  };
}

/** Renders the component for MEMBER_ID with a fake client. */
function renderWith({ client = createFakeClient(), flagUrl = client.state.flagUrl, onChange = () => {}, text } = {}) {
  const root = renderFlagUpload({ doc: document, client, memberId: MEMBER_ID, flagUrl, onChange, text });
  return { root, client, ...parts(root) };
}

/** Waits for the component's feedback line to show a result (not "Uploading…"). */
function waitForResult(root) {
  const { feedback } = parts(root);
  return waitFor(() => feedback.dataset.tone === 'success' || feedback.dataset.tone === 'error', 'the upload result');
}

/* ------------------------------------------------------------------------- */
/* 1. validateFlagFile                                                       */
/* ------------------------------------------------------------------------- */

describe('flags: validateFlagFile', () => {
  it('JPEG and PNG pass, and say which type to declare when uploading', () => {
    assertEqual(validateFlagFile(bytesFile(10, 'image/jpeg', 'flag.jpg')), { ok: true, contentType: 'image/jpeg' });
    assertEqual(validateFlagFile(bytesFile(10, 'image/png', 'flag.png')), { ok: true, contentType: 'image/png' });
  });

  it('GIF, WebP, SVG, HEIC and a file of unknown type are refused with a clear message', () => {
    for (const type of ['image/gif', 'image/webp', 'image/svg+xml', 'image/heic', 'application/pdf', '']) {
      const result = validateFlagFile(bytesFile(10, type));
      assertEqual(result, { ok: false, error: FLAG_MESSAGE.WRONG_TYPE }, `"${type}" is refused`);
    }
    assert(/JPEG/.test(FLAG_MESSAGE.WRONG_TYPE) && /PNG/.test(FLAG_MESSAGE.WRONG_TYPE), 'the message names what is allowed');
  });

  it('2,097,152 bytes passes; one byte more is refused, saying how big it is and what the limit is', () => {
    assertEqual(MAX_FLAG_BYTES, TWO_MB, 'the limit is the bucket’s');
    assertEqual(validateFlagFile(bytesFile(TWO_MB, 'image/png')).ok, true, 'exactly 2 MB passes');
    const tooBig = validateFlagFile(bytesFile(TWO_MB + 1, 'image/png'));
    assertEqual(tooBig.ok, false, 'one byte over is refused');
    assertEqual(tooBig.error, FLAG_MESSAGE.TOO_BIG(TWO_MB + 1));
    assert(plain(tooBig.error).includes('2.1 MB'), `its size, rounded up so it never reads as 2 MB: ${tooBig.error}`);
    assert(plain(tooBig.error).includes('at most 2 MB'), 'the limit');
  });

  it('a big file of the wrong type is told about its type first', () => {
    assertEqual(validateFlagFile(bytesFile(TWO_MB + 1, 'image/gif')).error, FLAG_MESSAGE.WRONG_TYPE);
  });

  it('nothing chosen is refused, not a crash', () => {
    for (const value of [null, undefined, 'flag.png', {}]) {
      assertEqual(validateFlagFile(value), { ok: false, error: FLAG_MESSAGE.NO_FILE }, String(value));
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 2. validateFlagDimensions                                                 */
/* ------------------------------------------------------------------------- */

describe('flags: validateFlagDimensions', () => {
  it('any width and height passes: 1025×10, 10×1025, 3000×2000 and bigger (no pixel limit, ISSUE-036)', () => {
    const sizes = [
      ...OVER_OLD_LIMIT,
      LARGE_FLAG,
      PHONE_PHOTO,
      { width: 1024, height: 1024 },
      { width: 8064, height: 6048 }, // a 48-megapixel phone photo
      { width: 20000, height: 1 }, // absurdly wide, still a picture
    ];
    for (const size of sizes) {
      assertEqual(validateFlagDimensions(size), { ok: true }, `${size.width}×${size.height}`);
    }
  });

  it('smaller pictures, and flag-shaped ones, pass', () => {
    for (const size of [{ width: 1, height: 1 }, { width: 600, height: 400 }, { width: 1024, height: 512 }]) {
      assertEqual(validateFlagDimensions(size), { ok: true }, `${size.width}×${size.height}`);
    }
  });

  it('anything that is not the size of a decoded picture (at least 1×1, whole pixels) is refused as unreadable', () => {
    const notPictures = [
      { width: 0, height: 0 },
      { width: 0, height: 10 },
      { width: 10, height: 0 },
      { width: -1, height: 10 },
      { width: 1.5, height: 10 },
      { width: Number.NaN, height: 10 },
      { width: '600', height: '400' },
      {},
      undefined,
    ];
    for (const size of notPictures) {
      assertEqual(validateFlagDimensions(size), { ok: false, error: FLAG_MESSAGE.NOT_READABLE }, JSON.stringify(size) ?? 'undefined');
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 3. readImageSize and checkFlagFile                                        */
/* ------------------------------------------------------------------------- */

describe('flags: reading the picture', () => {
  it('decoding a generated 1×1 PNG blob returns its dimensions (real browser API)', async () => {
    assertEqual(await readImageSize(await imageFile(1, 1)), { width: 1, height: 1 });
  });

  it('width and height come back the right way round, for PNG and JPEG', async () => {
    assertEqual(await readImageSize(await imageFile(3, 2)), { width: 3, height: 2 });
    assertEqual(await readImageSize(await imageFile(2, 5, { type: 'image/jpeg' })), { width: 2, height: 5 });
  });

  it('a file that is not a picture is rejected', async () => {
    let rejected = false;
    try {
      await readImageSize(new Blob(['not a picture'], { type: 'image/png' }));
    } catch {
      rejected = true;
    }
    assert(rejected, 'readImageSize rejects');
  });

  it('checkFlagFile: real PNGs of any size pass: 1024×1024, 1025×10, 10×1025 and 3000×2000 (ISSUE-036)', async () => {
    for (const { width, height } of [{ width: 1024, height: 1024 }, ...OVER_OLD_LIMIT, LARGE_FLAG]) {
      const file = await imageFile(width, height);
      assert(file.size <= TWO_MB, `the ${width}×${height} test picture is under 2 MB (${file.size} bytes), so only its pixels are on trial`);
      assertEqual(await checkFlagFile(file), { ok: true, contentType: 'image/png' }, `${width}×${height}`);
    }
  });

  it('checkFlagFile: a real JPEG passes as image/jpeg', async () => {
    assertEqual(await checkFlagFile(await imageFile(300, 200, { type: 'image/jpeg' })), { ok: true, contentType: 'image/jpeg' });
  });

  it('checkFlagFile: a phone-photo-sized JPEG (4000×3000, 12 megapixels) passes (ISSUE-036)', async () => {
    const file = await imageFile(PHONE_PHOTO.width, PHONE_PHOTO.height, { type: 'image/jpeg' });
    assert(file.size <= TWO_MB, `the test photo is under 2 MB (${file.size} bytes)`);
    assertEqual(await readImageSize(file), { width: PHONE_PHOTO.width, height: PHONE_PHOTO.height }, 'decoded at full size');
    assertEqual(await checkFlagFile(file), { ok: true, contentType: 'image/jpeg' });
  });

  it('checkFlagFile: a PNG cut short is refused as unreadable, though its header still gives its size', async () => {
    const cut = await cutShort(await imageFile(600, 400));
    assert(cut.size > PNG_HEADER_BYTES, `the whole header is kept (${cut.size} bytes)`);
    const view = new DataView(await cut.arrayBuffer());
    assertEqual([view.getUint32(PNG_WIDTH_OFFSET), view.getUint32(PNG_HEIGHT_OFFSET)], [600, 400], 'reading only the header would see a 600×400 picture');
    assertEqual(await checkFlagFile(cut), { ok: false, error: FLAG_MESSAGE.NOT_READABLE });
  });

  it('checkFlagFile: a JPEG cut short is refused as unreadable', async () => {
    const cut = await cutShort(await imageFile(600, 400, { type: 'image/jpeg' }));
    assertEqual(await checkFlagFile(cut), { ok: false, error: FLAG_MESSAGE.NOT_READABLE });
  });

  it('checkFlagFile: a GIF renamed to .png is refused: the bytes must really be a PNG or JPEG', async () => {
    assertEqual(await checkFlagFile(gifFile('image/png', 'flag.png')), { ok: false, error: FLAG_MESSAGE.WRONG_TYPE });
  });

  it('checkFlagFile: a PNG labelled as a JPEG is refused, so the type declared to the bucket is always true', async () => {
    const png = await imageFile(4, 4);
    assertEqual(await checkFlagFile(new File([png], 'flag.jpg', { type: 'image/jpeg' })), { ok: false, error: FLAG_MESSAGE.WRONG_TYPE });
  });

  it('checkFlagFile: a PNG signature on a file that does not decode is refused as unreadable', async () => {
    const header = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0);
    assertEqual(await checkFlagFile(new File([header], 'flag.png', { type: 'image/png' })), { ok: false, error: FLAG_MESSAGE.NOT_READABLE });
  });

  it('checkFlagFile: type and size are checked before anything is read', async () => {
    assertEqual(await checkFlagFile(bytesFile(TWO_MB + 1, 'image/png')), { ok: false, error: FLAG_MESSAGE.TOO_BIG(TWO_MB + 1) });
    assertEqual(await checkFlagFile(gifFile()), { ok: false, error: FLAG_MESSAGE.WRONG_TYPE });
    assertEqual(await checkFlagFile(null), { ok: false, error: FLAG_MESSAGE.NO_FILE });
  });
});

/* ------------------------------------------------------------------------- */
/* 4. buildFlagPath and flagPathFromUrl                                      */
/* ------------------------------------------------------------------------- */

describe('flags: paths', () => {
  it("buildFlagPath(id, 'image/png', fixedDate) → `${id}/<epoch-ms>.png`", () => {
    assertEqual(buildFlagPath(MEMBER_ID, 'image/png', NOW), `${MEMBER_ID}/${NOW.getTime()}.png`);
    assertEqual(buildFlagPath(MEMBER_ID, 'image/png', NOW), `${MEMBER_ID}/1739642400000.png`, 'epoch milliseconds, written out');
  });

  it('a JPEG gets .jpg', () => {
    assertEqual(buildFlagPath(MEMBER_ID, 'image/jpeg', NOW), `${MEMBER_ID}/1739642400000.jpg`);
  });

  it('refuses a member id that is not a uuid, and a type the bucket refuses, rather than build a bad path', () => {
    for (const id of ['', '../x', `${MEMBER_ID}/..`, null, undefined, 42]) {
      assertThrows(() => buildFlagPath(id, 'image/png', NOW), TypeError);
    }
    assertThrows(() => buildFlagPath(MEMBER_ID, 'image/gif', NOW), TypeError);
    assertThrows(() => buildFlagPath(MEMBER_ID, 'image/png', new Date('nonsense')), TypeError);
  });

  it("flagPathFromUrl takes the path back out of the member's public URL", () => {
    assertEqual(flagPathFromUrl(OLD_URL, MEMBER_ID), OLD_PATH);
    assertEqual(flagPathFromUrl(publicUrlFor(`${MEMBER_ID}/1739642400000.jpg`), MEMBER_ID), `${MEMBER_ID}/1739642400000.jpg`);
  });

  it("it also works through the site's /api proxy (ISSUE-033)", () => {
    assertEqual(flagPathFromUrl(`https://bgo.example/api/storage/v1/object/public/flags/${OLD_PATH}`, MEMBER_ID), OLD_PATH);
  });

  it("anything else gives null, so it's never deleted: another member's folder, another bucket, not a flag, a trick", () => {
    const notOurs = [
      null,
      undefined,
      '',
      'not a url',
      publicUrlFor(`${OTHER_MEMBER_ID}/1700000000000.png`),
      publicUrlFor(OLD_PATH, 'avatars'),
      `${SUPABASE_URL}/storage/v1/object/public/flags/${MEMBER_ID}/../${OTHER_MEMBER_ID}/1.png`,
      `${SUPABASE_URL}/storage/v1/object/public/flags/${MEMBER_ID}/%2e%2e/1.png`,
      `${SUPABASE_URL}/storage/v1/object/public/flags/${MEMBER_ID}/1700000000000.png/extra`,
      `${SUPABASE_URL}/storage/v1/object/public/flags/${MEMBER_ID}/1700000000000.gif`,
      `${SUPABASE_URL}/storage/v1/object/public/flags/${MEMBER_ID}`,
      'https://example.com/my-flag.png',
    ];
    for (const url of notOurs) {
      assertEqual(flagPathFromUrl(url, MEMBER_ID), null, String(url));
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 5. uploadFlag and removeFlag                                              */
/* ------------------------------------------------------------------------- */

describe('flags: uploadFlag', () => {
  const newPath = `${MEMBER_ID}/${NOW.getTime()}.png`;
  const newUrl = publicUrlFor(newPath);

  it("uploads to the member's folder with an explicit content type and no upsert, saves the public URL, then deletes the old file", async () => {
    const client = createFakeClient();
    const file = await imageFile(30, 20);
    const result = await uploadFlag(client, { memberId: MEMBER_ID, file, currentFlagUrl: OLD_URL, now: () => NOW });

    assertEqual(result, { ok: true, flagUrl: newUrl });
    assertEqual(client.ops(), ['upload', 'update', 'remove'], 'upload, then save, then delete: never a flag_url without its file');
    const [upload, update, remove] = client.calls.filter((call) => call.op !== 'getPublicUrl');
    assertEqual(upload.bucket, FLAG_BUCKET);
    assertEqual(upload.path, newPath);
    assert(upload.body === file, 'the chosen file is what is uploaded');
    assertEqual(upload.options.contentType, 'image/png', 'the type is declared');
    assertEqual(upload.options.upsert, false, 'never overwrites: every upload has a new name');
    assertEqual(update.values, { flag_url: newUrl }, 'only flag_url is sent');
    assertEqual(update.filters, [['id', MEMBER_ID]], "the member's own row");
    assert(update.columns, 'asks for the row back, because RLS makes a refused update match no row');
    assertEqual(remove.bucket, FLAG_BUCKET);
    assertEqual(remove.paths, [OLD_PATH], 'the old file, worked out from the old URL');
    assertEqual(client.state.flagUrl, newUrl);
  });

  it('a JPEG is uploaded as image/jpeg with a .jpg name', async () => {
    const client = createFakeClient({ flagUrl: null });
    const result = await uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(30, 20, { type: 'image/jpeg' }), now: () => NOW });
    assertEqual(result.ok, true);
    assertEqual(client.calls[0].path, `${MEMBER_ID}/${NOW.getTime()}.jpg`);
    assertEqual(client.calls[0].options.contentType, 'image/jpeg');
  });

  it('with no flag before, nothing is deleted', async () => {
    const client = createFakeClient({ flagUrl: null });
    const result = await uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: null, now: () => NOW });
    assertEqual(result.ok, true);
    assertEqual(client.ops(), ['upload', 'update']);
  });

  it('a picture over the old 1024 × 1024 limit uploads like any other (ISSUE-036)', async () => {
    const client = createFakeClient();
    const file = await imageFile(LARGE_FLAG.width, LARGE_FLAG.height);
    const result = await uploadFlag(client, { memberId: MEMBER_ID, file, currentFlagUrl: OLD_URL, now: () => NOW });
    assertEqual(result, { ok: true, flagUrl: newUrl });
    assertEqual(client.ops(), ['upload', 'update', 'remove']);
    assert(client.calls[0].body === file, 'the picture is sent as chosen, not shrunk');
  });

  it('a refused file sends nothing at all, and says why', async () => {
    for (const [file, error] of [
      [gifFile(), FLAG_MESSAGE.WRONG_TYPE],
      [bytesFile(TWO_MB + 1, 'image/png'), FLAG_MESSAGE.TOO_BIG(TWO_MB + 1)],
      [await cutShort(await imageFile(600, 400)), FLAG_MESSAGE.NOT_READABLE],
    ]) {
      const client = createFakeClient();
      const result = await uploadFlag(client, { memberId: MEMBER_ID, file, currentFlagUrl: OLD_URL, now: () => NOW });
      assertEqual(result, { ok: false, problem: FLAG_PROBLEM.INVALID, message: error });
      assertEqual(client.calls, [], 'nothing sent');
    }
  });

  it('on upload error, flag_url is unchanged: nothing is saved or deleted, and the error is logged', async () => {
    const storageError = { message: 'new row violates row-level security policy', statusCode: '403' };
    const client = createFakeClient({ upload: { data: null, error: storageError } });
    const { errors, result } = await quietly(async () =>
      uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW })
    );
    assertEqual(result, { ok: false, problem: FLAG_PROBLEM.UPLOAD });
    assertEqual(client.ops(), ['upload']);
    assertEqual(client.state.flagUrl, OLD_URL, 'flag_url unchanged');
    assert(errors.some((args) => args.includes(storageError)), "Supabase's error is logged");
  });

  it('a client that throws instead of answering is a failure, not a crash', async () => {
    const client = createFakeClient({
      upload: () => {
        throw new TypeError('Failed to fetch');
      },
    });
    const { errors, result } = await quietly(async () => uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW }));
    assertEqual(result, { ok: false, problem: FLAG_PROBLEM.UPLOAD });
    assertEqual(client.state.flagUrl, OLD_URL);
    assert(errors.length > 0, 'logged');
  });

  it('a failed save keeps the old flag, deletes the file it just uploaded, and says so', async () => {
    const saveError = { message: 'permission denied for table users', code: '42501' };
    const client = createFakeClient({ update: { data: null, error: saveError } });
    const { errors, result } = await quietly(async () =>
      uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW })
    );
    assertEqual(result, { ok: false, problem: FLAG_PROBLEM.SAVE });
    assertEqual(client.ops(), ['upload', 'update', 'read', 'remove'], 'reads the row back to be sure, then tidies up');
    assertEqual(client.calls.find((call) => call.op === 'remove').paths, [newPath], 'the new file, never the old one');
    assertEqual(client.state.flagUrl, OLD_URL, 'flag_url unchanged');
    assert(errors.some((args) => args.includes(saveError)), "Supabase's error is logged");
  });

  it('a save that matched no row (Row Level Security) also counts as failed', async () => {
    const client = createFakeClient({ update: { data: null, error: null } });
    const { result } = await quietly(async () => uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW }));
    assertEqual(result, { ok: false, problem: FLAG_PROBLEM.SAVE });
    assertEqual(client.calls.find((call) => call.op === 'remove')?.paths, [newPath]);
    assertEqual(client.state.flagUrl, OLD_URL);
  });

  it('a save whose answer was lost, but which did land, counts as saved: the old file is deleted, not the new one', async () => {
    const client = createFakeClient({
      update: (values, state) => {
        state.flagUrl = values.flag_url; // The database saved it; the answer never arrived.
        return failure('Failed to fetch');
      },
    });
    const { result } = await quietly(async () => uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW }));
    assertEqual(result, { ok: true, flagUrl: newUrl });
    assertEqual(client.ops(), ['upload', 'update', 'read', 'remove']);
    assertEqual(client.calls.find((call) => call.op === 'remove').paths, [OLD_PATH]);
  });

  it("when a failed save can't be checked, the new file is left in storage rather than risk deleting the flag in use", async () => {
    const client = createFakeClient({ update: failure('Failed to fetch'), read: failure('Failed to fetch') });
    const { result } = await quietly(async () => uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW }));
    assertEqual(result, { ok: false, problem: FLAG_PROBLEM.SAVE });
    assertEqual(client.ops(), ['upload', 'update', 'read'], 'nothing deleted');
  });

  it("the same when the row can't be read back at all (hidden by Row Level Security)", async () => {
    const client = createFakeClient({ update: { data: null, error: null }, read: { data: null, error: null } });
    const { result } = await quietly(async () => uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW }));
    assertEqual(result.ok, false);
    assertEqual(client.ops(), ['upload', 'update', 'read']);
  });

  it("a failed delete of the old file still counts as saved: it's logged as left in storage", async () => {
    const removeError = { message: 'Failed to fetch' };
    const client = createFakeClient({ remove: { data: null, error: removeError } });
    const { warnings, result } = await quietly(async () =>
      uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW })
    );
    assertEqual(result, { ok: true, flagUrl: newUrl });
    assert(warnings.some((args) => args.includes(removeError)), "Supabase's error is logged as a warning");
  });

  it("an old file the Storage API skipped (not allowed, or already gone) is logged, and it's still saved", async () => {
    const client = createFakeClient({ remove: { data: [], error: null } });
    const { warnings, result } = await quietly(async () =>
      uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: OLD_URL, now: () => NOW })
    );
    assertEqual(result.ok, true);
    assert(warnings.some((args) => args.some((arg) => String(arg).includes(OLD_PATH))), 'the warning names the file left behind');
  });

  it("an old flag outside the member's folder is never deleted", async () => {
    for (const currentFlagUrl of [publicUrlFor(`${OTHER_MEMBER_ID}/1700000000000.png`), 'https://example.com/flag.png']) {
      const client = createFakeClient({ flagUrl: currentFlagUrl });
      const result = await uploadFlag(client, { memberId: MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl, now: () => NOW });
      assertEqual(result.ok, true);
      assertEqual(client.ops(), ['upload', 'update'], currentFlagUrl);
    }
  });

  it('works on any member the caller may change, as the admin will (ISSUE-024)', async () => {
    const otherUrl = publicUrlFor(`${OTHER_MEMBER_ID}/1700000000000.png`);
    const client = createFakeClient({ flagUrl: otherUrl });
    const result = await uploadFlag(client, { memberId: OTHER_MEMBER_ID, file: await imageFile(8, 8), currentFlagUrl: otherUrl, now: () => NOW });
    assertEqual(result.ok, true);
    assertEqual(client.calls[0].path, `${OTHER_MEMBER_ID}/${NOW.getTime()}.png`, "in that member's folder");
    assertEqual(client.calls.find((call) => call.op === 'update').filters, [['id', OTHER_MEMBER_ID]], "that member's row");
    assertEqual(client.calls.find((call) => call.op === 'remove').paths, [`${OTHER_MEMBER_ID}/1700000000000.png`]);
  });
});

describe('flags: removeFlag', () => {
  it('clears flag_url, then deletes the old file', async () => {
    const client = createFakeClient();
    const result = await removeFlag(client, { memberId: MEMBER_ID, currentFlagUrl: OLD_URL });
    assertEqual(result, { ok: true });
    assertEqual(client.ops(), ['update', 'remove'], 'the URL goes first, so the row never points at a missing file');
    assertEqual(client.calls[0].values, { flag_url: null });
    assertEqual(client.calls[0].filters, [['id', MEMBER_ID]]);
    assertEqual(client.calls[1].paths, [OLD_PATH]);
    assertEqual(client.state.flagUrl, null);
  });

  it('a failed clear deletes nothing, leaves the flag as it was, and says so', async () => {
    const saveError = { message: 'Failed to fetch' };
    const client = createFakeClient({ update: { data: null, error: saveError } });
    const { errors, result } = await quietly(() => removeFlag(client, { memberId: MEMBER_ID, currentFlagUrl: OLD_URL }));
    assertEqual(result, { ok: false, problem: FLAG_PROBLEM.SAVE });
    assertEqual(client.ops(), ['update', 'read'], 'nothing deleted');
    assertEqual(client.state.flagUrl, OLD_URL);
    assert(errors.some((args) => args.includes(saveError)), 'logged');
  });

  it('a clear whose answer was lost, but which did land, counts as done', async () => {
    const client = createFakeClient({
      update: (values, state) => {
        state.flagUrl = values.flag_url;
        return failure();
      },
    });
    const { result } = await quietly(() => removeFlag(client, { memberId: MEMBER_ID, currentFlagUrl: OLD_URL }));
    assertEqual(result, { ok: true });
    assertEqual(client.ops(), ['update', 'read', 'remove']);
  });

  it("a failed delete still counts as removed: the flag is gone from the profile, and the file's left in storage", async () => {
    const client = createFakeClient({ remove: failure() });
    const { warnings, result } = await quietly(() => removeFlag(client, { memberId: MEMBER_ID, currentFlagUrl: OLD_URL }));
    assertEqual(result, { ok: true });
    assertEqual(client.state.flagUrl, null);
    assert(warnings.length > 0, 'logged');
  });
});

/* ------------------------------------------------------------------------- */
/* 6. The upload component                                                   */
/* ------------------------------------------------------------------------- */

describe('flags: the upload component', () => {
  it('with no flag: the default picture, "Upload a flag", no Remove, and the limits in the hint', () => {
    const { root, image, input, choose, remove, hint } = renderWith({ client: createFakeClient({ flagUrl: null }) });
    assertEqual(image.getAttribute('src'), DEFAULT_AVATAR_URL);
    assertEqual(image.getAttribute('alt'), FLAG_TEXT.ALT_DEFAULT);
    assertEqual(choose.textContent, FLAG_TEXT.CHOOSE);
    assertEqual(choose.getAttribute('type'), 'button', 'never submits the profile form around it');
    assertEqual(remove.hidden, true, 'nothing to remove');
    assert(input.hidden, 'the file input is hidden; the button stands in for it');
    assert(hint.textContent.includes('JPEG') && hint.textContent.includes('PNG'), 'the hint names the types');
    assert(plain(hint.textContent).includes('up to 2 MB'), 'and the size limit');
    assert(!mentionsPixelLimit(hint.textContent), `and no pixel limit, since ISSUE-036: ${hint.textContent}`);
    assert(!/\d [M×]|× \d/.test(hint.textContent), 'numbers stay with their units on a narrow screen (no-break spaces)');
    assert((choose.getAttribute('aria-describedby') ?? '').split(' ').includes(hint.id), 'the hint describes the button');
    assertEqual(root.getAttribute('role'), 'group', 'one labelled group');
    assert(root.getAttribute('aria-labelledby'), 'labelled');
  });

  it('with a flag: the flag, "Replace flag" and "Remove flag"', () => {
    const { image, choose, remove } = renderWith();
    assertEqual(image.getAttribute('src'), OLD_URL);
    assertEqual(image.getAttribute('alt'), FLAG_TEXT.ALT_FLAG);
    assertEqual(choose.textContent, FLAG_TEXT.REPLACE);
    assertEqual(remove.hidden, false);
    assertEqual(remove.textContent, FLAG_TEXT.REMOVE);
    assertEqual(remove.getAttribute('type'), 'button');
  });

  it('the button opens the file chooser, which offers only JPEG and PNG', () => {
    const { input, choose } = renderWith();
    assertEqual(FLAG_ACCEPT, 'image/jpeg,image/png');
    assertEqual(input.getAttribute('accept'), FLAG_ACCEPT);
    let opened = 0;
    input.click = () => {
      opened += 1;
    };
    choose.click();
    assertEqual(opened, 1);
  });

  it('choosing a good file shows progress, then the new flag and "Flag saved"; onChange gets the new URL', async () => {
    const hold = deferred();
    const client = createFakeClient({ flagUrl: null, upload: ({ path }) => hold.promise.then(() => ({ data: { path }, error: null })) });
    const changes = [];
    const { root, image, input, choose, remove, feedback } = renderWith({ client, onChange: (url) => changes.push(url) });

    chooseFile(input, await imageFile(40, 20));
    await waitFor(() => client.calls.some((call) => call.op === 'upload'), 'the upload to start');
    assertEqual(feedback.textContent, FLAG_TEXT.UPLOADING);
    assertEqual(choose.disabled, true, 'no second upload while this one runs');
    assertEqual(root.getAttribute('aria-busy'), 'true');
    assertEqual(image.getAttribute('src'), DEFAULT_AVATAR_URL, 'the old picture stays until the new one is saved');

    hold.resolve();
    await waitForResult(root);
    const { path } = client.calls.find((call) => call.op === 'upload');
    assertEqual(feedback.textContent, FLAG_TEXT.UPLOADED);
    assertEqual(feedback.dataset.tone, 'success');
    assertEqual(image.getAttribute('src'), publicUrlFor(path), 'the new flag shows');
    assertEqual(image.getAttribute('alt'), FLAG_TEXT.ALT_FLAG);
    assertEqual(changes, [publicUrlFor(path)], 'onChange told once, with the new URL');
    assertEqual(choose.disabled, false);
    assertEqual(choose.textContent, FLAG_TEXT.REPLACE);
    assertEqual(remove.hidden, false, 'now there is something to remove');
    assertEqual(root.hasAttribute('aria-busy'), false);
    assertEqual(input.value, '', 'the input is emptied, so the same file can be chosen again');
  });

  it('a replacement deletes the old file', async () => {
    const client = createFakeClient();
    const { root, input } = renderWith({ client });
    chooseFile(input, await imageFile(40, 20));
    await waitForResult(root);
    assertEqual(client.calls.find((call) => call.op === 'remove')?.paths, [OLD_PATH]);
  });

  it('a refused file says why, sends nothing, and keeps the flag', async () => {
    const client = createFakeClient();
    const changes = [];
    const { root, image, input, feedback } = renderWith({ client, onChange: (url) => changes.push(url) });
    chooseFile(input, await cutShort(await imageFile(600, 400)));
    await waitForResult(root);
    assertEqual(feedback.textContent, FLAG_MESSAGE.NOT_READABLE);
    assertEqual(feedback.dataset.tone, 'error');
    assertEqual(client.calls, [], 'nothing sent');
    assertEqual(image.getAttribute('src'), OLD_URL);
    assertEqual(changes, []);
  });

  it('a picture over the old 1024 × 1024 limit is saved like any other (ISSUE-036)', async () => {
    const client = createFakeClient();
    const changes = [];
    const { root, input, feedback } = renderWith({ client, onChange: (url) => changes.push(url) });
    chooseFile(input, await imageFile(OVER_OLD_LIMIT[0].width, OVER_OLD_LIMIT[0].height));
    await waitForResult(root);
    assertEqual(feedback.textContent, FLAG_TEXT.UPLOADED);
    assertEqual(client.ops(), ['upload', 'update', 'remove']);
    assertEqual(changes.length, 1, 'the page is told');
  });

  it('none of the wording mentions a pixel limit any more (ISSUE-036)', () => {
    const wording = [
      ...Object.values(FLAG_TEXT),
      ...Object.values(FLAG_MESSAGE).map((message) => (typeof message === 'function' ? message(TWO_MB + 1) : message)),
    ];
    for (const text of wording) {
      assert(!mentionsPixelLimit(text), text);
    }
  });

  it("a failed upload says so and keeps the flag; onChange isn't called", async () => {
    const client = createFakeClient({ upload: failure() });
    const changes = [];
    const { root, image, input, feedback, remove } = renderWith({ client, onChange: (url) => changes.push(url) });
    await quietly(async () => {
      chooseFile(input, await imageFile(40, 20));
      await waitForResult(root);
    });
    assertEqual(feedback.textContent, FLAG_TEXT.UPLOAD_FAILED);
    assertEqual(feedback.dataset.tone, 'error');
    assertEqual(image.getAttribute('src'), OLD_URL);
    assertEqual(remove.hidden, false);
    assertEqual(changes, []);
  });

  it('a failed save says so and keeps the flag', async () => {
    const client = createFakeClient({ update: failure() });
    const { root, image, input, feedback } = renderWith({ client });
    await quietly(async () => {
      chooseFile(input, await imageFile(40, 20));
      await waitForResult(root);
    });
    assertEqual(feedback.textContent, FLAG_TEXT.SAVE_FAILED);
    assertEqual(image.getAttribute('src'), OLD_URL);
  });

  it('Remove: back to the default picture, "Flag removed", onChange(null), and focus moves to the upload button', async () => {
    const client = createFakeClient();
    const changes = [];
    const { root, image, choose, remove, feedback } = renderWith({ client, onChange: (url) => changes.push(url) });
    await attached(root, async () => {
      remove.focus();
      remove.click();
      assertEqual(feedback.textContent, FLAG_TEXT.REMOVING);
      assertEqual(remove.disabled, true);
      await waitForResult(root);
      assertEqual(feedback.textContent, FLAG_TEXT.REMOVED);
      assertEqual(image.getAttribute('src'), DEFAULT_AVATAR_URL);
      assertEqual(image.getAttribute('alt'), FLAG_TEXT.ALT_DEFAULT);
      assertEqual(remove.hidden, true, 'nothing left to remove');
      assertEqual(choose.textContent, FLAG_TEXT.CHOOSE);
      assertEqual(document.activeElement, choose, 'focus is not lost with the hidden button');
    });
    assertEqual(changes, [null]);
    assertEqual(client.ops(), ['update', 'remove']);
  });

  it('a failed remove says so and keeps the flag', async () => {
    const client = createFakeClient({ update: failure() });
    const changes = [];
    const { root, image, remove, feedback } = renderWith({ client, onChange: (url) => changes.push(url) });
    await quietly(async () => {
      remove.click();
      await waitForResult(root);
    });
    assertEqual(feedback.textContent, FLAG_TEXT.REMOVE_FAILED);
    assertEqual(image.getAttribute('src'), OLD_URL);
    assertEqual(remove.hidden, false);
    assertEqual(changes, []);
  });

  it('while one change runs, another choice or Remove is ignored', async () => {
    const hold = deferred();
    const client = createFakeClient({ upload: ({ path }) => hold.promise.then(() => ({ data: { path }, error: null })) });
    const { root, input, remove } = renderWith({ client });
    chooseFile(input, await imageFile(40, 20));
    await waitFor(() => client.calls.some((call) => call.op === 'upload'), 'the upload to start');
    chooseFile(input, await imageFile(20, 20));
    remove.click();
    remove.dispatchEvent(new Event('click')); // Even if a disabled button's click got through.
    await new Promise((resolve) => setTimeout(resolve, 30));
    hold.resolve();
    await waitForResult(root);
    assertEqual(client.calls.filter((call) => call.op === 'upload').length, 1, 'one upload');
    assertEqual(client.ops(), ['upload', 'update', 'remove'], 'and only its own save and tidy-up');
  });

  it('a later failure replaces an earlier confirmation', async () => {
    let fail = false;
    const client = createFakeClient({ upload: ({ path }) => (fail ? failure() : { data: { path }, error: null }) });
    const { root, input, feedback } = renderWith({ client });
    chooseFile(input, await imageFile(40, 20));
    await waitForResult(root);
    assertEqual(feedback.dataset.tone, 'success');
    fail = true;
    await quietly(async () => {
      chooseFile(input, await imageFile(40, 20));
      await waitFor(() => feedback.dataset.tone === 'error', 'the failure');
    });
    assertEqual(feedback.textContent, FLAG_TEXT.UPLOAD_FAILED);
  });

  it("the second upload deletes the first upload's file, not the original's", async () => {
    const client = createFakeClient();
    const { root, input } = renderWith({ client });
    chooseFile(input, await imageFile(40, 20));
    await waitForResult(root);
    const firstPath = client.calls.find((call) => call.op === 'upload').path;
    await new Promise((resolve) => setTimeout(resolve, 2)); // A new millisecond, so a new name.
    chooseFile(input, await imageFile(20, 20));
    await waitFor(() => client.calls.filter((call) => call.op === 'remove').length === 2, 'the second tidy-up');
    const removes = client.calls.filter((call) => call.op === 'remove').map((call) => call.paths);
    assertEqual(removes, [[OLD_PATH], [firstPath]]);
  });

  it('the wording can be changed for the admin (ISSUE-024), and the defaults speak to the member', () => {
    const { image, choose, root } = renderWith({ text: { ALT_FLAG: "Sam's flag", REPLACE: "Replace Sam's flag", LABEL: "Sam's flag" } });
    assertEqual(image.getAttribute('alt'), "Sam's flag");
    assertEqual(choose.textContent, "Replace Sam's flag");
    assert(root.textContent.includes("Sam's flag"), 'the label too');
    assert(FLAG_TEXT.ALT_FLAG.startsWith('Your'), 'by default, it is your flag');
  });

  it("two on one page don't share ids", () => {
    const first = renderWith().root;
    const second = renderWith().root;
    const ids = (root) => [...root.querySelectorAll('[id]')].map((element) => element.id);
    assert(ids(first).length > 0, 'it has ids');
    assertEqual(ids(first).filter((id) => ids(second).includes(id)), []);
  });

  it("a flag_url that isn't https:// never becomes the picture", () => {
    const { image } = renderWith({ flagUrl: 'javascript:alert(1)' });
    assertEqual(image.getAttribute('src'), DEFAULT_AVATAR_URL);
  });
});

/* ------------------------------------------------------------------------- */
/* 7. On the profile page                                                    */
/* ------------------------------------------------------------------------- */

describe('flags: on the profile page', () => {
  /** The profile page's client: the flag fake, plus the profile row's read. */
  function profileClient(flagUrl) {
    const client = createFakeClient({
      flagUrl,
      read: (state) => ({ data: { id: MEMBER_ID, name: 'Casey Jones', country: 'Genovia', flag_url: state.flagUrl, rsvp: 'attending' }, error: null }),
    });
    return client;
  }

  function memberAccount() {
    return { state: ACCOUNT.MEMBER, session: { user: { email: 'casey@example.com' } }, profile: { id: MEMBER_ID, name: 'Casey Jones', role: ROLE.USER } };
  }

  async function renderPage(client, account = memberAccount()) {
    const root = renderProfile({ doc: document, client, account, route: null, retry: () => {}, onLeave: () => {}, logOut: () => {} });
    await waitFor(() => root.querySelector('.profile-flag .flag-upload'), 'the flag slot');
    return root;
  }

  it("the flag slot holds the upload component, with the member's flag; the placeholder is gone", async () => {
    const root = await renderPage(profileClient(OLD_URL));
    const slot = root.querySelector('.profile-flag');
    assertEqual(slot.querySelector('img').getAttribute('src'), OLD_URL);
    assert(slot.querySelector('.flag-upload-choose'), 'an upload button');
    assertEqual(slot.textContent.includes('Placeholder'), false, 'no placeholder');
    assertEqual(slot.querySelector('.flag-upload-choose').form, null, 'the button is outside the profile form, so it can never submit it');
  });

  it("an upload goes to the member's own folder and row, and account.profile.flag_url follows; Remove sets it to null", async () => {
    const client = profileClient(null);
    const account = memberAccount();
    const root = await renderPage(client, account);
    const slot = root.querySelector('.profile-flag');
    chooseFile(slot.querySelector('input[type="file"]'), await imageFile(40, 20));
    await waitForResult(slot);
    const upload = client.calls.find((call) => call.op === 'upload');
    assert(upload.path.startsWith(`${MEMBER_ID}/`), `in the member's folder: ${upload.path}`);
    assertEqual(client.calls.find((call) => call.op === 'update').filters, [['id', MEMBER_ID]]);
    assertEqual(account.profile.flag_url, publicUrlFor(upload.path), 'other views reading the account see the new flag');
    assertEqual(account.profile.name, 'Casey Jones', 'the rest of the account is untouched');

    slot.querySelector('.flag-upload-remove').click();
    await waitFor(() => parts(slot).feedback.textContent === FLAG_TEXT.REMOVED, 'the removal');
    assertEqual(account.profile.flag_url, null);
    assertEqual(slot.querySelector('img').getAttribute('src'), DEFAULT_AVATAR_URL, 'the default avatar');
  });

  it("saving the profile form afterwards doesn't send flag_url", async () => {
    const client = profileClient(null);
    const root = await renderPage(client);
    const slot = root.querySelector('.profile-flag');
    chooseFile(slot.querySelector('input[type="file"]'), await imageFile(40, 20));
    await waitForResult(slot);
    const nameInput = root.querySelector('input[name="name"]');
    nameInput.value = 'Casey J';
    root.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
    await waitFor(() => client.calls.filter((call) => call.op === 'update').length === 2, 'the profile save');
    assertEqual(client.calls.filter((call) => call.op === 'update')[1].values, { name: 'Casey J' });
  });
});

/* ------------------------------------------------------------------------- */
/* 8. Layout, with the real stylesheet                                       */
/* ------------------------------------------------------------------------- */

describe('flags: layout', () => {
  it("on a 360 px phone: nothing wider than the screen, 44 px buttons, a round picture beside the text, and no gap above an empty status line", async () => {
    const { root } = renderWith();
    const frame = document.createElement('iframe');
    frame.style.width = `${PHONE_WIDTH_PX}px`;
    try {
      const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
      assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
      document.body.append(frame);
      const doc = frame.contentDocument;
      const style = doc.createElement('style');
      style.textContent = await response.text();
      doc.head.append(style);
      doc.body.append(doc.adoptNode(root));
      const { image, choose, remove, feedback } = parts(root);
      const imageBox = image.getBoundingClientRect();
      const textBox = root.querySelector('.flag-upload-text').getBoundingClientRect();
      assertEqual(doc.documentElement.scrollWidth > PHONE_WIDTH_PX, false, 'nothing is wider than the phone');
      for (const button of [choose, remove]) {
        assert(button.getBoundingClientRect().height >= MIN_TOUCH_TARGET_PX, `${button.textContent}: ${button.getBoundingClientRect().height}px tall`);
      }
      assert(imageBox.width > 0 && Math.abs(imageBox.width - imageBox.height) < 1, `the picture is square: ${imageBox.width}×${imageBox.height}`);
      assertEqual(frame.contentWindow.getComputedStyle(image).borderRadius, '50%', 'round, like the other avatars');
      assert(imageBox.right <= textBox.left, `the text is beside the picture, not under it: ${imageBox.right} vs ${textBox.left}`);
      assert(Math.abs(imageBox.top - textBox.top) < 1, 'their tops line up');
      assertEqual(frame.contentWindow.getComputedStyle(feedback).marginTop, '0px', 'an empty status line takes no room');
    } finally {
      frame.remove();
    }
  });
});
