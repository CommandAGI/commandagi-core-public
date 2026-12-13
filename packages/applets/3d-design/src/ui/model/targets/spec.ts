import type { Vec3 } from "../../kernel/geom";

/**
 * A TargetSpec describes *what the part must be or provide* — a target interface
 * or target condition — rather than the sequence of features that produces it.
 * The synthesizer reads these goals and constructs a feature graph to satisfy
 * them, closing the loop with the geometry kernel to optimize free parameters
 * for the quantitative goals (volume, mass, bounding box).
 */

export type Goal =
  // --- shape seeds (define the base solid) ---
  | { kind: "plate"; width: number; height: number; thickness: number }
  | { kind: "block"; size: Vec3 }
  | { kind: "cylinder"; diameter: number; height: number }
  // --- mounting / mating interfaces ---
  | {
      kind: "boltPattern";
      cols: number;
      rows: number;
      spacingX: number;
      spacingY: number;
      holeDiameter: number;
      /** Counterbore/clearance depth; omitted = through-all. */
      depth?: number;
    }
  | { kind: "centralBore"; diameter: number; depth?: number }
  | { kind: "pocket"; width: number; height: number; depth: number }
  // --- finishing conditions ---
  | { kind: "filletVerticalEdges"; radius: number }
  | { kind: "shell"; thickness: number }
  // --- quantitative conditions (optimized) ---
  | { kind: "targetVolume"; value: number; tolerance?: number }
  | { kind: "targetMass"; density: number; value: number; tolerance?: number }
  | { kind: "targetBoundingBox"; size: Vec3; tolerance?: number };

export interface TargetSpec {
  name?: string;
  goals: Goal[];
}

export interface SynthesisStep {
  goal: Goal["kind"];
  message: string;
}

export interface SynthesisReport {
  steps: SynthesisStep[];
  /** Quantitative residuals after optimization. */
  measurements: { label: string; target: number; achieved: number; satisfied: boolean }[];
  optimizedParameters: { name: string; value: number }[];
  warnings: string[];
}
