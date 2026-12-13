"use client";

// Shown over the viewport after the user clicks the "Sketch" tool. Rather than a button list, the
// base datum planes are surfaced (and made pickable) directly in the 3D scene — see Viewport's
// setSketchPickPlanes, driven by `pickingSketchPlane`. This banner just states the task and offers a
// cancel; the user clicks a plane (or any face) in 3D to begin. Esc cancels.
import { useEffect } from "react";
import { SquareDashedMousePointer } from "lucide-react";
import { useDocumentStore } from "../store/context";
import { ModeBanner } from "./ModeBanner";
import { useTranslations } from "../../messages";

export function SketchPlanePrompt() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.sketchPlanePrompt");
  const picking = useStore((s) => s.pickingSketchPlane);
  const setPicking = useStore((s) => s.setPickingSketchPlane);

  useEffect(() => {
    if (!picking) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPicking(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking, setPicking]);

  if (!picking) return null;

  return (
    <ModeBanner
      title={t("title")}
      icon={<SquareDashedMousePointer size={15} />}
      onCancel={() => setPicking(false)}
    />
  );
}
