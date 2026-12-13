"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Checkbox, cn, Icons } from "@commandagi/ui";
import { useTranslations } from "../messages";
import { useTranslations as useFullKeys } from "../i18n";
import { ColorField, FieldRow, NumberField, SegmentedField, SelectField, SliderRow } from "../studio/creative/fields";
import { resolve, type Defs, type JsonSchema } from "./schema";
import { type Issue } from "./validate";
import { ExpressionField, useNumberEntry } from "./numberEntry";
import { valueKey, type SchemaLabels } from "./define";
import { AXES, FILTER_ABOVE, TEXT_KINDS, choiceOptions, epochOf, groupIssues, groupSchema, itemIssues, itemSchema, listParts, newItem, formFields, issueWord, localDateTime, numberDisplay, readRecordValue, readScientific, recordEntries, recordText, renameRecordEntry, pickArming, pickCleared, pickSays, sameValue, segmentsFit, switchOff, switchOn, takeSelection, vectorLength, withRecordEntry, withoutRecordEntry, type FormField, type PickArming, type PickContext } from "./form";

/**
 * What changed: the field, and whether the change is still being made (a scrub in progress, a text being typed). A
 * form that writes each change (LiveSchemaForm) writes when `pending` is false; a form with Apply ignores it.
 */
export interface FieldChange {
  field: string;
  pending: boolean;
}

/** The track of a hue's slider (a field in turns of the colour wheel, about the hue it turns from). */
const HUE_TRACK = "linear-gradient(90deg, #22d3ee, #3b82f6, #a855f7, #ef4444, #f59e0b, #84cc16, #22d3ee)";

/**
 * A form from an object schema, in the studio's fields, labels left and controls right (FieldRow). What it shows is
 * the model's (./form.ts `formFields`: which fields, each one's widget, its checkbox, its pick); this component draws
 * each field: a number with its unit (radians shown in degrees), a slider, a choice (segmented up to four, else a
 * select; a choice of numbers with its unit), a checkbox, a colour, a vector, a picked value, a list of texts
 * (separated by commas), a list of objects (one small form each, with Add and Remove), an object of named fields (its own
 * small form) and JSON for anything else. `issues` (validate) show under
 * the field they belong to. `arming` is the form's armed pick when a caller holds it (OperationPanelBody).
 */
export function SchemaForm({
  schema,
  value,
  onChange,
  pick,
  labels,
  issues = [],
  arming: given,
}: {
  schema: JsonSchema;
  value: Readonly<Record<string, unknown>>;
  onChange: (next: Record<string, unknown>, change: FieldChange) => void;
  pick?: PickContext;
  labels: SchemaLabels;
  issues?: readonly Issue[];
  arming?: PickArming;
}) {
  const t = useFullKeys("");
  const k = useTranslations("editors.kit.operations");
  const defs: Defs = schema.$defs ?? {};
  // A pick is taken some time after it is armed: it is set into the form's value as it is then.
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const set = (field: string, v: unknown, pending = false) => {
    const next = { ...latest.current.value };
    if (v === undefined) delete next[field];
    else next[field] = v;
    latest.current.onChange(next, { field, pending });
  };
  const [own] = useState(pickArming);
  const arming = given ?? own;
  const armed = useSyncExternalStore(arming.subscribe, () => arming.field, () => null);
  // The pick goes with the form (the panel closed).
  useEffect(() => () => own.cancel(), [own]);
  return (
    <div className="flex min-w-[240px] flex-col" data-schema-form="">
      {formFields(schema, value, { pick, issues, armed }).map((f) => {
        const { field, schema: s, widget, optional, picking } = f;
        const label = t(`${labels.prefix}.${labels.fields}.${field}`);
        const control = <Control f={f} defs={defs} values={value} label={label} onChange={(v, pending) => set(field, v, pending)} onUseSelection={() => takeSelection(f, arming, set)} valueLabel={(v) => t(valueKey(labels.root, labels.prefix, field, f.raw, v))} />;
        const slider = widget === "slider";
        return (
          <div key={field} data-field={field} data-widget={widget} title={s.description} {...(picking ? { "data-picking": "" } : {})}>
            {slider && f.value !== undefined ? (
              control
            ) : (
              <FieldRow label={label}>
                {optional && (
                  <Checkbox
                    aria-label={k("set", { field: label })}
                    title={k("set", { field: label })}
                    checked={f.value !== undefined || picking}
                    onChange={(e) => (e.target.checked ? switchOn(f, defs, arming, set) : switchOff(f, arming, set))}
                  />
                )}
                {(!optional || f.value !== undefined || s["x-pick"]) && control}
              </FieldRow>
            )}
            {widget === "items" && <ItemsControl f={f} label={label} defs={defs} onChange={(v, pending) => set(field, v, pending)} pick={pick} labels={labels} issues={issues} />}
            {widget === "group" && (!optional || f.value !== undefined) && <GroupControl f={f} label={label} defs={defs} onChange={(v, pending) => set(field, v, pending)} pick={pick} labels={labels} issues={issues} />}
            {widget === "record" && <RecordControl f={f} label={label} defs={defs} onChange={(v) => set(field, v)} />}
            {widget === "vectors" && <VectorsControl f={f} label={label} defs={defs} onChange={(v, pending) => set(field, v, pending)} />}
            {f.issues.map((issue, i) => (
              <p key={i} role="alert" className="text-bad -mt-0.5 pb-1 text-right text-[10.5px]" data-issue={issue.code}>
                {k(`errors.${issue.code}`, { expected: issueWord(issue.expected), actual: issueWord(issue.actual) })}
              </p>
            ))}
          </div>
        );
      })}
    </div>
  );
}

