/**
 * The 3D editor's words for its sketch tools and constraints, for a shell that lays them out itself (VibeCAD's Sketch
 * ribbon): a tool's name, a tool's way to draw, a constraint's name and what it needs selected. Read from this editor's
 * catalog, so they are translated with it.
 */
import { useTranslations } from "../../messages";

export function useSketchWords() {
  const tools = useTranslations("editors.3d-design.tools");
  const bar = useTranslations("editors.3d-design.sketchToolbar");
  const ops = useTranslations("editors.3d-design.operations");
  return {
    /** A sketch tool's name, by its declared id (`sketch-line`). */
    tool: (id: string): string => tools(`${id}.label`),
    /** One of a sketch tool's ways to draw (its `mode` option's value). */
    mode: (id: string, mode: string): string => tools(`${id}.values.mode.${mode}`),
    /** One of a sketch tool's option's values (a typeface by its id). */
    value: (id: string, option: string, value: string): string => tools(`${id}.values.${option}.${value}`),
    /** A sketch tool's option's name (`sides`, `rho`, `count`). */
    option: (id: string, option: string): string => tools(`${id}.options.${option}`),
    constraint: (kind: string): string => bar(`constraints.${kind}.label`),
    /** A sketch operation's name and what it does, by its id (`sketchScale`). */
    operation: (id: string): string => ops(`${id}.label`),
    operationHint: (id: string): string => ops.raw(`${id}.description`),
    constraintHint: (kind: string): string => bar(`constraints.${kind}.hint`),
  };
}
