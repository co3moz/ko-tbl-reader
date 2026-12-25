"use strict";

const assert = require("assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const decryption = require("../lib/decryption/index.cjs");
const { parse } = require("../lib/parser.cjs");
const { walk } = require("../lib/header.cjs");
const writer = require("../lib/writer.cjs");
const tbl = require("../lib/index.cjs");

/**
 * Every fixture with the layout it must produce. A wrong key cannot pass:
 * the whole table has to parse and end exactly at the end of the buffer.
 *
 *   encryption   detected by decryption/index.js
 *   columnCount / rowCount   from the table header
 *   cell         an optional [row, column, value] sample to prove real data
 */
const EXPECTED = {
  "help_us.tbl": { encryption: "standard", columnCount: 6, rowCount: 50 },
  "Item_Ext_1_us.tbl": { encryption: "standard", columnCount: 53, rowCount: 254 },
  "Item_Ext_21_us.tbl": { encryption: "standard", columnCount: 53, rowCount: 469 },
  "Texts_us.tbl": { encryption: "standard", columnCount: 2, rowCount: 1557 },
  "Zones.tbl": { encryption: "standard", columnCount: 24, rowCount: 44 },
  "zones1299.tbl": { encryption: "standard", columnCount: 24, rowCount: 44 },
  // 1.5xx generation (analysis/1506/Data/Zones.tbl): classic cipher, but the
  // table already has the 25 column layout that 1.705 keeps.
  "zones1505.tbl": {
    encryption: "standard",
    columnCount: 25,
    rowCount: 56,
    cell: [1, 1, "Zones\\karus2004.gtd"],
  },
  // 1.705: same cipher, new constants (0x0418 / 0x8041 / 0x1804)
  "zones1705.tbl": { encryption: "standard-0418", columnCount: 25, rowCount: 58 },
  "fx1705.tbl": { encryption: "standard-0418", columnCount: 5, rowCount: 665 },
  // 1.886 / 2.195: 20 byte header + 64 bit scramble + stream cipher
  "zones2195.tbl": {
    encryption: "double",
    columnCount: 27,
    rowCount: 87,
    cell: [0, 1, "knightonline.exe"],
  },
  "itemcrash_us1886.tbl": {
    encryption: "double",
    columnCount: 4,
    rowCount: 220,
    cell: [0, 0, 1],
  },

  "Item_Org_us.tbl": {
    encryption: "standard",
    columnCount: 37,
    rowCount: 807,
  },
};

async function main() {
  const dir = __dirname;
  const files = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".tbl"))
    .sort();

  let passed = 0;
  let failed = 0;

  for (const file of files) {
    const expected = EXPECTED[file];
    const buffer = fs.readFileSync(path.join(dir, file));

    if (!expected) {
      console.log("MISS " + file + " has no expectation, add it to EXPECTED");
      failed++;
      continue;
    }

    let encryption, table, decrypted, extra;
    try {
      [encryption, decrypted, extra] = await decryption(buffer);
      table = parse(decrypted, true);
    } catch (e) {
      console.log("FAIL " + file + ": " + e.message);
      failed++;
      continue;
    }

    const problems = [];
    if (encryption !== expected.encryption) {
      problems.push("encryption " + encryption + " != " + expected.encryption);
    }
    if (table.columnCount !== expected.columnCount) {
      problems.push("columns " + table.columnCount + " != " + expected.columnCount);
    }
    if (table.rowCount !== expected.rowCount) {
      problems.push("rows " + table.rowCount + " != " + expected.rowCount);
    }
    if (table.padding !== 0) {
      problems.push("ends " + table.padding + " bytes before the end of the file");
    }
    if (expected.cell) {
      const [row, column, value] = expected.cell;
      const actual = table.rows[row] && table.rows[row][column];
      if (actual !== value) {
        problems.push(
          "cell [" + row + "," + column + "] is " + JSON.stringify(actual) +
          " not " + JSON.stringify(value)
        );
      }
    }


    // Writing back: raw string bytes must reproduce the file exactly, and so
    // must the euc-kr decoded strings (what `-j -k` gives) through the encoder.
    const raw = walk(decrypted, 0, { collect: true });
    const rebuilt = writer.toTbl(
      { columns: raw.columns, rows: raw.rows },
      { encryption: encryption, prefix: extra.prefix }
    );
    if (!rebuilt.equals(buffer)) {
      problems.push("writing the raw table back does not give the same bytes");
    }
    try {
      const fromKorean = writer.toTbl(
        { columns: table.columns, rows: table.rows },
        { encryption: encryption, prefix: extra.prefix, korean: true }
      );
      if (!fromKorean.equals(buffer)) {
        problems.push("writing the euc-kr strings back does not give the same bytes");
      }
    } catch (e) {
      problems.push("writing the euc-kr strings back failed: " + e.message);
    }

    if (problems.length) {
      console.log("FAIL " + file + ": " + problems.join(", "));
      failed++;
      continue;
    }

    passed++;
    console.log(
      "ok   " + file.padEnd(24) + " " + encryption.padEnd(15) +
      String(table.columnCount).padStart(3) + " cols " +
      String(table.rowCount).padStart(5) + " rows " +
      "round-trip " +
      (buffer.length / 1024).toFixed(1) + " KB"
    );
  }

  console.log("");
  console.log(passed + " of " + (passed + failed) + " tables parsed as expected");

  const queryFailed = await runQueryTests();
  process.exitCode = failed || queryFailed ? 1 : 0;
}

