import type { BodyMeta } from "./materials";
import type { ThreeDDocument, TopoRef } from "./types";

/** A generic semantic/visibility tag. Groups may overlap and may form a display hierarchy. */
export interface SemanticVisibilityGroup {
  id: string;
  name: string;
  parentId?: string;
  color?: string;
  category?: string;
  /** Authored visibility toggle. Omitted means visible. */
  visible?: boolean;
}

export type SemanticMembershipTarget =
  | { kind: "feature"; featureId: string }
  | { kind: "body"; bodyId: string }
  /** Triangle ordinals (not raw index offsets) within one mesh-producing feature. */
  | { kind: "meshTriangles"; featureId: string; triangles: number[] }
  /** Stable CAD topology references for face/edge sets. */
  | { kind: "topology"; featureId: string; refs: TopoRef[] };

export interface SemanticGroupMembership {
  groupId: string;
  target: SemanticMembershipTarget;
}

export type SemanticVisibilityOperator = "and" | "or";

export interface SemanticVisibilityQuery {
  groupIds: string[];
  operator?: SemanticVisibilityOperator;
  /** Parent groups include descendants unless explicitly disabled. */
  includeDescendants?: boolean;
}

export interface SemanticVisibilityState {
  groups: Record<string, SemanticVisibilityGroup>;
  memberships: SemanticGroupMembership[];
  /** Optional consumer/display filter. Geometry remains untouched in the document. */
  query?: SemanticVisibilityQuery;
}

export interface ResolvedSemanticSelection {
  featureIds: string[];
  bodyIds: string[];
  meshTriangles: Record<string, number[]>;
  topology: Record<string, TopoRef[]>;
}

export interface MeshMaterialGroup {
  start: number;
  count: number;
  materialIndex: number;
}

export interface FilteredMeshTriangles {
  indices: Uint32Array;
  materialGroups: MeshMaterialGroup[];
}

export interface VisibilityTarget {
  bodyId: string;
  featureIds?: string[];
}

export function emptySemanticVisibility(): SemanticVisibilityState {
  return { groups: {}, memberships: [] };
}

