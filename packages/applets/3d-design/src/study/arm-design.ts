/**
 * AN ARM-DESIGN STUDY'S EDITS AND ITS ADOPT (docs/formats.md § an arm-design study): what each control of
 * ./ArmDesignStudy.tsx does to the study, as a function of the study (StudyEditor `patch` writes the result into the
 * code), and **Adopt**, which writes a ranked variant into the definition the study varies by the one edit the command
 * line's `--adopt` makes (adapters/arm-design-run.js `armDesignEdit`), through the code's write-back.
 *
 * PURE apart from `adoptVariant` (it reads and writes the definition through the page's doors).
 */
import { ARM_QUANTITIES, armChannel, writtenValues } from "@commandagi/world/arm-design.js";
import { armDesignEdit } from "@commandagi/adapters/arm-design-run.js";
import { codeStem, runCodeDocument, writeBackDocument } from "@commandagi/document/code/documents";
import type { CodeRunInput, CodeRunOutput } from "@commandagi/document/code";
import { nextId, type Obstacle, type Study, type Vary } from "./model";

export const AXES = ["x", "y", "z"] as const;
export const QUANTITIES = Object.keys(ARM_QUANTITIES);
/** Where a new workspace starts: a 200 × 200 × 100 mm box in front of the model frame's origin, every 25 mm (mm). */
export const START_WORKSPACE = { min: [-100, -100, 0] as [number, number, number], max: [100, 100, 100] as [number, number, number], step: 25 };
/** Where a new payload starts: nothing in the gripper, gravity down a z that points up (kg, m/s²). */
export const START_PAYLOAD = { mass: 0, gravity: [0, 0, -9.81] as [number, number, number] };

/** A list of numbers as a person types it ("-112.57, -125, -140"), or null when one of them is not a number. */
export function parseValues(text: string): number[] | null {
  const parts = text.split(/[,\s]+/).filter(Boolean);
  const out = parts.map(Number);
  return parts.length && out.every(Number.isFinite) ? out : null;
}

/** The ids the study's records hold, so a new one names none of them. */
const ids = (s: Study) => [...(s.vary ?? []).map((v) => v.id), ...(s.obstacles ?? []).map((o) => o.id), ...(s.criteria ?? []).map((c) => c.id)];

/**
 * A new `<vary>`: the first chain link whose origin no `<vary>` sets yet, along x, starting at the value the definition
 * holds now (a sweep of one value is refused until the person adds another). `definition`: the document the study's part
 * declares, or null before it is read.
 */
export function addVary(s: Study, definition: unknown): Study {
  const links = armChannel(definition)?.kinematics.links ?? [];
  const taken = new Set((s.vary ?? []).filter((v) => (v.field ?? "origin_mm") === "origin_mm" && v.axis === "x").map((v) => v.joint));
  const link = links.slice(1).find((l) => !taken.has(l.joint)) ?? links[1] ?? links[0];
  const vary: Vary = { id: nextId("vary", ids(s)), joint: link?.joint ?? "", axis: "x", values: link ? [link.origin_mm[0]] : [] };
  return { ...s, vary: [...(s.vary ?? []), vary] };
}

/** One `<vary>` changed. A tip names no joint; an origin or an offset names the joint it had, else the chain's second. */
export function setVary(s: Study, id: string, change: Partial<Vary>, definition: unknown): Study {
  const links = armChannel(definition)?.kinematics.links ?? [];
  return {
    ...s,
    vary: (s.vary ?? []).map((v) => {
      if (v.id !== id) return v;
      const next: Vary = { ...v, ...change };
      if (next.field === "origin_mm") delete next.field;
      if (next.field === "tip_mm") delete next.joint;
      else if (!next.joint) next.joint = links[1]?.joint ?? links[0]?.joint ?? "";
      return next;
    }),
  };
}

/** The workspace with one of its numbers changed (`min` / `max`: one component), started from START_WORKSPACE. */
export function setWorkspace(s: Study, field: "min" | "max" | "step", value: number, axis = 0): Study {
  const w = { ...START_WORKSPACE, ...s.workspace };
  if (field === "step") return { ...s, workspace: { ...w, step: value } };
  const v = [...(w[field] ?? START_WORKSPACE[field])] as [number, number, number];
  v[axis] = value;
  return { ...s, workspace: { ...w, [field]: v } };
}

