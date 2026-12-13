/**
 * THE EDITOR SHELL REGISTRY — what is true of an editor SURFACE and of nothing else.
 *
 * ## What left this file, and why
 *
 * This used to be "the decoupling layer between file types and editors": every editor declared
 * `opens: [{kind, capability}]` plus a `nativeKind`, and `fileKinds.ts` separately declared
 * `edit: {mode:"creative", editor}` — one fact, three spellings, two files, two directions.
 * `defaultEditorFor()` performed the join on every call, and `creativeEditorFor()` read only one of the
 * two spellings while `editorsForFile()` read only the other, so they could disagree about the same
 * file. All of it is gone
 * (notes/decisions/2026-08-16-one-relation-app-opens-kind-replaces-documents-and-edit-mode.md).
 *
 * **An editor's file claim is now an edge on its APP** — `AppDef.opens` in
 * `packages/app-<id>/src/app.ts`, the same field every other app uses and the same field a third-party
 * `app.json` normalizes into. That is APPLET_SPEC applied: a fact about ONE app belongs on that app's
 * declaration. It also removed the reason this registry had to be reachable from `core`: the taxonomy
 * moved DOWN into `@commandagi/node-kinds`, so `AppDef` names a `NodeType` directly instead of
 * deferring to a function passed in as a parameter.
 *
 * ## What is left, and why it could not move
 *
 * MODES — the surfaced toolset/panel views an editor renders over one document (Draw's paint/vector/
 * diagram, EDA's pcb/sch/fab, 3D's object/sketch/sculpt). A mode is a fact about the SHELL, not about
 * the app's relationship to a file: it names UI the editor package renders, it is consumed by
 * `useEditorModes` / `ModeSwitcher` in `@commandagi/appkit-ui`, and nothing outside the editor host has
 * any use for it. Pushing it onto `AppDef` would put React-shaped UI vocabulary into the domain model —
 * the same mistake in the opposite direction.
 */

/**
 * The editor SURFACES the host can mount. An editor's id IS its app's id — there is no map between them,
 * and reintroducing one would be a string to itself. `scripts/check-app-layout.mjs` fails the build on
 * any id here that names no app.
 *
 * Apps disappear into modes (docs/wave-g.md §4): `3d-design` is the one 3D app, and the file decides its
 * mode — a `.3d.tsx` its scene (object, sketch, sculpt and paint over one profile), a `.cam.tsx` its CAM mode and a
 * `.slice.tsx` its slicing mode, both on the machine's digital twin (owner decision 2); `draw` is the one vector
 * app, with a `.nest.tsx` in its nesting mode; `paint` the one bitmap app, with a `.img.tsx` or a raster image in
 * its photo mode (owner decision 4). There is no fabrication editor and no per-machine editor id.
 *
 * NOTE FOR EDITORS OF THIS UNION: keep it comment-free. `scripts/check-app-layout.mjs` reads it by
 * regex (these scripts run with no build step) and splits the members on `|`, so a `//` line between
 * two members becomes part of a member and reports BOTH of its neighbours as ids that name no app.
 */
export type CreativeEditorId =
  | "code"
  | "3d-design"
  | "paint"
  | "video"
  | "music"
  | "eda"
  | "data"
  | "draw"
  | "sheets"
  | "docs"
  | "decks";

const EDITOR_IDS: readonly CreativeEditorId[] = [
  "code",
  "3d-design",
  "paint",
  "video",
  "music",
  "eda",
  "data",
  "draw",
  "sheets",
  "docs",
  "decks",
];

/** Whether an app id names one of the mountable editor surfaces. */
export function isCreativeEditorId(id: string): id is CreativeEditorId {
  return (EDITOR_IDS as readonly string[]).includes(id);
}

/** A surfaced mode within an editor (toolset/panels view over the same doc). */
export interface EditorModeDef {
  id: string;
  label: string;
  /** semantic icon key (Icons.*) for the ModeSwitcher. */
  icon?: string;
  hint?: string;
}

export interface EditorDescriptor {
  id: CreativeEditorId;
  /** The SHELL's own name, used as the untranslated fallback under `useEditorLabel`. */
  label: string;
  /** semantic icon key (Icons.*). */
  icon?: string;
  /**
   * Surfaced modes (toolset/panels views over the SAME doc). The SINGLE-vs-MULTI convention:
   * - declare `modes` ⇒ the editor is multi-mode; its modes are seeded from `props.mode` and managed
   *   by `useEditorModes`/`resolveSeedMode`, then RENDERED either via the `ModeSwitcher` pill
   *   (Draw/Sheet/Studio) or as FocusFrame header `tabs` fed by the same list (EDA).
   * - omit `modes` (data/docs/decks) ⇒ a single unsurfaced default mode; the editor renders NO switcher.
   * See docs/platform/EDITORS.md (Modes).
   */
  modes?: EditorModeDef[];
}

