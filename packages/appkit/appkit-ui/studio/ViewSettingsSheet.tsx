"use client";

/**
 * **View** — everything about how a cohort, or one tile of it, is DRAWN, in one place.
 *
 * This modal is where the toolbar's permanent row of representation segments, flag chips, projection
 * toggles and density buttons went. They are all display choices, they are all set once and then looked
 * at, and every one of them was competing for space with the thing it describes.
 *
 * Three sections, in the order you actually reason about them: what the subject looks like (the studio's
 * own axes), how it is lit and what is behind it, and how many of them fit across the grid. The studio
 * contributes only the first; the other two are the shell's and identical everywhere.
 *
 * ## Two scopes, one sheet
 *
 * The same controls edit the EXPERIMENT's view (⋯ → View, from the header) or ONE TILE's (the gear on the
 * tile). Which one you are editing has to be unmistakable — the controls are identical and the
 * consequences are not — so the scope is stated three times over: in the sheet's title, in a banner that
 * names the trial, and by the "Use the experiment's view settings" switch that a tile starts out under.
 *
 * While that switch is on, the tile HAS no settings of its own: the controls show the experiment's values
 * and are disabled, because a control that silently writes a copy of the value it is already showing is
 * how a document fills with redundant per-tile defaults (see ./tileView.ts). Turning it off is one tap,
 * and it is the tap that says "this tile is different".
 *
 * ## …and the THREE LAYERS of "how this opens", in experiment scope
 *
 * Everything above is the studio's DOMAIN display state and it lives in the file for everyone. The last
 * section is the other thing — the cross-editor view config
 * (`docs/records/decisions/2026-09-02-a-view-config-is-three-layers-and-the-document-carries-one-of-them.md`):
 * layer 1 "how I like a studio to open, everywhere", layer 2 "how the author means THIS experiment to be
 * opened", layer 3 "where I left off in it". Layer 3 is where the active tab lives now; it used to be
 * written into the file, so merely clicking a tab in a shared experiment edited it for everyone.
 *
 * The two WRITE actions are here because layer 2 must be authored deliberately and never captured
 * implicitly, and the RESET is here because without it layer 2 is write-only after the first open.
 */
import { useTranslations } from "../messages";
import { Icons, Sheet, Toggle, cn } from "@commandagi/ui";
import {
  STUDIO_LIGHTING,
  STUDIO_SKYBOX,
  type StudioLighting,
  type StudioSkybox,
  type StudioView,
} from "@commandagi/primitives";
import { isBarControl } from "./StudioToolbar";
import { isLayerControl, type StudioDisplayControl, type StudioEnvCapability } from "./types";
import type { StudioViewScope } from "./tileView";

/** The grid's density range. Four across is the point where a live 3D view stops being readable. */
const MIN_COLUMNS = 1;
const MAX_COLUMNS = 4;

