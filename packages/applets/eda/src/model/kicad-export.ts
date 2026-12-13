// THE NATIVE CIRCUIT GRAPH → KICAD. The other half of interop.
//
// Interop is the whole reason to support KiCad at all, so the export is not an afterthought: everything
// the importer modelled is re-emitted natively, and everything it carried verbatim is written back out
// exactly as it came in. `importKicad(exportKicadPcb(graph))` reproduces the graph — that round trip is
// the test that keeps the two files honest about each other.
//
// WHAT IT REFUSES. A native document can hold a part that has not been placed yet — that is a real state
// and the graph is allowed to be in it. A `.kicad_pcb` cannot: a footprint has coordinates or it is not a
// footprint. So an export with an unplaced part THROWS, naming it. There is no invented origin, no
// dropped part, and no half-written file — the throw happens before any text exists.
//
// PURE: graph in, text out. No DOM, no IO.

import { assertBoardArtworkNormalized, boardArtworkForms } from "./board-graphics";
import { mirroredOnBack, turnFootprintTexts, ZONE_FILL_DEFAULTS, zoneFillForms } from "../lib/model/kicad-forms";
import { mirroredFootprint } from "../lib/model/board-view";
import { routeLegs } from "@commandagi/2d-core/geometry/route";
import {
  atom,
  child,
  isList,
  head,
  node,
  serialize,
  setField,
  str,
  sym,
  type SList,
  type SNode,
} from "../lib/core/sexpr";
import { type OpGraph } from "@commandagi/document/graph";
import {
  boardParams,
  conductorMountKind,
  conductorNets,
  kicadReference,
  netCodes,
  readConductors,
  readParts,
  readNets,
  sourceOf,
  stackOf,
  type EdaConductor,
  type EdaPad,
  type EdaPin,
  type EdaPartParams,
} from "./circuit";
import type { LayerStack } from "./layer-stack";

import { wiresInto, literals } from "@commandagi/document/graph";
/** Deep clone a carried s-expression form, so an export never hands out the document's own nodes. */
function cloneForm(n: SNode): SNode {
  if (!isList(n)) return { kind: "atom", v: n.v, q: n.q };
  return { kind: "list", items: n.items.map(cloneForm) };
}

function num(v: number): SNode {
  return atom(v);
}

function atNode(x: number, y: number, rot?: number): SList {
  return rot ? node("at", num(x), num(y), num(rot)) : node("at", num(x), num(y));
}

function layersNode(names: readonly string[]): SList {
  return node("layers", ...names.map((l) => str(l)));
}

// ── Properties a part states, written back into the carried forms ────────────────────────────────────

/**
 * Set a footprint `property` / `fp_text` to a new value IN PLACE, in the carried forms.
 *
 * The reference and the value are the two things a part states that the author can also change in the
 * node graph, and both live in forms this package deliberately does not model (they carry a position, a
 * rotation and font effects that only KiCad's own placement rules understand). Re-emitting a fresh
 * property would move the text; rewriting the one atom inside the form it already had leaves everything
 * else exactly where the author put it.
 */
function writeProperty(forms: SList[], keys: readonly string[], value: string): boolean {
  for (const form of forms) {
    const tag = head(form);
    if (tag !== "property" && tag !== "fp_text") continue;
    const kind = form.items[1];
    if (!kind || kind.kind !== "atom" || !keys.includes(kind.v)) continue;
    form.items[2] = str(value);
    return true;
  }
  return false;
}

// ── Pads ─────────────────────────────────────────────────────────────────────────────────────────────

function padForm(pin: EdaPin, pad: EdaPad, netCode: number, netName: string): SList {
  const items: SNode[] = [
    sym("pad"),
    str(pin.number),
    sym(pad.type),
    sym(pad.shape),
    atNode(pad.at.x, pad.at.y, pad.at.rot),
    node("size", num(pad.size.w), num(pad.size.h)),
  ];
  if (pad.drill) {
    items.push(
      pad.drill.oval
        ? node("drill", sym("oval"), num(pad.drill.w), num(pad.drill.h))
        : node("drill", num(pad.drill.w)),
    );
  }
  items.push(layersNode(pad.layers));
  if (pad.roundrectRatio !== undefined)
    items.push(node("roundrect_rratio", num(pad.roundrectRatio)));
  if (netName) items.push(node("net", num(netCode), str(netName)));
  for (const form of pad.foreign ?? []) items.push(cloneForm(form) as SList);
  return { kind: "list", items };
}

