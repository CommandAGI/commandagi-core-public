"use client";

// Per-mode side panels for the Sheet editor: SchemaBrowser (data left rail), CellInspector (grid right dock, with the
// sheet's filter), ChartInspector and PivotInspector (right dock of the Chart and Pivot views: each edits the element
// the view shows, and every edit is written into the sheet's code). Monochrome + our primitives.

import { useState } from "react";
import { Icons } from "@commandagi/ui";
import { fmtNumber } from "@commandagi/appkit-ui";
import { LiveSchemaForm, type PickContext } from "@commandagi/appkit-ui/operations";
import { FieldRow, IconAction, Inspector, InspectorSection, SegmentedField, SelectField } from "@commandagi/appkit-ui/studio/creative";
import type { Cell, CellFormat, SheetChart, SheetFilter, SheetPivot } from "@commandagi/app-sheets/types";
import type { RangeField } from "@commandagi/app-sheets/range-operations";
import { elementInspector } from "../operations";
import { fieldLabel } from "./field-labels";
import type { TableInfo } from "./data/QueryEngine";
import { NUMBER_FORMATS } from "./format";
import { useTranslations } from "./messages";

// ── Schema browser (data mode, left rail) ────────────────────────────────────
export function SchemaBrowser({
  tables,
  active,
  onPick,
}: {
  tables: TableInfo[];
  active: string | null;
  onPick: (name: string) => void;
}) {
  const t = useTranslations("editors.sheets.panels");
  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto p-1.5">
        {tables.length === 0 && <div className="text-muted px-2 py-3 text-xs">{t("noTables")}</div>}
        {tables.map((t) => (
          <SchemaTable
            key={t.name}
            table={t}
            active={active === t.name}
            onPick={() => onPick(t.name)}
          />
        ))}
      </div>
    </div>
  );
}

