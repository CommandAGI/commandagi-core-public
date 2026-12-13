/**
 * Remap every exact feature-id reference inside a cloned subdocument value.
 *
 * Feature references occur at different depths across sketches, extrudes, booleans, patterns, datums,
 * and newer feature types. Exact string replacement against a closed id map keeps this forward
 * compatible without rewriting names, enum values, or external ids that are not part of the subdocument.
 */
export function remapSubdocumentFeatureReferences<T>(
  value: T,
  featureIds: Readonly<Record<string, string>>,
): T {
  if (typeof value === "string") return (featureIds[value] ?? value) as T;
  if (Array.isArray(value)) {
    return value.map((entry) => remapSubdocumentFeatureReferences(entry, featureIds)) as T;
  }
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      remapSubdocumentFeatureReferences(entry, featureIds),
    ]),
  ) as T;
}
