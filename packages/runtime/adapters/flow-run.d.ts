/** The flow study runner (docs/formats.md § studies: a flow study): types for flow-run.js. */
import type { StudySink } from "./study-run.js";

export interface FlowLevel {
  k: number;
  cells: number;
  ms: number;
  pressureDrop: number | null;
  pressures?: Record<string, number>;
  flows?: Record<string, number>;
  iterations: number;
  converged: number | null;
}
export interface FlowSurfacesRequest {
  inlets: { id: string; faces: unknown }[];
  outlets: { id: string; faces: unknown }[];
  body?: string;
}
export declare function surfacesRequest(study: unknown): FlowSurfacesRequest;
export declare function surfaceFileOf(studyName: string, patch: string): string;
export declare function runFlowSweep(
  sink: StudySink,
  options: {
    study: unknown;
    studyRef: string;
    name?: string;
    /** The 3D kernel's `surfaces` op on the part the study names. */
    surfaces(request: FlowSurfacesRequest): Promise<unknown>;
    /** One call of the flow kernel's `solve`: each patch's STL by its name, and the case. */
    solve(files: Record<string, string>, params: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }>;
    principal: string;
    replica: string;
    now?: () => string;
    inputs?: { study: { ref: string; id: string }; part: { ref: string; id: string } };
    onLevel?: (level: FlowLevel) => void;
  },
): Promise<{ sweep: string; verdict: { status: string; checks: unknown[]; criteria: unknown[] }; surfaces: unknown; levels: FlowLevel[]; ran: unknown }>;
