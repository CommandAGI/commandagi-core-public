/**
 * WHAT A STEP FILE OF A REBUILD HOLDS (docs/formats.md § part names in STEP): products, and where each is used.
 *
 * A part is one product however many times it is used: three placements of one vee block are one product with three
 * occurrences (AP242 `NEXT_ASSEMBLY_USAGE_OCCURRENCE`), and twelve M4×25 screws one product used twelve times. A PDM
 * import then sees one part used N times, which the bill of materials says too. Bodies are one part when they are the
 * same geometry by construction, under one name and one part number:
 *
 *   a placed part          the same file (by its path from the document's folder) at a rigid placement; the part's
 *                          own frame is the file's
 *   a fastener piece       the same designation and dimensions; its frame is the stack's (`at`, `axis`)
 *   any other body         its own product
 *
 * A placed assembly (`./linked-parts.ts` `PlacedAssembly`) is a product of its own, with its members under it, and is
 * one product however many times it is placed when its members are the same. The document is the root assembly; one body
 * exported alone is one part (named as the document when it is the whole document).
 *
 * A product's name and part number are its bodies' (`./body-names.ts` `bodyIdentities`): a placed part's name is the
 * placed document's own, a fastener piece's its designation and its part number the `<library>` line it matches. An
 * occurrence (a body, or a placed assembly) carries the id and the name the body has in the assembly that holds it
 * (`vee_block_0`, `vee_screw_0_0.washer`; "Plate 3", "ISO 4762 M4×25"): what the checks and `threed observe` call it.
 *
 * Pure: no kernel. The kernel writes the file (`app-3d-design` `kernel/occ/impl.ts` `exportStepProducts`).
 */
import { bodyIdentities, fastenerPiece, type NamedBody } from "./body-names";
import { resolveBodyMeta } from "./conductor";
import { fastenerCorner } from "./fasteners";
import { linkedModelCacheKey, placementInputs } from "./linked-assets";
import { placedFile } from "./linked-parts";
import type { PlacedAssembly, PlacedDocuments } from "./linked-parts";
import { placementRotate } from "./placement";
import type { Placement, ThreeDDocument } from "./types";

/** A rigid transform as a 3×4 row-major matrix: [r00, r01, r02, tx, r10, …, tz]. */
export type Matrix34 = number[];

/** A part: the geometry of one body of the rebuild, moved from the model into the part's own frame. */
export interface StepPart {
  kind: "part";
  name: string;
  partNumber?: string;
  /** The rebuild's id of the body whose shape is the part's geometry. */
  body: string;
  /** Where the part's own frame is in the model, for that body. */
  frame: Matrix34;
}

export interface StepAssembly {
  kind: "assembly";
  name: string;
  partNumber?: string;
  children: StepOccurrence[];
}

export type StepProduct = StepPart | StepAssembly;

/** One use of a product in an assembly: its id and name there, and where its frame is in the assembly's. */
export interface StepOccurrence {
  id: string;
  name: string;
  product: StepProduct;
  location: Matrix34;
}

export interface StepStructure {
  root: StepProduct;
  /** Each body, in the order given: its id and name in the document, the product it is a use of, its part number. */
  bodies: { body: string; id: string; name: string; product: string; partNumber?: string }[];
}

export const IDENTITY34: Matrix34 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];

/** `a · b`: b first, then a. */
export function multiply34(a: Matrix34, b: Matrix34): Matrix34 {
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) out.push(a[r * 4]! * b[c]! + a[r * 4 + 1]! * b[4 + c]! + a[r * 4 + 2]! * b[8 + c]!);
    out.push(a[r * 4]! * b[3]! + a[r * 4 + 1]! * b[7]! + a[r * 4 + 2]! * b[11]! + a[r * 4 + 3]!);
  }
  return out;
}

/** The inverse of a rigid transform: the rotation transposed, the translation brought back through it. */
export function inverse34(m: Matrix34): Matrix34 {
  const t = [m[3]!, m[7]!, m[11]!];
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    const row = [m[r]!, m[4 + r]!, m[8 + r]!];
    out.push(...row, -(row[0]! * t[0]! + row[1]! * t[1]! + row[2]! * t[2]!));
  }
  return out;
}

const rigid = (p: Placement) => Math.abs((p.scale || 1) - 1) < 1e-12 && (p.scaleXYZ ?? [1, 1, 1]).every((s) => Math.abs(s - 1) < 1e-12);

/** A rigid placement as a matrix (its quaternion made a unit one, as the rebuild turns by its axis and angle). */
export function placementMatrix(p: Placement): Matrix34 {
  const n = Math.hypot(...p.quaternion) || 1;
  const q = p.quaternion.map((c) => c / n) as [number, number, number, number];
  const [x, y, z] = [placementRotate(q, [1, 0, 0]), placementRotate(q, [0, 1, 0]), placementRotate(q, [0, 0, 1])];
  return [x[0], y[0], z[0], p.position[0], x[1], y[1], z[1], p.position[1], x[2], y[2], z[2], p.position[2]];
}

