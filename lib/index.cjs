"use strict";

const fse = require("fs/promises");
const path = require("path");
const decryption = require("./decryption/index.cjs");
const { parse } = require("./parser.cjs");
const { typeName } = require("./header.cjs");
const { autoTBLFormatDetector } = require("./tbl_format_detector.cjs");

module.exports = async function readerDirect(file, korean) {
  const buffer = await fse.readFile(file);
  const [encryption, decrypted, extra] = await decryption(buffer);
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
  if (
    typeof expr === "string" &&
    data &&
    typeof data === "object" &&
    !Array.isArray(data) &&
    Array.isArray(data.rows)
  ) {
    const trimmed = expr.trim();
    if (trimmed === ".") return data.rows;
    if (/^format\s+/.test(trimmed)) return data;
    const first = query.tokenize(trimmed)[0];
    if (first && first.type === "key" && Object.prototype.hasOwnProperty.call(data, first.value)) {
      return data;
    }
    return data.rows;
  }
  return data;
}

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
