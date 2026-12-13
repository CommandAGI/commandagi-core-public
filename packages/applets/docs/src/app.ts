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
/** docs — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "docs",
  icon: "doc",
  href: "/app/docs",
  gate: { kind: "always" },
  category: "build",
  // Markdown is an IMPORT, not a view: opening `.md` here converts it into blocks. That capability is
  // exactly what keeps a `.md` in the text editor by default — an import never pre-empts a reader the
  // platform already has.
  opens: [
    { kind: "richtext", capability: "own" },
    { kind: "markdown", capability: "import" },
  ],
  // The folder under the first-party templates root holding this app's templates — real, public
  // `.page.tsx` pages in CommandAGI's own Drive, offered in the launcher's New row beside the blank
  // (packages/domain/core/src/app-templates.ts; seeded from `templates/docs` by
  // commandagi drive push <env> templates --to cloud://home/user-commandagi/templates). Only NATIVE kinds belong there: a template is instantiated by
  // COPY, so a page template is a `.page.tsx`, never a `.md`.
  templates: "docs",
} as const;
