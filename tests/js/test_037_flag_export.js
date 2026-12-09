/**
 * tests/js/test_037_flag_export.js: downloading every guest's flag as one
 * ZIP file, from the admin's Flags panel at #/admin/flags (ISSUE-037,
 * ADR-046; SPEC § Admin Panel → Flag Export).
 *
 * Covers:
 *  1. zip.js's crc32 against published check values.
 *  2. zip.js's buildZip, read back by a small ZIP reader written here from
 *     the format's documentation (PKWARE's APPNOTE), not from zip.js: local
 *     headers, central directory, end record, offsets, sizes, CRCs, names
 *     (UTF-8 flag set), the date, and what it refuses.
 *  3. File names: "<Country> - <Name>.<ext>", made safe, cut to 50
 *     characters, and duplicates numbered " (2)" ignoring case.
 *  4. Who's fetched and who's listed: active guests with a flag are
 *     fetched, the admin included whatever their RSVP; active guests without
 *     one are listed; removed guests are neither.
 *  5. Fetching: through the client's public URL for the path flags.js's
 *     flagPathFromUrl finds (so ISSUE-033's /api form works too), the
 *     extension from the first bytes, failures listed, progress counted.
 *  6. missing-flags.txt.
 *  7. The panel: the missing list when it opens, progress, the ZIP saved as
 *     board-game-olympics-flags-<year>.zip, failures listed, nothing saved
 *     when no flag could be fetched, leaving mid-download, a failed load.
 *  8. In the admin page: the Flags link after Users, and the panel.
 *  9. The look, with the real stylesheet, on a phone.
 *
 * Nothing touches the network: the Supabase client and fetch() are fakes.
 * Opening a real ZIP in Finder (and Windows Explorer) is the manual
 * checklist, tests/manual/test_037_flag_export.md.
 */

import { describe, it, assert, assertEqual, assertThrows } from '../harness.js';
import { ZIP_MIME_TYPE, buildZip, crc32 } from '../../public/js/zip.js';
import {
  FLAGS_TEXT,
  FLAG_EXPORT_COLUMNS,
  FLAG_FAILURE,
  MAX_NAME_PART_LENGTH,
  MISSING_FLAGS_FILE,
  buildFlagZip,
  buildMissingFlagsText,
  fetchFlags,
  flagFileName,
  flagImageExtension,
  flagZipName,
  loadFlagGuests,
  numberDuplicateNames,
  renderFlagsPanel,
  safeFileNamePart,
  saveBlob,
  selectFlagGuests,
} from '../../public/js/admin-flags.js';
import { FLAG_BUCKET } from '../../public/js/flags.js';
import { ADMIN_PANELS, renderAdmin } from '../../public/js/admin.js';
import { ACCOUNT, PAGE, ROLE } from '../../public/js/router.js';

/** The repo root, as served by tests/run.sh, for reading the stylesheet. */
const REPO_ROOT = new URL('../../', import.meta.url);

const encoder = new TextEncoder();
const bytesOf = (text) => encoder.encode(text);

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

const SUPABASE_URL = 'https://project.supabase.co';
const PROXY_ORIGIN = 'https://bgo.example';
const YEAR = 2026;

/** What supabase-js's getPublicUrl() gives for a path in the flags bucket, on dev. */
function publicUrlFor(path) {
  return `${SUPABASE_URL}/storage/v1/object/public/${FLAG_BUCKET}/${path}`;
}

/** The same file through ISSUE-033's same-origin proxy. */
function proxyUrlFor(path) {
  return `${PROXY_ORIGIN}/api/storage/v1/object/public/${FLAG_BUCKET}/${path}`;
}

/** The first bytes of each format, then a little more so the files differ. */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const png = (...more) => new Uint8Array([...PNG_SIGNATURE, ...more]);
const jpeg = (...more) => new Uint8Array([...JPEG_SIGNATURE, 0xe0, ...more]);
/** A GIF: a real picture, but not one a flag can be. */
const GIF = bytesOf('GIF89a\x01\x00\x01\x00');

const ADMIN_ID = '0a0a0a0a-0000-4000-8000-000000000037';
const CASEY_ID = '1b1b1b1b-0000-4000-8000-000000000037';
const CASEY_TWO_ID = '2c2c2c2c-0000-4000-8000-000000000037';
const DANA_ID = '3d3d3d3d-0000-4000-8000-000000000037';
const LEE_ID = '4e4e4e4e-0000-4000-8000-000000000037';
const MORGAN_ID = '5f5f5f5f-0000-4000-8000-000000000037';
const PRIYA_ID = '6a6a6a6a-0000-4000-8000-000000000037';
const ZOE_ID = '7b7b7b7b-0000-4000-8000-000000000037';
const PAT_ID = '8c8c8c8c-0000-4000-8000-000000000037';

const pathOf = (id, name) => `${id}/${name}`;

const CASEY_PATH = pathOf(CASEY_ID, '1767225600000.png');
const CASEY_TWO_PATH = pathOf(CASEY_TWO_ID, '1767225600001.png');
const ADMIN_PATH = pathOf(ADMIN_ID, '1767225600002.png');
const MORGAN_PATH = pathOf(MORGAN_ID, '1767225600003.png'); // named .png, but the bytes are a JPEG
const ZOE_PATH = pathOf(ZOE_ID, '1767225600004.jpg');
const LEE_PATH = pathOf(LEE_ID, '1767225600005.png');

/** Each flag's bytes, by the URL the panel should fetch. */
const FLAG_BYTES = Object.freeze({
  [publicUrlFor(CASEY_PATH)]: png(1),
  [publicUrlFor(CASEY_TWO_PATH)]: png(2),
  [publicUrlFor(ADMIN_PATH)]: png(3),
  [publicUrlFor(MORGAN_PATH)]: jpeg(4),
  [publicUrlFor(ZOE_PATH)]: jpeg(5),
  [publicUrlFor(LEE_PATH)]: png(6),
});

/** The guest list, as admin_list_users() returns it: sorted by lower(name), then id. */
const GUESTS = Object.freeze(
  [
    // Same name and country as the next, in other letters' case: the second file gets " (2)".
    { id: CASEY_ID, name: 'Casey Jones', country: 'Genovia', flag_url: publicUrlFor(CASEY_PATH), rsvp: 'attending', role: 'user', is_active: true },
    { id: CASEY_TWO_ID, name: 'CASEY JONES', country: 'genovia', flag_url: publicUrlFor(CASEY_TWO_PATH), rsvp: 'attending', role: 'user', is_active: true },
    { id: DANA_ID, name: 'Dana Wu', country: 'Freedonia', flag_url: null, rsvp: 'no_response', role: 'user', is_active: true },
    // Removed, with a flag: neither fetched nor listed.
    { id: LEE_ID, name: 'Lee Park', country: 'Freedonia', flag_url: publicUrlFor(LEE_PATH), rsvp: 'attending', role: 'user', is_active: false },
    // A flag and no country yet; the flag_url is in ISSUE-033's proxy form.
    { id: MORGAN_ID, name: 'Morgan Ellis', country: null, flag_url: proxyUrlFor(MORGAN_PATH), rsvp: 'attending', role: 'user', is_active: true },
    // Removed, with no flag: not listed either.
    { id: PAT_ID, name: 'Pat Kim', country: 'Ruritania', flag_url: null, rsvp: 'no_response', role: 'user', is_active: false },
    { id: PRIYA_ID, name: 'Priya Natarajan', country: null, flag_url: null, rsvp: 'not_attending', role: 'user', is_active: true },
    // The admin, not coming this year, with a flag: still in the ZIP.
    { id: ADMIN_ID, name: 'Robin Host', country: 'Ruritania', flag_url: publicUrlFor(ADMIN_PATH), rsvp: 'not_attending', role: 'admin', is_active: true },
    { id: ZOE_ID, name: 'Zoë Ærø', country: 'Grand Fenwick', flag_url: publicUrlFor(ZOE_PATH), rsvp: 'no_response', role: 'user', is_active: true },
  ].map((guest) => Object.freeze(guest))
);

