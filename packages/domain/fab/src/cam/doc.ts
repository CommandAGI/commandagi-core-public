/**
 * A MACHINING SETUP (`<name>.cam.tsx`), which is a solid plus the ordered list of cuts taken out of it.
 *
 * The slicing setup next door is one question with one answer: this mesh, this profile, these numbers, one
 * program. A milled part is not that shape and never was. A real part is faced flat, then roughed, then
 * its pockets are cut, then its edges are broken, and only then is its outline cut free — different
 * tools, different depths, different feeds, in an order that is not the caller's to get wrong. So the
 * document that describes it is an ORDERED LIST of operations, and the list is the difference between
 * this workspace and the slicing one.
 *
 * ## Why the G-code is not stored in here
 *
 * The same reason a slicing setup does not store its toolpath and a nest does not store its layout: a
 * stored program is a copy that goes stale the moment a number above it changes, and a stale toolpath
 * does not look stale. It renders perfectly, quotes a plausible cutting time, and cuts the part you had
 * before you changed the stepdown. So `/fab/cam` writes a REAL `.gcode` into your files — one a machine
 * can be handed, the toolpath viewer can open, and a person can send to somebody else — and this
 * document keeps only the inputs that produced it.
 *
 * ## Two file references, for the two different things the platform needs
 *
 * `source` is **the solid the CAM engine receives**. `POST /fab/cam` takes raw STEP bytes, so this is a
 * `.step`/`.stp` and nothing else. `design` is **the 3D document (`.3d.tsx`) that STEP was exported from**, and it is
 * there because `POST /fab/job` records a run OVER A DESIGN and `deployments/platform/cloudflare/api-worker/src/data/fab-run.ts` will only
 * pin a `.3d.tsx`. Collapsing them breaks one half or the other — exactly as
 * `packages/applets/printers/src/doc.ts` sets out — and `design` is allowed to be null with the consequence
 * said out loud in the workspace rather than discovered in a job response.
 *
 * ## The facts that live on the DOCUMENT and not on an operation
 *
 * Three of them, and the test each time was *does this change when the operation changes?*
 *
 *   - **the stock's material** — one billet is one alloy. It is what `evaluateCut` needs, and putting it
 *     on each operation would let a document claim to be milling aluminium and steel in one setup.
 *   - **the machine** — its post-processor, its top spindle speed, its fastest feed, its spindle power.
 *     A machine does not change between operations, and its ceilings are what make a recommendation one
 *     this shop can actually run rather than one out of a handbook.
 *   - **the part's XY footprint** — see {@link CamPart}. Both the tab planner and the adaptive engine
 *     need an outline, and it is one outline.
 *
 * Everything that genuinely differs per cut — the cutter, its flutes, the feed, the plunge, the rpm, the
 * stepdown, the stepover, the clearance, the peck — lives on the operation, because it does.
 */
import type { CamParams } from "./cam-params";
import type { TabSpec } from "./tabs";

/** A Drive file this setup points at. The id is the address; the name is what a person recognises. */
export interface CamDocRef {
  fileId: string;
  name: string;
}

/** The unit a job goes to: a unit of a world (`<world address>#<uid>`, the unit key: docs/addresses.md) and the channel that takes its program. A
 *  device is a device — what makes it the target is a channel that runs G-code, not what kind of machine it
 *  is (docs/devices.md). */
export interface CamDocTarget {
  unit: string;
  channel: string;
  name: string;
}

/**
 * THE NINE OPERATIONS `/fab/cam` KNOWS, each with the profile ids the service will accept for it.
 *
 * The ids are the WIRE's — `deployments/workloads/functions/cam-eval/profiles.py` holds the same list on the far side and
 * `deployments/platform/cloudflare/api-worker/src/cam-params.ts` refuses anything else — so nothing here is a friendly renaming. Every id
 * is free of `.`, which is load-bearing rather than lucky: a catalog key path is dot-separated, so an id
 * with a dot in it can never be reached by a template pattern (see the `fdm_pla_0.20_draft` case in
 * `docs/records/findings/2026-08-20-an-editor-surface-costs-fourteen-places-not-eleven.md`). These can be
 * catalog keys directly, and are.
 */