async function runQueryTests() {
  const query = tbl.query;
  const binPath = path.join(__dirname, "..", "lib", "bin.js");
  const zonesPath = path.join(__dirname, "Zones.tbl");
  const zones = await tbl(zonesPath);

  const sample = {
    "a.b": 42,
    items: [
      { name: "alice", age: 25, active: true, note: null },
      { name: "bob", age: 17, active: true, note: "junior" },
      { name: "carol", age: 30, active: false, note: "paused" },
    ],
  };

  const cases = [
    ["root", () => assert.strictEqual(query(sample, "."), sample)],
    ["empty query", () => assert.strictEqual(query(sample, ""), undefined)],
    ["null data", () => assert.strictEqual(query(null, ".a"), undefined)],
    ["bracket quoted key", () => assert.strictEqual(query(sample, ".['a.b']"), 42)],
    ["double-quoted key", () => assert.strictEqual(query(sample, '.["a.b"]'), 42)],
    ["0-based index", () => assert.strictEqual(query(sample, ".items.0.name"), "alice")],
    ["find default", () => assert.strictEqual(query(sample, '.items.{.name=="bob"}.age'), 17)],
    ["find single =", () => assert.strictEqual(query(sample, ".items.{.note=null}.name"), "alice")],
    [
      "filter && + map",
      () =>
        assert.deepStrictEqual(
          query(sample, ".items.{filter .age>=18 && .active==true}.{map .name}"),
          ["alice"]
        ),
    ],
    [
      "filter || + map",
      () =>
        assert.deepStrictEqual(
          query(sample, ".items.{filter .age<18 || .active==false}.{map .name}"),
          ["bob", "carol"]
        ),
    ],
    [
      "filter != + length",
      () => assert.strictEqual(query(sample, ".items.{filter .note!=null}.length"), 2),
    ],
    [
      "table query default rows find + col",
      () => assert.strictEqual(query(zones, ".{.0==10}.2"), "karus2004"),
    ],
    [
      "table query explicit .rows still works",
      () => assert.strictEqual(query(zones, ".rows.{.0==10}.2"), "karus2004"),
    ],
    [
      "table query default rows filter + map",
      () =>
        assert.deepStrictEqual(
          query(zones, ".{filter .0>=10 && .0<=30}.{map .2}"),
          ["karus2004", "Elmo2004"]
        ),
    ],
    [
      "table query map .0 gets first column",
      () => assert.strictEqual(query(zones, ".{map .0}.1"), 10),
    ],
    [
      "like case-insensitive %pattern%",
      () =>
        assert.deepStrictEqual(
          query(zones, ".{filter .2 like '%ELMO%'}.{map .2}"),
          ["Elmo2004", "elmorad_intro"]
        ),
    ],
    [
      "like startsWith and _ wildcard",
      () => {
        assert.strictEqual(query(zones, ".{.2 like 'KARUS%'}.0"), 10);
        assert.strictEqual(query(zones, ".{.2 like 'elmo____'}.0"), 20);
        assert.strictEqual(query(zones, ".{.2 like 'elmo'}"), undefined);
      },
    ],
    [
      "like on numeric values and escaped backslash",
      () => {
        assert.strictEqual(query(zones, ".{filter .0 like '4%'}.length") > 0, true);
        assert.strictEqual(query(zones, ".{.1 like 'Zones\\karus%'}.0"), 10);
      },
    ],
    [
      "not like excludes matches",
      () => {
        const res = query(sample, ".items.{filter .name not like '%A%'}.{map .name}");
        assert.deepStrictEqual(res, ["bob"]);
      },
    ],
    [
      "~ / ~= defaults to case-insensitive contains and supports wildcards",
      () => {
        assert.deepStrictEqual(query(zones, ".{filter .2 ~ 'ELMO'}.{map .2}"), [
          "Elmo2004",
          "elmorad_intro",
        ]);
        assert.deepStrictEqual(query(zones, ".{filter .2 ~= 'karus%'}.{map .2}"), [
          "karus2004",
          "karus_intro",
        ]);
        assert.deepStrictEqual(
          query(sample, ".items.{filter .name !~ 'a'}.{map .name}"),
          ["bob"]
        );
        assert.deepStrictEqual(
          query(sample, ".items.{filter .name !~= 'c%'}.{map .name}"),
          ["alice", "bob"]
        );
      },
    ],
    [
      "set with like filter",
      () => {
        const data = { rows: [[1, "Long Sword"], [2, "Iron Bow"], [3, "short sword"]] };
        const changes = tbl.set(data, ".{filter .1 like '%sword%'}.{map .1}", "Blade");
        assert.strictEqual(changes.length, 2);
        assert.deepStrictEqual(data.rows, [[1, "Blade"], [2, "Iron Bow"], [3, "Blade"]]);
      },
    ],
    [
      "property named like still works with ==",
      () => {
        const list = [{ like: 5 }, { like: 10 }];
        assert.strictEqual(query(list, ".{.like==10}.like"), 10);
      },
    ],
    [
      "map format with placeholders",
      () =>
        assert.deepStrictEqual(
          query(zones, ".{filter .0>=10 && .0<=30}.{map format '{.0} test {.2}' }"),
          ["10 test karus2004", "20 test Elmo2004"]
        ),
    ],
    [
      "single item .{format '...'} and top-level format",
      () => {
        assert.strictEqual(query(zones, ".0.{format '{.0}: {.1}'}"), "0: knightonline.exe");
        assert.strictEqual(query(zones, "format '{.file} ({.rowCount})'"), "Zones.tbl (44)");
      },
    ],
    [
      "format escaped braces, missing values, and nested expr",
      () => {
        assert.strictEqual(
          query(sample, ".items.0.{format '{{{.name}}} ({.note})'}"),
          "{alice} ()"
        );
        assert.strictEqual(
          query(sample, ".{format 'adults: {.items.{filter .age>=18}.length}'}"),
          "adults: 2"
        );
      },
    ],
    [
      "format inside filter condition",
      () =>
        assert.deepStrictEqual(
          query(zones, ".{filter format '{.0}-{.2}' like '%10-karus%'}.{map .2}"),
          ["karus2004"]
        ),
    ],
    [
      "expression filter (.1+.2)==.3 and arithmetic precedence",
      () => {
        const rows = [
          ["a", 2, 3, 5],
          ["b", 4, 5, 10],
          ["c", 10, 5, 15],
        ];
        assert.deepStrictEqual(query(rows, ".{filter (.1+.2)==.3}.{map .0}"), ["a", "c"]);
        assert.deepStrictEqual(query(rows, ".{filter .1+.2*2==14}.{map .0}"), ["b"]);
        assert.deepStrictEqual(query(rows, ".{filter (.3-.2)==.1 && .3%5==0}.{map .0}"), ["a", "c"]);
      },
    ],
    [
      "expression parenthesized logic, unary ! and -",
      () => {
        assert.deepStrictEqual(
          query(zones, ".{filter (.0==10 || .0==20) && .2!='Elmo2004'}.{map .2}"),
          ["karus2004"]
        );
        assert.deepStrictEqual(
          query(sample, ".items.{filter !.active}.{map .name}"),
          ["carol"]
        );
        assert.strictEqual(query([-5, 5], ".{.==-5}"), -5);
      },
    ],
    [
      "expression in map, format, top-level, and set",
      () => {
        const rows = [
          ["a", 2, 3, 5],
          ["b", 4, 5, 10],
        ];
        assert.deepStrictEqual(query(rows, ".{map (.1 + .2)}"), [5, 9]);
        assert.deepStrictEqual(query(rows, ".{map format '{.0}={.1 + .2}'}"), ["a=5", "b=9"]);
        assert.deepStrictEqual(
          query(sample, ".items.{map (.note || 'none')}"),
          ["none", "junior", "paused"]
        );
        assert.strictEqual(query(zones, "(.0.0 + .1.0)"), 10);
        assert.strictEqual(query({ "user-name": "ok" }, ".user-name"), "ok");

        const editable = { rows: [["a", 2, 3, 5], ["b", 4, 5, 10]] };
        const changes = tbl.set(editable, ".{filter (.1+.2)==.3}.{map .0}", "ok");
        assert.strictEqual(changes.length, 1);
        assert.deepStrictEqual(editable.rows, [["ok", 2, 3, 5], ["b", 4, 5, 10]]);
      },
    ],
    [
      "table query root . returns rows",
      () => assert.strictEqual(query(zones, "."), zones.rows),
    ],
    [
      "table query .length returns row count",
      () => assert.strictEqual(query(zones, ".length"), 44),
    ],
    [
      "cli -q primitive",
      () => {
        const out = execFileSync(process.execPath, [binPath, zonesPath, "-q", ".encryption"], {
          encoding: "utf8",
        });
        assert.strictEqual(out.trim(), "standard");
      },
    ],
    [
      "cli -j -q primitive",
      () => {
        const out = execFileSync(process.execPath, [binPath, zonesPath, "-j", "-q", ".encryption"], {
          encoding: "utf8",
        });
        assert.strictEqual(out.trim(), '"standard"');
      },
    ],
    [
      "cli -j -q filter+map without .rows",
      () => {
        const out = execFileSync(
          process.execPath,
          [binPath, zonesPath, "-j", "-q", ".{filter .0>=10 && .0<=30}.{map .2}"],
          { encoding: "utf8" }
        );
        assert.deepStrictEqual(JSON.parse(out), ["karus2004", "Elmo2004"]);
      },
    ],
    [
      "cli -k -q korean without .rows",
      () => {
        const out = execFileSync(process.execPath, [binPath, zonesPath, "-k", "-q", ".0.3"], {
          encoding: "utf8",
        });
        assert.strictEqual(out.trim(), "실행파일 체크 라인");
      },
    ],
    [
      "cli -q no match prints empty",
      () => {
        const out = execFileSync(
          process.execPath,
          [binPath, zonesPath, "-q", ".{.0==999999}"],
          { encoding: "utf8" }
        );
        assert.strictEqual(out, "");
      },
    ],
    [
      "cli -q on json input",
      () => {
        const tmpJson = path.join(os.tmpdir(), "ko-tbl-reader-query-test.json");
        fs.writeFileSync(tmpJson, JSON.stringify(zones), "utf8");
        try {
          const out = execFileSync(process.execPath, [binPath, tmpJson, "-q", ".{.0==10}.2"], {
            encoding: "utf8",
          });
          assert.strictEqual(out.trim(), "karus2004");
        } finally {
          fs.unlinkSync(tmpJson);
        }
      },
    ],
    [
      "cli -q rejects -o",
      () => {
        let failedAsExpected = false;
        try {
          execFileSync(
            process.execPath,
            [binPath, zonesPath, "-q", ".rowCount", "-o", path.join(os.tmpdir(), "unused.tbl")],
            { stdio: "pipe" }
          );
        } catch (err) {
          failedAsExpected = err.status !== 0;
        }
        assert.strictEqual(failedAsExpected, true);
      },
    ],
    [
      "set 0-based nested index without .rows",
      () => {
        const data = { rows: [[1, "a"], [2, "b"]] };
        const changes = tbl.set(data, "1.1", "B");
        assert.strictEqual(changes.length, 1);
        assert.strictEqual(changes[0].path, ".1.1");
        assert.strictEqual(data.rows[1][1], "B");
      },
    ],
    [
      "set explicit .rows still works",
      () => {
        const data = { rows: [[1, "a"], [2, "b"]] };
        const changes = tbl.set(data, ".rows.1.1", "B");
        assert.strictEqual(changes.length, 1);
        assert.strictEqual(changes[0].path, ".rows.1.1");
        assert.strictEqual(data.rows[1][1], "B");
      },
    ],
    [
      "set find + property",
      () => {
        const data = {
          items: [
            { name: "alice", age: 25 },
            { name: "bob", age: 17 },
          ],
        };
        const changes = tbl.set(data, '.items.{.name=="bob"}.age', 18);
        assert.strictEqual(changes.length, 1);
        assert.strictEqual(changes[0].path, ".items.1.age");
        assert.strictEqual(data.items[1].age, 18);
      },
    ],
    [
      "set filter + map bulk edit",
      () => {
        const data = {
          items: [
            { name: "alice", age: 25, role: "user" },
            { name: "bob", age: 17, role: "user" },
            { name: "carol", age: 30, role: "user" },
          ],
        };
        const changes = tbl.set(data, ".items.{filter .age>=18}.{map .role}", "adult");
        assert.deepStrictEqual(
          changes.map((c) => c.path),
          [".items.0.role", ".items.2.role"]
        );
        assert.deepStrictEqual(
          data.items.map((x) => x.role),
          ["adult", "user", "adult"]
        );
      },
    ],
    [
      "set filter last token on primitives",
      () => {
        const data = { tags: ["old", "keep", "old"] };
        const changes = tbl.set(data, '.tags.{filter .=="old"}', "new");
        assert.strictEqual(changes.length, 2);
        assert.deepStrictEqual(data.tags, ["new", "keep", "new"]);
      },
    ],
    [
      "set filter + index replaces original slot",
      () => {
        const data = { tags: ["a", "x", "b", "x"] };
        const changes = tbl.set(data, '.tags.{filter .=="x"}.1', "Y");
        assert.strictEqual(changes.length, 1);
        assert.strictEqual(changes[0].path, ".tags.3");
        assert.deepStrictEqual(data.tags, ["a", "x", "b", "Y"]);
      },
    ],
    [
      "set map + filter",
      () => {
        const data = { rows: [[1, "empty"], [2, "keep"], [3, "empty"]] };
        const changes = tbl.set(data, '.rows.{map .1}.{filter .=="empty"}', "none");
        assert.deepStrictEqual(
          changes.map((c) => c.path),
          [".rows.0.1", ".rows.2.1"]
        );
        assert.deepStrictEqual(data.rows, [[1, "none"], [2, "keep"], [3, "none"]]);
      },
    ],
    [
      "cli -s 0.2=x + find + filter+map without .rows round-trip",
      () => {
        const tmpTbl = path.join(os.tmpdir(), "ko-tbl-reader-set-test.tbl");
        try {
          execFileSync(
            process.execPath,
            [
              binPath,
              zonesPath,
              "-k",
              "-s",
              "0.2=RootEdited",
              "-s",
              ".{.0=10}.2=Moradon=1",
              "-s",
              ".{filter .0>=10 && .0<=30}.{map .6}=Edited",
              "-o",
              tmpTbl,
            ],
            { stdio: "pipe" }
          );
          const first = execFileSync(
            process.execPath,
            [binPath, tmpTbl, "-k", "-q", "0.2"],
            { encoding: "utf8" }
          );
          assert.strictEqual(first.trim(), "RootEdited");

          const name = execFileSync(
            process.execPath,
            [binPath, tmpTbl, "-k", "-q", ".{.0==10}.2"],
            { encoding: "utf8" }
          );
          assert.strictEqual(name.trim(), "Moradon=1");

          const col6 = execFileSync(
            process.execPath,
            [binPath, tmpTbl, "-k", "-j", "-q", ".{filter .0>=10 && .0<=30}.{map .6}"],
            { encoding: "utf8" }
          );
          assert.deepStrictEqual(JSON.parse(col6), ["Edited", "Edited"]);
        } finally {
          if (fs.existsSync(tmpTbl)) fs.unlinkSync(tmpTbl);
        }
      },
    ],
    [
      "cli -s rejects unknown key",
      () => {
        const tmpTbl = path.join(os.tmpdir(), "ko-tbl-reader-set-unknown.tbl");
        let failedAsExpected = false;
        try {
          execFileSync(
            process.execPath,
            [binPath, zonesPath, "-s", ".nonexistent=123", "-o", tmpTbl],
            { stdio: "pipe" }
          );
        } catch (err) {
          failedAsExpected = err.status !== 0;
        }
        assert.strictEqual(failedAsExpected, true);
        assert.strictEqual(fs.existsSync(tmpTbl), false);
      },
    ],
    [
      "cli -s rejects unmatched query",
      () => {
        const tmpTbl = path.join(os.tmpdir(), "ko-tbl-reader-set-miss.tbl");
        let failedAsExpected = false;
        try {
          execFileSync(
            process.execPath,
            [binPath, zonesPath, "-s", ".{.0==999999}.2=x", "-o", tmpTbl],
            { stdio: "pipe" }
          );
        } catch (err) {
          failedAsExpected = err.status !== 0;
        }
        assert.strictEqual(failedAsExpected, true);
        assert.strictEqual(fs.existsSync(tmpTbl), false);
      },
    ],
  ];

  let passed = 0;
  let failed = 0;
  for (const [name, fn] of cases) {
    try {
      fn();
      passed++;
    } catch (e) {
      console.log("FAIL query: " + name + ": " + e.message);
      failed++;
    }
  }
  console.log(passed + " of " + (passed + failed) + " query tests passed");
  return failed;
}

main().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
