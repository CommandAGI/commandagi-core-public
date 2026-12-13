/**
 * **A view config is THREE layers, and the document carries exactly ONE of them.**
 * (`docs/records/decisions/2026-09-02-a-view-config-is-three-layers-and-the-document-carries-one-of-them.md`)
 *
 * > "we shold support sharing the view configs because its nice to open a doc and view it with the same
 * > UX you had on your other machine. the view config should be both in the user-level always-present
 * > app config as well as in view config overrides presented as metadata in the Document"
 *
 * | layer | the fact | where it lives |
 * | --- | --- | --- |
 * | **1 user preference** | how *I* like to work, everywhere | the user's app settings (`settings.ts`), org ‹ user |
 * | **2 document-suggested view** | how the AUTHOR means this doc to be opened | **document metadata** — it travels with the file |
 * | **3 my state in this document** | where *I* left off | per-(user, document), synced — NEVER in the file |
 *
 * ```
 *   user preference  →  document-suggested view  →  my saved state for this document
 *        (always)            (initial, ONCE)              (wins once it exists)
 * ```
 *
 * ## The four rules this module exists to make TRUE rather than documented
 *
 * 1. **Layer 2 seeds layer 3 the FIRST time the document is opened, and never again.**
 *    {@link openDocumentView} consults {@link DocumentView} only when there is no saved state. A
 *    suggested view that kept reasserting itself would fight the user on every open; one that never
 *    applied would make authoring it pointless.
 * 2. **An explicit "reset to the document's view" exists** — {@link resetDocumentViewState} — or layer
 *    2 becomes write-only after the first open.
 * 3. **Layer 3 can never enter the file, BY SHAPE.** A {@link DocumentViewState} carries `layer: 3` and
 *    `seededFrom`, and {@link DocumentView} is `.strict()`, so serializing one where the other belongs
 *    is REFUSED by name rather than silently accepted. The only path from layer 3 to layer 2 is
 *    {@link authorDocumentView}, which takes a bare {@link DocumentViewConfig} — the deliberate "save
 *    the current view as the document's view" action, never an implicit capture. And a parsed
 *    {@link DocumentView} is DEEP-FROZEN, so a stray `docView.view.camera = …` throws instead of
 *    quietly making every scroll a document edit.
 * 4. **A view config decides what you LOOK at, never what is COMPUTED.** Which simulation METHOD a
 *    stage asks for is `SolverParams.method` — a document fact with settlement consequences.
 *    **If a field would change a result, it is in the wrong layer.** {@link DocumentViewConfig} is
 *    `.strict()` and small on purpose; {@link COMPUTATIONAL_FIELDS} names the words that must never
 *    appear in it, and `document-view.test.ts` asserts the schema's own keys against that list.
 *
 * Storage is elsewhere and is deliberately NOT a fourth store: layer 3 rides the existing
 * `viewConfig(dir, subject)` mechanism over `home_layouts (ownerScope, subject)` with
 * `ownerScope = "file:<fileId>"` (`deployments/platform/cloudflare/api-worker/src/data/document-view.ts`, docs/product/VIEW_CONFIG.md);
 * layer 1 is the setting `views.defaults` (an entry per surface) in the person's settings.json.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";

// ─── Layer-agnostic vocabulary: the small, DECLARED set ───────────────────────

/**
 * A camera, as a view config may name one. Position + target is the minimum that reproduces a
 * viewpoint; everything else is optional so a 2D surface can carry only what it has.
 */
export const ViewCamera = lazySchema(() => z
  .object({
    position: z.tuple([z.number(), z.number(), z.number()]),
    target: z.tuple([z.number(), z.number(), z.number()]),
    up: z.tuple([z.number(), z.number(), z.number()]).optional(),
    /** Vertical field of view in degrees. Absent ⇒ the surface's own default. */
    fovDeg: z.number().positive().max(179).optional(),
    /** Orthographic rather than perspective. */
    ortho: z.boolean().optional(),
  })
  .strict());
