#!/usr/bin/env node

const fse = require("fs/promises");
const { program } = require("commander");
const reader = require("./reader.cjs");
const reader_direct = require("./index.cjs");
const writer = require("./writer.cjs");
const query = require("./query.cjs");
const slam = require("./decryption/slam.cjs");
const { decodeEucKR, decodeUtf8 } = require("./encoding.cjs");

function collect(value, previous) {
  return previous.concat([value]);
}

async function loadInput(file, korean) {
  if (/\.json$/i.test(file)) {
    return JSON.parse(await fse.readFile(file, "utf8"));
  }
  if (/\.txt$/i.test(file)) {
    const raw = await fse.readFile(file);
    let text = korean ? decodeEucKR(raw) : decodeUtf8(raw);
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
    }
    const words = text.split(/\r?\n/).filter(Boolean);
    return {
      encryption: "slam",
      wordCount: words.length,
      words: words,
    };
  }
  return reader_direct(file, korean);
}

/**
 * Applies one "<query>=<value>" edit using the query syntax on table.rows
 * (e.g. "3.3=x", ".{.0==10}.2=Moradon", ".{filter .0>=10 && .0<=30}.{map .2}=x").
 */
function applySet(table, expression) {
  const pair = query.splitAssignment(expression);
  if (!pair || !pair[0]) {
    throw new Error("invalid --set " + JSON.stringify(expression) + ", expected query=value");
  }

  const pathExpr = pair[0];
  const value = query.parseValue(pair[1]);
  const changes = reader_direct.set(table, pathExpr, value);

  if (!changes.length) {
    throw new Error("--set matched nothing: " + JSON.stringify(pathExpr));
  }

  for (const change of changes) {
    console.error(
      "[" + change.path + "] " + JSON.stringify(change.before) + " -> " + JSON.stringify(change.after)
    );
  }
}

program
  .version("1.3.0")
  .argument("<file>", "input file to read (.tbl, or .json/.txt with --output / --query)")
  .option("-j, --json", "gives json output")
  .option("-k, --korean", "gives korean output (euc-kr strings, also when writing)")
  .option("-q, --query <expr>", "queries table rows or fields (e.g. .{filter .0>=10}.{map .2})")
  .option("-o, --output <tbl>", "writes a tbl file from the input (json made with -j, or another tbl)")
  .option(
    "-e, --encryption <name>",
    "encryption of the written tbl: " + writer.ENCRYPTIONS.join(", ") + " (default: the input's)"
  )
  .option(
    "-s, --set <query=value>",
    "updates values matching a query (repeatable) and writes the tbl back (in place unless -o)",
    collect,
    []
  )
  .action(async (file, options) => {
    try {
      if (options.query !== undefined) {
        if (options.output || options.set.length) {
          throw new Error("--query cannot be used with --output or --set");
        }
        const data = await loadInput(file, options.korean);
        const result = reader_direct.query(data, options.query);
        if (result === undefined) {
          return;
        }
        if (options.json) {
          console.log(JSON.stringify(result));
        } else if (typeof result === "object" && result !== null) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          console.log(result);
        }
        return;
      }

      if (options.set.length && !options.output) {
        if (/\.(json|txt)$/i.test(file)) {
          throw new Error("--set on a json/txt input needs -o <tbl>");
        }
        options.output = file;
      }

      if (options.output) {
        const table = await loadInput(file, options.korean);

        options.set.forEach((expression) => applySet(table, expression));

        const buffer = await writer.writeTbl(options.output, table, {
          encryption: options.encryption,
          korean: options.korean,
        });
        const isSlam = slam.isSlamData(table);
        const usedEncryption =
          options.encryption ||
          (table && !Array.isArray(table) ? table.encryption : undefined) ||
          (isSlam ? "slam" : "standard");
        const countLabel = isSlam
          ? (Array.isArray(table) ? table.length : table.words.length) + " words"
          : table.rows.length + " rows";
        console.error(
          "written " + options.output + " (" + usedEncryption +
          ", " + countLabel + ", " + buffer.length + " bytes)"
        );
      } else if (options.json) {
        const data = await reader_direct(file, options.korean);
        console.log(JSON.stringify(data));
      } else {
        await reader(file, options.korean);
      }
    } catch (err) {
      console.error("error occurred!\n" + err.stack);
      process.exitCode = 1;
    }
  });

program.parse();
