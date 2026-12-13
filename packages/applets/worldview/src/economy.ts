/**
 * **THE ECONOMIC LAYERS — geo PROJECTIONS of things the platform already has.**
 *
 * ## The rule this module is built to obey
 *
 * > *These layers READ existing resource and market streams. There is no worldview-owned market
 * > database — if you find yourself adding a table, stop.*
 *
 * So there is no store here, no cache of economic objects, and no id space of this package's own. A
 * {@link PlatformReader} is handed the ORDINARY read path — the same function the ordinary market,
 * jobs and fleet surfaces call — and its whole job is to normalize the rows it gets back into
 * `GeoObservation`s carrying the platform's own licence and provenance. Every observation's
 * `externalId` is the platform id of the object it projects, so a click resolves to the ordinary
 * resource or market UI and never to a worldview-private view. `economy.test.ts` asserts the read
 * path rather than asserting the absence of a table, because absence is exactly what an empty search
 * cannot prove.
 *
 * ## Why the rows are declared here and the queries are not
 *
 * `deployments/platform/cloudflare/api-worker` owns the DB and this package must stay portable — no drizzle, no DB package, no
 * Worker bindings, transitively. So the seam is a ROW SHAPE: the API passes functions that return
 * plain records, this module turns records into observations, and neither half can drift into the
 * other's job. It is the same split `adapters.ts` already has for the HTTP sources, and it is why
 * those adapters can be tested against a fixture instead of against the live internet.
 *
 * ## The coordinate convention crosses HERE and nowhere else
 *
 * The platform stores `{ lat, lng }` (`packages/domain/core/src/market.ts`'s `Geo`, `providers.ts`'s
 * `GeoPoint`, `embodiment-details.ts`'s `GeoFix`) and `geo-core` uses `{ lat, lon }`. `GEO_PARITY.md`
 * §1.8 counts four sites doing that rename inline and names the collapse as open work. This module
 * adds no fifth: {@link geoPointOfLatLng} is the one conversion in this package, it is total, and it
 * refuses a non-finite pair rather than producing a coordinate nobody can trace.
 *
 * ## An account-scoped layer REFUSES rather than emptying
 *
 * A viewer's open asks, located jobs and fleet are legitimately account-scoped. Read with no account
 * they return nothing, and nothing on a map means *there are no asks anywhere in the world*. So a
 * scoped source declares `SourceReadiness.accountScope` and `assessSource` resolves it to
 * `account-required` — the same shape as `key-required`, one rank lower, with the viewer's remedy on
 * it. There is no code path in which a signed-out viewer sees an empty economic layer.
 */
import {
  assertGeoPoint,
  type GeoObservation,
  type GeoPoint,
  type SourceLicence,
} from "@commandagi/geo-core";
import type { NormalizedFrames } from "./adapters.js";
import type { UpstreamRequest } from "./sources.js";

/**
 * The entity kinds these projections use, and why two of them are OPEN strings.
 *
 * `embodiment` and `facility` are in `KNOWN_GEO_ENTITY_KINDS`; `thread` and `order` are not, and that
 * is the correct state rather than an oversight. `GeoEntityKind` is open at the wire and
 * `isKnownGeoEntityKind` returns `false` for anything the substrate has not declared semantics for —
 * "unknown is inert, never permissive". The platform has declared no geographic semantics for a
 * thread or an order (they are not things that move, have footprints or fuse across sources), so a
 * consumer reasoning about kinds correctly declines to reason about these. Registering them in
 * `geo-core` to make the map tidier would be asserting semantics nobody has defined.
 */
export const ECONOMY_ENTITY_KINDS = ["thread", "order", "embodiment", "facility", "supplier", "fill"] as const;

/**
 * The terms platform data travels under.
 *
 * First-party, so there is nothing to clear and nobody to credit — `requiresAttribution: false` is a
 * decision rather than an omission, and it is the ONLY source in this registry that takes it. An
 * external source whose terms we had not read would be `not-checked` and would block; our own data is
 * the one case where "cleared" needs no reading.
 */
export const PLATFORM_LICENCE: SourceLicence = {
  id: "commandagi-platform",
  attribution: "CommandAGI platform data",
  requiresAttribution: false,
};

/**
 * `{ lat, lng }` → `{ lat, lon }`, the platform's convention to the substrate's.
 *
 * Total and loud. `assertGeoPoint` is `geo-core`'s own validator, so a NaN latitude or a longitude
 * past ±180 throws here rather than being projected to a plausible-looking pixel — the archetypal geo
 * bug `wgs84.ts` names by hand, and the reason `deployments/clients/expo-mobile-app`'s clamp is called out as a defect rather
 * than a safeguard.
 */
export function geoPointOfLatLng(p: { readonly lat: number; readonly lng: number }, what: string): GeoPoint {
  const out: GeoPoint = { lat: p.lat, lon: p.lng };
  assertGeoPoint(out, what);
  return out;
}

// ─── What the platform hands over ────────────────────────────────────────────

/** A live agent thread with an origin pin. The one economic object that is legitimately PUBLIC. */
export interface ActivityRow {
  readonly threadId: string;
  readonly label: string;
  readonly lat: number;
  readonly lng: number;
  /** When the thread started, per the platform's clock. */
  readonly startedAt: number;
  /** `running` / `paused` — carried verbatim as the platform spells it, never collapsed. */
  readonly status: string;
}

