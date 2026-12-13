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
// Data opens a fresh CSV in the query/profile workbench — a consumer-facing entry point for
// exploratory data analysis without first knowing they must manufacture a dataset in Files.
export const APP = {
  id: "data",
  icon: "chart",
  href: "/app/data",
  gate: {kind: "always"},
  category: "build",
  // Data reads tabular sources WITHOUT rewriting them, which is why `csv` is `view` and not `import`.
  // That capability is load-bearing: it is what makes Data — not Sheets — the default opener for a
  // `.csv`, and it is the case that proved `import` must rank below `view` rather than above it.
  opens: [
    { kind: "database", capability: "own" },
    { kind: "dataset", capability: "own" },
    { kind: "csv", capability: "view" },
  ],
} as const;
