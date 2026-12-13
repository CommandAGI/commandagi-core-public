/**
 * THE RESULT CONTRACT: what each body and each product of a 3D document is, and which edit made it
 * (docs/formats.md § the result contract).
 *
 * An edit is drawn before its exact build lands: from a prediction, from a mesh boolean of the display meshes, or by
 * keeping the last good build while the new one fails or waits. A person may look at such a frame. A program that makes
 * an artifact or a measurement from it may not: a STEP file, a check report or a measured mass of a predicted shape
 * says nothing of the difference. So every result here says what it is (its state) and the document revision that made
 * it, per body and per product, and a consumer states what it needs. A preview or a last good result never satisfies a
 * consumer that needs an exact one.
 *
 * Revisions: the store gives each edit of the document the next number (`ResultStates.revision`). A build answers the
 * revision it was asked for. An answer of a revision older than the newest one acknowledged is dropped.
 *
 * Pure data: no kernel, no DOM.
 */
import type { Feature, ThreeDDocument } from "./types";
import { featureDependencies } from "./feature-graph";

/**
 * What one result is.
 *
 * - `exact`: made by the B-rep kernel from the document at its revision.
 * - `display`: triangles to look at, not an exact result of their revision (a body of a failed build, partial
 *   geometry drawn to look at and repair). A mesh body's triangles are its exact shape: they are `exact`.
 * - `provisional`: drawn from a prediction (a delete, a move, an affine parameter change) or a mesh boolean, before the
 *   exact build of its revision lands; or the page's draft before a document's first answer (`how: "draft"`).
 * - `lastGood`: an exact result of an older revision, kept while the newer one is pending or failed; or a share's last
 *   build, drawn while the build of the files as they are runs (`staleResults`).
 * - `pending`: asked for, not answered yet.
 * - `failed`: the build of its revision could not make it (`error` says why).
 */
export type ResultState = "exact" | "display" | "provisional" | "lastGood" | "pending" | "failed";

/**
 * What a consumer asks for.
 *
 * - `display`: triangles to draw.
 * - `brep`: the exact shape (to build on, to measure, to pick its faces).
 * - `mass`: volume, area, centre of mass and inertia.
 * - `checks`: the design checks' report (document-wide).
 * - `export`: a file made from the body (STEP, IGES, a mesh at a chosen quality).
 */
export type ResultProduct = "display" | "brep" | "mass" | "checks" | "export";

/**
 * How a provisional result was drawn. `draft`: what the page drew alone before the first answer of a document (its
 * sketches, its meshes, the placed files it has loaded: `rebuildBeforeServer`).
 */
export type ProvisionalHow = "removed" | "moved" | "predicted" | "mesh-boolean" | "kept" | "draft";

/** One result: its state and the revision that made it. */
export interface ProductResult {
  state: ResultState;
  /** The document revision whose build (or prediction) made it. For `lastGood`: the older revision it is exact for. */
  revision: number;
  /** Why, for `failed`. */
  error?: string;
  /** How, for `provisional`. */
  how?: ProvisionalHow;
}

/** The newest result of each state, for one product of one body (or of the document). */
export type ProductLedger = Partial<Record<ResultState, ProductResult>>;

/** One body's results. */
export interface BodyResults {
  id: string;
  /** The features that made the body (its lineage), as its newest build or prediction says. */
  featureIds: string[];
  /**
   * A fastener's piece (no feature made it): the bodies its stack bears on, as the build that made it says. An edit
   * that reaches one of them reaches the piece (it is seated on them again).
   */
  bearsOn?: string[];
  products: Partial<Record<ResultProduct, ProductLedger>>;
}

/** The results of one document: per body and per document-wide product. */
export interface ResultStates {
  /** The newest revision the store gave an edit: the document on screen. */
  revision: number;
  /** The newest revision a build answered (exact, or failed). An answer of an older one is dropped. */
  acknowledged: number;
  bodies: Record<string, BodyResults>;
  /** Products of the document as a whole (`checks`, `export` of every body). */
  document: Partial<Record<ResultProduct, ProductLedger>>;
}

/**
 * A consumer's statement of what it needs: "the exact BRep of body X at revision ≥ r", "the display mesh of all".
 */
