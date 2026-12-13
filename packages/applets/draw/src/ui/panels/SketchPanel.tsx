"use client";
// The right panel for a SKETCH node: placement and style always; while the sketch is open for editing,
// the solve's verdict, the constraint palette and the constraint list.
//
// Everything it says about the sketch is graphics': the palette is `constraintProposals` (typed operands
// and the tangent/equal pair lists, so a button is enabled exactly when the solver can take it), the
// verdict is `solveSketch`'s (status, remaining freedom, and WHICH constraints conflict or are
// redundant), and per-selection freedom is `sketchFreedom`. Nothing here counts constraints to guess
// whether a sketch is defined. Presentational: every change is a callback.

import { useEffect, useState } from "react";
import { Badge, Icons, Toggle, cn } from "@commandagi/ui";
import { ColorField, FieldRow, IconAction, Inspector, InspectorEmpty, InspectorSection } from "@commandagi/appkit-ui/studio/creative";
import {
  CONSTRAINT_KINDS,
  constraintKind,
  type ConstraintKind,
} from "@commandagi/2d-core/geometry/constraints";
import {
  constraintProposals,
  type ConstraintProposal,
  type Sketch,
  type SketchId,
  type SketchSolveStatus,
} from "@commandagi/2d-core/sketch";
import { SKETCH_UNIT_PX, isSketchUnit } from "../../graph/sketch.js";
import type { SketchToolId } from "../sketchTools.js";
import type { SketchSolverState } from "../useSketchSolver.js";
import { useTranslations } from "../../messages.js";

/** What the last solve of the open sketch said, as the panel shows it. */
export interface SketchPanelSolve {
  status: SketchSolveStatus;
  dof: number;
  conflicting: SketchId[];
  redundant: SketchId[];
  /** `sketchProblems` — structural defects, found without a solver. */
  problems: string[];
}

const DEG = 180 / Math.PI;
const isAngle = (k: ConstraintKind) => k === "angle" || k === "axisAngle";
const fmt = (v: number) => String(Number(v.toFixed(3)));

