import { Fragment, useEffect, useMemo, useRef, type ComponentType } from "react";
import {
  PencilRuler,
  Box,
  Cylinder,
  Circle,
  Cone,
  RotateCw,
  Layers,
  Slice,
  Scissors,
  Spline,
  Waves,
  Cable,
  Grid3x3,
  CircleDot,
  FlipHorizontal2,
  MoveDiagonal,
  Copy,
  CornerDownRight,
  Ruler,
  Square,
  Undo2,
  FoldVertical,
  Construction,
  SquareStack,
  Upload,
  Eraser,
  Type,
  Frame,
  Component,
  Shapes,
  ChevronUp,
  ChevronDown,
  Trash2,
  EyeOff,
  Eye,
  Sparkles,
  Activity,
  Boxes,
  Atom,
  Network,
  Braces,
  Bone,
  type LucideIcon,
  Sun,
} from "lucide-react";
import { clsx } from "clsx";
import { useTranslations } from "../../messages";
import { useDocumentStore } from "../store/context";
import { featureList, shownFeatureNames } from "@commandagi/3d-core/document";
import { bandedFeatureList, presentationMins } from "@commandagi/3d-core/feature-graph";
import { sketchesByPinnedFeature } from "@commandagi/3d-core/sketch/pins";
import type { Feature, FeatureType } from "@commandagi/3d-core/types";
import type { HostDeclaredBy } from "../model/code-parts";
import { bodyOfFeature, bodyOfFeatureRow, featureOfBody } from "../model/selection-link";
import {
  dynamicsNodes,
  type DynamicsGraphNode,
} from "@commandagi/3d-core/dynamics-graph";
import type { DynamicsSolver } from "@commandagi/3d-core/types";
import { annotationText, annotationKindLabel } from "@commandagi/3d-core/annotations";

type IconType = LucideIcon;

const FEATURE_ICONS: Record<FeatureType, IconType> = {
  sketch: PencilRuler,
  extrude: Box,
  revolve: RotateCw,
  sweep: Spline,
  curve: Spline,
  rod: Cable,
  loft: Waves,
  fillet: Circle,
  chamfer: Scissors,
  shell: Slice,
  box: Box,
  import: Upload,
  cylinder: Cylinder,
  sphere: Circle,
  cone: Cone,
  linearPattern: Grid3x3,
  circularPattern: CircleDot,
  pathPattern: Spline,
  mirror: FlipHorizontal2,
  datumPlane: Layers,
  datumAxis: MoveDiagonal,
  datumPoint: CircleDot,
  draft: Component,
  hole: CircleDot,
  thread: Cylinder,
  rib: Slice,
  coil: Spline,
  combine: Shapes,
  offsetFaces: Component,
  thicken: Layers,
  trimSurface: Scissors,
  untrimSurface: Eraser,
  extendSurface: MoveDiagonal,
  stitch: Shapes,
  replaceFace: Copy,
  offsetSurface: Copy,
  split: Slice,
  scale: MoveDiagonal,
  dome: Circle,
  wrapText: Type,
  deleteFace: Eraser,
  fullRound: Circle,
  sheetMetal: Ruler,
  sheetCorner: Square,
  sheetConvert: Box,
  sheetRefold: FoldVertical,
  sheetBase: Square,
  sheetFlange: CornerDownRight,
  sheetHem: Undo2,
  sheetFold: FoldVertical,
  sheetForm: Waves,
  unfold: Frame,
  frameMember: Construction,
  endCap: SquareStack,
  copyBody: Copy,
  transform: MoveDiagonal,
  externalPart: Component,
  subdivBody: Shapes,
  meshBody: Sparkles,
  meshModifier: Layers,
  makeHuman: Activity,
  pointCloud: CircleDot,
  gaussianSplat: Sparkles,
  skeleton: Activity,
  volume: Boxes,
  molecule: Atom,
  graph: Network,
  generate: Sparkles,
  pcbTrace: Spline,
  copperPour: Layers,
  generateVia: CircleDot,
  platedHole: Circle,
  code: Braces,
};

function featureIcon(type: FeatureType): IconType {
  return FEATURE_ICONS[type] ?? Component;
}