// ── Copper ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * ONE CONDUCTOR, BACK AS THE KiCad FORM IT IS.
 *
 * This is where the s-expression knowledge lives now, and it is the only place entitled to it. The
 * document holds a run, an arc, a barrel and a pour; a `.kicad_pcb` holds `segment`, `arc`, `via` and
 * `zone`, and the mapping between them is interop rather than architecture.
 *
 * THE NET IS WRITTEN ON EVERY FORM, from the `copper` binding rather than from where the object was
 * stored. A renamed net has to reach its copper or the board comes back out claiming the old name —
 * and a zone in particular carries the name TWICE (`net` and `net_name`), so both are rewritten.
 */
function conductorForms(
  conductor: EdaConductor,
  netCode: number,
  netName: string,
  copper: readonly string[] = [],
): SList[] {
  const uuidForm = conductor.uuid ? [node("uuid", str(conductor.uuid))] : [];
  // What the copper carried: a bare word (`locked`) goes after the head, where KiCad writes it; a form after the fields.
  const carried = conductor.kind === "pour" ? [] : (conductor.foreign ?? []);
  const words = () => carried.filter((f) => !isList(f)).map(cloneForm);
  const forms = () => carried.filter(isList).map(cloneForm);
  switch (conductor.kind) {
    case "run": {
      // A RUN IS A POLYLINE AND A `segment` IS ONE LEG, so a run of n points is n-1 segments. A
      // two-point run — which is what an import produces from a segment — is exactly one, which is
      // what makes the round trip an identity rather than an approximation of one.
      const out: SList[] = [];
      const segmentUuids = conductor.segmentUuids;
      if (
        segmentUuids &&
        (segmentUuids.length !== conductor.points.length - 1 ||
          segmentUuids.some((id) => typeof id !== "string" || !id) ||
          new Set(segmentUuids).size !== segmentUuids.length)
      )
        throw new Error("A native run's exchange segment identities must uniquely name every leg.");
      // KiCad has no routing rule, so each leg is written as its copper: `routeLegs` under the run's rule, the
      // shape the views draw and DRC checks. A leg its rule allows is one segment; a leg the rule bends is one
      // segment per piece, and the `.pcb.tsx` keeps the stored points and `rule`.
      const legs = routeLegs(conductor.points, { rule: conductor.rule });
      legs.forEach((leg, i) => {
        for (let k = 0; k + 1 < leg.length; k++) {
          const a = leg[k]!;
          const b = leg[k + 1]!;
          out.push(
            node(
              "segment",
              ...words(),
              node("start", num(a.x), num(a.y)),
              node("end", num(b.x), num(b.y)),
              node("width", num(conductor.widthMm)),
              node("layer", str(conductor.layer)),
              ...forms(),
              node("net", num(netCode)),
              // A native bound route retains one exact exchange identity per leg so a text edit can
              // preserve the polyline and contacts; it is the leg's first piece's. Ordinary imported
              // single-leg UUIDs are unchanged. A corner's further pieces have none (KiCad gives them one).
              ...(k > 0
                ? []
                : segmentUuids
                  ? [node("uuid", str(segmentUuids[i]!))]
                  : conductor.points.length === 2
                    ? uuidForm
                    : []),
            ),
          );
        }
      });
      return out;
    }
    case "arc": {
      const [start, mid, end] = conductor.points;
      return [
        node(
          "arc",
          ...words(),
          node("start", num(start.x), num(start.y)),
          node("mid", num(mid.x), num(mid.y)),
          node("end", num(end.x), num(end.y)),
          node("width", num(conductor.widthMm)),
          node("layer", str(conductor.layer)),
          ...forms(),
          node("net", num(netCode)),
          ...uuidForm,
        ),
      ];
    }
    case "via": {
      // A `.kicad_pcb` via names TWO layers, where it starts and where it ends (KiCad's parser stops at the
      // third: "Expecting ')'"), never every copper layer it crosses; what lies between is implied. The
      // native barrel lists the layers it touches, so its ends are the first and the last. A through via
      // says nothing more; a blind or buried one says which, as KiCad does (`(via blind …)`). A microvia says
      // `micro`, which its layers cannot: a blind via can name the same two.
      const at = conductor.points[0];
      const ends = [conductor.layers[0]!, conductor.layers[conductor.layers.length - 1]!];
      const outer = copper.length >= 2 ? [copper[0]!, copper[copper.length - 1]!] : null;
      const touchesOuter = outer ? ends.filter((l) => outer.includes(l)).length : 2;
      const kind = conductor.micro
        ? [sym("micro")]
        : !outer || (touchesOuter === 2 && ends[0] !== ends[1])
          ? []
          : touchesOuter === 1
            ? [sym("blind")]
            : [sym("buried")];
      return [
        node(
          "via",
          ...kind,
          ...words(),
          node("at", num(at.x), num(at.y)),
          node("size", num(conductor.padDiameterMm)),
          node("drill", num(conductor.drillMm)),
          layersNode(ends),
          ...forms(),
          node("net", num(netCode)),
          ...uuidForm,
        ),
      ];
    }
    case "pour": {
      const items: SNode[] = [
        sym("zone"),
        node("net", num(netCode)),
        node("net_name", str(netName)),
        // A single-layer zone is `(layer …)` and a multi-layer one is `(layers …)`. KiCad accepts the
        // plural form for one layer, but pcbnew writes the singular and a diff against the original
        // file is part of what "round-trips" means here.
        conductor.layers.length === 1
          ? node("layer", str(conductor.layers[0]!))
          : layersNode(conductor.layers),
        ...uuidForm,
      ];
      if (conductor.points.length >= 3) {
        items.push(
          node(
            "polygon",
            node("pts", ...conductor.points.map((p) => node("xy", num(p.x), num(p.y)))),
          ),
        );
      }
      // Each fill setting the pour leaves out is written at the filler's default, so KiCad fills it as the SDK does.
      for (const form of zoneFillForms(conductor.foreign, ZONE_FILL_DEFAULTS)) items.push(cloneForm(form) as SList);
      return [{ kind: "list", items }];
    }
  }
}

