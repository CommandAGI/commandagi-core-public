"use client";
import { useMemo, useRef, useState } from "react";
import type { SchemaLabels } from "./define";
import { SchemaForm, type FieldChange } from "./SchemaForm";
import type { PickContext } from "./form";
import { shown, visibleValue, type JsonSchema } from "./schema";
import { issueField, validate } from "./validate";

const text = (v: unknown) => JSON.stringify(v) ?? "";
const same = (a: unknown, b: unknown) => text(a) === text(b);

/** A field's value that is not the document's: being changed, or refused. `base` is the document's value it replaces. */
export interface LiveDraft {
  value: unknown;
  base: string;
}
export type LiveDrafts = Readonly<Record<string, LiveDraft>>;

/**
 * The fields the form shows over the document's: `drafts` whose document value is still the one they replaced (a value
 * that changed under a draft, by an undo or an edit of the code, wins).
 */
function over(value: Readonly<Record<string, unknown>>, drafts: LiveDrafts): { live: Record<string, LiveDraft>; shown: Record<string, unknown> } {
  const live: Record<string, LiveDraft> = {};
  const out: Record<string, unknown> = { ...value };
  for (const [field, d] of Object.entries(drafts)) {
    if (text(value[field]) !== d.base) continue;
    live[field] = d;
    if (d.value === undefined) delete out[field];
    else out[field] = d.value;
  }
  return { live, shown: out };
}

/**
 * One change of the live form: `next` is what the form holds after it. → the drafts the form keeps (a change still
 * being made, a refused value) and the fields to write (`patch`; undefined: remove the field; null: nothing). A field
 * the schema refuses is never in `patch`. A change still being made (`pending`) writes nothing, unless the editor
 * `previews`: then each fitting value is given as it moves, and the change's end gives the field once more (the
 * editor's one history step), though the document already shows it. An optional field a finished change hides
 * (`x-showIf`) is removed with it, as Apply leaves a hidden field out of what it runs.
 */
export function liveEdit(
  schema: JsonSchema,
  value: Readonly<Record<string, unknown>>,
  drafts: LiveDrafts,
  next: Readonly<Record<string, unknown>>,
  { field: changed, pending }: FieldChange,
  previews = false,
): { drafts: Record<string, LiveDraft>; patch: Record<string, unknown> | null } {
  const { live, shown: showing } = over(value, drafts);
  const drafted: Record<string, LiveDraft> = { ...live };
  for (const field of new Set([...Object.keys(next), ...Object.keys(showing)])) {
    if (same(next[field], showing[field])) continue;
    if (same(next[field], value[field])) delete drafted[field];
    else drafted[field] = { value: next[field], base: text(value[field]) };
  }
  if (pending && !previews) return { drafts: drafted, patch: null };
  const refused = new Set(validate(schema, visibleValue(schema, over(value, drafted).shown)).map(issueField));
  const patch: Record<string, unknown> = {};
  const kept: Record<string, LiveDraft> = {};
  for (const [field, d] of Object.entries(drafted)) {
    if (refused.has(field)) kept[field] = d;
    else patch[field] = d.value;
  }
  if (pending) return { drafts: drafted, patch: Object.keys(patch).length ? patch : null };
  if (previews && !refused.has(changed) && !(changed in patch)) patch[changed] = next[changed];
  if (!Object.keys(patch).length) return { drafts: kept, patch: null };
  const after = { ...value, ...patch };
  const required = new Set(schema.required ?? []);
  for (const [field, s] of Object.entries(schema.properties ?? {})) {
    if (field in patch || required.has(field) || value[field] === undefined) continue;
    if (shown(s, value, schema) && !shown(s, after, schema)) patch[field] = undefined;
  }
  return { drafts: kept, patch };
}

/**
 * THE LIVE FORM: an inspector of a thing that exists, from the same schema as the operation that made it
 * (docs/operations-and-tools.md § inspectors). It has no Apply. A field's change is written when it is complete (a
 * number typed or a scrub let go, a choice, a tick, a pick), one field at a time, through `onCommit`. A value the
 * schema refuses is not written: the field keeps showing it with the schema's sentence under it, and the document
 * keeps the value it had, until the person sets one that fits.
 *
 * `value` is the document's fields now, the ones the schema names. `onCommit` is given the fields to write
 * (undefined: remove the field): `liveEdit`'s patch. An editor whose view follows a moving control (an image under a
 * slider) gives `onPreview`: it takes each fitting value while the change is made, and `onCommit` ends the change (one
 * history step). Give the form a `key` per thing inspected, so one thing's refused value does not show on the next.
 */
export function LiveSchemaForm({
  schema,
  value,
  onCommit,
  onPreview,
  pick,
  labels,
  disabled,
}: {
  schema: JsonSchema;
  value: Readonly<Record<string, unknown>>;
  onCommit: (patch: Record<string, unknown>) => void;
  onPreview?: (patch: Record<string, unknown>) => void;
  pick?: PickContext;
  labels: SchemaLabels;
  /** The document cannot take an edit here (a part its code file declares): the fields show and do not change. */
  disabled?: boolean;
}) {
  const [drafts, setDrafts] = useState<LiveDrafts>({});
  const showing = useMemo(() => over(value, drafts).shown, [value, drafts]);
  const issues = useMemo(() => validate(schema, visibleValue(schema, showing)), [schema, showing]);
  // A pick is taken some time after it was armed: it is read against the document and the drafts as they are then.
  const now = useRef({ value, drafts });
  now.current = { value, drafts };

  const change = (next: Record<string, unknown>, how: FieldChange) => {
    if (disabled) return;
    const edit = liveEdit(schema, now.current.value, now.current.drafts, next, how, !!onPreview);
    now.current = { ...now.current, drafts: edit.drafts };
    setDrafts(edit.drafts);
    if (edit.patch) (how.pending ? onPreview! : onCommit)(edit.patch);
  };

  return (
    <fieldset disabled={disabled} className="m-0 min-w-0 border-0 p-0" data-live-form="">
      <SchemaForm schema={schema} value={showing} onChange={change} pick={pick} labels={labels} issues={issues} />
    </fieldset>
  );
}
