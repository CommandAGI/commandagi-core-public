import { useEffect, useState } from "react";
import { Activity, Box, Cloud, Grid3x3, Hand, Play, Waves } from "lucide-react";
import { RibbonGroup } from "@commandagi/appkit-ui";
import { addFeature } from "@commandagi/3d-core/document";
import { createMakeHumanFeature, seedMakeHumanSemanticVisibility } from "@commandagi/3d-core/makehuman/feature";
import { toast } from "@commandagi/appkit-ui";
import type { DomainMode } from "../store/document";
import { useDocumentStore } from "../store/context";
import { useThreeDHost } from "./host";
import { useTranslations } from "../../messages";
import { WalkButton } from "./walk/WalkMode";

// Labels and hints are resolved at the render site (`domains.${id}.label`): the array holds only ids.
const DOMAINS: { id: DomainMode; Icon: typeof Box }[] = [
  { id: "solid", Icon: Box },
  { id: "mesh", Icon: Grid3x3 },
  { id: "volume", Icon: Waves },
  { id: "simulate", Icon: Play },
  { id: "touch", Icon: Hand },
];

/**
 * The domain the tool row works in (Solid, Mesh, Volume, Simulate: the simulate domain adds the transport; Touch: what a
 * press means in the live world, ui/ui/touch.ts), Walk (the view a person's eyes in the live world: ./walk), and the
 * one generator the 3D editor has, MakeHuman's body: a live `makeHuman` feature whose macro numbers stay editable. Both
 * are tools of the document, so they sit in the tool row; the Library tab holds only files of its folders.
 */
export function DomainBar() {
  const useStore = useDocumentStore();
  const host = useThreeDHost();
  const t = useTranslations("editors.3d-design.domainBar");
  const domainMode = useStore((s) => s.domainMode);
  const setDomainMode = useStore((s) => s.setDomainMode);
  // Where the live world runs: the viewport says it (`commandagi:viewer-place`) when its session moves to a server place
  // because this page falls behind, and back (docs/formats.md § where a session runs).
  const [place, setPlace] = useState<{ place: string; moving?: string; why?: string; refused?: string } | null>(null);
  useEffect(() => {
    const on = (e: Event) => setPlace((e as CustomEvent).detail ?? null);
    window.addEventListener("commandagi:viewer-place", on);
    return () => window.removeEventListener("commandagi:viewer-place", on);
  }, []);
  const away = place && (place.moving || place.refused || place.place !== "here");
  const insertMakeHuman = () => {
    const feature = createMakeHumanFeature();
    const store = useStore.getState();
    const next = addFeature(store.doc, feature);
    store.setDomainMode("mesh");
    store.commitDoc({ ...next, semanticVisibility: seedMakeHumanSemanticVisibility(next.semanticVisibility, feature) });
    store.selectFeature(feature.id);
    toast(t("added", { name: feature.name }), "success");
  };
  return (
    <RibbonGroup label={t("ariaLabel")}>
      {DOMAINS.map((d) => (
        <button
          key={d.id}
          type="button"
          className={domainMode === d.id ? "active" : undefined}
          aria-pressed={domainMode === d.id}
          title={t(`domains.${d.id}.hint`)}
          onClick={() => setDomainMode(d.id)}
        >
          <d.Icon size={14} /> {t(`domains.${d.id}.label`)}
        </button>
      ))}
      {/* Walk: first person, as a person steered in the live world (docs/fpv-walker.md). */}
      <WalkButton />
      {away && (
        <span className="ribbon-note" data-sim-place={place.moving ? "moving" : place.place} title={place.refused ? t("place.refused", { reason: place.refused }) : t("place.why", { why: place.why ?? "" })}>
          <Cloud size={14} /> {place.refused ? t("place.refused", { reason: place.refused }) : place.moving ? t(place.moving === "page" ? "place.back" : "place.moving") : t(place.place === "container" ? "place.container" : "place.serverless")}
        </span>
      )}
      {host.canEdit && (
        <button type="button" title={t("makeHuman.hint")} onClick={insertMakeHuman}>
          <Activity size={14} /> {t("makeHuman.label")}
        </button>
      )}
    </RibbonGroup>
  );
}