/** Every conductor on the board, each carrying the net its binding names. */
function copperForms(graph: OpGraph, codeOf: ReadonlyMap<string, number>): SList[] {
  const netOf = conductorNets(graph);
  const copper = (stackOf(graph)?.layers ?? []).filter((l) => l.role === "conductor").map((l) => l.name);
  const out: SList[] = [];
  for (const conductor of readConductors(graph)) {
    const name = netOf.get(conductor.node.id) ?? "";
    out.push(...conductorForms(conductor.params, name ? (codeOf.get(name) ?? 0) : 0, name, copper));
  }
  return out;
}

// ── The cross-section ────────────────────────────────────────────────────────────────────────────────

/** KiCad's own words for the stack roles this package names. */
const STACKUP_TYPE: Record<string, string> = {
  conductor: "copper",
  dielectric: "core",
  mask: "Solder Mask",
  silkscreen: "Silk Screen",
  paste: "Solder Paste",
  finish: "Top Solder Mask",
  substrate: "core",
  implant: "core",
  poly: "copper",
  via: "copper",
};

/**
 * The `(stackup …)` a cross-section becomes.
 *
 * Only what the stack STATES is written. A layer with no thickness emits no `(thickness …)`, a material
 * with no Dk emits no `(epsilon_r …)`. The board comes back out saying exactly as much as the document
 * knows, which is the point of `./layer-stack` being a shape with no values.
 */
function stackupForm(stack: LayerStack): SList {
  const items: SNode[] = [sym("stackup")];
  for (const layer of stack.layers) {
    const l: SNode[] = [
      sym("layer"),
      str(layer.name),
      node("type", str(STACKUP_TYPE[layer.role] ?? layer.role)),
    ];
    if (layer.thickness !== undefined) l.push(node("thickness", num(layer.thickness)));
    if (layer.material?.name) l.push(node("material", str(layer.material.name)));
    if (layer.material?.dk !== undefined) l.push(node("epsilon_r", num(layer.material.dk)));
    if (layer.material?.df !== undefined) l.push(node("loss_tangent", num(layer.material.df)));
    items.push({ kind: "list", items: l });
  }
  return { kind: "list", items };
}

