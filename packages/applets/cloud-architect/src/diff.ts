// The diff — comparing a CANDIDATE system (usually a fresh UML import) against the CURRENT one, and
// applying the result WITHIN the schema. This is the actual product: "importing UML and seeing the
// new diagram it would create, then applying changes by comparing current state and new state within
// the cloud architect schema" (Jacob, 2026-09-09). It never touches live infrastructure — v1 stops at
// the schema, on purpose (see the decision note this package's model.ts points at).
//
// RENAME DETECTION IS A REPORTED HEURISTIC, NOT A CLAIMED FACT. Mermaid class names double as their
// own identity in the text — there is no stable per-element id the way an XMI `xmi:id` would give us.
// So resource matching runs three passes, the same shape `git`'s own rename detection uses for the
// identical reason (a text diff can't know identity, so score similarity and say so):
//   1. EXACT — same `ref` (kind + id). Certain.
//   2. ANCHOR — the candidate declares `priorRef`, an explicit claim "this used to be this resource".
//      Certain (a future HCL `moved` block or a UML note convention can supply this without a
//      redesign; nothing emits it yet). See {@link CandidateResource}.
//   3. SIMILARITY — among still-unmatched resources of the SAME kind, score shared attributes +
//      already-matched relation neighbors. Reported with its method, confidence and evidence — never
//      silently presented as certain.
// Unmatched current resources are REMOVED; unmatched candidate resources are ADDED.

import {
  type CloudSystem,
  type Relation,
  type RelationKind,
  type Resource,
  type ResourceRef,
  fatalDiagnostics,
  formatResourceRef,
  sameResource,
} from "./model";

/** A candidate resource may carry an explicit claim about its prior identity — the ANCHOR match
 *  pass. Nothing in this package emits one yet (no source format has a stable per-element id); the
 *  field exists so one can be wired in later (an HCL `moved` block, a UML note convention) without
 *  reshaping the diff. */
export interface CandidateResource extends Resource {
  priorRef?: ResourceRef;
}

export interface AttributeChange {
  name: string;
  from?: string;
  to?: string;
}

export interface RenameMatch {
  method: "anchor" | "similarity";
  /** 1 for an anchor match; a similarity score in (0, 1) otherwise. */
  confidence: number;
  /** Human-inspectable reasons a reviewer can accept or reject the guess by — never hidden. */
  evidence: string[];
}

export type ResourceChange =
  | { kind: "added"; resource: Resource }
  | { kind: "removed"; resource: Resource }
  | { kind: "unchanged"; resource: Resource }
  | { kind: "modified"; from: Resource; to: Resource; attributeChanges: AttributeChange[] }
  | { kind: "renamed"; from: Resource; to: Resource; match: RenameMatch; attributeChanges: AttributeChange[] };

export type RelationChange =
  | { kind: "added"; relation: Relation }
  | { kind: "removed"; relation: Relation }
  | { kind: "unchanged"; relation: Relation };

export interface SystemDiff {
  resources: ResourceChange[];
  relations: RelationChange[];
  summary: {
    added: number;
    removed: number;
    modified: number;
    renamed: number;
    unchanged: number;
    relationsAdded: number;
    relationsRemoved: number;
  };
}

function attrMap(resource: Resource): Map<string, string> {
  const m = new Map<string, string>();
  for (const a of resource.attributes) m.set(a.name, a.value ?? "");
  return m;
}

function diffAttributes(from: Resource, to: Resource): AttributeChange[] {
  const a = attrMap(from);
  const b = attrMap(to);
  const names = new Set([...a.keys(), ...b.keys()]);
  const changes: AttributeChange[] = [];
  for (const name of names) {
    const fromVal = a.get(name);
    const toVal = b.get(name);
    if (fromVal !== toVal) changes.push({ name, from: fromVal, to: toVal });
  }
  return changes;
}

function resourcesEqual(a: Resource, b: Resource): boolean {
  return a.label === b.label && diffAttributes(a, b).length === 0;
}

/** Jaccard similarity of the two resources' `name` attribute sets (name-only when values disagree
 *  counts as a partial match; exact name+value counts as a full match) — deliberately cheap, not a
 *  general tree-edit distance. Documented level-0, same spirit as `hcl.ts`'s reference scan. */
function attributeSimilarity(a: Resource, b: Resource): number {
  const am = attrMap(a);
  const bm = attrMap(b);
  const names = new Set([...am.keys(), ...bm.keys()]);
  if (names.size === 0) return 0;
  let score = 0;
  for (const name of names) {
    if (!am.has(name) || !bm.has(name)) continue;
    score += am.get(name) === bm.get(name) ? 1 : 0.5;
  }
  return score / names.size;
}

