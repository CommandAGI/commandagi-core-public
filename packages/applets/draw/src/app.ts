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
/** draw — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "draw",
  icon: "pencil",
  href: "/app/draw",
  gate: {kind: "always"},
  category: "build",
  // Draw is the 2D SUBSTRATE: it owns the universal op-graph and the `drawing` document over it.
  //
  // It does NOT open `paint`: app-paint owns that kind. One kind, one owner.
  //
  // `image` stays an import because it is a different claim: placing a bitmap INTO a drawing is
  // Draw's own feature, not a thinner copy of the bitmap app's, which remains the primary opener for a bitmap.
  // `nest` is its nesting mode: flat parts on sheets (docs/wave-g.md, owner decision 2).
  opens: [
    { kind: "drawing", capability: "own" },
    { kind: "nest", capability: "own", primary: true },
    { kind: "image", capability: "import" },
  ],
} as const;
