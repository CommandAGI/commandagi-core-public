// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// `packages/appkit/apps-registry/src/apps.ts` composes every applet's declaration into `APPS`; core holds the
// MODEL (`AppDef`), not the rows. No count here: this line said "51" for months while the registry
// held 69, and a census repeated in fifty headers is fifty things to get wrong.
// An app is added by adding a package, so the registry cannot drift from the package set.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG
// rather than a cycle.
// The Geoeconomics app — an interactive map-based geoeconomic modeling workbench (globe + layers +
// scenarios + models + simulations), everything-is-a-file, mounted inside the shared shell.
export const APP = {
  id: "geoeconomics",
  icon: "globe",
  href: "/app/geoeconomics",
  gate: {kind: "always"},
  category: "build",
  opens: [{ kind: "geo-project", capability: "own" }],
} as const;
