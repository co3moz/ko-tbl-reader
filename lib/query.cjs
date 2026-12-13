"use strict";

function get(data, query) {
  if (data == null || !query) return undefined;
  if (query === ".") return data;

  const tokens = tokenize(query);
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

function evalBlock(current, expr) {
  if (!Array.isArray(current)) return undefined;

  // .{map .name}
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

function splitTopLevel(expr, delimiter) {
  const parts = [];
  let quote = null;
  let depth = 0;
  let start = 0;

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];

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
    } else if (depth === 0 && expr.slice(i, i + delimiter.length) === delimiter) {
      parts.push(expr.slice(start, i).trim());
      i += delimiter.length - 1;
      start = i + 1;
    }
  }

  parts.push(expr.slice(start).trim());
  return parts;
}

function parseCondition(expr) {
  const orParts = splitTopLevel(expr, "||");
  if (orParts.length > 1) {
    return { type: "or", conditions: orParts.map(parseCondition) };
  }

  const andParts = splitTopLevel(expr, "&&");
  if (andParts.length > 1) {
    return { type: "and", conditions: andParts.map(parseCondition) };
  }

  return parseSingleCondition(expr);
}

function parseSingleCondition(expr) {
  let quote = null;
  let depth = 0;
  const threeCharOps = ["!~="];
  const twoCharOps = [">=", "<=", "!=", "==", "~=", "!~"];
  const oneCharOps = ["=", ">", "<", "~"];

  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];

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
      if (i > 0 && /\s/.test(expr[i - 1])) {
        const rest = expr.slice(i);
        const notLikeMatch = /^not\s+like(?=\s)/i.exec(rest);
        if (notLikeMatch) {
          return {
            type: "cmp",
            subQuery: expr.slice(0, i).trim(),
            op: "not like",
            expected: parseLiteral(expr.slice(i + notLikeMatch[0].length).trim()),
          };
        }
        const likeMatch = /^like(?=\s)/i.exec(rest);
        if (likeMatch) {
          return {
            type: "cmp",
            subQuery: expr.slice(0, i).trim(),
            op: "like",
            expected: parseLiteral(expr.slice(i + likeMatch[0].length).trim()),
          };
        }
      }

      const three = expr.slice(i, i + 3);
      const two = expr.slice(i, i + 2);
      const op = threeCharOps.includes(three)
        ? three
        : twoCharOps.includes(two)
          ? two
          : oneCharOps.includes(ch)
            ? ch
            : null;

      if (op) {
        return {
          type: "cmp",
          subQuery: expr.slice(0, i).trim(),
          op,
          expected: parseLiteral(expr.slice(i + op.length).trim()),
        };
      }
    }
  }

  return null;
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
  if (cond.type === "or") {
    return cond.conditions.some((c) => matchCondition(item, c));
  }
  if (cond.type === "and") {
    return cond.conditions.every((c) => matchCondition(item, c));
  }

  const actual = get(item, cond.subQuery);
  switch (cond.op) {
    case "=":
    case "==":
      return actual === cond.expected;
    case "!=":
      return actual !== cond.expected;
    case ">":
      return actual > cond.expected;
    case "<":
      return actual < cond.expected;
    case ">=":
      return actual >= cond.expected;
    case "<=":
      return actual <= cond.expected;
    case "like":
      return matchLike(actual, cond.expected, false);
    case "not like":
      return !matchLike(actual, cond.expected, false);
    case "~":
    case "~=":
      return matchLike(actual, cond.expected, true);
    case "!~":
    case "!~=":
      return !matchLike(actual, cond.expected, true);
    default:
      return false;
  }
}

function parseLiteral(raw) {
  if (
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) ||
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2)
  ) {
    return raw.slice(1, -1);
  }
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (raw !== "" && !isNaN(Number(raw))) return Number(raw);
  return raw;
}

module.exports = get;
module.exports.get = get;
module.exports.set = set;
module.exports.tokenize = tokenize;
module.exports.splitAssignment = splitAssignment;
module.exports.parseValue = parseValue;
