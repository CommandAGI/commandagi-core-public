// UML import — Mermaid `classDiagram` text → the deployable-system schema.
//
// WHY MERMAID, NOT XMI: XMI is the real CASE-tool interchange format (StarUML/Enterprise
// Architect/Papyrus round-trip through it), but it forks per vendor and needs a general XML parser
// for a v1 nobody has asked to integrate with a specific tool yet. Mermaid `classDiagram` is one
// dialect, plain text, small enough for the same pragmatic hand-rolled-parser style `hcl.ts` already
// uses — and this platform's own Artifacts already render Mermaid natively, so the diagram an import
// says it WOULD produce needs no new rendering code. See
// docs/records/decisions/2026-09-09-cloud-architect-schema-is-deployable-systems-not-everything.md.
//
// TOTAL AND HONEST: a diagram type other than `classDiagram` is FATAL (an `error`-severity
// diagnostic, zero resources returned — never a silent partial system). Inside a `classDiagram`,
// anything this schema cannot hold — methods, `click`/`style`/`classDef` directives, an unparsed
// line, a second stacked stereotype — is a `warn`/`info` diagnostic naming exactly what was dropped.
// A degradation that is not reported is a lie (the same rule `packages/domain/2d-core`'s `RenderReport`
// enforces for rendering). Component diagrams have no dedicated Mermaid syntax; a class annotated
// `<<Component>>`/`<<Service>>` is how this importer represents one — a real, common Mermaid
// convention, not an invented one.
//
// Like `hcl.ts`, this is a documented level-0 structural derivation: no full Mermaid grammar, no
// nested namespaces (a second `namespace` before the first closes is reported and ignored), and a
// class referenced by its bare name from outside the namespace it was declared in resolves to a
// SEPARATE implicit resource rather than being namespace-resolved. Real limitations, named here
// rather than hidden.

import {
  type CloudSystem,
  type Diagnostic,
  type Relation,
  type RelationKind,
  type Resource,
  type ResourceRef,
} from "./model";

const REL_TOKEN =
  '(<\\|--|--\\|>|\\.\\.\\|>|<\\|\\.\\.|\\*--|--\\*|o--|--o|-->|<--|\\.\\.>|<\\.\\.|--|\\.\\.)';
const RELATION_RE = new RegExp(
  `^([\\w.~]+)\\s*(?:"[^"]*")?\\s*${REL_TOKEN}\\s*(?:"[^"]*")?\\s*([\\w.~]+)\\s*(?::\\s*(.*))?$`,
);

const REL_MAP: Record<string, { kind: RelationKind; swap: boolean }> = {
  "<|--": { kind: "generalizes", swap: true },
  "--|>": { kind: "generalizes", swap: false },
  "..|>": { kind: "realizes", swap: false },
  "<|..": { kind: "realizes", swap: true },
  "*--": { kind: "contains", swap: false },
  "--*": { kind: "contains", swap: true },
  "o--": { kind: "aggregates", swap: false },
  "--o": { kind: "aggregates", swap: true },
  "-->": { kind: "depends_on", swap: false },
  "<--": { kind: "depends_on", swap: true },
  "..>": { kind: "depends_on", swap: false },
  "<..": { kind: "depends_on", swap: true },
  "--": { kind: "connects_to", swap: false },
  "..": { kind: "depends_on", swap: false },
};

const VISIBILITY = new Set(["+", "-", "#", "~"]);

function stripGenerics(name: string): string {
  return name.replace(/~[^~]*~/g, "");
}