function normalized(state: SemanticVisibilityState | undefined): SemanticVisibilityState {
  return state ?? emptySemanticVisibility();
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function targetKey(target: SemanticMembershipTarget): string {
  switch (target.kind) {
    case "feature":
      return `feature:${target.featureId}`;
    case "body":
      return `body:${target.bodyId}`;
    case "meshTriangles":
      return `mesh:${target.featureId}:${[...new Set(target.triangles)].sort((a, b) => a - b).join(",")}`;
    case "topology":
      return `topology:${target.featureId}:${target.refs
        .map((ref) => JSON.stringify(ref))
        .sort()
        .join("|")}`;
  }
}

export function addSemanticGroup(
  state: SemanticVisibilityState | undefined,
  group: SemanticVisibilityGroup,
): SemanticVisibilityState {
  const current = normalized(state);
  if (!group.id.trim() || current.groups[group.id]) return current;
  const parentId =
    group.parentId && current.groups[group.parentId] && group.parentId !== group.id
      ? group.parentId
      : undefined;
  const nextGroup: SemanticVisibilityGroup = {
    ...group,
    name: group.name.trim() || "Group",
  };
  if (parentId) nextGroup.parentId = parentId;
  else delete nextGroup.parentId;
  return {
    ...current,
    groups: {
      ...current.groups,
      [group.id]: nextGroup,
    },
  };
}

export function descendantGroupIds(
  state: SemanticVisibilityState | undefined,
  groupId: string,
  includeSelf = true,
): string[] {
  const groups = normalized(state).groups;
  if (!groups[groupId]) return [];
  const result: string[] = includeSelf ? [groupId] : [];
  const queue = [groupId];
  const seen = new Set(queue);
  while (queue.length) {
    const parent = queue.shift()!;
    for (const group of Object.values(groups)) {
      if (group.parentId !== parent || seen.has(group.id)) continue;
      seen.add(group.id);
      result.push(group.id);
      queue.push(group.id);
    }
  }
  return result;
}

export function ancestorGroupIds(
  state: SemanticVisibilityState | undefined,
  groupId: string,
  includeSelf = true,
): string[] {
  const groups = normalized(state).groups;
  const result: string[] = [];
  const seen = new Set<string>();
  let current: string | undefined = includeSelf ? groupId : groups[groupId]?.parentId;
  while (current && groups[current] && !seen.has(current)) {
    seen.add(current);
    result.push(current);
    current = groups[current]?.parentId;
  }
  return result;
}

export function updateSemanticGroup(
  state: SemanticVisibilityState | undefined,
  groupId: string,
  patch: Partial<Omit<SemanticVisibilityGroup, "id">>,
): SemanticVisibilityState {
  const current = normalized(state);
  const group = current.groups[groupId];
  if (!group) return current;
  let parentId = patch.parentId === undefined ? group.parentId : patch.parentId || undefined;
  if (
    parentId === groupId ||
    (parentId && !current.groups[parentId]) ||
    (parentId && descendantGroupIds(current, groupId).includes(parentId))
  ) {
    parentId = group.parentId;
  }
  const nextGroup: SemanticVisibilityGroup = {
    ...group,
    ...patch,
    id: groupId,
    name: (patch.name ?? group.name).trim() || group.name,
  };
  if (parentId) nextGroup.parentId = parentId;
  else delete nextGroup.parentId;
  return {
    ...current,
    groups: {
      ...current.groups,
      [groupId]: nextGroup,
    },
  };
}

/** Remove one group, preserving its children as new roots and stripping only this membership tag. */
export function removeSemanticGroup(
  state: SemanticVisibilityState | undefined,
  groupId: string,
): SemanticVisibilityState {
  const current = normalized(state);
  if (!current.groups[groupId]) return current;
  const groups = { ...current.groups };
  delete groups[groupId];
  for (const [id, group] of Object.entries(groups)) {
    if (group.parentId === groupId) groups[id] = { ...group, parentId: undefined };
  }
  const query = current.query
    ? { ...current.query, groupIds: current.query.groupIds.filter((id) => id !== groupId) }
    : undefined;
  return {
    ...current,
    groups,
    memberships: current.memberships.filter((membership) => membership.groupId !== groupId),
    ...(query?.groupIds.length ? { query } : { query: undefined }),
  };
}

export function assignSemanticTarget(
  state: SemanticVisibilityState | undefined,
  groupId: string,
  target: SemanticMembershipTarget,
): SemanticVisibilityState {
  const current = normalized(state);
  if (!current.groups[groupId]) return current;
  const key = targetKey(target);
  if (
    current.memberships.some(
      (membership) => membership.groupId === groupId && targetKey(membership.target) === key,
    )
  ) {
    return current;
  }
  return {
    ...current,
    memberships: [...current.memberships, { groupId, target }],
  };
}

export function unassignSemanticTarget(
  state: SemanticVisibilityState | undefined,
  groupId: string,
  target: SemanticMembershipTarget,
): SemanticVisibilityState {
  const current = normalized(state);
  const key = targetKey(target);
  return {
    ...current,
    memberships: current.memberships.filter(
      (membership) => membership.groupId !== groupId || targetKey(membership.target) !== key,
    ),
  };
}

export const assignFeatureToGroup = (
  state: SemanticVisibilityState | undefined,
  groupId: string,
  featureId: string,
) => assignSemanticTarget(state, groupId, { kind: "feature", featureId });

export const unassignFeatureFromGroup = (
  state: SemanticVisibilityState | undefined,
  groupId: string,
  featureId: string,
) => unassignSemanticTarget(state, groupId, { kind: "feature", featureId });

export const assignBodyToGroup = (
  state: SemanticVisibilityState | undefined,
  groupId: string,
  bodyId: string,
) => assignSemanticTarget(state, groupId, { kind: "body", bodyId });

export const unassignBodyFromGroup = (
  state: SemanticVisibilityState | undefined,
  groupId: string,
  bodyId: string,
) => unassignSemanticTarget(state, groupId, { kind: "body", bodyId });

export function targetAssignedToGroup(
  state: SemanticVisibilityState | undefined,
  groupId: string,
  target: SemanticMembershipTarget,
): boolean {
  const key = targetKey(target);
  return normalized(state).memberships.some(
    (membership) => membership.groupId === groupId && targetKey(membership.target) === key,
  );
}

type SelectionSets = {
  features: Set<string>;
  bodies: Set<string>;
  mesh: Map<string, Set<number>>;
  topology: Map<string, Map<string, TopoRef>>;
};

function emptySelection(): SelectionSets {
  return {
    features: new Set(),
    bodies: new Set(),
    mesh: new Map(),
    topology: new Map(),
  };
}

function addMembership(selection: SelectionSets, target: SemanticMembershipTarget): void {
  if (target.kind === "feature") selection.features.add(target.featureId);
  else if (target.kind === "body") selection.bodies.add(target.bodyId);
  else if (target.kind === "meshTriangles") {
    const triangles = selection.mesh.get(target.featureId) ?? new Set<number>();
    for (const triangle of target.triangles) {
      if (Number.isInteger(triangle) && triangle >= 0) triangles.add(triangle);
    }
    selection.mesh.set(target.featureId, triangles);
  } else {
    const refs = selection.topology.get(target.featureId) ?? new Map<string, TopoRef>();
    for (const ref of target.refs) refs.set(JSON.stringify(ref), ref);
    selection.topology.set(target.featureId, refs);
  }
}

function selectionForGroups(
  state: SemanticVisibilityState,
  groupIds: readonly string[],
): SelectionSets {
  const selected = new Set(groupIds);
  const out = emptySelection();
  for (const membership of state.memberships) {
    if (selected.has(membership.groupId)) addMembership(out, membership.target);
  }
  return out;
}

function unionSelection(a: SelectionSets, b: SelectionSets): SelectionSets {
  const out = emptySelection();
  for (const id of [...a.features, ...b.features]) out.features.add(id);
  for (const id of [...a.bodies, ...b.bodies]) out.bodies.add(id);
  for (const [id, values] of [...a.mesh, ...b.mesh]) {
    const set = out.mesh.get(id) ?? new Set<number>();
    for (const value of values) set.add(value);
    out.mesh.set(id, set);
  }
  for (const [id, values] of [...a.topology, ...b.topology]) {
    const set = out.topology.get(id) ?? new Map<string, TopoRef>();
    for (const [key, value] of values) set.set(key, value);
    out.topology.set(id, set);
  }
  // A full feature membership subsumes its partial selections.
  for (const id of out.features) {
    out.mesh.delete(id);
    out.topology.delete(id);
  }
  return out;
}

function intersectSelection(a: SelectionSets, b: SelectionSets): SelectionSets {
  const out = emptySelection();
  for (const id of a.features) if (b.features.has(id)) out.features.add(id);
  for (const id of a.bodies) if (b.bodies.has(id)) out.bodies.add(id);
  const featureIds = new Set([
    ...a.features,
    ...b.features,
    ...a.mesh.keys(),
    ...b.mesh.keys(),
    ...a.topology.keys(),
    ...b.topology.keys(),
  ]);
  for (const id of featureIds) {
    if (out.features.has(id)) continue;
    const aFull = a.features.has(id);
    const bFull = b.features.has(id);
    const aTriangles = a.mesh.get(id);
    const bTriangles = b.mesh.get(id);
    if ((aFull && bTriangles) || (bFull && aTriangles)) {
      out.mesh.set(id, new Set(aFull ? bTriangles : aTriangles));
    } else if (aTriangles && bTriangles) {
      const intersection = new Set([...aTriangles].filter((value) => bTriangles.has(value)));
      if (intersection.size) out.mesh.set(id, intersection);
    }
    const aTopology = a.topology.get(id);
    const bTopology = b.topology.get(id);
    if ((aFull && bTopology) || (bFull && aTopology)) {
      out.topology.set(id, new Map(aFull ? bTopology : aTopology));
    } else if (aTopology && bTopology) {
      const intersection = new Map([...aTopology].filter(([key]) => bTopology.has(key)));
      if (intersection.size) out.topology.set(id, intersection);
    }
  }
  return out;
}

function resolved(selection: SelectionSets): ResolvedSemanticSelection {
  return {
    featureIds: [...selection.features].sort(),
    bodyIds: [...selection.bodies].sort(),
    meshTriangles: Object.fromEntries(
      [...selection.mesh]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, triangles]) => [id, [...triangles].sort((a, b) => a - b)]),
    ),
    topology: Object.fromEntries(
      [...selection.topology]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, refs]) => [id, [...refs.values()]]),
    ),
  };
}

