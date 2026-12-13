/**
 * **WHERE A MARK ON THE GLOBE OPENS — one table, in the package, because there is more than one caller.**
 *
 * This started life in the web route tree (`deployments/platform/cloudflare/web-app-worker/.../worldview/lib/open.ts`) and
 * `make check-app-layout` refused it, correctly and for exactly the reason that matters here: it
 * imports no React, no `next` and no `@/`, so the api worker and the applet's own agent tools could
 * not reach it — and "where does this platform object live" is a question all three ask. A second
 * copy of this table is how a mark, a tool result and an API link start pointing at three different
 * pages for one object.
 *
 * ## The rule it enforces
 *
 * **The map never owns an order.** There is no worldview order path, no worldview market API and no
 * worldview-private detail view. A mark is a picture of an object that already has a home, and this
 * is the door to that home — the same page the ordinary marketplace, thread and fleet surfaces link
 * to, and the same object Track C's market-command door and Track B's purchase entitlement transact
 * against.
 *
 * ## Why a PATH is allowed in a portable package
 *
 * A `.href` is already what an applet declares about itself (`app.ts`'s `href: "/app/worldview"`), so
 * a platform path is a fact the package is entitled to state. What it may not do is *fetch* one —
 * no `fetch`, no clock, no `@/`, nothing bound to the web app's runtime. This module is a table and
 * a switch.
 *
 * {@link pathForOpen}'s switch is exhaustive with a THROWING default, so a new `EconomicSurface`
 * fails to compile here rather than rendering a dead link — and a member naming a worldview-private
 * route would have to be written into this file on purpose, where `routes.test.ts` asserts against it
 * by name.
 */
import type { EconomicOpen, EconomicSurface } from "./economy.js";

/**
 * The ordinary route for one platform surface.
 *
 * Every path here exists for reasons that have nothing to do with this map: `/run/<id>`,
 * `/devices/machine/<id>` (the devices app), `/app/marketplace/markets/[marketId]` and
 * `/app/marketplace/class/[rc]` are live pages with their own owners. That is the point — a map that had to introduce a route in
 * order to be clickable would be a map that owns something.
 *
 * **Existing is not enough; the route has to be about the same OBJECT.** Two members were deleted
 * here for failing that second test, and neither failure was visible from inside this file:
 * `"order"` named a live route that renders a `commerce_orders` row and 404s on the tape order id a
 * mark carries, and `"region"` named a live page that takes no `searchParams`, so the region it was
 * handed was read by nobody. A route table can only be checked against the destination, which is why
 * `routes.test.ts` now asserts the marketplace paths against the route tree on disk.
 */
export function pathForOpen(open: EconomicOpen): string {
  const id = encodeURIComponent(open.id);
  switch (open.surface) {
    case "thread":
      // A thread is its run: `/run/<id>` opens it (the Threads app finds the run by the thread's id).
      return `/run/${id}`;
    case "market":
      // THE GENERIC MARKET DOOR, keyed by the tape's own market id — the page `GET /markets/:id`
      // backs, which serves the declaration, the book, the viewer's own resting orders and the
      // viewer's own fills by trade id. A resting order and a completed fill both land here, and
      // both used to land somewhere wrong: the order at `/app/marketplace/orders/<id>`, which is a
      // COMMERCE checkout order and 404s on a tape order id, and the fill at a resource class only
      // one of seven instrument kinds has.
      return `/app/marketplace/markets/${id}`;
    case "embodiment":
      // One machine, in the workbench's devices app (every machine is just a device; the per-family pages and
      // `/embodiment/[id]` are deleted). A page path the shell shows in a pane, never an address.
      return `/devices/machine/${id}`;
    case "resource-class":
      // The class market. Reached now by exactly one mark — a SUPPLIER, who advertises classes and
      // no market id, because presence is availability rather than a book. A fill no longer arrives
      // here: it has a market, and a market is something every instrument kind has.
      return `/app/marketplace/class/${id}`;
    default:
      // NOT a fallback to "/" or to the map. An unrouted surface is a wiring fault and must fail
      // loudly at the one place that could have fixed it — the repo's "no fallbacks" rule, applied
      // where a quiet default renders a link that silently goes nowhere useful.
      throw new Error(`worldview: no ordinary route is declared for the "${open.surface satisfies never}" surface`);
  }
}

/** Every surface the platform routes. Exported so a caller can enumerate them rather than guess. */
export const ROUTED_SURFACES: readonly EconomicSurface[] = [
  "thread",
  "market",
  "embodiment",
  "resource-class",
];