/**
 * An open, LOCATED order or job — the demand side of the economy, as the platform already stores it.
 *
 * ## Why the price is a STRING and the class is optional
 *
 * These rows come off the market TAPE, whose prices and quantities are exact `{u,s}` decimals and
 * whose instruments are a seven-member union. Two consequences, both of them the tape's rather than
 * this package's:
 *
 *  - **A price crosses verbatim, in its own spelling.** A market whose tick is `0.01` has resting
 *    prices no whole-credit integer holds, and the platform's own `decToNumber` is documented as a
 *    lossy view *for display and charting only*. A number here would have been rounded at the one
 *    boundary that parses it, which is where two implementations come to disagree about a price.
 *  - **`resourceClass` belongs to ONE instrument kind.** `{kind:"class"}` has one; a supplier SKU, a
 *    holding, a service window, an entitlement, a synthetic and an external symbol do not. So the
 *    always-present name is {@link instrument} — the platform's structural instrument key — and the
 *    resource class is present exactly when the instrument is a class. Absent is absent.
 */
export interface DemandRow {
  readonly orderId: string;
  /**
   * The TAPE'S OWN market id — the address `/markets/:id` resolves and the one thing that makes this
   * mark openable for every instrument kind. Required, not optional: a located order came off a
   * market, so a row without one is a reader that lost it, and the type is where that is caught.
   */
  readonly marketId: string;
  readonly label: string;
  readonly lat: number;
  readonly lng: number;
  /** The radius the buyer declared, when they declared one. It is a TERM, not a display hint. */
  readonly radiusM?: number;
  /** The platform's structural instrument key — always present, for every instrument kind. */
  readonly instrument: string;
  /** Present exactly when the instrument is a resource CLASS. Six other kinds have none. */
  readonly resourceClass?: string;
  readonly postedAt: number;
  /** The limit price, EXACT, in the market's own decimal spelling. Absent on a market order. */
  readonly price?: string;
  /** What {@link price} is denominated in — the market manifest's own word. */
  readonly currency?: string;
  /** Units still open on this bid, EXACT, in the market's own decimal spelling. */
  readonly qty: string;
}

/** One of the viewer's embodiments that has reported a fix — a robot, a phone, a registered machine. */
export interface FleetRow {
  readonly embodimentId: string;
  readonly label: string;
  readonly kind: string;
  readonly lat: number;
  readonly lng: number;
  /** One-sigma horizontal accuracy, metres, as the fix reported it. */
  readonly accuracyM?: number;
  /** When the fix was taken. */
  readonly at: number;
}

/** One compute region the platform declares, with its published metro location. */
export interface ComputeRegionRow {
  readonly region: string;
  readonly label: string;
  /** Instances currently running there, when the caller could count them. Absent is not zero. */
  readonly active?: number;
}

/**
 * AN OPEN, LOCATED **ASK** — the other half of the same tape {@link DemandRow} reads.
 *
 * `orders.side` is `bid | ask` and `orders.geo` is one nullable JSON column shared by both, so the
 * supply side of the located economy has been on the tape since the tape existed and had no reader:
 * `nearbyJobs` filters `side = "bid"` because its caller is a supplier looking for work. A map is the
 * one surface that wants both, and the asymmetry was invisible precisely because the bid half looked
 * complete on its own.
 *
 * This is the row this platform actually holds, and it is deliberately NOT "a supplier's products
 * near you": `supplier_products` carries no coordinate at all, and joining a product to its seller's
 * `supplier_presence` pin would assert that a product is where its seller's phone was. That refusal
 * is recorded in `docs/records/decisions/2026-08-31-a-source-tail-is-the-last-line-of-its-recorded-integral.md`
 * and it still holds — what changed is that the ASK is located, and an ask is what somebody can buy.
 */
export interface SupplyRow {
  readonly orderId: string;
  /** The tape's own market id. See {@link DemandRow.marketId} — required for the same reason. */
  readonly marketId: string;
  readonly label: string;
  readonly lat: number;
  readonly lng: number;
  /** The radius the SELLER declared, when they declared one. A market term, not a display hint. */
  readonly radiusM?: number;
  /** The platform's structural instrument key — always present. See {@link DemandRow}. */
  readonly instrument: string;
  /** Present exactly when the instrument is a resource CLASS. Six other kinds have none. */
  readonly resourceClass?: string;
  readonly postedAt: number;
  /** The limit price, EXACT, in the market's own decimal spelling. See {@link DemandRow}. */
  readonly price?: string;
  /** What {@link price} is denominated in — the market manifest's own word. */
  readonly currency?: string;
  /**
   * `machine` | `human` verbatim where the seller declared one. Absent is NOT "machine".
   *
   * It is the one field here the TAPE does not hold: `order.accepted` has no place for it, and the
   * legacy `orders` mirror is where it lives. So it arrives only for an order that has a mirror row
   * AND that the caller was entitled to read the annotations of — and its absence therefore means
   * *nobody told this reader*, never *this is a machine*.
   */
  readonly supplyKind?: string;
  /** Units still open on this ask, EXACT, in the market's own decimal spelling. */
  readonly qty: string;
}

