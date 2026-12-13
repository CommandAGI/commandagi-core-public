/**
 * A WORKBOOK WHOSE SOURCE OF TRUTH IS CODE — the grid's edits, written back into the `.sheet.tsx`, `.sheet.py` or
 * `.sheet.rs` that declares the workbook (docs/formats.md § code as the source of truth: the general engine).
 *
 * The file runs in the sandbox and declares the workbook JSON the grid edits (the SDK's `office`), with where each
 * sheet, cell, column and row was written. `writeBackWorkbook` compares the workbook as the file declared it with the
 * edited one — sheets by id, cells by their A1 reference — and says each difference to the general write-back, which
 * writes it in the file's language: typing into a cell rewrites its `value` (or `formula`) literal, a format adds or
 * removes one attribute, a new cell is a new `cell` in reading order, a cleared one loses its line. A chart and a pivot
 * table are one element each, compared by their place among the sheet's (an edit rewrites the attribute it changed); the
 * sheet's filter is one `filter` whose `criterion`s are compared by column. Nothing else in the file changes.
 *
 * A moved sheet is cut and written where it now is, with grid edits applied before the cut so comments inside it
 * travel with it.
 *
 * A data sheet says what it reads instead of holding cells: `<sheet name source query format />`, its source a file
 * beside the workbook, an http(s) URL or `surface:<id>`. An edit to its source or query rewrites that literal.
 *
 * Refused, by name: a value the code computes (a cell made in a loop, a `value={price * 2}`), and a data source the
 * code cannot say (a remote source with no URL or a table, a surface's parameters, a workbook's own file).
 *
 * PURE: text and documents in, text or a refusal out.
 */

import { codeSource, refuse, sourceLanguage, type ElementSource, type SourceLanguage } from "@commandagi/document/code/source";
import { CodeRefusal, keptInOrder, SourceEdits, writeBack, type CodeFile, type NewElement, type WriteBack } from "@commandagi/document/code/write-back";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { CodeRunOutput } from "@commandagi/document/code";
import { blankGrid, parseRef } from "./document";
import type { Cell, CellFormat, DataFormat, DataSheet, DataSourceRef, FilterCriterion, GridSheet, Sheet, SheetChart, SheetPivot, Workbook } from "./types";

/** A workbook as a code file declared it: the document, and where each part was written (keys as the SDK's). */
export interface DeclaredWorkbook {
  wb: Workbook;
  sources: Record<string, unknown>;
  /** Python, Rust: the run's map of where each element is (the graph's `meta.sourceMap`). */
  map?: unknown;
}

/**
 * The workbook an empty file declares: one empty sheet (its first edit writes the file). It has no title: a workbook
 * in code is titled only when its code says so, as an imported workbook may have none.
 */
export function emptyWorkbook(_name: string): DeclaredWorkbook {
  return { wb: { format: "workbook", version: 1, sheets: [{ ...blankGrid("Sheet 1"), id: "sheet-1" }] }, sources: {} };
}

const FMT_KEYS = ["numFmt", "bold", "italic", "align", "bg", "color", "wrap"] as const;

/** A cell's format with what means nothing left out (false, empty). */
function fmtOf(c: Cell | undefined): Partial<CellFormat> {
  const out: Record<string, unknown> = {};
  for (const k of FMT_KEYS) {
    const v = c?.fmt?.[k];
    if (v !== undefined && v !== false && v !== "") out[k] = v;
  }
  return out as Partial<CellFormat>;
}
/** A cell as it means: its value or formula and its format; null for a cell that holds nothing. */
function cellMeaning(c: Cell | undefined): { v?: unknown; f?: string; fmt: Partial<CellFormat> } | null {
  const fmt = fmtOf(c);
  const f = c?.f && c.f !== "=" ? c.f : undefined;
  const v = f === undefined && c?.v !== undefined && c.v !== null && c.v !== "" ? c.v : undefined;
  if (f === undefined && v === undefined && !Object.keys(fmt).length) return null;
  return { ...(f !== undefined ? { f } : {}), ...(v !== undefined ? { v } : {}), fmt };
}

