// A check's finding, in a file of its own: the rule modules (impedance, temperature) name it without importing the
// checks, whose DRC and copper engines an image that only reads a board's constraints does not carry.
import type { Pt } from "../core/geometry";

export interface Finding {
  message: string;
  ref?: string;
  net?: string;
  at?: Pt;
  /** The measured value, when the check measures one (mm, a count, a ratio). */
  value?: number;
}