const BUTTON = "border-line hover:bg-panel-3 h-6 shrink-0 rounded-sm border px-1.5 text-[11px]";
/** Add and Remove are glyphs, their names the tooltip and the accessible name (owner 2026-10-28: an action is an icon). */
const ICON_BUTTON = "text-text-soft hover:text-text-strong inline-grid h-6 w-6 shrink-0 place-items-center rounded-sm";

function Control({
  f,
  defs,
  values,
  label,
  onChange,
  onUseSelection,
  valueLabel,
}: {
  f: FormField;
  defs: Defs;
  /** The form's values now: what a chooser is told. */
  values: Readonly<Record<string, unknown>>;
  label: string;
  /** `pending`: the change is still being made (a scrub, typing); it ends with a call without it. */
  onChange: (v: unknown, pending?: boolean) => void;
  onUseSelection: () => void;
  valueLabel: (v: unknown) => string;
}): ReactNode {
  const { schema: s, value, widget } = f;
  switch (widget) {
    case "pick":
      return <PickControl f={f} values={values} onChange={onChange} label={label} onUseSelection={onUseSelection} />;
    case "checkbox":
      return <Checkbox aria-label={label} checked={value === true} onChange={(e) => onChange(e.target.checked ? true : s.default === undefined ? undefined : false)} />;
    case "select":
    case "segmented": {
      const c = choiceOptions(s, (v) => valueLabel(v));
      const v = c.current(value);
      const onPick = (picked: string) => onChange(c.read(picked));
      return widget === "select" || !segmentsFit(c.options.map((o) => o.label)) ? <SelectField value={v} options={c.options} onChange={onPick} label={label} className="flex-1" /> : <SegmentedField value={v} options={c.options} onChange={onPick} label={label} />;
    }
    case "number":
    case "slider":
      return <NumberControl schema={s} value={value} onChange={onChange} label={label} field={f.field} />;
    case "datetime":
      return (
        <input
          type="datetime-local"
          aria-label={label}
          value={localDateTime(value)}
          onChange={(e) => {
            const ms = epochOf(e.target.value);
            if (ms !== undefined) onChange(ms);
          }}
          className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none"
        />
      );
    case "color":
      return <ColorField value={typeof value === "string" ? value : "#000000"} onChange={onChange} label={label} />;
    case "text": {
      const input = (
        <input
          type={TEXT_KINDS.includes(s["x-widget"] ?? "") ? s["x-widget"] : "text"}
          {...(s["x-widget"] === "password" ? { autoComplete: "new-password" } : {})}
          aria-label={label}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value, true)}
          onBlur={(e) => typeof value === "string" && onChange(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-right text-[11.5px] outline-none"
        />
      );
      // `x-suggest`: a typed text that the editor's chooser can also fill.
      if (!s["x-suggest"] || !f.source?.choose) return input;
      return (
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          {input}
          <ChooseButton f={f} values={values} onChange={onChange} label={label} />
        </span>
      );
    }
    case "multiline":
      return (
        <textarea
          aria-label={label}
          rows={3}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value, true)}
          onBlur={(e) => typeof value === "string" && onChange(e.target.value)}
          className="border-line hover:border-line-strong focus:border-accent text-text min-h-[52px] w-full min-w-0 resize-y rounded-sm border bg-transparent px-1.5 py-1 text-[11.5px] outline-none"
        />
      );
    case "list":
      return <ListControl value={value} onChange={onChange} label={label} />;
    case "items":
      return <AddItem label={label} onAdd={() => onChange([...(Array.isArray(value) ? value : []), newItem(itemSchema(s, defs))])} />;
    case "vectors":
      return <AddItem label={label} onAdd={() => onChange([...(Array.isArray(value) ? value : []), Array(vectorLength(resolve(s.items!, defs), defs) ?? 3).fill(0)])} />;
    case "vector": {
      const items = resolve(s.items!, defs);
      const vec = Array.isArray(value) ? (value as number[]) : Array(s.minItems).fill(0);
      return (
        <span className="inline-flex gap-1" role="group" aria-label={label}>
          {vec.map((n, i) => (
            <NumberField key={i} label={AXES[i]} aria-label={`${label} ${AXES[i]}`} value={n} unit={items["x-unit"] ?? s["x-unit"]} step={s["x-step"] ?? 1} width={52} typedBounds="report" onChange={(x) => onChange(vec.map((y, j) => (j === i ? x : y)), true)} onCommit={(x) => onChange(vec.map((y, j) => (j === i ? x : y)))} />
          ))}
        </span>
      );
    }
    case "group":
      // Its fields are a form of their own, under the row (GroupControl).
      return null;
    case "record":
      // Its names and values are rows of their own, under the row (RecordControl).
      return null;
    case "json":
      return <JsonControl value={value} onChange={onChange} label={label} />;
  }
}