/**
 * A SUPPLIER WHO IS ONLINE AND PINNED — availability, and never a product's location.
 *
 * `supplier_presence` holds the only `real("lat")`/`real("lng")` columns in the whole schema, and
 * what they mean is narrow and worth stating: *this account is online, is at this pin, will travel
 * this far, and advertises these resource classes.* That is capacity and robot availability. It is
 * not inventory, not a storefront and not a product location, and this layer must never be read as
 * one — a supplier's classes say what they are willing to fill, not what they have in stock.
 */
export interface SupplierRow {
  /** The platform account id. It is the id of a PERSON or org, which is why this layer is scoped. */
  readonly supplierId: string;
  readonly lat: number;
  readonly lng: number;
  /** One-sigma horizontal accuracy of the pin, metres, as the device reported it. */
  readonly accuracyM?: number;
  /** How far the supplier declared they will travel. A TERM, and orthogonal to {@link accuracyM}. */
  readonly serveRadiusM?: number;
  /** The resource classes this supplier advertises. An empty list means they advertise none. */
  readonly classes: readonly string[];
  /** When the presence row was last written. */
  readonly updatedAt: number;
}

/**
 * A FILL — a matched bid/ask on the tape, which is the closest thing the platform holds to
 * fulfilment with a location.
 *
 * A fill carries no geography of its own; `trade.executed` names a `makerOrderId` and a
 * `takerOrderId`, and those two orders declared pins on their own `order.accepted` events. So a
 * fill's position is INHERITED and this row says which side it was inherited from. Everything
 * downstream is graded `estimated` for that reason: the pin is a real declared term on a real
 * order, and attributing it to the fill is an inference nobody surveyed.
 *
 * The pin comes off the TAPE and can come from nowhere else. The fold drops it — a filled order
 * leaves `MarketState.open`, which is where `RestingOrder.geo` lives, and `outcomes` carries no
 * geography — and the legacy `orders` mirror writes `geo: null` for every order the generic door
 * placed. See the API's `locatedFills`.
 *
 * The parcel-shaped half of fulfilment is NOT here and is refused rather than approximated:
 * `fulfillments` carries a carrier, a tracking number and a label URL and **no coordinate**, and
 * `commerce_orders.shipping_address` is a postal address, which becomes a coordinate only by
 * geocoding it — a third-party call under terms (`GEO_PARITY.md` §3) that nobody has cleared.
 */
export interface FulfilmentRow {
  readonly tradeId: string;
  /**
   * The market this trade cleared on. It is what closes the fill layer's door for SIX of the seven
   * instrument kinds: a fill used to open the resource CLASS it cleared in, and only `{kind:"class"}`
   * has one, so a SKU fill opened nothing. A market has an id whatever it trades.
   */
  readonly marketId: string;
  /** The platform's structural instrument key — always present. See {@link DemandRow}. */
  readonly instrument: string;
  /** Present exactly when the instrument is a resource CLASS. Six other kinds have none. */
  readonly resourceClass?: string;
  readonly lat: number;
  readonly lng: number;
  /** Which side of the fill supplied the pin. Carried so a viewer knows what the dot means. */
  readonly pinFrom: "bid" | "ask";
  /** The radius declared on the order the pin came from, when it declared one. */
  readonly radiusM?: number;
  /** Units that changed hands, EXACT, in the market's own decimal spelling. */
  readonly qty: string;
  /** The price the fill cleared at, EXACT, in the market's own decimal spelling. */
  readonly price: string;
  /** What {@link price} is denominated in — the market manifest's own word. */
  readonly currency: string;
  readonly filledAt: number;
}

/**
 * WHAT A PLATFORM READER MAY READ, and on whose behalf.
 *
 * Every field is a FUNCTION the API supplies, never a handle this package could use on its own. An
 * absent function means the caller cannot serve that reader here, which surfaces as a failing source
 * naming the reader — not as an empty layer.
 */
export interface PlatformReadContext {
  /** Whose economy this is. `undefined` ⟹ every account-scoped reader resolves to `account-required`. */
  readonly accountId?: string;
  readonly activity?: () => Promise<readonly ActivityRow[]>;
  readonly demand?: (near: { readonly center: GeoPoint; readonly radiusM: number }) => Promise<readonly DemandRow[]>;
  readonly fleet?: () => Promise<readonly FleetRow[]>;
  readonly computeRegions?: () => Promise<readonly ComputeRegionRow[]>;
  readonly supply?: (near: { readonly center: GeoPoint; readonly radiusM: number }) => Promise<readonly SupplyRow[]>;
  readonly suppliers?: (near: { readonly center: GeoPoint; readonly radiusM: number }) => Promise<readonly SupplierRow[]>;
  readonly fulfilment?: (near: { readonly center: GeoPoint; readonly radiusM: number }) => Promise<readonly FulfilmentRow[]>;
}

/**
 * **THE WHOLE DOOR, ENUMERATED — and it is a door made only of READS.**
 *
 * This is the runtime shadow of {@link PlatformReadContext}'s keys, and the two are held equal in
 * BOTH directions: the compile-time check below fails if the interface gains a member this list does
 * not name, and `economy.test.ts` fails if the readers do not between them call every one.
 *
 * It exists because "the map owns no order" is otherwise an unfalsifiable claim about an absence. It
 * is falsifiable this way: the ONLY way this package can reach the platform is a function on this
 * context, every function on it is named here, and every name here is read by exactly one reader
 * that declares it. A write — `placeOrder`, `acceptAsk`, `cancel` — cannot be added to the door
 * without either breaking the compile-time exhaustiveness or showing up as an unread path.
 */