// ── The board ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Emit the document's board as `.kicad_pcb` text.
 *
 * Returns null when the document has no board — a schematic-only circuit is a real document and a board
 * for it would have to be invented. Throws when a part cannot be placed (see the header).
 *
 * `openPins` says which pins the schematic beside the board flags as no-connect, so each pad is on the net KiCad gives
 * that pin (`unconnected-(…)`) and KiCad's parity check agrees: `"marked"` (the default) the pins a part marks
 * `noConnect`; `"every"` every pin on no net or alone on the net a tool names for it, as the net-label exchange sheet
 * flags them (`lib/layout/kicad.ts` `netLabelSchematic`, whose pins are named by their numbers).
 */
export function exportKicadPcb(graph: OpGraph, { openPins = "marked" }: { openPins?: "marked" | "every" } = {}): string | null {
  assertBoardArtworkNormalized(graph);
  const board = boardParams(graph);
  if (!board) return null;
  refuseUnexpressibleMounts(graph);

  const parts = readParts(graph).filter(part => !part.params.powerSymbol);
  const nets = readNets(graph).filter((n) => n.name !== "");

  // Net codes: `netCodes` is the ONE rule — the codes the document carries, plus a minted one for any
  // net the node graph created. The board projection reads the same function, so the code a pad is
  // written under here and the code a tool reads it under there cannot diverge.
  const codeOf = netCodes(graph);

  // Which net each part pin sits on — read off the bindings, which are the only account of connectivity.
  const netOfPin = new Map<string, string>();
  const partNodeIds = new Map<string, string>();
  for (const part of parts) partNodeIds.set(part.node.id, part.params.ref);
  for (const net of nets) {
    for (const binding of wiresInto(net.node, "pins")) {
      const ref = partNodeIds.get(binding.node);
      if (!ref) continue;
      netOfPin.set(`${ref}\u0000${binding.port}`, net.name);
    }
  }

  const items: SNode[] = [sym("kicad_pcb")];
  items.push(node("version", num(board.version ?? KICAD_PCB_VERSION)));
  items.push(node("generator", str(board.generator ?? "commandagi")));
  if (board.thicknessMm !== undefined)
    items.push(node("general", node("thickness", num(board.thicknessMm))));

  const layerItems: SNode[] = [sym("layers")];
  // KiCad plots only the layers a board declares: a board with the editor's short table (copper, silkscreen, edge)
  // gets the rest of KiCad's technical layers, so its mask, paste, courtyard and fabrication layers plot.
  // Only a board of our own (no KiCad file version): a board read from a KiCad file keeps the table KiCad wrote (and
  // a later KiCad numbers its layers anew; these ordinals are KiCad 8's, the version this writes).
  const declared = new Set(board.layers.map((l) => l.name)), ordinals = new Set(board.layers.map((l) => l.ordinal));
  const ours = board.version === undefined;
  const added = ours ? TECHNICAL_LAYERS.filter((l) => !declared.has(l.name) && !ordinals.has(l.ordinal)) : [];
  // The copper layers stay in their stack order (KiCad refuses another); the technical layers follow by ordinal.
  const copperLayer = (l: { name: string }) => l.name.endsWith(".Cu");
  const layers = added.length
    ? [...board.layers.filter(copperLayer), ...[...board.layers.filter((l) => !copperLayer(l)), ...added].sort((a, b) => a.ordinal - b.ordinal)]
    : board.layers;
  for (const l of layers) {
    layerItems.push({
      kind: "list",
      items: [
        num(l.ordinal),
        str(l.name),
        sym(l.type),
        ...(l.userName !== undefined ? [str(l.userName)] : []),
      ],
    });
  }
  items.push({ kind: "list", items: layerItems });

  // The cross-section rides where KiCad keeps it: inside `(setup …)`, which is otherwise carried verbatim.
  const stack = stackOf(graph);
  const foreign = (board.foreign ?? []).map((f) => cloneForm(f) as SList);
  if (stack) {
    const setup = foreign.find((f) => head(f) === "setup");
    const stackup = stackupForm(stack);
    if (setup) {
      const existing = child(setup, "stackup");
      if (existing) setup.items[setup.items.indexOf(existing)] = stackup;
      else setup.items.splice(1, 0, stackup);
    } else {
      foreign.unshift(node("setup", stackup));
    }
  }

  // A pin the schematic flags as no-connect, on no net or alone on the net a tool names for it (a sheet's
  // `Net-(J1-Pad3)`), is on the net KiCad gives it from that flag (`unconnected-(U2-Pad3)`, with the pin's name when
  // the sheet shows one), so KiCad's parity check agrees.
  const open: string[] = [];
  let nextCode = Math.max(0, ...codeOf.values()) + 1;
  const pinsOnNet = new Map<string, number>();
  for (const name of netOfPin.values()) pinsOnNet.set(name, (pinsOnNet.get(name) ?? 0) + 1);
  for (const part of parts) {
    const marked = new Set(part.params.noConnect ?? []);
    for (const pin of part.params.pins) {
      const key = `${part.params.ref}\u0000${pin.id}`;
      const on = netOfPin.get(key);
      const kicadRef = kicadReference(part.params);
      const alone = on === undefined || (pinsOnNet.get(on) === 1 && (on === `Net-(${kicadRef}-Pad${pin.number})` || on.startsWith("unconnected-(")));
      // A pad of no number (a mounting hole's drill) is no pin of the schematic: it is on no net.
      if (!alone || pin.number === "" || (openPins === "marked" && !marked.has(pin.number))) continue;
      const shown = openPins === "marked" && pin.name && pin.name !== "~" && pin.name !== pin.number;
      const name = `unconnected-(${kicadRef}-${shown ? `${pin.name}-` : ""}Pad${pin.number})`;
      if (on === name) continue;
      netOfPin.set(key, name);
      if (!codeOf.has(name)) {
        codeOf.set(name, nextCode++);
        open.push(name);
      }
    }
  }

  items.push(node("net", num(0), str("")));
  for (const net of nets) items.push(node("net", num(codeOf.get(net.name)!), str(net.name)));
  for (const name of open) items.push(node("net", num(codeOf.get(name)!), str(name)));

  for (const part of parts) items.push(footprintForm(part.params, netOfPin, codeOf));

  items.push(...copperForms(graph, codeOf));
  items.push(...foreign, ...boardArtworkForms(board.boardArtwork, "gr_"));

  return serialize({ kind: "list", items });
}

