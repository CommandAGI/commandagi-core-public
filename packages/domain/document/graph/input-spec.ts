// INPUT SPECS — what an op's literal-holding inputs ARE, declared once.
//
// A node has one map, `inputs`: every port holds a literal or one wire (`./types.ts`). The data ports an
// op reads an upstream from are listed in `OpDef.inputs`; the ports that hold a literal by default (a
// distance, a colour, a mode) are the ones this file declares, in `OpDef.inputSpec`.
//
// ## The gap this closes
//
// An `OpDef` declared its data ports precisely — ids, names, types — and could describe its literal
// inputs only as a factory of runtime values:
//
//     defaultInputs: () => ({ x: 0, y: 0, w: 200, h: 120, fill: "#d4d4d8" })
//
// A default is a value, not a type. `evaluate` read them back through coercion helpers
// (`num(p, "x", 0)`), so the shape existed nowhere: not in the type system, not as data, only as an
// implicit agreement between a factory and a reader that no tool could check.
//
// That cost five consumers at once, which is why declaring it is worth more than it looks:
//
//   | consumer        | without a spec                                            |
//   | --------------- | --------------------------------------------------------- |
//   | an SDK          | impossible — nothing to generate a signature from          |
//   | the node editor | infers a widget from the input's runtime VALUE; a string becomes a free-text box even when it is one of four |
//   | agent tools     | hand-written per op                                        |
//   | validation      | `evaluate` coerces and hopes                               |
//   | `pnpm workbench:check`    | cannot see a typo'd input name at all                      |
//
// ## It covers two fields rather than joining them
//
// `defaultInputs` is derivable ({@link defaultsOf}) and `inputOptions` is a partial patch for exactly
// this — the enum case. Ops without a spec still use them; both are redundant the moment
// {@link OpDef.inputSpec} is present. A spec is the ONE declaration; a second place that also says what
// an input is would be the thing this replaces.
//
// ## Types come from the spec with NO code generation
//
// {@link InputsOf} maps a spec to its value type at the type level, so an op's authored inputs are
// checked by the compiler against the same object the engine reads. There is no generated file to
// regenerate, review, or find stale — which matters more than the convenience: a generated SDK that
// drifts from its engine is worse than none, because it lies with authority.

/** What KIND of value an input holds. Open on purpose — a domain may need one this list lacks. */
export type InputType =
  | "number"
  | "integer"
  | "string"
  | "boolean"
  | "color"
  | "enum"
  | "vec2"
  | "vec3"
  | "asset"
  | "json";

/**
 * The physical DIMENSION a numeric input carries, when it has one.
 *
 * Data rather than a type, deliberately. Units are numbers on an SI base (`@commandagi/units`), so a
 * length and a mass are both `number` and no type system here can separate them. Naming the dimension
 * on the DECLARATION recovers what is recoverable: an editor labels the field, a formatter renders
 * 1200 as "1.2 m", documentation states what is expected, and a linter can flag an input that is
 * plainly out of range. It is honest about being metadata and never claims to be enforcement.
 */
export type Dimension =
  | "length"
  | "angle"
  | "mass"
  | "time"
  | "force"
  | "pressure"
  | "energy"
  | "power"
  | "frequency"
  | "temperature"
  | "ratio";

/** ONE input's declaration. */
export interface InputDef<T = unknown> {
  type: InputType;
  /**
   * The value a fresh node gets (unless {@link absent}). REQUIRED — an op with an input that has neither a
   * default nor a stated absence has a hole its `evaluate` must guess at, which is the coercion-and-hope
   * this replaces.
   */
  default: T;
  /** Human label for an editor field. Falls back to the input's key. */
  label?: string;
  /** One line on what the input means, for tooltips and generated documentation. */
  doc?: string;
  /** Numeric bounds + granularity, for sliders and for range checks. */
  min?: number;
  max?: number;
  step?: number;
  /** The permitted values for an `enum` input — what `OpDef.inputOptions` says for an op with no spec. */
  options?: readonly { readonly value: string; readonly label: string }[];
  /** What this number MEASURES. See {@link Dimension}. */
  dimension?: Dimension;
  /** May be omitted or explicitly `undefined` at author time (distinct from having a default). */
  optional?: boolean;
  /**
   * A FRESH NODE DOES NOT HOLD THIS INPUT: the key is absent from its `inputs` map, not present with a
   * "none" value. An op reads an absent input as none — no stroke, no fill, a placement not yet chosen
   * — which a value cannot say (`""` is a paint, `0` is a length). {@link defaultsOf} leaves it out, so
   * an authored document does not carry it either; `default` is what an editor offers the moment a
   * person gives the input a value.
   */
  absent?: boolean;
}

/** An op's whole input surface: every setting it reads, keyed by name. */
export type InputSpec = Record<string, InputDef>;

// ─── Type-level projection ────────────────────────────────────────────────────