export const PLATFORM_READ_PATHS = [
  "activity",
  "demand",
  "fleet",
  "computeRegions",
  "supply",
  "suppliers",
  "fulfilment",
] as const;

/** Every key of the read context except `accountId` is a declared read path — checked at COMPILE time. */
type UnlistedContextKey = Exclude<Exclude<keyof PlatformReadContext, "accountId">, (typeof PLATFORM_READ_PATHS)[number]>;
const _everyContextKeyIsADeclaredReadPath: UnlistedContextKey extends never ? true : never = true;
void _everyContextKeyIsADeclaredReadPath;

/** The readers this package implements. Closed, because each one names a specific existing read path. */
export type PlatformReaderId =
  | "platform-activity"
  | "platform-demand"
  | "platform-fleet"
  | "platform-compute"
  | "platform-supply"
  | "platform-suppliers"
  | "platform-fulfilment";

/**
 * WHEN a platform read happened. Deliberately NOT `NormalizeContext`.
 *
 * `NormalizeContext` requires a `rawDigest` because an HTTP adapter normalizes a BODY and the digest
 * is what a re-normalization is checked against. A platform reader normalizes ROWS out of the
 * platform's own database; there is no body, and a digest invented for one would be a provenance
 * field that attests to nothing. The frames carry {@link PLATFORM_DIGEST} instead, which says what
 * they are.
 */
export interface PlatformReadAt {
  readonly receivedAt: number;
}

export interface PlatformReader {
  readonly id: PlatformReaderId;
  /** Which context function this reader calls — asserted by a test, so the read path is checkable. */
  readonly reads: keyof PlatformReadContext;
  read(ctx: PlatformReadContext, req: UpstreamRequest, at: PlatformReadAt): Promise<NormalizedFrames>;
}

/** Platform rows are not a fetched body, so there is no upstream digest. This names what they are. */
const PLATFORM_DIGEST = "platform:read-path";

function provenanceOf(sourceId: string, venue: string, externalId: string, normalizationVersion: string) {
  return {
    sourceId,
    venue,
    externalId,
    rawDigest: PLATFORM_DIGEST,
    normalizationVersion,
    licence: PLATFORM_LICENCE,
  };
}

/**
 * THE READERS.
 *
 * Each one is the same three lines of shape — call the ordinary read path, refuse loudly if the
 * caller did not supply it, normalize — and the interesting content is the GRADE and the
 * UNCERTAINTY, because those are the two things a projection is most tempted to invent.
 */
