"use strict";

function get(data, query) {
  if (data == null || !query) return undefined;
  const trimmed = typeof query === "string" ? query.trim() : query;
  if (!trimmed) return undefined;
  if (trimmed === ".") return data;
  if (isExpression(trimmed)) {
    return evalExpr(data, trimmed);
  }
  if (/^format\s+/.test(trimmed)) {
    return evalFormat(data, trimmed);
  }

  const tokens = tokenize(trimmed);
  let current = data;

  for (const token of tokens) {
    if (current == null) return undefined;

    if (token.type === "key") {
      if (!token.quoted && Array.isArray(current) && /^\d+$/.test(token.value)) {
        current = current[Number(token.value)];
      } else {
        current = current[token.value];
      }
    } else if (token.type === "expr") {
      current = evalBlock(current, token.value);
    }
  }

  return current;
}

function set(data, query, value) {
  if (data == null || !query) return [];

  const tokens = tokenize(query);
  if (!tokens.length) return [];

  const changes = [];
  setTokens(data, tokens, 0, value, "", changes);
  return changes;
}

function setTokens(current, tokens, index, value, pathStr, changes) {
  if (current == null || index >= tokens.length) return;

  if (Array.isArray(current)) {
    const allIndices = [];
    for (let i = 0; i < current.length; i++) allIndices.push(i);
    setArrayView(current, allIndices, tokens, index, value, pathStr, changes);
    return;
  }

  const token = tokens[index];
  if (token.type !== "key" || typeof current !== "object") return;

  const nextPath =
    pathStr + (token.quoted ? "[" + JSON.stringify(token.value) + "]" : "." + token.value);

  if (index === tokens.length - 1) {
    const before = current[token.value];
    current[token.value] = value;
    changes.push({ path: nextPath, before, after: value });
  } else {
    setTokens(current[token.value], tokens, index + 1, value, nextPath, changes);
  }
}

function applyToItem(container, origIdx, subTokens, value, pathStr, changes) {
  const itemPath = pathStr + "." + origIdx;
  if (subTokens.length === 0) {
    const before = container[origIdx];
    container[origIdx] = value;
    changes.push({ path: itemPath, before, after: value });
  } else {
    setTokens(container[origIdx], subTokens, 0, value, itemPath, changes);
  }
}

function applyAfterMap(container, indices, subQuery, subTokens, tokens, nextIndex, value, pathStr, changes) {
  if (nextIndex >= tokens.length) {
    for (const origIdx of indices) {
      applyToItem(container, origIdx, subTokens, value, pathStr, changes);
    }
    return;
  }

  const next = tokens[nextIndex];
  const nextIsLast = nextIndex === tokens.length - 1;

  if (next.type === "key") {
    if (!next.quoted && /^\d+$/.test(next.value)) {
      const pick = Number(next.value);
      if (pick < 0 || pick >= indices.length) return;
      const origIdx = indices[pick];
      if (nextIsLast) {
        applyToItem(container, origIdx, subTokens, value, pathStr, changes);
      } else {
        applyToItem(container, origIdx, subTokens.concat(tokens.slice(nextIndex + 1)), value, pathStr, changes);
      }
    }
    return;
  }

  if (next.type === "expr") {
    const expr = next.value;

    if (/^filter\s+/.test(expr)) {
      const cond = parseCondition(expr.replace(/^filter\s+/, "").trim());
      if (!cond) return;
      const filtered = indices.filter((origIdx) =>
        matchCondition(get(container[origIdx], subQuery), cond)
      );
      applyAfterMap(container, filtered, subQuery, subTokens, tokens, nextIndex + 1, value, pathStr, changes);
      return;
    }

    if (/^map\s+/.test(expr)) {
      const sub2 = expr.replace(/^map\s+/, "").trim();
      const sub2Tokens = sub2 === "." ? [] : tokenize(sub2);
      const nextSubQuery =
        sub2 === "." ? subQuery : subQuery === "." ? sub2 : subQuery + "." + sub2.replace(/^\./, "");
      applyAfterMap(
        container,
        indices,
        nextSubQuery,
        subTokens.concat(sub2Tokens),
        tokens,
        nextIndex + 1,
        value,
        pathStr,
        changes
      );
      return;
    }

    const cond = parseCondition(expr);
    if (!cond) return;
    const foundIdx = indices.find((origIdx) =>
      matchCondition(get(container[origIdx], subQuery), cond)
    );
    if (foundIdx === undefined) return;

    if (nextIsLast) {
      applyToItem(container, foundIdx, subTokens, value, pathStr, changes);
    } else {
      applyToItem(container, foundIdx, subTokens.concat(tokens.slice(nextIndex + 1)), value, pathStr, changes);
    }
  }
}

