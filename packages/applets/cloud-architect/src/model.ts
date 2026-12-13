// The Cloud Architect schema — the DNA for a DEPLOYABLE SYSTEM: the resources it provisions, the
// typed relations between them, and the environments it runs in. Terraform (`.tf`, HCL) and UML
// (Mermaid class diagrams) are both just SOURCES that populate this same schema — the architecture
// diagram, the resource tree, the inspector and the diff are all PROJECTIONS of it (same substrate
// philosophy as every other CommandAGI editor). Nothing here touches the network — a system is a bag
// of typed values; deriving one from a source is pure.
//
// Scope, on purpose: this is DNA for deployable systems — infra, services, connections, environments —
// not a universal substrate for every graph in the platform (the editors' op-graph, a `.graph.json`
// knowledge graph over files). See docs/records/decisions/2026-09-09-cloud-architect-schema-is-deployable-systems-not-everything.md
// for why, and what would make a broader convergence earned later.

import {
  type ResourceRef,
  formatResourceRef,
  parseResourceRef,
  sameResource,
  sameRevision,
} from "@commandagi/primitives";

// Re-exported so every consumer of this schema reaches for ONE identity type rather than importing
// `@commandagi/core` directly for it — the schema owns how its resources are addressed.
export type { ResourceRef } from "@commandagi/primitives";
export { formatResourceRef, parseResourceRef, sameResource, sameRevision };

/** A cloud platform an infrastructure resource belongs to, inferred from its Terraform provider prefix. */
export type CloudProvider =
  | "aws"
  | "gcp"
  | "azure"
  | "cloudflare"
  | "kubernetes"
  | "github"
  | "datadog"
  | "other";

/** A single `.tf` source file in a Terraform-rooted project. */
export interface TfFile {
  /** Path relative to the project root (e.g. `network.tf`). */
  path: string;
  /** Raw HCL text — the editable source of truth. */
  text: string;
}

/** One typed value attached to a resource. Generalizes both HCL's flattened `key = value` pairs
 *  (type unknown, value a best-effort string) and a UML class's typed fields (`name : Type`). */
export interface ResourceAttribute {
  name: string;
  /** Declared type, when the source carries one (a UML field's type; Terraform rarely does). */
  type?: string;
  /** Literal or default value, when the source carries one. */
  value?: string;
}

/** Where a resource came from — kept for jump-to-source and for the diff's identity-matching passes. */
export type ResourceOrigin =
  | {
      source: "terraform";
      file: string;
      /** 1-indexed line where the block header sits. */
      line: number;
      /** Which HCL block kind produced it — a fact about the SOURCE, not the resource's identity. */
      blockKind: "resource" | "data" | "module";
      /** Raw body text between the braces (for the inspector's "source" view). */
      body: string;
    }
  | {
      source: "uml";
      format: "mermaid-classDiagram";
      /** 1-indexed line of the class declaration in the imported diagram text. */
      line: number;
      /** The stereotype text as written (`<<Service>>` → `"Service"`), when the diagram declared one. */
      stereotype?: string;
    }
  | { source: "manual" };

/**
 * A durable, addressable thing a deployable system provisions — a VPC, a service, a queue, a
 * database, a UML-imported component. Identity (`ref`) and presentation (`label`) are DELIBERATELY
 * split: renaming a resource must never look like removing one and adding another, which is the
 * entire reason the diff is worth building. See `ResourceRef` (`@commandagi/core`) for the house
 * pattern this reuses rather than reinventing.
 */
export interface Resource {
  /** Stable identity: `res:<kind>:<id>`. `kind` is the resource's TYPE (`aws_vpc`, `module`,
   *  `service`, a UML class's stereotype-derived kind, or `class` when it declared none). */
  ref: ResourceRef;
  /** Display name. Free to change without touching identity — that's the whole point of `ref`. */
  label: string;
  /** Environment ids this resource is scoped to. Empty = every environment / unspecified. */
  environments: string[];
  attributes: ResourceAttribute[];
  origin: ResourceOrigin;
  /** Free-text note (a UML `note for X`, or empty). Not structured — nothing downstream depends on
   *  its shape, so it stays a string rather than inventing a schema for prose. */
  notes?: string;
}

/**
 * A directed relation between two resources. HCL only ever produces `depends_on` (a reference to
 * another block's exported attribute IS a dependency in Terraform's own model); UML class diagrams
 * can express all six, which is why the vocabulary lives on the schema rather than being invented at
 * import time.
 */