export const PLATFORM_READERS: readonly PlatformReader[] = [
  {
    id: "platform-activity",
    reads: "activity",
    async read(ctx, _req, nctx) {
      const rows = await require_(ctx.activity, "activity")();
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
          warnings.push(`thread ${r.threadId} has no usable origin pin`);
          continue;
        }
        observations.push({
          observationId: `activity:${r.threadId}:${r.startedAt}`,
          entity: { kind: "thread", id: r.threadId },
          occurredAt: r.startedAt,
          receivedAt: nctx.receivedAt,
          position: {
            point: geoPointOfLatLng(r, `thread ${r.threadId}`),
            // A thread's pin is a place the OWNER chose to name, not a measured fix. The declared
            // floor is a city block rather than a metre, because presenting an owner-typed label as
            // GPS-accurate is a claim nobody made — and `PositionUncertainty.horizontalM` is required
            // precisely so a source cannot decline to answer this question.
            uncertainty: { horizontalM: ACTIVITY_PIN_UNCERTAINTY_M },
          },
          attributes: {
            status: { value: r.status, grade: "observed" },
            label: { value: r.label, grade: "observed" },
          },
          grade: "observed",
          provenance: provenanceOf("platform-activity", "commandagi.threads", r.threadId, "platform-activity/1"),
        });
      }
      return { observations, warnings };
    },
  },

  {
    id: "platform-demand",
    reads: "demand",
    async read(ctx, req, nctx) {
      const rows = await require_(ctx.demand, "demand")({
        center: req.center,
        radiusM: req.radiusKm * 1000,
      });
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
          warnings.push(`order ${r.orderId} carries no pin`);
          continue;
        }
        observations.push({
          observationId: `demand:${r.orderId}:${r.postedAt}`,
          entity: { kind: "order", id: r.orderId },
          occurredAt: r.postedAt,
          receivedAt: nctx.receivedAt,
          position: {
            point: geoPointOfLatLng(r, `order ${r.orderId}`),
            // The buyer's OWN declared radius where they declared one — it is a market term, hashed
            // into the event, not a rendering choice (`geo-core/market-geo.ts`). Where they declared
            // none, the pin's own floor; inventing a radius would draw a fence the order does not have.
            uncertainty: { horizontalM: r.radiusM ?? ORDER_PIN_UNCERTAINTY_M },
          },
          attributes: {
            // THE MARK'S DOOR. `openTargetsFor` reads exactly this, and it is what makes a bid on a
            // SKU, a window or a synthetic as openable as a bid on a resource class.
            marketId: { value: r.marketId, grade: "observed" },
            instrument: { value: r.instrument, grade: "observed" },
            ...(r.resourceClass !== undefined
              ? { resourceClass: { value: r.resourceClass, grade: "observed" } }
              : {}),
            label: { value: r.label, grade: "observed" },
            qty: { value: r.qty, grade: "observed" },
            // EXACT, and a string for that reason — see {@link DemandRow}. It is the price a reader
            // would quote back to the participant, so it is the market's own spelling of it.
            ...(r.price !== undefined
              ? { price: { value: r.price, grade: "observed", ...(r.currency ? { unit: r.currency } : {}) } }
              : {}),
          },
          grade: "observed",
          provenance: provenanceOf("platform-demand", "commandagi.market", r.orderId, "platform-demand/1"),
        });
      }
      return { observations, warnings };
    },
  },

  {
    id: "platform-fleet",
    reads: "fleet",
    async read(ctx, _req, nctx) {
      const rows = await require_(ctx.fleet, "fleet")();
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
          warnings.push(`embodiment ${r.embodimentId} has no fix`);
          continue;
        }
        if (r.accuracyM === undefined) {
          // IT WILL NOT INVENT AN ACCURACY. `packages/applets/robots/src/location.ts` refuses the same
          // thing for the same reason: a fix with no stated accuracy would out-vote every honest
          // source at exactly the moment two of them disagree. Skipped and NAMED, so the layer's
          // count and the fleet's count differ visibly rather than silently.
          warnings.push(`embodiment ${r.embodimentId} reported a fix with no accuracy and was not drawn`);
          continue;
        }
        observations.push({
          observationId: `fleet:${r.embodimentId}:${r.at}`,
          entity: { kind: "embodiment", id: r.embodimentId },
          occurredAt: r.at,
          receivedAt: nctx.receivedAt,
          position: { point: geoPointOfLatLng(r, `embodiment ${r.embodimentId}`), uncertainty: { horizontalM: r.accuracyM } },
          attributes: {
            kind: { value: r.kind, grade: "observed" },
            label: { value: r.label, grade: "observed" },
          },
          grade: "observed",
          provenance: provenanceOf("platform-fleet", "commandagi.embodiments", r.embodimentId, "platform-fleet/1"),
        });
      }
      return { observations, warnings };
    },
  },

  {
    id: "platform-compute",
    reads: "computeRegions",
    async read(ctx, _req, nctx) {
      const rows = await require_(ctx.computeRegions, "computeRegions")();
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        const at = COMPUTE_REGION_GAZETTEER[r.region];
        if (!at) {
          // A region the gazetteer does not know is NAMED rather than dropped silently or placed at a
          // guessed centroid. Adding a region to `packages/domain/core`'s enum without a location here is
          // then a visible warning on the layer instead of a datacentre that quietly vanishes.
          warnings.push(`compute region ${r.region} has no published location in the gazetteer`);
          continue;
        }
        observations.push({
          observationId: `compute:${r.region}:${nctx.receivedAt}`,
          entity: { kind: "facility", id: `region:${r.region}` },
          occurredAt: nctx.receivedAt,
          receivedAt: nctx.receivedAt,
          position: { point: at.point, uncertainty: { horizontalM: at.radiusM } },
          attributes: {
            region: { value: r.region, grade: "observed" },
            label: { value: r.label, grade: "observed" },
            ...(r.active !== undefined ? { active: { value: r.active, grade: "observed" } } : {}),
          },
          // ESTIMATED, not observed: the position is a published metro location for a cloud region,
          // and a cloud region is an area of unstated extent rather than a point anybody surveyed.
          grade: "estimated",
          provenance: provenanceOf("platform-compute", "commandagi.capacity", r.region, "platform-compute/1"),
        });
      }
      return { observations, warnings };
    },
  },

  {
    id: "platform-supply",
    reads: "supply",
    async read(ctx, req, nctx) {
      const rows = await require_(ctx.supply, "supply")({
        center: req.center,
        radiusM: req.radiusKm * 1000,
      });
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
          warnings.push(`ask ${r.orderId} carries no pin`);
          continue;
        }
        observations.push({
          observationId: `supply:${r.orderId}:${r.postedAt}`,
          entity: { kind: "order", id: r.orderId },
          occurredAt: r.postedAt,
          receivedAt: nctx.receivedAt,
          position: {
            point: geoPointOfLatLng(r, `ask ${r.orderId}`),
            // The SELLER's own declared radius, for the identical reason the bid side takes the
            // buyer's: it is a term hashed into the tape (`geo-core/market-geo.ts`), and inventing
            // one draws a fence the ask does not have. Same constant, because it is the same field
            // on the same table — two spellings of one floor would drift on the first edit.
            uncertainty: { horizontalM: r.radiusM ?? ORDER_PIN_UNCERTAINTY_M },
          },
          attributes: {
            // The same door the bid side takes, off the same column of the same tape.
            marketId: { value: r.marketId, grade: "observed" },
            instrument: { value: r.instrument, grade: "observed" },
            ...(r.resourceClass !== undefined
              ? { resourceClass: { value: r.resourceClass, grade: "observed" } }
              : {}),
            label: { value: r.label, grade: "observed" },
            qty: { value: r.qty, grade: "observed" },
            ...(r.supplyKind !== undefined ? { supplyKind: { value: r.supplyKind, grade: "observed" } } : {}),
            ...(r.price !== undefined
              ? { price: { value: r.price, grade: "observed", ...(r.currency ? { unit: r.currency } : {}) } }
              : {}),
          },
          grade: "observed",
          provenance: provenanceOf("platform-supply", "commandagi.market", r.orderId, "platform-supply/1"),
        });
      }
      return { observations, warnings };
    },
  },

  {
    id: "platform-suppliers",
    reads: "suppliers",
    async read(ctx, req, nctx) {
      const rows = await require_(ctx.suppliers, "suppliers")({
        center: req.center,
        radiusM: req.radiusKm * 1000,
      });
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
          warnings.push(`supplier ${r.supplierId} is online with no pin`);
          continue;
        }
        if (r.accuracyM === undefined) {
          // THE SAME REFUSAL THE FLEET READER MAKES, on the same kind of datum: a device fix with no
          // stated accuracy. `serveRadiusM` is NOT a substitute and taking it would be the exact
          // conflation this package exists to prevent — how far someone will TRAVEL is a market term
          // they typed, and how well their phone knows where they are is a measurement it reported.
          warnings.push(`supplier ${r.supplierId} reported a pin with no accuracy and was not drawn`);
          continue;
        }
        if (r.classes.length === 0) {
          // A supplier advertising no class is available for nothing, so a dot for them would be a
          // dot a viewer cannot act on. Named rather than drawn.
          warnings.push(`supplier ${r.supplierId} is online and advertises no resource class`);
          continue;
        }
        observations.push({
          observationId: `supplier:${r.supplierId}:${r.updatedAt}`,
          entity: { kind: "supplier", id: r.supplierId },
          occurredAt: r.updatedAt,
          receivedAt: nctx.receivedAt,
          position: { point: geoPointOfLatLng(r, `supplier ${r.supplierId}`), uncertainty: { horizontalM: r.accuracyM } },
          attributes: {
            // The classes are the ACTIONABLE half — they are what a viewer can click through to, and
            // `openTargetsFor` reads exactly this attribute. Sorted so two reads of one presence row
            // produce byte-identical observations regardless of how the DB returned the JSON array.
            classes: { value: [...r.classes].sort().join(","), grade: "observed" },
            ...(r.serveRadiusM !== undefined ? { serveRadiusM: { value: r.serveRadiusM, grade: "observed", unit: "m" } } : {}),
          },
          grade: "observed",
          provenance: provenanceOf("platform-suppliers", "commandagi.presence", r.supplierId, "platform-suppliers/1"),
        });
      }
      return { observations, warnings };
    },
  },

  {
    id: "platform-fulfilment",
    reads: "fulfilment",
    async read(ctx, req, nctx) {
      const rows = await require_(ctx.fulfilment, "fulfilment")({
        center: req.center,
        radiusM: req.radiusKm * 1000,
      });
      const warnings: string[] = [];
      const observations: GeoObservation[] = [];
      for (const r of rows) {
        if (!Number.isFinite(r.lat) || !Number.isFinite(r.lng)) {
          warnings.push(`fill ${r.tradeId} inherited no usable pin from either side`);
          continue;
        }
        observations.push({
          observationId: `fill:${r.tradeId}:${r.filledAt}`,
          entity: { kind: "fill", id: r.tradeId },
          occurredAt: r.filledAt,
          receivedAt: nctx.receivedAt,
          position: {
            point: geoPointOfLatLng(r, `fill ${r.tradeId}`),
            uncertainty: { horizontalM: r.radiusM ?? ORDER_PIN_UNCERTAINTY_M },
          },
          attributes: {
            // The market the trade cleared on — the fill's door, and the reason a SKU fill is now as
            // openable as a class fill. The resource class stays as a NAME for the mark, never as
            // the route: six instrument kinds have none.
            marketId: { value: r.marketId, grade: "observed" },
            instrument: { value: r.instrument, grade: "observed" },
            ...(r.resourceClass !== undefined
              ? { resourceClass: { value: r.resourceClass, grade: "observed" } }
              : {}),
            pinFrom: { value: r.pinFrom, grade: "observed" },
            // EXACT, in the market's own spelling, for the reason the supply and demand rows give:
            // a fill on a market whose tick is `0.01` has a price no whole-credit integer can hold,
            // and the `priceMinor: number` this replaced had to round it to draw it.
            qty: { value: r.qty, grade: "observed" },
            price: { value: r.price, grade: "observed", unit: r.currency },
          },
          // ESTIMATED, and this is the whole content of the layer's honesty: a fill holds no
          // geography, so the position is one of the two matched ORDERS' declared pins attributed to
          // the fill. The work may happen anywhere inside the radius that order declared, and the
          // parcel-shaped half of fulfilment has no coordinate at all (see {@link FulfilmentRow}).
          grade: "estimated",
          provenance: provenanceOf("platform-fulfilment", "commandagi.trades", r.tradeId, "platform-fulfilment/1"),
        });
      }
      return { observations, warnings };
    },
  },
];

