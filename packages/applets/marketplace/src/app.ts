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
// ── Why Marketplace is an app, and why "it is public" was never a reason it could not be ──────────
//
// This row was refused once, on the grounds that `/marketplace` is deliberately public and `AppGate`
// cannot express "public". **That was wrong on the facts**, and the mistake is worth recording because
// the sentence that produced it is still quotable: `AppGate.always` was documented as "every signed-in
// user". It is not — `appAvailable` returns true for `always` with no viewer check at all. The gate
// decides whether a TILE is offered; whether a ROUTE needs a session is `deployments/platform/cloudflare/web-app-worker/src/lib/routeAuth.ts`,
// and they are different axes.
//
// The proof was already in the tree: `files` is an `always` app whose home renders for a signed-out
// visitor — "a signed-out visitor's home IS the recommendation rail", server-rendered so a crawler
// receives it. Anonymous visitors are not user rows, but they are not anonymous either: middleware
// stamps a stable `cagi_vid` that their view history and eventually their account are keyed on. A public applet is therefore an ordinary applet.
//
// It has no `documents`: an offering is a marketplace record, not a Drive node, so nothing opens "in
// Marketplace". And no `settings` — what a seller configures belongs to the seller console.
export const APP = {
  id: "marketplace",
  icon: "bag",
  href: "/app/marketplace",
  gate: { kind: "always" },
  category: "core",
} as const;