export const EDITORS: readonly EditorDescriptor[] = [
  { id: "code", label: "Code", icon: "Code" },
  {
    // DRAW — the 2D SUBSTRATE. It owns the universal 2D op-graph; the three modes here are the
    // surfaces that are genuinely its own.
    //
    // `paint`, `photo` and `slides` were removed: each was a thinner toolbar over the same canvas
    // shadowing a whole dedicated app (app-paint, app-photo, app-decks). `photo` mode was two tools
    // and a side panel against a 2.1k-LOC editor. Keeping the lesser copy is how a platform ends up
    // with two answers to one question and no way to tell which is maintained. The raster OPS stay —
    // they are document vocabulary, said in `.draw.tsx` files and composed by app-3d-design — what
    // went is the second authoring surface, not the ability to hold or render the result.
    id: "draw",
    label: "Draw",
    icon: "Pencil",
    modes: [
      { id: "vector", label: "Vector", icon: "Compass", hint: "Pen, shapes, precise nodes" },
      { id: "diagram", label: "Diagram", icon: "Grid", hint: "Shapes + connectors + sticky notes" },
      // SCHEMATIC is not a thinner copy of anything — it is the one surface in the tree that authors
      // a CONNECTION RELATION rather than a picture, on a fixed 1.27 mm / 50 mil sheet pitch, with
      // links whose endpoints BIND to a symbol's pin instead of sitting at a coordinate near one.
      // Draw supplies the surface and the binding law (`@commandagi/app-draw/schematic`); the
      // electricity — nets, units, ERC — is `@commandagi/app-eda`'s over exactly that.
      { id: "schematic", label: "Schematic", icon: "Share", hint: "Symbols + wires that bind to pins" },
    ],
  },
  {
    id: "sheets",
    label: "Sheet",
    icon: "Grid",
    modes: [
      { id: "grid", label: "Grid", icon: "Grid", hint: "Cells + formulas" },
      { id: "data", label: "Data", icon: "Layers", hint: "Query big data + surfaces" },
      { id: "pivot", label: "Pivot", icon: "Chart", hint: "Group + aggregate" },
      { id: "chart", label: "Chart", icon: "Chart", hint: "Visualize a range" },
    ],
  },
  {
    // 3D - the one 3D surface (wave G): parametric and scene modelling (object, sketch) and the creative half
    // (sculpt, paint), over the same `.3d.tsx`. The workbench has no separate studio app; the old web app's
    // `3d-studio` route (below) still mounts the creative profile.
    id: "3d-design",
    label: "3D",
    icon: "Box",
    modes: [
      { id: "object", label: "Object", icon: "Box", hint: "Solid/feature part modeling" },
      { id: "sketch", label: "Sketch", icon: "Pencil", hint: "2D constrained sketches" },
      { id: "sculpt", label: "Sculpt", icon: "Hand", hint: "Brush-sculpt a meshized body" },
      {
        id: "paint",
        label: "Paint",
        icon: "Brush",
        hint: "Paint vectors, text & sticker decals onto the model",
      },
    ],
    // NOTE: "assembly" is NOT a mode anymore — it was DEMOTED into the constraint dynamics node. Enabling
    // the Constraints solver IS assembly; component-placement + mate authoring live in the Studio →
    // Dynamics → Constraints panel, and mate satisfaction runs as a live dynamics node.
    // NOTE: animation is NOT a mode either: it is a capability of the surface (the shared bottom-pane Timeline plus the
    // armature/rig panel), on in all of this surface's modes. The profile flag is `ThreeDSurfaceProfile.animation`.
  },
  {
    // One surface (Premiere's editing workspace): a clip opens its own editor by double-click, the mixer is a panel.
    id: "video",
    label: "Studio",
    icon: "Film",
  },
  {
    // The music studio: one screen (arrangement, piano roll, dock panels), so no modes.
    id: "music",
    label: "Music Studio",
    icon: "Play",
  },
  {
    id: "eda",
    label: "Circuit / PCB",
    icon: "Grid",
    // EDA's modes mirror its real views; they're content-gated (a view shows only when the document
    // holds what it draws) and rendered — like 3D's — as the shared ModeSwitcher pill in the FocusFrame
    // tool row, driven by this same list + useEditorModes.
    //
    // NOTE: there is no "Raw" mode. A circuit IS an op-graph; the KiCad s-expression text is an EXPORT
    // (the More menu writes it), so a tab dumping that text presented the interchange format as if it
    // were the document. The hood's Graph tab is where you look at what the file actually is.
    modes: [
      { id: "overview", label: "Overview", icon: "Info", hint: "Project summary" },
      { id: "pcb", label: "PCB", icon: "Grid", hint: "Board layout editor" },
      { id: "sch", label: "Schematic", icon: "Compass", hint: "Schematic capture" },
      { id: "3d", label: "3D", icon: "Box", hint: "3D board view" },
      { id: "surfaces", label: "Surfaces", icon: "Layers", hint: "Place and route on CAD faces" },
      { id: "assembly", label: "Assembly", icon: "Box", hint: "Connected circuit boards" },
      { id: "setup", label: "Setup", icon: "Settings", hint: "Board setup / stackup" },
      { id: "fab", label: "Fab", icon: "Layers", hint: "Fabrication + plot outputs" },
    ],
  },
  {
    // PAINT is the one bitmap app (docs/wave-g.md, owner decision 4): `.paint.tsx` and its photo mode over a
    // `.img.tsx` or a raster image. The file decides between them (`src/ui/PaintApp.tsx`), so neither is a mode
    // the whole editor enters over one document, and none is declared here. Not to be confused with Draw's OWN "paint" mode above —
    // that is a lightweight brush/eraser/fill surface for painting inside a drawing; this is the
    // dedicated, artist-focused editor with its own op-graph and brush-stroke engine.
    id: "paint",
    label: "Paint",
    icon: "Brush",
  },
  // Single-mode (no `modes`): these render NO switcher.
  { id: "data", label: "Data", icon: "Layers" },
  { id: "docs", label: "Document", icon: "FileText" },
  { id: "decks", label: "Slides", icon: "Film" },
] as const;

const BY_ID = new Map<CreativeEditorId, EditorDescriptor>(EDITORS.map((e) => [e.id, e]));

export function editorDescriptor(id: CreativeEditorId): EditorDescriptor | undefined {
  return BY_ID.get(id);
}
