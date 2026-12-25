"use strict";

const zlib = require("zlib");
const cipher = require("./cipher.cjs");
const { decodeEucKR, decodeUtf8, encodeString } = require("../encoding.cjs");

/**
 * Slander word list format (Slander_us.tbl, Slander.tbl):
 *
 *   u32 LE   IEEE CRC32 of the encrypted payload (bytes 4..end)
 *   u8[]     stream-ciphered payload (same algorithm as cipher.cjs, constants
 *            r = 0x0464, c1 = 0xCE6D, c2 = 0x58BF)
 *
 * Decrypted payload:
 *   "SLAM" magic (4 bytes) followed by a CRLF-delimited word list
 *   (ASCII in *_us.tbl, CP949/EUC-KR in Korean Slander.tbl).
 */
const MAGIC = Buffer.from("SLAM", "latin1");
const KEY_SET = { name: "slam", r: 0x0464, c1: 0xce6d, c2: 0x58bf };

let crcTable = null;

function crc32Fallback(buffer) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = c & 1 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      crcTable[i] = c >>> 0;
    }
  }

  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function crc32(buffer) {
  if (typeof zlib.crc32 === "function") {
    return zlib.crc32(buffer) >>> 0;
  }
  return crc32Fallback(buffer);
}

/**
 * True when the buffer starts with a matching u32 LE CRC32 of bytes 4..end.
 *
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function looksLike(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    return false;
  }
  return buffer.readUInt32LE(0) === crc32(buffer.subarray(4));
}

/**
 * True when the buffer is an unencrypted SLAM payload ("SLAM" + text).
 *
 * @param {Buffer} buffer
 * @returns {boolean}
 */
function isPlain(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < MAGIC.length) {
    return false;
  }
  return buffer.subarray(0, 4).equals(MAGIC) && buffer.indexOf(0) === -1;
}

/**
 * Decrypts a SLAM-encrypted buffer and returns the decrypted payload (starting
 * with "SLAM"). Throws if CRC32 or magic fails.
 *
 * @param {Buffer} buffer
 * @returns {Buffer}
 */
function decode(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) {
    throw new Error("truncated SLAM buffer");
  }
  const expected = buffer.readUInt32LE(0);
  const actual = crc32(buffer.subarray(4));
  if (expected !== actual) {
    throw new Error("invalid SLAM crc32");
  }
  const out = cipher.decode(buffer.subarray(4), KEY_SET);
  if (!out.subarray(0, 4).equals(MAGIC)) {
    throw new Error("invalid SLAM magic");
  }
  return out;
}

/**
 * Attempts to decode a SLAM-encrypted buffer; returns null when it is not SLAM.
 *
 * @param {Buffer} buffer
 * @returns {Buffer|null}
 */
function tryDecode(buffer) {
  if (!looksLike(buffer)) {
    return null;
  }
  const out = cipher.decode(buffer.subarray(4), KEY_SET);
  if (!out.subarray(0, 4).equals(MAGIC)) {
    return null;
  }
  return out;
}

/**
 * Encrypts a plain SLAM payload (must start with "SLAM") and prepends its
 * u32 LE CRC32.
 *
 * @param {Buffer} plain
 * @returns {Buffer}
 */
function encode(plain) {
  if (!Buffer.isBuffer(plain) || plain.length < MAGIC.length || !plain.subarray(0, 4).equals(MAGIC)) {
    throw new Error('slam encryption requires a SLAM payload starting with "SLAM"');
  }
  const ciphered = cipher.encode(plain, KEY_SET);
  const out = Buffer.allocUnsafe(4 + ciphered.length);
  out.writeUInt32LE(crc32(ciphered), 0);
  ciphered.copy(out, 4);
  return out;
}

/**
 * Parses a decrypted SLAM buffer ("SLAM" + line-delimited words).
 *
 * @param {Buffer} buffer
 * @param {boolean} [korean] decode words as cp949/euc-kr instead of utf-8
 * @param {{raw?: boolean}} [options]
 */