const guest = (id) => GUESTS.find((candidate) => candidate.id === id);

/** The files the ZIP should hold for GUESTS, in the guest list's order, then the list. */
const EXPECTED_ZIP_NAMES = Object.freeze([
  'Genovia - Casey Jones.png',
  'genovia - CASEY JONES (2).png',
  'No country - Morgan Ellis.jpg',
  'Ruritania - Robin Host.png',
  'Grand Fenwick - Zoë Ærø.jpg',
  'missing-flags.txt',
]);

const ADMIN_ACCOUNT = Object.freeze({
  state: ACCOUNT.MEMBER,
  session: { user: { id: 'aaaa0000-0000-4000-8000-000000000037', email: 'robin@example.test' } },
  profile: { id: ADMIN_ID, name: 'Robin Host', role: ROLE.ADMIN },
});

/** A fixed moment for the files' dates: 13 February 2026, 19:30:46, in this browser's zone. */
const MODIFIED = new Date(2026, 1, 13, 19, 30, 46);

/* ------------------------------------------------------------------------- */
/* Fakes and helpers                                                         */
/* ------------------------------------------------------------------------- */

/** Lets pending promise callbacks and zero-delay timers run. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Waits until `predicate()` is true; fails after a second, naming what it waited for. */
async function waitFor(predicate, what) {
  const deadline = Date.now() + 1000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await settle();
  }
}

/** Records console.error and console.warn calls while `fn` runs. */
async function captureConsole(fn) {
  const original = { error: console.error, warn: console.warn };
  const calls = [];
  console.error = (...args) => calls.push(['error', ...args]);
  console.warn = (...args) => calls.push(['warn', ...args]);
  try {
    await fn();
  } finally {
    Object.assign(console, original);
  }
  return calls;
}

/** A promise with its resolve function, to hold a request until the test lets it go. */
function gate() {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

/**
 * A stand-in for the supabase-js client:
 *   rpc('current_event_year')                 { data: year }
 *   rpc('admin_list_users').select(columns)   the guests, with only those columns
 *   storage.from('flags').getPublicUrl(path)  { data: { publicUrl } }, as on dev
 * `failures` maps 'current_event_year' or 'admin_list_users' to answers to give
 * instead, in turn. `hold` delays every answer until it opens. `calls`
 * records each request.
 */
function createFakeClient({ guests = GUESTS, year = YEAR, failures = {}, hold = null } = {}) {
  const calls = [];
  const scripted = Object.fromEntries(Object.entries(failures).map(([name, answers]) => [name, [...answers]]));
  const pick = (row, columns) => Object.fromEntries(columns.split(',').map((column) => [column, row[column]]));
  const answer = (name, compute) => Promise.resolve(hold?.promise).then(() => scripted[name]?.shift() ?? compute());

  return {
    calls,
    rpc(name, args) {
      const request = { op: 'rpc', name, args, columns: null };
      const compute = () => {
        if (name === 'current_event_year') {
          return { data: year, error: null };
        }
        if (name === 'admin_list_users') {
          return { data: guests.map((row) => (request.columns ? pick(row, request.columns) : { ...row })), error: null };
        }
        return { data: null, error: { message: `unexpected rpc ${name}` } };
      };
      const chain = {
        select(columns) {
          request.columns = columns;
          return chain;
        },
        then(resolve, reject) {
          calls.push(request);
          return answer(name, compute).then(resolve, reject);
        },
      };
      return chain;
    },
    storage: {
      from(bucket) {
        return {
          getPublicUrl(path) {
            calls.push({ op: 'getPublicUrl', bucket, path });
            return { data: { publicUrl: `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${path}` } };
          },
        };
      },
    },
  };
}

/**
 * A stand-in for fetch(). `files` maps a URL to its bytes; any other URL is
 * a 404. `rejects` is a set of URLs that fail as a network error does.
 * `hold` delays every answer until it opens. `calls` records each request.
 */
function createFakeFetch({ files = FLAG_BYTES, rejects = new Set(), statuses = {}, hold = null } = {}) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    await hold?.promise;
    if (options.signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    if (rejects.has(String(url))) {
      throw new TypeError('Failed to fetch');
    }
    if (statuses[url]) {
      return new Response('nope', { status: statuses[url] });
    }
    const bytes = files[url];
    return bytes ? new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/png' } }) : new Response('Not found', { status: 404 });
  };
  return { fetch, calls };
}

/** A save() stand-in that records what it was given and returns a made-up object URL. */
function createFakeSave() {
  const saves = [];
  const save = (blob, fileName) => {
    saves.push({ blob, fileName });
    return `blob:${PROXY_ORIGIN}/fake-${saves.length}`;
  };
  return { save, saves };
}

/** The bytes of a Blob. */
async function blobBytes(blob) {
  return new Uint8Array(await blob.arrayBuffer());
}

/** Draws the Flags panel and lets its load finish. */
async function openPanel({ client = createFakeClient(), fetchFake = createFakeFetch(), saveFake = createFakeSave(), now = () => MODIFIED } = {}) {
  const leaveCallbacks = [];
  const panel = renderFlagsPanel(
    { doc: document, client, account: ADMIN_ACCOUNT, subpath: [], onLeave: (callback) => leaveCallbacks.push(callback) },
    { fetch: fetchFake.fetch, save: saveFake.save, now }
  );
  document.body.append(panel);
  await waitFor(() => !panel.querySelector('.admin-flags-status'), 'the guest list to load');
  return {
    panel,
    client,
    fetchFake,
    saveFake,
    leave: () => leaveCallbacks.forEach((callback) => callback()),
    remove: () => panel.remove(),
  };
}

/** The visible text of the element matching `selector`, or null. */
function textOf(root, selector) {
  return root.querySelector(selector)?.textContent.trim() ?? null;
}

/** Each list item's text under `selector`. */
function itemsOf(root, selector) {
  return [...root.querySelectorAll(`${selector} li`)].map((item) => item.textContent.trim());
}

/* --- A ZIP reader, from PKWARE's APPNOTE.TXT, independent of zip.js -------- */

const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const CENTRAL_HEADER_SIGNATURE = 0x02014b50;
const END_RECORD_SIGNATURE = 0x06054b50;
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_RECORD_BYTES = 22;
const UTF8_NAME_FLAG = 0x0800;
const STORED = 0;

/** A DOS date and time as their parts. Seconds are stored halved. */
function dosDateTime(date, time) {
  return {
    year: (date >> 9) + 1980,
    month: (date >> 5) & 0x0f,
    day: date & 0x1f,
    hours: time >> 11,
    minutes: (time >> 5) & 0x3f,
    seconds: (time & 0x1f) * 2,
  };
}

