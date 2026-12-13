"use client";

/**
 * The controls of the **Parameters** panel, rendered at either of its two scopes: the experiment's
 * defaults at the top of the tab, or one trial's own settings inside its expanded box.
 *
 * Two families live here, and the panel deliberately draws them the same way:
 *
 *  - {@link ParamGroups} — the EXPERIMENTAL VARIABLES (`trial.params`, cascaded over
 *    `doc.meta["params:defaults"]`; see ./paramScope.ts).
 *  - {@link DisplayGroups} — the LAYERS (`doc.view`, cascaded over per-trial keys; see ./tileView.ts).
 *
 * They remain different things — one changes what a trial COMPUTES and shows up in Compare, the other
 * changes what you can SEE of it and never does — but "what stratum am I looking at" and "what am I
 * varying" are both answered per trial, and answering them in two different rooms is what the Layers tab
 * was. One renderer for every studio, driven by the descriptors a definition declares.
 *
 * These controls are deliberately COMPACT: a trial box is ~15rem wide and several may be open at once, so
 * a label-left / control-right line at 11–12px is the unit, not a form field.
 */
import { useTranslations } from "../messages";
import { Checkbox, Icons, cn } from "@commandagi/ui";
import type { StudioParam, StudioParamGroup, StudioView } from "@commandagi/primitives";
import { hasPath, patchPath, readPath } from "./paramScope";
import { displayControlFields } from "./tileView";
import { isLayerControl, type StudioDisplayControl } from "./types";
import { fmtNumber } from "../host";

export { patchPath, readPath } from "./paramScope";

/**
 * What a surface editing the NARROWER scope can do about a field: say whether this trial states its own
 * value, and put it back on the experiment's. Absent at experiment scope, where there is nothing above
 * to fall back to.
 */
export interface ScopeOverride {
  has: (fields: string[]) => boolean;
  clear: (fields: string[]) => void;
}

