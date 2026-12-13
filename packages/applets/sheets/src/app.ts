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
/** sheets — registered in the app catalog; see docs/operations/REPO_LAYOUT.md for what a package holds. */
export const APP = {
  id: "sheets",
  icon: "grid",
  href: "/app/sheets",
  gate: { kind: "always" },
  category: "build",
  // The grid is native to a workbook in code (`.sheet.tsx`); every other tabular format is a conversion INTO it. Note `csv`
  // and `dataset` are deliberately NOT claimed here as `view` — Data owns the non-destructive read of
  // both, and Sheets offering to rewrite a CSV as a workbook must never outrank that.
  opens: [
    { kind: "workbook", capability: "own" },
    { kind: "spreadsheet", capability: "import" },
    { kind: "csv", capability: "import" },
    { kind: "json", capability: "import" },
  ],
  // The folder under the first-party templates root holding this app's templates — real, public
  // `.sheet.tsx` workbooks in CommandAGI's own Drive, offered in the launcher's New row beside the blank
  // (packages/domain/core/src/app-templates.ts; seeded from `templates/sheets` by
  // commandagi drive push <env> templates --to cloud://home/user-commandagi/templates). Native kinds only, and for this app that matters twice over: a
  // `.csv` template would be copied and then rewritten as a workbook on first save.
  templates: "sheets",
} as const;