export const CAM_OPS = [
  { id: "drill", profiles: ["drill_std", "drill_peck"] },
  { id: "mill_face", profiles: ["face_alu", "face_wood"] },
  { id: "mill_pocket", profiles: ["pocket_alu", "pocket_wood"] },
  { id: "mill_helix", profiles: ["helix_alu", "helix_wood"] },
  { id: "mill_adaptive", profiles: ["adaptive_alu", "adaptive_wood"] },
  { id: "engrave", profiles: ["engrave_wood", "engrave_alu"] },
  { id: "chamfer", profiles: ["chamfer_alu", "chamfer_wood"] },
  { id: "mill_contour", profiles: ["contour_alu", "contour_wood"] },
  { id: "laser", profiles: ["laser_3mm_ply", "laser_1mm_acrylic"] },
] as const;

export type CamOpId = (typeof CAM_OPS)[number]["id"];

/** The profile ids the service accepts for one operation. Empty for an id from a saved document that
 *  this build does not know — which is reported, never silently replaced. */
export function profilesFor(op: string): readonly string[] {
  return CAM_OPS.find((o) => o.id === op)?.profiles ?? [];
}

/** The profile a freshly added operation starts on: the first one the service lists for it. */
export function defaultProfileFor(op: CamOpId): string {
  return profilesFor(op)[0]!;
}

export function isCamOpId(id: string): id is CamOpId {
  return CAM_OPS.some((o) => o.id === id);
}

/**
 * THE ORDER OPERATIONS MUST RUN IN, and — exactly like `OPERATION_ORDER` in
 * `@commandagi/app-lasers/materials` — it is not a preference.
 *
 * Two claims, and only two, because those are the two that are structural rather than a house style:
 *
 *   1. **Facing comes first.** A facing pass MAKES the top surface. Every depth stated by every
 *      operation after it — a pocket floor, a chamfer, a stepdown — is measured down from that surface,
 *      so a facing pass taken later moves the datum out from under numbers that were already cut.
 *   2. **The contour comes last, because it frees the part.** The moment the profile closes, the part is
 *      loose in a pocket its own size with a cutter still turning in the slot. Anything done to it
 *      afterwards lands somewhere else, and on a finished face that is the whole part wasted. This is
 *      the mill's version of the laser's rule and the reason {@link TabSpec} exists at all: tabs are what
 *      make "last" survivable rather than merely correct.
 *
 * Everything between them is roughing before finishing, which is genuinely conventional and genuinely
 * what a shop does, and is offered as a SORT rather than enforced — the person building the list knows
 * which pocket has to be open before which bore, and this file does not.
 *
 * `laser` sits at the end and the ordering above says nothing about it: it is a different machine's
 * operation that happens to share the route, and ranking it last only means it never displaces a
 * milling step when the list is sorted.
 */
export const CAM_OP_ORDER: readonly CamOpId[] = [
  "mill_face",
  "mill_adaptive",
  "mill_pocket",
  "mill_helix",
  "drill",
  "engrave",
  "chamfer",
  "mill_contour",
  "laser",
];

/** One operation in the program. */
export interface CamOperation {
  /** Stable within the document — the React key, what a reorder names, and what a test asserts on. */
  id: string;
  op: CamOpId;
  /** A validated machine bundle on the service. Overrides in {@link params} sit on top of it. */
  profile: string;
  /** A disabled operation stays in the list and is not sent. Deleting it to skip it once loses the
   *  numbers somebody tuned, which is the same mistake as not having the document. */
  enabled: boolean;
  /** Overrides. An absent field means "whatever the profile says" — see `./cam-params`. */
  params: CamParams;
  /**
   * Holding tabs. Meaningful on a contour and null everywhere else, because a tab is a span of stock
   * left UNCUT on a profile that would otherwise go all the way through — there is nothing for one to
   * hold on a pocket or a drilled hole.
   */
  tabs: TabSpec | null;
  /** The region a pocket clears, when stated (the local engine's input; `./local`). Null: the CAM service
   *  works from the solid. */
  region: CamRegion | null;
}

/** What the stock is. One billet, one alloy — see the header on why this is not per-operation.
 *
 * THE WORK FRAME, which the programs, the twin and the fixtures share: X/Y from the stock's lower-left corner,
 * Z0 at the stock's top face, so the stock fills [0, xMm] × [0, yMm] × [-thicknessMm, 0] and sits on the
 * workplate at Z = -thicknessMm. */