function setArrayView(container, indices, tokens, index, value, pathStr, changes) {
  if (index >= tokens.length) return;

  const token = tokens[index];
  const isLast = index === tokens.length - 1;

  if (token.type === "key") {
    if (!token.quoted && /^\d+$/.test(token.value)) {
      const pick = Number(token.value);
      if (pick < 0 || pick >= indices.length) return;
      const origIdx = indices[pick];
      const nextPath = pathStr + "." + origIdx;

      if (isLast) {
        const before = container[origIdx];
        container[origIdx] = value;
        changes.push({ path: nextPath, before, after: value });
      } else {
        setTokens(container[origIdx], tokens, index + 1, value, nextPath, changes);
      }
    }
    return;
  }

  if (token.type === "expr") {
    const expr = token.value;

    // .{map .name}
    if (/^map\s+/.test(expr)) {
      const subQuery = expr.replace(/^map\s+/, "").trim();
      const subTokens = subQuery === "." ? [] : tokenize(subQuery);
      applyAfterMap(container, indices, subQuery, subTokens, tokens, index + 1, value, pathStr, changes);
      return;
    }

    // .{filter .age>=18 && .active==true}
    if (/^filter\s+/.test(expr)) {
      const cond = parseCondition(expr.replace(/^filter\s+/, "").trim());
      if (!cond) return;
      const nextIndices = indices.filter((origIdx) => matchCondition(container[origIdx], cond));

      if (isLast) {
        for (const origIdx of nextIndices) {
          const itemPath = pathStr + "." + origIdx;
          const before = container[origIdx];
          container[origIdx] = value;
          changes.push({ path: itemPath, before, after: value });
        }
      } else {
        setArrayView(container, nextIndices, tokens, index + 1, value, pathStr, changes);
      }
      return;
    }

    // Varsayılan: find -> .{.=="test"} veya .{.age>20}
    const cond = parseCondition(expr);
    if (!cond) return;
    const foundIdx = indices.find((origIdx) => matchCondition(container[origIdx], cond));
    if (foundIdx === undefined) return;

    const itemPath = pathStr + "." + foundIdx;
    if (isLast) {
      const before = container[foundIdx];
      container[foundIdx] = value;
      changes.push({ path: itemPath, before, after: value });
    } else {
      setTokens(container[foundIdx], tokens, index + 1, value, itemPath, changes);
    }
  }
}

function splitAssignment(expression) {
  let quote = null;
  let depth = 0;

  for (let i = 0; i < expression.length; i++) {
    const ch = expression[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "[" || ch === "{") {
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
    } else if (depth === 0 && ch === "=") {
      return [expression.slice(0, i).trim(), expression.slice(i + 1)];
    }
  }

  return null;
}

function parseValue(raw) {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    try {
      return JSON.parse(trimmed);
    } catch (e) {
      return raw;
    }
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (trimmed !== "" && !isNaN(Number(trimmed))) return Number(trimmed);
  return raw;
}

function tokenize(query) {
  const tokens = [];
  let i = 0;

  while (i < query.length) {
    if (query[i] === ".") {
      i++;
      continue;
    }

    // .['test'] veya .["test"]
    if (query[i] === "[") {
      i++;
      let quote = null;
      const start = i;

      while (i < query.length) {
        const ch = query[i];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"') {
          quote = ch;
        } else if (ch === "]") {
          break;
        }
        i++;
      }

      const raw = query.slice(start, i).trim();
      const isQuoted =
        (raw.startsWith("'") && raw.endsWith("'")) ||
        (raw.startsWith('"') && raw.endsWith('"'));

      tokens.push({
        type: "key",
        value: isQuoted ? raw.slice(1, -1) : raw,
        quoted: isQuoted,
      });
      i++;
    }
    // .{...} blokları (find, filter, map)
    else if (query[i] === "{") {
      let depth = 0;
      let quote = null;
      const start = i + 1;

      while (i < query.length) {
        const ch = query[i];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === "'" || ch === '"') {
          quote = ch;
        } else if (ch === "{") {
          depth++;
        } else if (ch === "}") {
          depth--;
          if (depth === 0) break;
        }
        i++;
      }

      tokens.push({ type: "expr", value: query.slice(start, i).trim() });
      i++;
    }
    // .test veya .1
    else {
      const start = i;
      while (i < query.length && !".[{".includes(query[i])) i++;
      tokens.push({ type: "key", value: query.slice(start, i), quoted: false });
    }
  }

  return tokens;
}