// ─── WHERE A CLICK GOES — and the reason this function exists at all ─────────

/**
 * **THE ORDINARY PLATFORM SURFACES an economic mark can open. Closed, and none of them is a map.**
 *
 * The rule this enforces is the one the whole track hangs on: *the map never owns an order.* There
 * is no worldview order path, no worldview market API and no worldview-private detail view — a mark
 * on the globe is a picture of an object that already has a home, and clicking it goes to that home.
 *
 * The union is closed and every member names a surface that exists for reasons unrelated to this
 * package. `worldview.test.ts`'s control is exactly that: a member added here that named a
 * map-private route would have to be spelled, and the enumeration test would have to be edited to
 * accept it. An absence nobody can see is not a guarantee; a closed union somebody has to widen is.
 */
export type EconomicSurface =
  /** `/run/<id>` — the thread itself (its run), the same one the feed links to. */
  | "thread"
  /**
   * `/app/marketplace/markets/<marketId>` — the generic market door, keyed by the tape's own id.
   *
   * It replaced `"order"`, which named `/app/marketplace/orders/<id>` — a **commerce checkout**
   * order, with an order number, a shipping address and line items in cents, whose only writer mints
   * its id with `uid()`. A map mark carries a tape order id. Two disjoint id spaces sharing one
   * English word, so every supply and demand mark opened a 404 from the day those layers shipped.
   *
   * This surface is also what makes the instrument axis stop mattering: a market has an id whatever
   * it trades, so a `sku`, a `window`, an `entitlement`, a `synthetic` and an `external` mark are as
   * openable as a `class` one — which is what closes the fill layer's empty cell rather than
   * shrinking it.
   */
  | "market"
  /** `/devices/machine/<id>` — the machine, in the workbench's devices app. */
  | "embodiment"
  /**
   * `/app/marketplace/class/<rc>` — the market for one resource class.
   *
   * Still emitted, and by exactly one reader: a SUPPLIER advertises resource classes and no market
   * id, because `supplier_presence` records availability rather than a book.
   */
  | "resource-class";