export interface ProductRequest {
  product: ResultProduct;
  /** One body by id. Absent: every body (and, for `checks` and `export`, the document's own result). */
  body?: string;
  /** The oldest revision that serves. Default: `ResultStates.revision`, the document on screen. */
  atLeast?: number;
  /** Whether only an exact result serves. Default: true for every product but `display`. */
  exact?: boolean;
}

/** What a request is answered: the results that serve it, or why none does. */
export type RequestAnswer =
  | { ok: true; results: { body?: string; result: ProductResult }[] }
  | {
      ok: false;
      /** The body that does not serve (absent: the document's own result, or no body at all). */
      body?: string;
      /** What it is instead: its newest state, or `none` when nothing of it is known. */
      state: ResultState | "none";
      revision?: number;
      error?: string;
    };

// ─── The ledger ───────────────────────────────────────────────────────────────────────────────────────────────


/** The products a body has. */
const BODY_PRODUCTS: readonly ResultProduct[] = ["display", "brep", "mass", "export"];
/** The products the document has as a whole. */
const DOCUMENT_PRODUCTS: readonly ResultProduct[] = ["checks", "export"];
/** The products only an exact result makes: a provisional draw leaves them pending. */
const EXACT_ONLY: readonly ResultProduct[] = ["brep", "mass", "export"];

/** Which state wins between two results of one revision: the more final one. */
const RANK: Record<ResultState, number> = { exact: 6, provisional: 5, display: 4, failed: 3, pending: 2, lastGood: 1 };

/** No document yet: revision 0, nothing answered. */
export function emptyResults(): ResultStates {
  return { revision: 0, acknowledged: 0, bodies: {}, document: {} };
}

/** The newest result of a ledger: the one of the highest revision, the more final state on a tie. */
export function newestResult(ledger: ProductLedger | undefined): ProductResult | undefined {
  let best: ProductResult | undefined;
  for (const r of Object.values(ledger ?? {}))
    if (r && (!best || r.revision > best.revision || (r.revision === best.revision && RANK[r.state] > RANK[best.state]))) best = r;
  return best;
}

/** `ledger` with `r` as its newest of `r.state`, and the last good exact kept beside a newer pending or failed result. */
function put(ledger: ProductLedger | undefined, r: ProductResult): ProductLedger {
  const out: ProductLedger = { ...ledger, [r.state]: r };
  if ((r.state === "pending" || r.state === "failed" || r.state === "provisional") && out.exact && out.exact.revision < r.revision)
    out.lastGood = { ...out.exact, state: "lastGood" };
  return out;
}

/** `ledger` with `r` (exact or display) and every result of its revision or older dropped. */
function settle(ledger: ProductLedger | undefined, r: ProductResult): ProductLedger {
  const out: ProductLedger = {};
  for (const [state, old] of Object.entries(ledger ?? {}) as [ResultState, ProductResult][])
    if (old.revision > r.revision && state !== "lastGood") out[state] = old;
  out[r.state] = r;
  return out;
}

const mapBodies = (states: ResultStates, f: (b: BodyResults) => BodyResults | null): Record<string, BodyResults> => {
  const out: Record<string, BodyResults> = {};
  for (const [id, b] of Object.entries(states.bodies)) {
    const next = f(b);
    if (next) out[id] = next;
  }
  return out;
};

/**
 * The next edit: the store gives it `revision` (by default the next number), and every product of the document, and of
 * each body the edit reaches, is pending at it. What each was before stays: its newest exact result is the last good
 * one. `reached`: the features the edit may change (the edited ones and every feature that reads them, `editReach` in
 * the 3D app); a body none of whose features is among them, and that some feature made, keeps its exact results, now
 * the new revision's: its build makes it to the byte as it was (the feature cache keys a step by what it reads). Without
 * `reached`, every body is pending.
 */