/**
 * Resolve a semantic filter into concrete full-feature/full-body and partial mesh/topology selection
 * sets. AND is geometry-aware: `whole feature ∩ right-thumb triangles` resolves to those triangles.
 */
export function resolveSemanticVisibilityQuery(
  state: SemanticVisibilityState | undefined,
  query: SemanticVisibilityQuery,
): ResolvedSemanticSelection {
  const current = normalized(state);
  const scopes = unique(query.groupIds)
    .filter((id) => !!current.groups[id])
    .map((id) => (query.includeDescendants === false ? [id] : descendantGroupIds(current, id)));
  if (!scopes.length) return resolved(emptySelection());
  const selections = scopes.map((scope) => selectionForGroups(current, scope));
  const operator = query.operator ?? "or";
  return resolved(
    selections
      .slice(1)
      .reduce(
        (acc, selection) =>
          operator === "and" ? intersectSelection(acc, selection) : unionSelection(acc, selection),
        selections[0]!,
      ),
  );
}

/**
 * Resolve every membership whose group (or ancestor) is toggled off. Consumers subtract this projection
 * from the viewport draw set; the source document and its geometry stay unchanged.
 */
export function resolveHiddenSemanticSelection(
  state: SemanticVisibilityState | undefined,
): ResolvedSemanticSelection {
  const current = normalized(state);
  const hidden = emptySelection();
  for (const membership of current.memberships) {
    const isHidden = ancestorGroupIds(current, membership.groupId).some(
      (groupId) => current.groups[groupId]?.visible === false,
    );
    if (isHidden) addMembership(hidden, membership.target);
  }
  return resolved(hidden);
}

