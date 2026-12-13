/**
 * THE 3D EDITOR'S OWN CHROME CATALOG — `editors.threed`.
 *
 * Mirrors `packages/applets/docs/src/messages.ts` / `packages/applets/eda/src/messages.ts` (.old/docs/product/I18N.md §2d:
 * each `packages/applets/*` owns its own `editors.<x>` catalog beside its UI). Each `.tsx` file under `ui/`
 * (at any depth) that has React/hook context gets its own sub-area, whether or not it carries its own
 * "use client" directive — most of this package's panel components are non-root client descendants (the
 * directive lives once at the tree's root, e.g. ui/ui/App.tsx), so hook context is the real test, not
 * the literal directive string. So far:
 *
 *   - `viewport` — ui/ui/Viewport.tsx, the 5100+-line Three.js scene/interaction controller. Despite its
 *     size this file is almost entirely engine logic (raycasting, mesh building, physics); it carries
 *     two UI strings, the accessible names of a dimension's inline editor (`dimension.length`,
 *     `dimension.angle`), read in the `DimensionInput` component. Two thirds of the file is `ViewportCtx`,
 *     a plain MODULE-LEVEL class that does the Three.js work outside React's render cycle and shows no
 *     text of its own; its many `t`-named locals are geometry (an interpolation factor, a scratch
 *     Vector3, an animation time), not a translator.
 *
 *   - `sculptMode` — ui/ui/SculptMode.tsx, the brush-based mesh sculptor. Both exported components
 *     (`SculptMode`, the canvas, and `SculptOptions`, the brush options bar in the tool row)
 *     have hook context, so each calls `useTranslations` on its own — no `ViewportCtx`-style module-level
 *     translator needed here. The `TOOLS` array is module-level but holds only tool `id`s (no baked-in
 *     English label); `SculptOptions` resolves each one at the render site via the template-literal
 *     dynamic-key pattern `t(\`tools.${opt.id}\`)` (same shape as `packages/applets/draw/src/ui/modes.ts`'s
 *     `toolKey`), so check-catalog-freshness.mjs's static resolver still sees the "tools.*" wildcard. The
 *     default name given to a committed sculpt (`defaultFeatureName`) is translated too — it's assigned
 *     inside a closure created in `SculptMode`'s own `useEffect`, i.e. still real component hook context,
 *     not a bare module-level function.
 *
 *   - `domainBar` — ui/ui/DomainBar.tsx, the tool row's domain (Solid/Mesh/Volume/Simulate) and its MakeHuman
 *     body. The module-level DOMAINS array holds only `id`s, resolved at the render site with the same
 *     template-literal dynamic-key pattern as `sculptMode`'s TOOLS.
 *
 *   - `library` — ui/ui/LibraryPanel.tsx, the Library tab: the shell draws the library (its words are the
 *     shell's); these are the editor's own words about a dropped file.
 *
 *   - `app` — ui/ui/App.tsx, the editor's outer shell (mode switching, toolbands, header actions, the
 *     mode-confirmation banner, import/save/simulate error toasts). Ordinary component hook context.
 *
 *   - `paintMode` — ui/ui/PaintMode.tsx, the UV surface-painting mode's brush toolband. Ordinary
 *     component hook context; a `tools` array follows the same dynamic-key pattern as `sculptMode`.
 *
 *   - `fabrication` — ui/ui/FabricationPanel.tsx, the "Make" panel (print/drill/mill/cut operations,
 *     CAM output list, attach-to-model picker). Ordinary component hook context.
 *
 *   - `toolbar` — ui/ui/Toolbar.tsx, the feature-creation toolbar and its ~20 sibling operation-form
 *     components (ExtrudeForm, FilletForm, PatternForm, …). Each form component is ordinary hook
 *     context and calls its own `useTranslations("editors.3d-design.toolbar")` independently. Two dynamic-
 *     key arrays (OP_OPTIONS, DRAFT_DIRECTIONS) follow the toolKey-suffix pattern. Single-letter axis
 *     codes ("X"/"Y"/"Z") and plane codes ("XY"/"XZ"/"YZ") are left untranslated — CAD notation, not
 *     language-dependent words.
 *
 *   - `propertiesPanel` — ui/ui/PropertiesPanel.tsx, the selection inspector (feature/body/sketch
 *     property fields). Ordinary component hook context, multiple sibling sub-components each calling
 *     their own `useTranslations("editors.3d-design.propertiesPanel")`.
 *
 *   - `sketchToolbar` — ui/ui/SketchToolbar.tsx, the sketch-mode top ribbon. Its TOOLS array follows the
 *     toolKey-suffix pattern; CONSTRAINT_DEFS (from the translator-less `ui/model/sketch/` data module)
 *     is resolved on this file's own side via `t(\`constraints.${c.kind}.label\`)`.
 *
 *   - `synthesisPanel`, `annotationsPanel`, `exportModal`, `simPanel`, `threeDEditor` — ordinary
 *     component hook context. `annotationsPanel` is the GD&T/annotations panel: its `kinds.*`/`gdt.*`
 *     dynamic keys are resolved with a DIRECT `t(\`kinds.${type}\`)` call at each render site rather than
 *     through a shared helper taking `t` as a parameter — check-catalog-freshness.mjs's static resolver
 *     only binds a translator declared via `useTranslations(...)`/`createTranslator(...)` in the
 *     enclosing scope chain, so a `t: Translator` function PARAMETER is invisible to it and every key
 *     reached through it would be reported as orphaned despite being genuinely used at runtime.
 *
 *   - `modelGenerateDialog`, `constraintsPanel`, `environmentPanel`, `dynamicsPanel`, `featureTree` —
 *     ordinary component hook context. `modelGenerateDialog` deliberately leaves the generative-model
 *     REGISTRY's own fields (model/input labels, sourced from `packages/domain/core`'s cross-editor
 *     `GEN_MODELS`) untranslated — that's a shared registry, not this file's own authored copy; only
 *     the dialog's own wrapper chrome (errors, buttons, banners) is translated here. `featureTree`
 *     translates only its own chrome (buttons, empty states) — the feature NAMES it lists are the
 *     user's own (possibly user-renamed) design data.
 *
 *   - `ui/ui/SketchEditor.tsx` was found to be DEAD CODE while surveying this batch (zero references
 *     anywhere in the repo — its own JSDoc said SketchToolbar.tsx "replaces the old floating sketch
 *     HUD") and was deleted rather than translated.
 *
 *   - `threeDTimeline`, `viewCube`, `rigPanel`, `optimizePanel`, `viewBar`, `threeDScene` — ordinary
 *     component hook context. `threeDTimeline` had SIX pre-existing local bindings literally named `t`
 *     (an unrelated time/track-loop variable) that had to be renamed when the translator was added — the
 *     translator itself keeps the name `t` (100% convention across this package), every other binding
 *     was renamed instead (`sec`, `atTime`, `trk`). ViewCube.tsx's face labels (Front/Top/Right, etc.)
 *     ARE this package's own chrome and are translated as ordinary words — a different class of thing
 *     from the bare axis-letter codes ("X"/"Y"/"Z") Toolbar.tsx leaves untranslated as pure CAD notation.
 *
 *   - `measurePanel`, `materialsPanel`, `placementEditor` — the last three files still carrying the
 *     port-preserved `@ts-nocheck` directive. Each verified by hand (typecheck cannot catch a mistake
 *     in these). PlacementEditor.tsx had a real shadow: a nested closure's `const t: BodyTransform`
 *     (harmless — never called as a function — but renamed to `next` anyway per project precedent).
 *     MeasurePanel.tsx's `bodyName` helper is defined INSIDE the component (closing over `t`), not as a
 *     module-level function taking `t` as a parameter, precisely to avoid the AnnotationsPanel.tsx
 *     freshness blind spot.
 *
 *   - `importModal`, `threeDSummary` — ordinary component hook context.
 *
 *   - `rightPanel`, `scenePanel`, `backdropPanel`, `modeBanner`, `sketchPlanePrompt` —
 *     ordinary component hook context, the last batch of files. Several small leftover panels were
 *     found to have NO chrome of their own (Section.tsx, ParametersPanel.tsx, PartsPanel.tsx are pure
 *     wrappers whose visible text is entirely caller-supplied props or a shared appkit-ui component;
 *     ThreeDPreview.tsx is a pure state-machine router delegating to already-translated siblings;
 *     host.tsx is a non-React Context/hook module whose only string is a dev-facing invariant throw,
 *     never rendered to an end user) and were correctly left untranslated rather than forced.
 *     `ui/ui/LeftPanel.tsx` was DEAD CODE (zero references — App.tsx's inline tabs supersede it, same
 *     situation as `ui/ui/SketchEditor.tsx` from an earlier batch) and was deleted.
 *
 *   - `derivedOverlayPanel` — ui/ui/DerivedOverlayPanel.tsx, the reader's half of the DERIVED overlay
 *     layer (routing crosshairs and simulation heatmaps). Ordinary component hook context. Two dynamic
 *     key families, both resolved with a DIRECT template-literal `t()` call at the render site for the
 *     reason `annotationsPanel` records: `trust.*` (W11's three trust levels, so the badge and the
 *     legend cannot drift apart) and `moved.*` (which field of a `DigestDelta` actually moved, so a
 *     stale producer says WHAT changed instead of vanishing). `movedFields` is exported and takes a
 *     read, NOT a translator — the key suffixes cross the boundary and the words never do.
 *
 * THIS COMPLETES packages/applets/3d-design's i18n pass: 35 areas, ~1242 keys, across every `.tsx` file under
 * `ui/**` that has real UI chrome of its own (two files were found to be dead code and deleted instead
 * of translated: SketchEditor.tsx, LeftPanel.tsx).
 *
 * Every file under ui/kernel/**, ui/model/**, ui/store/**, model/**, kernel/**, io/**, sim/**, bio/**,
 * chem/** has NO catalog entries of its own — confirmed no React/hook context (data/engine modules), so
 * they are plain function/data modules with nothing to call `useTranslations` from
 * (.old/docs/product/I18N.md §1c). A UI file that needs a label for data sourced from one of them resolves it
 * on ITS OWN side via a local id-to-key-suffix mapping, never by giving the data module a translator.
 *
 *     node scripts/checks/check-catalog-freshness.mjs \
 *       --source-root packages/applets/3d-design --catalog-root packages/applets/3d-design/messages
 */