export function editResults(states: ResultStates, revision = states.revision + 1, reached?: ReadonlySet<string>): ResultStates {
  if (revision <= states.revision) throw new Error(`a revision only grows: ${revision} after ${states.revision}`);
  const pending = (l: ProductLedger | undefined) => put(l, { state: "pending", revision });
  const products = (ps: Partial<Record<ResultProduct, ProductLedger>>, keys: readonly ResultProduct[]) =>
    Object.fromEntries(keys.map((k) => [k, pending(ps[k])])) as Partial<Record<ResultProduct, ProductLedger>>;
  /** An exact result carried to `revision`, or null when one of the body's products is not exact at the last one. */
  const carried = (b: BodyResults): BodyResults | null => {
    const out: Partial<Record<ResultProduct, ProductLedger>> = {};
    for (const [k, l] of Object.entries(b.products) as [ResultProduct, ProductLedger][]) {
      const exact = l.exact;
      if (!exact || exact.revision !== states.revision || l.pending || l.failed || l.provisional) return null;
      out[k] = { exact: { ...exact, revision } };
    }
    return { ...b, products: out };
  };
  // A body is out of reach when neither its id nor a feature of its lineage is reached. A body no feature made (a
  // fastener's piece) is out of reach only when it says what it bears on, and none of those is reached.
  const named = (b: BodyResults) => reached!.has(b.id) || b.featureIds.some((f) => reached!.has(f));
  const untouched = (b: BodyResults): boolean => {
    if (reached === undefined || named(b)) return false;
    if (b.featureIds.length > 0) return true;
    return !!b.bearsOn && b.bearsOn.every((id) => {
      const on = states.bodies[id];
      return !!on && on.featureIds.length > 0 && !named(on);
    });
  };
  return {
    ...states,
    revision,
    bodies: mapBodies(states, (b) => (untouched(b) && carried(b)) || { ...b, products: products(b.products, Object.keys(b.products) as ResultProduct[]) }),
    document: products(states.document, DOCUMENT_PRODUCTS),
  };
}

/**
 * A provisional draw of `revision`: the bodies it drew (`drawn`) and the bodies it took away (`removed`). Only their
 * `display` becomes provisional; every exact product stays pending until the build of the revision answers. A body
 * the draw did not touch is provisional too (`kept`): its triangles are the last build's, and the draw found that the
 * edit does not reach it, but only the build of the revision makes that exact.
 */
export function provisionalResults(
  states: ResultStates,
  revision: number,
  draw: { drawn?: readonly { id: string; featureIds?: readonly string[]; how: ProvisionalHow }[]; removed?: readonly string[] },
): ResultStates {
  if (revision < states.acknowledged || revision !== states.revision) return states;
  const bodies = { ...states.bodies };
  const mark = (id: string, featureIds: readonly string[] | undefined, how: ProvisionalHow) => {
    const b = bodies[id] ?? { id, featureIds: [...(featureIds ?? [])], products: {} };
    const products = { ...b.products, display: put(b.products.display, { state: "provisional", revision, how }) };
    for (const p of EXACT_ONLY) products[p] = put(products[p], { state: "pending", revision });
    bodies[id] = { ...b, ...(featureIds ? { featureIds: [...featureIds] } : {}), products };
  };
  const touched = new Set([...(draw.drawn ?? []).map((b) => b.id), ...(draw.removed ?? [])]);
  // A body the draw did not touch is drawn as the last build drew it: the draw found that the edit does not reach it. A
  // body already exact at this revision (`editResults` found the edit does not reach it) stays exact.
  for (const b of Object.values(bodies))
    if (!touched.has(b.id) && b.products.display && b.products.display.provisional?.how !== "removed" && b.products.display.exact?.revision !== revision) mark(b.id, undefined, "kept");
  for (const b of draw.drawn ?? []) mark(b.id, b.featureIds, b.how);
  for (const id of draw.removed ?? []) if (bodies[id]) mark(id, undefined, "removed");
  return { ...states, bodies };
}

/**
 * The page's draft of `revision` (`rebuildBeforeServer`: drawn before the first answer, with no kernel): each body it
 * drew is provisional (`how: "draft"`), its exact products pending. A body it did not draw stays as it is (pending: it
 * waits for the build). Unchanged unless `revision` is the document on screen.
 */
export function draftResults(states: ResultStates, revision: number, drawn: readonly { id: string; featureIds: readonly string[] }[]): ResultStates {
  if (revision < states.acknowledged || revision !== states.revision) return states;
  const bodies = { ...states.bodies };
  for (const d of drawn) {
    const b = bodies[d.id] ?? { id: d.id, featureIds: [...d.featureIds], products: {} };
    const products = { ...b.products, display: put(b.products.display, { state: "provisional", revision, how: "draft" }) };
    for (const p of EXACT_ONLY) products[p] = put(products[p], { state: "pending", revision });
    bodies[d.id] = { ...b, products };
  }
  return { ...states, bodies };
}

