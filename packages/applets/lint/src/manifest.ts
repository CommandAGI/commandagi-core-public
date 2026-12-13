// THE APP'S OWN MANIFEST — this app's declaration against the app contract
// (docs/architecture/platform/APP_CONTRACT.md), owned by the app rather than by a shared file in core.
//
// `packages/domain/core/src/first-party-apps.ts` composes these; `appDefFromManifest` projects each one into
// the same catalog the static registry feeds, so a code app and a route tile are one kind of thing.
import type { AppManifest } from "@commandagi/primitives/app-manifest";

export const MANIFEST: AppManifest = {
  id: "lint",
  label: "Lint",
  icon: "check",
  version: "0.1.0",
  // No `runtime` field: that enum is gone, and the tier is READ OFF the entrypoint below
  // (`entrypointRuntime` — a `bundled:` ref is a WASI module, so this app is still the `wasi`
  // dogfood). It was a hand-written second spelling of what the next line already says.
  // A PLATFORM-SHIPPED binary (`bundled:<name>`), not a file in this app's Drive dir: cagi-lint is
  // compiled into the worker. Before this scheme the run harness told the two apart with
  // `if (manifest.id === "lint")` — an app id standing in for "where do these bytes come from".
  entrypoint: "bundled:cagi-lint",
  capabilities: [{ kind: "dir", target: "${arg:path}", access: "read" }],
  tools: [
    {
      name: "lint",
      description: "Run cagi-lint over a Drive dir and report errors/warnings.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string" } },
      },
    },
  ],
  gate: "always",
  category: "build",
  author: "commandagi",
  opens: [],
  description:
    "Serverless lint (cagi-lint WASI) over a Drive dir — the first-party dogfood of the app contract.",
  // The layout dogfood (docs/architecture/platform/SERVERLESS_APPS.md §1): lint is a COMPOSITION — the OS's own Drive
  // browser on the left picking what to lint, the app's own sandboxed UI in the focus region. It is
  // deliberately the smallest layout that exercises both a native in-pane surface and an app-supplied
  // one, so the renderer has real coverage rather than only synthetic manifests.
  layout: {
    panes: [
      {
        id: "files",
        title: "Files",
        icon: "folder",
        region: "left",
        scope: "app",
        order: 0,
        source: { kind: "drive", path: "${cwd}" },
      },
      {
        id: "report",
        title: "Lint",
        region: "main",
        scope: "app",
        order: 0,
        source: { kind: "iframe" },
      },
    ],
  },
};