/** One place a mark can open, as a SURFACE and a platform id — never as a URL. */
export interface EconomicOpen {
  readonly surface: EconomicSurface;
  /** The PLATFORM's id for the object. Never an id this package minted. */
  readonly id: string;
}

/**
 * Where an economic observation opens — zero, one or several ordinary surfaces.
 *
 * An ARRAY rather than an optional single value, because a supplier legitimately has several: they
 * advertise several resource classes and the actionable thing is the class market, not the person.
 * Deliberately NOT a link to the supplier's profile — a `supplier_presence` row is a live human
 * location, and turning a dot on a public-ish map into a person's page is a different product with a
 * different consent story.
 *
 * Returns `[]` for a non-economic observation (an aircraft, an earthquake), which is the honest
 * answer: those layers are situational, they project nothing the platform sells, and a click on one
 * has nowhere to go. It also returns `[]` for a compute region, which is a DIFFERENT `[]` — a viewer
 * expects a door there — so {@link noOpenReasonFor} states that one instead of leaving it as a blank.
 *
 * What it never returns is `[]` for a located ORDER or FILL. That was the state this rewrite found:
 * a fill opened the resource CLASS it cleared in, one of the seven `InstrumentRef` kinds has one, and
 * the other six therefore opened nothing. Both now open their market, which every instrument kind
 * has, and a mark that reaches here without one THROWS rather than returning the empty list back.
 *
 * It reads the OBSERVATION and never a table, so it is total, pure, and testable against exactly the
 * frames the readers above emit.
 */
export function openTargetsFor(obs: GeoObservation): readonly EconomicOpen[] {
  const e = obs.entity;
  if (!e) return [];
  switch (e.kind) {
    case "thread":
      return [{ surface: "thread", id: e.id }];
    case "order":
      // A RESTING ORDER OPENS ITS BOOK. There is no per-order platform page — the generic market
      // door is where `myOrders` shows an owner their own resting order — and the page that looked
      // like one belongs to `commerce_orders`. See {@link EconomicSurface}'s `"market"`.
      return [{ surface: "market", id: marketIdOf(obs, e.kind, e.id) }];
    case "embodiment":
      return [{ surface: "embodiment", id: e.id }];
    case "supplier": {
      // The classes attribute is the reader's own sorted, comma-joined list. Splitting it here rather
      // than carrying an array is what keeps `ObservedValue` a scalar, which is what makes an
      // observation comparable byte for byte across a recording and a live read.
      //
      // This is the ONE reader with no market id, and correctly so: `supplier_presence` says who is
      // online and what they are willing to fill, which is availability rather than a book.
      const raw = obs.attributes?.classes?.value;
      if (typeof raw !== "string" || raw.length === 0) return [];
      return raw.split(",").map((rc) => ({ surface: "resource-class" as const, id: rc }));
    }
    case "fill":
      // A FILL OPENS THE MARKET IT CLEARED ON, and `GET /markets/:id` lists it back to its own
      // counterparty in `myFills`, by trade id. It used to open the resource CLASS, which only
      // `{kind:"class"}` has — so a SKU fill, a window fill, an entitlement fill, a synthetic fill
      // and an external fill all opened nothing at all. The class is still the mark's NAME; it is no
      // longer its route.
      return [{ surface: "market", id: marketIdOf(obs, e.kind, e.id) }];
    default:
      // Includes `facility` — see {@link noOpenReasonFor}, which is where that absence is STATED
      // rather than left as a silence indistinguishable from an unhandled kind.
      return [];
  }
}

