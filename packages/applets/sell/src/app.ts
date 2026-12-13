// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG.
//
// ── The seller console ────────────────────────────────────────────────────────────────────────────
//
// Create a listing over an agent, a skill, a thread or a device; watch earnings and the trend; export
// the ledger; register a device; satisfy the provider compliance steps. A real workspace, and it had no
// catalog row — so nothing could caption it, gate it, give it a settings row, or describe it to an
// agent.
//
// It stayed off the registry on one honest hesitation: a registry row IS a tile on the home grid, and a
// console you cannot use until you have onboarded is a poor tile. What settles it is that the product
// says otherwise about itself — `lib/nav.ts` describes exactly TWO front doors, "take command" and
// "get paid", and this is the second one. A front door that is missing from the launcher is not being
// tactful, it is being hidden. `ProviderOnboarding` is the page's own first screen, which is what a
// front door for someone who has not started should be.
//
// Ungated (`always`) rather than opt-in for the same reason: `worker`'s `optIn` gate exists because the
// Work nav has always been conditional on a switch the viewer flipped. Selling has no such switch —
// starting IS opening this app.
export const APP = {
  id: "sell",
  icon: "credit",
  href: "/app/sell",
  gate: { kind: "always" },
  category: "core",
} as const;