/** A fastener stack's frame: origin `at`, z along `axis`, x toward its hexagons' corner (`./fasteners.ts` fastenerCorner). */
function axisMatrix(at: readonly number[], axis: readonly number[], corner: readonly number[]): Matrix34 {
  const z = (() => {
    const l = Math.hypot(axis[0]!, axis[1]!, axis[2]!);
    return [axis[0]! / l, axis[1]! / l, axis[2]! / l];
  })();
  const x = fastenerCorner(z, corner);
  const y = [z[1]! * x[2]! - z[2]! * x[1]!, z[2]! * x[0]! - z[0]! * x[2]!, z[0]! * x[1]! - z[1]! * x[0]!];
  return [x[0]!, y[0]!, z[0]!, at[0]!, x[1]!, y[1]!, z[1]!, at[1]!, x[2]!, y[2]!, z[2]!, at[2]!];
}

/** How far two numbers of one shape or one placement may differ and be the same (mm, or a rotation's entry). */
const SAME = 1e-4;

/**
 * Things the same within {@link SAME}: each kept under its exact key with the numbers that must agree. `find` answers
 * the first kept one whose numbers agree, else keeps `make()`.
 */
function sameAs<T>() {
  const kept = new Map<string, { numbers: number[]; value: T }[]>();
  return (key: string, numbers: number[], make: () => T): T => {
    const list = kept.get(key) ?? [];
    const hit = list.find((k) => k.numbers.length === numbers.length && k.numbers.every((v, i) => Math.abs(v - numbers[i]!) < SAME));
    if (hit) return hit.value;
    const value = make();
    kept.set(key, [...list, { numbers, value }]);
    return value;
  };
}

/** A fastener piece's solids in its stack's frame: the same for the same piece wherever it is placed. */
function localPiece(piece: { designation: string; solids: { start: readonly number[] }[]; bore?: { start: readonly number[] } }, frame: Matrix34): { key: string; numbers: number[] } {
  const back = inverse34(frame);
  const kinds: unknown[] = [piece.designation];
  const numbers: number[] = [];
  for (const s of [...piece.solids, ...(piece.bore ? [piece.bore] : [null])]) {
    if (!s) {
      kinds.push(null);
      continue;
    }
    const { start, axis: _axis, corner: _corner, ...dims } = s as { start: readonly number[]; axis?: unknown; corner?: unknown } & Record<string, unknown>;
    const p = multiply34(back, [1, 0, 0, start[0]!, 0, 1, 0, start[1]!, 0, 0, 1, start[2]!]);
    const entries = Object.entries(dims).sort(([a], [b]) => (a < b ? -1 : 1));
    kinds.push(entries.map(([k, v]) => (typeof v === "number" ? k : `${k}=${String(v)}`)));
    numbers.push(p[3]!, p[7]!, p[11]!, ...entries.flatMap(([, v]) => (typeof v === "number" ? [v] : [])));
  }
  return { key: JSON.stringify(kinds), numbers };
}

/**
 * The products and occurrences a STEP file of these bodies of `doc`'s rebuild holds. `whole`: they are all of its
 * bodies. `assemblies`: the placed assemblies its members came from; `placed`: the placed documents, by key (a placed
 * part's product is named as its file names itself).
 */
