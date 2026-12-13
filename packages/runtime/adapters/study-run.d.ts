/** The study runner (docs/formats.md § studies): types for study-run.js. */
import type { MaterialsTable, StudyLevel, StudyMaterial, StudyVerdict } from "../../domain/world/studies.js";

export interface StudyLevelEntry {
  loadCase: string;
  level: number;
  size: number;
  run: string;
  result?: { solved?: boolean; level?: { nodes?: number; elements?: number }; solver?: { seconds?: number }; peaks?: Record<string, { value?: number } | null> };
  refusal?: { reason?: string; error?: string; correction?: string };
}
/** Where the runs are written: the folder that holds runs/ (RunWriter's sink). */
export interface StudySink {
  write(path: string, bytes: Uint8Array, opts?: { expect?: string | null }): Promise<{ version?: string | null } | null>;
  append?(path: string, bytes: Uint8Array, opts?: { expectSize?: number | null }): Promise<{ size: number } | null>;
}
export declare function runStudy(
  sink: StudySink,
  options: {
    study: unknown;
    studyRef: string;
    name?: string;
    materials: readonly MaterialsTable[];
    exportStep(o: { bodies?: string[] }): Promise<{ text: string }>;
    /** The 3D kernel's `faces` op on the same part: which faces each pick finds. */
    faces(picks: unknown[], o: { bodies?: string[] }): Promise<({ faces: { center: number[]; area: number }[] } | { refused: string })[]>;
    solve(o: { step: string; study: string; params: Record<string, unknown> }): Promise<{ status: number; body: Record<string, unknown> }>;
    principal: string;
    replica: string;
    now?: () => string;
    inputs?: { study: { ref: string; id: string }; part: { ref: string; id: string } };
    keep?: "all" | "finest" | "field";
    onLevel?: (level: StudyLevel, loadCase: string, entry: StudyLevelEntry) => void;
  },
): Promise<{ sweep: string; levels: string[]; verdict: StudyVerdict; material: StudyMaterial; ran: unknown; results: StudyLevelEntry[] }>;