/**
 * REFUSE A BOARD WHOSE COPPER A `.kicad_pcb` CANNOT EXPRESS, naming every conductor and its mount.
 *
 * The exporter already refuses an unplaced part, a part with no footprint and a pin with no pad —
 * good, named refusals for the three states the native document can hold and the exchange format
 * cannot. **A conductor on an unwrapped curved surface is a FOURTH and it had no clause**: a
 * `.kicad_pcb` names a `(layer …)` and two board coordinates, and a moulded interconnect has neither.
 * Writing one anyway emits a flat trace at the atlas's own (u, v) — a straight run through the middle
 * of the part, at coordinates that are millimetres of a picture — which is the silent loss this
 * whole arc exists to stop.
 *
 * It throws BEFORE any text exists, exactly as the other three do: there is no half-written file and
 * no partially-flattened board.
 */
function refuseUnexpressibleMounts(graph: OpGraph): void {
  if (boardParams(graph)?.surfaceMount || readParts(graph).some(p => p.params.surfaceMount))
    throw new Error("A CAD-mounted circuit cannot be flattened into a KiCad PCB. Save the native schematic and board files.");
  const named: string[] = [];
  const netOf = conductorNets(graph);
  for (const conductor of readConductors(graph)) {
    const mount = conductorMountKind(conductor.params);
    if (mount === "plane") continue;
    const net = netOf.get(conductor.node.id);
    named.push(
      `"${conductor.node.id}" (${conductor.params.kind}${net ? ` on net ${net}` : ""}, mount: ${mount})`,
    );
  }
  if (named.length === 0) return;
  throw new Error(
    `${named.length} conductor(s) on this board are mounted on an UNWRAPPED CURVED SURFACE and a ` +
      `.kicad_pcb cannot express one: ${named.join(", ")}. A KiCad track names a copper layer and two ` +
      `board coordinates; these points are coordinates in a flattened atlas of a moulded surface, so ` +
      `writing them would emit a straight trace through the middle of the part at millimetres of a ` +
      `picture. Export the board as a 3D model (STEP / .3d.tsx), which carries the surface the copper is ` +
      `actually on.`,
  );
}

