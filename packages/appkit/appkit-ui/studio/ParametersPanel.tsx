"use client";

/**
 * The **Parameters** tab — the one left panel every experiment studio has, and the reason the other
 * twelve went away (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * It states one thing in one shape: **every setting has an experiment-wide default and a per-trial
 * override**, and both are here.
 *
 * ```
 *   ▸ Experiment defaults        every trial that has not said otherwise
 *   ── ── ── ── ── ── ── ──
 *   ▸ Trial 1   ⋯   [eye, trash]
 *       its parameters, its layers — only what it states DIFFERENTLY is stored
 *   ▸ Trial 2 …
 * ```
 *
 * This is where "Conditions", "Atmosphere", "Body", "Calibration", "Model", "Scenarios", "Models" AND
 * "Layers" all went. None was ever a sidebar-level concern; they were settings of an experiment and of
 * its trials, promoted to tabs because there was nowhere else to put them. The Layers tab was the last
 * one, and it died of the same diagnosis as the rest: it was a second room for the same question, kept
 * apart only because its answers happened to be stored on the document instead of the trial.
 *
 * **The compute/display distinction survives the merge and stays load-bearing** — it just stops being a
 * floor plan. A `paramGroups` entry writes `trial.params`, changes what the trial COMPUTES and appears
 * in Compare; a `displayControls` entry writes `doc.view` under this trial's key, changes what you can
 * SEE of it and can never appear in Compare. Same panel, same two scopes, two stores that never touch.
 *
 * The row's ONE genuinely tricky affordance is the name, because it answers two questions at once — "let
 * me rename this" and "let me select this". So the two are given different surfaces rather than different
 * gestures: the TEXT is a single-tap rename with a caret cursor and the pencil trailing it, and the empty
 * space after the pencil selects. A double-click-to-rename hidden inside a select target is unreachable
 * on a phone and unguessable everywhere else.
 *
 * It wears the SAME clothes as the document title in the app header (`DocumentTitle` / FocusFrame's
 * `EditableFileName`): text in place, a pencil that fades in beside it, and an editing state that is a
 * bare accent UNDERLINE — no filled box, no rounded hover plate, no focus glow.
 *
 * The three row actions are deliberate and complete: rename in place, toggle whether the trial draws a
 * view, delete it. Hiding is NOT deleting — a hidden trial keeps advancing and keeps appearing in
 * Compare, which is exactly what you want when a six-trial cohort is too dense to look at.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "../messages";
import { Icons, cn } from "@commandagi/ui";
import type { StudioDocument, StudioTrial } from "@commandagi/primitives";
import { DisplayGroups, ParamGroups } from "./ParamControls";
import { countTrialOverrides, experimentDefaults, resolveTrialParams } from "./paramScope";
import {
  displayControlFields,
  resolveTileView,
  tileDocument,
  tileOverridesAny,
  type TileViewPatch,
} from "./tileView";
import { isLayerControl, type StudioDefinition } from "./types";

/** Which scope an edit from this panel is written into. */
export type StudioParamScope = { kind: "experiment" } | { kind: "trial"; id: string };