function groupVisibleForTarget(
  state: SemanticVisibilityState,
  target: SemanticMembershipTarget,
): boolean {
  const key = targetKey(target);
  for (const membership of state.memberships) {
    if (targetKey(membership.target) !== key) continue;
    for (const groupId of ancestorGroupIds(state, membership.groupId)) {
      if (state.groups[groupId]?.visible === false) return false;
    }
  }
  return true;
}

function featureParticipates(selection: ResolvedSemanticSelection, featureId: string): boolean {
  return (
    selection.featureIds.includes(featureId) ||
    !!selection.meshTriangles[featureId]?.length ||
    !!selection.topology[featureId]?.length
  );
}

/** Effective whole-body visibility. Partial face/triangle matches keep the containing body present. */
export function semanticTargetVisible(
  state: SemanticVisibilityState | undefined,
  target: VisibilityTarget,
  authoredVisible = true,
  query = state?.query,
): boolean {
  if (!authoredVisible) return false;
  const current = normalized(state);
  if (!groupVisibleForTarget(current, { kind: "body", bodyId: target.bodyId })) return false;
  for (const featureId of target.featureIds ?? []) {
    if (!groupVisibleForTarget(current, { kind: "feature", featureId })) return false;
  }
  if (!query?.groupIds.length) return true;
  const selection = resolveSemanticVisibilityQuery(current, query);
  return (
    selection.bodyIds.includes(target.bodyId) ||
    (target.featureIds ?? []).some((featureId) => featureParticipates(selection, featureId))
  );
}

