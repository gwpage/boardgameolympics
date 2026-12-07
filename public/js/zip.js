/**
 * zip.js: a small ZIP file writer, with no third-party library (ISSUE-037,
 * ADR-046; SPEC § Admin Panel → Flag Export, § Design Principles).
 *
 * SPEC DEVIATION: SPEC § Project Structure has no zip.js. The Flags panel
 * (admin-flags.js) is its only user, but the ZIP format has nothing to do
 * with flags or the admin page, so it lives on its own, where it can be read
 * and tested without either. util.js and email.js are separate for the same
 * kind of reason.
 *
 * WHAT IT WRITES
 *   A ZIP that every unzipper reads: macOS's Finder (Archive Utility),
 *   Windows Explorer, `unzip`, Python's zipfile. Deliberately the plainest
 *   kind, following PKWARE's specification (APPNOTE.TXT, sections 4.3–4.4):
 *   - Files are STORED (method 0): copied in as they are, not compressed.
 *     The flags are JPEGs and PNGs, which are compressed already, so
 *     compressing them again would save almost nothing and need a deflate
 *     implementation (or a library). Stored is also the simplest method to
 *     get exactly right.
 *   - Each file has a CRC-32 of its bytes, which unzippers check.
 *   - File names are UTF-8, and say so (general purpose flag bit 11), so
 *     "Zoë" and "Ærø" arrive as typed. Without the flag, unzippers read
 *     names as the old IBM PC character set (code page 437).
 *   - The layout: for each file a local header, its name, then its bytes;
 *     then the central directory (one entry per file, pointing back at its
 *     local header); then the end record, which says where the central
 *     directory is. Unzippers read from the end.
 *   - "Made by MS-DOS", with no file attributes. Claiming Unix with no
 *     attributes would make macOS extract files with no read permission.
 *   - Every file gets the same modification time, in local time (the format
 *     has no time zone), to the even second (it stores seconds halved), from
 *     1980 on (it can't go earlier).
 *   - No folders, no comments, no extra fields, no encryption, no ZIP64. So
 *     at most 65,535 files and 4 GiB in all, far beyond 50 flags of 2 MB.
 *     Anything beyond that is refused, never written wrongly.
 *
 * HOW TO USE IT
 *   const zip = buildZip([{ name: 'a.png', data: uint8Array }, …], { modified: new Date() });
 *   zip is a Blob of type application/zip, ready to download (admin-flags.js's saveBlob).
 *   Names are written exactly as given: making them safe for Windows and
 *   macOS is the caller's job (admin-flags.js does it for flags).
 *
 * HOW IT FITS
 *   Pure functions: importing it only works out the CRC table, and the same
 *   files and date always give the same bytes. tests/js/test_037_flag_export.js
 *   reads the output back with its own small ZIP reader. The Blob is built
 *   from the pieces without copying the files into one big array first, so a
 *   ZIP of flags takes little more memory than the flags themselves.
 */

/** What a ZIP file is, for the Blob and the download. */
export const ZIP_MIME_TYPE = 'application/zip';

/* ------------------------------------------------------------------------- */
/* CRC-32                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * The CRC-32 that ZIP, PNG and gzip use (ISO-HDLC): the polynomial
 * 0x04C11DB7 bit-reversed, starting from all ones and inverted at the end.
 * Its check value is crc32("123456789") = 0xCBF43926.
 */
const CRC32_POLYNOMIAL_REVERSED = 0xedb88320;
const CRC32_ALL_ONES = 0xffffffff;
const BITS_PER_BYTE = 8;
const BYTE_VALUES = 256;
const LOW_BYTE = 0xff;

/**
 * The CRC of every possible byte, worked out once, so each byte of a file
 * costs one table lookup instead of eight shifts.
 */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(BYTE_VALUES);
  for (let byte = 0; byte < BYTE_VALUES; byte += 1) {
    let crc = byte;
    for (let bit = 0; bit < BITS_PER_BYTE; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ CRC32_POLYNOMIAL_REVERSED : crc >>> 1;
    }
    table[byte] = crc;
  }
  return table;
})();

/**
 * The CRC-32 of some bytes.
 *
 * @param {Uint8Array} bytes  Only the bytes this view covers count.
 * @returns {number}  An unsigned 32-bit number, e.g. 0xcbf43926 (never negative).
 */
