// WHAT A PROBE RUN MADE, AS TEXT — it leaves QuickJS as one string, and the probe must read in it what it would read in the
// values themselves (`./number-probe.ts`): JSON alone turns NaN, an infinity and -0 into something else, and drops a prop
// that is undefined, and each of those changes which run counts as having moved a value.

import type { Snapshot } from "./number-probe.js";

const MARK = "__commandagiValue";

const encode = (_key: string, v: unknown): unknown => {
  if (v === undefined || typeof v === "function") return { [MARK]: "undefined" };
  if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) return { [MARK]: Object.is(v, -0) ? "-0" : String(v) };
  return v;
};

function decode(v: unknown): unknown {
  if (!v || typeof v !== "object") return v;
  const marked = (v as Record<string, unknown>)[MARK];
  if (typeof marked === "string") return marked === "undefined" ? undefined : Number(marked);
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) v[i] = decode(v[i]);
    return v;
  }
  for (const k of Object.keys(v)) (v as Record<string, unknown>)[k] = decode((v as Record<string, unknown>)[k]);
  return v;
}

/** A prop's value as text; what has no such text (a cycle) is compared by its string, as the probe compares it. */
function propText(v: unknown): string {
  try {
    return JSON.stringify(v, encode);
  } catch {
    return JSON.stringify(String(v));
  }
}

export const snapshotText = (made: Snapshot) =>
  `[${made.map((el) => `{"type":${JSON.stringify(el.type)},"props":{${Object.keys(el.props).map((k) => `${JSON.stringify(k)}:${propText(el.props[k])}`).join(",")}}}`).join(",")}]`;

export const snapshotOfText = (text: string): Snapshot => {
  const made = JSON.parse(text) as Snapshot;
  return text.includes(MARK) ? (decode(made) as Snapshot) : made;
};
