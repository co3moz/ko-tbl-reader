"use strict";

const assert = require("assert");
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const decryption = require("../lib/decryption/index.cjs");
const slam = require("../lib/decryption/slam.cjs");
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
  // 1.7xx+ Quest_Helper.tbl uses DT_INT64 (type 10) for 64-bit nExp
  "Quest_Helper.tbl": {
    encryption: "standard-0418",
    columnCount: 18,
    rowCount: 4101,
    cell: [0, 15, "18005_Bilbor.lua"],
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
      if (encryption === "slam" || (extra && extra.slam)) {
        table = slam.parse(decrypted, true);
      } else {
        table = parse(decrypted, true);
      }
    } catch (e) {
      console.log("FAIL " + file + ": " + e.message);
      failed++;
      continue;
    }

    const problems = [];
    if (encryption !== expected.encryption) {
      problems.push("encryption " + encryption + " != " + expected.encryption);
    }

    if (encryption === "slam" || (extra && extra.slam)) {
      if (table.wordCount !== expected.wordCount) {
        problems.push("words " + table.wordCount + " != " + expected.wordCount);
      }
      if (expected.word) {
        const [index, value] = expected.word;
        const actual = table.words[index];
        if (actual !== value) {
          problems.push(
            "word [" + index + "] is " + JSON.stringify(actual) +
            " not " + JSON.stringify(value)
          );
        }
      }

      const raw = slam.parse(decrypted, false, { raw: true });
      const rebuilt = writer.toTbl(raw, { encryption: encryption });
      if (!rebuilt.equals(buffer)) {
        problems.push("writing the raw slam list back does not give the same bytes");
      }
      try {
        const fromKorean = writer.toTbl(table, { encryption: encryption, korean: true });
        if (!fromKorean.equals(buffer)) {
          problems.push("writing the euc-kr slam words back does not give the same bytes");
        }
      } catch (e) {
        problems.push("writing the euc-kr slam words back failed: " + e.message);
      }

      if (problems.length) {
        console.log("FAIL " + file + ": " + problems.join(", "));
        failed++;
        continue;
      }

      passed++;
      console.log(
        "ok   " + file.padEnd(24) + " " + encryption.padEnd(15) +
        "        " +
        String(table.wordCount).padStart(5) + " words " +
        "round-trip " +
        (buffer.length / 1024).toFixed(1) + " KB"
      );
      continue;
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
  const slamFailed = await runSlamTests();
  process.exitCode = failed || queryFailed || slamFailed ? 1 : 0;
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
      "int64 round-trip including values beyond MAX_SAFE_INTEGER",
      () => {
        const raw = writer.build({
          columns: ["uint", "int64"],
          rows: [
            [1, 0],
            [2, 283219090],
            [3, "9223372036854775807"],
            [4, "-9223372036854775808"],
          ],
        });
        const parsed = parse(raw);
        assert.deepStrictEqual(parsed.rows, [
          [1, 0],
          [2, 283219090],
          [3, "9223372036854775807"],
          [4, "-9223372036854775808"],
        ]);
        const rebuilt = writer.build({
          columns: ["uint", "int64"],
          rows: JSON.parse(JSON.stringify(parsed.rows)),
        });
        assert.strictEqual(rebuilt.equals(raw), true);
      },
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

function makeReferenceSlam(plainBuf) {
  let key = 0x0464;
  const ciphered = Buffer.alloc(plainBuf.length);
  for (let i = 0; i < plainBuf.length; i++) {
    const c = (plainBuf[i] ^ ((key >> 8) & 0xff)) & 0xff;
    ciphered[i] = c;
    key = ((c + key) * 0xce6d + 0x58bf) & 0xffff;
  }
  const out = Buffer.alloc(4 + ciphered.length);
  out.writeUInt32LE(slam.crc32(ciphered), 0);
  ciphered.copy(out, 4);
  return out;
}

async function runSlamTests() {
  const binPath = path.join(__dirname, "..", "lib", "bin.js");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ko-tbl-reader-slam-"));

  const cases = [
    [
      "reference cipher + CRC32 matches slam.encode and slam.decode",
      async () => {
        const plain = Buffer.from("SLAM\r\nalpha\r\nbeta\r\ngamma\r\n", "latin1");
        const expectedBuf = makeReferenceSlam(plain);
        assert.strictEqual(slam.encode(plain).equals(expectedBuf), true);

        const [enc, decrypted, extra] = await decryption(expectedBuf);
        assert.strictEqual(enc, "slam");
        assert.strictEqual(extra.slam, true);
        assert.strictEqual(decrypted.equals(plain), true);
        assert.deepStrictEqual(slam.parse(decrypted).words, ["alpha", "beta", "gamma"]);
      },
    ],
    [
      "corrupt CRC32 or bad magic is rejected",
      async () => {
        const valid = makeReferenceSlam(Buffer.from("SLAM\r\nword\r\n", "latin1"));
        const badCrc = Buffer.from(valid);
        badCrc[0] ^= 0xff;
        assert.strictEqual(slam.tryDecode(badCrc), null);
        assert.throws(() => slam.decode(badCrc), /crc32/i);

        const badPayload = Buffer.from(valid);
        badPayload[badPayload.length - 1] ^= 0x01;
        assert.strictEqual(slam.tryDecode(badPayload), null);

        const badMagic = makeReferenceSlam(Buffer.from("NOPE\r\nword\r\n", "latin1"));
        assert.strictEqual(slam.tryDecode(badMagic), null);
        assert.throws(() => slam.decode(badMagic), /magic/i);

        let rejected = false;
        try {
          await decryption(badCrc);
        } catch (e) {
          rejected = /unknown table encryption/i.test(e.message);
        }
        assert.strictEqual(rejected, true);
      },
    ],
    [
      "byte-exact round-trip across all SLAM line framings",
      async () => {
        const payloads = [
          "SLAM\r\nfoo\r\nbar\r\nbaz\r\n",
          "SLAMfoo\r\nbar\r\n",
          "SLAMfoo\r\nbar",
          "SLAM\nfoo\nbar\n",
          "SLAM\r\n",
          "SLAM",
        ];

        for (let i = 0; i < payloads.length; i++) {
          const original = makeReferenceSlam(Buffer.from(payloads[i], "latin1"));
          const filePath = path.join(tmpDir, "framing_" + i + ".tbl");
          fs.writeFileSync(filePath, original);

          const parsed = await tbl(filePath);
          assert.strictEqual(parsed.encryption, "slam");
          const rebuilt = tbl.toTbl(parsed);
          assert.strictEqual(
            rebuilt.equals(original),
            true,
            "framing mismatch for payload " + JSON.stringify(payloads[i])
          );
        }
      },
    ],
    [
      "korean CP949 / EUC-KR SLAM round-trip",
      async () => {
        const words = ["욕설", "금지어", "갂테스트", "ascii_word"];
        const filePath = path.join(tmpDir, "Slander.tbl");
        const buf = await tbl.writeTbl(
          filePath,
          { encryption: "slam", leadingNewline: "\r\n", words: words },
          { korean: true }
        );

        const loaded = await tbl(filePath, true);
        assert.strictEqual(loaded.encryption, "slam");
        assert.strictEqual(loaded.wordCount, words.length);
        assert.deepStrictEqual(loaded.words, words);

        const rebuilt = tbl.toTbl(loaded, { korean: true });
        assert.strictEqual(rebuilt.equals(buf), true);
      },
    ],
    [
      "plain SLAM export and re-encryption round-trip",
      async () => {
        const original = makeReferenceSlam(Buffer.from("SLAM\r\none\r\ntwo\r\n", "latin1"));
        const srcPath = path.join(tmpDir, "slander_src.tbl");
        const plainPath = path.join(tmpDir, "slander_plain.tbl");
        const reencPath = path.join(tmpDir, "slander_reenc.tbl");
        fs.writeFileSync(srcPath, original);

        const data = await tbl(srcPath);
        await tbl.writeTbl(plainPath, data, { encryption: "plain" });
        assert.strictEqual(fs.readFileSync(plainPath).toString("latin1"), "SLAM\r\none\r\ntwo\r\n");

        const plainLoaded = await tbl(plainPath);
        assert.strictEqual(plainLoaded.encryption, "plain");
        assert.deepStrictEqual(plainLoaded.words, ["one", "two"]);

        const reenc = await tbl.writeTbl(reencPath, plainLoaded, { encryption: "slam" });
        assert.strictEqual(reenc.equals(original), true);
      },
    ],
    [
      "invalid encryption combinations throw clearly",
      () => {
        assert.throws(
          () => tbl.toTbl({ words: ["a"] }, { encryption: "standard" }),
          /slam word lists only support/i
        );
        assert.throws(
          () => tbl.toTbl({ columns: ["int"], rows: [[1]] }, { encryption: "slam" }),
          /SLAM payload/i
        );
      },
    ],
    [
      "query and set work directly on SLAM word lists",
      async () => {
        const filePath = path.join(tmpDir, "query_slam.tbl");
        await tbl.writeTbl(filePath, ["badword", "CurseWord", "other"]);
        const data = await tbl(filePath);

        assert.strictEqual(tbl.query(data, ".encryption"), "slam");
        assert.strictEqual(tbl.query(data, ".wordCount"), 3);
        assert.strictEqual(tbl.query(data, ".length"), 3);
        assert.strictEqual(tbl.query(data, ".0"), "badword");
        assert.deepStrictEqual(tbl.query(data, "."), ["badword", "CurseWord", "other"]);
        assert.deepStrictEqual(tbl.query(data, ".{filter . like '%word%'}"), ["badword", "CurseWord"]);

        const c1 = tbl.set(data, "0", "clean");
        assert.strictEqual(c1.length, 1);
        const c2 = tbl.set(data, '.{filter .=="other"}', "replaced");
        assert.strictEqual(c2.length, 1);
        assert.deepStrictEqual(data.words, ["clean", "CurseWord", "replaced"]);
      },
    ],
    [
      "cli -j, -q, -s, -o with .tbl, .json (object & array), and .txt",
      async () => {
        const origBuf = makeReferenceSlam(Buffer.from("SLAM\r\nfoo\r\nbar\r\nbaz\r\n", "latin1"));
        const tblPath = path.join(tmpDir, "Slander_us.tbl");
        const jsonPath = path.join(tmpDir, "Slander_us.json");
        const rebuiltPath = path.join(tmpDir, "Slander_rebuilt.tbl");
        const editedPath = path.join(tmpDir, "Slander_edited.tbl");
        const arrJsonPath = path.join(tmpDir, "words_array.json");
        const arrOutPath = path.join(tmpDir, "words_array.tbl");
        const txtPath = path.join(tmpDir, "words.txt");
        const txtOutPath = path.join(tmpDir, "words_txt.tbl");
        fs.writeFileSync(tblPath, origBuf);

        // -j -> json -> -o reproduces exact bytes
        const jsonOut = execFileSync(process.execPath, [binPath, "-j", tblPath], {
          encoding: "utf8",
        });
        const parsed = JSON.parse(jsonOut);
        assert.strictEqual(parsed.encryption, "slam");
        assert.strictEqual(parsed.wordCount, 3);
        assert.deepStrictEqual(parsed.words, ["foo", "bar", "baz"]);

        fs.writeFileSync(jsonPath, jsonOut, "utf8");
        execFileSync(process.execPath, [binPath, jsonPath, "-o", rebuiltPath], { stdio: "pipe" });
        assert.strictEqual(fs.readFileSync(rebuiltPath).equals(origBuf), true);

        // -q queries SLAM directly
        const qEnc = execFileSync(process.execPath, [binPath, tblPath, "-q", ".encryption"], {
          encoding: "utf8",
        });
        assert.strictEqual(qEnc.trim(), "slam");
        const qFilter = execFileSync(
          process.execPath,
          [binPath, tblPath, "-j", "-q", ".{filter . like 'b%'}"],
          { encoding: "utf8" }
        );
        assert.deepStrictEqual(JSON.parse(qFilter), ["bar", "baz"]);

        // -s edits words and writes back
        execFileSync(
          process.execPath,
          [binPath, tblPath, "-s", "0=qux", "-s", '.{filter .=="baz"}=quux', "-o", editedPath],
          { stdio: "pipe" }
        );
        const edited = await tbl(editedPath);
        assert.deepStrictEqual(edited.words, ["qux", "bar", "quux"]);

        // plain JSON array -> SLAM tbl
        fs.writeFileSync(arrJsonPath, JSON.stringify(["w1", "w2"]), "utf8");
        execFileSync(process.execPath, [binPath, arrJsonPath, "-o", arrOutPath], { stdio: "pipe" });
        assert.deepStrictEqual((await tbl(arrOutPath)).words, ["w1", "w2"]);

        // plain .txt word list -> SLAM tbl
        fs.writeFileSync(txtPath, "\uFEFFfirst\r\nsecond\r\n\r\nthird\n", "utf8");
        execFileSync(process.execPath, [binPath, txtPath, "-o", txtOutPath], { stdio: "pipe" });
        assert.deepStrictEqual((await tbl(txtOutPath)).words, ["first", "second", "third"]);
      },
    ],
  ];

  let passed = 0;
  let failed = 0;
  try {
    for (const [name, fn] of cases) {
      try {
        await fn();
        passed++;
      } catch (e) {
        console.log("FAIL slam: " + name + ": " + e.message);
        failed++;
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  console.log(passed + " of " + (passed + failed) + " slam tests passed");
  return failed;
}

main().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
