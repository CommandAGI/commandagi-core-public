/**
 * A CONTENT STREAM, TOKEN FOR TOKEN (ISO 32000-2 §7.8.2): parsed into operations and written back. Nothing is
 * skipped: an inline image (BI … ID … EI) keeps its bytes, a string keeps its bytes, a number keeps its text, so an
 * operation that is not changed is written as it was.
 */

export type Operand =
  | { t: "num"; v: number; raw: string }
  | { t: "name"; v: string; raw: string }
  | { t: "str"; v: Uint8Array; hex: boolean }
  | { t: "arr"; v: Operand[] }
  | { t: "dict"; v: [string, Operand][] }
  | { t: "kw"; v: string };

export interface Operation {
  op: string;
  args: Operand[];
  /** An inline image's dictionary and data (op "BI"). */
  inline?: { dict: [string, Operand][]; data: Uint8Array };
}

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

export function parseContent(bytes: Uint8Array): Operation[] {
  let i = 0;
  const ops: Operation[] = [];
  let stack: Operand[] = [];
  const skipWs = () => {
    while (i < bytes.length) {
      const c = bytes[i]!;
      if (WS.has(c)) i++;
      else if (c === 37) {
        while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i++;
      } else break;
    }
  };
  const regular = () => {
    const s = i;
    while (i < bytes.length && !WS.has(bytes[i]!) && !DELIM.has(bytes[i]!)) i++;
    return String.fromCharCode(...bytes.subarray(s, i));
  };
  const literal = (): Uint8Array => {
    i++;
    const out: number[] = [];
    let depth = 1;
    while (i < bytes.length) {
      const c = bytes[i++]!;
      if (c === 92) {
        const e = bytes[i++]!;
        if (e === 110) out.push(10);
        else if (e === 114) out.push(13);
        else if (e === 116) out.push(9);
        else if (e === 98) out.push(8);
        else if (e === 102) out.push(12);
        else if (e === 13) {
          if (bytes[i] === 10) i++;
        } else if (e === 10) {
          /* a line continuation */
        } else if (e >= 48 && e <= 55) {
          let v = e - 48;
          for (let k = 0; k < 2 && bytes[i]! >= 48 && bytes[i]! <= 55; k++) v = v * 8 + (bytes[i++]! - 48);
          out.push(v & 255);
        } else out.push(e);
      } else if (c === 40) {
        depth++;
        out.push(c);
      } else if (c === 41) {
        if (--depth === 0) break;
        out.push(c);
      } else out.push(c);
    }
    return new Uint8Array(out);
  };
  const hex = (): Uint8Array => {
    i++;
    let digits = "";
    while (i < bytes.length && bytes[i] !== 62) {
      const c = bytes[i++]!;
      if (!WS.has(c)) digits += String.fromCharCode(c);
    }
    i++;
    if (digits.length % 2) digits += "0";
    const out = new Uint8Array(digits.length / 2);
    for (let k = 0; k < out.length; k++) out[k] = parseInt(digits.slice(k * 2, k * 2 + 2), 16);
    return out;
  };
  const operand = (): Operand | null => {
    skipWs();
    if (i >= bytes.length) return null;
    const c = bytes[i]!;
    if (c === 47) {
      i++;
      const raw = regular();
      return { t: "name", v: raw.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), raw };
    }
    if (c === 40) return { t: "str", v: literal(), hex: false };
    if (c === 60 && bytes[i + 1] === 60) {
      i += 2;
      const entries: [string, Operand][] = [];
      for (;;) {
        skipWs();
        if (bytes[i] === 62 && bytes[i + 1] === 62) {
          i += 2;
          break;
        }
        if (i >= bytes.length) break;
        const key = operand();
        const value = operand();
        if (!key || key.t !== "name" || !value) throw new Error("a dictionary in the content stream is not well formed");
        entries.push([key.v, value]);
      }
      return { t: "dict", v: entries };
    }
    if (c === 60) return { t: "str", v: hex(), hex: true };
    if (c === 91) {
      i++;
      const items: Operand[] = [];
      for (;;) {
        skipWs();
        if (bytes[i] === 93) {
          i++;
          break;
        }
        if (i >= bytes.length) break;
        const o = operand();
        if (!o) break;
        items.push(o);
      }
      return { t: "arr", v: items };
    }
    if (c === 93 || c === 41 || c === 62 || c === 123 || c === 125) {
      i++;
      return { t: "kw", v: String.fromCharCode(c) };
    }
    const raw = regular();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(raw)) return { t: "num", v: Number(raw), raw };
    return { t: "kw", v: raw };
  };
  for (;;) {
    const o = operand();
    if (!o) break;
    if (o.t !== "kw" || o.v === "true" || o.v === "false" || o.v === "null") {
      stack.push(o);
      continue;
    }
    if (o.v === "BI") {
      const dict: [string, Operand][] = [];
      for (;;) {
        skipWs();
        if (bytes[i] === 73 && bytes[i + 1] === 68 && (WS.has(bytes[i + 2]!) || i + 2 >= bytes.length)) {
          i += 3;
          break;
        }
        const k = operand(), v = operand();
        if (!k || !v) throw new Error("an inline image has no data");
        if (k.t !== "name") throw new Error("an inline image's dictionary is not well formed");
        dict.push([k.v, v]);
      }
      // The data ends at EI standing alone after whitespace, followed by whitespace or the end.
      const start = i;
      let end = -1;
      for (let k = i; k + 1 < bytes.length; k++) {
        if (bytes[k] === 69 && bytes[k + 1] === 73 && WS.has(bytes[k - 1]!) && (k + 2 >= bytes.length || WS.has(bytes[k + 2]!) || DELIM.has(bytes[k + 2]!))) {
          end = k;
          break;
        }
      }
      if (end < 0) throw new Error("an inline image has no EI");
      ops.push({ op: "BI", args: [], inline: { dict, data: bytes.slice(start, Math.max(start, end - 1)) } });
      i = end + 2;
      stack = [];
      continue;
    }
    ops.push({ op: o.v, args: stack });
    stack = [];
  }
  return ops;
}

