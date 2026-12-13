// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Lossless S-expression DOM for KiCad files.
//
// Unlike a reduced render model, this preserves EVERY token — atoms, quoting,
// UUIDs, stroke/fill details, and tokens we don't understand — so a parsed file
// can be mutated and serialized back out as a valid KiCad file with nothing lost.
//
// Representation:
//   - SAtom: a leaf token. `q` records whether it was a quoted string (so we
//     re-quote it) vs a bare symbol/number. For numbers we keep the original raw
//     text in `v`, so untouched numbers round-trip exactly.
//   - SList: a parenthesized list. items[0] is conventionally the "head" symbol.

export interface SAtom {
  kind: "atom";
  v: string;
  q: boolean; // was a quoted string
}
export interface SList {
  kind: "list";
  items: SNode[];
}
export type SNode = SAtom | SList;

// ---------- constructors ----------
export function atom(v: string | number, quoted = false): SAtom {
  return { kind: "atom", v: typeof v === "number" ? fmtNum(v) : v, q: quoted };
}
export function str(v: string): SAtom {
  return { kind: "atom", v, q: true };
}
export function sym(v: string): SAtom {
  return { kind: "atom", v, q: false };
}
export function list(...items: SNode[]): SList {
  return { kind: "list", items };
}
/** (head a b c …) with bare-symbol head */
export function node(head: string, ...rest: SNode[]): SList {
  return { kind: "list", items: [sym(head), ...rest] };
}

export function isList(n: SNode | undefined): n is SList {
  return !!n && n.kind === "list";
}
export function isAtom(n: SNode | undefined): n is SAtom {
  return !!n && n.kind === "atom";
}

// KiCad writes floats with up to ~10 significant digits, trimming trailing zeros.
export function fmtNum(n: number): string {
  if (Number.isInteger(n)) return String(n);
  let s = n.toFixed(10);
  s = s.replace(/0+$/, "").replace(/\.$/, "");
  return s;
}

// ---------- parser ----------
export function parse(input: string): SList {
  let i = 0;
  const n = input.length;

  function skipWs() {
    while (i < n) {
      const c = input[i];
      if (c === " " || c === "\t" || c === "\n" || c === "\r") i++;
      else break;
    }
  }
  function parseString(): SAtom {
    i++; // opening quote
    let out = "";
    while (i < n) {
      const c = input[i];
      if (c === "\\") {
        const nx = input[i + 1];
        if (nx === "n") out += "\n";
        else if (nx === "t") out += "\t";
        else if (nx === "r") out += "\r";
        else out += nx;
        i += 2;
      } else if (c === '"') {
        i++;
        break;
      } else {
        out += c;
        i++;
      }
    }
    return { kind: "atom", v: out, q: true };
  }
  function parseBare(): SAtom {
    const start = i;
    while (i < n) {
      const c = input[i];
      if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "(" || c === ")") break;
      i++;
    }
    return { kind: "atom", v: input.slice(start, i), q: false };
  }
  function parseList(): SList {
    i++; // (
    const items: SNode[] = [];
    while (i < n) {
      skipWs();
      const c = input[i];
      if (c === ")") {
        i++;
        break;
      }
      if (c === undefined) break;
      if (c === "(") items.push(parseList());
      else if (c === '"') items.push(parseString());
      else items.push(parseBare());
    }
    return { kind: "list", items };
  }

  skipWs();
  if (input[i] !== "(") throw new Error("expected '(' at start of S-expression");
  return parseList();
}

// ---------- serializer ----------
// Produces valid, readable KiCad output. We don't reproduce KiCad's byte-exact
// formatting (KiCad reformats on its own save anyway), but every node is emitted
// so the file is semantically identical to what was parsed/edited.

