"use strict";

const header = require("./header.cjs");
const { decodeEucKR, decodeUtf8 } = require("./encoding.cjs");

/**
 * Parses a (decrypted) CN3TableBase buffer.
 *
 * @param {Buffer} buffer
 * @param {boolean} [korean] decode strings as euc-kr instead of utf-8
 * @param {number} [offset]
 */
function parse(buffer, korean, offset) {
  const info = header.walk(buffer, offset || 0, {
    collect: true,
    decodeString: korean ? decodeEucKR : decodeUtf8,
  });

  return {
    rows: info.rows,
    columns: info.columns,
    columnCount: info.columnCount,
    rowCount: info.rowCount,
    endOffset: info.endOffset,
    padding: buffer.length - info.endOffset,
  };
}

async function parser(buffer, korean) {
  return parse(buffer, korean);
}

module.exports = parser;
module.exports.parse = parse;
module.exports.readHeader = header.readHeader;