function parse(buffer, korean, options) {
  const opts = options || {};
  if (!Buffer.isBuffer(buffer) || buffer.length < MAGIC.length || !buffer.subarray(0, 4).equals(MAGIC)) {
    throw new Error('invalid SLAM payload: missing "SLAM" magic');
  }

  const body = buffer.subarray(4);

  let start = 0;
  while (start < body.length && (body[start] === 0x0d || body[start] === 0x0a)) {
    start++;
  }
  const leadingNewline = body.subarray(0, start).toString("latin1");

  let end = body.length;
  while (end > start && (body[end - 1] === 0x0d || body[end - 1] === 0x0a)) {
    end--;
  }
  const trailingNewline = body.subarray(end).toString("latin1");

  const middle = body.subarray(start, end);

  let eol = "\r\n";
  if (
    middle.includes(Buffer.from("\r\n")) ||
    leadingNewline.includes("\r\n") ||
    trailingNewline.includes("\r\n")
  ) {
    eol = "\r\n";
  } else if (
    middle.includes(0x0a) ||
    leadingNewline.includes("\n") ||
    trailingNewline.includes("\n")
  ) {
    eol = "\n";
  }

  const decodeWord = opts.raw
    ? (raw) => Buffer.from(raw)
    : korean
      ? decodeEucKR
      : decodeUtf8;

  const words = [];
  if (middle.length > 0) {
    let lineStart = 0;
    for (let i = 0; i <= middle.length; i++) {
      if (i === middle.length || middle[i] === 0x0a) {
        let lineEnd = i;
        if (lineEnd > lineStart && middle[lineEnd - 1] === 0x0d) {
          lineEnd--;
        }
        if (lineEnd > lineStart) {
          words.push(decodeWord(middle.subarray(lineStart, lineEnd)));
        }
        lineStart = i + 1;
      }
    }
  }

  return {
    words: words,
    wordCount: words.length,
    leadingNewline: leadingNewline,
    trailingNewline: trailingNewline,
    eol: eol,
  };
}

/**
 * True when data represents a SLAM word list (string[] or { words: [...] }).
 */
function isSlamData(data) {
  return Array.isArray(data) || Boolean(data && typeof data === "object" && Array.isArray(data.words));
}

/**
 * Serialises a word list into a plain SLAM buffer ("SLAM" + words).
 *
 * @param {Array<string|Buffer>|{words: Array<string|Buffer>, leadingNewline?: string|boolean, trailingNewline?: string|boolean, eol?: string}} input
 * @param {{korean?: boolean, leadingNewline?: string|boolean, trailingNewline?: string|boolean, eol?: string}} [options]
 * @returns {Buffer}
 */
function build(input, options) {
  const opts = options || {};
  let words;
  let leadingNewline = "";
  let eol = "\r\n";
  let trailingNewline;

  if (Array.isArray(input)) {
    words = input;
  } else if (input && typeof input === "object" && Array.isArray(input.words)) {
    words = input.words;
    if (typeof input.eol === "string") {
      eol = input.eol;
    }
    if (typeof input.leadingNewline === "string") {
      leadingNewline = input.leadingNewline;
    } else if (input.leadingNewline === true) {
      leadingNewline = eol;
    }
    if (typeof input.trailingNewline === "string") {
      trailingNewline = input.trailingNewline;
    } else if (typeof input.trailingNewline === "boolean") {
      trailingNewline = input.trailingNewline ? eol : "";
    }
  } else {
    throw new Error("SLAM data needs a words array");
  }

  if (opts.eol !== undefined) {
    eol = opts.eol;
  }
  if (opts.leadingNewline !== undefined) {
    leadingNewline = typeof opts.leadingNewline === "boolean"
      ? (opts.leadingNewline ? eol : "")
      : opts.leadingNewline;
  }
  if (opts.trailingNewline !== undefined) {
    trailingNewline = typeof opts.trailingNewline === "boolean"
      ? (opts.trailingNewline ? eol : "")
      : opts.trailingNewline;
  }

  if (trailingNewline === undefined) {
    trailingNewline = words.length > 0 ? eol : "";
  }

  const parts = [MAGIC];
  if (leadingNewline) {
    parts.push(Buffer.from(leadingNewline, "latin1"));
  }

  const eolBuf = Buffer.from(eol, "latin1");
  for (let i = 0; i < words.length; i++) {
    if (i > 0) {
      parts.push(eolBuf);
    }
    parts.push(encodeString(words[i], opts.korean));
  }

  if (trailingNewline) {
    parts.push(Buffer.from(trailingNewline, "latin1"));
  }

  return Buffer.concat(parts);
}

module.exports = {
  MAGIC: MAGIC,
  KEY_SET: KEY_SET,
  crc32: crc32,
  looksLike: looksLike,
  isPlain: isPlain,
  decode: decode,
  tryDecode: tryDecode,
  encode: encode,
  parse: parse,
  build: build,
  isSlamData: isSlamData,
};