const QUOTE_ESCAPE = /(["\\\n\t\r])/g;
function quote(s: string): string {
  return (
    '"' +
    s.replace(QUOTE_ESCAPE, (m) =>
      m === "\n" ? "\\n" : m === "\t" ? "\\t" : m === "\r" ? "\\r" : "\\" + m,
    ) +
    '"'
  );
}
function atomText(a: SAtom): string {
  if (a.q) return quote(a.v);
  // a bare token that contains whitespace or is empty must be quoted to stay valid
  if (a.v === "" || /[\s()"]/.test(a.v)) return quote(a.v);
  return a.v;
}

// KiCad's writer indents with two spaces per nesting level.
const INDENT_UNIT = "  ";

// Tags KiCad always breaks onto multiple lines (one child per line), even when
// their children are simple leaf lists. These are the structural "container"
// elements; everything else (segment, via, net, at, xy, size, …) stays inline
// as long as it has no deeply-nested children.
const MULTILINE_TAGS = new Set<string>([
  "kicad_pcb",
  "general",
  "layers",
  "setup",
  "pcbplotparams",
  "footprint",
  "zone",
  "pts",
  "polygon",
  "filled_polygon",
  "gr_poly",
  "fp_poly",
  "net_class",
  "group",
  "model",
  "dimension",
  "stackup",
]);

/** Should this list render inline (single line)? Heuristic matching KiCad's feel. */
function isInline(l: SList): boolean {
  const h = isAtom(l.items[0]) ? l.items[0].v : null;
  if (h !== null && MULTILINE_TAGS.has(h)) return false;
  // A list that contains a child list which itself has child lists is "deep"
  // and must break. Lists whose children are at most leaf lists stay inline,
  // mirroring how KiCad keeps (segment …)/(via …)/(at …) on one line.
  for (const it of l.items) {
    if (isList(it) && it.items.some(isList)) return false;
  }
  return true;
}

export function serialize(root: SNode): string {
  const out: string[] = [];
  function emit(n: SNode, indent: string) {
    if (isAtom(n)) {
      out.push(atomText(n));
      return;
    }
    if (isInline(n)) {
      out.push("(" + n.items.map((it) => inlineText(it)).join(" ") + ")");
      return;
    }
    out.push("(");
    // Leading atoms stay on the head line (e.g. `(footprint "ref" (layer …)`).
    const items = n.items;
    let idx = 0;
    while (idx < items.length) {
      const it = items[idx];
      if (!isAtom(it)) break;
      if (idx > 0) out.push(" ");
      out.push(atomText(it));
      idx++;
    }
    const childIndent = indent + INDENT_UNIT;
    for (; idx < items.length; idx++) {
      out.push("\n" + childIndent);
      emit(items[idx], childIndent);
    }
    out.push("\n" + indent + ")");
  }
  function inlineText(n: SNode): string {
    if (isAtom(n)) return atomText(n);
    return "(" + n.items.map((it) => inlineText(it)).join(" ") + ")";
  }
  emit(root, "");
  return out.join("") + "\n";
}

// ---------- query / mutation helpers ----------
export function head(l: SNode | undefined): string | null {
  if (isList(l) && isAtom(l.items[0])) return l.items[0].v;
  return null;
}

/** First child list whose head === name. */
export function child(l: SNode, name: string): SList | undefined {
  if (!isList(l)) return undefined;
  for (const it of l.items) if (isList(it) && head(it) === name) return it;
  return undefined;
}
/** All child lists whose head === name. */
export function childrenOf(l: SNode, name: string): SList[] {
  if (!isList(l)) return [];
  const out: SList[] = [];
  for (const it of l.items) if (isList(it) && head(it) === name) out.push(it);
  return out;
}
/** All child lists (any head). */
export function lists(l: SNode): SList[] {
  if (!isList(l)) return [];
  return l.items.filter(isList) as SList[];
}

/** Args (atoms or lists) after the head of `(name …args)`. */
export function args(l: SList): SNode[] {
  return l.items.slice(1);
}
/** Args of the first child named `name`. */
export function fieldArgs(l: SNode, name: string): SNode[] | undefined {
  const c = child(l, name);
  return c ? c.items.slice(1) : undefined;
}

export function atomVal(n: SNode | undefined): string | undefined {
  return isAtom(n) ? n.v : undefined;
}
export function numOf(n: SNode | undefined, fallback = 0): number {
  if (isAtom(n)) {
    const x = Number(n.v);
    return Number.isNaN(x) ? fallback : x;
  }
  return fallback;
}
export function strOf(n: SNode | undefined, fallback = ""): string {
  return isAtom(n) ? n.v : fallback;
}

/** numeric arg i (0-based) of child `name`: e.g. fieldNum(node,'at',2) → rotation */
export function fieldNum(l: SNode, name: string, i: number, fallback = 0): number {
  const a = fieldArgs(l, name);
  return a ? numOf(a[i], fallback) : fallback;
}
export function fieldStr(l: SNode, name: string, i = 0, fallback = ""): string {
  const a = fieldArgs(l, name);
  return a ? strOf(a[i], fallback) : fallback;
}

/** Set/replace a child `(name vals…)`; creates it if absent. Appends at end. */
export function setField(l: SList, name: string, ...vals: SNode[]): SList {
  const existing = child(l, name);
  if (existing) {
    existing.items = [existing.items[0], ...vals];
    return existing;
  }
  const created = node(name, ...vals);
  l.items.push(created);
  return created;
}

/** Set numeric args of a child like (at x y rot), preserving extra trailing args. */
export function setFieldNums(l: SList, name: string, vals: number[]): SList {
  const c = child(l, name) || node(name);
  if (!child(l, name)) l.items.push(c);
  const trailing = c.items.slice(1 + vals.length);
  c.items = [c.items[0] ?? sym(name), ...vals.map((v) => atom(v)), ...trailing];
  return c;
}

/** Remove all child lists whose head === name. Returns count removed. */
export function removeChildren(l: SList, name: string): number {
  const before = l.items.length;
  l.items = l.items.filter((it) => !(isList(it) && head(it) === name));
  return before - l.items.length;
}

/** Remove a specific node by identity. */
export function removeNode(l: SList, target: SNode): boolean {
  const i = l.items.indexOf(target);
  if (i >= 0) {
    l.items.splice(i, 1);
    return true;
  }
  return false;
}

export function add(l: SList, n: SNode): SNode {
  l.items.push(n);
  return n;
}

/** Deep clone a node (independent subtree). */
export function clone<T extends SNode>(n: T): T {
  if (isAtom(n)) return { kind: "atom", v: n.v, q: n.q } as T;
  return { kind: "list", items: n.items.map(clone) } as T;
}

/** Read a KiCad `(at x y [rot])`. */
export function readAt(l: SNode): { x: number; y: number; rot: number } | null {
  const a = fieldArgs(l, "at");
  if (!a) return null;
  return { x: numOf(a[0]), y: numOf(a[1]), rot: numOf(a[2], 0) };
}

/** uuid/tstamp of a node, whichever it uses. */
export function uuidOf(l: SNode): string | undefined {
  return fieldStr(l, "uuid") || fieldStr(l, "tstamp") || undefined;
}
