/**
 * **The template registry** — every ready-made cohort (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * The SHAPE of a template (and `buildTemplateDocument`) lives in `@commandagi/core`, because it is the
 * same idea in every studio and it is pure data. In the web app this file imported every studio's list;
 * here each studio's editor registers its own list when its bundle loads (`registerStudioTemplates`), so the
 * shared shell depends on no studio and a studio's UI package can depend on the shell.
 */
import type { StudioKind, StudioTemplate } from "@commandagi/primitives";

const registered: StudioTemplate[] = [];

/** Adds a studio's templates (once per list; a studio registers when its editor module loads). */
export function registerStudioTemplates(list: readonly StudioTemplate[]): void {
  for (const t of list) if (!registered.some((r) => r.id === t.id)) registered.push(t);
}

/** Every registered template, in registration order. */
export function studioTemplates(): readonly StudioTemplate[] {
  return registered;
}

/** The templates one studio offers. */
export function templatesFor(studio: StudioKind): StudioTemplate[] {
  return registered.filter((t) => t.studio === studio);
}

/** A template by id, or null. */
export function templateById(id: string): StudioTemplate | null {
  return registered.find((t) => t.id === id) ?? null;
}

export { buildTemplateDocument } from "@commandagi/primitives";
export type { StudioTemplate } from "@commandagi/primitives";
