/**
 * WHAT A BODY IS CALLED (docs/formats.md § part names in STEP).
 *
 * A rebuild names a body by the feature that made it (`base`, `split:2`) or, for a placed part, by the placement's
 * id. Neither is always what a person calls the part. The name, first found:
 *
 *   1. the name the document gives the body (`<body id=… name=…>`, `bodyMeta`; by the body's id, a feature of its
 *      lineage, or the code part that made it: `engineering.ts` `bodyMetaOf`);
 *   2. the name of the placement, when the body is a placed part (`<externalPart name="M3 screw">`);
 *   3. the name of the feature that started the body (the first of its lineage that the document holds);
 *   4. for a piece of a fastener stack (`<fastener>`), its designation ("ISO 4762 M6×20");
 *   5. the id the document gives the body ({@link declaredBodyId}).
 *
 * Every answer about a body names it the same way ({@link bodyIdentities}): the checks' findings, `threed observe`,
 * the bill of materials, a STEP file and a diff. Its `id` is the document's (`<body id>`, a placement's id, a fastener
 * stack's), with the rebuild's id beside it as `rebuildId` where the two differ. Its part number is
 * {@link bodyPartNumber}.
 *
 * Pure: no kernel.
 */
import { resolveBodyMeta } from "./conductor";
import { bodyMetaOf, fastenerPieceData } from "./engineering";
import { fastenerSpecs, type FastenerPiece, type FastenerSpec } from "./fasteners";
import { standardDesignation } from "./standard-parts";
import type { ThreeDDocument } from "./types";

export interface NamedBody {
  id: string;
  featureIds: readonly string[];
}

/** A selector as a pattern: the whole text, `*` matching any text, any case. */
export const selectorPattern = (selector: string): RegExp =>
  new RegExp(`^${selector.trim().split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");

/**
 * Whether a selector names one body of a rebuild of `doc` as that document does: by an id it gives the body (its
 * `<body id>`, a feature of its lineage), its name or its part number. A placement's `omit` and `moves` name the
 * bodies of the placed file so.
 */
export function namesBody(selector: string, doc: ThreeDDocument, body: NamedBody): boolean {
  const re = selectorPattern(selector);
  const pn = bodyPartNumber(doc, body);
  return [declaredBodyId(doc, body), body.id, ...body.featureIds, bodyName(doc, body)].some((x) => re.test(x)) || (!!pn && re.test(pn));
}

/** The name of one body of a rebuild of `doc`. */
export function bodyName(doc: ThreeDDocument, body: NamedBody): string {
  const own = resolveBodyMeta(doc, body.id, body.featureIds)?.name ?? bodyMetaOf(doc, body)?.name;
  if (own) return own;
  const placed = doc.features[body.id];
  // A body the rebuild names by its placement is the one part of the placed file: it is the placement's name.
  if (placed?.type === "externalPart" && placed.name) return placed.name;
  // A file of several parts: each of its bodies is `<placement name>/<the id its file gives it>` (ROUTER-04), never
  // the placement's name twice. A placement that is one part is one body under the placement's id, named the
  // placement's name (docs/engineering.md § its bodies).
  for (const id of body.featureIds) {
    const cut = id.indexOf("/");
    const head = cut > 0 ? doc.features[id.slice(0, cut)] : undefined;
    if (head?.type === "externalPart" && body.id.startsWith(`${head.id}/`)) return `${head.name || head.id}/${id.slice(cut + 1)}`;
  }
  for (const id of body.featureIds) {
    const name = doc.features[id]?.name;
    if (name) return name;
  }
  const piece = fastenerPiece(doc, body.id);
  if (piece) return piece.piece.designation;
  return declaredBodyId(doc, body);
}

/** The fastener piece a body is (a screw, its washer, its nut), with its stack. */
export function fastenerPiece(doc: ThreeDDocument, id: string) {
  if (!doc.fasteners?.length) return undefined;
  let byId = PIECES.get(doc.fasteners);
  if (!byId) PIECES.set(doc.fasteners, (byId = new Map(fastenerSpecs(doc.fasteners).specs.flatMap((spec) => spec.pieces.map((piece) => [piece.id, { spec, piece }] as const)))));
  return byId.get(id);
}
// Read once per list of stacks: every body of an assembly asks.
const PIECES = new WeakMap<object, Map<string, { spec: FastenerSpec; piece: FastenerPiece }>>();

/** The id a document gives a body: its own id when the document names it, else the feature of its lineage it does. */
export function declaredBodyId(doc: ThreeDDocument, body: NamedBody): string {
  if (doc.bodyMeta?.[body.id] || fastenerPiece(doc, body.id)) return body.id;
  for (let i = body.featureIds.length - 1; i >= 0; i--) if (doc.bodyMeta?.[body.featureIds[i]!]) return body.featureIds[i]!;
  if (doc.features[body.id]) return body.id;
  return body.featureIds.find((f) => doc.features[f]) ?? body.id;
}

/**
 * A body's part number: a fastener piece's from its own `<body>`, its stack or the first `<library>` it matches
 * (`fastenerPieceData`), else its designation with its grade; any other body's from its data
 * (`<body engineering={{ partNumber }}>`), else its designation, else its standard part's designation.
 */
export function bodyPartNumber(doc: ThreeDDocument, body: NamedBody): string | undefined {
  const piece = fastenerPiece(doc, body.id);
  if (piece) return fastenerPieceData(doc, piece.spec.stack, piece.piece).partNumber;
  const engineering = resolveBodyMeta(doc, body.id, [...body.featureIds])?.engineering ?? bodyMetaOf(doc, body)?.engineering;
  const standard = doc.standardParts?.[body.id] ?? body.featureIds.map((f) => doc.standardParts?.[f]).find(Boolean);
  const pn = (engineering?.partNumber ?? engineering?.designation ?? (standard ? standardDesignation(standard, doc) : undefined))?.trim();
  return pn || undefined;
}

/** A body as every answer names it: the document's id (`rebuildId`: the rebuild's, where it differs), name, part number. */
export interface BodyIdentityOf {
  id: string;
  rebuildId?: string;
  name: string;
  partNumber?: string;
}

/**
 * The bodies of one rebuild as every answer names them. A body's `id` is the one the document gives it when no other
 * body of the rebuild has that id (a feature that makes two bodies), else the rebuild's.
 */
export function bodyIdentities(doc: ThreeDDocument, bodies: readonly NamedBody[]): BodyIdentityOf[] {
  const declared = bodies.map((b) => declaredBodyId(doc, b));
  const count = new Map<string, number>();
  for (const d of declared) count.set(d, (count.get(d) ?? 0) + 1);
  return bodies.map((b, i) => {
    const id = count.get(declared[i]!) === 1 ? declared[i]! : b.id;
    const partNumber = bodyPartNumber(doc, b);
    return { id, ...(id !== b.id ? { rebuildId: b.id } : {}), name: bodyName(doc, b), ...(partNumber ? { partNumber } : {}) };
  });
}