export function ParametersPanel({
  doc,
  definition,
  selectedId,
  canEdit,
  onSelect,
  onRename,
  onToggleVisible,
  onRemove,
  onParams,
  onResetParam,
  onDefaults,
  onDisplay,
  onClearDisplay,
  onAdd,
}: {
  /** The RAW document — this panel needs to see what each trial stores, not what it resolves to. */
  doc: StudioDocument;
  definition: StudioDefinition;
  selectedId: string | null;
  canEdit: boolean;
  onSelect: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onToggleVisible: (id: string) => void;
  onRemove: (id: string) => void;
  /** Write one trial's own parameters (the sparse override record). */
  onParams: (id: string, patch: Record<string, unknown>) => void;
  /** Put one of a trial's parameters back on the experiment's default. */
  onResetParam: (id: string, key: string) => void;
  /** Write the experiment-wide parameter defaults. */
  onDefaults: (patch: Record<string, unknown>) => void;
  /** Write a display control at either scope. */
  onDisplay: (scope: StudioParamScope, patch: TileViewPatch) => void;
  /** Put a trial's display family back on the experiment's. */
  onClearDisplay: (id: string, fields: string[]) => void;
  onAdd: () => void;
}) {
  const t = useTranslations("editors.kit.studio.parametersPanel");
  // Expansion is view state, not document state: which boxes you have open is about the session you are
  // in, and persisting it would make a shared experiment open differently for its author than its reader.
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(doc.trials[0] ? [doc.trials[0].id] : []),
  );
  // The defaults open on an experiment that has no trials yet, because there is nothing else to show and
  // it is the one moment where setting a default costs nothing to reconcile.
  const [defaultsOpen, setDefaultsOpen] = useState(() => doc.trials.length === 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* THE PANEL'S ONE SCROLL REGION. Every box below sizes to its content — a control that scrolls
          inside a panel that also scrolls is two scrollbars competing for the same drag, and on a phone
          the inner one wins and steals the gesture. What keeps a tall open box from burying the rest of
          the cohort is not a `max-h` but the STICKY header on each box: the row that names a trial stays
          pinned to the top of this scroller for as long as any part of its box is on screen, so the list
          you navigate by is reachable no matter how many variables the open one has. */}
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overflow-x-hidden p-3">
        <DefaultsBox
          doc={doc}
          definition={definition}
          canEdit={canEdit}
          expanded={defaultsOpen}
          onToggleExpanded={() => setDefaultsOpen((v) => !v)}
          onDefaults={onDefaults}
          onDisplay={(patch) => onDisplay({ kind: "experiment" }, patch)}
        />

        {doc.trials.length === 0 ? (
          <p className="text-muted px-1 py-3 text-[12px] leading-5">
            {t("noTrialsYet", {
              plural: definition.trialNoun.plural,
              singular: definition.trialNoun.singular,
            })}
          </p>
        ) : (
          doc.trials.map((trial) => (
            <TrialBox
              key={trial.id}
              trial={trial}
              doc={doc}
              definition={definition}
              selected={trial.id === selectedId}
              expanded={open.has(trial.id)}
              canEdit={canEdit}
              onToggleExpanded={() =>
                setOpen((prev) => {
                  const next = new Set(prev);
                  if (next.has(trial.id)) next.delete(trial.id);
                  else next.add(trial.id);
                  return next;
                })
              }
              onSelect={() => onSelect(trial.id)}
              onRename={(name) => onRename(trial.id, name)}
              onToggleVisible={() => onToggleVisible(trial.id)}
              onRemove={() => onRemove(trial.id)}
              onParams={(patch) => onParams(trial.id, patch)}
              onResetParam={(key) => onResetParam(trial.id, key)}
              onDisplay={(patch) => onDisplay({ kind: "trial", id: trial.id }, patch)}
              onClearDisplay={(fields) => onClearDisplay(trial.id, fields)}
            />
          ))
        )}
      </div>

      {canEdit && (
        <div className="border-line shrink-0 border-t p-2">
          <button
            type="button"
            onClick={onAdd}
            className="border-line text-muted hover:border-muted hover:text-text-strong flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-dashed py-2 text-[12px] font-medium transition"
          >
            <Icons.Plus className="h-4 w-4" />
            {t("newTrial", { noun: definition.trialNoun.singular })}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * **The experiment's defaults** — the top of the panel, and the wider of the two scopes.
 *
 * A field set here is stored ONCE and read by every trial that has not overridden it, so moving it moves
 * the cohort. That is the whole reason it is a scope rather than a "copy to all" button: a button writes
 * the same value onto every trial and the experiment immediately forgets it was ever one decision.
 */
function DefaultsBox({
  doc,
  definition,
  canEdit,
  expanded,
  onToggleExpanded,
  onDefaults,
  onDisplay,
}: {
  doc: StudioDocument;
  definition: StudioDefinition;
  canEdit: boolean;
  expanded: boolean;
  onToggleExpanded: () => void;
  onDefaults: (patch: Record<string, unknown>) => void;
  onDisplay: (patch: TileViewPatch) => void;
}) {
  const t = useTranslations("editors.kit.studio.parametersPanel");
  const defaults = experimentDefaults(doc);
  // The groups a studio declares are a function of a trial, so the default scope is shown the groups of
  // a stand-in trial holding the defaults themselves. It is never added to the document; it exists for
  // the length of this render so a studio needs no second descriptor for "the experiment".
  const stand: StudioTrial = useMemo(
    () => ({
      id: "experiment-defaults",
      name: t("experimentDefaults"),
      color: "#8b8b95",
      visible: false,
      params: defaults,
    }),
    [defaults, t],
  );
  const controls = useMemo(() => definition.displayControls(doc), [definition, doc]);
  const extras = definition.renderLayerExtras?.(doc);

  return (
    // No `overflow-hidden`: it would make this box the sticky header's scroll container, and a box that
    // does not scroll pins nothing. Its children paint no background past the radius, so there is nothing
    // to clip.
    <div className="border-line bg-panel-2/40 shrink-0 rounded-lg border">
      <button
        type="button"
        onClick={onToggleExpanded}
        aria-expanded={expanded}
        className="bg-glass-raise sticky top-0 z-10 flex min-h-[44px] w-full items-center gap-1.5 rounded-t-lg px-1 py-1.5 text-left backdrop-blur"
      >
        <span className="text-muted grid h-6 w-5 shrink-0 place-items-center">
          <Icons.ChevronDown
            className={cn("h-3.5 w-3.5 transition-transform", expanded ? "" : "-rotate-90")}
          />
        </span>
        <span className="text-muted grid h-6 w-6 shrink-0 place-items-center">
          <Icons.Grid className="h-3.5 w-3.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="text-text-strong block truncate text-[12px] font-medium leading-tight">
            {t("experimentDefaults")}
          </span>
          <span className="text-muted block truncate text-[11px] leading-tight">
            {t("everyTrialThatHasNotSetItsOwn", { noun: definition.trialNoun.singular })}
          </span>
        </span>
      </button>

      {expanded && (
        <div className="border-line flex min-w-0 flex-col gap-4 border-t px-3 py-4">
          <ParamGroups
            groups={definition.paramGroups(stand, doc)}
            values={definition.parameterValues?.(stand, doc) ?? defaults}
            own={defaults}
            onChange={onDefaults}
            disabled={!canEdit}
          />
          <DisplayGroups
            controls={controls}
            view={doc.view}
            disabled={!canEdit}
            onMode={(value) => onDisplay({ kind: "mode", value })}
            onToggle={(id, value) => onDisplay({ kind: "toggle", id, value })}
            onOption={(id, value) => onDisplay({ kind: "option", id, value })}
            extras={extras}
          />
        </div>
      )}
    </div>
  );
}

function TrialBox({
  trial,
  doc,
  definition,
  selected,
  expanded,
  canEdit,
  onToggleExpanded,
  onSelect,
  onRename,
  onToggleVisible,
  onRemove,
  onParams,
  onResetParam,
  onDisplay,
  onClearDisplay,
}: {
  trial: StudioTrial;
  doc: StudioDocument;
  definition: StudioDefinition;
  selected: boolean;
  expanded: boolean;
  canEdit: boolean;
  onToggleExpanded: () => void;
  onSelect: () => void;
  onRename: (name: string) => void;
  onToggleVisible: () => void;
  onRemove: () => void;
  onParams: (patch: Record<string, unknown>) => void;
  onResetParam: (key: string) => void;
  onDisplay: (patch: TileViewPatch) => void;
  onClearDisplay: (fields: string[]) => void;
}) {
  const t = useTranslations("editors.kit.studio.parametersPanel");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(trial.name);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => setDraft(trial.name), [trial.name]);
  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== trial.name) onRename(name);
    else setDraft(trial.name);
  };

  const beginEdit = () => {
    if (!canEdit) {
      onSelect();
      return;
    }
    // Renaming a trial is also a statement about which one you are working on.
    onSelect();
    setEditing(true);
  };

  return (
    // `shrink-0` is what keeps an expanded box from squeezing its siblings: in a scrolling flex column a
    // sibling's default `flex-shrink: 1` lets a tall child compress everything else into slivers instead
    // of making the column scroll. No `overflow-hidden`, for the same reason as the defaults box: it
    // would make this box the sticky row's scroll container and the row would stop pinning.
    <div
      className={cn(
        "bg-surface shrink-0 rounded-lg border transition",
        selected ? "border-text-strong ring-text-strong ring-1" : "border-line",
      )}
    >
      {/* The trial's name and its three actions stay pinned to the top of the panel's scroller while any
          of this box is in view — that is what replaces the inner scroller the settings used to have. */}
      <div className="bg-glass-raise sticky top-0 z-10 flex items-center gap-1 rounded-t-lg p-1 backdrop-blur">
        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          aria-label={
            expanded
              ? t("collapseTrial", { name: trial.name })
              : t("expandTrial", { name: trial.name })
          }
          className="text-muted hover:text-text-strong grid h-6 w-5 shrink-0 place-items-center transition-colors focus-visible:outline-none"
        >
          <Icons.ChevronDown
            className={cn("h-3.5 w-3.5 transition-transform", expanded ? "" : "-rotate-90")}
          />
        </button>

        <button
          type="button"
          onClick={onSelect}
          className="grid h-6 w-6 shrink-0 place-items-center"
          style={{ color: trial.color }}
          aria-label={t("selectTrial", { name: trial.name })}
        >
          {definition.icon}
        </button>

        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") commit();
              if (e.key === "Escape") {
                setDraft(trial.name);
                setEditing(false);
              }
            }}
            className="border-accent text-text-strong min-w-0 flex-1 border-b bg-transparent px-0.5 py-0.5 text-[12px] font-medium leading-tight outline-none"
            aria-label={t("renameTrial", { name: trial.name })}
          />
        ) : (
          <div className="group/name flex min-w-0 flex-1 items-center gap-1">
            {/* The name shrinks before it truncates, so the pencil rides at the END of the text and only
                reaches the icon cluster once the label is genuinely too long for the rail. */}
            <button
              type="button"
              onClick={beginEdit}
              title={canEdit ? t("renameTrial", { name: trial.name }) : trial.name}
              className={cn(
                "min-w-0 shrink truncate px-0.5 py-0.5 text-left text-[12px] font-medium leading-tight",
                canEdit && "cursor-text",
                trial.visible ? "text-text-strong" : "text-muted",
              )}
            >
              {trial.name}
            </button>
            {canEdit && (
              <button
                type="button"
                onClick={beginEdit}
                aria-label={t("renameTrial", { name: trial.name })}
                title={t("renameTrial", { name: trial.name })}
                className="text-muted shrink-0 cursor-text opacity-30 transition-opacity hover:opacity-90 focus-visible:opacity-90 focus-visible:outline-none group-hover/name:opacity-60"
              >
                <Icons.Pencil className="h-3.5 w-3.5" />
              </button>
            )}
            {/* Everything after the pencil selects. This is the real estate the old row spent on a
                full-width rename target, and the reason clicking a row was ambiguous. */}
            <button
              type="button"
              onClick={onSelect}
              tabIndex={-1}
              aria-label={t("selectTrial", { name: trial.name })}
              className="h-6 min-w-0 flex-1 rounded"
            />
          </div>
        )}

        <div className="flex shrink-0 items-center">
          <RowIcon
            label={
              trial.visible
                ? t("hideTrialInGrid", { name: trial.name })
                : t("showTrialInGrid", { name: trial.name })
            }
            pressed={trial.visible}
            onClick={onToggleVisible}
          >
            {trial.visible ? (
              <Icons.Eye className="h-3.5 w-3.5" />
            ) : (
              <Icons.EyeOff className="h-3.5 w-3.5 opacity-60" />
            )}
          </RowIcon>
          {canEdit && (
            <RowIcon label={t("deleteTrial", { name: trial.name })} onClick={onRemove}>
              <Icons.Trash className="h-3.5 w-3.5" />
            </RowIcon>
          )}
        </div>
      </div>

      {expanded && (
        <TrialSettings
          trial={trial}
          doc={doc}
          definition={definition}
          canEdit={canEdit}
          onParams={onParams}
          onResetParam={onResetParam}
          onDisplay={onDisplay}
          onClearDisplay={onClearDisplay}
        />
      )}
    </div>
  );
}