function SchemaTable({
  table,
  active,
  onPick,
}: {
  table: TableInfo;
  active: boolean;
  onPick: () => void;
}) {
  const t = useTranslations("editors.sheets.panels");
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-0.5">
      <div
        className={`group flex min-h-8 items-center gap-1.5 rounded-lg px-2 py-1 transition-colors ${active ? "bg-panel-2 text-text-strong font-medium" : "text-text-soft hover:bg-panel-2/60 hover:text-text-strong"}`}
      >
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="text-muted shrink-0"
          aria-label={t("toggleColumns")}
        >
          {open ? (
            <Icons.ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <Icons.ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
        <button
          type="button"
          onClick={onPick}
          className="flex min-w-0 flex-1 items-baseline gap-1.5 text-left"
        >
          <span className="text-text-strong truncate text-[13px] font-medium" title={table.name}>
            {table.name}
          </span>
          {table.kind === "VIEW" && (
            <span className="text-muted shrink-0 text-[10px] uppercase">{t("viewBadge")}</span>
          )}
        </button>
        {table.rowCount != null && (
          <span className="text-muted shrink-0 text-[11px] tabular-nums">
            {fmtNumber(table.rowCount, "integer")}
          </span>
        )}
      </div>
      {open && (
        <ul className="border-line ml-5 mt-0.5 border-l pl-2">
          {table.columns.map((c) => (
            <li
              key={c.name}
              className="flex items-baseline justify-between gap-2 py-0.5 text-[12px]"
            >
              <span className="text-text truncate" title={c.name}>
                {c.name}
              </span>
              <span className="text-muted shrink-0 text-[10px]">
                {c.type.toLowerCase().replace(/\(.*\)/, "")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Cell inspector (grid mode, right dock) ────────────────────────────────────
// The dock's property rows (docs/regions.md § property rows): sections on the dock's inset, a label | value grid, the
// actions as icons.
export function CellInspector({
  refLabel,
  cell,
  onFormat,
  onClear,
  filter,
}: {
  refLabel: string;
  cell: Cell | undefined;
  onFormat: (fmt: Partial<CellFormat>) => void;
  onClear: () => void;
  /** The sheet's filter, when it has one: each criterion can be removed, or the whole filter. */
  filter?: { filter: SheetFilter; onRemove: (column: string) => void; onClearAll: () => void };
}) {
  const t = useTranslations("editors.sheets.panels");
  const fmt = cell?.fmt ?? {};
  return (
    <Inspector label={t("cell")}>
      <InspectorSection
        title={`${t("cell")} · ${refLabel}`}
        id="cell"
        actions={
          <IconAction label={t("clearCell")} tone="danger" onClick={onClear}>
            <Icons.Trash className="h-3.5 w-3.5" />
          </IconAction>
        }
      >
        {/* The cell's formula and value are the USER'S OWN CONTENT (§1c) and are shown verbatim; only the row label
            and the empty-state word are chrome. */}
        <FieldRow label={t("content")}>
          <span
            className="bg-panel-2/70 border-line text-text block min-w-0 flex-1 truncate rounded-[4px] border px-2 py-1 font-mono text-[11.5px] leading-[16px]"
            title={cell?.f ?? (cell?.v != null ? String(cell.v) : undefined)}
          >
            {cell?.f ?? (cell?.v != null ? String(cell.v) : <span className="text-muted italic">{t("emptyCell")}</span>)}
          </span>
        </FieldRow>
        <FieldRow label={t("numberFormatLabel")}>
          <SelectField
            label={t("numberFormatLabel")}
            value={NUMBER_FORMATS.find((f) => f.numFmt === fmt.numFmt)?.id ?? "general"}
            options={NUMBER_FORMATS.map((f) => ({ value: f.id, label: t(`numberFormat.${f.id}`) }))}
            onChange={(id) => onFormat({ numFmt: NUMBER_FORMATS.find((f) => f.id === id)?.numFmt })}
          />
        </FieldRow>
        <FieldRow label={t("style")}>
          <IconAction label={t("bold")} pressed={!!fmt.bold} onClick={() => onFormat({ bold: !fmt.bold })}>
            <span className="text-[12px] font-bold">B</span>
          </IconAction>
          <IconAction label={t("italic")} pressed={!!fmt.italic} onClick={() => onFormat({ italic: !fmt.italic })}>
            <span className="font-serif text-[12px] italic">I</span>
          </IconAction>
          <IconAction label={t("wrap")} pressed={!!fmt.wrap} onClick={() => onFormat({ wrap: !fmt.wrap })}>
            <WrapGlyph />
          </IconAction>
        </FieldRow>
        <FieldRow label={t("alignLabel")}>
          <SegmentedField
            label={t("alignLabel")}
            value={fmt.align ?? "left"}
            options={(["left", "center", "right"] as const).map((a) => ({ value: a, label: t(`align.${a}`), icon: <AlignGlyph to={a} /> }))}
            onChange={(a) => onFormat({ align: a })}
          />
        </FieldRow>
      </InspectorSection>

      {filter && (
        <InspectorSection
          title={t("filter", { range: filter.filter.range })}
          id="filter"
          actions={
            <IconAction label={t("clearFilter")} tone="danger" onClick={filter.onClearAll}>
              <Icons.Trash className="h-3.5 w-3.5" />
            </IconAction>
          }
        >
          <ul data-filter-criteria="">
            {filter.filter.criteria.map((c) => (
              <li key={c.column} className="flex min-h-7 items-center justify-between gap-2 text-[11.5px]">
                <span className="min-w-0 truncate">
                  <span className="text-text-strong font-medium">{c.column}</span> <span className="text-text-soft">{t(`filterTest.${c.test}`)}</span>
                  {c.value !== undefined && <span className="text-text"> {String(c.value)}</span>}
                </span>
                <IconAction label={t("removeCriterion", { column: c.column })} onClick={() => filter.onRemove(c.column)}>
                  <Icons.X className="h-3.5 w-3.5" />
                </IconAction>
              </li>
            ))}
          </ul>
        </InspectorSection>
      )}
    </Inspector>
  );
}

/** Text lines set to one side (Align left / center / right). */
function AlignGlyph({ to }: { to: "left" | "center" | "right" }) {
  const x = (w: number) => (to === "left" ? 4 : to === "right" ? 20 - w : 12 - w / 2);
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      {([[6, 16], [10, 10], [14, 16], [18, 10]] as const).map(([y, w]) => (
        <path key={y} d={`M${x(w)} ${y}h${w}`} />
      ))}
    </svg>
  );
}

/** A line that runs on and turns down under itself (Wrap text). */
function WrapGlyph() {
  return (
    <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h16M4 12h13a3 3 0 0 1 0 6h-4m2-2-2 2 2 2M4 18h5" />
    </svg>
  );
}

// ── Chart and pivot inspectors (the Chart and Pivot views' right dock) ────────
/**
 * The element the view shows, drawn from the declaration of the operation that inserts it (`elementInspector`): its
 * fields, their names and what each takes. Each field is written into the sheet's code when its change is complete; a
 * value the declaration refuses (no series) stays at its field with the sentence and is not written. `fields` are the
 * names in the first row of its range, what a field or a series is chosen from; the range is typed or taken from the
 * grid's selection (`pick.range`).
 */
function ElementInspector<E extends SheetChart | SheetPivot>({ kind, element, fields, pick, onChange, onDelete }: { kind: "chart" | "pivot"; element: E; fields: RangeField[]; pick?: PickContext; onChange: (patch: Partial<Omit<E, "id">>) => void; onDelete: () => void }) {
  const t = useTranslations("editors.sheets.panels");
  const { schema, labels } = elementInspector(kind === "chart" ? "insertChart" : "pivotTable");
  const names = fields.map((f) => ({ value: f.name, label: fieldLabel(f, t) }));
  const own: PickContext = {
    ...pick,
    field: { value: () => undefined, options: () => names },
    series: { value: () => undefined, options: () => names },
  };
  const { id: _id, ...value } = element;
  return (
    <Inspector label={t(`${kind}`)} className="h-full">
      <div data-inspector={kind} className="contents">
        <InspectorSection
          title={t(`${kind}`)}
          id={kind}
          actions={
            <IconAction label={t(kind === "chart" ? "deleteChart" : "deletePivot")} tone="danger" onClick={onDelete}>
              <Icons.Trash className="h-3.5 w-3.5" />
            </IconAction>
          }
        >
          <LiveSchemaForm
            key={element.id}
            schema={schema}
            value={value}
            pick={own}
            labels={{ ...labels, fields: "params" }}
            onCommit={(patch) => {
              // A cell reference is written as a sheet shows it.
              for (const k of ["range", "at"] as const) if (typeof patch[k] === "string") patch[k] = (patch[k] as string).trim().toUpperCase();
              onChange(patch as Partial<Omit<E, "id">>);
            }}
          />
        </InspectorSection>
      </div>
    </Inspector>
  );
}

export function ChartInspector(props: { chart: SheetChart; fields: RangeField[]; pick?: PickContext; onChange: (patch: Partial<Omit<SheetChart, "id">>) => void; onDelete: () => void }) {
  return <ElementInspector kind="chart" element={props.chart} fields={props.fields} pick={props.pick} onChange={props.onChange} onDelete={props.onDelete} />;
}

export function PivotInspector(props: { pivot: SheetPivot; fields: RangeField[]; pick?: PickContext; onChange: (patch: Partial<Omit<SheetPivot, "id">>) => void; onDelete: () => void }) {
  return <ElementInspector kind="pivot" element={props.pivot} fields={props.fields} pick={props.pick} onChange={props.onChange} onDelete={props.onDelete} />;
}
