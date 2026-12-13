import { AlertTriangle } from "lucide-react";
import { useTranslations } from "../../messages";
import { useDocumentStore } from "../store/context";
import { hostCodeFailures } from "../model/code-parts";

/**
 * THE FAILED RUN OF A HOST CODE PART, said where the person looks: in the viewport's build status (`placement`
 * "viewport") and in the parameters panel ("panel"), whose values drove the run. The program's own words (the tail of
 * its standard error) are shown as it wrote them; the body on screen is labelled the last good result.
 */
export function HostCodeFailure({ placement }: { placement: "viewport" | "panel" }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.app");
  const doc = useStore((s) => s.doc);
  const failures = hostCodeFailures(doc);
  if (!failures.length) return null;
  return (
    <div className={`threed-host-failure threed-host-failure-${placement}`} role="alert" aria-live="polite" data-code="host-failed">
      {failures.map(({ id, source, failure, kept }) => (
        <div key={id} className="threed-host-failure-item">
          <span className="threed-host-failure-icon" aria-hidden="true">
            <AlertTriangle size={16} />
          </span>
          <div className="threed-host-failure-body">
            <span className="threed-host-failure-title">
              {failure.exitCode !== undefined ? t("hostCodeFailed.exited", { source, code: failure.exitCode }) : t("hostCodeFailed.title", { source })}
            </span>
            <span className="threed-host-failure-state" data-code={kept ? "last-good" : "no-result"}>
              {kept ? t("hostCodeFailed.lastGood") : t("hostCodeFailed.noResult")}
            </span>
            {failure.stderr ? (
              <pre className="threed-host-failure-stderr" aria-label={t("hostCodeFailed.stderr")}>
                {failure.stderr}
              </pre>
            ) : (
              <span className="threed-host-failure-message">{failure.message}</span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
