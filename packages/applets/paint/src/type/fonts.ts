/**
 * THE FACES A TYPE LAYER IS SET IN.
 *
 * A type layer names its face (`font`, `weight`); the pixels come from that face's outlines at render time. The
 * faces are font files the paint app ships (`packages/applets/paint/fonts/`, SIL Open Font License): the browser
 * fetches them from the app's assets, Node reads them from the package (`./fonts-node.ts`). A face's metrics and
 * outlines are registered by content digest (`@commandagi/2d-core/text`), so a render with the face is the same
 * glyphs on every machine; a face that is not registered is laid out with the built-in metrics and drawn as boxes,
 * and the render report says so (`glyph-outlines-unavailable`).
 *
 * PURE apart from the registry this module holds (no DOM, no fs).
 */

import { builtinMetricsProvider, fontFileMetricsProvider, parseFont, type FontMetricsProvider } from "@commandagi/2d-core/text";

/** A face the app ships: its family, its CSS weight, and its file in `fonts/`. */
export interface TypeFace {
  family: string;
  weight: number;
  file: string;
}

export const TYPE_FACES: readonly TypeFace[] = [
  { family: "Liberation Sans", weight: 400, file: "LiberationSans-Regular.ttf" },
  { family: "Liberation Sans", weight: 700, file: "LiberationSans-Bold.ttf" },
];

/** The face a new type layer is set in. */
export const DEFAULT_FAMILY = TYPE_FACES[0]!.family;

const providers = new Map<string, FontMetricsProvider>();
const key = (family: string, weight: number) => `${family.trim().toLowerCase()}/${weight}`;
let builtin: FontMetricsProvider | null = null;
let version = 0;

/** Register a face's bytes: its metrics for layout and its outlines for drawing. */
export function registerTypeFace(face: TypeFace, bytes: Uint8Array): void {
  providers.set(key(face.family, face.weight), fontFileMetricsProvider(parseFont(bytes), { source: "embedded" }));
  version++;
}

/** Whether every shipped face is registered. */
export function typeFacesReady(): boolean {
  return TYPE_FACES.every((f) => providers.has(key(f.family, f.weight)));
}

/** Changes each time a face is registered (a view redraws its type then). */
export function typeFacesVersion(): number {
  return version;
}

/** The families a type layer can name. */
export function typeFamilies(): string[] {
  return [...new Set(TYPE_FACES.map((f) => f.family))];
}

/** The weights a family has. */
export function typeWeights(family: string): number[] {
  return TYPE_FACES.filter((f) => f.family === family).map((f) => f.weight);
}

/**
 * The metrics a layer is laid out with: its own face, else the nearest weight of its family, else the built-in
 * metrics (the layout reports the substitution and the render draws boxes).
 */
export function typeProvider(family: string, weight: number): FontMetricsProvider {
  const own = providers.get(key(family, weight));
  if (own) return own;
  const near = TYPE_FACES.filter((f) => f.family.toLowerCase() === family.trim().toLowerCase() && providers.has(key(f.family, f.weight)))
    .sort((a, b) => Math.abs(a.weight - weight) - Math.abs(b.weight - weight))[0];
  if (near) return providers.get(key(near.family, near.weight))!;
  return (builtin ??= builtinMetricsProvider());
}

/** Fetch and register the shipped faces from the app's assets (`<base>/paint/fonts/…`). */
export function loadTypeFaces(base: string): Promise<void> {
  return (loading ??= Promise.all(
    TYPE_FACES.map(async (face) => {
      const res = await fetch(`${base.replace(/\/$/, "")}/paint/fonts/${face.file}`);
      if (!res.ok) throw new Error(`${face.file}: HTTP ${res.status}`);
      registerTypeFace(face, new Uint8Array(await res.arrayBuffer()));
    }),
  ).then(() => undefined, (e) => {
    loading = null;
    throw e;
  }));
}
let loading: Promise<void> | null = null;
