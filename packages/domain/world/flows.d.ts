/** A process flow (docs/formats.md § a process flow): types for flows.js. */
export const FLOW: RegExp;

/** A flow's labour, its tool visits and its findings, at the quantities its steps make (`checkFlow` then its roll-up). */
export function flowRollUp(
  path: string,
  io: { read(path: string): Promise<string | null>; run(path: string): Promise<{ document?: unknown } | null | undefined> },
): Promise<{
  status: string;
  findings?: { severity: string; message: string; step?: string; tool?: string; measure?: string }[];
  steps?: number;
  minutes?: number;
  setupMinutes?: number;
  toolVisits?: { tool: string; visits: number }[];
  cost?: Record<string, number>;
  setupCost?: Record<string, number>;
  unpriced?: string[];
  reason?: string;
}>;