export type RelationKind =
  | "depends_on" // uses / references — the only kind HCL can produce
  | "contains" // composition — `to` is part of `from` and does not outlive it (UML `*--`)
  | "aggregates" // aggregation — `to` is part of `from` but can outlive it (UML `o--`)
  | "connects_to" // a peer/network association with no ownership direction (UML `--`)
  | "generalizes" // `from` is a specialization of `to` (UML `<|--`, reversed to point child → parent)
  | "realizes"; // `from` implements the interface `to` (UML `..|>`)

export interface Relation {
  kind: RelationKind;
  from: ResourceRef;
  to: ResourceRef;
  /** An association role/multiplicity label, when the source carried one (UML `"1" --> "many"`). */
  label?: string;
}

/** A deployment environment (`prod`, `staging`, …). A `Resource.environments` entry names one by id. */
export interface Environment {
  id: string;
  label: string;
}

/** A non-resource HCL block kept for the inspector/diagnostics (providers, variables, outputs, locals,
 *  the `terraform {}` block). These never become diagram nodes — they configure the system rather
 *  than being part of it. */
export type MetaBlockKind = "provider" | "variable" | "output" | "locals" | "terraform";

export interface MetaBlock {
  kind: MetaBlockKind;
  /** The block's local name (`aws`, `region`); null for singletons like `terraform {}`. */
  name: string | null;
  file: string;
  line: number;
  attrs: Record<string, string>;
  body: string;
}

/**
 * A parse/import finding, as a CODE plus its arguments — never as assembled prose.
 *
 * Kept as code+args (not a `RenderReport`-style `detail: string`) because this package committed to
 * that convention on 2026-08-13 specifically so the rendering site can localize under
 * `app.cloud.diagnostic.<code>` and a count can be a real ICU plural. UML import reuses the SAME
 * vocabulary as HCL parsing — one diagnostic namespace regardless of source — extended with the codes
 * `uml.ts` needs. This is this package's version of the `RenderReport.degradations` rule: a
 * construct the schema cannot represent is REPORTED here, at `warn`/`info`, never silently dropped;
 * `error` severity means the WHOLE import is unusable (see {@link hasFatalDiagnostics}).
 */
export interface Diagnostic {
  severity: "info" | "warn" | "error";
  code: DiagnosticCode;
  args?: Record<string, string | number>;
  file?: string;
  line?: number;
}

/** Every diagnostic a parser/importer in this package can emit. Exhaustive by construction — the
 *  catalog mirrors it. */
export type DiagnosticCode =
  // HCL (hcl.ts)
  | "parseFailed"
  | "noResources"
  | "parsed"
  // UML (uml.ts) — a diagram that isn't `classDiagram` is fatal; everything else is a degradation.
  | "unsupportedDiagramType"
  | "noClasses"
  | "parsedUml"
  | "methodsNotRepresented"
  | "unparsedLine"
  | "styleIgnored"
  | "linkIgnored"
  | "layoutDirectiveIgnored"
  | "extraStereotypeIgnored";

/** The full DNA of a deployable system — resources, relations, environments — plus the source-kept
 *  meta blocks and the diagnostics from whatever produced it (a Terraform parse, a UML import, or a
 *  diff apply that carries its input's diagnostics forward). */
export interface CloudSystem {
  resources: Resource[];
  relations: Relation[];
  environments: Environment[];
  meta: MetaBlock[];
  diagnostics: Diagnostic[];
}

export function emptySystem(): CloudSystem {
  return { resources: [], relations: [], environments: [], meta: [], diagnostics: [] };
}

/** `error`-severity diagnostics — a system carrying any of these was NOT fully represented and must
 *  not be diffed or applied. This is the fail-loud gate {@link diffSystems} enforces. */
export function fatalDiagnostics(system: CloudSystem): Diagnostic[] {
  return system.diagnostics.filter((d) => d.severity === "error");
}

export function resourceByRef(system: CloudSystem, ref: ResourceRef): Resource | undefined {
  return system.resources.find((r) => sameResource(r.ref, ref));
}

/** Infer the cloud platform from a Terraform resource type prefix. `"other"` for anything not
 *  Terraform-shaped (a UML import's classes have no provider). */