/** The KiCad board format version an export declares when the document never carried one. */
export const KICAD_PCB_VERSION = 20240108;

/** KiCad 8's technical layers (this file version's ordinals), as a new KiCad board declares them. */
const TECHNICAL_LAYERS: { ordinal: number; name: string; type: string; userName?: string }[] = [
  { ordinal: 32, name: "B.Adhes", type: "user", userName: "B.Adhesive" },
  { ordinal: 33, name: "F.Adhes", type: "user", userName: "F.Adhesive" },
  { ordinal: 34, name: "B.Paste", type: "user" },
  { ordinal: 35, name: "F.Paste", type: "user" },
  { ordinal: 36, name: "B.SilkS", type: "user", userName: "B.Silkscreen" },
  { ordinal: 37, name: "F.SilkS", type: "user", userName: "F.Silkscreen" },
  { ordinal: 38, name: "B.Mask", type: "user" },
  { ordinal: 39, name: "F.Mask", type: "user" },
  { ordinal: 40, name: "Dwgs.User", type: "user", userName: "User.Drawings" },
  { ordinal: 41, name: "Cmts.User", type: "user", userName: "User.Comments" },
  { ordinal: 42, name: "Eco1.User", type: "user", userName: "User.Eco1" },
  { ordinal: 43, name: "Eco2.User", type: "user", userName: "User.Eco2" },
  { ordinal: 44, name: "Edge.Cuts", type: "user" },
  { ordinal: 45, name: "Margin", type: "user" },
  { ordinal: 46, name: "B.CrtYd", type: "user", userName: "B.Courtyard" },
  { ordinal: 47, name: "F.CrtYd", type: "user", userName: "F.Courtyard" },
  { ordinal: 48, name: "B.Fab", type: "user" },
  { ordinal: 49, name: "F.Fab", type: "user" },
];

function footprintForm(
  part: EdaPartParams,
  netOfPin: Map<string, string>,
  codeOf: Map<string, number>,
): SList {
  if (!part.placement) {
    throw new Error(
      `“${part.ref}” has not been placed on the board, so it cannot be written to a KiCad board file. ` +
        `A KiCad footprint has coordinates or it is not a footprint. Place it in the PCB view first — ` +
        `the circuit itself keeps the part either way.`,
    );
  }
  // KiCad allows an empty footprint name (a mounting hole): it is written back as it was read, never invented.
  if (part.footprint === undefined) {
    throw new Error(
      `“${part.ref}” has no footprint, so there is nothing to place on the board. Assign one — a KiCad ` +
        `board names a footprint library id for every part on it.`,
    );
  }
  const items: SNode[] = [
    sym("footprint"),
    str(part.footprint),
    // KiCad 7 writes the lock as a bare word after the name; every later KiCad reads it.
    ...(part.locked ? [sym("locked")] : []),
    node("layer", str(part.placement.side === "bottom" ? "B.Cu" : "F.Cu")),
  ];
  if (part.uuid) items.push(node("uuid", str(part.uuid)));
  items.push(atNode(part.placement.x, part.placement.y, part.placement.rot));
  if (part.attr?.length) items.push(node("attr", ...part.attr.map((a) => sym(a))));

  const foreign = [
    ...(part.foreign ?? []).map((f) => cloneForm(f) as SList),
    ...boardArtworkForms(part.boardArtwork, "fp_", { reference: kicadReference(part), value: part.value }),
  ];
  // The two fields the node graph can change land in the forms that already carry their placement.
  if (!writeProperty(foreign, ["Reference", "reference"], kicadReference(part))) {
    foreign.push(propertyForm("Reference", kicadReference(part)));
  }
  if (part.value !== undefined && !writeProperty(foreign, ["Value", "value"], part.value)) {
    foreign.push(propertyForm("Value", part.value));
  }
  // A board file states a text's angle on the board (the footprint's included); the part holds it in the footprint.
  items.push(...(part.placement.rot ? turnFootprintTexts(foreign, part.placement.rot) : foreign).map(mirroredOnBack));

  for (const pin of part.pins) {
    if (!pin.pad) {
      throw new Error(
        `“${part.ref}” pin ${pin.number} has no pad, so it cannot be written to a KiCad board file. ` +
          `A pin only becomes a pad when the part has a footprint on the board.`,
      );
    }
    const netName = netOfPin.get(`${part.ref}\u0000${pin.id}`) ?? "";
    // A board file states a pad's angle on the board (the footprint's included); the part holds it in the footprint.
    const rot = (((part.placement.rot + (pin.pad.at.rot ?? 0)) % 360) + 360) % 360;
    const { rot: _local, ...at } = pin.pad.at;
    items.push(padForm(pin, { ...pin.pad, at: rot ? { ...at, rot } : at }, netName ? (codeOf.get(netName) ?? 0) : 0, netName));
  }
  return { kind: "list", items };
}

