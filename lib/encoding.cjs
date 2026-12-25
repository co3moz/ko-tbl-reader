"use strict";

let eucKRDecoder = null;
if (typeof TextDecoder === "function") {
  try {
    eucKRDecoder = new TextDecoder("euc-kr");
  } catch (e) {
    eucKRDecoder = null;
  }
}

let cp949ExtChars = null;
let eucKREncoder = null;

/**
 * Node's built-in TextDecoder("euc-kr") only maps strict KS X 1001 (2,350
 * Hangul syllables). Microsoft CP949 (UHC) fills the remaining 8,822 modern
 * Hangul syllables (U+AC00..U+D7A3) in exact code-point order into the
 * extended 2-byte slots (0x81..0xA0 x [41..5A,61..7A,81..FE] and
 * 0xA1..0xC6 x [41..5A,61..7A,81..A0], ending at 0xC6 0x52 = U+D7A3).
 */
function getCp949ExtChars() {
  if (cp949ExtChars) {
    return cp949ExtChars;
  }
  const decoder = eucKRDecoder || new TextDecoder("euc-kr");
  const ks = new Set();
  const pair = Buffer.alloc(2);
  for (let lead = 0xb0; lead <= 0xc8; lead++) {
    for (let trail = 0xa1; trail <= 0xfe; trail++) {
      pair[0] = lead;
      pair[1] = trail;
      const ch = decoder.decode(pair);
      if (ch.length === 1) {
        const cp = ch.codePointAt(0);
        if (cp >= 0xac00 && cp <= 0xd7a3) {
          ks.add(cp);
        }
      }
    }
  }
  const ext = [];
  for (let cp = 0xac00; cp <= 0xd7a3; cp++) {
    if (!ks.has(cp)) {
      ext.push(String.fromCodePoint(cp));
    }
  }
  cp949ExtChars = ext;
  return ext;
}

function cp949ExtIndex(lead, trail) {
  let ti = -1;
  if (trail >= 0x41 && trail <= 0x5a) {
    ti = trail - 0x41;
  } else if (trail >= 0x61 && trail <= 0x7a) {
    ti = 26 + (trail - 0x61);
  } else if (lead <= 0xa0 && trail >= 0x81 && trail <= 0xfe) {
    ti = 52 + (trail - 0x81);
  } else if (lead >= 0xa1 && lead <= 0xc6 && trail >= 0x81 && trail <= 0xa0) {
    ti = 52 + (trail - 0x81);
  }
  if (ti < 0) {
    return -1;
  }
  const idx = lead <= 0xa0
    ? (lead - 0x81) * 178 + ti
    : 5696 + (lead - 0xa1) * 84 + ti;
  return idx < 8822 ? idx : -1;
}

function cp949ExtBytes(idx) {
  let lead;
  let ti;
  if (idx < 5696) {
    lead = 0x81 + Math.floor(idx / 178);
    ti = idx % 178;
  } else {
    const rem = idx - 5696;
    lead = 0xa1 + Math.floor(rem / 84);
    ti = rem % 84;
  }
  let trail;
  if (ti < 26) {
    trail = 0x41 + ti;
  } else if (ti < 52) {
    trail = 0x61 + (ti - 26);
  } else {
    trail = 0x81 + (ti - 52);
  }
  return [lead, trail];
}

function hasCp949ExtPair(raw) {
  for (let i = 0; i < raw.length - 1; i++) {
    const b = raw[i];
    if (b >= 0x81 && b <= 0xc6) {
      if (cp949ExtIndex(b, raw[i + 1]) >= 0) {
        return true;
      }
      if (b >= 0xa1 && raw[i + 1] >= 0xa1 && raw[i + 1] <= 0xfe) {
        i++;
      }
    } else if (b >= 0xc7 && b <= 0xfe && raw[i + 1] >= 0xa1 && raw[i + 1] <= 0xfe) {
      i++;
    }
  }
  return false;
}

function decodeEucKR(raw) {
  if (!eucKRDecoder) {
    return raw.toString("utf8");
  }
  if (!hasCp949ExtPair(raw)) {
    return eucKRDecoder.decode(raw);
  }

  const ext = getCp949ExtChars();
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      continue;
    }
    if (i + 1 < raw.length) {
      const next = raw[i + 1];
      if (b >= 0xa1 && b <= 0xfe && next >= 0xa1 && next <= 0xfe) {
        out += eucKRDecoder.decode(raw.subarray(i, i + 2));
        i++;
        continue;
      }
      if (b >= 0x81 && b <= 0xc6) {
        const idx = cp949ExtIndex(b, next);
        if (idx >= 0) {
          out += ext[idx];
          i++;
          continue;
        }
      }
    }
    out += eucKRDecoder.decode(raw.subarray(i, i + 1));
  }
  return out;
}

function decodeUtf8(raw) {
  return raw.toString("utf8");
}

/**
 * Node has no euc-kr / cp949 encoder, so the table is built once from the
 * decoder (KS X 1001) plus the algorithmic CP949/UHC extended Hangul slots.
 */
function encodeEucKR(text) {
  if (!eucKREncoder) {
    const decoder = eucKRDecoder || new TextDecoder("euc-kr");
    eucKREncoder = new Map();
    // lone high bytes the decoder passes through (e.g. 0x92 -> U+0092)
    for (let b = 0x80; b <= 0xff; b++) {
      const ch = decoder.decode(Buffer.from([b]));
      if (ch.length === 1 && ch !== "\ufffd") {
        eucKREncoder.set(ch, [b]);
      }
    }
    const pair = Buffer.alloc(2);
    for (let lead = 0xa1; lead <= 0xfe; lead++) {
      for (let trail = 0xa1; trail <= 0xfe; trail++) {
        pair[0] = lead;
        pair[1] = trail;
        const ch = decoder.decode(pair);
        if (ch.length === 1 && ch !== "\ufffd" && !eucKREncoder.has(ch)) {
          eucKREncoder.set(ch, [lead, trail]);
        }
      }
    }
    const ext = getCp949ExtChars();
    for (let idx = 0; idx < ext.length; idx++) {
      if (!eucKREncoder.has(ext[idx])) {
        eucKREncoder.set(ext[idx], cp949ExtBytes(idx));
      }
    }
  }

  const bytes = [];
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    const encoded = eucKREncoder.get(ch);
    if (!encoded) {
      throw new Error("character " + JSON.stringify(ch) + " has no euc-kr encoding");
    }
    bytes.push(...encoded);
  }
  return Buffer.from(bytes);
}

function encodeString(value, korean) {
  if (value === null || value === undefined) {
    return Buffer.alloc(0);
  }
  if (Buffer.isBuffer(value)) {
    return value;
  }
  // JSON.stringify(Buffer) form
  if (typeof value === "object" && value.type === "Buffer" && Array.isArray(value.data)) {
    return Buffer.from(value.data);
  }
  const text = String(value);
  return korean ? encodeEucKR(text) : Buffer.from(text, "utf8");
}

module.exports = {
  decodeEucKR: decodeEucKR,
  decodeUtf8: decodeUtf8,
  encodeEucKR: encodeEucKR,
  encodeString: encodeString,
};
