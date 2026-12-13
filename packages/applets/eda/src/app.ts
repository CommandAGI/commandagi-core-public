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
/** eda — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "eda",
  icon: "wrench",
  href: "/app/eda",
  gate: {kind: "always"},
  category: "build",
  // A circuit is code: `<name>.sch.tsx` and the board `<name>.pcb.tsx` (docs/formats.md). Loose KiCad members are
  // imports: their first save writes the circuit in code under a collision-safe name, never over the source.
  // `eda-source` has no built-in reader, so this import edge IS where a `.kicad_pcb` opens.
  opens: [
    { kind: "eda", capability: "own" },
    { kind: "eda-source", capability: "import" },
  ],
} as const;
