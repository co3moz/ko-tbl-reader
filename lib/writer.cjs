"use strict";

const fse = require("fs/promises");
const { DT, MAX_COLUMNS, MAX_ROWS } = require("./header.cjs");
const { encodeEucKR, encodeString } = require("./encoding.cjs");
const cipher = require("./decryption/cipher.cjs");
const double = require("./decryption/double.cjs");
const slam = require("./decryption/slam.cjs");

/** Encryptions build() output can be wrapped in, as reported by the reader. */
const ENCRYPTIONS = ["plain"].concat(cipher.KEY_SETS.map((k) => k.name), ["double", "slam"]);

const TYPE_BY_NAME = {
  byte: DT.CHAR,
  char: DT.CHAR,
  ubyte: DT.BYTE,
  short: DT.SHORT,
  ushort: DT.WORD,
  word: DT.WORD,
  int: DT.INT,
  uint: DT.DWORD,
  dword: DT.DWORD,
  str: DT.STRING,
  string: DT.STRING,
  float: DT.FLOAT,
  double: DT.DOUBLE,
  int64: DT.INT64,
  bigint: DT.INT64,
  long: DT.INT64,
};

const MIN_INT64 = BigInt("-9223372036854775808");
const MAX_INT64 = BigInt("9223372036854775807");

/** Accepts the reader's type names ("int", "str", ...) or the raw 1..10 ids. */
function resolveType(type, index) {
  const id = typeof type === "number" ? type : TYPE_BY_NAME[String(type).toLowerCase()];
  if (!Number.isInteger(id) || id < DT.CHAR || id > DT.INT64) {
    throw new Error("unknown column type " + JSON.stringify(type) + " at index " + index);
  }
  return id;
}

function toNumber(value) {
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value === null || value === undefined || value === "") return 0;
  const n = Number(value);
  if (Number.isNaN(n)) {
    throw new Error("not a number: " + JSON.stringify(value));
  }
  return n;
}

const INT_RANGES = {
  [DT.CHAR]: [-0x80, 0x7f, 1],
  [DT.BYTE]: [0, 0xff, 1],
  [DT.SHORT]: [-0x8000, 0x7fff, 2],
  [DT.WORD]: [0, 0xffff, 2],
  [DT.INT]: [-0x80000000, 0x7fffffff, 4],
  [DT.DWORD]: [0, 0xffffffff, 4],
};

function toBigInt64(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? BigInt(1) : BigInt(0);
  if (value === null || value === undefined || value === "") return BigInt(0);
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new Error("not an integer: " + JSON.stringify(value));
    }
    return BigInt(value);
  }
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) {
    throw new Error("not a 64-bit integer: " + JSON.stringify(value));
  }
  return BigInt(text);
}

function encodeNumber(type, value) {
  if (type === DT.INT64) {
    const big = toBigInt64(value);
    if (big < MIN_INT64 || big > MAX_INT64) {
      throw new Error("value " + JSON.stringify(value) + " is out of range [" + MIN_INT64 + ", " + MAX_INT64 + "]");
    }
    const out = Buffer.allocUnsafe(8);
    out.writeBigInt64LE(big, 0);
    return out;
  }

  const n = toNumber(value);
  const range = INT_RANGES[type];
  const out = Buffer.allocUnsafe(range ? range[2] : type === DT.FLOAT ? 4 : 8);

  if (range) {
    if (!Number.isInteger(n) || n < range[0] || n > range[1]) {
      throw new Error("value " + JSON.stringify(value) + " is out of range [" + range[0] + ", " + range[1] + "]");
    }
    switch (type) {
      case DT.CHAR: out.writeInt8(n, 0); break;
      case DT.BYTE: out.writeUInt8(n, 0); break;
      case DT.SHORT: out.writeInt16LE(n, 0); break;
      case DT.WORD: out.writeUInt16LE(n, 0); break;
      case DT.INT: out.writeInt32LE(n, 0); break;
      case DT.DWORD: out.writeUInt32LE(n, 0); break;
    }
  } else if (type === DT.FLOAT) {
    out.writeFloatLE(n, 0);
  } else {
    out.writeDoubleLE(n, 0);
  }
  return out;
}