/**
 * A share's last build drawn (`stale`: the build kept before its files changed, docs/shares.md § the last build while
 * the next one builds). It answers no revision of the document on screen: each body it drew is the last good result
 * of `revision` (older than the one on screen; the store gives the revision before it), drawn and served to a display
 * consumer only, never to an exact one. Every product stays pending until the build of the files as they are answers.
 */
export function staleResults(states: ResultStates, revision: number, drawn: readonly { id: string; featureIds: readonly string[] }[]): ResultStates {
  if (revision >= states.revision) throw new Error(`a share's last build is older than the document on screen: ${revision} at ${states.revision}`);
  const bodies = { ...states.bodies };
  for (const d of drawn) {
    const b = bodies[d.id] ?? { id: d.id, featureIds: [...d.featureIds], products: {} };
    const products = { ...b.products };
    // What is drawn is the last build now: an older exact or provisional draw of the body (the page drew the files as
    // they were) gives way to it, or the body would read as pending over a last good result (an open page of the link
    // follows the edit so, docs/shares.md § the last build while the next one builds).
    const was = products.display ?? {};
    // A body exact at the document on screen (an edit that does not reach it, `editResults`) stays exact.
    if (was.exact && was.exact.revision >= states.revision) continue;
    const older = Math.max(revision, ...[was.exact, was.provisional, was.lastGood].filter((r): r is ProductResult => !!r && r.revision < states.revision).map((r) => r.revision));
    products.display = {
      ...(was.failed ? { failed: was.failed } : {}),
      lastGood: { state: "lastGood", revision: older },
      pending: was.pending && was.pending.revision >= states.revision ? was.pending : { state: "pending", revision: states.revision },
    };
    for (const p of EXACT_ONLY) products[p] = put(products[p], { state: "pending", revision: states.revision });
    bodies[d.id] = { ...b, products };
  }
  return { ...states, bodies };
}

/** What a build answered for one revision. */
export interface BuildAnswer {
  /**
   * Every body it made. `brep: false`: a mesh body, whose triangles are its exact shape; it has no `brep` product.
   */
  bodies: readonly { id: string; featureIds: readonly string[]; brep: boolean; bearsOn?: readonly string[] }[];
  /** The bodies a failed feature reaches, each with its error ({@link bodiesReached}). */
  failed?: Readonly<Record<string, string>>;
  /** The bodies that wait for a placed file not loaded yet. */
  pending?: readonly string[];
  /** The build as a whole (`@commandagi/3d-core/build-status`). */
  status: "built" | "pending" | "failed";
  /** The first failure's message, for the document's own products when `status` is `failed`. */
  error?: string;
}

/**
 * The build of `revision` answered. An answer of a revision older than the newest acknowledged is dropped (`dropped`):
 * answers may arrive out of order, and an older one never takes the place of a newer one. Each body the answer made is
 * exact at `revision` (or `display`, failed or pending, as the answer says), and a body it did not make is gone unless
 * a newer edit drew it.
 */
