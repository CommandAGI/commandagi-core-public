// @commandagi/app-cloud-architect — the Cloud Architect applet's server-safe half.
//
// The applet's schema is DNA for a DEPLOYABLE SYSTEM (model.ts) — infra, services, connections,
// environments. Two sources populate it today: a Terraform project (hcl.ts) and a Mermaid class
// diagram (uml.ts); diff.ts compares any two systems (typically current vs. a fresh import) and
// applies the result WITHIN the schema, never against live infrastructure. Everything that decides
// WHAT the diagram says — the parse/import, the resource graph, the layout, the plan diagnostics, the
// provider registry, the diff — is React-free and lives here, so the api worker's agent tools answer
// questions about a project with exactly the code the canvas draws from, rather than a second
// implementation that drifts. Only the canvas and its panels stay in deployments/platform/cloudflare/web-app-worker.
//
// Engine in `packages/applets/<id>`, React in the route tree: docs/operations/REPO_LAYOUT.md, enforced by
// scripts/checks/check-app-layout.mjs.
export * from "./model";
export * from "./hcl";
export * from "./uml";
export * from "./diff";
export * from "./arrange";
export * from "./plan";
export * from "./providers";
export * from "./sample";
