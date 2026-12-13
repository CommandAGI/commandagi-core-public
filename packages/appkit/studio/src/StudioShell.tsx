"use client";

/**
 * **StudioShell** — the whole surface of an experiment studio, minus the domain
 * (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * Human Body, Chemistry and Geo carried 12 left tabs, 12 right tabs and three separate viewport chromes
 * between them. This is the one implementation they now share:
 *
 *   left   Parameters · Data                    (+ the shell's own Nav tab)
 *   main   toolbar over a scrolling grid of per-trial views
 *   right  Trial · Entity · Agent · Compare · Graph
 *
 * Everything else a studio needs comes from its {@link StudioDefinition}. The shell owns selection, the
 * document, panel registration and persistence; it never reads inside `trial.params` or `trial.state`,
 * so adding a studio touches nothing here.
 *
 * ## The shell resolves the scopes; the file keeps the diffs
 *
 * Every setting has an experiment-wide default and a sparse per-trial override — parameters through
 * `./paramScope.ts`, display state through `./tileView.ts`. The shell resolves both before anything
 * downstream sees a trial, so a definition reads `trial.params` and `doc.view` exactly as it always did
 * and gets the effective values. **Reads take `resolved`; writes take `doc`.** Folding a resolved value
 * back into the file is the one failure this design exists to prevent: it copies the default onto every
 * trial, after which moving the default moves nothing.
 *
 * The shell is a CONTROLLED component over the document: it calls `onChange` with the next
 * `StudioDocument` and re-renders from what it is given, so the route owns loading, saving and conflict
 * handling exactly as it does for every other editor.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslations } from "./intl";
import { Chip, Icons } from "@commandagi/ui";
import {
  DEFAULT_STUDIO_REFERENCE,
  addTrial,
  defaultTrialId,
  findTrial,
  removeTrial,
  setTrialParams,
  toggleTrialVisible,
  updateTrial,
  type StudioDocument,
  studioEntityTarget,
  type InteractionTarget,
  type StudioEntity,
  type StudioTrial,
  type StudioReference,
} from "@commandagi/primitives";
import {
  useCinemaCapable,
  useFixedLayout,
  useHeaderActions,
} from "@commandagi/appkit-ui/webFrame";
import { pickDomTargets, usePublishDeixisPicker } from "@commandagi/appkit-ui/editorDeixis";
import { usePanels, useSetRegionActive } from "@commandagi/appkit-ui/regions/panels";
import { track } from "@commandagi/appkit-ui/host";
import { ComparePane, EntityDetails, TrialDetails } from "@commandagi/appkit-ui/studio/Panes";
import { TemplateGallery } from "@commandagi/appkit-ui/studio/TemplateGallery";
import { buildTemplateDocument, templatesFor, type StudioTemplate } from "./studioTemplates";
import { DataPanel, useLibraryDrop, type StudioLibrary } from "@commandagi/appkit-ui/studio/DataPanel";
import {
  ParametersPanel,
  type StudioParamScope,
} from "@commandagi/appkit-ui/studio/ParametersPanel";
import {
  clearTrialOverride,
  resolveDocumentParams,
  setExperimentDefaults,
} from "@commandagi/appkit-ui/studio/paramScope";
import { StagePanel } from "./StagePanel";
import { useTrialRecorder } from "./useTrialRecorder";
import { useStudioDatasets } from "./useStudioDatasets";
import { useDocumentView } from "@commandagi/appkit-ui/documentView";
import { useStudioToolbar } from "@commandagi/appkit-ui/studio/StudioToolbar";
import {
  clearTileFields,
  patchTileView,
  pruneTileViews,
  resolveTileView,
  setTileUsesDefault,
  tileHasOwnView,
  type StudioViewScope,
  type TileViewPatch,
} from "@commandagi/appkit-ui/studio/tileView";
import { TrialGrid } from "@commandagi/appkit-ui/studio/TrialGrid";
import { ViewSettingsSheet } from "@commandagi/appkit-ui/studio/ViewSettingsSheet";
import type { StudioDefinition } from "@commandagi/appkit-ui/studio/types";

/**
 * The surface id layer 1 is keyed by (`settings.views["studio"]`) — one entry for every experiment
 * studio, because "how I like a studio to open" is a fact about the shell, which is the same shell for
 * Human Body, Chemistry and Geo.
 */