function neighborSimilarity(
  a: Resource,
  b: Resource,
  currentRelations: Relation[],
  candidateRelations: Relation[],
  matchedCandidateToCurrent: Map<string, ResourceRef>,
): number {
  const aNeighbors = new Set(
    currentRelations
      .filter((r) => sameResource(r.from, a.ref) || sameResource(r.to, a.ref))
      .map((r) => formatResourceRef(sameResource(r.from, a.ref) ? r.to : r.from)),
  );
  const bNeighborsRaw = candidateRelations.filter(
    (r) => sameResource(r.from, b.ref) || sameResource(r.to, b.ref),
  );
  const bNeighbors = new Set<string>();
  for (const r of bNeighborsRaw) {
    const otherCandidateRef = sameResource(r.from, b.ref) ? r.to : r.from;
    const mapped = matchedCandidateToCurrent.get(formatResourceRef(otherCandidateRef));
    if (mapped) bNeighbors.add(formatResourceRef(mapped));
  }
  const union = new Set([...aNeighbors, ...bNeighbors]);
  if (union.size === 0) return 0;
  let inter = 0;
  for (const n of aNeighbors) if (bNeighbors.has(n)) inter++;
  return inter / union.size;
}

const SIMILARITY_THRESHOLD = 0.5;

/**
 * Compare the CURRENT system against a CANDIDATE (typically a fresh UML import). Refuses to run
 * against a candidate that carries a fatal (`error`-severity) diagnostic — comparing a broken import
 * to the current state is not a defensible diff, so this is a fail-loud precondition rather than a
 * fallback that silently diffs a partial system.
 */