import { defineMessages } from "@commandagi/appkit-ui/i18n";
import en from "../messages/en/editors.3d-design.json";

export const THREED_NAMESPACE = "editors.3d-design";

// English is the fallback every viewer reads, so it is static; each other locale is a chunk of its own, fetched when
// a viewer reads that language (appkit-ui/i18n.ts LocaleLoader): eager, they were most of an app's first bytes.
export const { useTranslations, createTranslator } = defineMessages(THREED_NAMESPACE, {
  en,
  es: () => import("../messages/es/editors.3d-design.json", { with: { type: "json" } }),
  "zh-Hans": () => import("../messages/zh-Hans/editors.3d-design.json", { with: { type: "json" } }),
  ja: () => import("../messages/ja/editors.3d-design.json", { with: { type: "json" } }),
  "pt-BR": () => import("../messages/pt-BR/editors.3d-design.json", { with: { type: "json" } }),
  fr: () => import("../messages/fr/editors.3d-design.json", { with: { type: "json" } }),
  de: () => import("../messages/de/editors.3d-design.json", { with: { type: "json" } }),
  ar: () => import("../messages/ar/editors.3d-design.json", { with: { type: "json" } }),
  id: () => import("../messages/id/editors.3d-design.json", { with: { type: "json" } }),
});