export type ViewCamera = z.infer<typeof ViewCamera>;

/** One panel's presentation state. `open` is the only required half; `size` is px or fraction. */
export const ViewPanel = lazySchema(() => z.object({ open: z.boolean(), size: z.number().optional() }).strict());
export type ViewPanel = z.infer<typeof ViewPanel>;

/**
 * **The whole vocabulary.** Deliberately tiny and `.strict()`: a view config that can express anything
 * becomes a second document. Active mode/tab, layer-or-tag visibility, camera, panel state — and
 * nothing else. Adding a field is a decision, and rule 4 above is the test it has to pass.
 */
export const DocumentViewConfig = lazySchema(() => z
  .object({
    /** The active mode or tab — `"pcb"`, `"schematic"`, `"3d"`. An opaque id owned by the surface. */
    mode: z.string().max(64).optional(),
    /** Layer / tag visibility, keyed by the surface's own ids (`"top-copper"`, `"silkscreen"`). */
    visible: z.record(z.string(), z.boolean()).optional(),
    camera: ViewCamera.optional(),
    /** Panel open/closed + size, keyed by the surface's own panel ids. */
    panels: z.record(z.string(), ViewPanel).optional(),
  })
  .strict());
export type DocumentViewConfig = z.infer<typeof DocumentViewConfig>;

export const EMPTY_VIEW_CONFIG: DocumentViewConfig = {};

/**
 * Words that must NEVER become fields of {@link DocumentViewConfig}, because each one would change a
 * RESULT rather than a picture. A view config decides what you LOOK at; the moment it decides what is
 * COMPUTED, opening a shared document changes its answers and layer 2 has become a second document.
 *
 * This is asserted against the schema's own key set in `document-view.test.ts`, so adding one of them
 * to the object above fails the suite rather than being caught in review.
 */
export const COMPUTATIONAL_FIELDS = [
  "method",
  "solver",
  "protocol",
  "dt",
  "substeps",
  "tolerance",
  "seed",
  "units",
  "precision",
  "material",
  "parameters",
] as const;

// ─── Layer 2 — the document's own suggested view ──────────────────────────────

/**
 * **Layer 2.** What the AUTHOR means this document to be opened as — document metadata, so it travels
 * with the file. In a 3D document this is a slot of its own beside `planes`,
 * `parameters`, `bodyMeta`, `dynamics`, `annotations`, `decals`, `animation`, `assembly`,
 * `fabrication` and `optimization`; a `view` there is the same kind of fact.
 *
 * `.strict()` is load-bearing, not tidiness: it is what makes a {@link DocumentViewState} (layer 3)
 * REFUSED by name if anything ever tries to serialize one into a document.
 */
export const DocumentView = lazySchema(() => z
  .object({ view: DocumentViewConfig })
  .strict());
export type DocumentView = z.infer<typeof DocumentView>;

/**
 * The ONE way to produce a layer-2 view: an explicit, deliberate "save the current view as the
 * document's view". It takes a bare config, so a caller must reach into a state and hand over
 * `state.view` on purpose — there is no overload that takes a {@link DocumentViewState}, and that
 * absence is the mechanism, not an oversight.
 */
export function authorDocumentView(view: DocumentViewConfig): DocumentView {
  return { view: DocumentViewConfig.parse(view) };
}

/**
 * Read a document's `view` metadata. Returns null when the document carries none.
 *
 * REFUSES rather than salvages: an unknown field (the tell of a layer-3 state written into a file, or
 * of a computational field smuggled into a view) throws a ZodError naming the key. A "tolerant" parse
 * here would let exactly the thing this module exists to prevent through silently.
 *
 * The result is DEEP-FROZEN. A document view is read on open and written only by
 * {@link authorDocumentView}; freezing it means an implicit `docView.view.camera = …` on a pan throws
 * in module (strict-mode) code instead of turning every scroll into a document edit.
 */
