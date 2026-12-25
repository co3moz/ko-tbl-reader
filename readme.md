# Knight Online TBL Reader

This simple application designed to read knight online tbl files.

![](doc/cmd.gif)

## Install

- install node.js
- optional: type in terminal `npm i ko-tbl-reader -g`

## Usage

- type in terminal `npx ko-tbl-reader Zones.tbl`

## Tips

You may create decrypted json by simply typing;

```sh
npx ko-tbl-reader -j Zones.tbl
```

With korean encoding

```sh
npx ko-tbl-reader -j -k Zones.tbl
```

## Querying

Use `-q` (`--query`) to inspect, filter, find, or map rows (or table fields like `.encryption`, `.columns`, `.detector`) from a `.tbl` or `.json` file. Queries target rows directly by default, and array indices are 0-based:

```sh
npx ko-tbl-reader Zones.tbl -q ".0.1"
npx ko-tbl-reader Zones.tbl -q ".{map .0}"
npx ko-tbl-reader Zones.tbl -q ".{.0==10}.2"
npx ko-tbl-reader Zones.tbl -q ".{filter .0>=10 && .0<=30}.{map .2}"
npx ko-tbl-reader Zones.tbl -q ".{filter .2 like '%karus%'}.{map .2}"
npx ko-tbl-reader Zones.tbl -q ".{filter .2 ~= 'elmo'}.{map .2}"
npx ko-tbl-reader Zones.tbl -q ".{filter (.0==10 || .0==20) && .2!='empty'}.{map format '[{.0}] {.2} ({.1})'}"
npx ko-tbl-reader Zones.tbl -q ".{filter (.0 + 10) == 20}.{map .2}"
npx ko-tbl-reader Zones.tbl -j -q ".{filter .0>=10 && .0<=30}.{map .2}"
npx ko-tbl-reader Zones.tbl -q ".encryption"
```

Supported syntax:
- `.` all rows
- `.0`, `.0.1` 0-based row/column access (`.key`, `.['key']`, `.["key"]` for object properties)
- `.{cond}` find first matching item in an array
- `.{filter expr}` filter array items — supports full expressions with parentheses `(...)`, arithmetic (`+`, `-`, `*`, `/`, `%`), unary (`!`, `-`), column-to-column comparisons (`(.1+.2)==.3`), comparisons (`=`, `==`, `!=`, `>`, `<`, `>=`, `<=`), `like` / `not like` / `~` / `~=` / `!~` / `!~=`, and logical (`&&`, `||`)
  - `like` / `not like`: case-insensitive SQL `LIKE` (`%` matches any characters, `_` matches one character)
  - `~` / `~=` / `!~` / `!~=`: same case-insensitive `LIKE`, and defaults to substring match when no `%`/`_` wildcard is given
- `.{map expr}` map each item in an array (supports paths, expressions like `.{map (.0 * 2)}`, and `format`)
- `format '{.0} test {.1}'` string template formatting (supports expressions inside `{...}` like `{.1 + .2}`; escape literal braces with `{{`/`}}` or `\{`/`\}`)

Add `-j` for compact JSON output and `-k` for korean (euc-kr) strings.

## Writing tbl files

Export a table to json, edit it, and build a `.tbl` from it again:

```sh
npx ko-tbl-reader -j Zones.tbl > Zones.json
# edit Zones.json
npx ko-tbl-reader Zones.json -o Zones.tbl
```

The written file uses the encryption the json was read with (its `encryption`
field). Use `-e` to pick another one: `plain`, `standard`, `standard-0418`,
`double` or `slam`. A `.tbl` input works too, which re-encrypts a table:

```sh
npx ko-tbl-reader Zones.tbl -o Zones_plain.tbl -e plain
```

### Slander / SLAM word lists (`Slander_us.tbl`, `Slander.tbl`)

Slander `.tbl` files use a separate CRC32 + `SLAM` stream-cipher word list format
(`encryption: "slam"`). They are detected automatically and work with `-j`, `-q`,
`-s`, `-o`, and `-k` (CP949 / EUC-KR for Korean `Slander.tbl`):

```sh
npx ko-tbl-reader -j Slander_us.tbl > Slander_us.json
npx ko-tbl-reader Slander_us.json -o Slander_us.tbl
npx ko-tbl-reader Slander_us.tbl -q ".{filter . ~ 'bad'}"
npx ko-tbl-reader Slander_us.tbl -s "0=replacement" -o Slander_us_new.tbl
npx ko-tbl-reader words.txt -o Slander_us.tbl
npx ko-tbl-reader -j -k Slander.tbl
```

Quick edits without json: `-s <query=value>` uses the same query syntax as `-q`
(targets rows by default, 0-based indices, find, filter, map) and writes the
file back in place, or to `-o` when given. Repeat it for more edits:

```sh
npx ko-tbl-reader Zones.tbl -s "3.3=x"
npx ko-tbl-reader Zones.tbl -s ".{.0==10}.2=Moradon" -o Zones_new.tbl
npx ko-tbl-reader Zones.tbl -s ".{filter .0>=10 && .0<=30}.{map .2}=Updated" -o Zones_new.tbl
```

Use `-k` on both sides when the strings are korean (euc-kr). `double` tables
carry 5 unknown bytes in front of the table; the json keeps them as `prefix`
so they are written back unchanged (zeros when missing).

From code:

```js
const tbl = require("ko-tbl-reader");

const table = await tbl("Zones.tbl"); // { encryption, columns, rows, ... }
const names = tbl.query(table, ".{filter .0>=10 && .0<=30}.{map .2}");
tbl.set(table, ".{.0==10}.2", "Moradon");
await tbl.writeTbl("Zones.tbl", table); // or tbl.toTbl(table) for a Buffer
```