/**
 * Reads a ZIP with no archive comment: the end record, then every central
 * directory entry, then the local header and data each points at. Checks
 * signatures and that the two headers agree, and that nothing is left over.
 */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at) => view.getUint16(at, true);
  const u32 = (at) => view.getUint32(at, true);
  const decoder = new TextDecoder('utf-8', { fatal: true });

  const endAt = bytes.length - END_RECORD_BYTES;
  assert(endAt >= 0, 'long enough for an end record');
  assertEqual(u32(endAt), END_RECORD_SIGNATURE, 'end record signature');
  const end = {
    diskNumber: u16(endAt + 4),
    directoryDisk: u16(endAt + 6),
    entriesOnDisk: u16(endAt + 8),
    totalEntries: u16(endAt + 10),
    directorySize: u32(endAt + 12),
    directoryOffset: u32(endAt + 16),
    commentLength: u16(endAt + 20),
  };
  assertEqual(end.directoryOffset + end.directorySize, endAt, 'the central directory ends where the end record starts');

  const entries = [];
  let at = end.directoryOffset;
  let localEnd = 0;
  for (let index = 0; index < end.totalEntries; index += 1) {
    assertEqual(u32(at), CENTRAL_HEADER_SIGNATURE, `central header ${index} signature`);
    const central = {
      versionMadeBy: u16(at + 4),
      versionNeeded: u16(at + 6),
      flags: u16(at + 8),
      method: u16(at + 10),
      time: u16(at + 12),
      date: u16(at + 14),
      crc: u32(at + 16),
      compressedSize: u32(at + 20),
      size: u32(at + 24),
      nameLength: u16(at + 28),
      extraLength: u16(at + 30),
      commentLength: u16(at + 32),
      diskStart: u16(at + 34),
      internalAttributes: u16(at + 36),
      externalAttributes: u32(at + 38),
      localOffset: u32(at + 42),
    };
    const nameBytes = bytes.subarray(at + CENTRAL_HEADER_BYTES, at + CENTRAL_HEADER_BYTES + central.nameLength);
    central.name = decoder.decode(nameBytes);
    at += CENTRAL_HEADER_BYTES + central.nameLength + central.extraLength + central.commentLength;

    const local = central.localOffset;
    assertEqual(u32(local), LOCAL_HEADER_SIGNATURE, `${central.name}: local header signature`);
    const header = {
      versionNeeded: u16(local + 4),
      flags: u16(local + 6),
      method: u16(local + 8),
      time: u16(local + 10),
      date: u16(local + 12),
      crc: u32(local + 14),
      compressedSize: u32(local + 18),
      size: u32(local + 22),
      nameLength: u16(local + 26),
      extraLength: u16(local + 28),
    };
    const localName = bytes.subarray(local + LOCAL_HEADER_BYTES, local + LOCAL_HEADER_BYTES + header.nameLength);
    assertEqual(localName, nameBytes, `${central.name}: the local header has the same name`);
    for (const field of ['versionNeeded', 'flags', 'method', 'time', 'date', 'crc', 'compressedSize', 'size']) {
      assertEqual(header[field], central[field], `${central.name}: ${field} is the same in both headers`);
    }
    const dataAt = local + LOCAL_HEADER_BYTES + header.nameLength + header.extraLength;
    const data = bytes.slice(dataAt, dataAt + header.compressedSize);
    assertEqual(data.length, header.compressedSize, `${central.name}: all its data is there`);
    localEnd = Math.max(localEnd, dataAt + header.compressedSize);
    entries.push({ ...central, data, modified: dosDateTime(central.date, central.time) });
  }
  assertEqual(at, endAt, 'the directory holds exactly totalEntries entries');
  assertEqual(localEnd, end.directoryOffset, 'the files end where the central directory starts, with nothing between');
  return { end, entries };
}

/** Reads a Blob as a ZIP. */
async function readZipBlob(blob) {
  return readZip(await blobBytes(blob));
}

/* ------------------------------------------------------------------------- */
/* 1. CRC-32                                                                 */
/* ------------------------------------------------------------------------- */

describe('flag export: crc32', () => {
  it('matches the published check value: "123456789" gives cbf43926', () => {
    assertEqual(crc32(bytesOf('123456789')), 0xcbf43926);
  });

  it('matches other known values (as zlib computes them), as an unsigned number', () => {
    const cases = [
      ['', 0x00000000],
      ['a', 0xe8b7be43],
      ['The quick brown fox jumps over the lazy dog', 0x414fa339],
      ['Zoë', 0x67ac422a],
    ];
    for (const [text, expected] of cases) {
      assertEqual(crc32(bytesOf(text)), expected, JSON.stringify(text));
    }
    assertEqual(crc32(new Uint8Array(Array.from({ length: 256 }, (_, index) => index))), 0x29058c73, 'bytes 0 to 255');
    assertEqual(crc32(new Uint8Array(1024 * 1024)), 0xa738ea1c, '1 MB of zeros');
  });

  it('reads only the bytes a view covers', () => {
    const buffer = bytesOf('xx123456789yy');
    assertEqual(crc32(buffer.subarray(2, 11)), 0xcbf43926);
  });
});

/* ------------------------------------------------------------------------- */
/* 2. buildZip                                                               */
/* ------------------------------------------------------------------------- */

describe('flag export: buildZip', () => {
  it('is a Blob of type application/zip', () => {
    const zip = buildZip([{ name: 'a.txt', data: bytesOf('a') }], { modified: MODIFIED });
    assert(zip instanceof Blob, 'a Blob');
    assertEqual(zip.type, 'application/zip');
    assertEqual(ZIP_MIME_TYPE, 'application/zip');
  });

  it('reads back: names, data, CRCs, sizes and offsets, in the order given', async () => {
    const files = [
      { name: 'check.txt', data: bytesOf('123456789') },
      { name: 'Grand Fenwick - Zoë Ærø.png', data: png(1, 2, 3) },
      { name: 'empty.txt', data: new Uint8Array(0) },
      { name: 'Ruritania - 🎲 Dice.jpg', data: jpeg(9, 8, 7) },
    ];
    const { end, entries } = await readZipBlob(buildZip(files, { modified: MODIFIED }));
    assertEqual(end.totalEntries, files.length);
    assertEqual(end.entriesOnDisk, files.length);
    assertEqual(entries.map((entry) => entry.name), files.map((file) => file.name), 'the names, in order, decoded as UTF-8');
    for (const [index, file] of files.entries()) {
      const entry = entries[index];
      assertEqual(entry.data, file.data, `${file.name}: the same bytes`);
      assertEqual(entry.size, file.data.length, `${file.name}: size`);
      assertEqual(entry.compressedSize, file.data.length, `${file.name}: stored, so the same size`);
    }
    assertEqual(entries[0].crc, 0xcbf43926, "check.txt's CRC is the published value");
    assertEqual(entries[2].crc, 0, "an empty file's CRC is 0");
    assertEqual(entries[0].localOffset, 0, 'the first file starts the ZIP');
  });

  it('marks every name as UTF-8, stores rather than compresses, and needs version 2.0', async () => {
    const { entries } = await readZipBlob(buildZip([{ name: 'Zoë.png', data: png() }, { name: 'plain.txt', data: bytesOf('x') }], { modified: MODIFIED }));
    for (const entry of entries) {
      assertEqual(entry.flags, UTF8_NAME_FLAG, `${entry.name}: only bit 11 (UTF-8 names) is set`);
      assertEqual(entry.method, STORED, `${entry.name}: method 0, stored`);
      assertEqual(entry.versionNeeded, 20, `${entry.name}: version needed 2.0`);
    }
  });

  it('says the files were made on MS-DOS with no attributes, so unzipping gives them ordinary permissions', async () => {
    // A Unix "made by" with zero attributes makes macOS's Archive Utility
    // extract files nobody may read.
    const { entries } = await readZipBlob(buildZip([{ name: 'a.png', data: png() }], { modified: MODIFIED }));
    assertEqual(entries[0].versionMadeBy >> 8, 0, 'made by MS-DOS (0)');
    assertEqual(entries[0].externalAttributes, 0);
    assertEqual(entries[0].internalAttributes, 0);
    assertEqual(entries[0].diskStart, 0);
    assertEqual(entries[0].extraLength, 0);
    assertEqual(entries[0].commentLength, 0);
  });

  it('dates every file with the time given, in local time, to the even second', async () => {
    const { entries } = await readZipBlob(buildZip([{ name: 'a.png', data: png() }], { modified: MODIFIED }));
    assertEqual(entries[0].modified, { year: 2026, month: 2, day: 13, hours: 19, minutes: 30, seconds: 46 });
  });

  it('dates a time before 1980, which a ZIP cannot hold, as 1 January 1980', async () => {
    const { entries } = await readZipBlob(buildZip([{ name: 'a.png', data: png() }], { modified: new Date(1975, 5, 1, 12, 0, 0) }));
    assertEqual(entries[0].modified, { year: 1980, month: 1, day: 1, hours: 0, minutes: 0, seconds: 0 });
  });

  it('has a single-disk end record with no comment, and no files makes just the end record', async () => {
    const bytes = await blobBytes(buildZip([], { modified: MODIFIED }));
    assertEqual(bytes.length, END_RECORD_BYTES);
    const { end, entries } = readZip(bytes);
    assertEqual(entries.length, 0);
    assertEqual(end, { diskNumber: 0, directoryDisk: 0, entriesOnDisk: 0, totalEntries: 0, directorySize: 0, directoryOffset: 0, commentLength: 0 });
  });

  it('is exactly the headers, names and data, with nothing else', async () => {
    const files = [
      { name: 'one.png', data: png(1) },
      { name: 'twö.jpg', data: jpeg(2, 2) },
    ];
    const bytes = await blobBytes(buildZip(files, { modified: MODIFIED }));
    const nameBytes = files.map((file) => bytesOf(file.name).length);
    const expected =
      files.reduce((total, file, index) => total + LOCAL_HEADER_BYTES + nameBytes[index] + file.data.length, 0) +
      nameBytes.reduce((total, length) => total + CENTRAL_HEADER_BYTES + length, 0) +
      END_RECORD_BYTES;
    assertEqual(bytes.length, expected);
  });

  it('refuses entries it would write wrongly, rather than making a broken ZIP', () => {
    assertThrows(() => buildZip([{ name: '', data: png() }]), TypeError);
    assertThrows(() => buildZip([{ name: 42, data: png() }]), TypeError);
    assertThrows(() => buildZip([{ name: 'a.png', data: [1, 2, 3] }]), TypeError);
    assertThrows(() => buildZip([{ name: 'a.png', data: png() }, { name: 'a.png', data: png() }]), TypeError);
    assertThrows(() => buildZip([{ name: 'x'.repeat(0x10000), data: png() }]), RangeError);
    assertThrows(() => buildZip([{ name: 'a.png', data: png() }], { modified: new Date('not a date') }), TypeError);
  });
});