export function crc32(bytes) {
  let crc = CRC32_ALL_ONES;
  for (let index = 0; index < bytes.length; index += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[index]) & LOW_BYTE] ^ (crc >>> BITS_PER_BYTE);
  }
  // >>> 0 makes it unsigned: JavaScript's ^ gives a signed 32-bit number.
  return (crc ^ CRC32_ALL_ONES) >>> 0;
}

/* ------------------------------------------------------------------------- */
/* The format's numbers (APPNOTE.TXT 4.3–4.4)                                */
/* ------------------------------------------------------------------------- */

const LOCAL_HEADER_SIGNATURE = 0x04034b50; // "PK\x03\x04"
const CENTRAL_HEADER_SIGNATURE = 0x02014b50; // "PK\x01\x02"
const END_RECORD_SIGNATURE = 0x06054b50; // "PK\x05\x06"

/** Fixed sizes of the three records, before any name, extra field or comment. */
const LOCAL_HEADER_BYTES = 30;
const CENTRAL_HEADER_BYTES = 46;
const END_RECORD_BYTES = 22;

/**
 * Version 2.0 of the format, both "needed to extract" and "made by". 2.0
 * covers every feature used here, and it's what most writers put. The high
 * byte of "made by" is the system: 0, MS-DOS, which means no Unix
 * permissions to read (see WHAT IT WRITES).
 */
const ZIP_VERSION = 20;
const MADE_BY_MS_DOS = 0;
const VERSION_MADE_BY = (MADE_BY_MS_DOS << BITS_PER_BYTE) | ZIP_VERSION;

/** General purpose bit 11: the name is UTF-8. */
const UTF8_NAME_FLAG = 1 << 11;

/** Compression method 0: stored, not compressed. */
const METHOD_STORED = 0;

/** The largest values the 16- and 32-bit fields can hold, without ZIP64. */
const MAX_UINT16 = 0xffff;
const MAX_UINT32 = 0xffffffff;

/** DOS dates count years from 1980; there's no earlier date. */
const DOS_EPOCH_YEAR = 1980;
const DOS_EARLIEST = Object.freeze({ date: (0 << 9) | (1 << 5) | 1, time: 0 }); // 1 January 1980, 00:00:00

const nameEncoder = new TextEncoder();

/* ------------------------------------------------------------------------- */
/* Writing                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * A moment as an MS-DOS date and time, in local time, as ZIP stores them.
 * Seconds are halved (the format's choice), so 46 seconds stays 46 and 47
 * becomes 46.
 *
 * @param {Date} moment
 * @returns {{date: number, time: number}}
 */
function toDosDateTime(moment) {
  const year = moment.getFullYear();
  if (year < DOS_EPOCH_YEAR) {
    return DOS_EARLIEST;
  }
  return {
    date: ((year - DOS_EPOCH_YEAR) << 9) | ((moment.getMonth() + 1) << 5) | moment.getDate(),
    time: (moment.getHours() << 11) | (moment.getMinutes() << 5) | Math.floor(moment.getSeconds() / 2),
  };
}

/**
 * Checks the entries and works out what each needs, before writing anything.
 *
 * @throws {TypeError} For a name that isn't a non-empty string, data that
 *   isn't a Uint8Array, or two files with exactly the same name.
 * @throws {RangeError} For anything bigger than the format holds without ZIP64.
 */
function prepareEntries(entries) {
  if (!Array.isArray(entries)) {
    throw new TypeError('buildZip: expected an array of { name, data } entries');
  }
  if (entries.length > MAX_UINT16) {
    throw new RangeError(`buildZip: a ZIP without ZIP64 holds at most ${MAX_UINT16} files, got ${entries.length}`);
  }
  const seen = new Set();
  return entries.map(({ name, data } = {}, index) => {
    if (typeof name !== 'string' || name === '') {
      throw new TypeError(`buildZip: entry ${index} needs a name, got ${JSON.stringify(name)}`);
    }
    if (!(data instanceof Uint8Array)) {
      throw new TypeError(`buildZip: ${JSON.stringify(name)}'s data must be a Uint8Array`);
    }
    if (seen.has(name)) {
      // Two files with one name: unzippers would keep one, or ask.
      throw new TypeError(`buildZip: two files are both called ${JSON.stringify(name)}`);
    }
    seen.add(name);
    const nameBytes = nameEncoder.encode(name);
    if (nameBytes.length > MAX_UINT16) {
      throw new RangeError(`buildZip: entry ${index}'s name is ${nameBytes.length} bytes; the most a ZIP allows is ${MAX_UINT16}`);
    }
    return { nameBytes, data, crc: crc32(data) };
  });
}