/**
 * One trial's settings — the NARROWER scope, and the only place a per-trial value can be written.
 *
 * Everything shown is the trial's EFFECTIVE value: the experiment's default unless this trial states
 * otherwise. What it stores is only the difference, which is why the accent rule down the left of a row
 * means something — it is the visible edge of "this trial is the one that differs here".
 */
function TrialSettings({
  trial,
  doc,
  definition,
  canEdit,
  onParams,
  onResetParam,
  onDisplay,
  onClearDisplay,
}: {
  trial: StudioTrial;
  doc: StudioDocument;
  definition: StudioDefinition;
  canEdit: boolean;
  onParams: (patch: Record<string, unknown>) => void;
  onResetParam: (key: string) => void;
  onDisplay: (patch: TileViewPatch) => void;
  onClearDisplay: (fields: string[]) => void;
}) {
  const t = useTranslations("editors.kit.studio.parametersPanel");
  // This trial's view, and the controls AS THIS TRIAL SEES THEM: a studio whose layer families depend on
  // its mode (Human Body's systems appear only in Atlas) must be asked with this trial's mode, or the
  // panel would offer one trial the families of another.
  const trialDoc = tileDocument(doc, trial.id);
  const trialView = resolveTileView(doc.view, trial.id);
  const resolved = resolveTrialParams(doc, trial);
  const groups = definition.paramGroups(resolved, doc);
  const controls = definition.displayControls(trialDoc);

  // Counts only what THIS panel shows: its parameters and its layers. A presentation setting made in the
  // tile's gear is equally the trial's own, but a number that counts settings the reader cannot see here
  // is a number they cannot check.
  const own =
    countTrialOverrides(
      trial,
      groups.flatMap((g) => g.params.map((p) => p.key)),
    ) +
    controls.filter(
      (c) => isLayerControl(c) && tileOverridesAny(doc.view, trial.id, displayControlFields(c)),
    ).length;

  return (
    // The settings size to their content and the PANEL scrolls. They used to scroll inside the box, under
    // a `max-h`, so that a trial with a dozen variables could not push every other trial out of the rail —
    // but a scroller nested in a scroller is two competing drags, and on a touch screen the inner one wins
    // and swallows the gesture meant for the list. The rail stays navigable a better way: each box's header
    // row is `sticky`, so the trial you are inside is named at the top of the panel however far you scroll,
    // and the next trial's row arrives the moment its box does.
    <div className="border-line flex min-w-0 flex-col gap-4 border-t px-3 py-4">
      <p className="text-muted text-[11px] leading-4">
        {own === 0 ? (
          t("followingExperimentDefaults", { noun: definition.trialNoun.singular })
        ) : (
          <>
            <span className="text-text-strong font-medium">
              {t("settingsOfItsOwn", { count: own })}
            </span>{" "}
            {t("everythingElseFollowsExperiment")}
          </>
        )}
      </p>

      <ParamGroups
        groups={groups}
        values={definition.parameterValues?.(resolved, doc) ?? resolved.params}
        own={trial.params}
        onChange={onParams}
        onReset={canEdit ? onResetParam : undefined}
        disabled={!canEdit}
      />

      <DisplayGroups
        controls={controls}
        view={trialView}
        disabled={!canEdit}
        override={{
          has: (fields) => tileOverridesAny(doc.view, trial.id, fields),
          clear: onClearDisplay,
        }}
        onMode={(value) => onDisplay({ kind: "mode", value })}
        onToggle={(id, value) => onDisplay({ kind: "toggle", id, value })}
        onOption={(id, value) => onDisplay({ kind: "option", id, value })}
      />
    </div>
  );
}

function RowIcon({
  label,
  pressed,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        // Naked: the state is carried by the icon's own weight, never by a plate behind it. These two sit
        // shoulder to shoulder and one of them DELETES, so their hit areas stay their drawn boxes — an
        // expanded target here would put "delete" under a thumb aiming at "hide".
        "active:text-accent grid h-6 w-6 place-items-center transition-colors focus-visible:outline-none",
        pressed === false
          ? "text-muted/50 hover:text-text-soft"
          : "text-text-soft/70 hover:text-text-strong",
      )}
    >
      {children}
    </button>
  );
}