export interface CamStock {
  /** A {@link STOCK_MATERIALS} id, which is what makes a feeds recommendation possible at all. */
  materialId: string;
  /** Stock thickness, mm. Null is a real state: it is not needed to cut, only to say how much stock is
   *  left under a tab, and inventing it would make that number confident and wrong. */
  thicknessMm: number | null;
  /** The block's size in X and Y, mm. Null until stated: the twin then draws no stock, only the part. */
  xMm: number | null;
  yMm: number | null;
}

/** Something that holds the stock on the workplate — a clamp, a vise jaw, a strap — as the box it occupies,
 *  in the work frame (`zMm` its top; it stands on the workplate). The twin draws it; a toolpath that enters
 *  one is shown there, not refused (the controller's own soft limits are what refuse). */
export interface CamFixture {
  name: string;
  xMm: number;
  yMm: number;
  wMm: number;
  dMm: number;
  /** Top of the fixture, work Z. */
  zMm: number;
}

/** A 2D region stated on an operation — what the LOCAL engine clears (`./local`). Never derived from the
 *  solid: "the model's shadow" is the quiet-wrong `./job` refuses. */
export interface CamRegion {
  boundary: [number, number][];
  islands?: [number, number][][];
  /** Depth below the stock top, mm. Absent: through the stock. */
  depthMm?: number;
}

/** A machine's ceilings: what it can spin, how fast it can move, how hard it can cut, and how far each axis
 *  reaches. Null: not stated. */
export interface CamMachineLimits {
  maxSpindleRpm: number | null;
  maxFeedMmPerMin: number | null;
  spindlePowerKw: number | null;
  /** [x, y, z], mm: all three or none, as `process.mill.travel_mm` is written and `millChecks` reads it. */
  travelMm: CamTravel | null;
}

export type CamTravel = readonly [number, number, number];

/** The machine, and only the facts that change what a recommendation says or what dialect comes out. */
export interface CamMachine extends CamMachineLimits {
  /** A `CAM_POSTS` id — the CONTROLLER this program is written for. Never a deployment constant. */
  post: string;
}

function isTravel(v: unknown): v is CamTravel {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n) && n > 0);
}

/**
 * THE MACHINE A SETUP RUNS ON, read from the device definition of the unit it names (`runsOn`): the definition's
 * `process.mill` holds the ceilings some other surface would otherwise ask a person to type.
 *
 * This is the one place the shop's spindle rating is written. The rating belongs to the product
 * (`global/devices/<product>/definition.tsx`; `docs/formats.md` § process limits), so a 180 W spindle declared
 * once bounds every setup aimed at any unit that places that product — instead of each setup carrying a number
 * somebody typed and nobody can trace. Only the limits the definition states are read; a limit it leaves out stays
 * null, and the feeds engine says so rather than clamping to a number nobody wrote.
 *
 * Throws when the definition declares no mill process: a machine whose limits nobody wrote is not one to guess.
 */
export function camMachineOf(definition: { name?: unknown; process?: unknown }, ref = "the device"): CamMachineLimits {
  const mill = (definition.process as { mill?: Record<string, unknown> } | undefined)?.mill;
  if (!mill || typeof mill !== "object") throw new Error(`${ref} declares no mill process (process.mill in its definition)`);
  const positive = (key: string): number | null => {
    const v = mill[key];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
  };
  const watts = positive("spindle_power_w");
  const travel = mill.travel_mm;
  return {
    maxSpindleRpm: positive("max_spindle_rpm"),
    maxFeedMmPerMin: positive("max_feed_mm_per_min"),
    // The definition states the spindle's rating in watts, as a product's rating is written; the feeds engine works in
    // kW. One conversion, here.
    spindlePowerKw: watts === null ? null : Math.round(watts) / 1000,
    travelMm: isTravel(travel) ? travel : null,
  };
}

/**
 * The machine a setup is judged against: every ceiling its document states, and the definition's where the document
 * states none. A stated number is never replaced — the same rule the machine group follows, where a field left empty
 * means "whatever the machine is" and a filled one means somebody measured this one.
 */
export function machineFor(stated: CamMachine, from: CamMachineLimits | null): CamMachine {
  return {
    post: stated.post,
    maxSpindleRpm: stated.maxSpindleRpm ?? from?.maxSpindleRpm ?? null,
    maxFeedMmPerMin: stated.maxFeedMmPerMin ?? from?.maxFeedMmPerMin ?? null,
    spindlePowerKw: stated.spindlePowerKw ?? from?.spindlePowerKw ?? null,
    travelMm: stated.travelMm ?? from?.travelMm ?? null,
  };
}

