import { useEffect, useState } from "react";
import { BACKDROPS, type BackdropId } from "@commandagi/3d-core";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import type { DocumentStore } from "../store/document";
import { backdropThumbnail } from "./backdropScene";
import { useTranslations } from "../../messages";

/**
 * Choose backdrop `id`: the document's code gains `<slot name="backdrop" value={id} />` (one undo step), and the
 * view drops an uploaded image so the choice shows.
 */
export function chooseBackdrop(useStore: DocumentStore, id: BackdropId): void {
  const st = useStore.getState();
  if (st.doc.backdrop !== id) st.commitDoc({ ...st.doc, backdrop: id });
  st.setDisplay({ background: id, backgroundImage: null });
}

/** The backdrop the viewport shows: the document's, else the view's default. */
export function shownBackdrop(doc: { backdrop?: BackdropId }, display: { background: string }): string {
  return display.background === "custom" ? "custom" : (doc.backdrop ?? display.background);
}

/**
 * The scene box picker (right dock, Studio tab). Each tile is a picture of its backdrop, rendered once per page by
 * the viewport's own scene code (./backdropScene.ts); "none" is the theme's stage, drawn with the theme's tokens.
 */
export function BackdropPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.backdropPanel");
  const shown = useStore((s) => shownBackdrop(s.doc, s.display));
  return (
    <Section id="backdrop" title={t("title")} defaultOpen={true}>
      <div className="hintline">{t("hint")}</div>
      <div className="threed-backdrop-grid" role="radiogroup" aria-label={t("title")}>
        {BACKDROPS.map((id) => (
          <BackdropTile
            key={id}
            id={id}
            label={t(`presets.${id}`)}
            active={shown === id}
            onChoose={() => chooseBackdrop(useStore, id)}
          />
        ))}
      </div>
    </Section>
  );
}

function BackdropTile({ id, label, active, onChoose }: { id: BackdropId; label: string; active: boolean; onChoose: () => void }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (id === "none") return;
    let live = true;
    void backdropThumbnail(id).then((url) => {
      if (!live) return;
      if (url) setSrc(url);
      else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [id]);
  const loading = !src && !failed && id !== "none";
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      title={label}
      data-backdrop={id}
      className={`threed-backdrop-tile${active ? " is-active" : ""}`}
      onClick={onChoose}
    >
      <span className={`threed-backdrop-pic${id === "none" ? " is-none" : ""}${loading ? " is-loading" : ""}`}>
        {src && <img src={src} alt="" draggable={false} />}
      </span>
      <span className="threed-backdrop-label">{label}</span>
    </button>
  );
}
