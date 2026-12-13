/**
 * WHAT A PLACED FILE BRINGS INTO THE DOCUMENT THAT PLACES IT (docs/engineering.md § linked parts).
 *
 * An assembly places files (`<externalPart fileName="plate.3d.tsx">`). Each consumer of the assembly (the checks, the
 * bill of materials, the mass, a STEP file's names, a diff) must see what the placed file states of itself, and see it
 * the same way. So the placed files are resolved once, here, into the document every consumer reads:
 *
 * A placed file is a sub-assembly with its own name scope: what it says of itself means here what it means alone, so
 * a design that passes alone passes where it is placed.
 *
 *   its bodies             what the assembly states of one (`<body id="dock/base">`) wins, field by field.
 *                          A file that states one part (each `<body engineering>` the same, naming a part number) is
 *                          that part: its data
 *                          becomes the placement's own (`bodyMeta[<placement id>]`) unless the assembly states one
 *                          (part number, material, so a mass, process, suppliers), and the placement is one body;
 *                          unless its bodies move against each other (a joint between two of them) or some are not the
 *                          part (`process: "reference"`: a keep-out, a fit proxy), when it keeps each body. A
 *                          file of several bodies that are not one part keeps each, `<placement id>/<the id its file
 *                          gives it>` (the rebuild keeps them apart: `ui/model/rebuild.ts`), with its `<body>` data and
 *                          the name `<placement name>/<the name its file gives it>` (`car/a1`, else the id it gives).
 *   the files it places    each is placed here under `<placement id>/<member id>` with the two placements composed.
 *   what it says          its fastener stacks, `<item>`s, `<accept>`s (`body` and `other`) and `<permitted>`s come with
 *                          it, each reference moved: a member's to its new id, any other selector (a body's id or name,
 *                          a part number, a glob) to `<placement id>/<selector>`, which names only what is under the
 *                          placement (design-checks `selects`). Its `<library>` lines price its own fastener pieces.
 *   bare names             a selector of this document that names none of its bodies and ends exactly one member's id
 *                          or name names that member (`receiver="base"` for `sub_a/base`): stacks, accepts, permits.
 *   omit, moves            the placement leaves out what `omit` names (with what its file says of it, and the stacks
 *                          that hold it) and moves what `moves` names, in the file's frame, with the stacks that hold
 *                          only what one move moves.
 *   fastener stacks        placed with the placement: `at`, `axis` and the hexagons' `corner` turn with it.
 *   checks                 each `<check>` comes with it as `<placement id>/<id>`, its `bodies`, `against` and `pair`
 *                          moved as the accepts' bodies are, its sweep's joints as the joints are, its device ref read
 *                          from the file's folder; a check whose bodies are all left out goes with them, as does a
 *                          check of a placement left out and a sweep of any joint left out. The checks run
 *                          it on the file's own bodies where it is placed (design-checks `planChecks`, CORE-62).
 *   joints                 each `<joint>` comes with it as `<placement id>/<id>`, its `a` and `b` moved as the
 *                          accepts' bodies are, its anchor, axis and references placed as its bodies are, so a sweep
 *                          of any document above moves what the joint moves in its file (CORE-58). A joint whose `a`
 *                          or `b` is left out goes with it. A `moves` entry that moves `b` moves the joint's axis; one
 *                          that moves only `a` along the joint (a lid opened, a latch closed) shifts its limits by the
 *                          value it moves, so the joint still stops where its file says. A joint's `requires` and
 *                          a sweep's `with` name the placed joints, and their values shift as those joints' limits do.
 *
 * Pure: no kernel, no files. The service gives it the documents a build request carries (`parts`).
 */
import { deserializeDocument } from "./io";
import { linkedFileKey, linkedModelCacheKey, placementInputs, withInputs } from "./linked-assets";
import { boundDocument } from "./parameters";
import { bodyName, bodyPartNumber, selectorPattern } from "./body-names";
import { identityPlacement, type ExternalPartRef, type Placement, type ThreeDDocument } from "./types";
import { placementApply, placementCompose, placementRotate } from "./placement";
import { fastenerPieceData, libraryLine, type BodyIdentity, type PartEngineering } from "./engineering";
import { fastenerCorner, fastenerSpec, fastenerSpecs } from "./fasteners";
import type { BodyMeta } from "./materials";
import type { DynamicsJoint } from "./dynamics";

/** The documents an assembly places, each by the key its build request names it (`linkedModelCacheKey`). */
export type PlacedDocuments = Record<string, ThreeDDocument>;

/**
 * The document a placement places: its file, at the values the placement gives its parameters (`inputs`). A reader of
 * files sends each file once, at its own values (`linkedFileKey`); a placement with inputs is that file at its values.
 */