/* ------------------------------------------------------------------------- */
/* 3. File names                                                             */
/* ------------------------------------------------------------------------- */

describe('flag export: file names', () => {
  it('are "<Country> - <Name>.<ext>", with the extension given', () => {
    assertEqual(flagFileName({ country: 'Genovia', name: 'Casey Jones' }, 'png'), 'Genovia - Casey Jones.png');
    assertEqual(flagFileName({ country: 'Genovia', name: 'Casey Jones' }, 'jpg'), 'Genovia - Casey Jones.jpg');
  });

  it('say "No country" for a guest with a flag but no country yet', () => {
    assertEqual(flagFileName({ country: null, name: 'Morgan Ellis' }, 'png'), 'No country - Morgan Ellis.png');
    assertEqual(flagFileName({ country: '   ', name: 'Morgan Ellis' }, 'png'), 'No country - Morgan Ellis.png');
    assertEqual(flagFileName({ name: 'Morgan Ellis' }, 'png'), 'No country - Morgan Ellis.png');
  });

  it('turn / \\ : * ? " < > | into _', () => {
    assertEqual(safeFileNamePart('A/B\\C:D*E?F"G<H>I|J'), 'A_B_C_D_E_F_G_H_I_J');
    assertEqual(flagFileName({ country: 'AC/DC', name: 'Who? Me: "Yes"' }, 'png'), 'AC_DC - Who_ Me_ _Yes_.png');
  });

  it('turn control characters into _, so a name can never add a line or hide one', () => {
    assertEqual(safeFileNamePart('Tab\there\nnew\rline'), 'Tab_here_new_line');
    assertEqual(safeFileNamePart('nul\u0000del\u007fc1\u0085end'), 'nul_del_c1_end');
  });

  it('drop leading and trailing dots and spaces', () => {
    assertEqual(safeFileNamePart('  ..Hidden.. '), 'Hidden');
    assertEqual(safeFileNamePart('.bashrc'), 'bashrc');
    assertEqual(safeFileNamePart('Casey Jr.'), 'Casey Jr');
    assertEqual(safeFileNamePart('Mid. Dle'), 'Mid. Dle', 'dots and spaces inside stay');
    assertEqual(flagFileName({ country: ' .Genovia. ', name: ' Casey Jones ' }, 'png'), 'Genovia - Casey Jones.png');
  });

  it('use "_" for a part that would otherwise be empty', () => {
    assertEqual(safeFileNamePart('...'), '_');
    assertEqual(flagFileName({ country: '. .', name: 'Casey' }, 'png'), '_ - Casey.png');
  });

  it('keep accented and other non-English letters, in their composed form', () => {
    assertEqual(safeFileNamePart('Zoë Ærøskøbing'), 'Zoë Ærøskøbing');
    assertEqual(safeFileNamePart('Zoë'), 'Zoë', 'e + combining diaeresis becomes ë');
    assertEqual(safeFileNamePart('Ελλάδα 日本'), 'Ελλάδα 日本');
  });

  it('cut each part to 50 characters, counting characters rather than UTF-16 units', () => {
    assertEqual(MAX_NAME_PART_LENGTH, 50);
    assertEqual(safeFileNamePart('x'.repeat(100)), 'x'.repeat(50));
    const dice = safeFileNamePart('🎲'.repeat(60));
    assertEqual([...dice].length, 50, '50 dice');
    assertEqual(dice, '🎲'.repeat(50), 'no die cut in half');
    const name = flagFileName({ country: 'C'.repeat(80), name: 'N'.repeat(80) }, 'png');
    assertEqual(name, `${'C'.repeat(50)} - ${'N'.repeat(50)}.png`);
  });

  it('drop a space or dot the cut leaves at the end', () => {
    assertEqual(safeFileNamePart(`${'x'.repeat(49)} tail`), 'x'.repeat(49));
    assertEqual(safeFileNamePart(`${'x'.repeat(48)}. tail`), 'x'.repeat(48));
  });

  it("stay within macOS's 255-byte limit even for long names in 3- and 4-byte letters, with room for \" (2)\"", () => {
    const long = flagFileName({ country: '漢'.repeat(50), name: '字'.repeat(50) }, 'png');
    const numbered = numberDuplicateNames([long, long, long])[2];
    assert(bytesOf(numbered).length <= 255, `${bytesOf(numbered).length} bytes: ${numbered}`);
    assert(long.startsWith('漢') && long.includes(' - 字') && long.endsWith('.png'), long);
    const emoji = flagFileName({ country: '🎲'.repeat(50), name: '🏆'.repeat(50) }, 'jpg');
    assert(bytesOf(emoji).length <= 255 - ' (99)'.length, `${bytesOf(emoji).length} bytes`);
    assert(emoji.endsWith('.jpg') && !emoji.includes('�'), 'whole characters only');
  });

  it('number duplicates " (2)", " (3)" in order, before the extension', () => {
    assertEqual(numberDuplicateNames(['A.png', 'B.png', 'A.png', 'A.png']), ['A.png', 'B.png', 'A (2).png', 'A (3).png']);
  });

  it('count names that differ only in case as the same, as Windows and macOS do', () => {
    assertEqual(numberDuplicateNames(['Genovia - Casey Jones.png', 'GENOVIA - casey jones.png']), [
      'Genovia - Casey Jones.png',
      'GENOVIA - casey jones (2).png',
    ]);
  });

  it("don't number names that differ only by extension", () => {
    assertEqual(numberDuplicateNames(['A.png', 'A.jpg']), ['A.png', 'A.jpg']);
  });

  it('skip a number another file already has', () => {
    assertEqual(numberDuplicateNames(['A (2).png', 'A.png', 'A.png']), ['A (2).png', 'A.png', 'A (3).png']);
  });

  it('treat a decomposed accent as the same name as a composed one', () => {
    const composed = flagFileName({ country: 'Genovia', name: 'Zoë' }, 'png');
    const decomposed = flagFileName({ country: 'Genovia', name: 'Zoë' }, 'png');
    assertEqual(numberDuplicateNames([composed, decomposed]), ['Genovia - Zoë.png', 'Genovia - Zoë (2).png']);
  });

  it('name the ZIP for the event year', () => {
    assertEqual(flagZipName(2026), 'board-game-olympics-flags-2026.zip');
    assertEqual(flagZipName(2027), 'board-game-olympics-flags-2027.zip');
  });
});