/** A local file header followed by the file's name. */
function localHeader({ nameBytes, data, crc }, { date, time }) {
  const header = new Uint8Array(LOCAL_HEADER_BYTES + nameBytes.length);
  const view = new DataView(header.buffer);
  // ZIP is little-endian throughout: every set… call passes true.
  view.setUint32(0, LOCAL_HEADER_SIGNATURE, true);
  view.setUint16(4, ZIP_VERSION, true); // version needed to extract
  view.setUint16(6, UTF8_NAME_FLAG, true); // general purpose flags
  view.setUint16(8, METHOD_STORED, true);
  view.setUint16(10, time, true);
  view.setUint16(12, date, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, data.length, true); // compressed size: stored, so the same
  view.setUint32(22, data.length, true); // uncompressed size
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true); // extra field length
  header.set(nameBytes, LOCAL_HEADER_BYTES);
  return header;
}

/** A central directory entry followed by the file's name. */
function centralHeader({ nameBytes, data, crc }, { date, time }, localOffset) {
  const header = new Uint8Array(CENTRAL_HEADER_BYTES + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, CENTRAL_HEADER_SIGNATURE, true);
  view.setUint16(4, VERSION_MADE_BY, true);
  view.setUint16(6, ZIP_VERSION, true); // version needed to extract
  view.setUint16(8, UTF8_NAME_FLAG, true);
  view.setUint16(10, METHOD_STORED, true);
  view.setUint16(12, time, true);
  view.setUint16(14, date, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, data.length, true); // compressed size
  view.setUint32(24, data.length, true); // uncompressed size
  view.setUint16(28, nameBytes.length, true);
  view.setUint16(30, 0, true); // extra field length
  view.setUint16(32, 0, true); // file comment length
  view.setUint16(34, 0, true); // disk number where the file starts: one disk only
  view.setUint16(36, 0, true); // internal attributes: binary
  view.setUint32(38, 0, true); // external attributes: none (see VERSION_MADE_BY)
  view.setUint32(42, localOffset, true); // where its local header starts
  header.set(nameBytes, CENTRAL_HEADER_BYTES);
  return header;
}

/** The end of central directory record: how many files, and where the directory is. */
function endRecord(count, directorySize, directoryOffset) {
  const record = new Uint8Array(END_RECORD_BYTES);
  const view = new DataView(record.buffer);
  view.setUint32(0, END_RECORD_SIGNATURE, true);
  view.setUint16(4, 0, true); // this disk's number
  view.setUint16(6, 0, true); // the disk the directory starts on
  view.setUint16(8, count, true); // entries on this disk
  view.setUint16(10, count, true); // entries in all
  view.setUint32(12, directorySize, true);
  view.setUint32(16, directoryOffset, true);
  view.setUint16(20, 0, true); // comment length
  return record;
}

/**
 * Builds a ZIP file of stored (uncompressed) files.
 *
 * @param {{name: string, data: Uint8Array}[]} entries  The files, in the
 *   order they go in. Names are written as given, in UTF-8; "/" would make
 *   folders, so callers that don't want any shouldn't use it.
 * @param {object} [options]
 * @param {Date} [options.modified]  Every file's modification time (default: now).
 * @returns {Blob}  The ZIP, of type application/zip.
 * @throws {TypeError} For a bad entry or date (see prepareEntries).
 * @throws {RangeError} For more files or bytes than a ZIP without ZIP64 holds.
 */
export function buildZip(entries, { modified = new Date() } = {}) {
  if (!(modified instanceof Date) || Number.isNaN(modified.getTime())) {
    throw new TypeError('buildZip: modified must be a valid Date');
  }
  const prepared = prepareEntries(entries);
  const stamp = toDosDateTime(modified);

  const parts = [];
  const directory = [];
  let offset = 0;
  for (const entry of prepared) {
    const header = localHeader(entry, stamp);
    directory.push(centralHeader(entry, stamp, offset));
    parts.push(header, entry.data);
    offset += header.length + entry.data.length;
  }
  const directorySize = directory.reduce((total, header) => total + header.length, 0);
  // Every offset and size above is a 32-bit field; past 4 GiB they'd wrap and point at the wrong bytes.
  if (offset + directorySize > MAX_UINT32) {
    throw new RangeError('buildZip: more than 4 GiB, which a ZIP without ZIP64 cannot hold');
  }
  parts.push(...directory, endRecord(prepared.length, directorySize, offset));
  return new Blob(parts, { type: ZIP_MIME_TYPE });
}