export function answerResults(states: ResultStates, revision: number, answer: BuildAnswer): { states: ResultStates; dropped: boolean } {
  if (revision < states.acknowledged || revision > states.revision) return { states, dropped: true };
  const bodies: Record<string, BodyResults> = {};
  const pending = new Set(answer.pending ?? []);
  for (const made of answer.bodies) {
    const was = states.bodies[made.id];
    const products: Partial<Record<ResultProduct, ProductLedger>> = { ...was?.products };
    const error = answer.failed?.[made.id];
    if (!made.brep) {
      for (const p of ["display", "mass", "export"] as const) products[p] = settle(products[p], { state: "exact", revision });
      delete products.brep;
    } else if (error !== undefined) {
      products.display = settle(products.display, { state: "display", revision });
      for (const p of EXACT_ONLY) products[p] = put(products[p], { state: "failed", revision, error });
    } else if (pending.has(made.id)) {
      products.display = settle(products.display, { state: "display", revision });
      for (const p of EXACT_ONLY) products[p] = put(products[p], { state: "pending", revision });
    } else for (const p of BODY_PRODUCTS) products[p] = settle(products[p], { state: "exact", revision });
    bodies[made.id] = { id: made.id, featureIds: [...made.featureIds], ...(made.bearsOn ? { bearsOn: [...made.bearsOn] } : {}), products };
  }
  // A body the answer did not make is gone, unless a newer edit drew it: that edit's own answer says.
  for (const [id, b] of Object.entries(states.bodies)) {
    if (bodies[id]) continue;
    const newer = Object.values(b.products).some((l) => Object.values(l ?? {}).some((r) => r && r.revision > revision && r.state === "provisional"));
    if (newer) bodies[id] = b;
  }
  const doc: Partial<Record<ResultProduct, ProductLedger>> = {};
  for (const p of DOCUMENT_PRODUCTS) {
    const l = states.document[p];
    doc[p] =
      answer.status === "built"
        ? settle(l, { state: "exact", revision })
        : answer.status === "failed"
          ? put(l, { state: "failed", revision, error: answer.error ?? "the build failed" })
          : put(l, { state: "pending", revision });
  }
  return { states: { ...states, acknowledged: revision, bodies, document: doc }, dropped: false };
}

/**
 * One body of the build of `revision` arrived before the build is whole (an observe streamed body by body:
 * docs/local-platform.md § the document session, body by body): the rebuild made it final, so its products are exact
 * at `revision`, as the whole answer will say. The document's own products and every other body stay as they are
 * until `answerResults` answers the revision. Dropped (unchanged) for a revision older than the newest acknowledged or
 * newer than the one on screen. `brep: false`: a mesh body (no `brep` product).
 */
export function bodyArrived(states: ResultStates, revision: number, made: { id: string; featureIds: readonly string[]; brep: boolean }): ResultStates {
  if (revision < states.acknowledged || revision > states.revision) return states;
  const was = states.bodies[made.id];
  const products: Partial<Record<ResultProduct, ProductLedger>> = { ...was?.products };
  for (const p of made.brep ? BODY_PRODUCTS : (["display", "mass", "export"] as const)) products[p] = settle(products[p], { state: "exact", revision });
  if (!made.brep) delete products.brep;
  return { ...states, bodies: { ...states.bodies, [made.id]: { id: made.id, featureIds: [...made.featureIds], ...(was?.bearsOn ? { bearsOn: was.bearsOn } : {}), products } } };
}

/**
 * The build of `revision` failed as a whole (no answer): every exact product of every body and of the document is
 * failed at it with `error`, and each keeps its last good result, which is drawn in place of a provisional draw. Dropped as {@link answerResults} drops an old answer.
 */
export function failResults(states: ResultStates, revision: number, error: string): { states: ResultStates; dropped: boolean } {
  if (revision < states.acknowledged || revision > states.revision) return { states, dropped: true };
  // What a provisional draw of this revision drew gives way to the last good result: that is what is drawn now.
  const fail = (l: ProductLedger | undefined) => {
    const out = put(l, { state: "failed", revision, error });
    if (out.provisional && out.provisional.revision <= revision) delete out.provisional;
    return out;
  };
  const bodies = mapBodies(states, (b) => ({
    ...b,
    products: Object.fromEntries(Object.entries(b.products).map(([p, l]) => [p, fail(l)])) as BodyResults["products"],
  }));
  const document = Object.fromEntries(DOCUMENT_PRODUCTS.map((p) => [p, fail(states.document[p])])) as ResultStates["document"];
  return { states: { ...states, acknowledged: revision, bodies, document }, dropped: false };
}

/** Whether `r` serves a request for `product` that needs an exact result (`exact`) at `atLeast` or newer. */
function serves(r: ProductResult | undefined, exact: boolean, atLeast: number): r is ProductResult {
  if (!r || r.revision < atLeast) return false;
  return exact ? r.state === "exact" : r.state !== "pending" && r.state !== "failed";
}