export function stepStructure(
  doc: ThreeDDocument,
  bodies: readonly NamedBody[],
  opts: { whole: boolean; assemblies?: readonly PlacedAssembly[]; placed?: PlacedDocuments },
): StepStructure {
  const ids = bodyIdentities(doc, bodies);
  const title = doc.name?.trim();
  const assemblies = [...(opts.assemblies ?? [])];
  const holder = (id: string, self: boolean) => {
    let best: PlacedAssembly | undefined;
    for (const a of assemblies)
      if ((id.startsWith(`${a.id}/`) || (self && id === a.id)) && (!best || a.id.length > best.id.length)) best = a;
    return best;
  };
  const world = new Map<string, Matrix34>();
  const worldOf = (a: PlacedAssembly): Matrix34 => {
    let m = world.get(a.id);
    if (!m) {
      const parent = holder(a.id, false);
      world.set(a.id, (m = multiply34(parent ? worldOf(parent) : IDENTITY34, placementMatrix(a.placement))));
    }
    return m;
  };
  const local = (id: string, parent: PlacedAssembly | undefined) => (parent && id.startsWith(`${parent.id}/`) ? id.slice(parent.id.length + 1) : id.slice(id.lastIndexOf("/") + 1));
  const localName = (name: string, parent: PlacedAssembly | undefined) => (parent && name.startsWith(`${parent.label}/`) ? name.slice(parent.label.length + 1) : name);

  const parts: StepPart[] = [];
  const partOf = sameAs<StepPart>();
  const used = bodies.map((b, i) => {
    const identity = ids[i]!;
    const own = resolveBodyMeta(doc, b.id, [...b.featureIds]);
    const moved = !!doc.bodyMeta?.[b.id]?.transform;
    const f = doc.features[b.id];
    const piece = fastenerPiece(doc, b.id);
    let key = `body:${b.id}`, numbers: number[] = [], frame = IDENTITY34, name = identity.name;
    if (!moved && f?.type === "externalPart" && rigid(f.placement ?? { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 })) {
      // A file by its path from the document's folder: one file placed by its name in a placed assembly and by its
      // path here is one part.
      // A file at other values of its parameters (`inputs`) is another part.
      key = `file:${f.path ?? f.fileName ?? linkedModelCacheKey(f)}${placementInputs(f) ? ` ${linkedModelCacheKey(f)}` : ""}`;
      frame = f.placement ? placementMatrix(f.placement) : IDENTITY34;
      name = own?.name ?? (opts.placed ? placedFile(opts.placed, f) : undefined)?.name?.trim() ?? identity.name;
    } else if (piece && !moved) {
      // A piece's frame is its stack's axis and corner, which turn with the assembly that holds it: two placements of
      // one assembly then hold it at one place, its hexagons too.
      const parent = holder(identity.id, true);
      const [at, axis, corner] = [piece.spec.stack.at, piece.spec.axis, piece.spec.corner];
      if (parent) {
        const there = worldOf(parent), back = inverse34(there);
        const p = multiply34(back, [1, 0, 0, at[0], 0, 1, 0, at[1], 0, 0, 1, at[2]]);
        const turn = (v: readonly number[]) => [0, 1, 2].map((r) => back[r * 4]! * v[0]! + back[r * 4 + 1]! * v[1]! + back[r * 4 + 2]! * v[2]!);
        frame = multiply34(there, axisMatrix([p[3]!, p[7]!, p[11]!], turn(axis), turn(corner)));
      } else frame = axisMatrix(at, axis, corner);
      const local = localPiece(piece.piece, frame);
      [key, numbers] = [`piece:${local.key}`, local.numbers];
    }
    const part = partOf(JSON.stringify([key, name, identity.partNumber ?? null]), numbers, () => {
      const made: StepPart = { kind: "part", name, ...(identity.partNumber ? { partNumber: identity.partNumber } : {}), body: b.id, frame };
      parts.push(made);
      return made;
    });
    return { identity, part, frame };
  });

  // Each assembly's children, then the assemblies from the innermost out, each one product for one file and one content.
  const children = new Map<string | undefined, StepOccurrence[]>();
  const add = (parent: string | undefined, o: StepOccurrence) => children.set(parent, [...(children.get(parent) ?? []), o]);
  used.forEach(({ identity, part, frame }) => {
    const parent = holder(identity.id, true);
    add(parent?.id, { id: local(identity.id, parent), name: localName(identity.name, parent), product: part, location: parent ? multiply34(inverse34(worldOf(parent)), frame) : frame });
  });
  const products: StepProduct[] = [...parts];
  const assemblyOf = sameAs<StepAssembly>();
  for (const a of [...assemblies].sort((x, y) => y.id.split("/").length - x.id.split("/").length)) {
    const mine = children.get(a.id);
    if (!mine?.length) continue;
    const product = assemblyOf(JSON.stringify([a.file, a.name, mine.map((o) => [o.id, o.name, products.indexOf(o.product)])]), mine.flatMap((o) => o.location), () => {
      const made: StepAssembly = { kind: "assembly", name: a.name, children: mine };
      products.push(made);
      return made;
    });
    const parent = holder(a.id, false);
    if (!rigid(a.placement)) throw new Error(`the placed assembly ${a.id} scales: a STEP occurrence is a rigid placement`);
    add(parent?.id, { id: local(a.id, parent), name: localName(a.label, parent), product, location: placementMatrix(a.placement) });
  }

  const top = children.get(undefined) ?? [];
  const single = top.length === 1 && top[0]!.product.kind === "part" && bodies.length === 1;
  const root: StepProduct = single
    ? { ...(top[0]!.product as StepPart), frame: IDENTITY34, name: opts.whole && title && !resolveBodyMeta(doc, bodies[0]!.id, [...bodies[0]!.featureIds])?.name ? title : top[0]!.product.name }
    : { kind: "assembly", name: title || "assembly", children: top };
  return {
    root,
    bodies: used.map(({ identity, part }, i) => ({ body: bodies[i]!.id, id: identity.id, name: identity.name, product: single ? root.name : part.name, ...(identity.partNumber ? { partNumber: identity.partNumber } : {}) })),
  };
}
