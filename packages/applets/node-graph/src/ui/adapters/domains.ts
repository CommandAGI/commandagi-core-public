// PER-DOMAIN DECLARATIONS the editor-graph channel cannot carry yet.
//
// Everything else about nesting and branching in this dock is derived — from the shape of a param, or
// from a registry's port topology — precisely so the renderer never learns a domain's vocabulary. One
// thing resists derivation: which param on which node type is a CASE TABLE, and which port supplies
// its rows. A `{ name, node }` table and a `{ when, enable }` table are the same empty array until a
// row exists, so no amount of looking can tell a chooser from a router before either has been used,
// and a wrong guess would rewrite one as the other.
//
// So it is declared, in a table, keyed by the graph's own `meta.domain` tag. This file is a
// PLACEHOLDER for a field on `OpDef` (beside `inputOptions`, which is already exactly this: a domain
// telling the editor what a param really is) or on `EditorGraphHandle` — both of which live in
// packages this dock does not own. Nothing outside this file reads a domain name; the renderer sees
// only a widget, and the adapter only a spec.

import type { NGCaseTableSpec } from "./caseSync";

export const DOMAIN_CASE_TABLES: Record<string, NGCaseTableSpec[]> = {
  // 3D's stage graph: a chooser takes many bundles on `Options` and forwards exactly one, named by a
  // categorical signal. Its `cases` and its wires must agree in BOTH directions or it refuses.
  stage: [{ nodeType: "choose", param: "cases", sourcePort: "options" }],
};

/** The case tables declared for a graph's domain tag (`OpGraph.meta.domain`); none for anything else. */
export function caseTablesForDomain(domain: unknown): NGCaseTableSpec[] {
  return typeof domain === "string" ? (DOMAIN_CASE_TABLES[domain] ?? []) : [];
}
