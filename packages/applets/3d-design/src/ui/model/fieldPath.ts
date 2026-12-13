/**
 * Feature-field addressing by dot-path (e.g. "radius", "size.2") + the parameter→geometry binding pass.
 *
 * A 3D document's `parameters` map is not decorative: each `Parameter` may declare `bindings` onto
 * feature fields, and `applyParameters` writes the parameter's value into those fields before the
 * kernel rebuild — so changing a parameter actually reshapes the geometry. `rebuild()` runs the pass
 * (`boundDocument`) at the top; the optimizer (`opt-run.ts`) reuses the same setters.
 */
// The helpers and the binding pass live ONCE in the shared parametric substrate: the linking of placed files
// (`@commandagi/3d-core/linked-parts`) applies the bindings before any rebuild runs.
export { applyHostBindings, applyParameters, boundDocument, getFieldPath, setFieldPath } from "@commandagi/3d-core/parameters";