export function providerOf(kind: string): CloudProvider {
  const p = kind.split("_")[0];
  switch (p) {
    case "aws":
      return "aws";
    case "google":
      return "gcp";
    case "azurerm":
    case "azuread":
    case "azapi":
      return "azure";
    case "cloudflare":
      return "cloudflare";
    case "kubernetes":
    case "helm":
      return "kubernetes";
    case "github":
      return "github";
    case "datadog":
      return "datadog";
    default:
      return "other";
  }
}

/** Human label for a provider. */
export const PROVIDER_LABEL: Record<CloudProvider, string> = {
  aws: "AWS",
  gcp: "Google Cloud",
  azure: "Azure",
  cloudflare: "Cloudflare",
  kubernetes: "Kubernetes",
  github: "GitHub",
  datadog: "Datadog",
  other: "Other",
};

/** Coarse resource category, so the diagram + tree can group by role regardless of source. */
export type ResourceCategory =
  | "Network"
  | "Compute"
  | "Database"
  | "Storage"
  | "Identity"
  | "Edge"
  | "Messaging"
  | "Observability"
  | "Interface"
  | "Module"
  | "Resource";

/** A UML stereotype → category, for classes/components that declared one (`<<Service>>`, `<<Queue>>`,
 *  …). Checked before the keyword match below so an explicit author intent always wins over a guess
 *  from the name. */
const STEREOTYPE_CATEGORY: Record<string, ResourceCategory> = {
  service: "Compute",
  component: "Compute",
  controller: "Compute",
  worker: "Compute",
  database: "Database",
  repository: "Database",
  store: "Storage",
  cache: "Storage",
  queue: "Messaging",
  topic: "Messaging",
  gateway: "Edge",
  interface: "Interface",
  actor: "Interface",
};

/** Coarse resource category from the kind (a Terraform type, `"module"`, or a UML class name), with
 *  an optional stereotype hint taking priority. Keyword-matched against the kind's tail so it works
 *  across all three major clouds without a lookup table per provider. */
export function categoryOf(kind: string, stereotype?: string): ResourceCategory {
  if (stereotype) {
    const hit = STEREOTYPE_CATEGORY[stereotype.toLowerCase()];
    if (hit) return hit;
  }
  if (kind === "module") return "Module";
  const t = kind.toLowerCase();
  const has = (...ks: string[]) => ks.some((k) => t.includes(k));
  if (has("vpc", "subnet", "network", "route", "gateway", "vnet", "peering")) return "Network";
  // Database types commonly contain the generic word "instance" (`aws_db_instance`), so classify
  // them before compute rather than letting that broad compute keyword swallow them.
  if (
    has(
      "db",
      "sql",
      "rds",
      "dynamodb",
      "spanner",
      "firestore",
      "cosmos",
      "bigtable",
      "redis",
      "cache",
      "elasticache",
    )
  )
    return "Database";
  if (
    has(
      "instance",
      "compute",
      "vm",
      "ec2",
      "container_app",
      "app_service",
      "function",
      "lambda",
      "cloud_run",
      "ecs",
      "eks",
      "gke",
      "aks",
      "kubernetes",
      "service",
    )
  )
    return "Compute";
  if (has("bucket", "storage", "s3", "blob", "disk", "volume", "efs")) return "Storage";
  if (has("iam", "role", "policy", "service_account", "identity", "kms", "secret", "key_vault"))
    return "Identity";
  if (
    has(
      "lb",
      "load_balancer",
      "cloudfront",
      "cdn",
      "dns",
      "record",
      "zone",
      "api_gateway",
      "apigateway",
      "front_door",
    )
  )
    return "Edge";
  if (has("queue", "topic", "sns", "sqs", "pubsub", "eventgrid", "servicebus", "kinesis", "kafka"))
    return "Messaging";
  if (has("monitor", "log", "alarm", "dashboard", "metric")) return "Observability";
  if (has("interface")) return "Interface";
  return "Resource";
}

/** `"data"` / `"module"` badge for the UI, or `null` for an ordinary resource. Terraform-specific;
 *  lives here (not in the UI) because it is a fact about the Resource, derived from its origin. */
export function terraformBadge(resource: Resource): "data" | "module" | null {
  if (resource.ref.kind === "module") return "module";
  if (resource.origin.source === "terraform" && resource.origin.blockKind === "data") return "data";
  return null;
}