function classHeader(line: string): { name: string; opensBody: boolean } | null {
  const m = line.match(/^class\s+([\w.]+)(?:~[^~]*~)?\s*(\{)?\s*$/);
  if (!m || m[1] === undefined) return null;
  return { name: m[1], opensBody: m[2] === "{" };
}

export function parseMermaidClassDiagram(text: string): CloudSystem {
  const diagnostics: Diagnostic[] = [];
  const byId = new Map<string, Resource>();
  const relations: Relation[] = [];

  const getOrCreate = (rawName: string, line: number, namespacePrefix: string | null): Resource => {
    const name = stripGenerics(rawName.trim());
    const id = namespacePrefix ? `${namespacePrefix}.${name}` : name;
    const existing = byId.get(id) ?? byId.get(name);
    if (existing) return existing;
    const ref: ResourceRef = { kind: "class", id };
    const resource: Resource = {
      ref,
      label: name,
      environments: [],
      attributes: [],
      origin: { source: "uml", format: "mermaid-classDiagram", line },
    };
    byId.set(id, resource);
    return resource;
  };

  const applyStereotype = (resource: Resource, stereotype: string, line: number) => {
    if (resource.origin.source !== "uml") return;
    if (resource.origin.stereotype) {
      diagnostics.push({
        severity: "info",
        code: "extraStereotypeIgnored",
        args: { resource: resource.label, stereotype },
        line,
      });
      return;
    }
    resource.origin = { ...resource.origin, stereotype };
    // Retype the resource's kind from the generic "class" to the stereotype, so category/provider
    // inference (categoryOf) sees the author's intent rather than guessing from the bare name.
    resource.ref = { ...resource.ref, kind: stereotype.toLowerCase() };
  };

  const addAttribute = (resource: Resource, raw: string) => {
    let member = raw.trim();
    if (member.length > 0 && VISIBILITY.has(member[0]!)) member = member.slice(1).trim();
    const colon = member.indexOf(":");
    if (colon >= 0) {
      const name = member.slice(0, colon).trim();
      const type = member.slice(colon + 1).trim();
      if (name) resource.attributes.push({ name, type: type || undefined });
      return;
    }
    const parts = member.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      // Classic UML order: `<Type> <name>`.
      resource.attributes.push({ name: parts[1]!, type: parts[0] });
    } else if (parts.length === 1) {
      resource.attributes.push({ name: parts[0]! });
    }
  };

  const lines = text.split(/\r\n|\r|\n/);
  let sawHeader = false;
  let namespacePrefix: string | null = null;
  let currentClass: Resource | null = null;
  let currentClassLine = 0;
  let currentClassMethods = 0;

  const closeClass = () => {
    if (currentClass && currentClassMethods > 0) {
      diagnostics.push({
        severity: "warn",
        code: "methodsNotRepresented",
        args: { resource: currentClass.label, count: currentClassMethods },
        line: currentClassLine,
      });
    }
    currentClass = null;
    currentClassMethods = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i]!;
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("%%")) continue; // Mermaid comment — carries no schema information.
    if (line === "---") continue; // front-matter fence

    if (!sawHeader) {
      if (!/^classDiagram\b/.test(line)) {
        diagnostics.push({ severity: "error", code: "unsupportedDiagramType", args: { found: line } });
        return { resources: [], relations: [], environments: [], meta: [], diagnostics };
      }
      sawHeader = true;
      continue;
    }

    // Inside a class body.
    if (currentClass) {
      if (line === "}") {
        closeClass();
        continue;
      }
      const stereotype = line.match(/^<<\s*([^>]+?)\s*>>$/);
      if (stereotype && stereotype[1]) {
        applyStereotype(currentClass, stereotype[1], lineNo);
        continue;
      }
      if (line.includes("(") && line.includes(")")) {
        // A method — not representable in a deployable-system schema (no field for behavior). Counted
        // and reported once per class at close, rather than once per line, so a 12-method class
        // doesn't drown the report in near-duplicate diagnostics.
        currentClassMethods++;
        continue;
      }
      addAttribute(currentClass, line);
      continue;
    }

    // Namespace close.
    if (namespacePrefix && line === "}") {
      namespacePrefix = null;
      continue;
    }

    const ns = line.match(/^namespace\s+([\w.]+)\s*\{$/);
    if (ns && ns[1]) {
      if (namespacePrefix) {
        diagnostics.push({ severity: "warn", code: "unparsedLine", args: { line: lineNo, text: line } });
        continue;
      }
      namespacePrefix = ns[1];
      continue;
    }

    const header = classHeader(line);
    if (header) {
      const resource = getOrCreate(header.name, lineNo, namespacePrefix);
      if (header.opensBody) {
        currentClass = resource;
        currentClassLine = lineNo;
        currentClassMethods = 0;
      }
      continue;
    }

    const note = line.match(/^note\s+for\s+([\w.~]+)\s+"([^"]*)"$/);
    if (note && note[1] !== undefined && note[2] !== undefined) {
      const resource = getOrCreate(note[1], lineNo, namespacePrefix);
      resource.notes = resource.notes ? `${resource.notes}\n${note[2]}` : note[2];
      continue;
    }

    if (/^direction\s+\w+$/.test(line)) {
      diagnostics.push({ severity: "info", code: "layoutDirectiveIgnored", args: { line: lineNo } });
      continue;
    }
    if (/^click\b/.test(line)) {
      diagnostics.push({ severity: "info", code: "linkIgnored", args: { line: lineNo } });
      continue;
    }
    if (/^(style|classDef|cssClass)\b/.test(line)) {
      diagnostics.push({ severity: "info", code: "styleIgnored", args: { line: lineNo } });
      continue;
    }

    const rel = RELATION_RE.exec(line);
    if (rel && rel[1] && rel[2] && rel[3]) {
      const mapping = REL_MAP[rel[2]];
      if (mapping) {
        const a = getOrCreate(rel[1], lineNo, namespacePrefix);
        const b = getOrCreate(rel[3], lineNo, namespacePrefix);
        const [from, to] = mapping.swap ? [b, a] : [a, b];
        const label = rel[4]?.trim();
        relations.push({ kind: mapping.kind, from: from.ref, to: to.ref, ...(label ? { label } : {}) });
        continue;
      }
    }

    diagnostics.push({ severity: "warn", code: "unparsedLine", args: { line: lineNo, text: line } });
  }
  closeClass();

  if (!sawHeader) {
    diagnostics.push({ severity: "error", code: "unsupportedDiagramType", args: { found: "" } });
    return { resources: [], relations: [], environments: [], meta: [], diagnostics };
  }

  const resources = [...byId.values()];
  // Category is NOT computed/stored here: `categoryOf(resource.ref.kind, stereotype)` is a pure
  // function of the ref this importer already fills in, and every caller (arrange.ts, the inspector)
  // can call it on demand — storing it here would be the exact "spell the same fact twice" model.ts
  // warns against.

  if (resources.length === 0) {
    diagnostics.push({ severity: "info", code: "noClasses" });
  } else {
    diagnostics.push({
      severity: "info",
      code: "parsedUml",
      args: { resources: resources.length, relations: relations.length },
    });
  }

  return { resources, relations, environments: [], meta: [], diagnostics };
}