function evalFormat(current, expr) {
  const raw = expr.replace(/^format\s+/, "").trim();
  const template =
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) ||
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2)
      ? raw.slice(1, -1)
      : raw;

  return formatTemplate(current, template);
}

function formatTemplate(data, template) {
  let out = "";
  let i = 0;

  while (i < template.length) {
    const ch = template[i];

    if (ch === "\\" && i + 1 < template.length && (template[i + 1] === "{" || template[i + 1] === "}")) {
      out += template[i + 1];
      i += 2;
      continue;
    }
    if ((ch === "{" || ch === "}") && template[i + 1] === ch) {
      out += ch;
      i += 2;
      continue;
    }

    if (ch === "{") {
      let depth = 0;
      let quote = null;
      const start = i + 1;

      while (i < template.length) {
        const c = template[i];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === "'" || c === '"') {
          quote = c;
        } else if (c === "{") {
          depth++;
        } else if (c === "}") {
          depth--;
          if (depth === 0) break;
        }
        i++;
      }

      if (depth !== 0) {
        out += template.slice(start - 1);
        break;
      }

      const subQuery = template.slice(start, i).trim();
      const val = get(data, subQuery);
      if (val !== undefined && val !== null) {
        out += typeof val === "object" ? JSON.stringify(val) : String(val);
      }
      i++;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

function evalBlock(current, expr) {
  // .{format '{.0} test {.1}'}
  if (/^format\s+/.test(expr)) {
    return evalFormat(current, expr);
  }

  if (!Array.isArray(current)) return undefined;

  // .{map .name} veya .{map format '{.0} test {.1}'}
  if (/^map\s+/.test(expr)) {
    const subQuery = expr.replace(/^map\s+/, "").trim();
    return current.map((item) => get(item, subQuery));
  }

  // .{filter .age>=18 && .active==true}
  if (/^filter\s+/.test(expr)) {
    const cond = parseCondition(expr.replace(/^filter\s+/, "").trim());
    if (!cond) return undefined;
    return current.filter((item) => matchCondition(item, cond));
  }

  // Varsayılan: find -> .{.=="test"} veya .{.age>20}
  const cond = parseCondition(expr);
  if (!cond) return undefined;
  return current.find((item) => matchCondition(item, cond));
}

function isExpression(str) {
  if (typeof str !== "string") return false;
  const s = str.trim();
  if (!s) return false;
  if (s[0] === "(" || s[0] === "!") return true;

  let quote = null;
  let depth = 0;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === "[" || ch === "{") {
      depth++;
    } else if (ch === "]" || ch === "}") {
      depth--;
    } else if (depth === 0) {
      if ("+*/%=<>~&|!".includes(ch)) return true;
      if (ch === "-") {
        const prev = i > 0 ? s[i - 1] : "";
        const next = i + 1 < s.length ? s[i + 1] : "";
        if (!(/[A-Za-z_]/.test(prev) && /[A-Za-z_]/.test(next))) {
          return true;
        }
      }
      if (i > 0 && /\s/.test(s[i - 1])) {
        const rest = s.slice(i);
        if (/^(?:not\s+like|like)(?=\s)/i.test(rest)) return true;
      }
    }
  }

  return false;
}

function readPathToken(input, start) {
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === ".") {
      i++;
      if (i < input.length && (input[i] === "[" || input[i] === "{")) {
        continue;
      }
      while (i < input.length && /[A-Za-z0-9_$]/.test(input[i])) i++;
    } else if (ch === "[") {
      i++;
      let quote = null;
      while (i < input.length) {
        const c = input[i];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === "'" || c === '"') {
          quote = c;
        } else if (c === "]") {
          i++;
          break;
        }
        i++;
      }
    } else if (ch === "{") {
      let depth = 0;
      let quote = null;
      while (i < input.length) {
        const c = input[i];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === "'" || c === '"') {
          quote = c;
        } else if (c === "{") {
          depth++;
        } else if (c === "}") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        i++;
      }
    } else {
      break;
    }
  }
  return i;
}

