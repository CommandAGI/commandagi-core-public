/** A seat's principal (docs/organization.md § people who work in a physical world): an account, or an agent by the
 *  address of its file's folder. */
export type SeatPrincipal = { kind: "user"; id: string } | { kind: "agent"; account: string; folder: string };

/** One row of `roles/assignments.csv`, with the columns a reader uses. */
export interface SeatRow {
  role: string;
  principalRef: string;
  decisionScope?: string;
  grantRefs?: string;
  observedAt?: string;
  reviewDue?: string;
  evidenceRef?: string;
}

export function seatPrincipalOf(ref: string): SeatPrincipal | null;
export function seatRefOf(p: SeatPrincipal): string;
export function seatsOf(text: string): SeatRow[];