// Icons for the dynamics op-graph nodes — one per solver family.
const DYN_ICONS: Record<DynamicsSolver, IconType> = {
  constraint: Boxes,
  rigid: Boxes,
  soft: Activity,
  cloth: Waves,
  rod: Cable,
  particles: Activity,
  fluid: Waves,
  thermal: Activity,
  "scalar-transport": Waves,
  // The electrical rung of the same voxel kernel — a NETWORK, like `em`, because what it solves is a
  // potential over connected conductors.
  electroquasistatic: Network,
  // The COUPLED electro-thermal pair. `Activity` rather than `Network`, because the thing a reader
  // needs to recognise is that it produces a FIELD over a solid -- the network is how it gets there.
  electrothermal: Activity,
  // Steady conduction over declared sources — a FIELD over a solid, exactly as the coupled pair is.
  conduction: Activity,
  em: Network,
  molecular: Atom,
  physiology: Activity,
  vessel: Waves,
  muscle: Activity,
  // A network, like `em` — what a neural stage integrates IS a weighted directed graph with delays.
  neural: Network,
  // The molecule glyph: at either rung what a reaction stage transforms is chemical species.
  reaction: Atom,
  // Radiating outward from a source — the one thing true at every rung of the optics ladder, where a
  // ray glyph would already be a claim about which rung is behind the stage.
  optics: Sun,
  // A burning star radiating: the one thing a pyrotechnic stage does at every moment of its life.
  pyro: Sparkles,
  // A fleet holding formation — the stage's product is the constraint between bodies, not any one path.
  choreography: Boxes,
};

/** "positions(3), sources(1)" — the channels + their feature counts, for the node's data-flow line. */
function channelSummary(node: DynamicsGraphNode): string {
  const fmt = (chs: DynamicsGraphNode["inputs"]) =>
    chs.length ? chs.map((c) => `${c.channel}(${c.features.length})`).join(", ") : "—";
  return `in: ${fmt(node.inputs)} → out: ${fmt(node.outputs)}`;
}

