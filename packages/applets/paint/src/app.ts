// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG
// rather than a cycle. See docs/architecture/platform/APPLET_SPEC.md §2.
/** paint — the brush-stroke editor; registered in the app catalog. */
export const APP = {
  id: "paint",
  icon: "brush",
  href: "/app/paint",
  gate: { kind: "always" },
  category: "build",
  // The one bitmap 2D app (docs/wave-g.md, owner decision 4: photo folds into paint). A `.paint.tsx` is the
  // brush-stroke layer stack; an `.img.tsx` is the photo mode's layer stack, and an ordinary bitmap opens in the
  // photo mode as an IMPORT, so the first save is an `.img.tsx` beside it that names it, never a flatten over it.
  opens: [
    { kind: "paint", capability: "own", primary: true },
    { kind: "photo", capability: "own", primary: true },
    { kind: "image", capability: "import", primary: true },
  ],
} as const;