const VIEW_SURFACE_ID = "studio";

/**
 * What the Trial pane's right-hand column compares against, kept with the experiment rather than in this
 * browser — so a shared file opens showing the comparison its author was making, which is usually the
 * whole point of sharing it. Encoded as the picker's own string value (`band`, `cohort`, `trial:<id>`,
 * `dataset:<path>`, `none`) so what is stored is exactly what the control reports.
 */
const REFERENCE_KEY = "studio:reference";

const DOCUMENT_SCOPE: StudioViewScope = { kind: "document" };


export function StudioShell({
  definition,
  doc,
  onChange,
  canEdit,
  fileId,
  speedPresets,
  showSpeed = true,
  speedStatus,
  entity: entityProp,
  onApplyTemplate,
  library,
}: {
  definition: StudioDefinition;
  doc: StudioDocument;
  onChange: (next: StudioDocument) => void;
  canEdit: boolean;
  fileId: string;
  fileName: string;
  ownerScope?: string;
  speedPresets?: number[];
  showSpeed?: boolean;
  /**
   * What the last tick's solver step could NOT do — `undefined`/`null` when the speed control's request
   * was fully met (the common case, and every studio that never falls behind never passes this).
   *
   * Plain numbers: only the two a speed pill needs to say "running at N×, M× was asked for" instead of
   * silently doing the same thing at both.
   */
  speedStatus?: { requestedS: number; achievedS: number } | null;
  /**
   * A CONTROLLED entity selection. Most studios let the shell own it (a pick inside a view is the only
   * way to select), and pass nothing. Geo's selection already lives in its own store because the map,
   * the legend and the charts all read it — so it passes the store's value here rather than keeping a
   * second copy that could disagree with the picture.
   */
  entity?: StudioEntity | null;
  /** A studio whose templates seed FILES rather than trials performs them here (geo). */
  onApplyTemplate?: (template: StudioTemplate) => Promise<void> | void;
  /** The shell's library in the Data tab, and the datasets the experiment names by ref (docs/regions.md § the library). */
  library?: StudioLibrary;
}) {
  const t = useTranslations("app.studio.shell");
  // Trial names are written INTO the document a template creates, so they are seeded in the creating
  // user's language — the same rule the thread-title seeds follow. `@commandagi/core` cannot resolve
  // them: it has no locale, and the registry is evaluated at module load.
  const templateCopy = useTranslations("app.studio.template");
  const tBottom = useTranslations("app.shell.bottomPane");
  useFixedLayout();
  // The six studios are stage surfaces too — a body, a molecule, a globe, each with a scene worth
  // filling the display with. Same one declaration as every editor (see FocusFrame).
  useCinemaCapable();

  const [selectedId, setSelectedId] = useState<string | null>(() => defaultTrialId(doc, null));
  const [ownEntity, setOwnEntity] = useState<StudioEntity | null>(null);
  const controlled = entityProp !== undefined;
  const entity = controlled ? entityProp : ownEntity;
  const setEntity = controlled ? () => {} : setOwnEntity;
  const setRegionActive = useSetRegionActive();

  // Keep the selection valid as trials come and go. `defaultTrialId` returns the same id when it is
  // still there, so this is a no-op in the common case rather than a render loop.
  useEffect(() => {
    setSelectedId((prev) => {
      const next = defaultTrialId(doc, prev);
      return next === prev ? prev : next;
    });
  }, [doc]);

  // A selection in one trial's view is meaningless once that trial is gone or hidden.
  useEffect(() => {
    if (!entity) return;
    const trial = findTrial(doc, entity.trialId);
    if (!trial || !trial.visible) setEntity(null);
  }, [doc, entity]);

  /**
   * The document every READER downstream is handed: the real one, with each trial's parameters resolved
   * against the experiment's defaults. Identical to `doc` (by identity) until a default exists, so a
   * studio stepping a solver allocates nothing for a feature it is not using.
   */
  const resolved = useMemo(() => resolveDocumentParams(doc), [doc]);
  const selected = selectedId ? findTrial(resolved, selectedId) : null;

  /**
   * What the Trial pane's right column compares against, read from the experiment and written back to
   * it. A studio that declares no bands and has one trial still gets a working picker — it simply
   * resolves to nothing and the column is not drawn.
   */
  const reference = useMemo<StudioReference>(
    () => parseStoredReference(doc.view.options[REFERENCE_KEY]),
    [doc.view.options],
  );
  const setReference = useCallback(
    (next: StudioReference) =>
      onChange({
        ...doc,
        view: {
          ...doc.view,
          options: { ...doc.view.options, [REFERENCE_KEY]: storeReference(next) },
        },
      }),
    [doc, onChange],
  );

  /** Why this studio has nothing to pick, when that is the truth rather than "you have not clicked yet". */
  const unpickable = definition.unpickable?.(resolved);

  /**
   * **THE RECORDING**, for every studio, by one mechanism (`./useTrialRecorder`): the shell samples what
   * a trial emits whenever its clock moves and appends it to that trial's own recording, from frame 0,
   * uncapped (held in memory for the session; a studio run is not written as a file).
   *
   * There is deliberately no per-studio alternative. Every studio used to keep its own — Human Body's
   * capped ring inside the document, two single-observation session caches, and two studios with
   * nothing at all — and the pane could only ask the one that had bothered. The pane is handed a
   * definition whose `readouts` route through the recording, so reading an instant is the same call as
   * reading now.
   */
  /**
   * **What did the human just circle?** — the platform's deixis channel (`@commandagi/appkit-ui/editorDeixis`,
   * docs/architecture/platform/SERVERLESS_OS.md §2g), which the studios were the only editing surface not to answer.
   *
   * A 3D viewport answers with a raycast, Sheets with a cell range, Draw with node ids; a studio grid
   * answered with nothing, so an agent asked about a selection in Human Body got a rectangle in screen
   * coordinates while the pane beside it knew perfectly well that the user had picked a heart.
   *
   * Two granularities, best-first, because both are true at once: whatever is PICKED inside a tile, then
   * the tiles the gesture covers. A lasso across three tiles is "you circled Rest, Light 30% and
   * Moderate 60%" — an answer the private pick could not express at all, since it holds one hit.
   */
  usePublishDeixisPicker(`studio:${fileId}`, (region) => {
    const targets: InteractionTarget[] = [];
    if (entity) targets.push(studioEntityTarget(entity));
    for (const tile of pickDomTargets(region, {
      selector: "[data-studio-trial]",
      toTarget: (el) => {
        const id = el.getAttribute("data-studio-trial");
        if (!id) return null;
        return {
          path: `trial/${id}`,
          label: el.getAttribute("data-studio-trial-name") ?? id,
          kind: definition.trialNoun.singular,
        };
      },
    })) {
      // The picked entity's own tile is already named by the entity target above; naming it twice would
      // report one gesture as two things.
      if (entity && tile.path === `trial/${entity.trialId}`) continue;
      targets.push(tile);
    }
    return targets;
  });

  /**
   * The measured references this experiment can offer — every `.csv` it names by ref, matched to
   * this studio's own readout ids. The picker's Measured section was a permanently disabled row until
   * this existed: the reference kind was typed, resolved and rendered, and nothing ever mounted one.
   */
  const datasets = useStudioDatasets(
    library?.refs ?? [],
    library?.read,
    useMemo(
      () => (selected ? definition.readouts(selected, resolved).map((r) => r.id) : []),
      [definition, resolved, selected],
    ),
  );

  const recorder = useTrialRecorder(definition, resolved);
  const recorded = useMemo<StudioDefinition>(
    () => ({
      ...definition,
      record: recorder.record,
      readouts: recorder.readouts,
      series: recorder.series,
    }),
    [definition, recorder],
  );

  const selectTrial = useCallback((id: string) => {
    setSelectedId(id);
    // Selecting a different trial invalidates a pick made inside another one.
    setEntity((prev) => (prev && prev.trialId !== id ? null : prev));
  }, []);

  const onPick = useCallback(
    (picked: StudioEntity | null) => {
      setEntity(picked);
      if (picked) {
        setSelectedId(picked.trialId);
        setRegionActive("right", "studio-entity");
      }
    },
    [setRegionActive],
  );

  // ── Document edits ─────────────────────────────────────────────────────────

  const patchView = useCallback(
    (patch: Partial<StudioDocument["view"]>) =>
      onChange({ ...doc, view: { ...doc.view, ...patch } }),
    [doc, onChange],
  );

  const onAdd = useCallback(() => {
    const { doc: next, trial } = addTrial(doc, {
      name: `${cap(definition.trialNoun.singular)} ${doc.trials.length + 1}`,
      params: doc.trials.length ? undefined : definition.seedParams(),
    });
    onChange(next);
    setSelectedId(trial.id);
    track("studio_trial_added", {
      studio: definition.kind,
      file_id: fileId,
      trial_count: next.trials.length,
    });
  }, [definition, doc, fileId, onChange]);

  const onStarter = useCallback(
    (label: string, params: Record<string, unknown>) => {
      const { doc: next, trial } = addTrial(doc, { name: label, params });
      onChange(next);
      setSelectedId(trial.id);
      track("studio_starter_picked", { studio: definition.kind, starter: label });
    },
    [definition.kind, doc, onChange],
  );

  const onRemove = useCallback(
    (id: string) => {
      // Prune the departing trial's per-tile view overrides with it — otherwise they sit in the document
      // forever, invisible and un-editable, waiting to be re-adopted by anything given the same id.
      onChange(pruneTileViews(removeTrial(doc, id)));
      track("studio_trial_removed", { studio: definition.kind, file_id: fileId });
    },
    [definition.kind, doc, fileId, onChange],
  );

  // ── Display controls ───────────────────────────────────────────────────────
  //
  // Keyed on the DEFINITION and the view, not the whole document: a control's identity is a property of
  // the studio, and re-deriving the list on every solver tick would re-register the panels with it.
  const controls = useMemo(() => definition.displayControls(doc), [definition, doc.view]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * One display edit, routed to whichever scope the Parameters panel was pointing at. The trial scope
   * writes the same per-trial view store the tile's gear does (`./tileView.ts`) — the two surfaces split
   * the FIELDS between them (layers here, presentation there), so they can never write the same key.
   */
  const editDisplay = useCallback(
    (scope: StudioParamScope, patch: TileViewPatch) => {
      if (scope.kind === "trial") {
        onChange(patchTileView(doc, scope.id, patch));
        return;
      }
      switch (patch.kind) {
        case "mode":
          patchView({ mode: patch.value });
          break;
        case "option":
          patchView({ options: { ...doc.view.options, [patch.id]: patch.value } });
          break;
        case "toggle":
          patchView({ toggles: { ...doc.view.toggles, [patch.id]: patch.value } });
          break;
        default:
          // Environment is not a layer, so it never reaches this panel — it is ⋯ → View's business.
          break;
      }
    },
    [doc, onChange, patchView],
  );

  // ── Panels ─────────────────────────────────────────────────────────────────

  const parametersPanel = useLiveNode(
    <ParametersPanel
      doc={doc}
      definition={definition}
      selectedId={selectedId}
      canEdit={canEdit}
      onSelect={selectTrial}
      onRename={(id, name) => onChange(updateTrial(doc, id, (t) => ({ ...t, name })))}
      onToggleVisible={(id) => onChange(toggleTrialVisible(doc, id))}
      onRemove={onRemove}
      onParams={(id, patch) => onChange(setTrialParams(doc, id, patch))}
      onResetParam={(id, key) => onChange(clearTrialOverride(doc, id, key))}
      onDefaults={(patch) => onChange(setExperimentDefaults(doc, patch))}
      onDisplay={editDisplay}
      onClearDisplay={(id, fields) => onChange(clearTileFields(doc, id, fields))}
      onAdd={onAdd}
    />,
  );
  const dataPanel = useLiveNode(
    <DataPanel library={library} exts={definition.data.exts} />,
  );
  usePanels(
    [
      {
        region: "left",
        id: "studio-parameters",
        label: t("parameters"),
        icon: <Icons.Grid className="h-4 w-4" />,
        content: parametersPanel,
      },
      {
        region: "left",
        id: "studio-data",
        label: t("data"),
        icon: <Icons.Folder className="h-4 w-4" />,
        content: dataPanel,
      },
    ],
    [dataPanel, parametersPanel, t],
  );

  const trialPanel = useLiveNode(
    <TrialDetails
      trial={selected}
      doc={resolved}
      definition={recorded}
      reference={reference}
      onReference={setReference}
      datasets={datasets}
    />,
  );
  const entityPanel = useLiveNode(
    <EntityDetails entity={entity} doc={resolved} unpickable={unpickable} />,
  );
  usePanels(
    [
      {
        region: "right",
        id: "studio-trial",
        label: t("trial"),
        icon: <Icons.Chart className="h-4 w-4" />,
        content: trialPanel,
      },
      {
        region: "right",
        id: "studio-entity",
        label: t("entity"),
        icon: <Icons.Crosshair className="h-4 w-4" />,
        // Always present, even with nothing picked: a tab that appears and disappears under the cursor
        // makes the strip reflow every time you click in a view.
        content: entityPanel,
      },
    ],
    [entityPanel, t, trialPanel],
  );

  /**
   * **Compare and Graph** are right dock tabs, always there beside Trial and Entity (docs/regions.md § an
   * editor's foot: the shell's regions are its left and right docks). Neither carries an `onClose`: they are
   * standing tabs, not panes a person conjured.
   *
   * **Graph is always there too, even with no stage graph to draw.** It used to appear only where one
   * compiled, on the reasoning that a tab which can only say "nothing here" is worse than no tab. That is
   * true of a tab that says nothing; it is not true of one that says WHY — and a tab whose presence
   * depends on the document is a tab the user cannot learn, and whose absence is indistinguishable from
   * the feature not existing. So it states which is the case: no trial selected, or a studio that routes
   * no stage plan at all.
   */
  const stageGraph = useMemo(
    () => definition.stageGraph?.(resolved, selected) ?? null,
    [definition, resolved, selected],
  );
  /**
   * **THE THREE-LAYER VIEW CONFIG** (`@commandagi/appkit-ui/documentView`, `@commandagi/core`
   * `document-view.ts`) — layer 1 "how I like a studio to open", layer 2 "how the author means THIS
   * experiment to be opened", layer 3 "where I left off in it".
   *
   * Layer 2 rides `doc.meta`, not `doc.view`. Those are two different vocabularies and only one of them
   * is generic: `StudioView` is the studio's own DOMAIN display state (columns, toggles, env, speed,
   * cameras — open, and owned here), while a layer-2 view is the small closed cross-editor set
   * (mode/visible/camera/panels) that `.strict()` refuses to widen. `meta` is the document's "everything
   * else" record and needs no schema change to carry it, so this lands as ONE optional block rather than
   * a competing top-level field named `view`.
   */
  const openView = useDocumentView({
    surfaceId: VIEW_SURFACE_ID,
    fileId,
    documentView: (doc.meta as { view?: unknown }).view,
  });
  /**
   * **The active tab is LAYER 3 now, and that is a bug fix, not a refactor.**
   *
   * WHICH tab you are on is a fact per viewer: written into the file, clicking Compare in a shared
   * experiment would edit the document for everyone, and with autosave within seconds of merely looking.
   *
   * Layer 3 is per-(user, document) and SYNCED, which is the thing the per-browser alternative could
   * never do: "it's nice to open a doc and view it with the same UX you had on your other machine".
   */
  // Compare and Graph are right dock tabs (the frame hoists them into the pane's right dock).
  const comparePanel = useLiveNode(
    <ComparePane
      doc={resolved}
      definition={definition}
      selectedId={selectedId}
      onSelect={selectTrial}
    />,
  );
  const graphPanel = useLiveNode(
    stageGraph ? (
      <StagePanel stageGraph={stageGraph} />
    ) : (
      <div className="text-muted grid h-full place-items-center p-4 text-center text-sm">
        <div>
          <div className="text-text">
            {selected ? tBottom("studioNoStageGraphTitle") : tBottom("studioNoTrialTitle")}
          </div>
          <div className="mt-1 text-xs">
            {selected ? tBottom("studioNoStageGraphDetail") : tBottom("studioNoTrialDetail")}
          </div>
        </div>
      </div>
    ),
  );
  usePanels(
    [
      {
        region: "right",
        id: "studio-compare",
        label: tBottom("tabCompare"),
        order: 10,
        content: comparePanel,
      },
      {
        region: "right",
        id: "studio-graph",
        label: tBottom("tabGraph"),
        order: 20,
        content: graphPanel,
      },
    ],
    [comparePanel, graphPanel, tBottom],
  );

  useEffect(() => {
    setRegionActive("left", "studio-parameters");
    setRegionActive("right", "studio-trial");
  }, [setRegionActive]);

  // ── Main content ───────────────────────────────────────────────────────────

  // Keyed on the DEFINITION, not the document: a display control's identity is a property of the studio,
  // and re-deriving the list on every solver tick would re-register the header cluster with it.
  const templates = useMemo(() => templatesFor(definition.kind), [definition.kind]);
  const [templateBusy, setTemplateBusy] = useState<string | null>(null);

  /**
   * Applying a template REPLACES an empty experiment's document. It is only ever offered on an empty
   * grid, so there is nothing to overwrite — and a studio whose templates seed files instead of trials
   * (geo) hands the work to its own `onApplyTemplate`, because writing project documents is that
   * studio's act, not the shell's.
   */
  const onTemplate = useCallback(
    async (template: StudioTemplate) => {
      setTemplateBusy(template.id);
      try {
        if (template.seed && onApplyTemplate) {
          await onApplyTemplate(template);
        } else {
          const next = buildTemplateDocument(template, (nameId) =>
            templateCopy(`${template.id}.trials.${nameId}`),
          );
          onChange(next);
          setSelectedId(next.trials[0]?.id ?? null);
        }
        track("studio_template_applied", {
          studio: definition.kind,
          template: template.id,
          trials: template.trials.length,
        });
      } finally {
        setTemplateBusy(null);
      }
    },
    [definition.kind, onApplyTemplate, onChange],
  );

  /**
   * The View sheet edits either the whole experiment (⋯ → View) or ONE tile (the gear on the tile). One
   * sheet, one scope at a time — the controls are the same and only the target differs, so a second
   * component would be the same file twice with a different write path.
   */
  const [viewScope, setViewScope] = useState<StudioViewScope | null>(null);
  const scopeTrial = viewScope?.kind === "tile" ? findTrial(doc, viewScope.trialId) : null;
  // A tile whose trial has gone (deleted while the sheet was open) has nothing left to edit.
  const scope: StudioViewScope | null =
    viewScope?.kind === "tile" && !scopeTrial ? null : viewScope;
  const scopeView = scope?.kind === "tile" ? resolveTileView(doc.view, scope.trialId) : doc.view;
  const scopeUsesDefault =
    scope?.kind === "tile" ? !tileHasOwnView(doc.view, scope.trialId) : false;

  /** Route one edit to whichever view the sheet is currently pointed at. */
  const editScoped = useCallback(
    (patch: TileViewPatch) => {
      if (scope?.kind === "tile") {
        onChange(patchTileView(doc, scope.trialId, patch));
        return;
      }
      switch (patch.kind) {
        case "mode":
          patchView({ mode: patch.value });
          break;
        case "option":
          patchView({ options: { ...doc.view.options, [patch.id]: patch.value } });
          break;
        case "toggle":
          patchView({ toggles: { ...doc.view.toggles, [patch.id]: patch.value } });
          break;
        case "env":
          patchView({
            env: { ...doc.view.env, [patch.field]: patch.value } as StudioDocument["view"]["env"],
          });
          break;
        case "envFlag":
          patchView({ env: { ...doc.view.env, [patch.field]: patch.value } });
          break;
      }
    },
    [doc, onChange, patchView, scope],
  );

  const emptyAction =
    canEdit && templates.length ? (
      <TemplateGallery
        templates={templates}
        trialNoun={definition.trialNoun}
        busyId={templateBusy}
        onPick={(t) => void onTemplate(t)}
      />
    ) : canEdit && definition.starters?.length ? (
      <>
        {definition.starters.map((s) => (
          <Chip key={s.label} onClick={() => onStarter(s.label, s.params)}>
            {s.label}
          </Chip>
        ))}
      </>
    ) : undefined;

  const view = doc.view;

  const dock = definition.bottomDock?.(resolved);

  // The header cluster reads `doc.view` and writes through a ref, so a studio whose solver rewrites the
  // document several times a second does not re-register the app header on every tick.
  const patchRef = useRef(patchView);
  patchRef.current = patchView;
  // The studio's header cluster is DATA (APPLET_SPEC.md §8) — `useStudioToolbar` returns descriptors and
  // the app header draws them through the same `PanelActionsBar` every region strip uses. It used to
  // push a `<StudioToolbar>` node into the opaque channel, which was the last markup between a studio
  // and the shell's one toolbar renderer.
  const toolbar = useStudioToolbar({
    view,
    studio: definition.kind,
    controls,
    speedPresets,
    showSpeed,
    speedStatus,
    onSpeed: (speed) => patchRef.current({ speed }),
    onOpenView: () => setViewScope(DOCUMENT_SCOPE),
  });
  useHeaderActions(toolbar, [toolbar]);

  // A library tile dropped on the studio is named by its ref, as Enter on it in the Data tab is.
  const accepts = definition.data.exts.map((e) => `.${e.replace(/^\./, "").toLowerCase()}`);
  const libraryDrop = useLibraryDrop(
    useCallback(
      (address: string) => {
        if (accepts.some((e) => address.toLowerCase().endsWith(e))) library?.add?.(address);
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [library, accepts.join(" ")],
    ),
    !!library?.add,
  );

  return (
    // The main column runs the full height of the pane, the dock (if any) at its foot.
    <main
      className="bg-bg flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
      data-studio-drop=""
      onDragOver={libraryDrop.onDragOver}
      onDrop={libraryDrop.onDrop}
    >
      <TrialGrid
        doc={resolved}
        definition={definition}
        selectedId={selectedId}
        onSelect={selectTrial}
        onPick={onPick}
        onOpenView={(trialId) =>
          setViewScope({
            kind: "tile",
            trialId,
            trialName: findTrial(doc, trialId)?.name ?? cap(definition.trialNoun.singular),
          })
        }
        entity={entity ?? null}
        emptyAction={emptyAction}
      />
      {dock && (
        // The dock is part of the picture (see StudioDefinition.bottomDock): it stays in sight under the grid.
        <div className="border-line bg-panel shrink-0 border-t">
          {dock}
        </div>
      )}

      <ViewSettingsSheet
        open={!!scope}
        onClose={() => setViewScope(null)}
        scope={scope ?? DOCUMENT_SCOPE}
        view={scopeView}
        usesDefault={scopeUsesDefault}
        onUsesDefault={(next) =>
          scope?.kind === "tile" && onChange(setTileUsesDefault(doc, scope.trialId, next))
        }
        controls={controls}
        capability={definition.env}
        onMode={(value) => editScoped({ kind: "mode", value })}
        onToggle={(id, value) => editScoped({ kind: "toggle", id, value })}
        onOption={(id, value) => editScoped({ kind: "option", id, value })}
        onEnv={(patch) => {
          if (patch.lighting) editScoped({ kind: "env", field: "lighting", value: patch.lighting });
          if (patch.skybox) editScoped({ kind: "env", field: "skybox", value: patch.skybox });
          if (patch.ground !== undefined)
            editScoped({ kind: "envFlag", field: "ground", value: patch.ground });
          if (patch.ortho !== undefined)
            editScoped({ kind: "envFlag", field: "ortho", value: patch.ortho });
        }}
        onColumns={(columns) => patchView({ columns })}
        openView={{
          seeded: openView.seeded,
          error: openView.error,
          canAuthor: canEdit,
          onSaveAsMyDefault: () => {
            track("studio_view_saved_as_default", { studio: definition.kind });
            void openView.saveAsMyDefault();
          },
          // LAYER 2, authored DELIBERATELY. `attachToDocument` routes through core's
          // `withDocumentView`, whose `DocumentView.parse` is the one gate a layer-3 state (or a
          // computational field) has to get past — so the refusal fires on the single path by which a
          // view block can ever enter a file.
          onSaveAsDocumentView: () => {
            track("studio_view_saved_to_document", { studio: definition.kind });
            onChange({ ...doc, meta: openView.attachToDocument(doc.meta) });
          },
          onResetToDocumentView: () => {
            track("studio_view_reset_to_document", { studio: definition.kind });
            void openView.resetToDocumentView();
          },
        }}
      />
    </main>
  );
}

/**
 * The stored reference, read defensively.
 *
 * A document is a file other people (and other versions) write, so an unrecognised value resolves to the
 * default rather than throwing: the reference is a lens on numbers that are all still correct, and
 * refusing to open an experiment over one would be a wildly disproportionate failure.
 */
function parseStoredReference(raw: unknown): StudioReference {
  if (typeof raw !== "string") return DEFAULT_STUDIO_REFERENCE;
  if (raw.startsWith("trial:")) return { kind: "trial", trialId: raw.slice("trial:".length) };
  if (raw.startsWith("dataset:")) return { kind: "dataset", path: raw.slice("dataset:".length) };
  if (raw === "cohort" || raw === "band" || raw === "none") return { kind: raw };
  return DEFAULT_STUDIO_REFERENCE;
}

function storeReference(reference: StudioReference): string {
  switch (reference.kind) {
    case "trial":
      return `trial:${reference.trialId}`;
    case "dataset":
      return `dataset:${reference.path}`;
    default:
      return reference.kind;
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * A panel's content that FOLLOWS every render without the panel being registered again.
 *
 * The shell's panels (parameters, data, trial, entity, compare, graph) show the document, and the document is a new
 * object whenever anything under it moves — a file that finished loading, a solver tick. Registering the panels on
 * the document re-registered them on every one of those renders, and a studio that loads a project's layers and
 * datasets does a dozen of them in a burst: the panel registry's storm guard (`@commandagi/appkit-ui/regions/panels`)
 * then threw ("re-registered 13 times in 100ms") and the studio went blank — seen with the geoeconomics demo project
 * once its layers resolved. The panels are now registered once, holding a stable element whose content is the latest
 * render's.
 */
interface LiveBox {
  node: ReactNode;
  listeners: Set<() => void>;
}
function useLiveNode(node: ReactNode): ReactNode {
  const box = useRef<LiveBox | null>(null);
  if (!box.current) box.current = { node, listeners: new Set() };
  box.current.node = node;
  useLayoutEffect(() => {
    for (const listener of box.current!.listeners) listener();
  });
  return useMemo(() => <LiveNode box={box.current!} />, []);
}
function LiveNode({ box }: { box: LiveBox }) {
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    box.listeners.add(refresh);
    return () => {
      box.listeners.delete(refresh);
    };
  }, [box]);
  return <>{box.node}</>;
}