function lexExpr(input) {
  const tokens = [];
  let i = 0;
  const threeCharOps = ["!~="];
  const twoCharOps = ["||", "&&", ">=", "<=", "!=", "==", "~=", "!~"];
  const oneCharOps = ["=", ">", "<", "~", "+", "-", "*", "/", "%", "!"];

  while (i < input.length) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }

    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = ++i;
      while (i < input.length && input[i] !== quote) i++;
      if (i >= input.length) return null;
      tokens.push({ type: "lit", value: input.slice(start, i) });
      i++;
      continue;
    }

    if (ch === ".") {
      const end = readPathToken(input, i);
      tokens.push({ type: "path", value: input.slice(i, end) });
      i = end;
      continue;
    }

    const three = input.slice(i, i + 3);
    if (threeCharOps.includes(three)) {
      tokens.push({ type: "op", value: three });
      i += 3;
      continue;
    }

    const two = input.slice(i, i + 2);
    if (twoCharOps.includes(two)) {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }

    if (oneCharOps.includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }

    const rest = input.slice(i);

    const formatMatch = /^format\s+(?=['"])/i.exec(rest);
    if (formatMatch) {
      let j = i + formatMatch[0].length;
      const quote = input[j++];
      while (j < input.length && input[j] !== quote) j++;
      if (j >= input.length) return null;
      tokens.push({ type: "format", value: input.slice(i, j + 1) });
      i = j + 1;
      continue;
    }

    const notLikeMatch = /^not\s+like(?=\s|['"(.])/i.exec(rest);
    if (notLikeMatch) {
      tokens.push({ type: "op", value: "not like" });
      i += notLikeMatch[0].length;
      continue;
    }

    const likeMatch = /^like(?=\s|['"(.])/i.exec(rest);
    if (likeMatch) {
      tokens.push({ type: "op", value: "like" });
      i += likeMatch[0].length;
      continue;
    }

    const numMatch = /^\d+(?:\.\d+)?(?![A-Za-z_])/.exec(rest);
    if (numMatch) {
      tokens.push({ type: "lit", value: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }

    // Bareword literal (true, false, null, or unquoted string like alice)
    const start = i;
    while (i < input.length && !/[\s()+\-*/%=<>!&|~]/.test(input[i])) i++;
    if (i === start) return null;
    const word = input.slice(start, i);
    if (word === "true") {
      tokens.push({ type: "lit", value: true });
    } else if (word === "false") {
      tokens.push({ type: "lit", value: false });
    } else if (word === "null") {
      tokens.push({ type: "lit", value: null });
    } else {
      tokens.push({ type: "lit", value: word });
    }
  }

  return tokens;
}

const CMP_OPS = ["==", "=", "!=", ">=", "<=", ">", "<", "like", "not like", "~=", "~", "!~=", "!~"];

function parseExpr(expr) {
  if (typeof expr !== "string" || !expr.trim()) return null;
  const tokens = lexExpr(expr);
  if (!tokens || !tokens.length) return null;

  const state = { tokens, pos: 0 };
  const ast = parseOr(state);
  if (!ast || state.pos !== tokens.length) return null;
  return ast;
}

function peek(state) {
  return state.tokens[state.pos];
}

function consume(state) {
  return state.tokens[state.pos++];
}

function parseOr(state) {
  let left = parseAnd(state);
  if (!left) return null;
  while (peek(state) && peek(state).type === "op" && peek(state).value === "||") {
    consume(state);
    const right = parseAnd(state);
    if (!right) return null;
    left = { type: "bin", op: "||", left, right };
  }
  return left;
}

function parseAnd(state) {
  let left = parseCmp(state);
  if (!left) return null;
  while (peek(state) && peek(state).type === "op" && peek(state).value === "&&") {
    consume(state);
    const right = parseCmp(state);
    if (!right) return null;
    left = { type: "bin", op: "&&", left, right };
  }
  return left;
}

function parseCmp(state) {
  let left = parseAdd(state);
  if (!left) return null;
  while (peek(state) && peek(state).type === "op" && CMP_OPS.includes(peek(state).value)) {
    const op = consume(state).value;
    const right = parseAdd(state);
    if (!right) return null;
    left = { type: "bin", op, left, right };
  }
  return left;
}

function parseAdd(state) {
  let left = parseMul(state);
  if (!left) return null;
  while (peek(state) && peek(state).type === "op" && (peek(state).value === "+" || peek(state).value === "-")) {
    const op = consume(state).value;
    const right = parseMul(state);
    if (!right) return null;
    left = { type: "bin", op, left, right };
  }
  return left;
}

function parseMul(state) {
  let left = parseUnary(state);
  if (!left) return null;
  while (
    peek(state) &&
    peek(state).type === "op" &&
    (peek(state).value === "*" || peek(state).value === "/" || peek(state).value === "%")
  ) {
    const op = consume(state).value;
    const right = parseUnary(state);
    if (!right) return null;
    left = { type: "bin", op, left, right };
  }
  return left;
}

function parseUnary(state) {
  const tok = peek(state);
  if (tok && tok.type === "op" && (tok.value === "!" || tok.value === "-" || tok.value === "+")) {
    const op = consume(state).value;
    const arg = parseUnary(state);
    if (!arg) return null;
    return { type: "unary", op, arg };
  }
  return parsePrimary(state);
}

function parsePrimary(state) {
  const tok = peek(state);
  if (!tok) return null;

  if (tok.type === "lparen") {
    consume(state);
    const inner = parseOr(state);
    if (!inner || !peek(state) || peek(state).type !== "rparen") return null;
    consume(state);
    return inner;
  }

  if (tok.type === "lit" || tok.type === "path" || tok.type === "format") {
    return consume(state);
  }

  return null;
}

function evalAst(item, node) {
  if (!node) return undefined;

  if (node.type === "lit") return node.value;
  if (node.type === "path") return get(item, node.value);
  if (node.type === "format") return evalFormat(item, node.value);

  if (node.type === "unary") {
    const val = evalAst(item, node.arg);
    if (node.op === "!") return !val;
    if (node.op === "-") return -val;
    if (node.op === "+") return +val;
    return undefined;
  }

  if (node.type === "bin") {
    if (node.op === "||") return evalAst(item, node.left) || evalAst(item, node.right);
    if (node.op === "&&") return evalAst(item, node.left) && evalAst(item, node.right);

    const left = evalAst(item, node.left);
    const right = evalAst(item, node.right);

    switch (node.op) {
      case "+":
        return left + right;
      case "-":
        return left - right;
      case "*":
        return left * right;
      case "/":
        return left / right;
      case "%":
        return left % right;
      case "=":
      case "==":
        return left === right;
      case "!=":
        return left !== right;
      case ">":
        return left > right;
      case "<":
        return left < right;
      case ">=":
        return left >= right;
      case "<=":
        return left <= right;
      case "like":
        return matchLike(left, right, false);
      case "not like":
        return !matchLike(left, right, false);
      case "~":
      case "~=":
        return matchLike(left, right, true);
      case "!~":
      case "!~=":
        return !matchLike(left, right, true);
      default:
        return undefined;
    }
  }

  return undefined;
}

function evalExpr(item, expr) {
  const ast = parseExpr(expr);
  if (!ast) return undefined;
  return evalAst(item, ast);
}

function parseCondition(expr) {
  return parseExpr(expr);
}

function likeToRegExp(pattern) {
  let regex = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length && (pattern[i + 1] === "%" || pattern[i + 1] === "_")) {
      regex += pattern[++i];
    } else if (ch === "%") {
      regex += "[\\s\\S]*";
    } else if (ch === "_") {
      regex += "[\\s\\S]";
    } else {
      regex += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  regex += "$";
  return new RegExp(regex, "i");
}

function matchLike(actual, expected, defaultContains) {
  if (actual == null || expected == null) return false;
  const text = String(actual);
  const pattern = String(expected);
  if (defaultContains && !pattern.includes("%") && !pattern.includes("_")) {
    return text.toLowerCase().includes(pattern.toLowerCase());
  }
  return likeToRegExp(pattern).test(text);
}

function matchCondition(item, cond) {
  if (!cond) return false;
  return Boolean(evalAst(item, cond));
}

module.exports = get;
module.exports.get = get;
module.exports.set = set;
module.exports.tokenize = tokenize;
module.exports.splitAssignment = splitAssignment;
module.exports.parseValue = parseValue;
