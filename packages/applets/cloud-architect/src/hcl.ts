// A pragmatic Terraform/HCL parser — enough to build the deployable-system schema without a full HCL2
// grammar. It brace-scans top-level blocks, reads their headers, flattens simple `key = value`
// attributes, and discovers dependency edges by matching references to known resource addresses.
// This is a level-0 structural derivation (documented, not hidden): it does not evaluate expressions
// or expand `count`/`for_each`; it recovers the STATIC dependency skeleton, which is exactly what the
// diagram needs. Ambiguities become diagnostics rather than silent drops.

import {
  type CloudSystem,
  type Diagnostic,
  type MetaBlock,
  type MetaBlockKind,
  type Relation,
  type Resource,
  type ResourceAttribute,
  type ResourceRef,
  type TfFile,
} from "./model";

type BlockKind = "resource" | "data" | "module" | "provider" | "variable" | "output" | "locals" | "terraform";

const BLOCK_KINDS: BlockKind[] = [
  "resource",
  "data",
  "module",
  "provider",
  "variable",
  "output",
  "locals",
  "terraform",
];

interface TfBlock {
  kind: BlockKind;
  /** `resource "aws_vpc" "main"` → type `aws_vpc`; `module "net"` → type null. */
  type: string | null;
  /** The block's local name (`main`, `net`); null for singletons like `terraform {}`. */
  name: string | null;
  /** Canonical HCL address: `aws_vpc.main`, `data.aws_ami.ubuntu`, `module.net`. Used as the resource's
   *  stable id — renaming the block IS a Terraform identity change (state key), so this is accurate,
   *  not an invented abstraction. */
  address: string;
  file: string;
  line: number;
  attrs: Record<string, string>;
  body: string;
}

/** Split a file into top-level blocks by matching braces, ignoring braces inside strings/comments. */
function scanBlocks(text: string, file: string): TfBlock[] {
  const blocks: TfBlock[] = [];
  let i = 0;
  const n = text.length;

  const lineAt = (idx: number) => {
    let line = 1;
    for (let k = 0; k < idx && k < n; k++) if (text[k] === "\n") line++;
    return line;
  };

  while (i < n) {
    // Find the next block keyword at a token boundary.
    const rest = text.slice(i);
    const m = rest.match(
      /(^|[\n\r])[ \t]*(resource|data|module|provider|variable|output|locals|terraform)\b/,
    );
    if (!m || m.index === undefined || m[1] === undefined || m[2] === undefined) break;
    const kwStart = i + m.index + m[1].length;
    const kind = m[2] as BlockKind;

    // Header: everything up to the opening brace.
    const braceRel = text.indexOf("{", kwStart);
    if (braceRel === -1) break;
    const header = text.slice(kwStart + kind.length, braceRel);
    const labels = [...header.matchAll(/"([^"]*)"/g)].map((x) => x[1]);

    // Match braces to find the body.
    let depth = 0;
    let j = braceRel;
    let inStr = false;
    let inLineComment = false;
    for (; j < n; j++) {
      const c = text[j];
      const c2 = text[j + 1];
      if (inLineComment) {
        if (c === "\n") inLineComment = false;
        continue;
      }
      if (inStr) {
        if (c === "\\") j++;
        else if (c === '"') inStr = false;
        continue;
      }
      if (c === "#" || (c === "/" && c2 === "/")) {
        inLineComment = true;
        continue;
      }
      if (c === '"') inStr = true;
      else if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) break;
      }
    }
    const body = text.slice(braceRel + 1, j);

    let type: string | null = null;
    let name: string | null = null;
    let address = kind as string;
    switch (kind) {
      case "resource":
        type = labels[0] ?? null;
        name = labels[1] ?? null;
        address = `${type}.${name}`;
        break;
      case "data":
        type = labels[0] ?? null;
        name = labels[1] ?? null;
        address = `data.${type}.${name}`;
        break;
      case "module":
        name = labels[0] ?? null;
        address = `module.${name}`;
        break;
      case "provider":
        name = labels[0] ?? null;
        address = `provider.${name}`;
        break;
      case "variable":
        name = labels[0] ?? null;
        address = `var.${name}`;
        break;
      case "output":
        name = labels[0] ?? null;
        address = `output.${name}`;
        break;
      default:
        address = kind;
    }

    blocks.push({
      kind,
      type,
      name,
      address,
      file,
      line: lineAt(kwStart),
      attrs: flattenAttrs(body),
      body: body.trim(),
    });

    i = j + 1;
  }
  return blocks;
}