export function diffSystems(current: CloudSystem, candidate: CloudSystem): SystemDiff {
  const fatal = fatalDiagnostics(candidate);
  if (fatal.length > 0) {
    throw new Error(
      `Cannot diff an import that failed: ${fatal.map((d) => d.code).join(", ")}. Fix the import first.`,
    );
  }

  const currentRemaining = new Map(current.resources.map((r) => [formatResourceRef(r.ref), r]));
  const candidateRemaining = new Map(
    candidate.resources.map((r) => [formatResourceRef(r.ref), r as CandidateResource]),
  );
  const resourceChanges: ResourceChange[] = [];
  /** candidate ref string → the FINAL ref it will carry after apply (identity survives a rename). */
  const candidateToFinal = new Map<string, ResourceRef>();
  /** current ref string → matched candidate ref string, for neighbor-similarity scoring. */
  const matchedCandidateToCurrent = new Map<string, ResourceRef>();

  // Pass 1 — exact identity.
  for (const [key, cur] of [...currentRemaining]) {
    const cand = candidateRemaining.get(key);
    if (!cand) continue;
    currentRemaining.delete(key);
    candidateRemaining.delete(key);
    candidateToFinal.set(key, cur.ref);
    matchedCandidateToCurrent.set(key, cur.ref);
    if (resourcesEqual(cur, cand)) {
      resourceChanges.push({ kind: "unchanged", resource: cur });
    } else {
      resourceChanges.push({ kind: "modified", from: cur, to: cand, attributeChanges: diffAttributes(cur, cand) });
    }
  }

  // Pass 2 — explicit anchor.
  for (const [candKey, cand] of [...candidateRemaining]) {
    if (!cand.priorRef) continue;
    const priorKey = formatResourceRef(cand.priorRef);
    const cur = currentRemaining.get(priorKey);
    if (!cur) continue;
    currentRemaining.delete(priorKey);
    candidateRemaining.delete(candKey);
    candidateToFinal.set(candKey, cur.ref);
    matchedCandidateToCurrent.set(candKey, cur.ref);
    resourceChanges.push({
      kind: "renamed",
      from: cur,
      to: cand,
      match: { method: "anchor", confidence: 1, evidence: [`declared priorRef ${priorKey}`] },
      attributeChanges: diffAttributes(cur, cand),
    });
  }

  // Pass 3 — similarity, same kind only, greedy best-match-first (documented as a heuristic; not a
  // claim of optimal bipartite matching, which this schema-review v1 does not need).
  type Scored = { curKey: string; candKey: string; score: number; evidence: string[] };
  const scored: Scored[] = [];
  for (const [curKey, cur] of currentRemaining) {
    for (const [candKey, cand] of candidateRemaining) {
      if (cur.ref.kind !== cand.ref.kind) continue;
      const attrScore = attributeSimilarity(cur, cand);
      const relScore = neighborSimilarity(
        cur,
        cand,
        current.relations,
        candidate.relations,
        matchedCandidateToCurrent,
      );
      const score = (attrScore + relScore) / 2;
      if (score < SIMILARITY_THRESHOLD) continue;
      scored.push({
        curKey,
        candKey,
        score,
        evidence: [
          `kind ${cur.ref.kind} unchanged`,
          `attribute similarity ${attrScore.toFixed(2)}`,
          `relation-neighbor similarity ${relScore.toFixed(2)}`,
        ],
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const curTaken = new Set<string>();
  const candTaken = new Set<string>();
  for (const s of scored) {
    if (curTaken.has(s.curKey) || candTaken.has(s.candKey)) continue;
    curTaken.add(s.curKey);
    candTaken.add(s.candKey);
    const cur = currentRemaining.get(s.curKey)!;
    const cand = candidateRemaining.get(s.candKey)!;
    candidateToFinal.set(s.candKey, cur.ref);
    matchedCandidateToCurrent.set(s.candKey, cur.ref);
    resourceChanges.push({
      kind: "renamed",
      from: cur,
      to: cand,
      match: { method: "similarity", confidence: s.score, evidence: s.evidence },
      attributeChanges: diffAttributes(cur, cand),
    });
  }
  for (const key of curTaken) currentRemaining.delete(key);
  for (const key of candTaken) candidateRemaining.delete(key);

  // Whatever's left: removed (current, unmatched) / added (candidate, unmatched).
  for (const cur of currentRemaining.values()) resourceChanges.push({ kind: "removed", resource: cur });
  for (const [key, cand] of candidateRemaining) {
    candidateToFinal.set(key, cand.ref);
    resourceChanges.push({ kind: "added", resource: cand });
  }

  // Relations: remap candidate endpoints through candidateToFinal so a renamed resource's relations
  // read as unchanged rather than a spurious remove-all/add-all.
  const remap = (ref: ResourceRef): ResourceRef => candidateToFinal.get(formatResourceRef(ref)) ?? ref;
  const remappedCandidateRelations = candidate.relations.map((r) => ({
    ...r,
    from: remap(r.from),
    to: remap(r.to),
  }));

  const relKey = (r: { kind: RelationKind; from: ResourceRef; to: ResourceRef }) =>
    `${r.kind}:${formatResourceRef(r.from)}→${formatResourceRef(r.to)}`;
  const currentRelByKey = new Map(current.relations.map((r) => [relKey(r), r]));
  const candidateRelByKey = new Map(remappedCandidateRelations.map((r) => [relKey(r), r]));
  const relationChanges: RelationChange[] = [];
  for (const [key, rel] of currentRelByKey) {
    if (candidateRelByKey.has(key)) relationChanges.push({ kind: "unchanged", relation: rel });
    else relationChanges.push({ kind: "removed", relation: rel });
  }
  for (const [key, rel] of candidateRelByKey) {
    if (!currentRelByKey.has(key)) relationChanges.push({ kind: "added", relation: rel });
  }

  const summary = {
    added: resourceChanges.filter((c) => c.kind === "added").length,
    removed: resourceChanges.filter((c) => c.kind === "removed").length,
    modified: resourceChanges.filter((c) => c.kind === "modified").length,
    renamed: resourceChanges.filter((c) => c.kind === "renamed").length,
    unchanged: resourceChanges.filter((c) => c.kind === "unchanged").length,
    relationsAdded: relationChanges.filter((c) => c.kind === "added").length,
    relationsRemoved: relationChanges.filter((c) => c.kind === "removed").length,
  };

  return { resources: resourceChanges, relations: relationChanges, summary };
}

/**
 * Apply a diff WITHIN THE SCHEMA — never against live infrastructure (v1 stops here on purpose). A
 * `renamed` resource keeps its CURRENT `ref` (the stable identity survives) while adopting the
 * candidate's label/attributes/origin: a resource renamed twice still answers "what is this" with the
 * id it was given the day it was first provisioned, not the string that happens to label it today.
 */
export function applyDiff(diff: SystemDiff, candidate: CloudSystem): CloudSystem {
  const resources: Resource[] = [];
  for (const change of diff.resources) {
    switch (change.kind) {
      case "unchanged":
      case "added":
        resources.push(change.resource);
        break;
      case "modified":
        resources.push({ ...change.to, ref: change.from.ref });
        break;
      case "renamed":
        resources.push({ ...change.to, ref: change.from.ref });
        break;
      case "removed":
        break;
    }
  }
  const relations = diff.relations
    .filter((c) => c.kind !== "removed")
    .map((c) => c.relation);

  return {
    resources,
    relations,
    environments: candidate.environments,
    meta: candidate.meta,
    diagnostics: candidate.diagnostics,
  };
}
