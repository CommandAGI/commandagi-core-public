import { getFieldPath, setFieldPath } from "../parameters";
import type { ThreeDDocument, Feature } from "../types";
/** An evaluator may tune declared numeric fields, never replace unrelated authored source. */
export function admitOptimizationSolution(
  source: ThreeDDocument,
  candidate: ThreeDDocument,
): ThreeDDocument {
  const spec = source.optimization;
  if (!spec?.params.length) throw new Error("No declared optimization parameters");
  const features = { ...source.features },
    seen = new Set<string>();
  for (const p of spec.params) {
    const key = JSON.stringify([p.featureId, p.field]);
    if (
      seen.has(key) ||
      p.field.split(".").some((s) => ["__proto__", "prototype", "constructor"].includes(s))
    )
      throw new Error("Invalid optimization parameter identity");
    seen.add(key);
    const original = source.features[p.featureId];
    if (!original) throw new Error("Optimization source feature is missing");
    const before = getFieldPath(original, p.field),
      value = getFieldPath(candidate.features?.[p.featureId] ?? {}, p.field);
    if (
      typeof before !== "number" ||
      !Number.isFinite(before) ||
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      (p.min !== undefined && value < p.min) ||
      (p.max !== undefined && value > p.max)
    )
      throw new Error("Optimization response has an invalid parameter value");
    features[p.featureId] = setFieldPath(features[p.featureId]!, p.field, value) as Feature;
  }
  const expected = { ...source, features };
  const canonical = (v: unknown) =>
    JSON.stringify(v, (_k, x) =>
      x && typeof x === "object" && !Array.isArray(x)
        ? Object.fromEntries(
            Object.keys(x)
              .sort()
              .map((k) => [k, x[k]]),
          )
        : x,
    );
  if (canonical(expected) !== canonical(candidate))
    throw new Error("Optimization response changed source outside declared parameters");
  return expected;
}