/** The payload with its mass or one component of gravity changed, started from START_PAYLOAD. */
export function setPayload(s: Study, field: "mass" | "gravity", value: number, axis = 0): Study {
  const p = { ...START_PAYLOAD, ...s.payload };
  if (field === "mass") return { ...s, payload: { ...p, mass: value } };
  const g = [...(p.gravity ?? START_PAYLOAD.gravity)] as [number, number, number];
  g[axis] = value;
  return { ...s, payload: { ...p, gravity: g } };
}

/**
 * A new `<obstacle>`: a 50 mm cube standing on the table at the middle of the workspace's front edge (the workspace's
 * least y), or at the model frame's origin with no workspace yet; the person moves and sizes it.
 */
export function addObstacle(s: Study): Study {
  const w = s.workspace, x = w?.min && w.max ? (w.min[0] + w.max[0]) / 2 : 0, y = w?.min ? w.min[1] : 0;
  const o: Obstacle = { id: nextId("obstacle", ids(s)), min: [x - 25, y - 25, 0], max: [x + 25, y + 25, 50] };
  return { ...s, obstacles: [...(s.obstacles ?? []), o] };
}

/**
 * One `<obstacle>` with one of its numbers changed (`min` / `max`: one component; `wall`: a bin's wall, null makes it a
 * solid box again).
 */
export function setObstacle(s: Study, id: string, field: "min" | "max" | "wall", value: number | null, axis = 0): Study {
  return {
    ...s,
    obstacles: (s.obstacles ?? []).map((o) => {
      if (o.id !== id) return o;
      if (field === "wall") {
        const { wall: _, ...box } = o;
        return value === null ? box : { ...o, wall: value };
      }
      const v = [...o[field]] as [number, number, number];
      if (value !== null) v[axis] = value;
      return { ...o, [field]: v };
    }),
  };
}

/** A new criterion: coverage of at least 0.9, the question an arm-design study asks first. */
export const addCriterion = (s: Study): Study => ({ ...s, criteria: [...(s.criteria ?? []), { id: nextId("criterion", ids(s)), quantity: "coverage", limit: 0.9 }] });

/** A new objective: the first quantity no objective ranks by yet, its larger value first. */
export function addObjective(s: Study): Study {
  const used = new Set((s.objectives ?? []).map((o) => o.quantity));
  const quantity = QUANTITIES.find((q) => !used.has(q));
  return quantity ? { ...s, objectives: [...(s.objectives ?? []), { quantity, goal: ARM_QUANTITIES[quantity as keyof typeof ARM_QUANTITIES].passes === "most" ? "min" : "max" }] } : s;
}

/** The values the definition holds now for each `<vary>`: the row of the ranking that is the definition as written. */
export const valuesWritten = (definition: unknown, s: Study) => writtenValues(definition, s as never);

type Runner = (input: CodeRunInput) => Promise<CodeRunOutput>;
/**
 * **Adopt**: write a variant (`values`, chosen by the sweep `sweep`) into the definition the study's part names, as the
 * smallest edit of its code. `read(path)` / `write(path, text)` reach the study's folder. → { file, text, before,
 * changed }; throws what the code cannot say (a computed value) or what the definition does not declare.
 */
export async function adoptVariant({
  study,
  values,
  sweep,
  read,
  write,
  run,
}: {
  study: Study;
  values: Record<string, number>;
  sweep: string | null;
  read: (path: string) => Promise<string | null>;
  write: (path: string, text: string) => Promise<void>;
  run?: Runner;
}): Promise<{ file: string; text: string; before: string; changed: boolean }> {
  const name = study.part.split("/").pop() ?? study.part;
  const before = await read(study.part);
  if (before === null) throw new Error(`${study.part} is not in the study's folder`);
  const declared = await runCodeDocument(name, before, run);
  if (!declared.doc) throw new Error(`${study.part} declares no definition`);
  const edit = await armDesignEdit({
    study,
    definition: declared.doc,
    before,
    best: { values },
    sweep,
    writeBack: (doc, was) => {
      const w = writeBackDocument("device", was, declared, doc, codeStem(name));
      if (w.kind === "refused") throw new Error(w.reason);
      return w.kind === "ok" ? w.text : was;
    },
  });
  const changed = edit.text !== before;
  if (changed) await write(study.part, edit.text);
  return { ...edit, changed };
}