const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** What a sheet means, as one comparable value (what the editor declared against what the file declared). */
function sheetMeaning(s: Sheet): unknown {
  return s.kind !== "grid"
    ? { name: s.name, color: s.color ?? null, kind: s.kind, source: s.source, query: s.query ?? "" }
    : {
        name: s.name,
        color: s.color ?? null,
        frozen: s.frozen && (s.frozen.rows || s.frozen.cols) ? s.frozen : null,
        cells: Object.fromEntries(Object.entries(s.cells).map(([r, c]) => [r.toUpperCase(), cellMeaning(c)]).filter(([, m]) => m)),
        colWidths: s.colWidths ?? {},
        rowHeights: s.rowHeights ?? {},
        charts: (s.charts ?? []).map(({ id: _id, ...c }) => c),
        pivots: (s.pivots ?? []).map(({ id: _id, ...p }) => p),
        // The order of a filter's criteria means nothing: every one must pass.
        filter: s.filter ? { range: s.filter.range, criteria: [...s.filter.criteria].sort((x, y) => x.column.localeCompare(y.column)) } : null,
      };
}

/** What a workbook means, as one comparable value (the round trip's invariant: a written file declares the edited workbook). */
export function workbookMeaning(wb: Workbook): string {
  return canonical({ title: wb.meta?.title ?? null, sheets: wb.sheets.map(sheetMeaning) });
}

/**
 * The evaluated workbook with the sheet ids of the edited one (by position, when both have as many sheets), so the
 * grid keeps its active sheet when the file's run replaces the edit; a sheet's charts and pivot tables take the edited
 * ones' ids the same way, so a view keeps the one it shows. The sources are keyed again to match.
 */
export function adoptSheetIds(evaluated: DeclaredWorkbook, edited: Workbook): DeclaredWorkbook {
  if (evaluated.wb.sheets.length !== edited.sheets.length) return evaluated;
  const rename = new Map(evaluated.wb.sheets.map((s, i) => [s.id, edited.sheets[i]!.id]));
  // `<kind>:<evaluated sheet id>!<evaluated element id>` → the edited element's id.
  const elements = new Map<string, string>();
  const sheets = evaluated.wb.sheets.map((s, i) => {
    const e = edited.sheets[i]!;
    if (s.kind !== "grid" || e.kind !== "grid") return { ...s, id: e.id };
    const adopt = <T extends { id: string }>(kind: "chart" | "pivot", mine: T[] | undefined, theirs: T[] | undefined): T[] | undefined =>
      mine && theirs && mine.length === theirs.length
        ? mine.map((x, k) => {
            elements.set(`${kind}:${s.id}!${x.id}`, theirs[k]!.id);
            return { ...x, id: theirs[k]!.id };
          })
        : mine;
    const charts = adopt<SheetChart>("chart", s.charts, e.charts), pivots = adopt<SheetPivot>("pivot", s.pivots, e.pivots);
    return { ...s, id: e.id, ...(charts ? { charts } : {}), ...(pivots ? { pivots } : {}) };
  });
  const sources: Record<string, unknown> = {};
  for (const [key, src] of Object.entries(evaluated.sources)) {
    const m = /^(sheet|cell|column|row|chart|pivot|filter|criterion):([^!]+)(.*)$/.exec(key);
    if (!m) sources[key] = src;
    else if (elements.has(key)) sources[`${m[1]}:${rename.get(m[2]!) ?? m[2]}!${elements.get(key)}`] = src;
    else sources[`${m[1]}:${rename.get(m[2]!) ?? m[2]}${m[3]}`] = src;
  }
  return { ...evaluated, wb: { ...evaluated.wb, sheets }, sources };
}

/**
 * The workbook as it is saved beside the file it was opened from: a data sheet that read its own file (`self`, the
 * parquet or SQLite file the editor opened) now names that file, which lies beside the workbook it is saved as.
 */