/** A footprint's forms that say which instance it is (its place in the schematic's sheets), never its library's. */
export const INSTANCE_FORMS = new Set(["path", "sheetname", "sheetfile"]);

/**
 * A part's footprint as a KiCad footprint library file (`<name>.kicad_mod`): its attributes, artwork, carried forms and
 * pads, at the footprint's own origin, with no placement, uuid or nets (a board places an instance of it). The text a
 * `.pretty` folder holds for a board in code to name the footprint by its ref; reading it back
 * (`assignLibraryFootprint`) gives the part the same pads, artwork, attributes and forms. A library holds a footprint
 * on the top, as KiCad's do: a part on the bottom is written flipped back (`mirroredFootprint`), and a board that
 * places it with `layer="bottom"` flips it there again.
 */
export function exportKicadMod(placed: EdaPartParams): string {
  const part = placed.placement?.side === "bottom" ? mirroredFootprint(placed) : placed;
  if (!part.footprint) throw new Error(`${part.ref} has no footprint to write into a library`);
  const name = part.footprint.slice(part.footprint.indexOf(":") + 1);
  // A library's footprint is no instance: no uuids, its reference REF** and its value its name (KiCad's convention).
  const general = (n: SNode): SNode | null => {
    if (!isList(n)) return { ...n };
    const tag = head(n);
    if (tag === "uuid" || tag === "tstamp") return null;
    const items = n.items.map(general).filter((x): x is SNode => !!x);
    const field = items[1] && !isList(items[1]) ? items[1].v : "";
    if ((tag === "property" || tag === "fp_text") && items[2] && /^reference$/i.test(field)) items[2] = str("REF**");
    if ((tag === "property" || tag === "fp_text") && items[2] && /^value$/i.test(field)) items[2] = str(name);
    // Where a part's reference and value sit, and how its reference turns, are the part's (`refAt`, `valueAt`,
    // `refRot`), so its library holds them at the footprint's origin: two parts whose texts were moved apart give one
    // library footprint.
    if ((tag === "property" || tag === "fp_text") && /^(reference|value)$/i.test(field)) {
      const at = items.findIndex((i) => isList(i) && head(i) === "at");
      const rest = at >= 0 ? (items[at] as SList).items.slice(3) : [];
      if (at >= 0) items[at] = { kind: "list", items: [sym("at"), num(0), num(0), ...(/^reference$/i.test(field) ? [num(0), ...rest.slice(1)] : rest)] };
    }
    // A library draws its footprint on the front: a part's text taken back from the bottom reads unmirrored there
    // (KiCad mirrors text on a back layer, `mirroredOnBack`), so a part on either side gives one library footprint.
    if ((tag === "property" || tag === "fp_text") && !items.some((i) => isList(i) && head(i) === "layer" && /^"?B\./.test(String((i.items[1] as { v?: string })?.v ?? "")))) {
      const effects = items.find((i): i is SList => isList(i) && head(i) === "effects");
      const justify = effects?.items.find((i): i is SList => isList(i) && head(i) === "justify");
      if (effects && justify?.items.some((w) => !isList(w) && w.v === "mirror")) {
        const words = justify.items.filter((w) => isList(w) || w.v !== "mirror");
        effects.items = effects.items.flatMap((e) => (e === justify ? (words.length > 1 ? [{ ...justify, items: words }] : []) : [e]));
      }
    }
    return { kind: "list", items };
  };
  const items: SNode[] = [sym("footprint"), str(name), node("version", atom(KICAD_PCB_VERSION)), node("generator", str("commandagi")), node("layer", str("F.Cu"))];
  if (part.attr?.length) items.push(node("attr", ...part.attr.map((a) => sym(a))));
  items.push(...(part.foreign ?? []).filter((f) => !INSTANCE_FORMS.has(head(f) ?? "")).map((f) => general(f)!), ...boardArtworkForms(part.boardArtwork, "fp_", { reference: "REF**", value: name }).map((f) => general(f)!));
  for (const pin of part.pins) {
    if (!pin.pad) throw new Error(`${part.ref} pin ${pin.number} has no pad to write into a library`);
    items.push(general(padForm(pin, pin.pad, 0, ""))!);
  }
  return serialize({ kind: "list", items });
}

function propertyForm(name: string, value: string): SList {
  return node(
    "property",
    str(name),
    str(value),
    node("at", num(0), num(0), num(0)),
    node("effects", node("font", node("size", num(1.27), num(1.27)))),
  );
}

// ── The other two documents ──────────────────────────────────────────────────────────────────────────

/**
 * The schematic, or null.
 *
 * DELIBERATELY NOT SYNTHESIZED. A schematic is a drawing, and the native document holds a netlist; there
 * is no honest way to turn "R1 pin 2 is on GND" into wires, junctions and label positions that the author
 * did not draw. So this returns the schematic an import ATTACHED, verbatim, and null when the document
 * was never given one. A caller that needs to know whether it still agrees with the graph should say so
 * to the user — {@link schematicIsStale} answers that question.
 */
export function exportKicadSch(graph: OpGraph): string | null {
  return sourceOf(graph, "schematic")?.text ?? null;
}

/** The `.kicad_pro` project descriptor an import attached, verbatim, or null. */
export function exportKicadPro(graph: OpGraph): string | null {
  return sourceOf(graph, "project")?.text ?? null;
}

/** Every attached symbol/footprint library, by its original file name. */
export function exportKicadLibs(graph: OpGraph): Record<string, string> {
  const out: Record<string, string> = {};
  for (const source of readSourcesOfRole(graph)) out[source.name] = source.text;
  return out;
}

function readSourcesOfRole(graph: OpGraph): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  for (const n of Object.values(graph.nodes)) {
    if (n.type !== "eda.source") continue;
    const p = literals(n) as { role?: string; name?: string; text?: string };
    if (p.role !== "library" || !p.name) continue;
    out.push({ name: p.name, text: p.text ?? "" });
  }
  return out;
}