/**
 * THE PART'S FOOTPRINT IN XY, stated rather than parsed.
 *
 * Both the tab planner and the adaptive engine take an OUTLINE, and this workspace does not have one:
 * the STEP is opaque bytes on their way to a Lambda, and reading a b-rep in the browser is a 63 MB
 * dependency this surface has no other use for
 * (`docs/records/decisions/2026-08-18-occt-leaves-the-browser-planegcs-stays.md`).
 *
 * So the footprint is a rectangle somebody types, and what that buys is exact for the numbers that
 * matter and approximate for one that does not. The perimeter, the uncut length, the fraction of the
 * outline still holding the part, the refusal of a tab too short to hold and the refusal of one too tall
 * to snap are all computed from real dimensions. Where the tabs SIT on a part that is not a rectangle is
 * the part that does not transfer, and the workspace says so where it shows them rather than implying a
 * placement it cannot know.
 *
 * Null is the honest starting state, and the panels that need it say what to type rather than defaulting
 * to a size nobody chose.
 */
export interface CamPart {
  footprintXMm: number;
  footprintYMm: number;
  /** Where the footprint's lower-left corner sits in the work frame, mm (0, 0: the stock's corner). */
  atXMm: number;
  atYMm: number;
}

export interface CamDoc {
  /** The `.step` the CAM engine is given. */
  source: CamDocRef | null;
  /** The 3D document (`.3d.tsx`) it was exported from — what makes a job a recorded run. Null is a real, stated state. */
  design: CamDocRef | null;
  stock: CamStock;
  part: CamPart | null;
  machine: CamMachine;
  /** What holds the stock on the workplate. */
  fixtures: CamFixture[];
  /** The program, in the order it runs. See {@link CAM_OP_ORDER}. */
  operations: CamOperation[];
  /** The machine this setup last aimed at. Remembered, never auto-selected on open. */
  runsOn: CamDocTarget | null;
}

/** What a job that names no post-processor would get from the service. Stated in a fresh document
 *  because the controller is a first-class choice and a document that named none would be a program
 *  whose dialect nobody decided. */
export const DEFAULT_POST = "grbl";
/** The material a fresh setup starts on. Aluminium: the case where feeds and speeds actually bite. */
export const DEFAULT_STOCK_MATERIAL = "aluminium";