type ValueOfDef<D> = D extends { type: "enum"; options: readonly { value: infer V }[] }
  ? V
  : D extends { type: "number" | "integer" }
    ? number
    : D extends { type: "string" | "color" | "asset" }
      ? string
      : D extends { type: "boolean" }
        ? boolean
        : D extends { type: "vec2" }
          ? readonly [number, number]
          : D extends { type: "vec3" }
            ? readonly [number, number, number]
            : unknown;

/** The value type of a spec — what a node's inputs look like after defaults. An input declared
 *  {@link InputDef.absent} is optional: a fresh node has no value for it. */
export type InputsOf<S extends InputSpec> = {
  [K in keyof S as S[K] extends { readonly absent: true } ? never : K]: ValueOfDef<S[K]>;
} & {
  [K in keyof S as S[K] extends { readonly absent: true } ? K : never]?: ValueOfDef<S[K]>;
};

/**
 * What an AUTHOR may pass: every input optional, because every one has a default.
 *
 * This is the type an SDK function takes, and it is why declaring the spec is what makes an SDK
 * possible at all — `rect({ w: 200 })` checks `w` against the spec, and rejects `wdith`.
 */
export type AuthoredInputs<S extends InputSpec> = Partial<InputsOf<S>>;

// ─── Runtime ──────────────────────────────────────────────────────────────────

/** A fresh inputs object from a spec — the replacement for a hand-written `defaultInputs`. An input
 *  declared {@link InputDef.absent} is not in it. */
export function defaultsOf<S extends InputSpec>(spec: S): InputsOf<S> {
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(spec)) if (!def.absent) out[key] = def.default;
  return out as InputsOf<S>;
}

/** One thing wrong with an authored inputs object. */
export interface InputIssue {
  input: string;
  message: string;
}

/**
 * Check authored inputs against a spec. Returns every issue, not the first.
 *
 * An UNKNOWN input is an issue, and that is the point rather than pedantry: a typo'd key silently did
 * nothing before — `evaluate` read the name it expected, found nothing, and used its fallback — so a
 * misspelled setting looked like a setting that did not work. Naming it is the difference between a
 * bug in the caller's code and a bug in ours.
 */
export function validateInputs(spec: InputSpec, inputs: Record<string, unknown>): InputIssue[] {
  const issues: InputIssue[] = [];
  for (const key of Object.keys(inputs)) {
    if (!(key in spec)) {
      issues.push({ input: key, message: `unknown input "${key}"` });
    }
  }
  for (const [key, def] of Object.entries(spec)) {
    const v = inputs[key];
    if (v === undefined) {
      if (!def.optional && !(key in inputs)) continue; // absent is fine — the default applies
      if (def.optional) continue;
    }
    if (v === undefined) continue;
    switch (def.type) {
      case "number":
      case "integer":
        if (typeof v !== "number" || Number.isNaN(v)) {
          issues.push({ input: key, message: `expected a number, got ${describe(v)}` });
          break;
        }
        if (def.type === "integer" && !Number.isInteger(v))
          issues.push({ input: key, message: `expected an integer, got ${v}` });
        if (def.min !== undefined && v < def.min)
          issues.push({ input: key, message: `${v} is below the minimum ${def.min}` });
        if (def.max !== undefined && v > def.max)
          issues.push({ input: key, message: `${v} is above the maximum ${def.max}` });
        break;
      case "string":
      case "color":
      case "asset":
        if (typeof v !== "string")
          issues.push({ input: key, message: `expected a string, got ${describe(v)}` });
        break;
      case "boolean":
        if (typeof v !== "boolean")
          issues.push({ input: key, message: `expected a boolean, got ${describe(v)}` });
        break;
      case "enum": {
        const allowed = def.options?.map((o) => o.value) ?? [];
        if (typeof v !== "string" || !allowed.includes(v))
          issues.push({
            input: key,
            message: `expected one of ${allowed.map((a) => JSON.stringify(a)).join(", ")}, got ${describe(v)}`,
          });
        break;
      }
      case "vec2":
      case "vec3": {
        const n = def.type === "vec2" ? 2 : 3;
        if (!Array.isArray(v) || v.length !== n || v.some((x) => typeof x !== "number"))
          issues.push({ input: key, message: `expected ${n} numbers, got ${describe(v)}` });
        break;
      }
      case "json":
        break; // by construction, anything serializable
    }
  }
  return issues;
}

function describe(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return `an array of ${v.length}`;
  return typeof v;
}

/**
 * Authored inputs merged over the spec's defaults, THROWING on any issue.
 *
 * Throwing rather than coercing is the whole change in posture. The old path read each input through a
 * coercion helper with a fallback, so a wrong value and a missing one produced the same result — and
 * the node rendered something plausible instead of saying what was wrong.
 */
export function resolveInputs<S extends InputSpec>(
  spec: S,
  inputs: AuthoredInputs<S> = {},
): InputsOf<S> {
  const issues = validateInputs(spec, inputs as Record<string, unknown>);
  if (issues.length)
    throw new Error(issues.map((i) => `${i.input}: ${i.message}`).join("; "));
  return { ...defaultsOf(spec), ...stripUndefined(inputs) } as InputsOf<S>;
}

function stripUndefined(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}