/**
 * Does the attached schematic still describe the same circuit as the graph?
 *
 * The one honest answer to "the schematic no longer agrees with the board", which used to be a modal
 * warning shown BEFORE any edit on the guess that one might happen. It is a question with a real answer,
 * so it is computed from the two documents instead of predicted: the pins whose net differs.
 */
export function schematicIsStale(
  graph: OpGraph,
  netlistOfSchematic: (text: string) => Map<string, string>,
): string[] {
  const schText = exportKicadSch(graph);
  if (!schText) return [];
  const fromSch = netlistOfSchematic(schText);
  const differences: string[] = [];
  for (const part of readParts(graph)) {
    for (const pin of part.params.pins) {
      const key = `${part.params.ref} ${pin.number}`;
      const want = fromSch.get(key);
      if (want === undefined) continue;
      const have = netOfPinIn(graph, part.node.id, pin.id);
      if (have !== want)
        differences.push(
          `${part.params.ref}.${pin.number}: the circuit says ${have || "nothing"}, the schematic says ${want}`,
        );
    }
  }
  return differences.sort();
}

function netOfPinIn(graph: OpGraph, partNodeId: string, pinId: string): string {
  for (const net of readNets(graph)) {
    for (const binding of wiresInto(net.node, "pins")) {
      if (binding.node === partNodeId && binding.port === pinId) return net.name;
    }
  }
  return "";
}