export function ParamGroups({
  groups,
  values,
  own,
  onChange,
  onReset,
  disabled,
}: {
  groups: StudioParamGroup[];
  /** The EFFECTIVE values — what this scope computes with, defaults included. What the controls show. */
  values: Record<string, unknown>;
  /**
   * The record an edit is written into. At trial scope this is the trial's SPARSE override record, which
   * is what keeps a patch minimal: rooting it in the effective values would copy the whole resolved
   * group onto the trial the first time one field of it was touched.
   */
  own?: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
  /** Put one parameter back on the experiment's default. Only passed at trial scope. */
  onReset?: (key: string) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("editors.kit.studio.paramControls");
  if (!groups.length) return null;
  const target = own ?? values;
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {groups.map((group) => (
        <fieldset key={group.id} className="flex min-w-0 flex-col gap-3" disabled={disabled}>
          <legend className="text-text-strong mb-2 text-xs font-semibold">{group.label}</legend>
          {group.note && (
            <details className="text-muted text-xs leading-5">
              <summary className="hover:text-text-strong cursor-pointer">
                {t("aboutGroup", { label: group.label })}
              </summary>
              <p className="pt-2">{group.note}</p>
            </details>
          )}
          {group.params.map((param) => {
            const overridden = !!own && hasPath(own, param.key);
            return (
              <OverrideRow
                key={param.key}
                overridden={overridden}
                label={param.label}
                onReset={onReset && overridden ? () => onReset(param.key) : undefined}
              >
                <ParamControl
                  param={param}
                  value={readPath(values, param.key)}
                  onChange={(v) => onChange(patchPath(target, param.key, v))}
                  disabled={disabled}
                />
              </OverrideRow>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

/**
 * One line of the narrower scope: the control, marked when this trial states its own value, with the one
 * gesture that puts it back.
 *
 * The mark is a bare rule down the left edge in the accent — the same "this is yours" grammar the rename
 * underline uses — rather than a badge or a filled plate, because it has to read at a glance down a
 * column of a dozen rows without competing with the values themselves.
 */
function OverrideRow({
  overridden,
  label,
  onReset,
  children,
}: {
  overridden: boolean;
  label: string;
  onReset?: () => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("editors.kit.studio.paramControls");
  if (!overridden) return <>{children}</>;
  return (
    <div className="border-accent -ml-1.5 flex items-start gap-1 border-l-2 pl-1">
      <div className="min-w-0 flex-1">{children}</div>
      {onReset && (
        <ResetButton label={t("resetToExperimentDefault", { label })} onClick={onReset} />
      )}
    </div>
  );
}

/**
 * The one-tap "follow the experiment again".
 *
 * Its box is 24px so a dense rail stays dense, and its HIT AREA is 44px via an inset-negative ::after —
 * the touch target and the drawn control are different things, and shrinking the second is not a reason
 * to shrink the first.
 */
function ResetButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      className="text-muted/70 hover:text-text-strong relative grid h-6 w-6 shrink-0 place-items-center transition-colors after:absolute after:-inset-[10px] after:content-[''] focus-visible:outline-none"
    >
      <Icons.Undo className="h-3.5 w-3.5" />
    </button>
  );
}

function ParamControl({
  param,
  value,
  onChange,
  disabled,
}: {
  param: StudioParam;
  value: unknown;
  onChange: (v: unknown) => void;
  disabled?: boolean;
}) {
  const t = useTranslations("editors.kit.studio.paramControls");
  switch (param.kind) {
    case "range": {
      const n = typeof value === "number" ? value : param.min;
      return (
        <label className="flex min-w-0 flex-col gap-2 py-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="text-text-soft min-w-0 text-xs leading-5">{param.label}</span>
            <span className="text-text-strong shrink-0 font-mono text-xs tabular-nums">
              {param.format ? param.format(n) : `${round(n)}${param.unit ? ` ${param.unit}` : ""}`}
            </span>
          </span>
          <input
            type="range"
            min={param.min}
            max={param.max}
            step={param.step ?? (param.max - param.min) / 100}
            value={n}
            disabled={disabled}
            onChange={(e) => onChange(Number(e.target.value))}
            className="h-5 w-full min-w-0 accent-[var(--accent)]"
            aria-label={param.label}
          />
        </label>
      );
    }

    case "choice": {
      const current = typeof value === "string" ? value : param.options[0]?.value;
      return (
        <div className="flex flex-col gap-1">
          <span className="text-text-soft text-xs">{param.label}</span>
          <div className="flex flex-wrap gap-1">
            {param.options.map((o) => (
              <button
                key={o.value}
                type="button"
                disabled={disabled}
                title={o.hint}
                aria-pressed={current === o.value}
                onClick={() => onChange(o.value)}
                className={cn(
                  "rounded-lg border px-2.5 py-1.5 text-xs transition",
                  current === o.value
                    ? "border-transparent bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                    : "border-line text-muted hover:border-muted hover:text-text-strong",
                )}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      );
    }

    case "select": {
      const current = typeof value === "string" ? value : "";
      const selected = param.options.find((o) => o.value === current);
      // A native select keeps the long model catalogs keyboard-navigable and searchable for free; a
      // hand-rolled popover in a 15rem rail would be worse at both.
      return (
        <label className="flex flex-col gap-1">
          <span className="text-text-soft text-xs">{param.label}</span>
          <div className="relative">
            <select
              value={current}
              disabled={disabled}
              onChange={(e) => onChange(e.target.value)}
              className="border-line bg-bg text-text-strong min-h-9 w-full appearance-none rounded-lg border px-2.5 py-2 pr-7 text-xs"
              aria-label={param.label}
            >
              {!selected && (
                <option value="" disabled>
                  {param.placeholder ?? t("choosePlaceholder")}
                </option>
              )}
              {groupOptions(param.options).map(([group, options]) =>
                group ? (
                  <optgroup key={group} label={group}>
                    {options.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </optgroup>
                ) : (
                  options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))
                ),
              )}
            </select>
            <Icons.ChevronDown className="text-muted pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2" />
          </div>
        </label>
      );
    }

    case "text":
      return (
        <label className="flex flex-col gap-1">
          <span className="text-text-soft text-xs">{param.label}</span>
          <input
            type="text"
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            spellCheck={false}
            placeholder={param.placeholder}
            onChange={(e) => onChange(e.target.value)}
            className={cn(
              "border-line bg-bg text-text-strong placeholder:text-muted w-full rounded-md border px-2 py-1 text-[11px]",
              param.mono && "font-mono",
            )}
            aria-label={param.label}
          />
        </label>
      );

    case "toggle":
      return (
        <label className="flex cursor-pointer items-center gap-2" title={param.hint}>
          <Checkbox
            checked={value === true}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span className="text-text-strong text-[11px]">{param.label}</span>
        </label>
      );

    case "multi": {
      const on = new Set(Array.isArray(value) ? (value as string[]) : []);
      return (
        <div className="flex flex-col gap-1">
          <span className="text-text-soft text-xs">{param.label}</span>
          <div className="flex flex-wrap gap-1">
            {param.options.map((o) => {
              const active = on.has(o.value);
              return (
                <button
                  key={o.value}
                  type="button"
                  disabled={disabled}
                  aria-pressed={active}
                  onClick={() => {
                    const next = new Set(on);
                    if (active) next.delete(o.value);
                    else next.add(o.value);
                    // Preserve the DECLARED order rather than click order, so the same set always
                    // serializes the same way and a diff between two trials is readable.
                    onChange(
                      param.options.filter((opt) => next.has(opt.value)).map((opt) => opt.value),
                    );
                  }}
                  className={cn(
                    "rounded-lg border px-2.5 py-1.5 text-xs transition",
                    active
                      ? "border-transparent bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)]"
                      : "border-line text-muted hover:border-muted hover:text-text-strong",
                  )}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>
      );
    }
  }
}

/**
 * **The layers** — what stratum of the subject is drawn, at whichever scope this instance is editing.
 *
 * These controls used to be scattered by their TYPE rather than by their meaning: the bond representation
 * was a segmented pill on the toolbar because it is an exclusive choice, the electron cloud and the nuclei
 * were flag chips beside it because they are booleans, what a subject is wearing was a select in a modal,
 * which anatomical systems are visible was a per-trial parameter, and the map's actual layers were a
 * collapsed chip with a number on it. Four widgets, four locations, one question — *what am I looking at?*
 *
 * They are all layers. An electron cloud is a stratum of a molecule the same way the cardiovascular system
 * is a stratum of a body and a choropleth is a stratum of a map; that some strata are mutually exclusive
 * (you draw ONE bond representation) and others compose (cloud AND nuclei) is a property of each family,
 * not a reason to put them in different rooms. So one list, grouped by family, offered at both scopes —
 * an experiment-wide default at the top of the panel and an override inside any trial that differs.
 *
 * What is NOT here: how the picture is MADE. Projection, lighting, backdrop, whether the camera turns, how
 * many views fit across — those are independent of what is in the frame and live in ⋯ → View.
 */
export function DisplayGroups({
  controls,
  view,
  override,
  disabled,
  onMode,
  onToggle,
  onOption,
  extras,
}: {
  controls: StudioDisplayControl[];
  /** The RESOLVED view for this scope: the document's, or one trial's with its overrides applied. */
  view: StudioView;
  /** Trial scope only: whether a family is this trial's own, and how to put it back. */
  override?: ScopeOverride;
  disabled?: boolean;
  onMode: (value: string) => void;
  onToggle: (id: string, next: boolean) => void;
  onOption: (id: string, value: string) => void;
  /** File-backed layers a studio appends under the declared ones (geo's `.layer` folder). */
  extras?: React.ReactNode;
}) {
  const t = useTranslations("editors.kit.studio.paramControls");
  const layers = controls.filter(isLayerControl);
  if (layers.length === 0 && !extras) return null;

  return (
    <div className="flex flex-col gap-3">
      {layers.map((control) => {
        const fields = displayControlFields(control);
        const owned = override?.has(fields) ?? false;
        const onReset = override && owned ? () => override.clear(fields) : undefined;

        switch (control.kind) {
          case "mode": {
            const current = view.mode ?? control.options[0]?.value;
            return (
              <Family
                key={control.id}
                label={control.label}
                exclusive
                owned={owned}
                onReset={onReset}
              >
                {control.options.map((o) => (
                  <LayerRow
                    key={o.value}
                    label={o.label}
                    hint={o.hint}
                    on={current === o.value}
                    exclusive
                    disabled={disabled}
                    onClick={() => onMode(o.value)}
                  />
                ))}
              </Family>
            );
          }
          case "select": {
            const current = view.options[control.id] ?? control.options[0]?.value ?? "";
            return (
              <Family
                key={control.id}
                label={control.label}
                note={control.note}
                exclusive
                owned={owned}
                onReset={onReset}
              >
                {control.options.map((o) => (
                  <LayerRow
                    key={o.value}
                    label={o.label}
                    hint={o.hint}
                    on={current === o.value}
                    exclusive
                    disabled={disabled}
                    onClick={() => onOption(control.id, o.value)}
                  />
                ))}
              </Family>
            );
          }
          case "multi": {
            return (
              <Family key={control.id} label={control.label} owned={owned} onReset={onReset}>
                {control.options.length === 0 ? (
                  <p className="text-muted px-1 py-1 text-[11px]">{t("nothingHereYet")}</p>
                ) : (
                  control.options.map((o) => {
                    const id = `${control.id}:${o.value}`;
                    const on = view.toggles[id] ?? control.defaultOn ?? false;
                    return (
                      <LayerRow
                        key={o.value}
                        label={o.label}
                        hint={o.hint}
                        on={on}
                        disabled={disabled}
                        onClick={() => onToggle(id, !on)}
                      />
                    );
                  })
                )}
              </Family>
            );
          }
          case "toggle": {
            // A single flag is its own family, so it renders as one row — repeating the label as a
            // group heading above it would say the same word twice.
            const on = view.toggles[control.id] ?? control.defaultOn ?? false;
            return (
              <section key={control.id} className="flex flex-col">
                <div className="flex items-center gap-1">
                  <div className="min-w-0 flex-1">
                    <LayerRow
                      label={control.label}
                      on={on}
                      disabled={disabled}
                      onClick={() => onToggle(control.id, !on)}
                    />
                  </div>
                  {onReset && (
                    <ResetButton
                      label={t("resetToExperimentDefault", { label: control.label })}
                      onClick={onReset}
                    />
                  )}
                </div>
                {control.hint && (
                  <p className="text-muted px-1 pt-0.5 text-[11px] leading-4">{control.hint}</p>
                )}
              </section>
            );
          }
          default:
            return null;
        }
      })}

      {extras}
    </div>
  );
}

function Family({
  label,
  note,
  exclusive,
  owned,
  onReset,
  children,
}: {
  label: string;
  note?: string;
  exclusive?: boolean;
  /** This trial states its own value for the family — drawn the way an overridden parameter is. */
  owned?: boolean;
  onReset?: () => void;
  children: React.ReactNode;
}) {
  const t = useTranslations("editors.kit.studio.paramControls");
  return (
    <section
      className={cn("flex flex-col gap-0.5", owned && "border-accent -ml-1.5 border-l-2 pl-1")}
    >
      <div className="flex items-baseline justify-between gap-2 px-1 pb-0.5">
        <span className="text-muted text-[10px] font-semibold uppercase tracking-wider">
          {label}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {exclusive && (
            <span
              className="text-muted/70 text-[9px] uppercase tracking-wide"
              title={t("oneAtATime")}
            >
              {t("one")}
            </span>
          )}
          {onReset && (
            <ResetButton label={t("resetToExperimentDefault", { label })} onClick={onReset} />
          )}
        </span>
      </div>
      {children}
      {note && <p className="text-muted px-1 pt-1 text-[11px] leading-4">{note}</p>}
    </section>
  );
}

/**
 * One layer. The eye is the control, exactly as it is for a trial in the Parameters panel and for a map
 * layer in geo's own list — so "is this drawn?" is answered by the same affordance everywhere in the app.
 */
function LayerRow({
  label,
  hint,
  on,
  exclusive,
  disabled,
  onClick,
}: {
  label: string;
  hint?: string;
  on: boolean;
  exclusive?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={hint ?? label}
      aria-pressed={on}
      className="hover:bg-panel-2/60 group flex w-full items-center gap-2 rounded-md px-1 py-1 text-left transition-colors focus-visible:outline-none disabled:opacity-50"
    >
      <span
        className={cn(
          "grid h-5 w-5 shrink-0 place-items-center transition-colors",
          on ? "text-text-strong" : "text-muted/45 group-hover:text-text-soft",
        )}
      >
        {exclusive ? (
          on ? (
            <Icons.Check className="h-3.5 w-3.5" />
          ) : (
            <span className="h-1.5 w-1.5 rounded-full bg-current" />
          )
        ) : on ? (
          <Icons.Eye className="h-3.5 w-3.5" />
        ) : (
          <Icons.EyeOff className="h-3.5 w-3.5" />
        )}
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-[12px]",
          on ? "text-text-strong font-medium" : "text-muted",
        )}
      >
        {label}
      </span>
    </button>
  );
}

/** Group `select` options by their optional `group`, preserving first-seen order. Ungrouped → key "". */
function groupOptions(
  options: Array<{ value: string; label: string; group?: string }>,
): Array<[string, typeof options]> {
  const out: Array<[string, typeof options]> = [];
  const index = new Map<string, number>();
  for (const o of options) {
    const key = o.group ?? "";
    let at = index.get(key);
    if (at === undefined) {
      at = out.length;
      index.set(key, at);
      out.push([key, []]);
    }
    out[at]![1].push(o);
  }
  return out;
}

/** Trim a slider's float noise without hiding a genuinely small step. */
function round(n: number): string {
  if (Number.isInteger(n)) return fmtNumber(n, "integer");
  // Round to the display precision FIRST (two digits under 1, otherwise one), then let `"auto"` render
  // what survives — same output as the old `maximumFractionDigits`, and the readout stays inside its
  // fixed-width monospace cell in every locale.
  const step = Math.abs(n) < 1 ? 100 : 10;
  return fmtNumber(Math.round(n * step) / step, "auto");
}
