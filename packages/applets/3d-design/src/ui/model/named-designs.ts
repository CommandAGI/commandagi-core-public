/**
 * A REPORT WITH THE DESIGNS ITS ITEMS NAME PRICED (docs/formats.md § logistics, the roll-up): the page cannot read
 * another file as a design, so the drive's host prices each `<item ref>` and process flow at the quantities this
 * document needs (`qty × each product quantity`) and the roll-up is completed with the same function the command line
 * uses (`@commandagi/world/logistics.js` `withSubDesigns`). Kept out of the hook so it holds no React: what the host is
 * asked and what is merged is the whole of the page's part of a roll-up over other files.
 */
import type { CheckReport } from "@commandagi/3d-core/design-checks";
import { withSubDesigns } from "@commandagi/world/logistics.js";
import type { ThreeDPartHost } from "../store/hostBridge";

/**
 * A line the host cannot price stays pending, and the panel says how many; a document that names no other design is
 * its own answer. A host with no route for this (a cloud home, a share link, a read-only surface) leaves the report as
 * it is, so a cost is never invented.
 */
export async function withNamedDesigns(
  report: CheckReport,
  host: Pick<ThreeDPartHost, "designRollups"> | null | undefined,
  signal: AbortSignal,
): Promise<CheckReport> {
  const logistics = report.logistics;
  const pending = logistics?.pending ?? [];
  if (!logistics || !pending.length || !host?.designRollups) return report;
  let answers;
  try {
    answers = await host.designRollups(
      pending.map((p) => ({
        ref: p.ref ?? "",
        ...(p.flow ? { flow: true } : {}),
        quantities: logistics.quantities.map((q) => p.qty * q.quantity),
      })),
    );
  } catch {
    return report;
  }
  if (signal.aborted) return report;
  const subs: Parameters<typeof withSubDesigns>[1] = {};
  let problems = report.problems ?? 0;
  pending.forEach((p, i) => {
    const answer = answers[i];
    if (!answer) return;
    if (answer.rollup) subs[p.id] = answer.rollup;
    problems += answer.problems ?? (answer.error ? 1 : 0);
  });
  if (!Object.keys(subs).length) return report;
  return withSubDesigns(report, subs, problems).report;
}
