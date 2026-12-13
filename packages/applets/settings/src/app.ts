// THE APP'S OWN DECLARATION — this app's row in the platform catalog, owned by the app.
//
// `packages/appkit/apps-registry/src/apps.ts` composes these declarations into `APPS`; core holds the MODEL
// and none of the rows. An app is added by adding a package, so the registry cannot drift from the
// package set.
//
// No imports on purpose: `as const` gives the literal types `AppDef` needs, and core types the object at
// the composition site. That is what keeps this a ZERO-dependency package and core → app-* a clean DAG
// rather than a cycle.
//
// ── Why Settings is an app ─────────────────────────────────────────────────────────────────────────
//
// It always was one, everywhere except the catalog. `/app/settings` is an auth-gated console surface
// with its own route tree, its own header, its own tab bar and a workspace switcher; the semantic icon
// key `settings` was already registered in `deployments/platform/cloudflare/web-app-worker/src/lib/appUi.tsx`; and Settings → Apps → `<app>`
// (docs/product/SETTINGS_ROUTING.md § "Apps") is a surface whose rows are app ids. The one thing it did
// not have was a row of its own, which made it the single console destination the app model could not
// describe — and an unstated exception is how the `/app/<segment>` grammar quietly stops being a
// grammar. This is the iOS shape, and it is the shape the product already had: Settings is an app you
// open, not a mode the shell is in.
//
// It has no `documents` (nothing in the Drive opens "in Settings") and no `settings` of its own —
// Settings is where an app's settings are shown, never a thing that has any. An app's own preferences
// are declared on that app (`settings: ["user"]` on Files, Code, Email), which is what keeps a row from
// being captioned differently from the app it configures.
export const APP = {
  id: "settings",
  icon: "settings",
  href: "/app/settings",
  gate: { kind: "always" },
  category: "core",
} as const;
