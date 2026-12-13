/**
 * The click-through, and the claim it makes falsifiable.
 *
 * "The map owns no order" is otherwise a statement about an absence, which is exactly what a search
 * cannot prove. It is checkable here: the engine resolves an economic mark to a `{ surface, id }`
 * pair, this table maps the surface to a platform path, and every path it can produce belongs to a
 * route that exists for reasons unrelated to the map.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { GeoEntityRef, GeoObservation, ObservedValue } from "@commandagi/geo-core";
import { openTargetsFor } from "./economy.js";
import { ROUTED_SURFACES, pathForOpen } from "./routes.js";

/** A minimal but COMPLETE observation — `openTargetsFor` takes the real type, so the fixture is one. */
function obs(entity: GeoEntityRef, attributes?: Record<string, ObservedValue>): GeoObservation {
  return {
    observationId: `${entity.kind}:${entity.id}`,
    entity,
    occurredAt: 0,
    receivedAt: 0,
    ...(attributes ? { attributes } : {}),
    grade: "observed",
    provenance: {
      sourceId: "s",
      venue: "commandagi.market",
      externalId: entity.id,
      rawDigest: "d",
      normalizationVersion: "n/1",
      licence: { id: "commandagi-platform", attribution: "CommandAGI platform data", requiresAttribution: false },
    },
  };
}

test("every declared surface routes, and NO route is a worldview route", () => {
  for (const surface of ROUTED_SURFACES) {
    const href = pathForOpen({ surface, id: "x-1" });
    assert.equal(href.startsWith("/"), true);
    // MUST-FAIL HALF. A map-private detail view is the thing this whole layer is built not to have,
    // and it would appear here first.
    assert.doesNotMatch(href, /worldview/);
    assert.doesNotMatch(href, /\/geo\//);
  }
});

test("each surface routes to the page that actually OWNS that object", () => {
  assert.equal(pathForOpen({ surface: "thread", id: "thr-1" }), "/run/thr-1");
  assert.equal(pathForOpen({ surface: "market", id: "mkt-1" }), "/app/marketplace/markets/mkt-1");
  assert.equal(pathForOpen({ surface: "embodiment", id: "emb-1" }), "/devices/machine/emb-1");
  assert.equal(pathForOpen({ surface: "resource-class", id: "byo.robot" }), "/app/marketplace/class/byo.robot");
});

/**
 * THE TWO SURFACES THAT WERE DELETED, AND WHY RE-ADDING EITHER IS A REGRESSION.
 *
 * Neither was a missing route — both named a page that exists. They failed the second test, which is
 * the one this table is actually for: the route has to be about the same OBJECT.
 *
 * This assertion cannot be satisfied by accident, and it is checked at RUNTIME against the exported
 * list rather than at the type level, because a member re-added to `EconomicSurface` would restore
 * the compile and leave the defect. The equivalent evidence in `deployments/platform/cloudflare/web-app-worker` is
 * `src/lib/worldviewOpen.test.ts`, which asserts the surviving paths against the route tree ON DISK —
 * that is the half that is not this code.
 */
test("MUST-FAIL CONTROL: `order` and `region` are gone, and not because their pages are missing", () => {
  const surfaces: readonly string[] = ROUTED_SURFACES;
  // `/app/marketplace/orders/[id]` renders a `commerce_orders` row — an order NUMBER, a shipping
  // address, line items in cents — and a map mark carries a tape order id. Every supply and demand
  // mark 404'd.
  assert.equal(surfaces.includes("order"), false);
  // The region's page took no `searchParams` at all, so `?region=` was read by nobody and every
  // datacentre mark opened the same page under a different label.
  assert.equal(surfaces.includes("region"), false);
});

test("an id is ESCAPED rather than pasted into a path", () => {
  // An id is opaque and we do not get to decide what is in it (`parseResourceRef`'s own tolerance).
  // A slash pasted raw would silently retarget the link at a different route.
  assert.equal(pathForOpen({ surface: "market", id: "a/b" }), "/app/marketplace/markets/a%2Fb");
});

test("the resolver and the route table are checked AGAINST EACH OTHER, in both directions", () => {
  const all: readonly GeoObservation[] = [
    obs({ kind: "thread", id: "t1" }),
    obs({ kind: "order", id: "o1" }, { marketId: { value: "mkt-1", grade: "observed" } }),
    obs({ kind: "embodiment", id: "e1" }),
    obs({ kind: "supplier", id: "u1" }, { classes: { value: "byo.robot", grade: "observed" } }),
    // A fill with NO resource class — a `sku`, a `window`, a `synthetic`. Six of the seven instrument
    // kinds look like this, and before the market surface every one of them opened nowhere.
    obs({ kind: "fill", id: "f1" }, { marketId: { value: "mkt-2", grade: "observed" } }),
  ];
  const reached = new Set<string>();
  for (const o of all) {
    const targets = openTargetsFor(o);
    assert.ok(targets.length > 0, `${o.observationId} opens nowhere`);
    for (const t of targets) {
      reached.add(t.surface);
      assert.doesNotThrow(() => pathForOpen(t));
    }
  }
  // A surface the ENGINE emits and this table does not route would have thrown above; a surface this
  // table routes that the engine never emits is a dead branch, and this equality is what catches it.
  assert.deepEqual([...reached].sort(), [...ROUTED_SURFACES].sort());
});