export function savedAsSibling(wb: Workbook, fileName: string): Workbook {
  return {
    ...wb,
    sheets: wb.sheets.map((s) =>
      s.kind === "data" && s.source.kind === "file" && s.source.ref === "self" ? { ...s, source: { ...s.source, ref: fileName } } : s,
    ),
  };
}

/** A workbook in code: a `.sheet.tsx`, `.sheet.jsx`, `.sheet.py` or `.sheet.rs`. */
export const CODE_WORKBOOK = /\.sheet\.(tsx|jsx|py|rs)$/i;

/** What the sheets editor gives `useCodeSession` for the workbook in code `fileName`; `name` titles an empty file. */
export function workbookCode(name: string, fileName = `${name}.sheet.tsx`) {
  const language: SourceLanguage = sourceLanguage(fileName) ?? "tsx";
  return {
    /** What a run declared (null: the file is empty). */
    declared(run: CodeRunOutput | null): DeclaredWorkbook {
      if (!run) return emptyWorkbook(name);
      if (run.document?.format !== "workbook") throw new Error("the file declares no workbook");
      return { wb: run.document.document as unknown as Workbook, sources: run.document.sources, map: run.graph.meta?.sourceMap };
    },
    view: (x: DeclaredWorkbook) => x.wb,
    writeBack: (text: string, before: DeclaredWorkbook, after: Workbook) => writeBackWorkbook(text, before, after, name, { language }),
    same: (a: Workbook, b: Workbook) => workbookMeaning(a) === workbookMeaning(b),
    adopt: adoptSheetIds,
  };
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────────

/** A cell as an element: its reference, its formula or value, then its format. */
function cellElement(ref: string, c: NonNullable<ReturnType<typeof cellMeaning>>): NewElement {
  const props: [string, unknown][] = [["at", ref]];
  if (c.f !== undefined) props.push(["formula", c.f]);
  else if (c.v !== undefined) props.push(["value", c.v]);
  for (const k of FMT_KEYS) if (c.fmt[k] !== undefined) props.push([k, c.fmt[k]]);
  return { tag: "cell", props };
}

/** A column's width (`at` its letters) or a row's height (`at` its number). */
const sizeElement = (tag: "column" | "row", at: string, size: number): NewElement =>
  tag === "column" ? { tag, props: [["at", at], ["width", size]] } : { tag, props: [["at", Number(at)], ["height", size]] };

const colLetters = (i: number) => {
  let s = "";
  for (let n = i; n >= 0; n = Math.floor(n / 26) - 1) s = String.fromCharCode(65 + (n % 26)) + s;
  return s;
};

/** Row-major order of A1 references. */
const order = (ref: string) => {
  const p = parseRef(ref);
  return p ? p.row * 20000 + p.col : Infinity;
};

/** A sheet's attributes as written: `name`, then what differs from a new sheet. */
function sheetProps(s: GridSheet, cellsNeed: { rows: number; cols: number }): [string, unknown][] {
  const props: [string, unknown][] = [["name", s.name]];
  if (s.rows > Math.max(200, cellsNeed.rows)) props.push(["rows", s.rows]);
  if (s.cols > Math.max(26, cellsNeed.cols)) props.push(["cols", s.cols]);
  if (s.frozen?.rows) props.push(["frozenRows", s.frozen.rows]);
  if (s.frozen?.cols) props.push(["frozenCols", s.frozen.cols]);
  if (s.color) props.push(["color", s.color]);
  return props;
}

/** What a sheet's cells need of its size. */
function needOf(s: GridSheet): { rows: number; cols: number } {
  let rows = 0, cols = 0;
  for (const ref of Object.keys(s.cells)) {
    const p = parseRef(ref);
    if (p) (rows = Math.max(rows, p.row + 1)), (cols = Math.max(cols, p.col + 1));
  }
  return { rows, cols };
}

const CHART_PROPS = ["name", "range", "kind", "category", "series", "title", "at", "width", "height"] as const;
const PIVOT_PROPS = ["name", "range", "rows", "columns", "value", "aggregate"] as const;
const CRITERION_PROPS = ["column", "test", "value"] as const;

/** An element with the attributes it has, in the order `keys` names them. */
const element = (tag: string, o: object, keys: readonly string[], children?: NewElement[]): NewElement => ({
  tag,
  props: keys.filter((k) => (o as Record<string, unknown>)[k] !== undefined).map((k) => [k, (o as Record<string, unknown>)[k]] as [string, unknown]),
  ...(children ? { children } : {}),
});
const chartElement = (c: SheetChart) => element("chart", c, CHART_PROPS);
const pivotElement = (p: SheetPivot) => element("pivot", p, PIVOT_PROPS);
const criterionElement = (c: FilterCriterion) => element("criterion", c, CRITERION_PROPS);
const filterElement = (f: NonNullable<GridSheet["filter"]>) => element("filter", f, ["range"], f.criteria.map(criterionElement));
/** A sheet's filter, charts and pivot tables as elements: they follow its cells. */
const extras = (s: GridSheet): NewElement[] => [...(s.filter ? [filterElement(s.filter)] : []), ...(s.charts ?? []).map(chartElement), ...(s.pivots ?? []).map(pivotElement)];

/** A data sheet's source as its `source` attribute names it: a file beside the workbook, an http(s) URL or `surface:<id>`. */
function dataSource(s: DataSheet): { source: string; format?: DataFormat } {
  const ref: DataSourceRef = s.source;
  if (ref.kind === "surface") {
    if (ref.params && Object.keys(ref.params).length) throw refuse("sheetsDataSource", { name: s.name }, s.id);
    return { source: `surface:${ref.surface}` };
  }
  if (ref.kind === "remote") {
    if (!ref.url || ref.table) throw refuse("sheetsDataSource", { name: s.name }, s.id);
    return { source: ref.url, format: ref.format };
  }
  // The workbook's own file is its code, so a data sheet names another file (an imported file is saved beside it).
  if (ref.ref === "self") throw refuse("sheetsDataSource", { name: s.name }, s.id);
  return { source: ref.ref, format: ref.format };
}

/** A data sheet's attributes: its name, then what it reads (it holds no children). */
function dataSheetProps(s: DataSheet): [string, unknown][] {
  const { source, format } = dataSource(s);
  const props: [string, unknown][] = [["name", s.name], ["source", source]];
  if (format) props.push(["format", format]);
  if (s.query) props.push(["query", s.query]);
  if (s.color) props.push(["color", s.color]);
  return props;
}

/** A whole sheet as an element: a data sheet says what it reads; a grid its sizes, cells in reading order, then its filter, charts and pivot tables. */
function sheetElement(s: Sheet): NewElement {
  if (s.kind !== "grid") return { tag: "sheet", props: dataSheetProps(s) };
  const children = [
    ...Object.entries(s.colWidths ?? {}).map(([i, w]) => sizeElement("column", colLetters(Number(i)), w)),
    ...Object.entries(s.rowHeights ?? {}).map(([i, h]) => sizeElement("row", String(Number(i) + 1), h)),
    ...Object.entries(s.cells)
      .map(([r, c]) => [r.toUpperCase(), cellMeaning(c)] as const)
      .filter((x): x is [string, NonNullable<ReturnType<typeof cellMeaning>>] => !!x[1])
      .sort((a, b) => order(a[0]) - order(b[0]))
      .map(([r, c]) => cellElement(r, c)),
    ...extras(s),
  ];
  return { tag: "sheet", props: sheetProps(s, needOf(s)), children };
}

const VOCABULARY = { signatures: SIGNATURES.office, module: "office" } as const;

/** A file that was empty, as the workbook it now declares, in `language`. */
export function workbookFile(wb: Workbook, name: string, language: SourceLanguage = "tsx"): string {
  const file = codeSource(language, "", VOCABULARY);
  if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
  const title = wb.meta?.title;
  return file.file({ tag: "workbook", props: title !== undefined ? [["title", title]] : [], children: wb.sheets.map(sheetElement) }, [
    `${name}: a workbook in code. The sheets editor writes each edit to this file; edit it here as well.`,
  ]);
}

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the workbook the
 * file's text declared (with its sources, and for Python and Rust its run's map); `after` is the workbook after the
 * edit. `name` titles a file that was empty; `file` says its language.
 */
