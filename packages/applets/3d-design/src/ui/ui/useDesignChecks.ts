"use client";
import { useEffect } from "react";
import type { CheckReport } from "@commandagi/3d-core/design-checks";
import { useDocumentStore } from "../store/context";
import { buildCheckRequest } from "../store/hostBridge";
import { withNamedDesigns } from "../model/named-designs";
import { useTranslations } from "../../messages";
import { measured, now } from "../model/timing";

/** Whether a document states what it must pass: a `<check>`, or a `<fastener>` (whose check runs by default). */
export const declaresChecks = (doc: { checks?: unknown[]; fasteners?: unknown[] }) => !!(doc.checks?.length || doc.fasteners?.length);

/**
 * RUN THE DOCUMENT'S DECLARED CHECKS AFTER EACH EDIT (docs/formats.md § design checks): when a rebuild settles, the 3D
 * kernel's `check` op runs on the same document (placed as `observe` is: the page's own kernel first, so with no
 * service), and its report goes into the store (`checks`), where the checks tab shows it and the viewport fills the
 * faces each finding names. No button. A document that declares no check is not asked about. An edit before the answer cancels it.
 * Mounted once, in the editor (`App.tsx`), so the checks run whether or not the tab is open.
 */
export function useDesignChecks(): void {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.checksPanel");
  const doc = useStore((s) => s.doc);
  const result = useStore((s) => s.rebuildResult);
  const rebuilding = useStore((s) => s.rebuilding);
  // The checks run on the build of the document on screen once it has answered: never on a draw made before it.
  const answered = useStore((s) => s.results.acknowledged >= s.results.revision);
  const setChecks = useStore((s) => s.setChecks);
  const declared = declaresChecks(doc);
  useEffect(() => {
    if (!declared) {
      setChecks({ report: null, error: null, running: false, doc: null });
      return;
    }
    if (rebuilding || !result || !answered) return;
    const host = useStore.hostBridge.get();
    const op = host?.op;
    if (!op) {
      setChecks({ report: null, error: t("noService"), running: false, doc });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setChecks({ running: true });
      const began = now();
      // An assembly's placed files go with it, so its linked parts are checked with the rest.
      buildCheckRequest(host, doc)
        .then((request) => op("check", request, controller.signal) as Promise<CheckReport>)
        // The designs its items name are priced by the drive's host, so the roll-up is the one `commandagi check` gives.
        .then((report) => withNamedDesigns(report, host, controller.signal))
        .then(
          (report) => {
            measured("check", began);
            if (!controller.signal.aborted) setChecks({ report, error: null, running: false, doc });
          },
          (e) => {
            if (!controller.signal.aborted) setChecks({ report: null, error: e instanceof Error ? e.message : String(e), running: false, doc });
          },
        );
    }, 400);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [doc, result, rebuilding, answered, declared]);
}
