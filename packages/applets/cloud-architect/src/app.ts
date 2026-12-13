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
// Cloud Architect — an infrastructure-as-code workbench centered on Terraform (.tf) files, projected
// into a live architecture diagram + resource tree + inspector. Connects to AWS / Google Cloud / Azure
// / Cloudflare / … so agents can plan and apply real infrastructure.
export const APP = {
  id: "cloud-architect",
  icon: "building",
  href: "/app/cloud-architect",
  gate: {kind: "always"},
  category: "build",
  // Folder-rooted like Code: the node is the stack's root folder, and the `.tf` files directly inside
  // it are the source of truth.
  //
  // A TERRAFORM STACK is the native claim; a plain folder is only `view`. While `folder` was the only
  // directory kind this row said `native`, which meant Cloud Architect claimed EVERY directory in the
  // Drive as fully as Code did — it sat in the "Open with" menu of a photo album and tied with Code for
  // the default on a stack. A stack IS the `.tf` files in a directory (Terraform ships no manifest), so
  // that is exactly what `resolveFolderKind`'s marker answers.
  opens: [
    { kind: "terraform-stack", capability: "own" },
    { kind: "folder", capability: "view" },
  ],
} as const;