export function ViewSettingsSheet({
  open,
  onClose,
  scope,
  view,
  usesDefault,
  onUsesDefault,
  controls,
  onMode,
  onToggle,
  onOption,
  onEnv,
  onColumns,
  capability,
  openView,
}: {
  open: boolean;
  onClose: () => void;
  /** Whose view this is editing — the whole experiment, or one trial's tile. */
  scope: StudioViewScope;
  /** The RESOLVED view for that scope: the document's, or the tile's with its overrides applied. */
  view: StudioView;
  /** Tile scope only: the tile is following the experiment and stores nothing of its own. */
  usesDefault: boolean;
  onUsesDefault: (next: boolean) => void;
  controls: StudioDisplayControl[];
  /** Which environment knobs this studio offers. A molecule has no room and no floor; a globe has no rig. */
  capability?: StudioEnvCapability;
  onMode: (value: string) => void;
  onToggle: (id: string, next: boolean) => void;
  onOption: (id: string, value: string) => void;
  onEnv: (patch: {
    lighting?: StudioLighting;
    skybox?: StudioSkybox;
    ground?: boolean;
    ortho?: boolean;
  }) => void;
  onColumns: (columns: number) => void;
  /** The three-layer view config, in EXPERIMENT scope only. Omitted ⇒ the section is not rendered. */
  openView?: OpenViewActions;
}) {
  const t = useTranslations("editors.kit.studio.viewSettingsSheet");
  const LIGHTING_LABEL: Record<StudioLighting, string> = {
    studio: t("lightingStudio"),
    clinical: t("lightingClinical"),
    inspection: t("lightingInspection"),
    soft: t("lightingSoft"),
    dramatic: t("lightingDramatic"),
  };
  const SKYBOX_LABEL: Record<StudioSkybox, string> = {
    auto: t("skyboxMatchTheme"),
    none: t("skyboxNone"),
    studio: t("skyboxStudio"),
    natural: t("skyboxNatural"),
    home: t("skyboxHome"),
    store: t("skyboxStore"),
    warehouse: t("skyboxWarehouse"),
    factory: t("skyboxFactory"),
    space: t("skyboxSpace"),
  };
  // Only HOW-THE-PICTURE-IS-MADE controls. What stratum is drawn lives in the Parameters panel, at the
  // same two scopes — so a trial's view scope has exactly one editor per field and the two never race.
  const studioControls = controls.filter((c) => !isBarControl(c) && !isLayerControl(c));
  // A studio that DECLARES a capability is stating the whole of it: an omitted list means the knob is not
  // offered, not "offer everything". Only a studio that has said nothing at all gets the full set.
  const lighting = capability ? (capability.lighting ?? []) : STUDIO_LIGHTING;
  const skybox = capability ? (capability.skybox ?? []) : STUDIO_SKYBOX;
  const showGround = capability ? capability.ground === true : true;
  const showOrtho = capability ? capability.ortho === true : true;
  const hasEnv = lighting.length > 0 || skybox.length > 0 || showGround || showOrtho;

  const tile = scope.kind === "tile" ? scope : null;
  // Locked = showing the experiment's values on a tile that has none of its own.
  const locked = !!tile && usesDefault;

  return (
    <Sheet
      closeLabel={t("close")}
      open={open}
      onClose={onClose}
      title={tile ? t("viewOfTrial", { name: tile.trialName }) : t("view")}
      size="md"
    >
      <div className="flex flex-col gap-5">
        <ScopeBanner scope={scope} usesDefault={usesDefault} onUsesDefault={onUsesDefault} />

        {studioControls.length > 0 && (
          <Section label={t("presentation")}>
            {studioControls.map((control) => {
              switch (control.kind) {
                case "mode": {
                  const current = view.mode ?? control.options[0]?.value;
                  return (
                    <Row key={control.id} label={control.label}>
                      <Segmented
                        value={current}
                        options={control.options}
                        disabled={locked}
                        onChange={onMode}
                      />
                    </Row>
                  );
                }
                case "select": {
                  const current = view.options[control.id] ?? control.options[0]?.value;
                  return (
                    <Row key={control.id} label={control.label} note={control.note}>
                      <Segmented
                        value={current}
                        options={control.options}
                        disabled={locked}
                        onChange={(v) => onOption(control.id, v)}
                      />
                    </Row>
                  );
                }
                case "toggle": {
                  const on = view.toggles[control.id] ?? control.defaultOn ?? false;
                  return (
                    <Row key={control.id} label={control.label}>
                      <Toggle
                        checked={on}
                        disabled={locked}
                        onChange={(next) => onToggle(control.id, next)}
                        label={control.label}
                      />
                    </Row>
                  );
                }
                default:
                  return null;
              }
            })}
          </Section>
        )}

        {hasEnv && (
          <Section label={t("environment")}>
            {lighting.length > 0 && (
              <Row label={t("lighting")}>
                <Segmented
                  value={view.env.lighting}
                  options={lighting.map((id) => ({ value: id, label: LIGHTING_LABEL[id] }))}
                  disabled={locked}
                  onChange={(v) => onEnv({ lighting: v as StudioLighting })}
                />
              </Row>
            )}
            {skybox.length > 0 && (
              <Row label={t("skybox")}>
                <Segmented
                  value={view.env.skybox}
                  options={skybox.map((id) => ({ value: id, label: SKYBOX_LABEL[id] }))}
                  disabled={locked}
                  onChange={(v) => onEnv({ skybox: v as StudioSkybox })}
                />
              </Row>
            )}
            {showGround && (
              <Row label={t("ground")} note={t("groundNote")}>
                <Toggle
                  checked={view.env.ground}
                  disabled={locked}
                  onChange={(next) => onEnv({ ground: next })}
                  label={t("ground")}
                />
              </Row>
            )}
            {showOrtho && (
              <Row label={t("orthographic")} note={t("orthographicNote")}>
                <Toggle
                  checked={view.env.ortho}
                  disabled={locked}
                  onChange={(next) => onEnv({ ortho: next })}
                  label={t("orthographic")}
                />
              </Row>
            )}
          </Section>
        )}

        {/* Density is a property of the GRID, so it has no per-tile meaning — a tile cannot be laid out
            at a different number across than the row it is in. */}
        {!tile && (
          <Section label={t("grid")}>
            <Row label={t("viewsPerRow")}>
              <ColumnPicker value={view.columns} onChange={onColumns} />
            </Row>
          </Section>
        )}

        {/* The cross-editor view config. Experiment scope only: a tile is not a document. */}
        {!tile && openView && <OpenViewSection {...openView} />}
      </div>
    </Sheet>
  );
}