export function emptyCamDoc(): CamDoc {
  return {
    source: null,
    design: null,
    stock: { materialId: DEFAULT_STOCK_MATERIAL, thicknessMm: null, xMm: null, yMm: null },
    part: null,
    machine: {
      post: DEFAULT_POST,
      maxSpindleRpm: null,
      maxFeedMmPerMin: null,
      spindlePowerKw: null,
      travelMm: null,
    },
    // EMPTY, and the workspace says so rather than seeding a plausible face-pocket-contour program: a
    // list somebody did not write is a list they will edit instead of read, and the ordering rule this
    // document exists to protect is one you learn by building the list.
    fixtures: [],
    operations: [],
    runsOn: null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The operations list — pure, so the model is testable without a browser in it.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The next operation id: `op-<n>` where n is one past the highest already in use.
 *
 * DETERMINISTIC, not random. A random id would make every list operation untestable except by
 * inspecting its own output, which is the shape of test this repo's engineering lessons call out —
 * "a test written from current output locks the bug in". Max-plus-one also survives a delete: removing
 * `op-2` never lets a later add re-mint that id and collide with an undo.
 */
export function nextOperationId(operations: readonly CamOperation[]): string {
  let max = 0;
  for (const o of operations) {
    const m = /^op-(\d+)$/.exec(o.id);
    if (m) max = Math.max(max, parseInt(m[1]!, 10));
  }
  return `op-${max + 1}`;
}

/** Append an operation on its default profile with NO overrides — the profile's own numbers, which is
 *  what "I have not touched this" has to mean for the same reason it does in a slicing setup. */
export function addOperation(doc: CamDoc, op: CamOpId): CamDoc {
  return {
    ...doc,
    operations: [
      ...doc.operations,
      {
        id: nextOperationId(doc.operations),
        op,
        profile: defaultProfileFor(op),
        enabled: true,
        params: {},
        tabs: null,
        region: null,
      },
    ],
  };
}

export function removeOperation(doc: CamDoc, id: string): CamDoc {
  return { ...doc, operations: doc.operations.filter((o) => o.id !== id) };
}

export function updateOperation(
  doc: CamDoc,
  id: string,
  patch: Partial<Omit<CamOperation, "id">>,
): CamDoc {
  return {
    ...doc,
    operations: doc.operations.map((o) => (o.id === id ? { ...o, ...patch } : o)),
  };
}

/**
 * Move one operation by `delta` places. A move off either end is a NO-OP rather than a clamp that
 * silently reports success — the list is the program's order, and a reorder that did nothing must look
 * like it did nothing.
 */
export function moveOperation(doc: CamDoc, id: string, delta: number): CamDoc {
  const from = doc.operations.findIndex((o) => o.id === id);
  if (from < 0) return doc;
  const to = from + delta;
  if (to < 0 || to >= doc.operations.length) return doc;
  const next = [...doc.operations];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return { ...doc, operations: next };
}

/**
 * Sort the list into {@link CAM_OP_ORDER}. STABLE within a rank, so three pockets keep the order
 * somebody put them in — that ordering is theirs and this function knows nothing about it.
 *
 * Offered, never applied automatically. See the header: two of the claims in that order are structural
 * and the rest is convention, and a document that silently rearranged itself on open would be editing
 * the program on the operator's behalf.
 */
export function sortToCuttingOrder(doc: CamDoc): CamDoc {
  const rank = (op: CamOpId) => {
    const i = CAM_OP_ORDER.indexOf(op);
    return i < 0 ? CAM_OP_ORDER.length : i;
  };
  const next = doc.operations.map((o, i) => ({ o, i }));
  next.sort((a, b) => rank(a.o.op) - rank(b.o.op) || a.i - b.i);
  return { ...doc, operations: next.map((x) => x.o) };
}

/** Something wrong with the ORDER of the list, attached to the operation it is about. */
export type OrderProblem =
  /** This runs after the contour that freed the part. The one that ruins a finished part. */
  | { id: string; code: "after-part-is-free"; contourId: string }
  /** A facing pass that is not first: it moves the datum every later depth was measured from. */
  | { id: string; code: "face-not-first" }
  /** A contour with no tabs. The part is thrown the moment the profile closes. */
  | { id: string; code: "contour-without-tabs" };

/**
 * Everything wrong with the order, over the ENABLED operations only — a disabled step is not in the
 * program, and reporting it would train people to ignore the report.
 *
 * Every problem, not the first: they are independent, and a person fixing one at a time would re-solve
 * the whole list for each fix.
 */
export function orderProblems(doc: CamDoc): OrderProblem[] {
  const live = doc.operations.filter((o) => o.enabled);
  const out: OrderProblem[] = [];
  const firstContour = live.find((o) => o.op === "mill_contour");
  for (let i = 0; i < live.length; i++) {
    const o = live[i]!;
    if (o.op === "mill_face" && i > 0) out.push({ id: o.id, code: "face-not-first" });
    if (o.op === "mill_contour" && !o.tabs) out.push({ id: o.id, code: "contour-without-tabs" });
    if (firstContour && o.id !== firstContour.id && i > live.indexOf(firstContour)) {
      out.push({ id: o.id, code: "after-part-is-free", contourId: firstContour.id });
    }
  }
  return out;
}

/** The problems attached to one operation, for rendering on its row. */
export function orderProblemsFor(problems: readonly OrderProblem[], id: string): OrderProblem[] {
  return problems.filter((p) => p.id === id);
}

// ─────────────────────────────────────────────────────────────────────────────
// Serialization
// ─────────────────────────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function readRef(v: unknown, what: string): CamDocRef | null {
  if (v === null || v === undefined) return null;
  if (!isRecord(v) || typeof v.fileId !== "string" || typeof v.name !== "string")
    throw new Error(`${what} must be {fileId, name} or null`);
  return { fileId: v.fileId, name: v.name };
}

/** A number that may legitimately be absent. A present-but-wrong value THROWS rather than becoming
 *  null: a machine limit that quietly vanished would be a recommendation computed against no ceiling. */
function readNullableNumber(v: unknown, what: string): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "number" || !Number.isFinite(v))
    throw new Error(`${what} must be a number or null`);
  return v;
}

