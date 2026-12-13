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
// Files — the node browser, and an ORDINARY app: it holds no privileged route (docs/product/APP_URLS.md
// §1.2). It is still the workspace's dir-view PRIMITIVE (the same RefTileCard/DirTileGrid every home,
// Apps dir, and artifact index renders through — docs/product/VIEW_CONFIG.md), and the personal Home
// is simply its ROOT node rendered with `view:"home"`. Product word: "Files". The storage subsystem
// keeps the name "drive" (`/platform/v1/app/drive`, `drive_files`, `DriveFile`) — product copy changes,
// infrastructure vocabulary does not.
export const APP = {
  id: "files",
  icon: "drive",
  href: "/app/files",
  gate: { kind: "always" },
  category: "core",
  // Files claims every node because it IS the node browser — `by: "any"` is the app being what it is,
  // not a catch-all. The personal Home is this same root node rendered with `view:"home"`.
  // Files opens a DIRECTORY natively — that is what browsing is — and `browser` is what makes it the
  // universal floor for everything else. Two statements, because they are two different facts: the
  // folder edge is why Files wins the default for a directory, and the flag is why it appears last in
  // "Open with" for a `.3d.tsx` it cannot edit. This replaced `documents: {by:"any"}` AND the hardcoded
  // `"files"` append in appRoutes — two spellings of the floor, only one of which ever ran.
  // PRIMARY: Code opens a folder natively too (a project root), so without a declared owner the
  // default fell to array position — and it happened to be Files only because Files sits earlier in
  // the composed registry. A directory belongs to the file browser; Code stays in "Open with".
  opens: [{ kind: "folder", capability: "own", primary: true }],
  browser: true,
  settings: ["user"],
} as const;