export function SketchPanel({
  params,
  sketch,
  editing,
  subTool,
  selection,
  solver,
  solve,
  selectionFree,
  onEdit,
  onDone,
  onPatchParams,
  onApply,
  onSetValue,
  onToggleReference,
  onRemove,
  onToggleConstruction,
  onToggleFixed,
  onSelect,
}: {
  params: Record<string, unknown>;
  sketch: Sketch;
  editing: boolean;
  /** The armed sketch sub-tool, for the hint line; `null` when selecting. */
  subTool: SketchToolId | null;
  selection: readonly SketchId[];
  solver: SketchSolverState;
  solve: SketchPanelSolve | null;
  /** The most any selected entity can still move (`sketchFreedom`); `null` when not measurable. */
  selectionFree: number | null;
  onEdit: () => void;
  onDone: () => void;
  onPatchParams: (patch: Record<string, unknown>) => void;
  onApply: (proposal: ConstraintProposal) => void;
  /** A dimension's new value, in MODEL units (lengths in sketch units, angles in radians). */
  onSetValue: (id: SketchId, value: number) => void;
  onToggleReference: (id: SketchId) => void;
  onRemove: (ids: SketchId[]) => void;
  onToggleConstruction: (ids: SketchId[]) => void;
  onToggleFixed: (ids: SketchId[]) => void;
  onSelect: (ids: SketchId[]) => void;
}) {
  const t = useTranslations("editors.draw.sketch");
  const unit = isSketchUnit(params.unit) ? params.unit : "mm";
  const num = (k: string, d: number) => (typeof params[k] === "number" ? (params[k] as number) : d);
  const str = (k: string, d: string) => (typeof params[k] === "string" && params[k] ? (params[k] as string) : d);
  const fill = typeof params.fill === "string" && params.fill && params.fill !== "none" ? params.fill : null;

  const proposals = editing ? constraintProposals(sketch, selection) : [];
  const byKind = new Map(proposals.map((p) => [p.kind, p]));
  const label = (k: ConstraintKind) => t(`constraints.${k}`);
  const refList = (ids: readonly SketchId[]) =>
    ids
      .map((id) => {
        const c = sketch.constraints[id];
        return c ? t("status.constraintRef", { label: label(c.kind), n: sketch.constraintOrder.indexOf(id) + 1 }) : null;
      })
      .filter(Boolean)
      .join(", ");

  const selPoints = selection.filter((id) => sketch.points[id]);
  const selEntities = selection.filter((id) => sketch.points[id] || sketch.segments[id]);
  const conflicting = new Set(solve?.conflicting ?? []);
  const redundant = new Set(solve?.redundant ?? []);

  return (
    <Inspector label={t("title")} className="min-h-0 flex-1">
      <div className="border-line flex h-9 shrink-0 items-center justify-between gap-2 border-b px-[var(--rdock-inset,14px)]">
        <span className="text-text text-[12px] font-medium">{t("title")}</span>
        <IconAction label={editing ? t("done") : t("edit")} pressed={editing} onClick={editing ? onDone : onEdit} data-sketch-edit="">
          {editing ? <Icons.Check className="h-3.5 w-3.5" /> : <Icons.Pencil className="h-3.5 w-3.5" />}
        </IconAction>
      </div>

      {editing && (
        <div className="flex flex-col gap-1.5 px-[var(--rdock-inset,14px)] py-2">
          <Verdict />
          <p className="text-muted text-[11px] leading-snug">{subTool ? t(`hints.${subTool}`) : t("hints.select")}</p>
        </div>
      )}

      {editing && (
        <InspectorSection title={t("sections.selection")} id="sketch-selection">
          <div className="text-text-soft pb-1.5 text-[11.5px]">
            {selEntities.length ? t("selection.count", { count: selEntities.length }) : t("selection.none")}
            {selEntities.length > 0 && selectionFree !== null && (
              <span className="text-muted"> · {t("status.selectionFree", { count: selectionFree })}</span>
            )}
          </div>
          {selEntities.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <SmallBtn onClick={() => onToggleConstruction(selEntities)}>{t("actions.construction")}</SmallBtn>
              {selPoints.length > 0 && (
                <SmallBtn onClick={() => onToggleFixed(selPoints)}>
                  {selPoints.every((id) => sketch.points[id]?.fixed) ? t("actions.unfix") : t("actions.fix")}
                </SmallBtn>
              )}
              <span className="flex-1" />
              <IconAction label={t("actions.delete")} tone="danger" onClick={() => onRemove(selEntities)}>
                <Icons.Trash className="h-3.5 w-3.5" />
              </IconAction>
            </div>
          )}
        </InspectorSection>
      )}

      {editing && (
        <InspectorSection title={t("sections.constrain")} id="sketch-constrain">
          <div className="grid grid-cols-2 gap-1.5">
            {CONSTRAINT_KINDS.map((def) => {
              const p = byKind.get(def.kind);
              const needs = t("operands", {
                list: def.operands.map((o) => t(`operand.${o}`)).join(", "),
              });
              return (
                <button
                  key={def.kind}
                  type="button"
                  disabled={!p}
                  title={needs}
                  onClick={() => p && onApply(p)}
                  className={cn(
                    "h-7 rounded-sm border px-2 text-left text-[11px] transition",
                    p ? "border-line text-text hover:border-line-strong hover:bg-panel-3" : "border-line/60 text-muted cursor-not-allowed opacity-50",
                  )}
                >
                  {label(def.kind)}
                </button>
              );
            })}
          </div>
        </InspectorSection>
      )}

      {editing && (
        <InspectorSection title={t("sections.constraints")} id="sketch-constraints">
          {sketch.constraintOrder.length === 0 ? (
            <InspectorEmpty className="py-1">{t("empty")}</InspectorEmpty>
          ) : (
            <ul className="flex flex-col">
              {sketch.constraintOrder.map((id, i) => {
                const c = sketch.constraints[id];
                if (!c) return null;
                const def = constraintKind(c.kind);
                const tone = conflicting.has(id) ? "text-bad" : redundant.has(id) ? "text-warn" : "text-text-strong";
                return (
                  <li key={id} className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelect(c.entities)}
                      className={cn("h-7 min-w-0 flex-1 truncate text-left text-[11.5px]", tone)}
                    >
                      {label(c.kind)} <span className="text-muted">#{i + 1}</span>
                    </button>
                    {def?.value && c.value !== undefined && (
                      <DimField
                        value={isAngle(c.kind) ? c.value * DEG : c.value}
                        suffix={isAngle(c.kind) ? "°" : t(`units.${unit}`)}
                        readOnly={!!c.reference}
                        aria={t("valueAria", { label: label(c.kind) })}
                        onCommit={(v) => onSetValue(id, isAngle(c.kind) ? v / DEG : v)}
                      />
                    )}
                    {def?.value && (
                      <button
                        type="button"
                        onClick={() => onToggleReference(id)}
                        title={c.reference ? t("actions.driven") : t("actions.driving")}
                        className={cn(
                          "h-6 shrink-0 rounded-sm border px-1.5 text-[10px]",
                          c.reference ? "bg-panel-2 text-text-soft border-line" : "border-line text-muted",
                        )}
                      >
                        {c.reference ? t("actions.driven") : t("actions.driving")}
                      </button>
                    )}
                    <IconAction label={t("actions.remove")} onClick={() => onRemove([id])}>
                      <Icons.X className="h-3.5 w-3.5" />
                    </IconAction>
                  </li>
                );
              })}
            </ul>
          )}
        </InspectorSection>
      )}

      <InspectorSection title={t("sections.placement")} id="sketch-placement">
          <FieldRow label={t("fields.x")}>
            <NumInput aria={t("fields.x")} value={num("x", 0)} onCommit={(v) => onPatchParams({ x: v })} />
          </FieldRow>
          <FieldRow label={t("fields.y")}>
            <NumInput aria={t("fields.y")} value={num("y", 0)} onCommit={(v) => onPatchParams({ y: v })} />
          </FieldRow>
          <FieldRow label={t("fields.unit")}>
            <select
              aria-label={t("fields.unit")}
              value={unit}
              onChange={(e) => onPatchParams({ unit: e.target.value })}
              className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none"
            >
              {(Object.keys(SKETCH_UNIT_PX) as (keyof typeof SKETCH_UNIT_PX)[]).map((u) => (
                <option key={u} value={u}>
                  {t(`units.${u}`)}
                </option>
              ))}
            </select>
          </FieldRow>
          <FieldRow label={t("fields.drawingScale")}>
            <NumInput aria={t("fields.drawingScale")} value={num("drawingScale", 1)} onCommit={(v) => v > 0 && onPatchParams({ drawingScale: v })} />
          </FieldRow>
      </InspectorSection>

      <InspectorSection title={t("sections.style")} id="sketch-style">
          <FieldRow label={t("fields.strokeColor")}>
            <ColorField label={t("fields.strokeColor")} value={str("strokeColor", "#111111")} onChange={(v) => onPatchParams({ strokeColor: v })} />
          </FieldRow>
          <FieldRow label={t("fields.strokeWidth")}>
            <NumInput aria={t("fields.strokeWidth")} value={num("strokeWidth", 1.5)} onCommit={(v) => v >= 0 && onPatchParams({ strokeWidth: v })} />
          </FieldRow>
          <FieldRow label={t("fields.fill")}>
            {fill ? (
              <>
                <ColorField label={t("fields.fill")} value={fill} onChange={(v) => onPatchParams({ fill: v })} />
                <IconAction label={t("fields.noFill")} onClick={() => onPatchParams({ fill: "" })}>
                  <Icons.X className="h-3.5 w-3.5" />
                </IconAction>
              </>
            ) : (
              <button type="button" onClick={() => onPatchParams({ fill: "#e4e4e7" })} className="border-line text-text-soft hover:bg-panel-3 hover:text-text h-6 rounded-sm border px-2 text-[11px] min-w-0 flex-1 text-left">
                {t("fields.noFill")}
              </button>
            )}
          </FieldRow>
          <FieldRow label={t("fields.annotations")}>
            <Toggle checked={params.annotations !== false} onChange={(v) => onPatchParams({ annotations: v })} label={t("fields.annotations")} />
          </FieldRow>
      </InspectorSection>
    </Inspector>
  );

  function Verdict() {
    if (solver.status === "loading" || solver.status === "idle") return <Badge>{t("status.loading")}</Badge>;
    if (solver.status === "error") return <Badge tone="bad">{t("status.error", { message: solver.message })}</Badge>;
    if (!solve) return <Badge>{t("status.pending")}</Badge>;
    return (
      <div className="flex flex-col gap-1.5">
        {solve.status === "ok" && solve.dof === 0 && <Badge tone="good">{t("status.ok")}</Badge>}
        {(solve.status === "under" || (solve.status === "ok" && solve.dof > 0)) && (
          <Badge tone="warn">{t("status.under", { count: solve.dof })}</Badge>
        )}
        {solve.status === "over" && <Badge tone="bad">{t("status.over")}</Badge>}
        {solve.status === "inconsistent" && <Badge tone="bad">{t("status.inconsistent")}</Badge>}
        {solve.conflicting.length > 0 && (
          <p className="text-bad text-[11px] leading-snug">{t("status.conflicting", { list: refList(solve.conflicting) })}</p>
        )}
        {solve.redundant.length > 0 && (
          <p className="text-warn text-[11px] leading-snug">{t("status.redundant", { list: refList(solve.redundant) })}</p>
        )}
        {solve.problems.length > 0 && (
          <p className="text-bad text-[11px] leading-snug">{t("status.problems", { list: solve.problems.join("; ") })}</p>
        )}
      </div>
    );
  }
}

function SmallBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="border-line text-text-soft hover:bg-panel-3 hover:text-text h-6 rounded-sm border px-2 text-[11px]"
    >
      {children}
    </button>
  );
}

/** A number that commits on blur / Enter — a dimension re-solves the sketch, so not on every keystroke. */
function NumInput({ value, onCommit, aria }: { value: number; onCommit: (v: number) => void; aria: string }) {
  const [draft, setDraft] = useState(fmt(value));
  useEffect(() => setDraft(fmt(value)), [value]);
  const commit = () => {
    const v = Number(draft);
    if (Number.isFinite(v) && v !== value) onCommit(v);
    else setDraft(fmt(value));
  };
  return (
    <input
      inputMode="decimal"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
      aria-label={aria}
      className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none flex-1 text-right font-mono tabular-nums"
    />
  );
}

function DimField({
  value,
  suffix,
  readOnly,
  aria,
  onCommit,
}: {
  value: number;
  suffix: string;
  readOnly: boolean;
  aria: string;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState(fmt(value));
  useEffect(() => setDraft(fmt(value)), [value]);
  const commit = () => {
    const v = Number(draft);
    if (Number.isFinite(v) && Math.abs(v - value) > 1e-12) onCommit(v);
    else setDraft(fmt(value));
  };
  return (
    <span className="flex shrink-0 items-center gap-1">
      <input
        aria-label={aria}
        inputMode="decimal"
        readOnly={readOnly}
        value={readOnly ? `(${fmt(value)})` : draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-16 rounded-sm border bg-transparent px-1.5 text-right font-mono text-[11.5px] tabular-nums outline-none"
      />
      <span className="text-muted text-[10px]">{suffix}</span>
    </span>
  );
}
