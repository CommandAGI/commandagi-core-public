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
/** projects — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "projects",
  icon: "compass",
  href: "/app/projects",
  gate: {kind: "always"},
  category: "core",
  // The extension claim is what turns opening a `.project.tsx`, or a `.task.tsx` (a task is a file type of Projects,
  // not an app: docs/home.md), into navigation rather than a download.
  opens: [{ kind: "project", capability: "own" }, { kind: "task", capability: "own" }],
} as const;
