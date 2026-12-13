"use client";

// THE PIN GESTURE'S ONE PIECE OF CHROME.
//
// A pin ties a sketch point to the model — "this corner of the rectangle IS that block's bottom-left
// corner, projected onto this plane" — and the two things that decides are both chosen HERE, before
// the click: WHAT to look for under the cursor, and WHICH POINT of it to take once flattened. The
// viewport then does exactly that and nothing else. Deciding after the click instead would mean
// guessing between the face and the solid behind it, and a reference that silently followed the wrong
// entity is the failure that makes associativity untrustworthy — it looks right until the model moves.
//
// The anchor grid reads in SKETCH-PLANE orientation, which is the whole point of "as they would be
// when projected": bottom-left is min-u/min-v of the flattened silhouette, not a corner that exists
// in 3D.
import { useEffect } from "react";
import { Pin, X } from "lucide-react";
import clsx from "clsx";
import { useDocumentStore } from "../store/context";
import type { SketchPinAnchor, SketchPinTarget } from "@commandagi/3d-core/sketch/types";
import { anchorsFor } from "../model/sketch/external";
import { useTranslations } from "../../messages";

const KINDS: SketchPinTarget["kind"][] = ["vertex", "edge", "face", "body"];

/** The nine box anchors, laid out as they appear on the sketch plane (v up, u right). */
const GRID: SketchPinAnchor[][] = [
  ["minU_maxV", "maxV", "maxU_maxV"],
  ["minU", "center", "maxU"],
  ["minU_minV", "minV", "maxU_minV"],
];

export function SketchPinPrompt() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sketchPinPrompt");
  const draft = useStore((s) => s.pinDraft);
  const setPinDraft = useStore((s) => s.setPinDraft);
  const cancel = useStore((s) => s.cancelPinDraft);

  useEffect(() => {
    if (!draft) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, cancel]);

  if (!draft) return null;
  const boxAnchors = anchorsFor(draft.kind);
  const showGrid = draft.kind !== "vertex";

  return (
    <div className="threed-mode-banner threed-pin-prompt cagi-stage-safe-center" role="status">
      <span className="threed-mode-banner-icon">
        <Pin size={15} />
      </span>
      <span className="threed-mode-banner-title">{t("title")}</span>

      <div className="threed-pin-kinds" role="group" aria-label={t("kindLabel")}>
        {KINDS.map((k) => (
          <button
            key={k}
            type="button"
            className={clsx(draft.kind === k && "active")}
            title={t(`kinds.${k}.hint`)}
            onClick={() => setPinDraft({ kind: k })}
          >
            {t(`kinds.${k}.label`)}
          </button>
        ))}
      </div>

      {showGrid && (
        <div className="threed-pin-anchors" role="group" aria-label={t("anchorLabel")}>
          {GRID.flat().map((a) => (
            <button
              key={a}
              type="button"
              className={clsx(draft.anchor === a && "active")}
              title={t(`anchors.${a}`)}
              aria-label={t(`anchors.${a}`)}
              disabled={!boxAnchors.includes(a)}
              onClick={() => setPinDraft({ anchor: a })}
            >
              <span className="threed-pin-dot" />
            </button>
          ))}
        </div>
      )}

      <span className="threed-pin-anchor-name">
        {showGrid ? t(`anchors.${draft.anchor}`) : t("anchors.vertex")}
      </span>

      <button type="button" className="threed-mode-banner-x" title={t("cancel")} onClick={cancel}>
        <X size={18} />
      </button>
    </div>
  );
}