/** The three-layer view config's controls, as the shell hands them to this sheet. */
export interface OpenViewActions {
  /** True when THIS open seeded layer 3 from the document — i.e. the viewer's first. */
  seeded: boolean;
  /** Set when a layer could not be read or written. A refusal names what failed; it is not silence. */
  error: string | null;
  /** Whether this viewer may write layer 2 (a read-only viewer may still keep their own layer 3). */
  canAuthor: boolean;
  /** LAYER 1 — make the current view how this kind of studio opens for me, everywhere. */
  onSaveAsMyDefault: () => void;
  /** LAYER 2 — save the current view as the DOCUMENT's, for everyone who opens it. Deliberate, never
   *  captured implicitly: that is the whole reason it is a button. */
  onSaveAsDocumentView: () => void;
  /** LAYER 3 RESET — forget where I left off, and open from the document's view again. */
  onResetToDocumentView: () => void;
}

/**
 * The three layers, as three actions and one honest status line.
 *
 * Deliberately not toggles: each one WRITES a different store, and "which of the three did I just
 * change" must be unmistakable. The status line names the layer that is currently deciding what you see
 * — a mechanism whose whole rule is "layer 2 seeds layer 3 exactly once" is unusable if the viewer
 * cannot tell which of the two they are looking at.
 */
function OpenViewSection({
  seeded,
  error,
  canAuthor,
  onSaveAsMyDefault,
  onSaveAsDocumentView,
  onResetToDocumentView,
}: OpenViewActions) {
  const t = useTranslations("editors.kit.studio.viewSettingsSheet");
  return (
    <Section label={t("howThisOpens")}>
      <p className="text-muted text-[11px] leading-snug">
        {error ?? (seeded ? t("openViewFromDocument") : t("openViewFromYou"))}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={onSaveAsMyDefault}
          className="rounded-pill border-line text-text-soft hover:bg-panel-2 border px-3 py-1.5 text-xs transition"
        >
          {t("openViewSaveAsMyDefault")}
        </button>
        {canAuthor && (
          <button
            type="button"
            onClick={onSaveAsDocumentView}
            className="rounded-pill border-line text-text-soft hover:bg-panel-2 border px-3 py-1.5 text-xs transition"
          >
            {t("openViewSaveAsDocument")}
          </button>
        )}
        <button
          type="button"
          onClick={onResetToDocumentView}
          className="rounded-pill border-line text-text-soft hover:bg-panel-2 border px-3 py-1.5 text-xs transition"
        >
          {t("openViewReset")}
        </button>
      </div>
    </Section>
  );
}

/**
 * Who this sheet is editing, stated before any control is reachable.
 *
 * In experiment scope it is a plain line, because "everything" is the assumption and a switch there would
 * imply there is something to opt out of. In tile scope it carries the switch, and the switch is the
 * whole feature: on = this tile has no settings of its own and follows the experiment.
 */
