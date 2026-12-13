// Who sees what of a published item (docs/sharing.md § the rule). An item has one row per audience, each with its own
// amount. A viewer gets one row, or nothing:
//   1. the row for that person, when the two accounts are linked;
//   2. else the rows of the owner's groups the viewer is in (linked too), the smallest amount among them;
//   3. else the row for Everyone.
// A row of amount `none` holds no content: it lets a closer "nothing" overrule a wider rule. With no row, the viewer
// gets nothing, and nothing says that something exists. A viewer the owner blocked is not linked, so it gets the
// Everyone row only, as a signed-out reader does.

/** The amounts, smallest first. */
export const AMOUNTS = Object.freeze(["none", "fact", "summary", "event"]);

const rank = (amount) => AMOUNTS.indexOf(amount);

/** True when `audience` is one of `everyone`, `group:<id>`, `person:<account id>`. */
export function isAudience(audience) {
  return audience === "everyone" || /^group:[A-Za-z0-9_-]{1,64}$/.test(audience) || /^person:[^\s:]{1,128}$/.test(audience);
}

/**
 * One viewer's row of one item, or null.
 * @param {{ audience: string, amount: string, created: number }[]} rows the item's rows, one per audience
 * @param {{ person: string | null, linked: boolean, groups: Map<string, { since: number, earlier: boolean }> }} viewer
 *   `groups`: the owner's groups the viewer is in; a member sees a group's rows made from `since` on, or every row
 *   when `earlier` is set.
 */
export function pick(rows, viewer) {
  const tiers = [[], [], []];
  for (const r of rows) {
    if (r.audience === "everyone") tiers[2].push(r);
    else if (!viewer.linked || !viewer.person) continue;
    else if (r.audience === `person:${viewer.person}`) tiers[0].push(r);
    else if (r.audience.startsWith("group:")) {
      const g = viewer.groups.get(r.audience.slice(6));
      if (g && (g.earlier || r.created >= g.since)) tiers[1].push(r);
    }
  }
  const tier = tiers.find((t) => t.length);
  if (!tier) return null;
  const r = tier.reduce((a, b) => (rank(b.amount) < rank(a.amount) ? b : a));
  return r.amount === "none" ? null : r;
}

/** What a row's body shows at its amount: a `fact` is the name only, a `summary` adds the line, an `event` the event. */
export function bodyAt(amount, body) {
  if (amount === "none") return {};
  const b = body && typeof body === "object" ? body : {};
  return {
    name: String(b.name ?? "").slice(0, 80),
    ...(amount !== "fact" && b.line ? { line: String(b.line).slice(0, 500) } : {}),
    ...(amount === "event" && b.event !== undefined ? { event: b.event } : {}),
  };
}