/* ------------------------------------------------------------------------- */
/* 4. Who's fetched, who's listed                                            */
/* ------------------------------------------------------------------------- */

describe("flag export: who's included", () => {
  it('fetches active guests with a flag, the admin included though not coming; lists active guests without one; skips removed guests', () => {
    const { withFlag, missing } = selectFlagGuests(GUESTS);
    assertEqual(
      withFlag.map((row) => row.name),
      ['Casey Jones', 'CASEY JONES', 'Morgan Ellis', 'Robin Host', 'Zoë Ærø'],
      'in the guest list order'
    );
    assertEqual(missing.map((row) => row.name), ['Dana Wu', 'Priya Natarajan']);
  });

  it('counts a blank flag_url as no flag, and only is_active === true as active', () => {
    const rows = [
      { id: CASEY_ID, name: 'Blank', flag_url: '   ', is_active: true, rsvp: 'attending' },
      { id: DANA_ID, name: 'Empty', flag_url: '', is_active: true, rsvp: 'attending' },
      { id: LEE_ID, name: 'Unknown', flag_url: publicUrlFor(LEE_PATH), is_active: undefined, rsvp: 'attending' },
    ];
    const { withFlag, missing } = selectFlagGuests(rows);
    assertEqual(withFlag, []);
    assertEqual(missing.map((row) => row.name), ['Blank', 'Empty']);
  });

  it("reads the guests through admin_list_users() with only the columns it needs, and the year from current_event_year()", async () => {
    const client = createFakeClient();
    const { year, guests } = await loadFlagGuests(client);
    assertEqual(year, YEAR);
    assertEqual(guests.length, GUESTS.length);
    assertEqual(FLAG_EXPORT_COLUMNS, 'id,name,country,flag_url,rsvp,is_active');
    const list = client.calls.find((call) => call.name === 'admin_list_users');
    assertEqual(list.columns, FLAG_EXPORT_COLUMNS, 'no email addresses: the export has no use for them');
    assert(client.calls.some((call) => call.name === 'current_event_year'), 'asks for the year');
  });

  it('passes a failed load on, and refuses a year that is not a whole number', async () => {
    const refused = { data: null, error: { code: '42501', message: 'only an active admin may list users' } };
    let error = null;
    try {
      await loadFlagGuests(createFakeClient({ failures: { admin_list_users: [refused] } }));
    } catch (caught) {
      error = caught;
    }
    assertEqual(error?.code, '42501');
    error = null;
    try {
      await loadFlagGuests(createFakeClient({ year: '2026' }));
    } catch (caught) {
      error = caught;
    }
    assert(error instanceof TypeError, `a TypeError, got ${error}`);
  });
});

/* ------------------------------------------------------------------------- */
/* 5. Fetching                                                               */
/* ------------------------------------------------------------------------- */

describe('flag export: fetching', () => {
  it('tells JPEG from PNG by the first bytes, and anything else is neither', () => {
    assertEqual(flagImageExtension(png(1)), 'png');
    assertEqual(flagImageExtension(jpeg(1)), 'jpg');
    assertEqual(flagImageExtension(GIF), null);
    assertEqual(flagImageExtension(new Uint8Array(PNG_SIGNATURE.slice(0, 7))), null, 'a PNG signature cut short');
    assertEqual(flagImageExtension(new Uint8Array(0)), null);
    assertEqual(flagImageExtension(bytesOf('<html>')), null);
  });

  it("fetches each flag from the client's public URL for its path, so the /api form works too, without credentials or the cache", async () => {
    const { withFlag } = selectFlagGuests(GUESTS);
    const client = createFakeClient();
    const fetchFake = createFakeFetch();
    const { flags, failures } = await fetchFlags(client, withFlag, { fetch: fetchFake.fetch });
    assertEqual(failures, []);
    assertEqual(
      fetchFake.calls.map((call) => call.url),
      [CASEY_PATH, CASEY_TWO_PATH, MORGAN_PATH, ADMIN_PATH, ZOE_PATH].map(publicUrlFor),
      "Morgan's /api URL is fetched as the client addresses storage"
    );
    for (const { options } of fetchFake.calls) {
      assertEqual(options.credentials, 'omit', 'public files: no cookies');
      assertEqual(options.cache, 'no-store', "never a copy an <img> left in the cache without CORS headers");
    }
    assertEqual(flags.map((flag) => flag.guest.id), [CASEY_ID, CASEY_TWO_ID, MORGAN_ID, ADMIN_ID, ZOE_ID]);
    assertEqual(flags[0].data, png(1));
    assertEqual(flags.find((flag) => flag.guest.id === MORGAN_ID).extension, 'jpg', 'named .png in storage, but a JPEG');
  });

  it("doesn't fetch a flag that isn't in the site's own flag storage, and lists it", async () => {
    const elsewhere = { ...guest(CASEY_ID), flag_url: 'https://images.example/flag.png' };
    const othersFolder = { ...guest(DANA_ID), flag_url: publicUrlFor(CASEY_PATH) }; // Casey's file on Dana's row
    const notAUrl = { ...guest(PRIYA_ID), flag_url: 'not a url' };
    const fetchFake = createFakeFetch();
    const { flags, failures } = await fetchFlags(createFakeClient(), [elsewhere, othersFolder, notAUrl, guest(ZOE_ID)], { fetch: fetchFake.fetch });
    assertEqual(fetchFake.calls.map((call) => call.url), [publicUrlFor(ZOE_PATH)]);
    assertEqual(flags.map((flag) => flag.guest.id), [ZOE_ID]);
    assertEqual(
      failures.map((failure) => [failure.guest.id, failure.reason]),
      [
        [CASEY_ID, FLAG_FAILURE.NOT_OURS],
        [DANA_ID, FLAG_FAILURE.NOT_OURS],
        [PRIYA_ID, FLAG_FAILURE.NOT_OURS],
      ]
    );
  });

  it('lists a flag that fails to download (network error or HTTP error) or is not a JPEG or PNG, and keeps the rest', async () => {
    const fetchFake = createFakeFetch({
      files: { ...FLAG_BYTES, [publicUrlFor(ADMIN_PATH)]: GIF },
      rejects: new Set([publicUrlFor(CASEY_PATH)]),
      statuses: { [publicUrlFor(MORGAN_PATH)]: 404 },
    });
    let flags;
    let failures;
    const logged = await captureConsole(async () => {
      ({ flags, failures } = await fetchFlags(createFakeClient(), selectFlagGuests(GUESTS).withFlag, { fetch: fetchFake.fetch }));
    });
    assertEqual(flags.map((flag) => flag.guest.id), [CASEY_TWO_ID, ZOE_ID]);
    assertEqual(
      failures.map((failure) => [failure.guest.id, failure.reason]),
      [
        [CASEY_ID, FLAG_FAILURE.DOWNLOAD],
        [MORGAN_ID, FLAG_FAILURE.DOWNLOAD],
        [ADMIN_ID, FLAG_FAILURE.NOT_IMAGE],
      ]
    );
    assert(logged.length >= 3, 'each failure is logged for the console');
    assert(
      logged.some((call) => call.some((part) => String(part).includes('404'))),
      'the HTTP status is in the console'
    );
  });

  it('counts progress up, once per flag, failures included', async () => {
    const progress = [];
    const fetchFake = createFakeFetch({ rejects: new Set([publicUrlFor(CASEY_TWO_PATH)]) });
    await captureConsole(() =>
      fetchFlags(createFakeClient(), selectFlagGuests(GUESTS).withFlag, {
        fetch: fetchFake.fetch,
        onProgress: (done, total) => progress.push([done, total]),
      })
    );
    assertEqual(progress, [
      [1, 5],
      [2, 5],
      [3, 5],
      [4, 5],
      [5, 5],
    ]);
  });

  it('stops when told to, fetching nothing more', async () => {
    const controller = new AbortController();
    const fetchFake = createFakeFetch();
    const result = await fetchFlags(createFakeClient(), selectFlagGuests(GUESTS).withFlag, {
      fetch: fetchFake.fetch,
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 2) {
          controller.abort();
        }
      },
    });
    assertEqual(fetchFake.calls.length, 2);
    assertEqual(result, null, 'nothing to build a ZIP from');
  });
});