/** Pull top-level `key = value` pairs from a block body (best-effort; skips nested blocks). */
function flattenAttrs(body: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const lines = body.split("\n");
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const m = line.match(/^([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(.+)$/);
    const key = m?.[1];
    let val = m?.[2]?.trim();
    if (key === undefined || val === undefined) continue;
    // Strip surrounding quotes for display; leave expressions as-is.
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) val = val.slice(1, -1);
    // Drop trailing inline comments.
    val = val.replace(/\s+#.*$/, "").replace(/\s+\/\/.*$/, "");
    attrs[key] = val;
  }
  return attrs;
}

/** All reference addresses appearing in a body, matched against the known-address set. */
function referencesIn(body: string, known: Set<string>): Set<string> {
  const refs = new Set<string>();
  // resource refs:  aws_vpc.main(.id)   module refs: module.net(.x)   data refs: data.aws_ami.x
  const re = /\b((?:data\.)?[a-z][a-z0-9_]*\.[a-z_][a-z0-9_]*|module\.[a-z_][a-z0-9_]*)\b/gi;
  for (const m of body.matchAll(re)) {
    let addr = m[1];
    if (addr === undefined) continue;
    // Normalize a data ref down to its 3-part address if present, else 2-part.
    if (addr.startsWith("data.")) {
      const parts = addr.split(".");
      addr = parts.slice(0, 3).join(".");
    } else if (addr.startsWith("module.")) {
      const parts = addr.split(".");
      addr = parts.slice(0, 2).join(".");
    } else {
      const parts = addr.split(".");
      addr = parts.slice(0, 2).join(".");
    }
    if (known.has(addr)) refs.add(addr);
  }
  return refs;
}

function toAttributes(attrs: Record<string, string>): ResourceAttribute[] {
  return Object.entries(attrs).map(([name, value]) => ({ name, value }));
}

/** Parse an entire project (all `.tf` files) into the deployable-system schema. */
export function parseProject(files: TfFile[]): CloudSystem {
  const diagnostics: Diagnostic[] = [];
  const all: TfBlock[] = [];
  for (const f of files) {
    if (!f.path.endsWith(".tf") && !f.path.endsWith(".tf.hcl")) continue;
    try {
      all.push(...scanBlocks(f.text, f.path));
    } catch {
      diagnostics.push({
        severity: "error",
        code: "parseFailed",
        args: { path: f.path },
        file: f.path,
      });
    }
  }

  const nodeBlocks = all.filter(
    (b) => b.kind === "resource" || b.kind === "data" || b.kind === "module",
  );
  const known = new Set(nodeBlocks.map((b) => b.address));

  // address → the ResourceRef it became, so edges (which reference addresses) can resolve to refs.
  const refByAddress = new Map<string, ResourceRef>();
  const resources: Resource[] = nodeBlocks.map((b) => {
    const kind = b.type ?? "module";
    const ref: ResourceRef = { kind, id: b.address };
    refByAddress.set(b.address, ref);
    const blockKind = b.kind as "resource" | "data" | "module";
    return {
      ref,
      label: b.name ?? b.address,
      environments: [],
      attributes: toAttributes(b.attrs),
      origin: { source: "terraform", file: b.file, line: b.line, blockKind, body: b.body },
    };
  });

  const relations: Relation[] = [];
  const seen = new Set<string>();
  for (const b of nodeBlocks) {
    const from = refByAddress.get(b.address);
    if (!from) continue;
    const refs = referencesIn(b.body, known);
    for (const toAddr of refs) {
      if (toAddr === b.address) continue;
      const to = refByAddress.get(toAddr);
      if (!to) continue;
      const key = `${b.address}→${toAddr}`;
      if (seen.has(key)) continue;
      seen.add(key);
      relations.push({ kind: "depends_on", from, to });
    }
  }

  const meta: MetaBlock[] = all
    .filter((b) => b.kind !== "resource" && b.kind !== "data" && b.kind !== "module")
    .map((b) => ({
      kind: b.kind as MetaBlockKind,
      name: b.name,
      file: b.file,
      line: b.line,
      attrs: b.attrs,
      body: b.body,
    }));

  if (resources.length === 0) {
    diagnostics.push({ severity: "info", code: "noResources" });
  } else {
    diagnostics.push({
      severity: "info",
      code: "parsed",
      args: { resources: resources.length, dependencies: relations.length, files: files.length },
    });
  }

  return { resources, relations, environments: [], meta, diagnostics };
}

export { BLOCK_KINDS };
