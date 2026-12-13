import { AlertTriangle, X } from "lucide-react";
import { useEffect } from "react";
import { track } from "@commandagi/appkit-ui";
import { useTranslations } from "../../messages";
import { useDocumentStore } from "../store/context";

/**
 * The server could not rebuild the solids — said where the user is looking, without taking the editor.
 *
 * It replaces the full-screen kernel card for this case (see `RebuildFailure` in the store): the
 * viewport underneath keeps the last good solids or the kernel-free result, every local tool keeps
 * working, and the features the failure is about are marked in the tree. Persistent (it stays until a
 * rebuild succeeds or the user closes it) and honest about retrying: one tap is one request, and
 * nothing retries by itself.
 */
export function RebuildFailureBanner({ belowMode }: { belowMode: boolean }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.app");
  const failure = useStore((s) => s.rebuildFailure);
  const rebuilding = useStore((s) => s.rebuilding);

  // One event per failure shown. Dismissing produces a new object too, but a dismissed one is not shown.
  useEffect(() => {
    if (failure && !failure.dismissed)
      track("3d_rebuild_failure_shown", {
        retryable: failure.retryable,
        features: failure.features.length,
      });
  }, [failure]);

  if (!failure || failure.dismissed) return null;
  return (
    <div
      className={`threed-rebuild-failure${belowMode ? " below-mode" : ""}`}
      role="alert"
      aria-live="polite"
    >
      <span className="threed-rebuild-failure-icon" aria-hidden="true">
        <AlertTriangle size={16} />
      </span>
      <div className="threed-rebuild-failure-body">
        <span className="threed-rebuild-failure-title">{t("rebuildFailure.title")}</span>
        <span className="threed-rebuild-failure-message" title={failure.message}>
          {failure.message}
        </span>
      </div>
      {failure.retryable && (
        <button
          type="button"
          className="primary threed-rebuild-failure-retry"
          disabled={rebuilding}
          onClick={() => {
            track("3d_rebuild_failure_retry", { features: failure.features.length });
            void useStore.getState().retryRebuild();
          }}
        >
          {rebuilding ? t("rebuildFailure.retrying") : t("rebuildFailure.retry")}
        </button>
      )}
      <button
        type="button"
        className="threed-rebuild-failure-x"
        aria-label={t("rebuildFailure.dismiss")}
        title={t("rebuildFailure.dismiss")}
        onClick={() => {
          track("3d_rebuild_failure_dismissed", { features: failure.features.length });
          useStore.getState().dismissRebuildFailure();
        }}
      >
        <X size={16} />
      </button>
    </div>
  );
}