/** Same rule: a travel that is present and wrong does not become "no travel", which would refuse nothing. */
function readTravel(v: unknown, what: string): CamTravel | null {
  if (v === null || v === undefined) return null;
  if (!isTravel(v)) throw new Error(`${what} must be three positive numbers [x, y, z] or null`);
  return v;
}

function readParams(v: unknown): CamParams {
  if (v === undefined || v === null) return {};
  if (!isRecord(v)) throw new Error("params must be an object");
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined || value === null) continue;
    // NaN survives to be REJECTED by validation rather than dropped, exactly as in a slicing setup: a field
    // that silently vanished would re-inherit the profile's value while the input still showed the
    // number you typed.
    if (typeof value !== "number") throw new Error(`params.${key} must be a number`);
    out[key] = value;
  }
  return out as CamParams;
}

function readTabs(v: unknown): TabSpec | null {
  if (v === null || v === undefined) return null;
  if (
    !isRecord(v) ||
    typeof v.count !== "number" ||
    typeof v.lengthMm !== "number" ||
    typeof v.heightMm !== "number"
  )
    throw new Error("tabs must be {count, lengthMm, heightMm} or null");
  return { count: v.count, lengthMm: v.lengthMm, heightMm: v.heightMm };
}

const isPoint = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length === 2 && p.every((n) => typeof n === "number" && Number.isFinite(n));

function readRing(v: unknown, what: string): [number, number][] {
  if (!Array.isArray(v) || v.length < 3 || !v.every(isPoint))
    throw new Error(`${what} must be a list of at least three [x, y] points`);
  return v.map(([x, y]) => [x, y]);
}

function readRegion(v: unknown, i: number): CamRegion | null {
  if (v === null || v === undefined) return null;
  if (!isRecord(v)) throw new Error(`operation ${i}: region must be {boundary, islands?, depthMm?} or null`);
  const out: CamRegion = { boundary: readRing(v.boundary, `operation ${i}: region.boundary`) };
  if (v.islands !== undefined) {
    if (!Array.isArray(v.islands)) throw new Error(`operation ${i}: region.islands must be a list`);
    out.islands = v.islands.map((r, k) => readRing(r, `operation ${i}: region.islands[${k}]`));
  }
  if (v.depthMm !== undefined) {
    if (typeof v.depthMm !== "number" || !(v.depthMm > 0))
      throw new Error(`operation ${i}: region.depthMm must be a positive number`);
    out.depthMm = v.depthMm;
  }
  return out;
}

function readFixture(v: unknown, i: number): CamFixture {
  if (
    !isRecord(v) ||
    typeof v.name !== "string" ||
    !["xMm", "yMm", "wMm", "dMm", "zMm"].every(
      (k) => typeof v[k] === "number" && Number.isFinite(v[k] as number),
    )
  )
    throw new Error(`fixture ${i} must be {name, xMm, yMm, wMm, dMm, zMm}`);
  return {
    name: v.name,
    xMm: v.xMm as number,
    yMm: v.yMm as number,
    wMm: v.wMm as number,
    dMm: v.dMm as number,
    zMm: v.zMm as number,
  };
}

function readOperation(v: unknown, i: number): CamOperation {
  if (!isRecord(v)) throw new Error(`operation ${i} is not an object`);
  if (typeof v.id !== "string" || !v.id) throw new Error(`operation ${i} has no id`);
  if (typeof v.op !== "string" || !isCamOpId(v.op))
    throw new Error(`operation ${i} names an unknown operation: ${String(v.op)}`);
  if (typeof v.profile !== "string" || !v.profile)
    throw new Error(`operation ${i} names no profile`);
  return {
    id: v.id,
    op: v.op,
    profile: v.profile,
    // Absent reads as ENABLED: every operation somebody wrote down is part of the program unless it was
    // explicitly switched off, and defaulting the other way would silently empty a saved list.
    enabled: v.enabled === undefined ? true : v.enabled === true,
    params: readParams(v.params),
    tabs: readTabs(v.tabs),
    region: readRegion(v.region, i),
  };
}