function NumberControl({ schema: s, value, onChange, label, field }: { schema: JsonSchema; value: unknown; onChange: (v: unknown, pending?: boolean) => void; label: string; field: string }) {
  const d = numberDisplay(s);
  // An editor with named values takes an expression in the field (./numberEntry.tsx).
  const entry = useNumberEntry();
  if (entry && s["x-widget"] !== "scientific" && s["x-widget"] !== "slider") return <ExpressionField entry={entry} field={field} value={value} scale={d.scale} read={d.read} unit={d.unit} label={label} onChange={onChange} />;
  const props = { value: typeof value === "number" ? value * d.scale : 0, onChange: (v: number) => onChange(d.read(v), true), onCommit: (v: number) => onChange(d.read(v)), min: d.min, max: d.max, step: d.step, unit: d.unit };
  if (s["x-widget"] === "scientific") return <ScientificField value={value} unit={d.unit} label={label} onChange={onChange} />;
  if (s["x-widget"] === "slider" && props.min !== undefined && props.max !== undefined)
    return <SliderRow label={label} {...props} min={props.min} max={props.max} defaultValue={typeof s.default === "number" ? s.default * d.scale : undefined} {...(s["x-unit"] === "turn" ? { track: HUE_TRACK } : {})} />;
  // A typed value past a bound is not moved to the bound: the form says the schema's sentence under the field.
  return <NumberField {...props} minOpen={d.minOpen} maxOpen={d.maxOpen} typedBounds="report" aria-label={label} width="100%" className="flex-1" />;
}

/** A number of any magnitude, typed in full (form.ts `readScientific`). Each keystroke that reads as a number is the value. */
function ScientificField({ value, unit, label, onChange }: { value: unknown; unit: string | undefined; label: string; onChange: (v: unknown) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1">
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? (typeof value === "number" ? String(value) : "")}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(readScientific(e.target.value));
        }}
        onBlur={() => setDraft(null)}
        className="border-line hover:border-line-strong focus:border-accent text-text h-6 min-w-0 flex-1 rounded-sm border bg-transparent px-1.5 text-right font-mono text-[11.5px] tabular-nums outline-none"
      />
      {unit && <span className="text-muted shrink-0 font-mono text-[10px]">{unit}</span>}
    </span>
  );
}

