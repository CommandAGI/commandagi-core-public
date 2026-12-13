/**
 * A CIRCUIT IN THE SDK'S CALL FORM: AN EDIT WRITTEN INTO THE CALLS THAT DECLARED IT (docs/formats.md § code as the source
 * of truth: the SDK's call form). `component({ ref: "R1", value: "330", footprint: fp.chip("0603"), at: [8, 10] })`
 * declares a part, which keeps the call that made it. The two circuits are compared node by node, by id, and a part's
 * reference, value and place are written into the literals of its call, through the general write-back: `at: [x, 10]`
 * takes a new y and keeps its computed x.
 *
 * A part added is a new `component` after the file's last call, as a variable named by its reference; a part removed
 * takes its call, and its pins leave the `net(…)` lists that name them (`@commandagi/document/code/call-structure`).
 *
 * What it refuses, by name and line: a value the file computes; a call that runs more than once; a field with no key of
 * its call (the board's outline, a net's pins, which the code says with `net(…)`); a new part with no footprint of the
 * SDK's to name (a source, a library part); a part removed that the code uses any other way.
 *
 * PURE: text and graphs in, text or a refusal out.
 */
import { canonical, type GraphNode, type OpGraph } from "@commandagi/document/graph";
import { CallStructure, Written } from "@commandagi/document/code/call-structure";
import { refuse, type SourceLanguage } from "@commandagi/document/code/source";
import { SourceEdits, writeBack, type WriteBack } from "@commandagi/document/code/write-back";

interface Placement {
  x?: number;
  y?: number;
  rot?: number;
  side?: string;
}
type Called = { tag: string; line: number; call?: boolean };
const calledBy = (n: GraphNode) => n.meta?.source as Called | undefined;
/** The SDK's calls that declare a circuit's nodes: a schematic's vocabulary has neither. */
const CIRCUIT_CALLS = new Set(["component", "board"]);

/** Whether the file a circuit's nodes came from declares them by calling the SDK. */
export function isCircuitOfCalls(graph: OpGraph): boolean {
  return Object.values(graph.nodes).some((n) => {
    const src = calledBy(n);
    return !!src && (!!src.call || CIRCUIT_CALLS.has(src.tag));
  });
}

const what = (n: GraphNode) => String(n.inputs.ref ?? n.label ?? n.id);

/** The place as the file writes it: `[x, y]`, unless the part is turned or on the bottom. */
const atOf = (p: Placement): unknown => (!p.rot && (p.side ?? "top") === "top" ? [p.x, p.y] : { x: p.x, y: p.y, rot: p.rot ?? 0, side: p.side ?? "top" });

/** An ideal part the SDK's chips say: the kind `footprints.chip` takes. */
const CHIPS = new Set(["R", "C", "L"]);
/** A new part's call, or why it has none. `language` says how the file calls it. */
function addPart(calls: CallStructure, n: GraphNode, py: boolean): void {
  const symbol = typeof n.inputs.symbol === "string" ? n.inputs.symbol : "";
  const kind = /^Ideal:(.+)$/.exec(symbol)?.[1];
  if (!kind || !CHIPS.has(kind)) throw refuse("callNoFootprint", { what: what(n) }, n.id);
  const footprint = new Written(`${calls.callee("footprints")}.chip("0603", ${JSON.stringify(kind)})`);
  const ref = String(n.inputs.ref);
  const placement = n.inputs.placement as Placement | undefined;
  const keys = { value: n.inputs.value, symbol, at: placement ? atOf(placement) : undefined };
  calls.add(py ? { tag: "component", args: [ref, footprint], keys, named: ref } : { tag: "component", args: [], keys: { ref, value: keys.value, footprint, symbol, at: keys.at }, named: ref });
}

/** A node's inputs with what names a removed part left out: a net loses the pins of a part that is gone. */
function withoutGone(v: unknown, gone: ReadonlySet<string>): unknown {
  if (Array.isArray(v)) return v.filter((x) => !(x && typeof x === "object" && gone.has(String((x as { node?: unknown }).node ?? "")))).map((x) => withoutGone(x, gone));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => !gone.has(String((x as { wire?: { node?: unknown } })?.wire?.node ?? ""))).map(([k, x]) => [k, withoutGone(x, gone)]));
  return v;
}

/** The edit `before` → `after` of what one file declared, written into `text`, or why it cannot be. */
export function writeBackCircuitCalls(text: string, before: OpGraph, after: OpGraph, language: SourceLanguage): WriteBack {
  return writeBack(() => {
    const map = before.meta?.sourceMap;
    const edits = new SourceEdits(text, { language, map, calls: true });
    const calls = new CallStructure(edits, { language, map, roots: ["circuit"], lists: { net: { from: 1 } }, passing: new Set() });
    const gone = new Set(Object.keys(before.nodes).filter((id) => !after.nodes[id]));
    for (const [id, was] of Object.entries(before.nodes)) {
      const now = after.nodes[id];
      const src = calledBy(was);
      if (!now) {
        if (!src) throw refuse("notAnElement", { what: what(was) }, id);
        if (src.tag !== "component") throw refuse("callRemoved", { what: what(was), tag: edits.file.label(src.tag), line: src.line }, id);
        calls.remove(edits.element(src, what(was), id), what(was), id);
        continue;
      }
      for (const port of new Set([...Object.keys(was.inputs), ...Object.keys(now.inputs)])) {
        const from = was.inputs[port], to = now.inputs[port];
        if (canonical(from ?? null) === canonical(to ?? null) || canonical(withoutGone(from ?? null, gone)) === canonical(withoutGone(to ?? null, gone))) continue;
        if (!src) throw refuse("notAnElement", { what: what(was) }, id);
        if (src.tag !== "component" || !["ref", "value", "placement"].includes(port)) throw refuse("callField", { what: what(was), name: port, tag: src.tag, line: src.line }, id);
        if (port !== "placement") {
          edits.setValue(src, what(was), port, from, to, id);
          continue;
        }
        if (to === undefined) {
          edits.setProp(src, what(was), "at", undefined, id);
          continue;
        }
        const el = edits.element(src, what(was), id);
        const written = edits.file.prop(el, "at");
        const old = (from ?? {}) as Placement, next = to as Placement;
        // An object says the keys it writes; the rest are the SDK's defaults, and a change to one is a key of its own.
        if (written?.entries) {
          const keys = new Set([...written.entries.map((e) => e.name), ...(["x", "y", "rot", "side"] as const).filter((k) => old[k] !== next[k])]);
          const pick = (p: Placement) => Object.fromEntries([...keys].map((k) => [k, p[k as keyof Placement]]));
          edits.setValue(src, what(was), "at", pick(old), pick(next), id);
        } else edits.setValue(src, what(was), "at", atOf(old), atOf(next), id);
      }
    }
    for (const [id, n] of Object.entries(after.nodes)) {
      if (before.nodes[id]) continue;
      if (!Array.isArray(n.inputs.pins) || typeof n.inputs.ref !== "string") throw refuse("callNew", { what: what(n) }, id);
      addPart(calls, n, language === "py");
    }
    calls.finish();
    return edits.text();
  });
}
