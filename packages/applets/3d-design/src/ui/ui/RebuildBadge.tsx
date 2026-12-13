import { useTranslations } from "../../messages";
import { useDocumentStore } from "../store/context";
import { shownState } from "@commandagi/3d-core/result-contract";

/** The most placement names the badge says; the rest are the count. */
const NAMES = 2;

/**
 * The quiet "Rebuilding…" pulse over the viewport while the kernel builds. It shows on the first build too: a document
 * whose placed parts take a minute to build (bunker's care unit, its nested `.3d.tsx` parts) is otherwise an empty
 * grid with no word that anything is happening. While placed files still load it says which, and how many are drawn
 * ("Building partition, equipment… 14 of 22"). A share's last build drawn while the new one builds (`buildStale`) says
 * so, and so does the draft the page drew alone before the first answer. Never intercepts pointer events; a shown
 * failure takes its place.
 */
export function RebuildBadge() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.app");
  const rebuilding = useStore((s) => s.rebuilding);
  const progress = useStore((s) => s.partProgress);
  const stale = useStore((s) => s.buildStale);
  // The page's draft before the document's first answer (the result contract's `how: "draft"`): said, as its tint shows it.
  const draft = useStore((s) => Object.keys(s.results.bodies).some((id) => shownState(s.results, id).how === "draft"));
  const failureShown = useStore((s) => !!s.rebuildFailure && !s.rebuildFailure.dismissed);
  if ((!rebuilding && !progress && !stale && !draft) || failureShown) return null;
  return (
    <div className="threed-rebuild-badge" aria-hidden="true">
      <span className="threed-rebuild-dot" />
      {progress
        ? t("buildingParts", { names: progress.building.slice(0, NAMES).join(", "), done: progress.done, total: progress.total })
        : stale
          ? t("lastBuildShown")
          : draft
            ? t("draftShown")
            : t("rebuilding")}
    </div>
  );
}