/**
 * The market a located economic mark came off, or THROW naming the mark.
 *
 * `marketId` is required on `DemandRow`, `SupplyRow` and `FulfilmentRow`, so every reader that emits
 * an order or a fill emits this attribute. An absent one is therefore a wiring fault, and the repo's
 * no-fallbacks rule applies exactly here: returning `[]` would render as *this trade has nowhere to
 * go*, which is the sentence indistinguishable from the defect this function was rewritten to fix.
 */
function marketIdOf(obs: GeoObservation, kind: string, id: string): string {
  const v = obs.attributes?.marketId?.value;
  if (typeof v !== "string" || v.length === 0) {
    throw new Error(
      `worldview: the ${kind} observation for ${id} carries no marketId attribute — every located ` +
        `order and fill comes off a market tape, so a mark without one is a reader that dropped it`,
    );
  }
  return v;
}

/**
 * **WHY A MARK HAS NO DOOR — because `[]` alone is a silence, and a silence is not an answer.**
 *
 * `WorldviewSurface` guards its click-through block on `openTargetsFor(...).length > 0`, so an empty
 * list renders nothing at all. That is the right outcome for an earthquake or an aircraft: nobody
 * expects to buy one, and a line saying so would be noise on every situational layer.
 *
 * It is the WRONG outcome for the platform's own compute capacity, where a viewer reasonably expects
 * a door and gets an unexplained blank. So this names the one economic case, and it returns a CODE
 * rather than a sentence — the surface that renders it is the one that can translate it, and a
 * portable package must not hold English.
 *
 * `undefined` means either *this mark has a door* or *nobody would expect one*. The union is closed,
 * so a new stated absence has to be spelled here and the renderer's switch has to grow a case.
 */
export type NoOpenReason =
  /**
   * A compute region has no platform page. The devices app shows the VIEWER'S OWN machines and
   * takes no `searchParams` at all; the previous `region` surface linked there with the region in a
   * query the destination never read, so every datacentre mark opened the same page under a
   * different label. Verified by search: the only `region` search param under `deployments/platform/cloudflare/web-app-worker/src/routes/app`
   * is `class/[rc]?region=`, which needs a resource class this mark does not have.
   */
  "compute-region-has-no-surface";

export function noOpenReasonFor(obs: GeoObservation): NoOpenReason | undefined {
  if (obs.entity?.kind === "facility") return "compute-region-has-no-surface";
  return undefined;
}

/** A thread's origin pin is a place its owner named. City-block scale, declared rather than measured. */
export const ACTIVITY_PIN_UNCERTAINTY_M = 500;

/** An order with no declared radius gets the same declared floor, for the same reason. */
export const ORDER_PIN_UNCERTAINTY_M = 500;

/**
 * WHERE THE PLATFORM'S COMPUTE REGIONS ARE.
 *
 * A gazetteer, and it exists because the survey behind this work found something worth writing down:
 * **`Region` is a string enum in `packages/domain/core/src/types.ts` and there is no region → coordinate
 * table anywhere in the tree.** So a compute layer either invents coordinates at a call site — the
 * failure `GEO_PARITY.md` §1.2 catalogues — or declares them once, with a stated extent and a stated
 * grade. This is the second.
 *
 * The coordinates are the metro areas the vendors themselves publish for each region, and the radius
 * is the honest extent of that claim: a cloud region is several availability zones spread across a
 * metropolitan area, so 60 km is the scale of the thing, not an error bar on a survey. Every
 * observation built from it is graded `estimated` and the layer's `limits` says so.
 */
export const COMPUTE_REGION_GAZETTEER: Readonly<
  Record<string, { readonly point: GeoPoint; readonly radiusM: number }>
> = {
  // GCP, per Google's published region table.
  "us-central1": { point: { lat: 41.262, lon: -95.861 }, radiusM: 60_000 }, // Council Bluffs, Iowa
  "us-east1": { point: { lat: 33.196, lon: -80.013 }, radiusM: 60_000 }, // Moncks Corner, South Carolina
  "europe-west4": { point: { lat: 53.436, lon: 6.857 }, radiusM: 60_000 }, // Eemshaven, Netherlands
  "asia-southeast1": { point: { lat: 1.352, lon: 103.82 }, radiusM: 60_000 }, // Singapore
  // AWS, per Amazon's published region table.
  "us-west-2": { point: { lat: 45.84, lon: -119.29 }, radiusM: 60_000 }, // Boardman, Oregon
};

/** One reader by id, or `undefined`. The registry names an id; this resolves it. */
export function platformReaderFor(id: PlatformReaderId): PlatformReader | undefined {
  return PLATFORM_READERS.find((r) => r.id === id);
}

/**
 * The context function a reader needs, or THROW naming it.
 *
 * A missing function is a caller that cannot serve this reader here — a wiring fault — and it becomes
 * a recorded `error` on the frame, which `assessSource` grades `failing`. What it must never become
 * is an empty observation list, because that reads as "there is no demand anywhere".
 */
function require_<T>(fn: T | undefined, name: keyof PlatformReadContext): T {
  if (fn === undefined) {
    throw new Error(
      `worldview: this platform read context supplies no ${String(name)}() — a reader with no read path ` +
        `would produce an empty layer, which is indistinguishable from "there is nothing there"`,
    );
  }
  return fn;
}