export function FeatureTree() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.featureTree");

  const doc = useStore((s) => s.doc);
  const selectedFeature = useStore((s) => s.selectedFeature);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const partLoadIssues = useStore((s) => s.partLoadIssues);

  const selectFeature = useStore((s) => s.selectFeature);
  const selectBody = useStore((s) => s.selectBody);
  const selectedBody = useStore((s) => s.selectedBody);
  // ONE SELECTION (`../model/selection-link.ts`): a body picked in the viewport marks the row of the feature that made
  // it (a face or an edge picked selects no feature, so its body's row is marked), and the row is scrolled into view.
  const picked = selectedFeature ?? featureOfBody(doc, rebuildResult, selectedBody);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picked) return;
    const row = scroller.current?.querySelector<HTMLElement>(`.tree-item[data-feature="${CSS.escape(picked)}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [picked]);
  // A row picks the feature and the body it made, so the viewport outlines it (a sketch's row: no body).
  const pickRow = (id: string) => {
    selectFeature(id);
    const { selectedBody: now, doc: d, rebuildResult: built } = useStore.getState();
    if (!bodyOfFeatureRow(d, built, id, now)) selectBody(bodyOfFeature(d, built, id));
  };
  const selectedBone = useStore((s) => s.selectedBone);
  const selectBone = useStore((s) => s.selectBone);
  const selectArmature = useStore((s) => s.selectArmature);
  const setPoseMode = useStore((s) => s.setPoseMode);
  const removeArmature = useStore((s) => s.removeArmature);
  const startSketch = useStore((s) => s.startSketch);
  const editSketch = useStore((s) => s.editSketch);
  const toggleSuppress = useStore((s) => s.toggleSuppress);
  const reorderFeature = useStore((s) => s.reorderFeature);
  const deleteFeature = useStore((s) => s.deleteFeature);
  const toggleSolver = useStore((s) => s.toggleSolver);
  const removeAnnotation = useStore((s) => s.removeAnnotation);
  const updateAnnotation = useStore((s) => s.updateAnnotation);

  // A code part is ONE row naming its file: what the file declared is the file's to change, so its features
  // are not listed (a rebuild error on any of them shows on the part's row).
  const features = featureList(doc).filter((f) => !f.declaredBy || f.id === f.declaredBy.id);
  // Each row's name is its own; where a file gives several features one name, the row says which of them it is.
  const shownName = shownFeatureNames(features);
  // Each row's earliest place and the sketches pinned to it, once per document: asked per row, each walked the whole
  // graph, and the exocortex helmet's 360 rows took the page's thread for 13 to 23 s of its first open.
  const earliest = useMemo(() => presentationMins(doc), [doc]);
  const pinnedTo = useMemo(() => {
    const sketches = featureList(doc)
      .filter((f): f is Extract<Feature, { type: "sketch" }> => f?.type === "sketch")
      .map((f) => ({ id: f.id, sketch: f.sketch }));
    return sketchesByPinnedFeature(sketches);
  }, [doc]);
  const earliestFeatureIndex = (id: string) => earliest.get(id) ?? 0;
  const sketchesPinnedTo = (id: string) => pinnedTo.get(id) ?? [];
  const codeErrorOf = (blockId: string): string | undefined => {
    for (const f of Object.values(doc.features)) {
      if (f.declaredBy?.id !== blockId) continue;
      const e = rebuildResult?.errors[f.id];
      if (e) return `${f.name}: ${e}`;
    }
    return undefined;
  };
  /**
   * THE BANDS, RENDERED. `doc.presentation.groups` is a PREFERENCE the document carries — W7/W8's
   * four PCB bands are exactly this — and until now nothing in either package read it: this tree
   * emitted one fixed "Features" label and a board with four bands drew as one flat list. The header
   * for a run comes from the GROUP'S OWN NAME, so a domain that adds a band adds no code here.
   *
   * A group the graph splits produces two runs and therefore two headers, deliberately: `pcb-bands.ts`
   * states that a band separated by a real dependency is shown SPLIT because the dependency is the
   * truth, and merging the runs here would hide it.
   */
  const bands = bandedFeatureList(doc);
  const bandHeaderAt = new Map<string, string>();
  for (const band of bands) {
    const first = band.features[0];
    if (band.group && first) bandHeaderAt.set(first.id, band.group.name);
  }
  const planes = Object.values(doc.planes);
  const annotations = doc.annotations ?? [];
  const armatures = doc.armatures ?? [];
  // The dynamics OP-GRAPH nodes derived from doc.dynamics — one per active solver family, with its typed
  // input/output channels. This surfaces "what data is where" (positions → orientations, sources →
  // particles) right in the feature tree. Empty for a plain design (no dynamics enabled).
  const dynNodes = dynamicsNodes(doc);

  return (
    <div className="section" style={{ display: "flex", flexDirection: "column", minHeight: 0 }}>
      <div className="scroll threed-tree-scroll" ref={scroller}>
        {/* Datum planes — the base XY/XZ/YZ origin planes, plus any datum-plane
            features, are all selectable datums you can sketch on. */}
        <div className="tree-group-label">{t("datumPlanesLabel")}</div>
        {planes.map((plane) => (
          <div
            key={plane.id}
            className="tree-item"
            title={t("newSketchOnTitle", { name: plane.name })}
            onClick={() => startSketch({ type: "datum", plane: plane.id })}
          >
            <span className="icon">
              <Layers size={14} />
            </span>
            <span className="name">{plane.name}</span>
            <span className="badge">{t("datumBadge")}</span>
          </div>
        ))}
        {/* A curve's start plane (normal to it where it starts): where a profile to sweep along it is drawn. */}
        {features
          .filter((f) => f.type === "curve" && !f.suppressed)
          .map((curve) => {
            const name = t("curveStartPlane", { name: curve.name });
            return (
              <div
                key={`start-${curve.id}`}
                className="tree-item"
                title={t("newSketchOnTitle", { name })}
                onClick={() => startSketch({ type: "datum", plane: curve.id })}
              >
                <span className="icon">
                  <Layers size={14} />
                </span>
                <span className="name">{name}</span>
                <span className="badge">{t("datumBadge")}</span>
              </div>
            );
          })}

        {/* Feature timeline */}
        {features.length > 0 && bandHeaderAt.size === 0 && (
          <div className="tree-group-label">{t("featuresLabel")}</div>
        )}
        {features.map((feature, index) => {
          const bandHeader = bandHeaderAt.get(feature.id);
          const block = feature.declaredBy;
          const Icon = block ? featureIcon("code") : featureIcon(feature.type);
          const linkedIssue = partLoadIssues[feature.id];
          // A code part whose file did not run is still its stored code feature, carrying why (`model/code-parts.ts`):
          // that reason is the row's error, ahead of anything a rebuild said.
          const unrun = feature.type === "code" ? (feature.error ?? `${feature.source}: not run`) : undefined;
          const error =
            linkedIssue?.severity === "error"
              ? linkedIssue.message
              : unrun ?? rebuildResult?.errors[feature.id] ?? (block ? codeErrorOf(feature.id) : undefined);
          return (
            <Fragment key={feature.id}>
            {bandHeader && <div className="tree-group-label">{bandHeader}</div>}
            <div
              className={clsx("tree-item", {
                selected: picked === feature.id,
                suppressed: feature.suppressed,
                errored: !!error,
              })}
              title={
                linkedIssue?.message ??
                error ??
                (feature.type === "sketch"
                  ? t("sketchEditTitle", { name: shownName.get(feature.id) ?? feature.name })
                  : (shownName.get(feature.id) ?? feature.name))
              }
              data-code={block ? "declared" : feature.type === "code" ? "not-run" : undefined}
              data-feature={feature.id}
              onClick={() => pickRow(feature.id)}
              onDoubleClick={feature.type === "sketch" ? () => editSketch(feature.id) : undefined}
            >
              <span className="icon">
                <Icon size={14} />
              </span>
              <span className="name">{block ? block.source : (shownName.get(feature.id) ?? feature.name)}</span>
              {(block || feature.type === "code") && <span className="badge">{t("codeBadge")}</span>}
              {/* A host code part shown with no host to run it: the outputs are the folder's last result, said so. */}
              {block && block.id === feature.id && (block as HostDeclaredBy).hostRun?.last && (
                <span className="badge" data-code="last-result" title={t("hostCodeLastResultTitle", { source: block.source })}>
                  {t("hostCodeLastResult")}
                </span>
              )}
              <span className="actions" onClick={(e) => e.stopPropagation()}>
                <button
                  title={feature.suppressed ? t("unsuppressTitle") : t("suppressTitle")}
                  onClick={() => toggleSuppress(feature.id)}
                >
                  {feature.suppressed ? <Eye size={11} /> : <EyeOff size={11} />}
                </button>
                {/* A sketch that PINS to a body cannot move above the feature that built it — it
                    would evaluate before the thing it follows exists. Disabled with the reason in the
                    tooltip, rather than allowed and then reported by the rebuild as a missing body. */}
                <button
                  title={
                    index > 0 && index <= earliestFeatureIndex(feature.id)
                      ? t("moveUpPinnedTitle")
                      : t("moveUpTitle")
                  }
                  disabled={index === 0 || index <= earliestFeatureIndex(feature.id)}
                  onClick={() => reorderFeature(feature.id, index - 1)}
                >
                  <ChevronUp size={11} />
                </button>
                <button
                  title={t("moveDownTitle")}
                  disabled={index === features.length - 1}
                  onClick={() => reorderFeature(feature.id, index + 1)}
                >
                  <ChevronDown size={11} />
                </button>
                {/* Deleting is still allowed — a dangling pin fails loudly on the next rebuild, which
                    is the correct outcome and better than a modal blocking an edit. What was missing
                    was knowing BEFORE, so the count of dependent sketches goes in the tooltip. */}
                <button
                  className="danger"
                  title={
                    sketchesPinnedTo(feature.id).length > 0
                      ? t("deleteFeaturePinnedTitle", {
                          count: sketchesPinnedTo(feature.id).length,
                        })
                      : t("deleteFeatureTitle")
                  }
                  onClick={() => deleteFeature(feature.id)}
                >
                  <Trash2 size={11} />
                </button>
              </span>
            </div>
            </Fragment>
          );
        })}

        {/* Dynamics op-graph — one node per solver STAGE, showing its data-flow channels. */}
        {dynNodes.length > 0 && <div className="tree-group-label">{t("dynamicsLabel")}</div>}
        {dynNodes.map((node) => {
          // A solver kind is open (a domain names its own families), so an unrecognised one falls to the
          // generic activity glyph rather than to an index error.
          const Icon = DYN_ICONS[node.solver as keyof typeof DYN_ICONS] ?? Activity;
          // A plan can run the same family twice — a body deforms soft tissue AND ventilates the lungs,
          // both `soft`. The row is named after the STAGE so those two are told apart, and the family
          // rides the detail line so naming the stage does not cost the reader the kind of solve it is.
          const detail =
            node.label === node.familyLabel
              ? channelSummary(node)
              : `${node.familyLabel} · ${channelSummary(node)}`;
          return (
            <div key={node.id} className="tree-item tree-dyn-node" title={detail}>
              <span className="icon">
                <Icon size={14} />
              </span>
              <span className="tree-dyn-body">
                <span className="name">{node.label}</span>
                <span className="tree-dyn-channels">{detail}</span>
              </span>
              {/* The toggle writes into THIS document's per-family activation ladder, which is keyed by
                  the 3D physics families — so it governs the FAMILY, not this one stage, and says so.
                  A stage graph's solver kind is open — a domain names its own — and a family with no
                  entry in that ladder has nothing to toggle, so it is shown without a control rather
                  than with one that would silently do nothing. */}
              {node.solver in DYN_ICONS && (
                <span className="actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    title={t("toggleFamilyTitle", {
                      enabled: node.enabled,
                      family: node.familyLabel,
                    })}
                    onClick={() =>
                      toggleSolver(node.solver as keyof typeof DYN_ICONS, !node.enabled)
                    }
                  >
                    {node.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                  </button>
                </span>
              )}
            </div>
          );
        })}

        {/* Armatures (skeletal animation) — bone hierarchies that skin a bound mesh. Click a bone to select
            it; the Rig panel drives pose/keyframe/ragdoll. Distinct from the SWC `skeleton` primitive. */}
        {armatures.length > 0 && <div className="tree-group-label">{t("armaturesLabel")}</div>}
        {armatures.map((arm) => (
          <div key={arm.id}>
            <div
              className="tree-item"
              title={t("armatureTitle", { name: arm.name, count: arm.bones.length })}
              onClick={() => selectArmature(arm.id)}
            >
              <span className="icon">
                <Bone size={14} />
              </span>
              <span className="name">{arm.name}</span>
              <span className="badge">{arm.bones.length}</span>
              <span className="actions" onClick={(e) => e.stopPropagation()}>
                <button
                  className="danger"
                  title={t("deleteArmatureTitle")}
                  onClick={() => removeArmature(arm.id)}
                >
                  <Trash2 size={11} />
                </button>
              </span>
            </div>
            {arm.bones.map((b) => (
              <div
                key={b.id}
                className={clsx("tree-item", { selected: selectedBone?.boneId === b.id })}
                style={{ paddingLeft: 24 }}
                title={t("boneTitle", { name: b.name })}
                onClick={() => {
                  selectBone({ armatureId: arm.id, boneId: b.id });
                  setPoseMode(true);
                }}
              >
                <span className="icon">
                  <Bone size={12} />
                </span>
                <span className="name">{b.name}</span>
              </div>
            ))}
          </div>
        ))}

        {/* GD&T / dimensions & annotations — the additive annotation layer (doc.annotations). */}
        {annotations.length > 0 && <div className="tree-group-label">{t("annotationsLabel")}</div>}
        {annotations.map((ann) => (
          <div
            key={ann.id}
            className="tree-item"
            title={`${annotationKindLabel(ann.type)}: ${annotationText(ann)}`}
          >
            <span className="icon">
              <PencilRuler size={14} />
            </span>
            <span className="name">{annotationText(ann)}</span>
            <span className="actions" onClick={(e) => e.stopPropagation()}>
              <button
                title={ann.visible === false ? t("showAnnotationTitle") : t("hideAnnotationTitle")}
                onClick={() => updateAnnotation(ann.id, { visible: ann.visible === false })}
              >
                {ann.visible === false ? <EyeOff size={11} /> : <Eye size={11} />}
              </button>
              <button
                className="danger"
                title={t("deleteAnnotationTitle")}
                onClick={() => removeAnnotation(ann.id)}
              >
                <Trash2 size={11} />
              </button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
