/** Manufacturability checks (docs/formats.md § manufacturability checks): types for dfm.js. */
export type DfmStatus = "pass" | "fail" | "unknown";
export type DfmProcess = "print" | "mill" | "laser" | "sheet";

/** A place a finding names: the part, its body, the B-rep faces (the kernel's indices) and a point in the part's frame. */
export interface DfmWhere {
  part?: string;
  body?: string;
  faces?: number[];
  at?: number[];
  /** This place's finding in its own words (its own size); the finding's message sums up every place. */
  message?: string;
  [measure: string]: unknown;
}

export interface DfmFinding {
  check: string;
  status: DfmStatus;
  value: number | null;
  limit: number | null;
  unit: string;
  where: DfmWhere[];
  message: string;
}

export interface DfmReport {
  process: DfmProcess;
  part: string | null;
  findings: DfmFinding[];
  verdict: DfmStatus;
  /** What this answer does not catch, so a `pass` is a bounded claim. */
  limits: string[];
}

/** A body's tessellation as the 3D kernel sends it (`3d-core/mesh-transfer.ts`). */
export interface DfmBody {
  body?: string;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  faceGroups?: ArrayLike<number>;
}

export type DfmLimits = Record<string, unknown>;
export interface MillSetup {
  /** The approach directions (each setup's spindle axis) in the part's frame; absent: the part's six sides are tried. */
  setups?: number[][];
  tools?: { id?: string; diameter_mm: number }[];
  stock_top_z?: number;
}
/** A part's engineering material: its id, and its family in the materials table when known. */
export type MillMaterial = string | { id: string; family?: string };

/** A body's triangles with equal points (within 0.1 µm) joined, and each undirected edge with the triangles on it. */
export interface DfmMesh {
  edges: Map<string, { u: number; v: number; tris: number[]; forward: number }>;
}
export declare function meshOf(body: DfmBody): DfmMesh;
/** Whether the mesh is one closed, oriented surface: every edge used once each way; the edges that are not. */
export declare function closedness(m: DfmMesh): { closed: boolean; open: unknown[]; shared: unknown[] };
export declare const PROCESSES: readonly DfmProcess[];
export declare const DFM_LIMITS: Record<DfmProcess, string[]>;
export declare function verdictOf(findings: readonly DfmFinding[]): DfmStatus;
/** The thinnest wall the mesh samples (mm), or null when a body's surface is not closed. */
export declare function thinnestWall(meshes: unknown[]): number | null;
/** A resin printer's checks of a part's meshes: print.drain (closed hollows) and print.cup (cups that seal against the vat). */
export declare function resinFindings(meshes: unknown[], limits?: DfmLimits, thinnest?: number | null): DfmFinding[];
export declare function printChecks(input: { part?: string; bodies: DfmBody[] }, limits?: DfmLimits): DfmReport;
export declare const SIDES: readonly number[][];
export declare function setupName(direction: readonly number[]): string;
export declare function millChecks(input: { part?: string; bodies: DfmBody[]; material?: MillMaterial }, setup?: MillSetup, limits?: DfmLimits): DfmReport;
export declare function laserChecks(input: { part?: string; cuts: { id?: string; points: number[][]; closed?: boolean }[] }, limits?: DfmLimits): DfmReport;
export declare function sheetChecks(input: Record<string, unknown>, limits?: DfmLimits): DfmReport;
export declare function checkProcess(name: DfmProcess, geometry: unknown, limits?: DfmLimits | null, setup?: MillSetup): DfmReport;
export declare function processLimits(definition: unknown, name: DfmProcess): DfmLimits | null;
export declare function processProblems(process: unknown): string[];
