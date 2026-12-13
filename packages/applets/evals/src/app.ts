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
/** evals — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "evals",
  icon: "chart",
  href: "/app/evals",
  gate: { kind: "always" },
  category: "core",
  // An eval and a metric are DOCUMENTS in code: `<name>.eval.tsx` carries the declaration and its
  // cases, `<name>.metric.tsx` carries what to measure. This app is what opens them, which is what makes
  // `/app/evals/<node>` their address and puts them in "Open with" like any other file.
  // Both open natively: `/app/evals/<node>` resolves an eval (its cases, leaderboard, run history) or
  // else a metric (its fields), each edited beside its code.
  opens: [
    { kind: "eval", capability: "own" },
    { kind: "metric", capability: "own" },
  ],
} as const;