export function parseDocumentView(raw: unknown): DocumentView | null {
  if (raw === undefined || raw === null) return null;
  return deepFreeze(DocumentView.parse(raw));
}

/** Attach (or replace) a document's layer-2 view on its metadata record, without touching anything else. */
export function withDocumentView<T extends object>(meta: T, view: DocumentView | null): T {
  const next = { ...meta } as T & { view?: DocumentView };
  if (view === null) delete next.view;
  else next.view = DocumentView.parse(view);
  return next;
}

// ─── Layer 3 — one viewer's state in one document ─────────────────────────────

/**
 * **Layer 3.** Where *I* left off in THIS document: camera, active tool's tab, what I collapsed. It is
 * per-(user, document) and synced — that is what makes "the same UX on my other machine" true — and it
 * MUST NOT be in the file. If per-user state leaks into the document, every scroll is a document edit,
 * merge-save has a permanent conflict, and opening a shared board rewrites it.
 *
 * `layer: 3` is not decoration. It is what makes this shape structurally un-storable as a
 * {@link DocumentView}: that schema is `.strict()`, so a state serialized into a document is rejected
 * by NAME (`layer`, `seededFrom`) rather than absorbed.
 */
export interface DocumentViewState {
  readonly layer: 3;
  view: DocumentViewConfig;
  /**
   * The digest of the {@link DocumentView} this state was SEEDED from, or null when the document
   * carried no suggested view at the time. Provenance only — seeding is decided by whether a state
   * EXISTS, never by comparing this digest, because "the author changed the suggested view" must not
   * overwrite where the user left off.
   */
  seededFrom: string | null;
}

/** A stable digest of a document view, for {@link DocumentViewState.seededFrom} provenance. */
export function documentViewDigest(view: DocumentView): string {
  return fnv1a(canonicalJson(view));
}

// ─── The cascade ──────────────────────────────────────────────────────────────

export interface OpenDocumentViewInput {
  /** Layer 1 — how this user likes to work, everywhere. Applies on every open. */
  userPreference?: DocumentViewConfig | null;
  /** Layer 2 — the document's own suggested view, as parsed off its metadata. */
  documentView?: DocumentView | null;
  /** Layer 3 — this user's saved state for THIS document, or null the first time they open it. */
  savedState?: DocumentViewState | null;
}

export interface OpenDocumentViewResult {
  /** What the surface should actually render: layer 1 under layer 3. */
  effective: DocumentViewConfig;
  /** The state to persist (unchanged when one already existed). */
  state: DocumentViewState;
  /** True only on the open that SEEDED the state from the document — i.e. the first one. */
  seeded: boolean;
}

/**
 * Resolve the three layers for one open.
 *
 * **Layer 2 is consulted if and only if there is no saved state.** That is the whole rule, and it is
 * expressed as the presence of layer 3 rather than as a comparison against the document — a digest
 * comparison would re-apply the author's view every time they changed it, which is the failure mode
 * ("your camera position fights you on every open") this layering exists to prevent.
 */
export function openDocumentView(input: OpenDocumentViewInput): OpenDocumentViewResult {
  const saved = input.savedState ?? null;
  const docView = input.documentView ?? null;
  // LAYER 3 NEVER ENTERS THE FILE: nothing below writes to `docView`, and it is frozen anyway.
  const state: DocumentViewState = saved
    ? { layer: 3, view: cloneConfig(saved.view), seededFrom: saved.seededFrom }
    : {
        layer: 3,
        view: cloneConfig(docView?.view ?? EMPTY_VIEW_CONFIG),
        seededFrom: docView ? documentViewDigest(docView) : null,
      };
  return {
    effective: mergeDocumentViewConfig(input.userPreference ?? EMPTY_VIEW_CONFIG, state.view),
    state,
    seeded: !saved,
  };
}

/**
 * Apply a change the user made while looking at the document. Returns a NEW layer-3 state and nothing
 * else — there is no document in scope here, which is the reason a pan cannot become a document edit.
 */