/** Merge semantic visibility into a derived BodyMeta map without mutating document geometry or metadata. */
export function applySemanticVisibilityToBodyMeta(
  bodyMeta: Record<string, BodyMeta>,
  state: SemanticVisibilityState | undefined,
  targets: readonly VisibilityTarget[],
  query = state?.query,
): Record<string, BodyMeta> {
  const next = { ...bodyMeta };
  for (const target of targets) {
    const authored = bodyMeta[target.bodyId]?.visible !== false;
    const visible = semanticTargetVisible(state, target, authored, query);
    next[target.bodyId] = { ...(bodyMeta[target.bodyId] ?? {}), visible };
  }
  return next;
}

/** Consumer-safe query application (e.g. HumanBodyApp → ThreeDScene) without mutating its source doc. */
export function documentWithVisibilityQuery(
  document: ThreeDDocument,
  query: SemanticVisibilityQuery | undefined,
): ThreeDDocument {
  const semanticVisibility = normalized(document.semanticVisibility);
  return {
    ...document,
    semanticVisibility: {
      ...semanticVisibility,
      ...(query?.groupIds.length ? { query } : { query: undefined }),
    },
  };
}

/**
 * Build a draw index for a semantic triangle subset without modifying the authored mesh.
 *
 * Triangle memberships use triangle ordinals, while three.js material groups use raw index offsets.
 * The returned groups are therefore rebuilt against the compacted index so imported multi-material
 * meshes keep the correct material on every isolated surface.
 */
export function filterMeshTriangles(
  sourceIndices: ArrayLike<number>,
  triangleOrdinals: readonly number[] | null,
  sourceMaterialGroups: readonly MeshMaterialGroup[] = [],
  excludedTriangleOrdinals: readonly number[] = [],
): FilteredMeshTriangles {
  const triangleCount = Math.floor(sourceIndices.length / 3);
  const excluded = new Set(
    excludedTriangleOrdinals.filter(
      (triangle) => Number.isInteger(triangle) && triangle >= 0 && triangle < triangleCount,
    ),
  );
  const selected = (
    triangleOrdinals === null
      ? Array.from({ length: triangleCount }, (_, triangle) => triangle)
      : [...new Set(triangleOrdinals)].filter(
          (triangle) => Number.isInteger(triangle) && triangle >= 0 && triangle < triangleCount,
        )
  )
    .filter((triangle) => !excluded.has(triangle))
    .sort((a, b) => a - b);
  const indices = new Uint32Array(selected.length * 3);
  const materialGroups: MeshMaterialGroup[] = [];

  let previousMaterial: number | undefined;
  for (let outputTriangle = 0; outputTriangle < selected.length; outputTriangle++) {
    const triangle = selected[outputTriangle]!;
    const sourceStart = triangle * 3;
    const outputStart = outputTriangle * 3;
    indices[outputStart] = sourceIndices[sourceStart]!;
    indices[outputStart + 1] = sourceIndices[sourceStart + 1]!;
    indices[outputStart + 2] = sourceIndices[sourceStart + 2]!;

    if (!sourceMaterialGroups.length) continue;
    const materialIndex =
      sourceMaterialGroups.find(
        (group) => sourceStart >= group.start && sourceStart + 3 <= group.start + group.count,
      )?.materialIndex ?? 0;
    const activeGroup = materialGroups.at(-1);
    if (activeGroup && previousMaterial === materialIndex) {
      activeGroup.count += 3;
    } else {
      materialGroups.push({
        start: outputStart,
        count: 3,
        materialIndex,
      });
    }
    previousMaterial = materialIndex;
  }

  return { indices, materialGroups };
}

/**
 * Read semantic ids from glTF/GLB node extras. Blender exports custom string properties, so both a
 * native string array and the `cagi_semantic_groups` JSON-string convention are accepted.
 */
export function semanticGroupIdsFromExtras(extras: unknown): string[] {
  if (!extras || typeof extras !== "object") return [];
  const raw = (extras as Record<string, unknown>).cagi_semantic_groups;
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return Array.isArray(value)
    ? unique(value.filter((id): id is string => typeof id === "string" && !!id.trim()))
    : [];
}
