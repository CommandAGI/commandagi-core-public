"use client";

// THE PCB LAYER LIST — a RENDERING IDIOM over the semantic tag groups, and nothing more.
//
// The familiar list (ordered top to bottom, colour-coded, eye icons) is what a PCB tool has instead of
// a generic tag tree, and the two things a tag tree does not have are the ORDER and the COLOUR. Both
// come from the layer stack, computed on every render by `pcbLayerRows`. Nothing here reads a position
// off the tag tree and the generator writes none there — a presentation order that becomes a second
// source of truth is the defect that deleted `ThreeDDocument.order` one level up.
//
// So this component owns no model. It renders rows, and its eye calls `setLayerVisible`, which is the
// same `SemanticVisibilityGroup.visible` the generic `VisibilityGroupsPanel` and `CadLayerOverlay`
// already read. There is no second visibility mechanism for boards.

import { Eye, EyeOff } from "lucide-react";
import type { LayerStack } from "../../model/layer-stack";
import { pcbLayerRows } from "../../model/layer-planes";
import type { SemanticVisibilityState } from "@commandagi/3d-core/visibility-groups";
import { useTranslations } from "../../messages";

interface Props {
  /** The cross-section the board states, or `null` when it states none. */
  stack: LayerStack | null;
  /** The projected document's tag state — identity and eye, never order. */
  visibility: SemanticVisibilityState | undefined;
  /** Why no planes exist, when a stack was present but could not place its conductors. */
  refusal: string | null;
  onToggle: (layerName: string, visible: boolean) => void;
}

export default function PcbLayerList({ stack, visibility, refusal, onToggle }: Props) {
  const t = useTranslations("editors.eda.pcbLayerList");
  const rows = stack && !refusal ? pcbLayerRows(stack, visibility) : [];

  return (
    <div className="eda-layer-list cagi-stage-safe-left">
      <div className="eda-layer-list-title">{t("title")}</div>
      {refusal ? (
        <p className="eda-layer-list-note">{refusal}</p>
      ) : !stack ? (
        <p className="eda-layer-list-note">{t("noStack")}</p>
      ) : (
        <ul>
          {rows.map((row) => (
            <li key={row.groupId} data-role={row.role}>
              <span className="eda-layer-swatch" style={{ background: row.color }} aria-hidden />
              <span className="eda-layer-name">{row.name}</span>
              <span className="eda-layer-meta">
                {row.offsetMm === null
                  ? t("noOffset")
                  : t("offset", { mm: row.offsetMm.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") })}
                {row.memberCount > 0 ? ` · ${t("members", { count: row.memberCount })}` : ""}
              </span>
              <button
                type="button"
                title={row.visible ? t("hide", { layer: row.name }) : t("show", { layer: row.name })}
                aria-label={row.visible ? t("hide", { layer: row.name }) : t("show", { layer: row.name })}
                aria-pressed={!row.visible}
                onClick={() => onToggle(row.name, !row.visible)}
              >
                {row.visible ? <Eye size={13} /> : <EyeOff size={13} />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