export function applyDocumentViewChange(
  state: DocumentViewState,
  patch: DocumentViewConfig,
): DocumentViewState {
  return {
    layer: 3,
    view: mergeDocumentViewConfig(state.view, DocumentViewConfig.parse(patch)),
    seededFrom: state.seededFrom,
  };
}

/**
 * The explicit **"reset to the document's view"**. Without it layer 2 is write-only after the first
 * open: the author's intended view would be unreachable for anyone who has ever scrolled.
 */
export function resetDocumentViewState(documentView: DocumentView | null): DocumentViewState {
  return {
    layer: 3,
    view: cloneConfig(documentView?.view ?? EMPTY_VIEW_CONFIG),
    seededFrom: documentView ? documentViewDigest(documentView) : null,
  };
}

/**
 * Merge one view config over another, more-specific last.
 *
 * `visible` and `panels` merge KEY-WISE and everything else replaces. That asymmetry is deliberate: a
 * document that suggests showing `top-copper` is saying something about ONE layer, not asserting that
 * every other toggle the user set should be forgotten. A camera or an active tab, by contrast, has no
 * meaningful partial.
 */
export function mergeDocumentViewConfig(
  base: DocumentViewConfig,
  over: DocumentViewConfig,
): DocumentViewConfig {
  const out: DocumentViewConfig = {};
  const mode = over.mode ?? base.mode;
  if (mode !== undefined) out.mode = mode;
  const camera = over.camera ?? base.camera;
  if (camera !== undefined) out.camera = { ...camera };
  if (base.visible || over.visible) out.visible = { ...(base.visible ?? {}), ...(over.visible ?? {}) };
  if (base.panels || over.panels) out.panels = { ...(base.panels ?? {}), ...(over.panels ?? {}) };
  return out;
}

// ─── internals ────────────────────────────────────────────────────────────────

/**
 * A layer-3 state's config must be its OWN object graph, all the way down.
 *
 * This used to be `mergeDocumentViewConfig(EMPTY_VIEW_CONFIG, c)`, whose copies are one level deep: the
 * camera object was cloned but its `position`/`target` TUPLES were shared, and `panels` was a fresh
 * record holding the document's own frozen `ViewPanel` objects. Since `parseDocumentView` deep-freezes,
 * that gave the same code path different mutability depending on how the state arrived — the natural
 * in-place edit `state.view.panels[id].open = false` threw a TypeError on the seeded FIRST open and
 * worked on every later one, which is the worst kind of difference because it only shows up once.
 *
 * Rule 3 in this module's header says layer 3 can never enter the file. Aliasing is the other
 * direction of the same leak: a layer-3 state holding the document's arrays is one careless mutation
 * away from editing the document in memory. `document-view.test.ts` asserts non-identity at every
 * level, so collapsing this back to a shallow copy (or to `return c`) fails the suite.
 */
function cloneConfig(c: DocumentViewConfig): DocumentViewConfig {
  const out: DocumentViewConfig = {};
  if (c.mode !== undefined) out.mode = c.mode;
  if (c.camera !== undefined) {
    const cam = c.camera;
    out.camera = {
      ...cam,
      position: [...cam.position],
      target: [...cam.target],
      ...(cam.up ? { up: [...cam.up] as [number, number, number] } : {}),
    };
  }
  if (c.visible !== undefined) out.visible = { ...c.visible };
  if (c.panels !== undefined) {
    const panels: Record<string, ViewPanel> = {};
    for (const [k, v] of Object.entries(c.panels)) panels[k] = { ...v };
    out.panels = panels;
  }
  return out;
}

/** Key-sorted JSON, so a digest depends on the VALUES and not on key insertion order. */
function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/** FNV-1a/32, hex. Provenance, not security — a short stable id for "which suggested view was this". */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function deepFreeze<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v as Record<string, unknown>))
      deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}
