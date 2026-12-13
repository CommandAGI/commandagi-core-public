import { useMemo } from "react";
import { LayerOverlay, LayerToggle, type LayerGroup } from "@commandagi/appkit-ui/viewport";
import { useDocumentStore } from "../store/context";
import { emptySemanticVisibility } from "@commandagi/3d-core/visibility-groups";
import { useTranslations } from "../../messages";
import { effectiveBodyMeta } from "../model/body-meta";
import { shownFeatureNames } from "@commandagi/3d-core/document";

/**
 * WHAT AM I LOOKING AT — the 3D editor's in-viewport visibility control, on the shared overlay
 * (`@commandagi/appkit-ui/viewport`), one per pane.
 *
 * Three lists, in the order you reach for them: the BODIES this rebuild produced, the SEMANTIC GROUPS
 * the document declares (an assembly's sub-assemblies, an anatomy's systems — overlapping tags, not a
 * tree), and the scene toggles that answer "can I see inside it" (grid, edges, section).
 *
 * ## Why here and not in the right dock
 *
 * The Properties panel already lets you hide a body, and that is the right home for editing one body's
 * material and transform. It is the wrong home for the thing you do a dozen times a minute while
 * orbiting — and it is unreachable per-pane: in a 2x2 the dock has one selection while four cameras are
 * each asking their own question. So visibility is on the pane, and the dock keeps authoring.
 *
 * ## The read-at-click-time rule
 *
 * `isHidden` and every toggle read the CURRENT document off the store (`useStore.getState()`), never the
 * `doc` captured for this render. React does not re-render between two clicks in the same tick, so two
 * quick ticks computed from one snapshot and the second silently discarded the first — turning five
 * bodies off would leave exactly one off. The store is the authority; there is no React copy to go
 * stale.
 */
export function CadLayerOverlay() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.layers");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const display = useStore((s) => s.display);
  const setDisplay = useStore((s) => s.setDisplay);

  // A body's user-given name when it has one; otherwise its id, which is what the feature tree shows.
  // Never a translated string: a body's name belongs to the document (.old/docs/product/I18N.md §1c).
  const groups = useMemo<LayerGroup[]>(() => {
    const meta = effectiveBodyMeta(doc, rebuildResult);
    const bodies = [
      ...(rebuildResult?.bodies ?? []).map((b) => b.id),
      ...(rebuildResult?.meshBodies ?? []).map((b) => b.id),
    ];
    const semantic = doc.semanticVisibility ?? emptySemanticVisibility();
    const out: LayerGroup[] = [];
    // Two bodies a file gives one name are listed apart, as the feature tree lists their features.
    const shown = shownFeatureNames(bodies.map((id) => ({ id, name: meta[id]?.name ?? id })));
    if (bodies.length)
      out.push({
        id: "bodies",
        items: bodies.map((id) => ({ id: `body:${id}`, label: shown.get(id) ?? id })),
      });
    const tags = Object.values(semantic.groups);
    if (tags.length)
      out.push({
        id: "groups",
        label: t("groups"),
        items: tags.map((g) => ({ id: `group:${g.id}`, label: g.name, color: g.color })),
      });
    return out;
  }, [doc.bodyMeta, doc.semanticVisibility, rebuildResult, t]);

  // Read-at-click-time, off the store — see the header. `visible` defaults to true, so a body the
  // rebuild has just produced is DRAWN: the list records what is hidden, never what is shown, which is
  // what makes a document that grows a body show it without an edit here.
  const isHidden = (key: string) => {
    const live = useStore.getState().doc;
    if (key.startsWith("body:")) return live.bodyMeta?.[key.slice(5)]?.visible === false;
    const groupIds = live.semanticVisibility?.query?.groupIds ?? [];
    // A group is "hidden" when a query is filtering TO other groups and this one is not among them —
    // no query at all means everything is shown, which is the empty-state a fresh document is in.
    return groupIds.length > 0 && !groupIds.includes(key.slice(6));
  };

  const toggle = (key: string) => {
    const store = useStore.getState();
    if (key.startsWith("body:")) {
      store.toggleBodyVisibility(key.slice(5));
      return;
    }
    const id = key.slice(6);
    const live = store.doc;
    const state = live.semanticVisibility ?? emptySemanticVisibility();
    const current = state.query?.groupIds ?? [];
    const next = current.includes(id) ? current.filter((g) => g !== id) : [...current, id];
    store.commitDoc(
      {
        ...live,
        semanticVisibility: {
          ...state,
          query: next.length
            ? {
                groupIds: next,
                operator: state.query?.operator ?? "or",
                includeDescendants: state.query?.includeDescendants ?? true,
              }
            : undefined,
        },
      },
      "semantic-visibility",
    );
  };

  const setAllBodies = (hidden: boolean) => {
    const store = useStore.getState();
    for (const g of groups) {
      for (const item of g.items) {
        if (!item.id.startsWith("body:")) continue;
        const id = item.id.slice(5);
        if ((store.doc.bodyMeta?.[id]?.visible === false) !== hidden)
          useStore.getState().toggleBodyVisibility(id);
      }
    }
  };

  return (
    <LayerOverlay
      // Over a georeferenced ground the status bar (./MatrixStatusBar.tsx) holds the view's foot: the button stands above it.
      className={doc.environment?.georeference ? "bottom-8" : undefined}
      label={t("label")}
      groups={groups}
      isHidden={isHidden}
      onToggle={toggle}
      onSetAll={setAllBodies}
      extras={
        <>
          <LayerToggle
            on={display.showGrid}
            label={t("grid")}
            onToggle={() => setDisplay({ showGrid: !useStore.getState().display.showGrid })}
          />
          <LayerToggle
            on={display.showEdges}
            label={t("edges")}
            onToggle={() => setDisplay({ showEdges: !useStore.getState().display.showEdges })}
          />
          <LayerToggle
            on={!!display.section?.enabled}
            label={t("section")}
            hint={t("sectionHint")}
            onToggle={() => {
              const cur = useStore.getState().display.section;
              setDisplay({ section: { ...cur, enabled: !cur?.enabled } });
            }}
          />
        </>
      }
    />
  );
}
