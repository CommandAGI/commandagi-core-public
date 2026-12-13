// A structural plan derived from a CloudSystem. This is intentionally not a remote `terraform plan`:
// it orders resources by dependency, distinguishes reads/modules/creates for Terraform-sourced
// systems, and names concrete risk findings from the source instead of presenting every node as an
// unconditional add.

import {
  type CloudSystem,
  type DiagnosticCode,
  type Resource,
  categoryOf,
  formatResourceRef,
} from "./model";

/**
 * One line of the structural preview, as a CODE plus arguments — see {@link Diagnostic} in model.ts
 * for why the prose does not live here. A plan line either carries a code of its own, or FORWARDS a
 * parse/import diagnostic, which is why `code` spans both unions.
 */
export interface PlanLine {
  severity: "info" | "warn" | "error";
  code: PlanCode | DiagnosticCode;
  args?: Record<string, string | number>;
}

/** Every line the structural planner can emit. The catalog mirrors it under `app.cloud.plan`. */
export type PlanCode =
  | "publiclyReachable"
  | "noBackup"
  | "noEncryption"
  | "header"
  | "read"
  | "expand"
  | "create"
  | "isolated"
  | "summary";

function dependencyOrder(system: CloudSystem): Resource[] {
  const byKey = new Map(system.resources.map((r) => [formatResourceRef(r.ref), r]));
  const dependencies = new Map<string, string[]>();
  for (const r of system.resources) dependencies.set(formatResourceRef(r.ref), []);
  for (const rel of system.relations) {
    dependencies.get(formatResourceRef(rel.from))?.push(formatResourceRef(rel.to));
  }

  const ordered: Resource[] = [];
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (key: string) => {
    if (visited.has(key) || visiting.has(key)) return;
    visiting.add(key);
    for (const dependency of dependencies.get(key) ?? []) visit(dependency);
    visiting.delete(key);
    visited.add(key);
    const resource = byKey.get(key);
    if (resource) ordered.push(resource);
  };
  for (const key of byKey.keys()) visit(key);
  return ordered;
}

function truthy(value: string | undefined): boolean {
  return value === "true" || value === "1";
}

function riskLines(resource: Resource): PlanLine[] {
  const out: PlanLine[] = [];
  const attrs = new Map(resource.attributes.map((a) => [a.name, a.value]));
  const body = resource.origin.source === "terraform" ? resource.origin.body.toLowerCase() : "";
  const address = resource.ref.id;
  const category = categoryOf(resource.ref.kind, resource.origin.source === "uml" ? resource.origin.stereotype : undefined);

  if (
    truthy(attrs.get("map_public_ip_on_launch")) ||
    truthy(attrs.get("publicly_accessible")) ||
    body.includes("0.0.0.0/0") ||
    body.includes("::/0")
  ) {
    out.push({ severity: "warn", code: "publiclyReachable", args: { address } });
  }
  if (
    category === "Database" &&
    !(attrs.has("backup_retention_period") || attrs.has("point_in_time_recovery") || body.includes("backup"))
  ) {
    out.push({ severity: "warn", code: "noBackup", args: { address } });
  }
  if (category === "Storage" && !(attrs.has("encrypted") || attrs.has("encryption") || body.includes("server_side_encryption"))) {
    out.push({ severity: "warn", code: "noEncryption", args: { address } });
  }
  return out;
}

export function buildStructuralPlan(system: CloudSystem): PlanLine[] {
  const lines: PlanLine[] = [{ severity: "info", code: "header" }];
  const ordered = dependencyOrder(system);
  const resources = ordered.filter((r) => r.origin.source !== "terraform" || r.origin.blockKind === "resource");
  const dataSources = ordered.filter((r) => r.origin.source === "terraform" && r.origin.blockKind === "data");
  const modules = ordered.filter((r) => r.origin.source === "terraform" && r.origin.blockKind === "module");

  for (const resource of ordered) {
    const dependencies = system.relations.filter((rel) => formatResourceRef(rel.from) === formatResourceRef(resource.ref)).length;
    const code =
      resource.origin.source === "terraform" && resource.origin.blockKind === "data"
        ? "read"
        : resource.origin.source === "terraform" && resource.origin.blockKind === "module"
          ? "expand"
          : "create";
    lines.push({ severity: "info", code, args: { address: resource.ref.id, dependencies } });
  }

  const connected = new Set(
    system.relations.flatMap((rel) => [formatResourceRef(rel.from), formatResourceRef(rel.to)]),
  );
  for (const resource of resources) {
    const address = resource.ref.id;
    if (!connected.has(address)) {
      lines.push({ severity: "warn", code: "isolated", args: { address } });
    }
    lines.push(...riskLines(resource));
  }
  for (const diagnostic of system.diagnostics) {
    if (diagnostic.severity !== "info") {
      lines.push({ severity: diagnostic.severity, code: diagnostic.code, args: diagnostic.args });
    }
  }

  lines.push({
    severity: "info",
    code: "summary",
    args: { creates: resources.length, reads: dataSources.length, modules: modules.length },
  });
  return lines;
}