/** "Choose…": the editor's own chooser for the field's kind. */
function ChooseButton({ f, values, onChange, label }: { f: FormField; values: Readonly<Record<string, unknown>>; onChange: (v: unknown) => void; label: string }) {
  const k = useTranslations("editors.kit.operations");
  return (
    <button type="button" onClick={(e) => void f.source!.choose!(f.multiple, f.value, { values, anchor: e.currentTarget, field: f.field }).then((v) => v !== undefined && onChange(v))} aria-label={k("chooseFor", { field: label })} data-choose="" className={BUTTON}>
      {k("choose")}
    </button>
  );
}

function PickControl({ f, values, onChange, label, onUseSelection }: { f: FormField; values: Readonly<Record<string, unknown>>; onChange: (v: unknown, pending?: boolean) => void; label: string; onUseSelection: () => void }) {
  const k = useTranslations("editors.kit.operations");
  const { source, options, value, multiple, picking } = f;
  const kind = f.kind!;
  const nothing = source?.none ?? k("nothingPicked");
  const says = pickSays(f);
  const described = says.say === "prompt" ? (says.text ?? k("pickInView")) : says.say === "nothing" ? nothing : says.say === "text" ? says.text : k("picked", { count: says.count });
  const chosen = options.findIndex((o) => sameValue(o.value, value));
  // Beside a list the button is a glyph, so the list keeps the room to show what is chosen.
  const listed = options.length > 0 && !multiple;
  const cleared = pickCleared(f);
  if (multiple && (options.length > 0 || source?.parse)) return <PickList f={f} onChange={onChange} label={label} />;
  return (
    <span className="inline-flex min-w-0 flex-1 items-center justify-end gap-1.5" data-pick={kind}>
      {f.typed ? (
        <input
          type="text"
          aria-label={label}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value || undefined, true)}
          onBlur={(e) => onChange(e.target.value || undefined)}
          className="border-line hover:border-line-strong focus:border-accent text-text h-6 min-w-0 flex-1 rounded-sm border bg-transparent px-1.5 text-right text-[11.5px] outline-none"
        />
      ) : listed ? (
        // The first entry stays when a value is chosen, so a value's place in the list does not move as it is chosen.
        // That entry leaves an optional field out again, or puts a field back at its default (pickCleared).
        <SelectField
          className="min-w-[64px] flex-1"
          value={chosen < 0 ? "" : String(chosen)}
          options={[{ value: "", label: chosen < 0 ? described : !cleared ? "—" : cleared.value === undefined ? nothing : (source?.describe?.(cleared.value) ?? nothing) }, ...options.map((o, i) => ({ value: String(i), label: o.label }))]}
          onChange={(i) => (i !== "" ? onChange(options[Number(i)]!.value) : cleared && onChange(cleared.value))}
          label={label}
        />
      ) : (
        <span className={cn("max-w-[140px] truncate text-[11.5px]", picking ? "text-accent" : value === undefined ? "text-muted" : "text-text")} {...(picking ? { role: "status" } : {})}>
          {described}
        </span>
      )}
      {source?.choose ? (
        <ChooseButton f={f} values={values} onChange={onChange} label={label} />
      ) : (
        // While its pick is armed the field says what to click, and the click in the view is the pick.
        source?.value &&
        !picking && (
          <button type="button" onClick={onUseSelection} title={k("useSelection")} aria-label={k("useSelectionFor", { field: label })} className={BUTTON}>
            {listed ? "⌖" : k("useSelection")}
          </button>
        )
      )}
    </span>
  );
}

/**
 * Several values from a list (a loft's sections, a task's assignees): one checkbox each, in the order they are ticked.
 * A value the form holds that the list does not offer keeps a row of its own, so applying never drops what the list
 * could not show. A long list scrolls in its own box and has a field that narrows it; a source that reads typed
 * values (`parse`) has a field that adds one. A list whose schema says `minItems: 0` keeps an empty list as its value
 * (nobody assigned); any other is unset when its last value is unticked.
 */
