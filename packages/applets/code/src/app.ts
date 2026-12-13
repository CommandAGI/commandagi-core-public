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
// The Code app — a web VS-Code-lite for folder projects, and the CodeMirror editor for individual
// text and code files. Folder projects keep their file tree; a file opens as one editable document.
export const APP = {
  id: "code",
  icon: "code",
  href: "/app/code",
  gate: {kind: "always"},
  category: "build",
  // A code file is the source being edited. Kinds with dedicated editors keep those owners; these
  // are the plain text kinds the CodeMirror editor can read and save directly.
  opens: [
    { kind: "code", capability: "own" },
    { kind: "html", capability: "own" },
    { kind: "markdown", capability: "own" },
    { kind: "text", capability: "own" },
    { kind: "json", capability: "own" },
    { kind: "yaml", capability: "own" },
    { kind: "folder", capability: "own" },
    // A REPOSITORY is a folder with a `.git` in it, and Code is what opens one. The generic `folder`
    // edge above already covers it, so this row is not what makes a repo openable — it is what makes
    // Code the app that OWNS the kind, so `make check-openers` can tell "a repo opens here" apart from
    // "a repo happens to be a folder and folders open somewhere".
    { kind: "repo", capability: "own" },
    // The project namespace's own documents. Code owns them because Code is where they are worked on —
    // an issue open beside the file it is about is the whole reason they are tabs and not a modal.
    // They keep a `text` surface in the taxonomy as the floor, so the bytes stay readable on a host
    // that does not mount Code at all.
    { kind: "issue", capability: "own" },
    { kind: "run", capability: "own" },
  ],
  // Personal only — these configure how the surface behaves for the person driving it.
  settings: ["user"],
} as const;