/** The result of a ledger that serves, the newest first. */
function servedBy(ledger: ProductLedger | undefined, exact: boolean, atLeast: number): ProductResult | undefined {
  if (exact) return serves(ledger?.exact, true, atLeast) ? ledger!.exact : undefined;
  const drawable = (["exact", "provisional", "display", "lastGood"] as const).map((s) => ledger?.[s]).filter((r) => serves(r, false, atLeast));
  return newestResult(Object.fromEntries(drawable.map((r) => [r!.state, r])) as ProductLedger);
}

/**
 * Answer a consumer's request. An exact request (the default for every product but `display`) is served only by an
 * exact result of its revision or newer, by default the document on screen: a provisional, a display or a last good
 * result never serves it. A failing answer names the body and what it is instead.
 */
export function resolveRequest(states: ResultStates, request: ProductRequest): RequestAnswer {
  const exact = request.exact ?? request.product !== "display";
  const atLeast = request.atLeast ?? (exact ? states.revision : 0);
  const results: { body?: string; result: ProductResult }[] = [];
  const refuse = (ledger: ProductLedger | undefined, body?: string): RequestAnswer => {
    const r = newestResult(ledger);
    return { ok: false, ...(body !== undefined ? { body } : {}), state: r?.state ?? "none", ...(r ? { revision: r.revision } : {}), ...(r?.error ? { error: r.error } : {}) };
  };
  if (request.body === undefined && DOCUMENT_PRODUCTS.includes(request.product)) {
    const l = states.document[request.product];
    const r = servedBy(l, exact, atLeast);
    if (!r) return refuse(l);
    results.push({ result: r });
  }
  if (BODY_PRODUCTS.includes(request.product)) {
    const ids = request.body !== undefined ? [request.body] : Object.keys(states.bodies).sort();
    for (const id of ids) {
      const l = states.bodies[id]?.products[request.product];
      // A body taken away by a provisional draw is not drawn: a display request passes over it.
      if (!exact && request.body === undefined && newestResult(l)?.how === "removed") continue;
      const r = servedBy(l, exact, atLeast);
      if (!r) return refuse(l, id);
      results.push({ body: id, result: r });
    }
  }
  return { ok: true, results };
}

/**
 * What the viewport says of a body: the state of what it draws when that is of the document on screen (with how, for a
 * provisional one), else `failed` (the build of the revision failed), `lastGood` with its revision (what is drawn is
 * only a last good result: a share's last build, `staleResults`) or `pending` (it has not answered), with the older
 * result still drawn.
 */
export function shownState(states: ResultStates, body: string): { state: ResultState | "none"; how?: ProvisionalHow; revision?: number } {
  const b = states.bodies[body];
  if (!b) return { state: "none" };
  const display = b.products.display;
  const drawn = servedBy(display, false, 0);
  if (drawn && drawn.revision >= states.revision && drawn.state !== "lastGood") return { state: drawn.state, ...(drawn.how ? { how: drawn.how } : {}) };
  const failed = Object.values(b.products).some((l) => l?.failed && l.failed.revision >= states.revision);
  if (failed) return { state: "failed" };
  if (drawn?.state === "lastGood") return { state: "lastGood", revision: drawn.revision };
  return { state: drawn || display?.pending ? "pending" : "none" };
}

/** Whether a feature that names nothing reads every body before it: not one that makes a new body, nor a sketch. */
const readsEvery = (f: Feature): boolean => (f as { operation?: string }).operation !== "new" && f.type !== "sketch";

/**
 * The bodies a failed feature reaches: the bodies made by what it names (its operands, its sketch, its consumed
 * bodies), or every body when it names none and reads every body before it (a boolean or a fillet that names no
 * operand), and any body whose lineage holds it. Each is given the feature's error.
 */
export function bodiesReached(
  doc: ThreeDDocument,
  errors: Readonly<Record<string, string>>,
  bodies: readonly { id: string; featureIds: readonly string[] }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [fid, message] of Object.entries(errors)) {
    const f = doc.features[fid] as Feature | undefined;
    const named = f ? new Set<string>([...featureDependencies(f), ...(f.consumes ?? [])]) : new Set<string>();
    for (const b of bodies) {
      if (out[b.id] !== undefined) continue;
      const lineage = b.featureIds;
      if (lineage.includes(fid) || (f && named.size === 0 && readsEvery(f)) || lineage.some((id) => named.has(id))) out[b.id] = message;
    }
  }
  return out;
}
