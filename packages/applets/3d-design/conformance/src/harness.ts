// How a fixture runs against one kernel, and how its outcome is decided.
//
//   pass         every check held
//   fail         a check of a number or a property did not hold
//   refuse       the kernel refused something the fixture needs (its code is recorded)
//   lie          the kernel reported success with a broken result: an invalid or self-intersecting boundary, a
//                volume its own triangles do not enclose, an empty body, or an input changed by a refused operation.
//                Counted apart.
//   unsupported  the kernel has no such operation
//   crash, hang  the process died, or the fixture outran its time (decided by the runner)
import { createHash } from "node:crypto";
import {
  type Body,
  type Geometry,
  type History,
  type Measure,
  type Op,
  type Refusal,
  type Selector,
  isRefusal,
  supportKey,
} from "../../src/ui/model/geometry";
import { checkMesh, volumeAgrees } from "./check";

export type Status = "pass" | "fail" | "refuse" | "lie" | "unsupported" | "crash" | "hang";

export type Family =
  | "validity"
  | "analytic"
  | "boolean-identities"
  | "atomicity"
  | "refusal-honesty"
  | "determinism"
  | "seam-invariance"
  | "rigid-motion"
  | "order"
  | "differential"
  /** What a file states survives the engine's reading and writing of it (STEP's PMI on its faces). */
  | "interchange";

export interface Fixture {
  id: string;
  title: string;
  families: Family[];
  /** Where the expected answer comes from (a closed form, an upstream issue, a measurement). */
  reference: string;
  /** Milliseconds before the runner calls it a hang. */
  timeoutMs?: number;
  /** Variants run only by the full suite (`--sweeps full`), e.g. every theta of a seam sweep. */
  run(ctx: Ctx, opts: { full: boolean }): void;
}

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
  lie?: boolean;
}

export interface Outcome {
  fixture: string;
  engine: string;
  status: Status;
  refusal?: { code: string; message: string; op: string };
  checks: Check[];
  /** Numbers worth comparing across kernels and runs (volumes, counts, curvatures). */
  values: Record<string, number | string | null>;
  /** One hash of everything recorded with `sig`: equal across runs exactly when the results are the same. */
  digest: string;
  ms: number;
}

/** Thrown to stop a fixture at a refusal it did not expect. `what` is the operation's support key, or `step:export` … */
export class Refused extends Error {
  readonly what: string;
  constructor(
    readonly refusal: Refusal,
    op: Op | string,
  ) {
    const what = typeof op === "string" ? op : supportKey(op);
    super(`${what} refused: ${refusal.code}: ${refusal.message}`);
    this.what = what;
  }
}

const rel = (a: number, b: number) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b), 1e-300);

/** The signature of a body for determinism: volume to 1e-9 relative, and its topology counts. */
export function signature(m: Measure): string {
  const v = m.volume === null ? "null" : m.volume.toPrecision(10);
  return `${v}|${m.solids}|${m.faces}|${m.edges}|${m.vertices}`;
}

export class Ctx {
  readonly checks: Check[] = [];
  readonly values: Record<string, number | string | null> = {};
  private readonly sigs: string[] = [];

  constructor(readonly g: Geometry) {}

  /** Runs one operation; a refusal stops the fixture (status refuse), a success is checked for honesty. */
  op(o: Op, inputs: Record<string, Body> = {}): Body {
    const a = this.try(o, inputs);
    if (isRefusal(a)) throw new Refused(a, o);
    return a;
  }

  /** Runs one operation and returns its body or its refusal, for fixtures that expect either. */
  try(o: Op, inputs: Record<string, Body> = {}): Body | Refusal {
    const before = Object.fromEntries(Object.entries(inputs).map(([k, b]) => [k, signature(this.g.measure(b))]));
    const a = this.g.run(o, inputs);
    if (isRefusal(a)) {
      // Atomicity: a refused operation leaves its inputs as they were.
      for (const [k, b] of Object.entries(inputs)) {
        const after = signature(this.g.measure(b));
        if (after !== before[k]) this.lie(`input ${k} unchanged after the refused ${o.op}`, `${before[k]} → ${after}`);
      }
      return a;
    }
    this.honest(a.body, o.op);
    return a.body;
  }

  /** Runs one operation with the history of its faces; an engine that keeps none refuses (status unsupported). */
  withHistory(o: Op, inputs: Record<string, Body> = {}): { body: Body; history: History } {
    const a = this.g.runWithHistory(o, inputs);
    if (isRefusal(a)) throw new Refused(a, `history:${supportKey(o)}`);
    this.honest(a.body, o.op);
    return a;
  }

  /** The bodies written as STEP and read back, each read body checked like any result. */
  stepRoundTrip(bodies: Body[]): Body[] {
    const text = this.g.exportStep(bodies);
    if (isRefusal(text)) throw new Refused(text, "step:export");
    const back = this.g.importStep(text);
    if (isRefusal(back)) throw new Refused(back, "step:import");
    for (const b of back) this.honest(b, "step:import");
    return back;
  }