/**
 * Read a machining setup from its JSON (what a `.cam.tsx` declares, `@commandagi/document/code/documents`). THROWS on
 * anything it cannot read.
 *
 * Refusing is the whole point, and it is sharper here than for a slicing setup: this document is an
 * ORDERED LIST, so an editor that opened a damaged one as an empty one would let you edit that emptiness
 * and write it over the file — and the thing lost is the order, which is the part that keeps the part.
 * An empty file is a different case (a setup just made) and the caller starts from {@link emptyCamDoc}.
 */
export function parseCamDoc(text: string): CamDoc {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("this file is not valid JSON, so it is not a machining setup");
  }
  if (!isRecord(raw)) throw new Error("a machining setup is a JSON object");
  if (!Array.isArray(raw.operations))
    throw new Error("a machining setup must carry an operations list");

  const stock = isRecord(raw.stock) ? raw.stock : {};
  const machine = isRecord(raw.machine) ? raw.machine : {};

  let part: CamPart | null = null;
  if (raw.part !== null && raw.part !== undefined) {
    const p = raw.part;
    if (!isRecord(p) || typeof p.footprintXMm !== "number" || typeof p.footprintYMm !== "number")
      throw new Error("part must be {footprintXMm, footprintYMm, atXMm?, atYMm?} or null");
    part = {
      footprintXMm: p.footprintXMm,
      footprintYMm: p.footprintYMm,
      atXMm: readNullableNumber(p.atXMm, "part.atXMm") ?? 0,
      atYMm: readNullableNumber(p.atYMm, "part.atYMm") ?? 0,
    };
  }

  let runsOn: CamDocTarget | null = null;
  if (raw.runsOn !== null && raw.runsOn !== undefined) {
    const m = raw.runsOn;
    if (
      !isRecord(m) ||
      typeof m.unit !== "string" ||
      !/^[a-z]+:\/\/.+#[a-z0-9][a-z0-9-]*$/.test(m.unit) ||
      typeof m.channel !== "string" ||
      typeof m.name !== "string"
    )
      throw new Error("runsOn must be {unit: <world address>#<uid>, channel, name} or null");
    runsOn = { unit: m.unit, channel: m.channel, name: m.name };
  }

  if (raw.fixtures !== undefined && !Array.isArray(raw.fixtures))
    throw new Error("fixtures must be a list");

  return {
    source: readRef(raw.source, "source"),
    design: readRef(raw.design, "design"),
    stock: {
      materialId: typeof stock.materialId === "string" ? stock.materialId : DEFAULT_STOCK_MATERIAL,
      thicknessMm: readNullableNumber(stock.thicknessMm, "stock.thicknessMm"),
      xMm: readNullableNumber(stock.xMm, "stock.xMm"),
      yMm: readNullableNumber(stock.yMm, "stock.yMm"),
    },
    part,
    machine: {
      post: typeof machine.post === "string" && machine.post ? machine.post : DEFAULT_POST,
      maxSpindleRpm: readNullableNumber(machine.maxSpindleRpm, "machine.maxSpindleRpm"),
      maxFeedMmPerMin: readNullableNumber(machine.maxFeedMmPerMin, "machine.maxFeedMmPerMin"),
      spindlePowerKw: readNullableNumber(machine.spindlePowerKw, "machine.spindlePowerKw"),
      travelMm: readTravel(machine.travelMm, "machine.travelMm"),
    },
    fixtures: ((raw.fixtures ?? []) as unknown[]).map(readFixture),
    operations: raw.operations.map(readOperation),
    runsOn,
  };
}

/** `foo.cam.tsx` → `foo`, `foo.step` → `foo`: the stem an exported program's name is built from, and a design matched by. */
export function stemOf(fileName: string): string {
  const code = /\.(3d|cam|slice)\.[jt]sx$/i.exec(fileName);
  if (code && code.index > 0) return fileName.slice(0, code.index);
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
}

/** Whether a file name is a solid `/fab/cam` can take. STEP only, and stated as a positive list: the
 *  route reads raw STEP bytes, so a `.stl` offered in the picker is a failure this workspace invited. */
export function isCamSource(name: string): boolean {
  return /\.(step|stp)$/i.test(name);
}

/** Whether a file name is a design a job can be RECORDED against (`deployments/platform/cloudflare/api-worker/src/data/fab-run.ts`). */
export function isRecordableDesign(name: string): boolean {
  return /\.3d\.[jt]sx$/i.test(name);
}
