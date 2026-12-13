// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// `packages/appkit/apps-registry/src/apps.ts` composes these declarations into `APPS`; core holds the MODEL
// and none of the rows. An app is added by adding a package, so the registry cannot drift from the
// package set.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG
// rather than a cycle.
//
// ── HOLDINGS ──────────────────────────────────────────────────────────────────────────────────────
//
// Every position this account holds: a holding in a signed bargain, on either side of it. A position
// is what a contract LEAVES BEHIND — the customer's right to performance, the provider's duty to
// perform, the receivable that duty will be paid on — and the twelve arrangements the platform
// recognizes are all made of one set of terms (`packages/domain/core/src/contract-position.ts`).
//
// The surface existed for a day with no catalog row, which meant it was reachable only by typing the
// URL: nothing could caption it, nothing could gate it, "Open with" and the agent's opener resolution
// could not see it. A surface a person cannot navigate to is not shipped.
//
// ── The three fields that are ABSENT, and why ─────────────────────────────────────────────────────
//
// `opens` — a position is a D1 record reached through the api worker, never a Drive node. There is no
// `.position` file kind, so `/app/positions/<node>` addresses nothing and the route tree's `[id]`
// segment is a position ID rather than a node URL (docs/product/APP_URLS.md §5e: absent `opens` means
// the app has no document concept, which is the majority of the registry and the grammar applied
// rather than an exception carved out).
//
// `settings` — there is nothing a holder configures. What a position ADMITS is its transfer policy,
// and that is a term of the signed bargain, not a preference: a setting that could widen it would be
// one party editing the other's bargain after signature.
//
// `folder` — Holdings is a front-page surface, not a developer or admin one. `sell` makes the same
// call for the same reason: the money surfaces are what the product is, and a front door missing from
// the launcher is hidden rather than tactful.
//
// ── Why `always`, and why `core` ──────────────────────────────────────────────────────────────────
//
// The gate decides whether a TILE is offered; whether a ROUTE needs a session is
// `deployments/platform/cloudflare/web-app-worker/src/lib/routeAuth.ts`, a different table on a different axis (see
// packages/applets/marketplace/src/app.ts, where reading the two as one axis produced a wrong refusal).
// Holdings has no opt-in switch behind it and no staged-release key: an account that has signed
// nothing simply holds nothing, and an empty Holdings page is the honest answer for a person who has
// not yet transacted — not a reason to hide where their holdings will appear.
//
// `core` rather than `build`: this is a record of what you are owed and what you owe, the same
// category `marketplace` and `sell` sit in. `build` is where you make something.
export const APP = {
  id: "positions",
  // The balance scale — what you are owed against what you owe. `credit` is the money surfaces'
  // (`sell`, admin spend/commerce) and would say "a payment happened"; a position is the promise that
  // outlives the payment, on both sides at once.
  icon: "scale",
  href: "/app/positions",
  gate: { kind: "always" },
  category: "core",
} as const;