function PickList({ f, onChange, label }: { f: FormField; onChange: (v: unknown) => void; label: string }) {
  const k = useTranslations("editors.kit.operations");
  const { source, options, value } = f;
  const emptyIsValue = f.schema.minItems === 0;
  const [filter, setFilter] = useState("");
  const [typed, setTyped] = useState("");
  const list = Array.isArray(value) ? value : [];
  const has = (v: unknown) => list.some((x) => sameValue(x, v));
  const rows = [...options, ...list.filter((v) => !options.some((o) => sameValue(o.value, v))).map((v) => ({ value: v, label: source?.describe?.(v) ?? String(v) }))];
  const needle = filter.trim().toLowerCase();
  const shownRows = needle ? rows.filter((o) => `${o.label} ${typeof o.value === "string" ? o.value : ""}`.toLowerCase().includes(needle)) : rows;
  const parsed = typed.trim() ? source?.parse?.(typed.trim()) : undefined;
  const add = () => {
    if (parsed === undefined) return;
    if (!has(parsed)) onChange([...list, parsed]);
    setTyped("");
  };
  const field = "border-line hover:border-line-strong focus:border-accent text-text h-6 min-w-0 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none";
  return (
    <span className="inline-flex min-w-0 flex-col items-end gap-0.5" data-pick={f.kind} role="group" aria-label={label}>
      {rows.length > FILTER_ABOVE && (
        <input type="search" aria-label={k("filter", { field: label })} placeholder={k("filter", { field: label })} value={filter} onChange={(e) => setFilter(e.target.value)} className={`${field} w-[140px]`} />
      )}
      {rows.length === 0 && <span className="text-muted text-[11.5px]">{source?.none ?? k("nothingPicked")}</span>}
      <span className="flex max-h-[132px] flex-col items-end gap-0.5 overflow-y-auto">
        {shownRows.map((o, i) => (
          <label key={i} className="inline-flex items-center gap-1.5 text-[11.5px]">
            {o.label}
            <Checkbox
              aria-label={o.label}
              checked={has(o.value)}
              onChange={(e) => {
                const next = e.target.checked ? [...list, o.value] : list.filter((x) => !sameValue(x, o.value));
                onChange(next.length || emptyIsValue ? next : undefined);
              }}
            />
          </label>
        ))}
      </span>
      {source?.parse && (
        <span className="inline-flex items-center gap-1">
          <input
            type="text"
            aria-label={k("addTo", { field: label })}
            placeholder={k("addTo", { field: label })}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              // Enter adds the typed value; it does not press Apply (the panel's own Enter).
              e.preventDefault();
              e.stopPropagation();
              add();
            }}
            // Beside an optional field's checkbox in a 300 px panel there is room for this much.
            className={`${field} w-[112px]`}
            data-pick-add=""
          />
          <button type="button" onClick={add} disabled={parsed === undefined} title={k("addTo", { field: label })} aria-label={k("addTo", { field: label })} className={`${BUTTON} disabled:opacity-50`}>
            +
          </button>
        </span>
      )}
    </span>
  );
}

/** A list of texts in one field, separated by commas. The field keeps what is typed; the value is its parts. */
function ListControl({ value, onChange, label }: { value: unknown; onChange: (v: unknown, pending?: boolean) => void; label: string }) {
  const list = Array.isArray(value) ? (value as unknown[]).map(String) : [];
  const [text, setText] = useState(list.join(", "));
  const shownText = sameValue(listParts(text), list) ? text : list.join(", ");
  return (
    <input
      type="text"
      aria-label={label}
      value={shownText}
      onChange={(e) => {
        setText(e.target.value);
        onChange(listParts(e.target.value), true);
      }}
      onBlur={() => Array.isArray(value) && onChange(value)}
      className="border-line hover:border-line-strong focus:border-accent text-text h-6 w-[140px] rounded-sm border bg-transparent px-1.5 text-right text-[11.5px] outline-none"
    />
  );
}

function AddItem({ label, onAdd }: { label: string; onAdd: () => void }) {
  const k = useTranslations("editors.kit.operations");
  return (
    <button type="button" onClick={onAdd} aria-label={k("addItem", { field: label })} title={k("addItem", { field: label })} data-add-item="" className={ICON_BUTTON}>
      <Icons.Plus className="h-4 w-4" />
    </button>
  );
}