/* ------------------------------------------------------------------------- */
/* 6. missing-flags.txt and the whole ZIP                                    */
/* ------------------------------------------------------------------------- */

describe('flag export: missing-flags.txt and the ZIP', () => {
  it('lists who has no flag, with their country and RSVP, and what was left out and why', () => {
    const text = buildMissingFlagsText({
      year: YEAR,
      missing: [guest(DANA_ID), guest(PRIYA_ID)],
      failures: [
        { guest: guest(CASEY_ID), reason: FLAG_FAILURE.DOWNLOAD },
        { guest: guest(MORGAN_ID), reason: FLAG_FAILURE.NOT_IMAGE },
        { guest: guest(ZOE_ID), reason: FLAG_FAILURE.NOT_OURS },
      ],
    });
    assert(text.includes('2026'), 'names the year');
    assert(text.includes('Dana Wu, Freedonia (RSVP: No answer)'), text);
    assert(text.includes('Priya Natarajan, no country (RSVP: Not coming)'), text);
    assert(text.includes(`Casey Jones, Genovia: ${FLAGS_TEXT.FAILURE[FLAG_FAILURE.DOWNLOAD]}`), text);
    assert(text.includes(`Morgan Ellis, no country: ${FLAGS_TEXT.FAILURE[FLAG_FAILURE.NOT_IMAGE]}`), text);
    assert(text.includes(`Zoë Ærø, Grand Fenwick: ${FLAGS_TEXT.FAILURE[FLAG_FAILURE.NOT_OURS]}`), text);
    assertEqual(FLAGS_TEXT.FAILURE[FLAG_FAILURE.DOWNLOAD], "couldn't be downloaded");
    assertEqual(FLAGS_TEXT.FAILURE[FLAG_FAILURE.NOT_IMAGE], "isn't a JPEG or PNG");
    assertEqual(FLAGS_TEXT.FAILURE[FLAG_FAILURE.NOT_OURS], "isn't in the site's own flag storage");
  });

  it('says so when no one is missing and nothing was left out', () => {
    const text = buildMissingFlagsText({ year: YEAR, missing: [], failures: [] });
    assert(text.includes(FLAGS_TEXT.FILE_NONE_MISSING), text);
    assert(text.includes(FLAGS_TEXT.FILE_NONE_LEFT_OUT), text);
  });

  it('uses Windows line endings, so Notepad shows the lines too, and a name cannot add a line', () => {
    const text = buildMissingFlagsText({ year: YEAR, missing: [{ ...guest(DANA_ID), name: 'Dana\nWu' }], failures: [] });
    assert(text.includes('\r\n'), 'CRLF');
    assert(!/[^\r]\n/.test(text), 'no bare LF');
    assert(text.includes('Dana Wu, Freedonia'), 'the line break in the name became a space');
  });

  it('holds every fetched flag under its file name, and missing-flags.txt as UTF-8 with a BOM', async () => {
    const flags = [
      { guest: guest(CASEY_ID), extension: 'png', data: png(1) },
      { guest: guest(CASEY_TWO_ID), extension: 'png', data: png(2) },
      { guest: guest(ZOE_ID), extension: 'jpg', data: jpeg(5) },
    ];
    const zip = buildFlagZip({ year: YEAR, flags, missing: [guest(DANA_ID)], failures: [], modified: MODIFIED });
    assertEqual(zip.type, 'application/zip');
    const { entries } = await readZipBlob(zip);
    assertEqual(entries.map((entry) => entry.name), ['Genovia - Casey Jones.png', 'genovia - CASEY JONES (2).png', 'Grand Fenwick - Zoë Ærø.jpg', MISSING_FLAGS_FILE]);
    assertEqual(entries[1].data, png(2));
    const listed = entries[3].data;
    assertEqual([...listed.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'a UTF-8 byte order mark, so TextEdit and Notepad read the accents right');
    assertEqual(new TextDecoder().decode(listed), buildMissingFlagsText({ year: YEAR, missing: [guest(DANA_ID)], failures: [] }));
    assertEqual(MISSING_FLAGS_FILE, 'missing-flags.txt');
  });
});

/* ------------------------------------------------------------------------- */
/* 7. The panel                                                              */
/* ------------------------------------------------------------------------- */

describe('flag export: the panel', () => {
  it('says "Loading…" until the guest list arrives, then how many guests have a flag', async () => {
    const hold = gate();
    const client = createFakeClient({ hold });
    const panel = renderFlagsPanel({ doc: document, client, account: ADMIN_ACCOUNT, subpath: [], onLeave: () => {} }, { fetch: createFakeFetch().fetch, save: createFakeSave().save });
    document.body.append(panel);
    try {
      assertEqual(textOf(panel, '.admin-flags-status'), FLAGS_TEXT.LOADING);
      hold.open();
      await waitFor(() => !panel.querySelector('.admin-flags-status'), 'the load');
      assertEqual(textOf(panel, '.admin-flags-count'), FLAGS_TEXT.HAVE_FLAGS(5));
      assert(textOf(panel, '.admin-flags-intro').includes('2026'), 'the intro names the year');
    } finally {
      panel.remove();
    }
  });

  it('lists the active guests without a flag when it opens, with their RSVP, each linked to their page', async () => {
    const { panel, fetchFake, remove } = await openPanel();
    try {
      assertEqual(textOf(panel, '.admin-flags-missing h3'), FLAGS_TEXT.MISSING_HEADING(2));
      const items = [...panel.querySelectorAll('.admin-flags-missing li')];
      assertEqual(items.map((item) => item.dataset.userId), [DANA_ID, PRIYA_ID]);
      assert(items[0].textContent.includes('Dana Wu') && items[0].textContent.includes('No answer'), items[0].textContent);
      assert(items[1].textContent.includes('Priya Natarajan') && items[1].textContent.includes('Not coming'), items[1].textContent);
      assertEqual(items[0].querySelector('a').getAttribute('href'), `#/admin/users/${DANA_ID}`);
      assertEqual(fetchFake.calls.length, 0, 'nothing is fetched until the button is pressed');
    } finally {
      remove();
    }
  });

  it('says so when every active guest has a flag', async () => {
    const everyone = GUESTS.filter((row) => row.flag_url || !row.is_active);
    const { panel, remove } = await openPanel({ client: createFakeClient({ guests: everyone }) });
    try {
      assertEqual(panel.querySelectorAll('.admin-flags-missing li').length, 0);
      assertEqual(textOf(panel, '.admin-flags-everyone'), FLAGS_TEXT.EVERYONE_HAS_ONE);
    } finally {
      remove();
    }
  });

  it('with no flags at all, says there is nothing to download and the button cannot be pressed', async () => {
    const noFlags = GUESTS.map((row) => ({ ...row, flag_url: null }));
    const { panel, remove } = await openPanel({ client: createFakeClient({ guests: noFlags }) });
    try {
      const button = panel.querySelector('.admin-flags-download');
      assert(button.disabled, 'disabled');
      assertEqual(button.textContent.trim(), FLAGS_TEXT.NOTHING_TO_DOWNLOAD);
      assertEqual(textOf(panel, '.admin-flags-count'), FLAGS_TEXT.NONE_HAVE_FLAGS);
    } finally {
      remove();
    }
  });

  it('Download all flags shows progress ("0 of 5"), then saves board-game-olympics-flags-2026.zip with every flag and missing-flags.txt', async () => {
    const hold = gate();
    const fetchFake = createFakeFetch({ hold });
    const { panel, saveFake, remove } = await openPanel({ fetchFake });
    try {
      const button = panel.querySelector('.admin-flags-download');
      assertEqual(button.textContent.trim(), FLAGS_TEXT.DOWNLOAD);
      button.click();
      await waitFor(() => fetchFake.calls.length === 1, 'the first fetch');
      assert(button.disabled, 'the button is disabled while it works');
      assertEqual(button.getAttribute('aria-busy'), 'true');
      assertEqual(textOf(panel, '.admin-flags-progress'), FLAGS_TEXT.PROGRESS(0, 5));
      hold.open();
      await waitFor(() => saveFake.saves.length === 1, 'the save');
      const { blob, fileName } = saveFake.saves[0];
      assertEqual(fileName, 'board-game-olympics-flags-2026.zip');
      assertEqual(blob.type, 'application/zip');
      const { entries } = await readZipBlob(blob);
      assertEqual(entries.map((entry) => entry.name), EXPECTED_ZIP_NAMES);
      assertEqual(entries[2].data, jpeg(4), "Morgan's JPEG, as fetched");
      const listed = new TextDecoder().decode(entries[5].data);
      assert(listed.includes('Dana Wu, Freedonia (RSVP: No answer)'), listed);
      assert(listed.includes('Priya Natarajan, no country (RSVP: Not coming)'), listed);
      assert(!listed.includes('Lee Park') && !listed.includes('Pat Kim'), 'removed guests are not listed');
      assert(listed.includes(FLAGS_TEXT.FILE_NONE_LEFT_OUT), listed);

      assertEqual(textOf(panel, '.admin-flags-progress'), FLAGS_TEXT.PROGRESS(5, 5));
      assertEqual(textOf(panel, '.admin-flags-saved'), FLAGS_TEXT.SAVED('board-game-olympics-flags-2026.zip', 5));
      const again = panel.querySelector('.admin-flags-save-again');
      assertEqual(again.getAttribute('href'), `blob:${PROXY_ORIGIN}/fake-1`);
      assertEqual(again.getAttribute('download'), 'board-game-olympics-flags-2026.zip');
      assertEqual(panel.querySelectorAll('.admin-flags-failures li').length, 0);
      assert(!button.disabled, 'ready to go again');
    } finally {
      remove();
    }
  });

  it('shows each count as it goes', async () => {
    const holds = [gate(), gate(), gate(), gate(), gate()];
    const calls = [];
    const fetch = async (url, options) => {
      const hold = holds[calls.length];
      calls.push(url);
      await hold.promise;
      return createFakeFetch().fetch(url, options);
    };
    const { panel, remove } = await openPanel({ fetchFake: { fetch, calls } });
    try {
      panel.querySelector('.admin-flags-download').click();
      for (let done = 0; done < holds.length; done += 1) {
        await waitFor(() => calls.length === done + 1, `fetch ${done + 1}`);
        assertEqual(textOf(panel, '.admin-flags-progress'), FLAGS_TEXT.PROGRESS(done, 5));
        holds[done].open();
        await waitFor(() => textOf(panel, '.admin-flags-progress') === FLAGS_TEXT.PROGRESS(done + 1, 5), `${done + 1} of 5`);
      }
    } finally {
      remove();
    }
  });

  it('lists flags that failed, and still saves the rest, with them in missing-flags.txt', async () => {
    const fetchFake = createFakeFetch({ rejects: new Set([publicUrlFor(CASEY_PATH)]), files: { ...FLAG_BYTES, [publicUrlFor(ZOE_PATH)]: GIF } });
    const { panel, saveFake, remove } = await openPanel({ fetchFake });
    try {
      await captureConsole(async () => {
        panel.querySelector('.admin-flags-download').click();
        await waitFor(() => saveFake.saves.length === 1, 'the save');
      });
      const { entries } = await readZipBlob(saveFake.saves[0].blob);
      assertEqual(entries.map((entry) => entry.name), [
        // The first Casey failed, so the second needs no number.
        'genovia - CASEY JONES.png',
        'No country - Morgan Ellis.jpg',
        'Ruritania - Robin Host.png',
        'missing-flags.txt',
      ]);
      const listed = new TextDecoder().decode(entries[3].data);
      assert(listed.includes(`Casey Jones, Genovia: ${FLAGS_TEXT.FAILURE[FLAG_FAILURE.DOWNLOAD]}`), listed);
      assert(listed.includes(`Zoë Ærø, Grand Fenwick: ${FLAGS_TEXT.FAILURE[FLAG_FAILURE.NOT_IMAGE]}`), listed);

      assertEqual(textOf(panel, '.admin-flags-saved'), FLAGS_TEXT.SAVED('board-game-olympics-flags-2026.zip', 3));
      assertEqual(textOf(panel, '.admin-flags-failures h3'), FLAGS_TEXT.LEFT_OUT_HEADING(2));
      const failed = [...panel.querySelectorAll('.admin-flags-failures li')];
      assertEqual(failed.map((item) => item.dataset.userId), [CASEY_ID, ZOE_ID]);
      assert(failed[0].textContent.includes('Casey Jones') && failed[0].textContent.includes(FLAGS_TEXT.FAILURE[FLAG_FAILURE.DOWNLOAD]), failed[0].textContent);
      assert(failed[1].textContent.includes(FLAGS_TEXT.FAILURE[FLAG_FAILURE.NOT_IMAGE]), failed[1].textContent);
    } finally {
      remove();
    }
  });

  it('saves no ZIP when no flag could be fetched at all, and says what went wrong', async () => {
    const fetchFake = createFakeFetch({ rejects: new Set(Object.keys(FLAG_BYTES)) });
    const { panel, saveFake, remove } = await openPanel({ fetchFake });
    try {
      await captureConsole(async () => {
        panel.querySelector('.admin-flags-download').click();
        await waitFor(() => panel.querySelector('.admin-flags-nothing-saved'), 'the result');
      });
      assertEqual(saveFake.saves.length, 0, 'no ZIP');
      assertEqual(textOf(panel, '.admin-flags-nothing-saved'), FLAGS_TEXT.NOTHING_SAVED_OFFLINE);
      assertEqual(panel.querySelector('.admin-flags-nothing-saved').getAttribute('role'), 'alert');
      assertEqual(panel.querySelectorAll('.admin-flags-failures li').length, 5);
      assertEqual(panel.querySelector('.admin-flags-save-again'), null);
      assert(!panel.querySelector('.admin-flags-download').disabled, 'can try again');
    } finally {
      remove();
    }
  });

  it("when nothing could be included for reasons other than the connection, doesn't blame the connection", async () => {
    const strays = GUESTS.map((row) => (row.flag_url ? { ...row, flag_url: 'https://images.example/flag.png' } : row));
    const fetchFake = createFakeFetch();
    const { panel, saveFake, remove } = await openPanel({ client: createFakeClient({ guests: strays }), fetchFake });
    try {
      await captureConsole(async () => {
        panel.querySelector('.admin-flags-download').click();
        await waitFor(() => panel.querySelector('.admin-flags-nothing-saved'), 'the result');
      });
      assertEqual(fetchFake.calls.length, 0);
      assertEqual(saveFake.saves.length, 0);
      assertEqual(textOf(panel, '.admin-flags-nothing-saved'), FLAGS_TEXT.NOTHING_SAVED);
    } finally {
      remove();
    }
  });

  it('a second press clears the last result and saves a fresh ZIP', async () => {
    const { panel, saveFake, remove } = await openPanel();
    try {
      const button = panel.querySelector('.admin-flags-download');
      button.click();
      await waitFor(() => saveFake.saves.length === 1, 'the first save');
      button.click();
      await waitFor(() => saveFake.saves.length === 2, 'the second save');
      assertEqual(panel.querySelectorAll('.admin-flags-saved').length, 1);
      assertEqual(panel.querySelector('.admin-flags-save-again').getAttribute('href'), `blob:${PROXY_ORIGIN}/fake-2`);
    } finally {
      remove();
    }
  });

  it('leaving the panel mid-download stops it: the fetch is aborted, nothing more is fetched, and nothing is saved', async () => {
    const hold = gate();
    const fetchFake = createFakeFetch({ hold });
    const { panel, saveFake, leave, remove } = await openPanel({ fetchFake });
    try {
      panel.querySelector('.admin-flags-download').click();
      await waitFor(() => fetchFake.calls.length === 1, 'the first fetch');
      leave();
      assert(fetchFake.calls[0].options.signal?.aborted, 'the fetch in flight is aborted');
      hold.open();
      await settle();
      await settle();
      assertEqual(fetchFake.calls.length, 1, 'nothing more is fetched');
      assertEqual(saveFake.saves.length, 0, 'nothing is saved');
    } finally {
      remove();
    }
  });

  it('a failed load says so, and Try again loads it', async () => {
    const refused = { data: null, error: { code: 'PGRST000', message: 'offline' } };
    const client = createFakeClient({ failures: { admin_list_users: [refused] } });
    const panel = renderFlagsPanel({ doc: document, client, account: ADMIN_ACCOUNT, subpath: [], onLeave: () => {} }, { fetch: createFakeFetch().fetch, save: createFakeSave().save });
    document.body.append(panel);
    try {
      const logged = await captureConsole(() => waitFor(() => panel.querySelector('.admin-flags-load-error'), 'the error'));
      assertEqual(logged.length, 1, 'logged once');
      const error = panel.querySelector('.admin-flags-load-error');
      assertEqual(error.getAttribute('role'), 'alert');
      assert(error.textContent.includes(FLAGS_TEXT.LOAD_FAILED), error.textContent);
      error.querySelector('button').click();
      await waitFor(() => panel.querySelector('.admin-flags-download'), 'the panel after Try again');
      assertEqual(textOf(panel, '.admin-flags-count'), FLAGS_TEXT.HAVE_FLAGS(5));
    } finally {
      panel.remove();
    }
  });

  it('shows names as text, never as markup', async () => {
    const hostile = GUESTS.map((row) => (row.id === DANA_ID ? { ...row, name: '<b data-from-name>Dana</b>' } : row));
    const { panel, remove } = await openPanel({ client: createFakeClient({ guests: hostile }) });
    try {
      assertEqual(panel.querySelector('[data-from-name]'), null);
      assert(panel.textContent.includes('<b data-from-name>Dana</b>'), 'the name, as typed');
    } finally {
      remove();
    }
  });
});

describe('flag export: saveBlob', () => {
  it('clicks a download link to an object URL with the file name, takes the link away, and returns the URL', async () => {
    const blob = new Blob([png(1)], { type: 'application/zip' });
    let clicked = null;
    // preventDefault stops the real download, so the test run saves nothing.
    const stop = (event) => {
      clicked = event.target;
      event.preventDefault();
    };
    document.addEventListener('click', stop, { capture: true });
    let url;
    try {
      url = saveBlob(document, blob, 'board-game-olympics-flags-2026.zip');
    } finally {
      document.removeEventListener('click', stop, { capture: true });
    }
    try {
      assert(clicked instanceof HTMLAnchorElement, 'a link was clicked');
      assertEqual(clicked.getAttribute('download'), 'board-game-olympics-flags-2026.zip');
      assertEqual(clicked.getAttribute('href'), url);
      assert(url.startsWith('blob:'), url);
      assert(!clicked.isConnected, 'the link is gone from the page');
      const response = await fetch(url);
      assertEqual(new Uint8Array(await response.arrayBuffer()), png(1), 'the URL serves the ZIP');
    } finally {
      URL.revokeObjectURL(url);
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 8. In the admin page                                                      */
/* ------------------------------------------------------------------------- */

describe('flag export: in the admin page', () => {
  it('has a Flags link right after Users, at #/admin/flags', () => {
    const keys = ADMIN_PANELS.map((panel) => panel.key);
    assertEqual(keys[keys.indexOf('users') + 1], 'flags');
    assertEqual(ADMIN_PANELS.find((panel) => panel.key === 'flags').label, 'Flags');
  });

  it('#/admin/flags shows the Flags panel', async () => {
    const page = renderAdmin({
      doc: document,
      client: createFakeClient(),
      account: ADMIN_ACCOUNT,
      route: { page: PAGE.ADMIN, subpath: ['flags'], known: true },
      onLeave: () => {},
    });
    document.body.append(page);
    try {
      const panel = page.querySelector('[data-admin-panel="flags"]');
      assertEqual(panel.querySelector('h2').textContent, 'Flags');
      assertEqual(panel.querySelector('.placeholder'), null);
      await waitFor(() => panel.querySelector('.admin-flags-download'), 'the panel to load');
    } finally {
      page.remove();
    }
  });
});

/* ------------------------------------------------------------------------- */
/* 9. The look                                                               */
/* ------------------------------------------------------------------------- */

const PHONE_WIDTH_PX = 360;
const MIN_TOUCH_TARGET_PX = 44;

/** Guests with long names and countries, to check they wrap on a phone. */
const LONG_GUESTS = Object.freeze(
  GUESTS.map((row) => (row.id === DANA_ID ? { ...row, name: 'Danaérys Stormborn of the House Targaryen, First of Her Name', country: 'The Unburnt Queendom of Meereen and Beyond' } : row))
);

/** The admin page at #/admin/flags in an iframe `width` px wide, with styles.css and the given theme. */
async function inFrame({ width, theme }, check) {
  const response = await fetch(new URL('public/css/styles.css', REPO_ROOT));
  assert(response.ok, `fetch styles.css: HTTP ${response.status}`);
  const frame = document.createElement('iframe');
  frame.style.width = `${width}px`;
  frame.style.height = '600px';
  document.body.append(frame);
  try {
    const doc = frame.contentDocument;
    doc.documentElement.dataset.theme = theme;
    const sheet = doc.createElement('style');
    sheet.textContent = await response.text();
    doc.head.append(sheet);
    doc.body.append(
      renderAdmin({
        doc,
        client: createFakeClient({ guests: LONG_GUESTS }),
        account: ADMIN_ACCOUNT,
        route: { page: PAGE.ADMIN, subpath: ['flags'], known: true },
        onLeave: () => {},
      })
    );
    await waitFor(() => doc.querySelector('.admin-flags-download'), 'the panel to load');
    await check(doc, frame.contentWindow);
  } finally {
    frame.remove();
  }
}

describe('flag export: the look', () => {
  for (const theme of ['light', 'dark']) {
    it(`${theme} theme, phone: the panel fits, a long name wraps, and the button is a 44px target`, async () => {
      await inFrame({ width: PHONE_WIDTH_PX, theme }, (doc) => {
        const button = doc.querySelector('.admin-flags-download');
        assert(button.getBoundingClientRect().height >= MIN_TOUCH_TARGET_PX, 'at least 44px tall');
        assert(doc.querySelector('.admin-flags-missing li'), 'the missing list is there, long name and all');
        assert(
          doc.documentElement.scrollWidth <= doc.documentElement.clientWidth,
          `the page is ${doc.documentElement.scrollWidth}px wide in a ${doc.documentElement.clientWidth}px window`
        );
      });
    });
  }
});
