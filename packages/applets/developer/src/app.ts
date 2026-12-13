// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG.
//
// ── The Developer portal, in the Developer folder ─────────────────────────────────────────────────
//
// One page for building on CommandAGI (docs/wave-j.md item 20): API keys (a full CRUD workspace over a
// real record, scoped to projects), the docs, the SDK and MCP. It replaced the "API keys" app; the
// account menu's "API keys" link lands on its keys section.
//
// The folder is why it is an app and not a front-page tile: `AppDef.folder` is how the app model says
// GROUPED, NOT LOOSE, so this lands in `developer` rather than beside Threads and Files on a phone.
//
// Not a Settings tab: Settings holds PREFERENCES. A key is a record you create, name, scope, rotate and
// revoke, with its own list and its own detail — the shape of every app in the registry, not of a toggle.
export const APP = {
  id: "developer",
  icon: "plug",
  href: "/app/developer",
  gate: { kind: "always" },
  category: "build",
  folder: "developer",
} as const;
