"use client";
/**
 * A NUMBER TYPED AS AN EXPRESSION. An editor that has named values (the 3D editor's parameters) gives its forms a
 * `NumberEntry` (NumberEntryContext); its number fields then take text: a number in the field's shown unit (`12`),
 * a number with its own unit (`2 in`), or an expression of the editor's values (`width / 2`, `t = 4 mm`). The form's
 * value is the number the text gives, at each keystroke that reads (so a preview follows the typing); the editor is
 * told the text itself (`typed`), so it can keep the expression with the field. Without a NumberEntry the fields are
 * the kit's NumberField, as before.
 */
import { createContext, useContext, useState } from "react";

export interface NumberEntry {
  /** The text a field shows in the place of its number (the expression that drives it), else undefined. */
  textOf(field: string): string | undefined;
  /**
   * Read a text that is not a plain number, into the field's stored unit. `expression`: whether it reads other values
   * (an expression the editor keeps), not only a number with a unit.
   */
  read(text: string, field: string): { value: number; expression: boolean } | { problem: string };
  /** The text the person committed in a field: an expression, or null for a plain number. */
  typed(field: string, text: string | null): void;
}

export const NumberEntryContext = createContext<NumberEntry | null>(null);
export const useNumberEntry = (): NumberEntry | null => useContext(NumberEntryContext);

const shown = (n: number) => String(Math.round(n * 1e6) / 1e6);

/**
 * A number field that takes an expression. `scale`/`read`: the field's shown unit (degrees for a field in radians),
 * as the form's `numberDisplay` gives them.
 */
export function ExpressionField({
  entry,
  field,
  value,
  scale,
  read,
  unit,
  label,
  onChange,
}: {
  entry: NumberEntry;
  field: string;
  value: unknown;
  scale: number;
  read: (shown: number) => number;
  unit: string | undefined;
  label: string;
  onChange: (v: unknown, pending?: boolean) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const bound = entry.textOf(field);
  const text = draft ?? bound ?? (typeof value === "number" ? shown(value * scale) : "");
  /** The value a text gives, or why it gives none. */
  const evaluate = (t: string): { value: number; expression: boolean } | { problem: string } => {
    const trimmed = t.trim();
    if (trimmed === "") return { problem: "empty" };
    const plain = Number(trimmed);
    if (Number.isFinite(plain)) return { value: read(plain), expression: false };
    return entry.read(trimmed, field);
  };
  const commit = (t: string) => {
    const r = evaluate(t);
    if ("problem" in r) {
      setProblem(r.problem);
      return;
    }
    setProblem(null);
    setDraft(null);
    entry.typed(field, r.expression ? t.trim() : null);
    onChange(r.value);
  };
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1" data-expression-field={field} {...(bound ? { "data-bound": "" } : {})}>
      <input
        type="text"
        spellCheck={false}
        aria-label={label}
        aria-invalid={problem ? true : undefined}
        title={problem ?? (bound ? `${bound} = ${typeof value === "number" ? shown(value * scale) : ""}${unit ? ` ${unit}` : ""}` : undefined)}
        value={text}
        onChange={(e) => {
          setDraft(e.target.value);
          const r = evaluate(e.target.value);
          if (!("problem" in r)) {
            setProblem(null);
            onChange(r.value, true);
          }
        }}
        onBlur={(e) => draft !== null && commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(e.currentTarget.value);
          if (e.key === "Escape" && draft !== null) {
            e.stopPropagation();
            setDraft(null);
            setProblem(null);
          }
        }}
        className={`border-line hover:border-line-strong focus:border-accent text-text h-6 w-full min-w-0 rounded-sm border bg-transparent px-1.5 text-right font-mono text-[11.5px] outline-none ${problem ? "border-bad" : ""}`}
      />
      {unit && <span className="text-text-soft shrink-0 text-[10.5px]">{unit}</span>}
    </span>
  );
}