function ScopeBanner({
  scope,
  usesDefault,
  onUsesDefault,
}: {
  scope: StudioViewScope;
  usesDefault: boolean;
  onUsesDefault: (next: boolean) => void;
}) {
  const t = useTranslations("editors.kit.studio.viewSettingsSheet");
  if (scope.kind === "document") {
    return (
      <div className="border-line bg-panel-2/50 flex items-center gap-2 rounded-lg border px-3 py-2">
        <Icons.Grid className="text-muted h-3.5 w-3.5 shrink-0" />
        <span className="text-text-strong text-[12px]">{t("everyViewInExperiment")}</span>
      </div>
    );
  }
  return (
    <div className="border-line bg-panel-2/50 flex flex-col gap-2 rounded-lg border px-3 py-2">
      <div className="flex items-center gap-2">
        <Icons.Crosshair className="text-muted h-3.5 w-3.5 shrink-0" />
        <span className="text-text-strong min-w-0 truncate text-[12px] font-semibold">
          {scope.trialName}
        </span>
        <span className="text-muted shrink-0 text-[11px]">{t("thisViewOnly")}</span>
      </div>
      <label className="flex min-h-[44px] cursor-pointer items-center justify-between gap-3">
        <span className="text-text-strong min-w-0 text-[12px]">
          {t("useExperimentsViewSettings")}
          <span className="text-muted mt-0.5 block text-[11px] leading-4">
            {usesDefault ? t("followsExperimentHint") : t("keepsOwnSettingsHint")}
          </span>
        </span>
        <Toggle
          checked={usesDefault}
          onChange={onUsesDefault}
          label={t("useExperimentsViewSettings")}
        />
      </label>
    </div>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <span className="text-muted text-[10px] font-semibold uppercase tracking-wider">{label}</span>
      <div className="flex flex-col gap-3">{children}</div>
    </section>
  );
}

function Row({
  label,
  note,
  children,
}: {
  label: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-text-strong text-[12px] font-medium">{label}</span>
      </div>
      {children}
      {note && <p className="text-muted text-[11px] leading-4">{note}</p>}
    </div>
  );
}

function Segmented({
  value,
  options,
  disabled,
  onChange,
}: {
  value: string | undefined;
  options: Array<{ value: string; label: string; hint?: string }>;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.hint ?? o.label}
          aria-pressed={value === o.value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            "rounded-pill border px-2.5 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
            value === o.value
              ? "border-transparent bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
              : "border-line bg-bg text-muted hover:text-text-strong",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Views per row — a stepper over any count the grid supports, with the resulting tiling drawn underneath.
 *
 * A row of numbered buttons answers "how many" but not "what will that look like", which is the actual
 * question: three narrow views and one wide one are different decisions and the number alone does not say
 * which you are making. The diagram is the answer, and it is abstract on purpose — it is about the SHAPE
 * of the tiling, not a thumbnail of the cohort.
 */
function ColumnPicker({ value, onChange }: { value: number; onChange: (columns: number) => void }) {
  const t = useTranslations("editors.kit.studio.viewSettingsSheet");
  const clamp = (n: number) => Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, n));
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <div className="rounded-pill border-line bg-bg inline-flex items-center gap-1 border px-1 py-0.5">
          <StepButton
            label={t("fewerViewsPerRow")}
            disabled={value <= MIN_COLUMNS}
            onClick={() => onChange(clamp(value - 1))}
          >
            <Icons.Minus className="h-3.5 w-3.5" />
          </StepButton>
          <span className="text-text-strong min-w-[1.5rem] text-center font-mono text-[13px] tabular-nums">
            {value}
          </span>
          <StepButton
            label={t("moreViewsPerRow")}
            disabled={value >= MAX_COLUMNS}
            onClick={() => onChange(clamp(value + 1))}
          >
            <Icons.Plus className="h-3.5 w-3.5" />
          </StepButton>
        </div>
        <span className="text-muted text-[11px]">
          {value === 1 ? t("oneWideViewPerRow") : t("viewsPerRowCount", { count: value })}
        </span>
      </div>
      <TilingDiagram columns={value} />
    </div>
  );
}

/** The tiling `columns` produces, drawn abstractly: six placeholder views laid out at that density. */
function TilingDiagram({ columns }: { columns: number }) {
  const cells = Math.max(columns * 2, 4);
  // One wide view per row is a 21:9 letterbox; anything denser is 4:3. Mirrors TrialGrid's own shapes.
  const aspect = columns === 1 ? 21 / 9 : 4 / 3;
  return (
    <div
      aria-hidden
      className="border-line bg-panel-2/60 grid gap-1 rounded-lg border p-1.5"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: cells }, (_, i) => (
        <div
          key={i}
          className="bg-line-strong/45 rounded-[3px]"
          style={{ aspectRatio: String(aspect) }}
        />
      ))}
    </div>
  );
}

function StepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="text-text-soft/80 hover:text-text-strong active:text-accent grid h-6 w-6 place-items-center transition-colors focus-visible:outline-none disabled:opacity-30"
    >
      {children}
    </button>
  );
}