export function writeBackWorkbook(text: string, before: DeclaredWorkbook, after: Workbook, name = "Workbook", file: CodeFile = {}): WriteBack {
  return writeBack(() => write(text, before, after, name, file.language ?? "tsx", file.map ?? before.map));
}

function write(text: string, before: DeclaredWorkbook, after: Workbook, name: string, language: SourceLanguage, map: unknown): string {
  // An empty file declares the empty document: saving it untouched still writes that document's code.
  if (workbookMeaning(before.wb) === workbookMeaning(after) && (text.trim() || before.sources["workbook"])) return text;
  const src = (key: string) => before.sources[key] as ElementSource | undefined;
  // An empty file (or one that declares no workbook yet) is written whole.
  if (!src("workbook")) {
    if (text.trim()) {
      const empty = codeSource(language, "", VOCABULARY);
      throw refuse("noRoot", { tag: "error" in empty ? "<workbook>" : empty.label("workbook") });
    }
    return workbookFile(after, name, language);
  }
  const e = new SourceEdits(text, { language, map, ...VOCABULARY });
  const root = e.element(src("workbook"), "the workbook");
  const title = (wb: Workbook) => wb.meta?.title;
  if (title(before.wb) !== title(after)) e.setProp(src("workbook"), "the workbook", "title", title(after));

  const was = new Map(before.wb.sheets.map((s) => [s.id, s]));
  const now = new Map(after.sheets.map((s) => [s.id, s]));
  // Sheets kept in their order are edited in place; one that moved is cut and written where it is now, as the file
  // had it, so a comment inside it travels with it (as a page's moved block does). A changed one is written from its
  // values.
  const kept = keptInOrder(
    before.wb.sheets.filter((s) => now.has(s.id)).map((s) => s.id),
    after.sheets.filter((s) => was.has(s.id)).map((s) => s.id),
  );
  const inFile = (id: string) => !!src(`sheet:${id}`);

  for (const b of before.wb.sheets) {
    const a = now.get(b.id);
    const what = `sheet ${b.name}`;
    if (!a) {
      if (inFile(b.id)) e.remove(src(`sheet:${b.id}`), what, b.id);
      continue;
    }
    if (!kept.has(b.id)) {
      if (inFile(b.id)) {
        e.remove(src(`sheet:${b.id}`), what, b.id);
        if (a.kind === "grid" && b.kind === "grid" && canonical(a) !== canonical(b)) writeSheet(e, b, a, before.sources);
      }
      continue; // moved: cut with its edits and write where it now is, below
    }
    if (a.kind !== "grid" || b.kind !== "grid") {
      // A sheet is a grid or a data sheet; what it reads does not change into the other.
      if (a.kind !== b.kind) throw refuse("sheetsDataSource", { name: b.name }, b.id);
      if (a.kind === "data") writeDataSheet(e, b as DataSheet, a as DataSheet, before.sources);
      continue;
    }
    writeSheet(e, b, a, before.sources);
  }
  // New sheets and moved ones go after the sheet before them that stays in the file.
  const stays = (s: Sheet) => was.has(s.id) && kept.has(s.id) && inFile(s.id);
  const first = e.childrenOf(root).filter((el) => el.tag === "sheet")[0] ?? null;
  let anchor: Sheet | null = null;
  for (const s of after.sheets) {
    if (stays(s)) {
      anchor = s;
      continue;
    }
    const b = was.get(s.id);
    const mine = inFile(s.id) ? src(`sheet:${s.id}`) : undefined;
    // A moved sheet is cut with its edits, so source comments travel even when grid values changed.
    const el = b && mine ? e.cut(e.element(mine, `sheet ${b.name}`, s.id)) : sheetElement(s);
    if (anchor) e.insert(root, e.element(src(`sheet:${anchor.id}`), `sheet ${anchor.name}`, anchor.id), el);
    else if (first && !e.isRemoved(first)) e.insertBefore(first, el);
    else e.insert(root, null, el);
  }
  return e.text();
}

