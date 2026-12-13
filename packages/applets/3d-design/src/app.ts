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
/** 3d-design — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "3d-design",
  icon: "cube",
  href: "/app/3d-design",
  gate: { kind: "always" },
  category: "build",
  // 3D's own document (a `.3d.tsx`: the document is code), plus the ways a foreign solid arrives: an import,
  // whose edits are written to a new `.3d.tsx` beside it.
  opens: [
    // PRIMARY: 3D Design is where a `.3d.tsx` lands when nobody has said otherwise. Without a declared
    // owner the default fell to whichever app sat earlier in the composed registry array.
    { kind: "3d", capability: "own", primary: true },
    // PRIMARY for now, and deliberately not the CAD app. A `.step` is mechanical data and CAD is its
    // natural long-term home, but CAD's surface is a placeholder today — making it the owner would
    // route every STEP import to a page that says it is not built. Revisit when that surface ships.
    { kind: "cad", capability: "import", primary: true },
    // PRIMARY since 3D Studio started claiming meshes too (a `.glb` is exactly what a sculpt/paint
    // session acts on). A mesh still lands HERE by default — the same answer `3d` gives —
    // and Studio is one "Open with" away. Undeclared, the winner would have been whichever app sat
    // earlier in the composed registry array, which is the ambiguity `make check-openers` exists to
    // catch and which it caught the moment the second claimant appeared.
    { kind: "model", capability: "import", primary: true },
    // The machine's side of the one 3D app (docs/wave-g.md, owner decision 2): a machining setup opens in its
    // CAM mode and a slicing setup in its slicing mode, both on the machine's digital twin.
    // A molecule (`.pdb`, `.mol`, `.sdf`, …) is imported into a scene (the chemistry studio is gone, §4).
    { kind: "chem-structure", capability: "import", primary: true },
    { kind: "cam", capability: "own", primary: true },
    { kind: "slice", capability: "own", primary: true },
    // A study of a part (`.study.tsx`) opens in the study mode: the part it names, its fixtures, loads and results.
    { kind: "study", capability: "own", primary: true },
  ],
} as const;