  /** Success must mean a solid: the independent check, and the kernel's volume against its own boundary. */
  honest(b: Body, what: string): void {
    const m = this.g.measure(b);
    if (m.volume === null || !(m.volume > 0)) {
      this.lie(`${what} gave a body with a volume`, `volume ${m.volume}`);
      return;
    }
    const size = m.bounds ? Math.hypot(...m.bounds.max.map((x, i) => x - m.bounds!.min[i])) : 1;
    const deflection = Math.max(size * 1e-3, 1e-9);
    const where = this.scope ? `${this.scope}: ` : "";
    const own = this.g.kernelValid(b);
    let verdict;
    try {
      verdict = checkMesh(this.g.tessellate(b, deflection, 0.1), { deflection });
    } catch (e) {
      this.lie(`${where}${what} gave a body that can be tessellated`, String(e).slice(0, 160));
      return;
    }
    if (verdict.nonManifoldEdges) this.values[`${where}${what}: non-manifold edges`] = verdict.nonManifoldEdges;
    if (!verdict.valid)
      this.lie(`${where}${what} gave a closed, manifold, oriented boundary`, `${verdict.problems.join("; ")} (the kernel's own check: ${own ? "valid" : "invalid"})`);
    else {
      const agree = volumeAgrees(m.volume, verdict, deflection);
      if (!agree.ok)
        this.lie(`${where}${what}: the kernel's volume agrees with its boundary`, `kernel ${m.volume}, triangles ${verdict.meshVolume} (bound ${agree.bound.toPrecision(3)})`);
      // The kernel's own checker rejects what the kernel just reported as a success.
      if (!own) this.lie(`${where}${what} passes the kernel's own validity check`, "the independent check passed; the kernel's own did not");
    }
  }

  /** Names the case in progress (e.g. a seam angle), so a lie says where it happened. */
  scope = "";

  measure(b: Body): Measure {
    return this.g.measure(b);
  }

  count(b: Body, kind: "edges" | "faces", sel: Selector): number {
    const n = this.g.count(b, kind, sel);
    if (isRefusal(n)) return 0;
    return n;
  }

  check(name: string, ok: boolean, detail?: string): boolean {
    this.checks.push({ name, ok, ...(detail !== undefined ? { detail } : {}) });
    return ok;
  }

  lie(name: string, detail: string): void {
    this.checks.push({ name, ok: false, detail, lie: true });
  }

  /** Records a number (also into the digest) and returns it. */
  value(key: string, v: number | string | null, sig = true): typeof v {
    this.values[key] = v;
    if (sig) this.sigs.push(`${key}=${typeof v === "number" ? v.toPrecision(10) : v}`);
    return v;
  }

  /** Records a body's measure under `key` (volume and counts) and returns it. */
  record(key: string, b: Body): Measure {
    const m = this.g.measure(b);
    this.values[`${key}.volume`] = m.volume;
    this.values[`${key}.faces`] = m.faces;
    this.values[`${key}.edges`] = m.edges;
    this.values[`${key}.vertices`] = m.vertices;
    this.sigs.push(`${key}=${signature(m)}`);
    return m;
  }

  /** |actual − expected| ≤ tolRel·|expected| (and absolute 1e-9). */
  near(name: string, actual: number | null, expected: number, tolRel: number): boolean {
    if (actual === null) return this.check(name, false, `no value (expected ${expected})`);
    const ok = Math.abs(actual - expected) <= tolRel * Math.abs(expected) + 1e-9;
    return this.check(name, ok, `${actual} vs ${expected} (rel ${rel(actual, expected).toExponential(2)}, allowed ${tolRel})`);
  }

  digest(): string {
    return createHash("sha256").update(this.sigs.join("\n")).digest("hex").slice(0, 16);
  }
}

export function runFixture(g: Geometry, f: Fixture, opts: { full: boolean }): Outcome {
  const ctx = new Ctx(g);
  const t0 = performance.now();
  let refusal: Outcome["refusal"];
  try {
    f.run(ctx, opts);
  } catch (e) {
    if (e instanceof Refused) {
      refusal = { code: e.refusal.code, message: e.refusal.message.slice(0, 200), op: e.what };
      ctx.value("refused", `${refusal.op}:${refusal.code}`);
    } else {
      ctx.check("the fixture ran", false, (e instanceof Error ? e.stack ?? e.message : String(e)).slice(0, 400));
    }
  }
  const ms = Math.round(performance.now() - t0);
  const lie = ctx.checks.some((c) => !c.ok && c.lie);
  const failed = ctx.checks.some((c) => !c.ok);
  const status: Status = lie
    ? "lie"
    : refusal?.code === "not_supported"
      ? "unsupported"
      : refusal
        ? "refuse"
        : failed
          ? "fail"
          : "pass";
  return { fixture: f.id, engine: g.engine, status, refusal, checks: ctx.checks, values: ctx.values, digest: ctx.digest(), ms };
}
