// WHAT A RUN RECORDS OF THE ELEMENTS A SHARED HELPER MAKES — the shapes `./declare.ts` (inside every sandbox, the cloud's
// QuickJS included, which carries no compiler) and `./helper-calls.ts` (the scan, outside it) share. No imports, so the
// sandbox's bundle stays without sucrase.
//
// PURE: data only.

/** A leaf's place in a call's arguments: the argument's index, then the keys into an array or object literal. */
export type LeafPath = (number | string)[];

/** What the run needs of each call: its literal leaves, its computed ones, and its arguments that are calls (by index). */
export type HelperTable = { lits: LeafPath[]; comp: LeafPath[]; nested: Record<number, number> }[];

/** The module an instrumented file calls its helpers through (`./declare.ts` answers it). */
export const HELPER_MODULE = "commandagi/__helpers";

/** What a node keeps of the SDK call that declared it (`./call-source.ts`): the call's index. */
export type CallMark = { call: number };
export const isCallMark = (at: unknown): at is CallMark => !!at && typeof at === "object" && typeof (at as CallMark).call === "number";
/** The key a call's count of runs is kept under, beside the JSX elements' (which are never negative). */
export const callEvaluations = (call: number) => -1 - call;

/** A leaf's key in a run's record: its call and its path. */
export const leafKey = (call: number, path: LeafPath) => `${call}:${JSON.stringify(path)}`;

/** What a run recorded of the helpers' elements (`Declared.helpers`). */
export interface HelperRecord {
  /**
   * Each call: how often it ran, which of its arguments are not text (by index) the first time, and each run's text
   * arguments (the first 64 runs; null for an argument that is not text).
   */
  calls: Record<number, { count: number; values: number[]; texts?: (string | null)[][] }>;
  /**
   * Each element a helper made, by the marker's number: its call and which run of it (the elements one run makes are
   * one part's), its `id`, and for each prop the leaves that move it.
   */
  made: { call: number; run?: number; id?: string; feeds: Record<string, [leaf: string, rate: number | null][]> }[];
  /** Each probed leaf: how many props of the elements made in its calls it moves, and whether it changes what is made. */
  leaves: Record<string, { touches: number; shapes: boolean }>;
  /** What a traced run (`CodeRunInput.trace`) found of the file's own numbers (`./number-probe.ts`). */
  numbers?: NumberRecord;
}

/**
 * The file's numbers (by their index in `./file-numbers.ts`'s scan) traced to the props of the elements helpers made.
 * Only number props are kept, and each coordinate of a vector prop as its own (`center.0`): an edit of anything else
 * is refused by name.
 */
export interface NumberRecord {
  /** Runs of the file it took, and how long. */
  runs: number;
  ms: number;
  /** Numbers that change what is made (how many elements, of what kind) or stop the file when moved. */
  shapes: number[];
  /** By marker, by prop: the one number that sets it and its rate (null: not in proportion), or the numbers that set it together (the first 12 of `count`). */
  sets: Record<number, Record<string, { one: number; rate: number | null } | { together: number[]; count: number }>>;
  /** By number: how many props it moves, and the markers of the elements it moves. */
  moves: Record<number, { touches: number; made: number[] }>;
  /**
   * By marker, by number: the number's rate on each value of the element it moves, for the numbers an edit may solve
   * with (`./number-probe.ts` solvableRates).
   */
  rates?: Record<number, Record<number, Record<string, number>>>;
  /**
   * By marker, by number: the rates of every other number that moves a value (`./number-probe.ts` farRates), the mean
   * of its two ways; `"*"` when it moves a value that is not a number. `curved`: the numbers whose two ways differ (a
   * turn's angle).
   */
  far?: Record<number, Record<number, Record<string, number>>>;
  curved?: number[];
  /** By curved number (one that moves at most 64 elements): the numbers of its elements that act inside its turn, and after it. */
  turns?: Record<number, { inside: number[]; after: number[] }>;
}

/** An element marker the run gives a helper's element in place of `__source`. */
export const isHelperMarker = (v: unknown): v is { helper: number } => !!v && typeof v === "object" && typeof (v as { helper?: unknown }).helper === "number";