/** A data sheet kept where it is: each of its attributes an edit changed is rewritten, and nothing else. */
function writeDataSheet(e: SourceEdits, b: DataSheet, a: DataSheet, sources: Record<string, unknown>): void {
  const sheetSrc = sources[`sheet:${b.id}`] as ElementSource | undefined;
  const what = `sheet ${b.name}`;
  if (a.name !== b.name) e.setProp(sheetSrc, what, "name", a.name);
  if ((a.color ?? "") !== (b.color ?? "")) e.setProp(sheetSrc, what, "color", a.color || undefined);
  const was = dataSource(b), now = dataSource(a);
  if (was.source !== now.source) e.setProp(sheetSrc, what, "source", now.source);
  if ((was.format ?? "") !== (now.format ?? "")) e.setProp(sheetSrc, what, "format", now.format);
  if ((b.query ?? "") !== (a.query ?? "")) e.setProp(sheetSrc, what, "query", a.query || undefined);
}

function writeSheet(e: SourceEdits, b: GridSheet, a: GridSheet, sources: Record<string, unknown>): void {
  const key = (k: string) => sources[k] as ElementSource | undefined;
  const sheetSrc = key(`sheet:${b.id}`);
  const what = `sheet ${b.name}`;
  const el = e.element(sheetSrc, what, b.id);
  if (a.name !== b.name) e.setProp(sheetSrc, what, "name", a.name);
  if ((a.color ?? "") !== (b.color ?? "")) e.setProp(sheetSrc, what, "color", a.color || undefined);
  if ((a.frozen?.rows ?? 0) !== (b.frozen?.rows ?? 0)) e.setProp(sheetSrc, what, "frozenRows", a.frozen?.rows || undefined);
  if ((a.frozen?.cols ?? 0) !== (b.frozen?.cols ?? 0)) e.setProp(sheetSrc, what, "frozenCols", a.frozen?.cols || undefined);
  const need = needOf(a);
  if (a.rows !== b.rows && a.rows > Math.max(200, need.rows)) e.setProp(sheetSrc, what, "rows", a.rows);
  if (a.cols !== b.cols && a.cols > Math.max(26, need.cols)) e.setProp(sheetSrc, what, "cols", a.cols);

  const pending: { at: number; element: NewElement }[] = [];

  // Columns and rows: their sizes.
  for (const [tag, prop, was, now] of [["column", "width", b.colWidths ?? {}, a.colWidths ?? {}], ["row", "height", b.rowHeights ?? {}, a.rowHeights ?? {}]] as const) {
    for (const i of new Set([...Object.keys(was), ...Object.keys(now)])) {
      const at = tag === "column" ? colLetters(Number(i)) : String(Number(i) + 1);
      const w = (was as Record<string, number>)[i], n = (now as Record<string, number>)[i];
      if (w === n) continue;
      const s = key(`${tag}:${b.id}!${at}`);
      const label = `${tag} ${at} of ${b.name}`;
      if (n === undefined) e.remove(s, label);
      else if (w !== undefined) e.setProp(s, label, prop, n);
      else pending.push({ at: -1, element: sizeElement(tag, at, n) });
    }
  }
  // Cells.
  const refs = new Set([...Object.keys(b.cells), ...Object.keys(a.cells)].map((r) => r.toUpperCase()));
  const cellOf = (s: GridSheet, ref: string) => s.cells[ref] ?? Object.entries(s.cells).find(([r]) => r.toUpperCase() === ref)?.[1];
  for (const ref of refs) {
    const w = cellMeaning(cellOf(b, ref)), n = cellMeaning(cellOf(a, ref));
    if (canonical(w) === canonical(n)) continue;
    const s = key(`cell:${b.id}!${ref}`);
    const label = `${ref} of ${b.name}`;
    if (!n) {
      e.remove(s, label, ref);
      continue;
    }
    if (!w) {
      pending.push({ at: order(ref), element: cellElement(ref, n) });
      continue;
    }
    if (n.f !== w.f || n.v !== w.v) {
      if (n.f !== undefined) {
        if (w.v !== undefined) e.replaceProp(s, label, "value", "formula", n.f, ref);
        else e.setProp(s, label, "formula", n.f, ref);
      } else if (n.v !== undefined) {
        if (w.f !== undefined) e.replaceProp(s, label, "formula", "value", n.v, ref);
        else e.setProp(s, label, "value", n.v, ref);
      } else e.setProp(s, label, w.f !== undefined ? "formula" : "value", undefined, ref);
    }
    for (const k of FMT_KEYS) if (n.fmt[k] !== w.fmt[k]) e.setProp(s, label, k, n.fmt[k], ref);
  }
  // Charts and pivot tables, each by its place among the sheet's: an edit rewrites the attribute it changed.
  const lists = [
    ["chart", b.charts ?? [], a.charts ?? [], CHART_PROPS, chartElement],
    ["pivot", b.pivots ?? [], a.pivots ?? [], PIVOT_PROPS, pivotElement],
  ] as [string, { id: string; name: string }[], { id: string; name: string }[], readonly string[], (x: never) => NewElement][];
  for (const [tag, was, now, props, make] of lists) {
    for (const w of was) {
      const n = now.find((x) => x.id === w.id);
      const s = key(`${tag}:${b.id}!${w.id}`);
      const label = `the ${tag} ${w.name} of ${b.name}`;
      if (!n) e.remove(s, label, w.id);
      else for (const k of props) if (canonical((n as Record<string, unknown>)[k]) !== canonical((w as Record<string, unknown>)[k])) e.setProp(s, label, k, (n as Record<string, unknown>)[k], w.id);
    }
    for (const n of now) if (!was.some((w) => w.id === n.id)) pending.push({ at: Infinity, element: make(n as never) });
  }
  // The filter: one element; its criteria by column.
  const filterSrc = key(`filter:${b.id}`);
  const filterLabel = `the filter of ${b.name}`;
  if (b.filter && !a.filter) e.remove(filterSrc, filterLabel);
  else if (!b.filter && a.filter) pending.push({ at: Infinity, element: filterElement(a.filter) });
  else if (b.filter && a.filter && canonical(b.filter) !== canonical(a.filter)) {
    const filterEl = e.element(filterSrc, filterLabel);
    if (a.filter.range !== b.filter.range) e.setProp(filterSrc, filterLabel, "range", a.filter.range);
    const added: NewElement[] = [];
    for (const w of b.filter.criteria) {
      const n = a.filter.criteria.find((c) => c.column === w.column);
      const s = key(`criterion:${b.id}!${w.column}`);
      const label = `the criterion for column ${w.column} of ${b.name}`;
      if (!n) e.remove(s, label, w.column);
      else for (const k of CRITERION_PROPS) if (n[k] !== w[k]) e.setProp(s, label, k, n[k], w.column);
    }
    for (const n of a.filter.criteria) if (!b.filter.criteria.some((w) => w.column === n.column)) added.push(criterionElement(n));
    const lastCriterion = e.childrenOf(filterEl).at(-1) ?? null;
    for (const c of added) e.insert(filterEl, lastCriterion, c);
  }
  if (!pending.length) return;
  // Each new element goes before the first cell after it in reading order (sizes before every cell), else last.
  const kids = e.childrenOf(el);
  const cellsInFile = kids.filter((k) => k.tag === "cell").map((k) => ({ el: k, at: order(String(e.file.prop(k, "at")?.value ?? "")) }));
  const last = kids.at(-1) ?? null;
  for (const p of pending.sort((x, y) => x.at - y.at)) {
    const next = cellsInFile.find((c) => c.at > p.at);
    if (next) e.insertBefore(next.el, p.element);
    else e.insert(el, last, p.element);
  }
}