const num = (v: number) => {
  if (Number.isInteger(v)) return String(v);
  const s = v.toFixed(5).replace(/0+$/, "").replace(/\.$/, "");
  return s === "-0" ? "0" : s;
};

function writeString(b: Uint8Array, hex: boolean): string {
  if (hex) return `<${[...b].map((x) => x.toString(16).padStart(2, "0")).join("")}>`;
  let s = "(";
  for (const c of b) {
    if (c === 40 || c === 41 || c === 92) s += `\\${String.fromCharCode(c)}`;
    else if (c < 32 || c > 126) s += `\\${c.toString(8).padStart(3, "0")}`;
    else s += String.fromCharCode(c);
  }
  return `${s})`;
}

export function writeOperand(o: Operand): string {
  switch (o.t) {
    case "num":
      return o.raw || num(o.v);
    case "name":
      return `/${o.raw || o.v.replace(/[^!-~]|[#()<>[\]{}/%]/g, (c) => `#${c.charCodeAt(0).toString(16).padStart(2, "0")}`)}`;
    case "str":
      return writeString(o.v, o.hex);
    case "arr":
      return `[${o.v.map(writeOperand).join(" ")}]`;
    case "dict":
      return `<<${o.v.map(([k, v]) => `/${k} ${writeOperand(v)}`).join(" ")}>>`;
    case "kw":
      return o.v;
  }
}

/** Operations back to bytes. */
export function writeContent(ops: Operation[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const enc = new TextEncoder();
  let text = "";
  const flush = () => {
    if (text) parts.push(latin1Bytes(text));
    text = "";
  };
  for (const o of ops) {
    if (o.op === "BI" && o.inline) {
      text += `BI ${o.inline.dict.map(([k, v]) => `/${k} ${writeOperand(v)}`).join(" ")} ID `;
      flush();
      parts.push(o.inline.data);
      text += "\nEI\n";
      continue;
    }
    text += o.args.length ? `${o.args.map(writeOperand).join(" ")} ${o.op}\n` : `${o.op}\n`;
  }
  flush();
  void enc;
  const size = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Text whose chars are all below 256, as bytes. */
function latin1Bytes(s: string): Uint8Array {
  const b = new Uint8Array(s.length);
  for (let k = 0; k < s.length; k++) b[k] = s.charCodeAt(k) & 255;
  return b;
}

export const N = (v: number): Operand => ({ t: "num", v, raw: num(v) });
export const S = (v: Uint8Array, hex = false): Operand => ({ t: "str", v, hex });
export const op = (name: string, ...args: Operand[]): Operation => ({ op: name, args });
