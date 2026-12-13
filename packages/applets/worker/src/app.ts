// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG.
//
// ── THE ONE PLACE YOU PARTICIPATE IN THE MARKET AS SUPPLY ─────────────────────────────────────────
//
// You, holding your phone: go online with a location and a service radius, get notified when work lands
// near you, accept it, with the phone's camera and microphone as the eyes and ears on what is actually
// happening. And — since 2026-09-10 — the same console for every OTHER kind of supply the account
// offers: the GPU VM you rent out, the seat on a machine you keep signed in, the arm in your garage.
//
// ── This has moved twice. Both moves are load-bearing, and so is the difference between them ──────
//
// It was briefly the GENERIC worker console beside an equally generic `jobs` BOARD — a list of every
// resource class in the market, which made you filter your way back to the hardware you already own,
// then leave for a different app to look at that hardware. The `jobs` app is gone and is not coming
// back; `supplyClasses.test.ts` asserts it does not exist.
//
// The correction after it mounted the supply console INSIDE Computers and Robots, scoped by resource
// class, on the principle that supply lives where the thing lives. That was right about a BOARD and
// wrong about a CONSOLE, and the shape of what was mounted is the evidence: a fleet app's page is a
// DIRECTORY of nodes, and this was the only thing on it that was not a node affordance. Three of its
// four parts are not about a machine at all — presence is ACCOUNT-wide (`/me/presence` carries ONE
// `classes` array, and splitting the editor in two meant every save had to carry the other app's
// classes through or silently take your robots offline), workforce membership is ACCOUNT-wide, and
// posting a job is DEMAND. The fourth, a located bid, names a resource CLASS and a PLACE and never a
// machine: `acceptJob` takes no embodiment id, so there was never any per-machine state for a fleet
// app to share.
//
// So supply lives HERE, once, and what lives where the thing lives is the thing itself — a machine's
// tile, carrying Publish and every other verb a node has. The class chips in the console are grouped
// by the app that browses that kind and each group links to it, which is the honest half of an answer:
// see `deployments/platform/cloudflare/web-app-worker/src/components/market/JobBoard.tsx` for the part of the old objection this does NOT
// answer, and
// `docs/records/decisions/2026-09-10-a-fleet-app-is-a-directory-the-supply-console-is-not.md` for the
// branches rejected.
//
// The whole app is worker-gated, because there is nothing else in it. Computers and Robots stay
// `always`-gated and ungated by worker mode: owning a computer is not opting into selling its time,
// and now nothing on those pages asks.
export const APP = {
  id: "worker",
  icon: "hand",
  href: "/app/worker",
  gate: { kind: "optIn", key: "worker" },
  category: "core",
} as const;
