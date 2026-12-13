// DRIVING A FIELD INSIDE A PORT — the one way a wire reaches a setting that is not a port of its own.
//
// A port holds ONE wire or one literal (`./types.ts`). A setting inside an object-valued port — a synth's
// `spec.transpose`, a box's `size.2`, a photo adjustment's `adjustment.ev` — is part of that object, so no
// wire can sit on it. It is written on the GRAPH INPUT that gives it its value, in the input node's
// `drives` port:
//
//     "shift": { "id": "shift", "type": "input",
//                "inputs": { "value": -12, "drives": [{ "target": "synth", "field": "spec.transpose" }] } }
//
// Evaluation writes the input's value into every field it drives before its target runs (`evaluate.ts`),
// and the target's hash carries the source's content, so a changed input recomputes the target. A drive
// names a port of a node in the same graph; a drive to a missing node, or to a field under a port that
// node does not have, is reported, not guessed.

import { isGraphInput } from "./inputs.js";
import type { GraphNode } from "./types.js";

/** The input node's port holding the fields it drives: `[{ target, field }]`. */
export const DRIVES_PORT = "drives";

/** One dot-path binding: the input's value reaches `target`'s `field` (`spec.transpose`, `size.2`). */
export interface Drive {
  /** The id of the node whose field this drives. */
  target: string;
  /** The field's dot path from one of the target's ports (`spec.transpose`, `size.2`). */
  field: string;
}

/**
 * The fields an input node drives, in the order written. Anything else in `drives` is not a drive: it is
 * a value no reader understands, and evaluation reports it rather than guessing what it meant.
 */
export function drivesOf(node: GraphNode | undefined): Drive[] {
  if (!isGraphInput(node)) return [];
  const list = node!.inputs[DRIVES_PORT];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (d): d is Drive =>
      !!d &&
      typeof d === "object" &&
      typeof (d as Drive).target === "string" &&
      typeof (d as Drive).field === "string" &&
      (d as Drive).field !== "",
  );
}

/** `holder` with `path`'s dot path set to `next`; arrays index by number. Copies every holder it walks. */
function setAt(holder: unknown, path: readonly string[], i: number, next: unknown): unknown {
  const key = path[i]!;
  const array = Array.isArray(holder);
  const base: Record<string, unknown> = array ? ([...holder] as unknown as Record<string, unknown>) : { ...(holder as Record<string, unknown>) };
  const here = (holder as Record<string, unknown>)[key];
  base[key] = i === path.length - 1 ? next : setAt(here, path, i + 1, next);
  return base;
}

/**
 * `ports` (a node's resolved ports) with `field`'s dot path set to `next`. The head of the path is a port;
 * a port holding no object or array has no field to drive (`driveRefusal` says so first).
 */
export function withField(ports: Record<string, unknown>, field: string, next: unknown): Record<string, unknown> {
  const [head, ...rest] = field.split(".");
  if (!rest.length) return { ...ports, [head!]: next };
  return { ...ports, [head!]: setAt(ports[head!], rest, 0, next) };
}

/** Why a drive cannot reach `ports` as they stand, or `undefined` when every step of its path is there. */
export function driveRefusal(drive: Pick<Drive, "field">, ports: Record<string, unknown>): string | undefined {
  const [head, ...rest] = drive.field.split(".");
  if (!(head! in ports)) return `drives "${drive.field}", and the node has no port "${head}"`;
  let here: unknown = ports[head!];
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i]!;
    const above = [head, ...rest.slice(0, i)].join(".");
    if (here === null || typeof here !== "object") return `drives "${drive.field}", and "${above}" holds no object`;
    const there = Array.isArray(here)
      ? Number.isInteger(Number(key)) && Number(key) < here.length && Number(key) >= 0
      : key in (here as Record<string, unknown>);
    if (!there) return `drives "${drive.field}", and "${above}" has no "${key}"`;
    here = (here as Record<string, unknown>)[key];
  }
  return undefined;
}
