/**
 * A FEATURE'S VALUE TYPED AS AN EXPRESSION, kept with the document's parameters (`@commandagi/3d-core/expressions`).
 *
 * In a feature's number field a person types a number (`12`), a number with a unit (`2 in`), the name of a parameter
 * (`thickness`), an expression of parameters (`width / 2 - 3`) or a new parameter (`wall = 4 mm`). Each that names
 * parameters is kept as a binding, in the one mechanism the document has (`Parameter.bindings`):
 *
 *   thickness            the field is bound to the parameter `thickness`
 *   wall = 4 mm          the parameter `wall` is made (or its value changed) and the field is bound to it
 *   width / 2 - 3        a model parameter `d<n>` with that expression is made, and the field is bound to it
 *
 * A plain number typed into a bound field takes the field out of its parameter. A model parameter (`d<n>`) that no
 * longer drives a field goes with it. Pure: no React, no store.
 */
import { evaluateExpression, isPlainNumber, resolveExpressions } from "@commandagi/3d-core/expressions";
import { evaluatedParameters, parameterNameProblem, type Parameter } from "@commandagi/3d-core/parameters";
import type { ThreeDDocument } from "@commandagi/3d-core/types";

/** A model parameter: one the editor made for a typed expression, named as a drawing names a dimension. */
export const MODEL_PARAMETER = /^d\d+$/;

/** `name = expression`, the way a new parameter is typed. */
const ASSIGN = /^\s*([A-Za-z][A-Za-z0-9_.-]*)\s*=(?!=)\s*(.+)$/;

/** The parameters' values now, their expressions evaluated. */
export const parameterValues = (doc: Pick<ThreeDDocument, "parameters">): Record<string, number> => resolveExpressions(doc.parameters ?? {}).values;

/**
 * What a typed text gives, in stored units: its value, and whether it reads parameters (an expression to keep).
 * `{ problem }`: a sentence for the field when it gives no number.
 */
export function readTyped(doc: Pick<ThreeDDocument, "parameters" | "planes" | "features">, text: string): { value: number; expression: boolean } | { problem: string } {
  const values = parameterValues(doc);
  const assign = ASSIGN.exec(text);
  try {
    if (assign) {
      const [, name, expr] = assign as unknown as [string, string, string];
      if (!doc.parameters?.[name]) {
        const problem = parameterNameProblem(doc, name);
        if (problem) return { problem };
      }
      return { value: evaluateExpression(expr, values), expression: true };
    }
    return { value: evaluateExpression(text, values), expression: !isPlainNumber(text) };
  } catch (e) {
    return { problem: e instanceof Error ? e.message : String(e) };
  }
}

/** The parameter that drives a feature's field, if one does. */
export function drivingParameter(doc: Pick<ThreeDDocument, "parameters">, featureId: string, field: string): Parameter | undefined {
  return Object.values(doc.parameters ?? {}).find((p) => p.bindings?.some((b) => b.target === featureId && b.field === field));
}

/** What a bound field shows: the parameter's name, or a model parameter's expression; undefined when none drives it. */
export function fieldText(doc: Pick<ThreeDDocument, "parameters">, featureId: string, field: string): string | undefined {
  const p = drivingParameter(doc, featureId, field);
  if (!p) return undefined;
  return MODEL_PARAMETER.test(p.name) && p.expression ? p.expression : p.name;
}

const nextModelName = (params: Record<string, Parameter>): string => {
  let n = 1;
  while (params[`d${n}`]) n++;
  return `d${n}`;
};

/**
 * The document with the typed texts of a feature's fields kept: each text an expression (see the module's comment),
 * or null for a plain number, which unbinds the field. The feature's own field holds the value already; the
 * parameters' values are evaluated after.
 */
export function withTypedFields<D extends ThreeDDocument>(doc: D, featureId: string, typed: Readonly<Record<string, string | null>>): D {
  let params: Record<string, Parameter> = { ...(doc.parameters ?? {}) };
  const unbind = (field: string) => {
    for (const [name, p] of Object.entries(params)) {
      if (!p.bindings?.some((b) => b.target === featureId && b.field === field)) continue;
      const bindings = p.bindings.filter((b) => !(b.target === featureId && b.field === field));
      // A model parameter lives for the field it drives.
      if (!bindings.length && MODEL_PARAMETER.test(name)) delete params[name];
      else params[name] = { ...p, bindings };
    }
  };
  const bind = (name: string, field: string) => {
    const p = params[name]!;
    params[name] = { ...p, bindings: [...(p.bindings ?? []), { target: featureId, field }] };
  };
  for (const [field, text] of Object.entries(typed)) {
    const before = drivingParameter({ parameters: params }, featureId, field);
    if (text === null) {
      unbind(field);
      continue;
    }
    const values = resolveExpressions(params).values;
    const assign = ASSIGN.exec(text);
    if (assign) {
      const [, name, expr] = assign as unknown as [string, string, string];
      const value = evaluateExpression(expr, values);
      const was = params[name];
      const plain = isPlainNumber(expr);
      unbind(field);
      const { expression: _drop, ...rest } = was ?? { name, value, unit: "mm" };
      params[name] = { ...rest, name, value, ...(plain ? {} : { expression: expr.trim() }) } as Parameter;
      bind(name, field);
    } else if (params[text.trim()] && text.trim() !== before?.name) {
      unbind(field);
      bind(text.trim(), field);
    } else if (params[text.trim()]) {
      // The field already reads that parameter.
    } else if (before && MODEL_PARAMETER.test(before.name)) {
      params[before.name] = { ...before, expression: text.trim(), value: evaluateExpression(text, values) };
    } else {
      unbind(field);
      const name = nextModelName(params);
      params[name] = { name, value: evaluateExpression(text, values), expression: text.trim() };
      bind(name, field);
    }
  }
  return evaluatedParameters({ ...doc, parameters: params });
}