export function placedFile(placed: PlacedDocuments, f: Pick<ExternalPartRef, "id" | "fileId" | "fileName" | "path" | "importer" | "inputs">): ThreeDDocument | undefined {
  const own = placed[linkedModelCacheKey(f)];
  const inputs = placementInputs(f);
  if (own || !inputs) return own;
  const file = placed[linkedFileKey(f)];
  return file && withInputs(file, inputs);
}

/** The placed 3D documents of a build request's `parts` (each `{ docText }`), opened; a STEP or IGES file states nothing. */
export function placedDocuments(parts: Readonly<Record<string, object>> | undefined): PlacedDocuments {
  const out: PlacedDocuments = {};
  for (const [key, part] of Object.entries(parts ?? {})) {
    const text = (part as { docText?: unknown }).docText;
    if (typeof text !== "string") continue;
    try {
      out[key] = deserializeDocument(text);
    } catch {
      // A placed file that does not open states nothing here; its build says why it does not open.
    }
  }
  return out;
}

/**
 * The value a `moves` entry moves a joint's `a` by, when the move is a motion of that joint: a slide along a prismatic
 * joint's axis, a turn about a revolute joint's axis through its anchor. Undefined for any other move.
 */
function jointValueOf(j: DynamicsJoint, m: Placement): number | undefined {
  const n = Math.hypot(...(j.axis ?? [0, 0, 1])) || 1;
  const k = (j.axis ?? [0, 0, 1]).map((v) => v / n);
  const [qx, qy, qz, qw] = m.quaternion;
  const along = qx * k[0]! + qy * k[1]! + qz * k[2]!;
  const off = Math.hypot(qx - along * k[0]!, qy - along * k[1]!, qz - along * k[2]!);
  const TOL = 1e-6;
  if (j.kind === "prismatic") {
    if (Math.hypot(qx, qy, qz) > TOL) return undefined;
    const v = m.position[0] * k[0]! + m.position[1] * k[1]! + m.position[2] * k[2]!;
    return Math.hypot(...m.position.map((p, i) => p - v * k[i]!)) > 1e-4 ? undefined : v;
  }
  if (j.kind !== "revolute" || off > TOL) return undefined;
  const c = placementApply({ ...m, scale: 1, scaleXYZ: undefined }, j.anchor);
  if (Math.hypot(c[0] - j.anchor[0], c[1] - j.anchor[1], c[2] - j.anchor[2]) > 1e-4) return undefined;
  // q and −q are one turn: read it as the turn of at most half a revolution.
  const turn = 2 * Math.atan2(along, qw);
  return turn > Math.PI ? turn - 2 * Math.PI : turn <= -Math.PI ? turn + 2 * Math.PI : turn;
}

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** `rel` read from the folder `dir`, both relative to the first document's folder. */
export const joinedPath = (dir: string, rel: string): string => {
  const out: string[] = [];
  for (const p of (dir ? `${dir}/${rel}` : rel).split("/")) {
    if (p === "" || p === ".") continue;
    if (p === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
};
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
/**
 * A placed file's engineering with each supplier file its offers name (`supplier` and `via`: of its own offers, its
 * alternates' and its stock's) read from the folder `dir` that file is in, relative to the placing document's folder:
 * an offer names its supplier by the folder of the design that states it (docs/formats.md § logistics), as an item's
 * `ref` is read, so the roll-up and a plan find it from the document that places it, at any depth.
 */
export function rebasedEngineering<E>(eng: E, dir: string): E {
  if (!dir || !eng || typeof eng !== "object") return eng;
  const ref = (r: unknown) => (typeof r === "string" && r && !ADDRESS.test(r) && !r.startsWith("/") ? joinedPath(dir, r) : r);
  const offers = (list: unknown) => (Array.isArray(list) ? list.map((o) => (o && typeof o === "object" ? { ...o, ...("supplier" in o ? { supplier: ref((o as { supplier?: unknown }).supplier) } : {}), ...("via" in o ? { via: ref((o as { via?: unknown }).via) } : {}) } : o)) : list);
  const e = eng as { suppliers?: unknown; alternates?: unknown; make?: { stock?: { suppliers?: unknown } } };
  return {
    ...eng,
    ...(e.suppliers ? { suppliers: offers(e.suppliers) } : {}),
    ...(Array.isArray(e.alternates) ? { alternates: e.alternates.map((a: { suppliers?: unknown }) => (a?.suppliers ? { ...a, suppliers: offers(a.suppliers) } : a)) } : {}),
    ...(e.make?.stock?.suppliers ? { make: { ...e.make, stock: { ...e.make.stock, suppliers: offers(e.make.stock.suppliers) } } } : {}),
  };
}
/** A body's data with its engineering's supplier refs read from `dir` (rebasedEngineering). */
const rebasedMeta = <M extends { engineering?: unknown }>(m: M, dir: string): M => (m.engineering ? { ...m, engineering: rebasedEngineering(m.engineering, dir) } : m);
const locatorOf = (f: ExternalPartRef) => f.path ?? f.fileName ?? "";
/**
 * A placed file's rebuild already puts each body at its `transform`, in the file's frame; the placing document applies
 * the placement after it. Copying the transform too would apply it a second time after the placement.
 */
const untransformed = <M extends { transform?: unknown }>(m: M): Omit<M, "transform"> => {
  const { transform: _applied, ...rest } = m;
  return rest;
};

const placementOf = (f: ExternalPartRef): Placement => f.placement ?? identityPlacement();
const live = (doc: ThreeDDocument) => Object.values(doc.features).filter((f): f is ExternalPartRef => f.type === "externalPart" && !f.suppressed);

/** Whether a document places files: then a document that places it places its members. */
const placesFiles = (doc: ThreeDDocument) => live(doc).some((f) => !!locatorOf(f));

/** The ids of a document's fastener stacks and of their pieces (`<id>`, `<id>.washer`, `<id>.nut`). */
const isPieceOf = (doc: ThreeDDocument, id: string) => (doc.fasteners ?? []).some((s) => id === s.id || id.startsWith(`${s.id}.`));

/**
 * The one part a placed file states of itself, or undefined when it states none or several different ones: its
 * `<body engineering>` (not a reference body, not a fastener piece's), all of them the same statement.
 */
export function statedPart(doc: ThreeDDocument): PartEngineering | undefined {
  const stated = Object.entries(doc.bodyMeta ?? {})
    .filter(([id, m]) => m.engineering && m.engineering.process !== "reference" && !isPieceOf(doc, id))
    .map(([, m]) => m.engineering!);
  // A part is named by its part number: bodies that share only a material grade (a frame's members all S235JR, a
  // machine's panels all one powder coat) are each their own body, of their own look (2026-11-21: a placed portal frame
  // drew as one body of one material).
  if (!stated.length || !stated[0]!.partNumber) return undefined;
  const one = JSON.stringify(stated[0]);
  return stated.every((e) => JSON.stringify(e) === one) ? stated[0] : undefined;
}

/**
 * A placed assembly, which {@link linkedDocument} dissolves into its members: what a STEP file keeps of it (a
 * sub-assembly product, `./step-structure.ts`).
 */
export interface PlacedAssembly {
  /** The placement's id here: its members are `<id>/<member id>` (`dock`, `dock/latch`). */
  id: string;
  /** The placed document's name, else the placement's. */
  name: string;
  /** The placement's name (`<externalPart name>`, else its id), under the names of the assemblies that hold it: its members are named `<label>/<member name>`. */
  label: string;
  /** The file, by its path from the first document's folder. */
  file: string;
  /** Where it is in the assembly that places it (its parent: the longest other id its id starts with). */
  placement: Placement;
}

export interface LinkedDocument {
  /** The document as every consumer reads it. */
  doc: ThreeDDocument;
  /** The placed assemblies whose members it places, outermost first. */
  assemblies: PlacedAssembly[];
  /**
   * Documents a build needs that no file is: the bodies a placed assembly makes itself, under the key of the placement
   * that now stands for them (`3d:name:<file>#own`).
   */
  extra: PlacedDocuments;
}

/**
 * `doc` with what its placed files state of themselves, and each placed assembly's members placed in it (see the
 * module's comment). `placed`: the documents a build request carries, by key. A placement whose file is not among them
 * is left as it is (its build says why).
 */
export function linkedDocument(written: ThreeDDocument, placed: PlacedDocuments, chain: readonly string[] = []): LinkedDocument {
  if (!live(written).length) return { doc: written, extra: {}, assemblies: [] };
  // A placement a parameter or a host code part binds (`placement.position.0`) is composed into its file's members here,
  // before any rebuild runs: at the bound value, not the written one, or the members stay where the file was written.
  const doc = boundDocument(written);
  const features: ThreeDDocument["features"] = {};
  const bodyMeta: Record<string, BodyMeta> = { ...(doc.bodyMeta ?? {}) };
  const standardParts = { ...(doc.standardParts ?? {}) };
  const fasteners = [...(doc.fasteners ?? [])];
  const items = [...(doc.items ?? [])];
  const accepted = [...(doc.accepted ?? [])];
  const permitted = [...(doc.permitted ?? [])];
  const checks = [...(doc.checks ?? [])];
  const joints = [...(doc.dynamics?.joints ?? [])];
  const extra: PlacedDocuments = {};
  const assemblies: PlacedAssembly[] = [];
  for (const [id, f] of Object.entries(doc.features)) {
    const inner = f.type === "externalPart" && !f.suppressed && locatorOf(f) ? placedFile(placed, f) : undefined;
    if (!inner || f.type !== "externalPart") {
      features[id] = f;
      continue;
    }
    // A file at the placement's values is a document of its own: the rebuild finds it under the placement's key.
    if (placementInputs(f)) extra[linkedModelCacheKey(f)] = inner;
    // A placed assembly is linked first: its members, placed in it.
    let flat = inner;
    let inside: PlacedAssembly[] = [];
    if (placesFiles(inner)) {
      // The readers of files refuse a cycle (`ui/model/placed-parts.ts`); a request that sends one is refused here, by name.
      const key = linkedFileKey(f);
      if (chain.includes(key)) throw new Error(`${f.id}: the placed files form a cycle: ${[...chain.slice(chain.indexOf(key)), key].join(" → ")}`);
      const sub = linkedDocument(inner, placed, [...chain, key]);
      Object.assign(extra, sub.extra);
      flat = sub.doc;
      inside = sub.assemblies;
    }
    const at = placementOf(f);
    const label = f.name || f.id;
    const dir = dirOf(locatorOf(f));
    const prefix = `${f.id}/`;
    // Only a file that places files is an assembly of its own in a STEP file; a part file's bodies are its parts.
    if (placesFiles(inner)) assemblies.push({ id: f.id, name: inner.name?.trim() || label, label, file: locatorOf(f), placement: at });
    for (const a of inside) assemblies.push({ ...a, id: prefix + a.id, label: `${label}/${a.label}`, file: joinedPath(dir, a.file) });
    const own = Object.values(flat.features).filter((g) => g.type !== "externalPart");
    const isMember = (k: string) => flat.features[k]?.type === "externalPart";
    // What a placed assembly's own linking stated of its members' bodies sits under their ids (`<member>/<id>`, any
    // depth): it is the member's, and goes where the member goes, as the member's own entry does.
    const ofMember = (k: string) => k.includes("/") && isMember(k.slice(0, k.indexOf("/")));
    // What the placement leaves out (`omit`) and moves (`moves`), each by an id, a name or a part number its file
    // gives it. What its file says of a thing left out goes with it.
    const memberIds = (g: ExternalPartRef) => {
      const file = placedFile(placed, g);
      return [g.id, g.name, flat.bodyMeta?.[g.id]?.engineering?.partNumber, file ? statedPart(file)?.partNumber : undefined];
    };
    // A placed assembly's id names its members, as it does in a check's `bodies` (CORE-59): `pallet` is `pallet/*`.
    const named = (selector: string, ids: readonly (string | undefined)[]) => {
      const one = selectorPattern(selector), under = selectorPattern(`${selector.trim()}/*`);
      return ids.some((x) => !!x && (one.test(x) || under.test(x)));
    };
    // A selector that names nothing of the file is an error, not a no-op: a placement that keeps what it means to leave
    // out is checked and costed with it (CORE-59).
    const nameable = [
      ...live(flat).flatMap(memberIds),
      ...own.flatMap((g) => [g.id, g.name]),
      ...Object.entries(flat.bodyMeta ?? {}).flatMap(([k, m]) => [k, m.name, m.engineering?.partNumber]),
      ...Object.values(flat.standardParts ?? {}).map((s) => s.designation),
      ...(flat.fasteners ?? []).flatMap((s) => [s.id, `${s.id}.washer`, `${s.id}.nut`]),
      ...(flat.items ?? []).flatMap((it) => [it.id, it.name, it.engineering?.partNumber]),
    ];
    const nothing = [...(f.omit ?? []).map((o) => ["omit", o] as const), ...(f.moves ?? []).map((m) => ["moves", m.body] as const)].filter(([, sel]) => !named(sel, nameable));
    if (nothing.length)
      throw new Error(`${f.id}: ${nothing.map(([what, sel]) => `${what} names ${JSON.stringify(sel)}`).join("; ")}, and ${locatorOf(f)} has nothing called that (a body, a placed file or a fastener stack, by the id or name its file gives it, or a part number)`);
    const gone = new Set<string>();
    const leaves = (ids: (string | undefined)[]) => {
      const out = (f.omit ?? []).some((o) => named(o, ids));
      if (out) for (const x of ids) if (x) gone.add(x);
      return out;
    };
    const members = live(flat).filter((g) => !leaves(memberIds(g)));
    for (const g of own) leaves([g.id, g.name]);
    for (const [k, m] of Object.entries(flat.bodyMeta ?? {})) if (!isMember(k)) leaves([k, m.name, m.engineering?.partNumber]);
    const isGone = (ref: string) => gone.has(ref) || (f.omit ?? []).some((o) => named(o, [ref]));
    // A stack goes with a part it holds: the screws of a deck a station replaces are the station's to state.
    const stacks = (flat.fasteners ?? []).filter((s) => !leaves([s.id]) && ![...s.clamped, ...(s.receiver ? [s.receiver] : [])].some(isGone));
    const moveOf = (ids: readonly (string | undefined)[]) => f.moves?.find((m) => named(m.body, ids))?.placement;
    // The ids, names and part number of what a selector of the placed file names: a member, else one of its own bodies.
    const heldIds = (sel: string): (string | undefined)[] => {
      const member = live(flat).find((g) => g.id === sel || g.name === sel);
      if (member) return memberIds(member);
      const body = own.find((g) => g.id === sel || g.name === sel)?.id ?? Object.entries(flat.bodyMeta ?? {}).find(([, m]) => m.name === sel)?.[0] ?? sel;
      const meta = flat.bodyMeta?.[body];
      return [sel, body, own.find((g) => g.id === body)?.name, meta?.name, meta?.engineering?.partNumber];
    };
    // A body it makes itself is one placed body under the placement's id; of several, each is `<placement>/<id>` (the
    // rebuild keeps each body of a placed file: `ui/model/rebuild.ts`).
    const makesBodies = own.some((g) => g.type !== "sketch" && g.type !== "datumPlane" && !g.suppressed);
    const ownMeta = Object.entries(flat.bodyMeta ?? {}).filter(([k]) => !isMember(k) && !ofMember(k) && !isPieceOf(flat, k) && !gone.has(k));
    // A reference the placed file makes (an id or a name of one of its bodies, a part number, a glob) names here what it
    // names there: a member by its new id, else the same selector under the placement (design-checks `selects`).
    const ownIds = new Map<string, string>();
    for (const g of own) if (g.name) ownIds.set(g.name, g.id);
    for (const [k, m] of ownMeta) if (m.name) ownIds.set(m.name, k);
    const moved = (ref: string): string => {
      const member = members.find((g) => g.id === ref || g.name === ref);
      return prefix + (member ? member.id : (ownIds.get(ref) ?? ref));
    };
    for (const g of members) {
      const shift = moveOf(memberIds(g));
      features[prefix + g.id] = {
        ...g,
        id: prefix + g.id,
        name: `${label}/${g.name || g.id}`,
        placement: placementCompose(at, shift ? placementCompose(shift, placementOf(g)) : placementOf(g)),
        // The file is found by the name its own placement gave it; its path is read from this document's folder.
        ...(g.fileName || g.path ? { fileName: g.fileName ?? g.path, path: joinedPath(dir, locatorOf(g)) } : {}),
      };
    }
    if (!live(flat).length && !flat.fasteners?.length) features[id] = f;
    else if (makesBodies) {
      // Its own bodies without its members and its stacks, which are placed here each on its own.
      const file = `${locatorOf(f)}#own`;
      const ownDoc: ThreeDDocument = {
        ...flat,
        features: Object.fromEntries(own.map((g) => [g.id, g])),
        bodyMeta: Object.fromEntries(ownMeta),
        // Its checks stay: the checks read them to know what its own fits cover where it is placed (CORE-61). They run
        // as the placing document's (`<placement>/<id>`, below), not as this document's.
        fasteners: [], items: [], accepted: [], permitted: [], checks: flat.checks ?? [], library: [], products: [], isAssembly: false,
      };
      extra[linkedModelCacheKey({ id: f.id, fileName: file, importer: "3d", inputs: f.inputs })] = ownDoc;
      features[id] = { ...f, fileName: file, importer: "3d", path: undefined, fileId: undefined };
    }
    if (makesBodies) {
      const part = statedPart({ ...flat, bodyMeta: Object.fromEntries(ownMeta) });
      // A file whose bodies move against each other (a joint between two of them: a servo's horn on its case) or that
      // draws bodies that are not the part (`process: "reference"`: a plug's keep-out, a fit proxy) is not one solid:
      // fused, the joint would move the part against itself and a keep-out would be the part's own material.
      const notOneSolid = (flat.dynamics?.joints ?? []).some((j) => j.a && j.b && ownMeta.some(([k]) => k === j.a) && ownMeta.some(([k]) => k === j.b))
        || ownMeta.some(([, m]) => m.engineering?.process === "reference");
      if (part && !notOneSolid && !bodyMeta[id]?.engineering) bodyMeta[id] = { ...bodyMeta[id], engineering: rebasedEngineering(part, dir) };
      // A placement that is not one part keeps each of its file's bodies, under `<placement>/<id>`: what its file states
      // of each goes there. Each is named under the placement too (`<placement name>/<the name its file gives it>`,
      // else the id its file gives it): two bodies of one placed file never share the placement's name (ROUTER-04).
      if (!bodyMeta[id]?.engineering)
        for (const [k, m] of ownMeta) bodyMeta[prefix + k] = { ...untransformed(rebasedMeta(m, dir)), name: `${label}/${m.name ?? bodyName(flat, { id: k, featureIds: [k] })}`, ...bodyMeta[prefix + k] };
    }
    // A member's name is under the placement's too (`Cell/Tile/Board`), as its feature's is.
    for (const [k, m] of Object.entries(flat.bodyMeta ?? {}))
      if (isMember(k) || (ofMember(k) && !isGone(k.slice(0, k.indexOf("/")))) || isPieceOf(flat, k))
        bodyMeta[prefix + k] = { ...untransformed(rebasedMeta(m, dir)), ...(isMember(k) && m.name ? { name: `${label}/${m.name}` } : {}), ...bodyMeta[prefix + k] };
    for (const [k, s] of Object.entries(flat.standardParts ?? {})) if (isMember(k)) standardParts[prefix + k] = s;
    for (const s of stacks) {
      // Its `<library>` lines price its own pieces: a piece one of them matches carries that line's data here.
      let pieces: { id: string; designation: string; role: string }[] = [];
      try {
        pieces = fastenerSpec(s).pieces;
      } catch {
        // A stack the library cannot place fails the build under its id.
      }
      for (const piece of pieces)
        if (!bodyMeta[prefix + piece.id]?.engineering && libraryLine(flat, s, piece))
          bodyMeta[prefix + piece.id] = { ...bodyMeta[prefix + piece.id], engineering: rebasedEngineering(fastenerPieceData(flat, s, piece).engineering, dir) };
      // A stack moves with what it holds when one move moves all of it (a lid's screws with the lid); a stack between
      // a moved body and one that stays stays where its file puts it.
      const held = [...s.clamped, ...(s.receiver ? [s.receiver] : [])].map((sel) => moveOf(heldIds(sel)));
      const shift = held[0] && held.every((m) => m === held[0]) ? held[0] : undefined;
      const local = shift ? { ...shift, scale: 1, scaleXYZ: undefined } : identityPlacement();
      const axis = placementRotate(local.quaternion, s.axis ?? [0, 0, -1]);
      fasteners.push({
        ...s,
        id: prefix + s.id,
        at: placementApply({ ...at, scale: 1, scaleXYZ: undefined }, placementApply(local, s.at)),
        axis: placementRotate(at.quaternion, axis),
        corner: placementRotate(at.quaternion, placementRotate(local.quaternion, fastenerCorner(s.axis ?? [0, 0, -1], s.corner))),
        clamped: s.clamped.map(moved),
        ...(s.receiver ? { receiver: moved(s.receiver) } : {}),
      });
    }
    for (const it of (flat.items ?? []).filter((it) => !leaves([it.id, it.name, it.engineering?.partNumber]))) items.push({ ...it, id: prefix + it.id, ...(it.ref ? { ref: joinedPath(dir, it.ref) } : {}), ...(it.engineering ? { engineering: rebasedEngineering(it.engineering, dir) } : {}) });
    for (const a of (flat.accepted ?? []).filter((a) => !isGone(a.body) && !(a.other !== undefined && isGone(a.other)))) accepted.push({ ...a, id: prefix + a.id, body: moved(a.body), ...(a.other !== undefined ? { other: moved(a.other) } : {}) });
    for (const p of (flat.permitted ?? []).filter((p) => !isGone(p.body))) permitted.push({ ...p, id: prefix + p.id, body: moved(p.body) });
    // A joint goes with what it joins: a body left out, or a body under a placement left out.
    const left = (sel: string) => isGone(sel) || heldIds(sel).some((x) => !!x && isGone(x)) || [...gone].some((g) => sel.startsWith(`${g}/`));
    const leftJoint = (j: DynamicsJoint) => left(j.a) || (j.b !== undefined && left(j.b));
    // A `moves` entry that moves only a joint's `a` along the joint shifts the joint's values by what it moves: its
    // limits, and a value a sweep holds it at or a joint requires of it, so each still names the pose its file means.
    const shiftOf = (j: DynamicsJoint | undefined): number => {
      if (!j?.limits) return 0;
      const aMove = moveOf(heldIds(j.a));
      const bMove = j.b === undefined ? undefined : moveOf(heldIds(j.b));
      return (aMove && !bMove ? jointValueOf(j, aMove) : undefined) ?? 0;
    };
    const jointOf = (id: string) => flat.dynamics?.joints?.find((j) => j.id === id);
    for (const c of flat.checks ?? []) {
      if (c.bodies?.length && c.bodies.every(isGone)) continue;
      // A check of a file placed in this one goes with that placement, and a sweep with the joint it moves.
      const under = c.id.lastIndexOf("/");
      if (under > 0 && left(c.id.slice(0, under))) continue;
      const swept = (c.sweep?.joints ?? []).map((id) => flat.dynamics?.joints?.find((j) => j.id === id));
      if (swept.some((j) => j && leftJoint(j))) continue;
      const device = c.options?.device;
      checks.push({
        ...c,
        id: prefix + c.id,
        ...(c.bodies ? { bodies: c.bodies.filter((s) => !isGone(s)).map(moved) } : {}),
        ...(c.against ? { against: c.against.map(moved) } : {}),
        ...(c.pair ? { pair: c.pair.map(moved) } : {}),
        ...(c.sweep ? {
          sweep: {
            ...c.sweep,
            joints: c.sweep.joints.map((j) => prefix + j),
            ...(c.sweep.with ? { with: Object.fromEntries(Object.entries(c.sweep.with).map(([k, v]) => [prefix + k, v - shiftOf(jointOf(k))])) } : {}),
          },
        } : {}),
        // A ref its file makes is read from its file's folder: here, that folder's path joined before it.
        ...(typeof device === "string" && !ADDRESS.test(device) ? { options: { ...c.options, device: joinedPath(dir, device) } } : {}),
      });
    }
    const rigid = { ...at, scale: 1, scaleXYZ: undefined };
    for (const j of flat.dynamics?.joints ?? []) {
      if (leftJoint(j)) continue;
      const aMove = moveOf(heldIds(j.a));
      const bMove = j.b === undefined ? undefined : moveOf(heldIds(j.b));
      // The joint's frame is its `b`'s: it moves with a move of `b`, then with the placement.
      const frame = bMove ? { ...bMove, scale: 1, scaleXYZ: undefined } : identityPlacement();
      const point = (p: readonly number[]) => placementApply(rigid, placementApply(frame, p as [number, number, number]));
      const direction = (v: readonly number[]) => placementRotate(at.quaternion, placementRotate(frame.quaternion, v as [number, number, number]));
      const ref = (r: DynamicsJoint["refA"]) => r && { ...r, point: point(r.point), ...(r.direction ? { direction: direction(r.direction) } : {}) };
      const shift = aMove && !bMove && j.limits ? jointValueOf(j, aMove) : undefined;
      const required = (k: string, v: number | [number, number]) => {
        const by = shiftOf(jointOf(k));
        return [prefix + k, typeof v === "number" ? v - by : ([v[0] - by, v[1] - by] as [number, number])] as const;
      };
      joints.push({
        ...j,
        id: prefix + j.id,
        a: moved(j.a),
        ...(j.b !== undefined ? { b: moved(j.b) } : {}),
        anchor: point(j.anchor),
        axis: direction(j.axis ?? [0, 0, 1]),
        ...(j.refA ? { refA: ref(j.refA) } : {}),
        ...(j.refB ? { refB: ref(j.refB) } : {}),
        ...(shift !== undefined ? { limits: [j.limits![0] - shift, j.limits![1] - shift] as [number, number] } : {}),
        ...(j.requires ? { requires: Object.fromEntries(Object.entries(j.requires).map(([k, v]) => required(k, v))) } : {}),
        ...(j.actuator?.name ? { actuator: { ...j.actuator, name: prefix + j.actuator.name } } : {}),
      });
    }
  }
  // What this document says of a placed assembly's member by its bare name (`receiver="base"` for `sub_a/base`) names
  // that member, when the name is no body's of this document and ends exactly one member's id or name.
  const pieces = new Set(fasteners.flatMap((s) => [s.id, `${s.id}.washer`, `${s.id}.nut`]));
  const known = new Set<string>();
  for (const [k, g] of Object.entries(features)) if (!k.includes("/")) (known.add(k), g.name && known.add(g.name));
  for (const [k, m] of Object.entries(bodyMeta)) {
    if (!k.includes("/")) (known.add(k), m.name && known.add(m.name));
    if (m.engineering?.partNumber) known.add(m.engineering.partNumber);
  }
  for (const f of live(doc)) {
    const file = placedFile(placed, f);
    const pn = file ? statedPart(file)?.partNumber : undefined;
    if (pn) known.add(pn);
  }
  const nested = [
    ...Object.entries(features).filter(([k, g]) => k.includes("/") && g.type === "externalPart").map(([k, g]) => [k, g.name] as const),
    ...Object.entries(bodyMeta).filter(([k]) => k.includes("/") && !pieces.has(k)).map(([k, m]) => [k, m.name] as const),
  ];
  const bare = (sel: string): string => {
    if (known.has(sel) || /[/*]/.test(sel)) return sel;
    const last = (x: string | undefined) => x?.slice(x.lastIndexOf("/") + 1);
    const hits = [...new Set(nested.filter(([k, name]) => last(k) === sel || last(name) === sel).map(([k]) => k))];
    return hits.length === 1 ? hits[0]! : sel;
  };
  // This document's own entries are the first of each list; the placed files' come after them, already named.
  const mine = (list: unknown[] | undefined) => list?.length ?? 0;
  if (nested.length) {
    fasteners.splice(0, mine(doc.fasteners), ...(doc.fasteners ?? []).map((s) => ({ ...s, clamped: s.clamped.map(bare), ...(s.receiver ? { receiver: bare(s.receiver) } : {}) })));
    accepted.splice(0, mine(doc.accepted), ...(doc.accepted ?? []).map((a) => ({ ...a, body: bare(a.body), ...(a.other !== undefined ? { other: bare(a.other) } : {}) })));
    permitted.splice(0, mine(doc.permitted), ...(doc.permitted ?? []).map((p) => ({ ...p, body: bare(p.body) })));
    joints.splice(0, mine(doc.dynamics?.joints), ...(doc.dynamics?.joints ?? []).map((j) => ({ ...j, a: bare(j.a), ...(j.b !== undefined ? { b: bare(j.b) } : {}) })));
  }
  return {
    doc: {
      ...doc,
      features,
      bodyMeta,
      ...(Object.keys(standardParts).length ? { standardParts } : {}),
      ...(fasteners.length ? { fasteners } : {}),
      ...(items.length ? { items } : {}),
      ...(accepted.length ? { accepted } : {}),
      ...(permitted.length ? { permitted } : {}),
      ...(checks.length ? { checks } : {}),
      ...(joints.length ? { dynamics: { ...doc.dynamics, joints } } : {}),
    },
    extra,
    assemblies,
  };
}

/**
 * EVERY BODY OF AN ASSEMBLY AT DEPTH, as a board's components are joined to it (docs/eda-authoring.md § a part's
 * engineering data): `doc` with its placed files linked ({@link linkedDocument}), each body named and numbered as
 * every answer names it (`./body-names.ts`). A body is listed when the document names it or states its part number
 * (`<body>`), when it is a placement (a placed part: its placement's name, else its id; its part number the
 * assembly's `<body>`, else the one part its file states), or a fastener piece. A placed sub-assembly's members are
 * `<placement>/<member>`, named `<placement name>/<member name>`; a placed file of several parts keeps each body,
 * `<placement>/<id>`. A placement carries `file`: the file it places, by its path from the document's folder.
 */
export function linkedBodyIdentities(doc: ThreeDDocument, placed: PlacedDocuments): BodyIdentity[] {
  const linked = linkedDocument(doc, placed).doc;
  const meta = linked.bodyMeta ?? {};
  const out = new Map<string, BodyIdentity>();
  const add = (id: string, file?: string) => {
    if (out.has(id)) return;
    const body = { id, featureIds: [id] };
    const partNumber = bodyPartNumber(linked, body);
    out.set(id, { id, name: bodyName(linked, body), ...(partNumber ? { partNumber } : {}), ...(file ? { file } : {}) });
  };
  for (const [id, m] of Object.entries(meta)) if (m.name?.trim() || m.engineering?.partNumber) add(id, fileOf(linked.features[id]));
  for (const f of live(linked)) {
    // A component's model body is its placement's (`component`); a placement split into its file's bodies is them.
    if (f.component) continue;
    const split = Object.keys(meta).some((k) => k.startsWith(`${f.id}/`) && linked.features[k]?.type !== "externalPart");
    if (!split) add(f.id, fileOf(f));
  }
  for (const spec of fastenerSpecs(linked.fasteners).specs) for (const piece of spec.pieces) add(piece.id);
  return [...out.values()];
}

/** The file a placement places (a placed file's own bodies are read under `<file>#own`), or undefined. */
const fileOf = (f: ThreeDDocument["features"][string] | undefined): string | undefined => {
  if (f?.type !== "externalPart") return undefined;
  const at = locatorOf(f);
  return at ? at.replace(/#own$/, "") : undefined;
};
