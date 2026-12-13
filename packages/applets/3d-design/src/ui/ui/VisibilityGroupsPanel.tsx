import { Eye, EyeOff, Plus, Trash2 } from "lucide-react";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { newId } from "@commandagi/3d-core/ids";
import {
  addSemanticGroup,
  assignFeatureToGroup,
  emptySemanticVisibility,
  removeSemanticGroup,
  targetAssignedToGroup,
  unassignFeatureFromGroup,
  updateSemanticGroup,
  type SemanticVisibilityState,
} from "@commandagi/3d-core/visibility-groups";

/**
 * Generic overlapping semantic tags for anatomy, PCB, mechanical assemblies, imported models, etc.
 * Membership checkboxes intentionally permit many groups per feature/body.
 */
export function VisibilityGroupsPanel() {
  const useStore = useDocumentStore();
  const doc = useStore((state) => state.doc);
  const selectedFeature = useStore((state) => state.selectedFeature);
  const selectedBody = useStore((state) => state.selectedBody);
  const rebuildResult = useStore((state) => state.rebuildResult);
  // A group holds features. Resolve a viewport body selection back to the latest feature of its lineage before
  // persisting group membership.
  const stableSelectedFeature =
    selectedFeature ??
    (selectedBody
      ? (rebuildResult?.bodies.find((body) => body.id === selectedBody)?.featureIds.at(-1) ??
        rebuildResult?.meshBodies.find((body) => body.id === selectedBody)?.featureId ??
        null)
      : null);
  const state = doc.semanticVisibility ?? emptySemanticVisibility();
  const groups = Object.values(state.groups);

  const commit = (next: SemanticVisibilityState) =>
    useStore.getState().commitDoc({ ...doc, semanticVisibility: next }, "semantic-visibility");

  const add = () => {
    const id = newId("group");
    commit(
      addSemanticGroup(state, {
        id,
        name: `Group ${groups.length + 1}`,
        color: "#69a7ff",
      }),
    );
  };

  const setQueryGroups = (groupIds: string[]) =>
    commit({
      ...state,
      query: groupIds.length
        ? {
            groupIds,
            operator: state.query?.operator ?? "or",
            includeDescendants: state.query?.includeDescendants ?? true,
          }
        : undefined,
    });

  return (
    <Section
      id="visibility-groups"
      title="Semantic groups"
      defaultOpen={false}
      actions={
        <button type="button" title="Create semantic group" onClick={add}>
          <Plus size={14} />
        </button>
      }
    >
      <div className="hintline">
        Overlapping tags organize stable parts plus imported face/triangle memberships. Viewport
        body selections are anchored to their authoring feature, never a rebuild-local body number.
      </div>

      {groups.length > 0 && (
        <>
          <label className="field">
            <span>filter logic</span>
            <select
              value={state.query?.operator ?? "or"}
              onChange={(event) =>
                commit({
                  ...state,
                  query: state.query?.groupIds.length
                    ? { ...state.query, operator: event.target.value as "and" | "or" }
                    : undefined,
                })
              }
            >
              <option value="or">Match any (OR)</option>
              <option value="and">Match all (AND)</option>
            </select>
          </label>

          <div className="scroll">
            {groups.map((group) => {
              const featureTarget = stableSelectedFeature
                ? { kind: "feature" as const, featureId: stableSelectedFeature }
                : null;
              const featureAssigned =
                !!featureTarget && targetAssignedToGroup(state, group.id, featureTarget);
              const filtering = state.query?.groupIds.includes(group.id) ?? false;

              return (
                <div
                  key={group.id}
                  style={{
                    borderBottom: "1px solid var(--border, rgba(127,127,127,.22))",
                    padding: "6px 0",
                  }}
                >
                  <div className="tree-item">
                    <input
                      type="color"
                      value={group.color ?? "#69a7ff"}
                      aria-label={`${group.name} color`}
                      onChange={(event) =>
                        commit(updateSemanticGroup(state, group.id, { color: event.target.value }))
                      }
                      style={{ width: 22, height: 22, padding: 0 }}
                    />
                    <input
                      className="name"
                      value={group.name}
                      aria-label="Group name"
                      onChange={(event) =>
                        commit(updateSemanticGroup(state, group.id, { name: event.target.value }))
                      }
                    />
                    <span className="actions">
                      <button
                        type="button"
                        title={group.visible === false ? "Show group" : "Hide group"}
                        onClick={() =>
                          commit(
                            updateSemanticGroup(state, group.id, {
                              visible: group.visible === false,
                            }),
                          )
                        }
                      >
                        {group.visible === false ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                      <button
                        type="button"
                        title="Delete group"
                        onClick={() => commit(removeSemanticGroup(state, group.id))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </span>
                  </div>

                  <label className="field">
                    <span>category</span>
                    <input
                      value={group.category ?? ""}
                      placeholder="e.g. Anatomy"
                      onChange={(event) =>
                        commit(
                          updateSemanticGroup(state, group.id, { category: event.target.value }),
                        )
                      }
                    />
                  </label>
                  <label className="field">
                    <span>parent</span>
                    <select
                      value={group.parentId ?? ""}
                      onChange={(event) =>
                        commit(
                          updateSemanticGroup(state, group.id, { parentId: event.target.value }),
                        )
                      }
                    >
                      <option value="">None</option>
                      {groups
                        .filter((candidate) => candidate.id !== group.id)
                        .map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </option>
                        ))}
                    </select>
                  </label>

                  <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
                    <label>
                      <input
                        type="checkbox"
                        checked={filtering}
                        onChange={() =>
                          setQueryGroups(
                            filtering
                              ? (state.query?.groupIds ?? []).filter((id) => id !== group.id)
                              : [...(state.query?.groupIds ?? []), group.id],
                          )
                        }
                      />{" "}
                      filter
                    </label>
                    {featureTarget && (
                      <label>
                        <input
                          type="checkbox"
                          checked={featureAssigned}
                          onChange={() =>
                            commit(
                              featureAssigned
                                ? unassignFeatureFromGroup(state, group.id, featureTarget.featureId)
                                : assignFeatureToGroup(state, group.id, featureTarget.featureId),
                            )
                          }
                        />{" "}
                        selected feature
                      </label>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {state.query?.groupIds.length ? (
            <button type="button" onClick={() => setQueryGroups([])}>
              Clear semantic filter
            </button>
          ) : null}
        </>
      )}
    </Section>
  );
}
