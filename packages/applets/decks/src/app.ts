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
/** decks — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "decks",
  icon: "layers",
  href: "/app/decks",
  gate: { kind: "always" },
  category: "build",
  opens: [{ kind: "deck", capability: "own" }],
  // The folder under the first-party templates root holding this app's templates — real, public
  // `.deck.tsx` decks in CommandAGI's own Drive, offered in the launcher's New row beside the blank
  // (packages/domain/core/src/app-templates.ts; authored by scripts/author-app-templates.ts and seeded by
  // commandagi drive push <env> templates --to cloud://home/user-commandagi/templates). A deck is the canonical case for a template: the structure IS the
  // value, because the hard part of a presentation is knowing which slides to have.
  templates: "decks",
} as const;