/**
 * Serialises a table into the plain CN3TableBase layout (see header.cjs),
 * or a SLAM word list (string[] or { words: [...] }) into a plain SLAM buffer.
 *
 * @param {{columns: Array<string|number>, rows: Array<Array<*>>}|{words: Array<string|Buffer>}|Array<string|Buffer>} table
 *   columns as the reader reports them ("int", "str", ...) or raw type ids, or SLAM word list
 * @param {{korean?: boolean}} [options] encode strings as euc-kr
 * @returns {Buffer}
 */
function build(table, options) {
  const opts = options || {};
  if (slam.isSlamData(table)) {
    return slam.build(table, opts);
  }
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) {
    throw new Error("table needs a columns and a rows array");
  }

  const columns = table.columns.map(resolveType);
  if (columns.length < 1 || columns.length > MAX_COLUMNS) {
    throw new Error("invalid column count " + columns.length);
  }
  if (table.rows.length > MAX_ROWS) {
    throw new Error("invalid row count " + table.rows.length);
  }

  const head = Buffer.alloc(8 + columns.length * 4);
  head.writeInt32LE(columns.length, 0);
  columns.forEach((type, i) => head.writeInt32LE(type, 4 + i * 4));
  head.writeInt32LE(table.rows.length, 4 + columns.length * 4);

  const parts = [head];
  table.rows.forEach((row, r) => {
    if (!Array.isArray(row) || row.length !== columns.length) {
      throw new Error("row " + r + " has " + (Array.isArray(row) ? row.length : "no") +
        " values, expected " + columns.length);
    }
    for (let c = 0; c < columns.length; c++) {
      try {
        if (columns[c] === DT.STRING) {
          const raw = encodeString(row[c], opts.korean);
          const length = Buffer.allocUnsafe(4);
          length.writeInt32LE(raw.length, 0);
          parts.push(length, raw);
        } else {
          parts.push(encodeNumber(columns[c], row[c]));
        }
      } catch (e) {
        throw new Error(e.message + " (row " + r + ", column " + c + ")");
      }
    }
  });

  return Buffer.concat(parts);
}

/**
 * Wraps plain table/SLAM bytes in one of the encryptions the reader detects.
 *
 * @param {Buffer} plain output of build()
 * @param {string} encryption "plain", "standard", "standard-0418", "double" or "slam"
 * @param {{prefix?: Buffer|string}} [options] the "double" payload prefix
 *   (hex string or Buffer, the reader reports it as "prefix")
 */
function encrypt(plain, encryption, options) {
  const opts = options || {};
  if (encryption === "plain") {
    return Buffer.from(plain);
  }
  if (encryption === "slam") {
    return slam.encode(plain);
  }
  if (encryption === "double") {
    let prefix = opts.prefix;
    if (typeof prefix === "string") {
      prefix = Buffer.from(prefix, "hex");
    }
    if (prefix && prefix.length !== double.PREFIX) {
      throw new Error("double prefix must be " + double.PREFIX + " bytes");
    }
    return double.encode(plain, prefix);
  }
  const keys = cipher.keySet(encryption);
  if (!keys) {
    throw new Error("unknown encryption " + JSON.stringify(encryption) +
      ", expected one of " + ENCRYPTIONS.join(", "));
  }
  return cipher.encode(plain, keys);
}

/**
 * Builds and encrypts a .tbl in one go. table.encryption and table.prefix
 * (as produced by the reader's json output) are used unless options override.
 *
 * @param {object|Array<string|Buffer>} table
 * @param {{encryption?: string, korean?: boolean, prefix?: Buffer|string}} [options]
 * @returns {Buffer}
 */
function toTbl(table, options) {
  const opts = options || {};
  const isSlam = slam.isSlamData(table);
  const tableEncryption = table && !Array.isArray(table) ? table.encryption : undefined;
  const encryption = opts.encryption || tableEncryption || (isSlam ? "slam" : "standard");
  if (isSlam && encryption !== "slam" && encryption !== "plain") {
    throw new Error('slam word lists only support "slam" or "plain" encryption');
  }
  const prefix = opts.prefix !== undefined
    ? opts.prefix
    : (table && !Array.isArray(table) ? table.prefix : undefined);
  return encrypt(build(table, opts), encryption, { prefix: prefix });
}

/** toTbl() and write the result to file. */
async function writeTbl(file, table, options) {
  const buffer = toTbl(table, options);
  await fse.writeFile(file, buffer);
  return buffer;
}

module.exports = {
  ENCRYPTIONS: ENCRYPTIONS,
  build: build,
  encrypt: encrypt,
  toTbl: toTbl,
  writeTbl: writeTbl,
  encodeEucKR: encodeEucKR,
};
