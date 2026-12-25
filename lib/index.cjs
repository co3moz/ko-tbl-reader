"use strict";

const fse = require("fs/promises");
const path = require("path");
const decryption = require("./decryption/index.cjs");
const slam = require("./decryption/slam.cjs");
const { parse } = require("./parser.cjs");
const { typeName } = require("./header.cjs");
const { autoTBLFormatDetector } = require("./tbl_format_detector.cjs");

module.exports = async function readerDirect(file, korean) {
  const buffer = await fse.readFile(file);
  const [encryption, decrypted, extra] = await decryption(buffer);

  if (encryption === "slam" || (extra && extra.slam)) {
    const parsed = slam.parse(decrypted, korean);
    const result = {
      file: path.basename(file),
      encryption: encryption,
      wordCount: parsed.wordCount,
      words: parsed.words,
    };

    // Keep non-default line framing so the file can be written back unchanged.
    if (parsed.leadingNewline) {
      result.leadingNewline = parsed.leadingNewline;
    }
    if (parsed.eol !== "\r\n") {
      result.eol = parsed.eol;
    }
    const defaultTrailing = parsed.words.length > 0 ? parsed.eol : "";
    if (parsed.trailingNewline !== defaultTrailing) {
      result.trailingNewline = parsed.trailingNewline;
    }

    return result;
  }

  const table = parse(decrypted, korean);
  const detector = autoTBLFormatDetector(table.columns);

  const result = {
    file: path.basename(file),
    encryption: encryption,
    columnCount: table.columnCount,
    columns: table.columns.map(typeName),
    rowCount: table.rowCount,
    rows: table.rows,
    endOffset: table.endOffset,
    padding: table.padding,
    detector: detector,
  };

  // the "double" payload carries a few unknown bytes in front of the table,
  // kept so the table can be written back unchanged
  if (extra && extra.prefix) {
    result.prefix = extra.prefix.toString("hex");
  }

  return result;
};

const writer = require("./writer.cjs");
const query = require("./query.cjs");

function resolveTarget(data, expr) {
  const list =
    data && typeof data === "object" && !Array.isArray(data)
      ? Array.isArray(data.rows)
        ? data.rows
        : Array.isArray(data.words)
          ? data.words
          : null
      : null;

  if (typeof expr === "string" && list) {
    const trimmed = expr.trim();
    if (trimmed === ".") return list;
    if (/^format\s+/.test(trimmed)) return data;
    const first = query.tokenize(trimmed)[0];
    if (first && first.type === "key" && Object.prototype.hasOwnProperty.call(data, first.value)) {
      return data;
    }
    return list;
  }
  return data;
}

module.exports.slam = slam;
module.exports.build = writer.build;
module.exports.encrypt = writer.encrypt;
module.exports.toTbl = writer.toTbl;
module.exports.writeTbl = writer.writeTbl;
module.exports.query = function queryTable(data, expr) {
  return query.get(resolveTarget(data, expr), expr);
};
module.exports.set = function setTable(data, expr, value) {
  return query.set(resolveTarget(data, expr), expr, value);
};