/** The items of a list of objects, under the field's row: each one's own form and Remove. */
function ItemsControl({ f, label, defs, onChange, pick, labels, issues }: { f: FormField; label: string; defs: Defs; onChange: (v: unknown, pending?: boolean) => void; pick: PickContext | undefined; labels: SchemaLabels; issues: readonly Issue[] }) {
  const k = useTranslations("editors.kit.operations");
  const schema = useMemo(() => itemSchema(f.schema, defs), [f.schema, defs]);
  const list = Array.isArray(f.value) ? (f.value as Record<string, unknown>[]) : [];
  return (
    <div className="flex flex-col gap-1 pb-1" data-items={f.field}>
      {list.map((item, i) => {
        const name = k("item", { field: label, index: i + 1 });
        return (
          <fieldset key={i} aria-label={name} data-item={i} className="border-line rounded-sm border px-1.5 pt-0.5">
            <SchemaForm
              schema={schema}
              value={item ?? {}}
              onChange={(next, how) => onChange(list.map((x, j) => (j === i ? next : x)), how.pending)}
              {...(pick ? { pick } : {})}
              labels={{ root: labels.root, prefix: labels.prefix, fields: `items.${f.field}` }}
              issues={itemIssues(issues, f.field, i)}
            />
            <div className="flex justify-end pb-1">
              <button type="button" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label={k("removeItem", { item: name })} title={k("removeItem", { item: name })} className={ICON_BUTTON}>
                <Icons.X className="h-4 w-4" />
              </button>
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

/** An object field's own fields, under the field's row; a field it leaves empty is left out of the object. */
function GroupControl({ f, label, defs, onChange, pick, labels, issues }: { f: FormField; label: string; defs: Defs; onChange: (v: unknown, pending?: boolean) => void; pick: PickContext | undefined; labels: SchemaLabels; issues: readonly Issue[] }) {
  const schema = useMemo(() => groupSchema(f.schema, defs), [f.schema, defs]);
  const value = f.value && typeof f.value === "object" && !Array.isArray(f.value) ? (f.value as Record<string, unknown>) : {};
  return (
    <fieldset aria-label={label} data-group={f.field} className="border-line mb-1 rounded-sm border px-1.5 pt-0.5">
      <SchemaForm schema={schema} value={value} onChange={(next, how) => onChange(next, how.pending)} {...(pick ? { pick } : {})} labels={{ root: labels.root, prefix: labels.prefix, fields: `items.${f.field}` }} issues={groupIssues(issues, f.field)} />
    </fieldset>
  );
}

/**
 * A record, under the field's row: one row per name, each with its name and its value, and a row to add one. The value
 * is typed as text and read by the kinds the entry's schema allows (a number, true or false, else the text). A name
 * typed empty removes its entry; a name another entry holds is not taken, so the row keeps the name it had.
 */
function RecordControl({ f, label, defs, onChange }: { f: FormField; label: string; defs: Defs; onChange: (v: Record<string, unknown>) => void }) {
  const k = useTranslations("editors.kit.operations");
  const entries = recordEntries(f.value);
  // Rows added and not named yet: an entry needs a name, so a new row is typed into before it is a value.
  const [blank, setBlank] = useState(0);
  const entry: JsonSchema | undefined = f.schema.additionalProperties && typeof f.schema.additionalProperties === "object" ? (f.schema.additionalProperties as JsonSchema) : undefined;
  const text = "border-line hover:border-line-strong focus:border-accent text-text h-6 rounded-sm border bg-transparent px-1.5 text-[11.5px] outline-none";
  return (
    <div className="flex flex-col gap-1 pb-1" data-record={f.field}>
      {entries.map(([name, value]) => (
        <div key={name} role="group" aria-label={name} data-record-entry={name} className="flex items-center justify-end gap-1">
          <input
            defaultValue={name}
            aria-label={k("recordName", { name })}
            title={k("recordName", { name })}
            className={`${text} w-[84px]`}
            onBlur={(e) => {
              const to = e.target.value.trim();
              if (to !== name) onChange(renameRecordEntry(f.value, name, to));
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <input
            defaultValue={recordText(value)}
            aria-label={k("recordValue", { name })}
            title={k("recordValue", { name })}
            className={`${text} w-[104px] text-right font-mono`}
            onBlur={(e) => onChange(withRecordEntry(f.value, name, readRecordValue(e.target.value, entry, defs)))}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <button type="button" className={ICON_BUTTON} aria-label={k("removeItem", { item: name })} title={k("removeItem", { item: name })} onClick={() => onChange(withoutRecordEntry(f.value, name))}>
            <Icons.X className="h-4 w-4" />
          </button>
        </div>
      ))}
      {Array.from({ length: blank }, (_, i) => (
        <div key={`new-${i}`} data-record-new="" className="flex items-center justify-end gap-1">
          <input
            autoFocus
            aria-label={k("recordNewName", { field: label })}
            placeholder={k("recordNewName", { field: label })}
            className={`${text} w-[84px]`}
            onBlur={(e) => {
              const name = e.target.value.trim();
              setBlank((n) => Math.max(0, n - 1));
              if (name) onChange(withRecordEntry(f.value, name, readRecordValue("", entry, defs)));
            }}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <button type="button" className={ICON_BUTTON} aria-label={k("removeItem", { item: k("recordNewName", { field: label }) })} title={k("removeItem", { item: k("recordNewName", { field: label }) })} onClick={() => setBlank((n) => Math.max(0, n - 1))}>
            <Icons.X className="h-4 w-4" />
          </button>
        </div>
      ))}
      <div className="flex justify-end">
        <button type="button" className={ICON_BUTTON} data-add-record={f.field} aria-label={k("addTo", { field: label })} title={k("addTo", { field: label })} onClick={() => setBlank((n) => n + 1)}>
          <Icons.Plus className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

/** The points of a list of vectors, under the field's row: each one's numbers and Remove. */
function VectorsControl({ f, label, defs, onChange }: { f: FormField; label: string; defs: Defs; onChange: (v: unknown, pending?: boolean) => void }) {
  const k = useTranslations("editors.kit.operations");
  const point = resolve(f.schema.items!, defs);
  const unit = resolve(point.items!, defs)["x-unit"] ?? point["x-unit"] ?? f.schema["x-unit"];
  const list = Array.isArray(f.value) ? (f.value as number[][]) : [];
  const put = (i: number, j: number, x: number) => list.map((p, a) => (a === i ? p.map((y, b) => (b === j ? x : y)) : p));
  return (
    <div className="flex flex-col gap-1 pb-1" data-vectors={f.field}>
      {list.map((p, i) => {
        const name = k("item", { field: label, index: i + 1 });
        return (
          <div key={i} role="group" aria-label={name} data-item={i} className="flex items-center justify-end gap-1">
            {p.map((n, j) => (
              <NumberField key={j} label={AXES[j]} aria-label={`${name} ${AXES[j]}`} value={n} unit={unit} step={f.schema["x-step"] ?? 1} width={52} typedBounds="report" onChange={(x) => onChange(put(i, j, x), true)} onCommit={(x) => onChange(put(i, j, x))} />
            ))}
            <button type="button" onClick={() => onChange(list.filter((_, a) => a !== i))} aria-label={k("removeItem", { item: name })} title={k("removeItem", { item: name })} className={ICON_BUTTON}>
              <Icons.X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

function JsonControl({ value, onChange, label }: { value: unknown; onChange: (v: unknown) => void; label: string }) {
  const k = useTranslations("editors.kit.operations");
  return (
    <textarea
      aria-label={label}
      title={k("json")}
      defaultValue={value === undefined ? "" : JSON.stringify(value)}
      onBlur={(e) => {
        const text = e.target.value.trim();
        if (!text) return onChange(undefined);
        try {
          onChange(JSON.parse(text));
          e.target.setCustomValidity("");
        } catch {
          e.target.setCustomValidity(k("invalidJson"));
          e.target.reportValidity();
        }
      }}
      rows={2}
      className="border-line focus:border-accent text-text w-[180px] rounded-sm border bg-transparent px-1.5 py-1 font-mono text-[10.5px] outline-none"
    />
  );
}
