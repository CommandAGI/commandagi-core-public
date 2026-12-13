"use client";
/**
 * "New study" — from a 3D document (`<stem>.3d.tsx`) in the 3D editor: makes `<stem>.study.tsx` beside it (a
 * structural study of this part, in mm-N-MPa-t, quadratic tetrahedra on three mesh levels) and opens it in the study
 * mode. "New flow study" makes `<stem>-flow.study.tsx` (a flow study through the part, water at 20 °C); its inlet and
 * outlet are picked on the part's faces in the study mode, which also makes the surfaces' STL. A study of that name
 * already there is opened as it is, never written over.
 */
import { useState } from "react";
import { Icons } from "@commandagi/ui";
import type { ThreeDHost } from "../ui/ui/host";
import { CODE_THREED } from "../ui/model/code-source";
import { flowStudyNameFor, studyNameFor } from "./model";
import { newFlowStudyCode, newStudyCode } from "./new-study";
import { useTranslations } from "./messages";

const buttonClass =
  "text-text hover:bg-panel-2 -mx-2 flex w-[calc(100%+16px)] items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] transition disabled:cursor-not-allowed disabled:opacity-40";

export function NewStudySection({ host }: { host: ThreeDHost }) {
  const t = useTranslations("editors.study.newStudy");
  const [failure, setFailure] = useState<string | null>(null);
  const part = host.fileName.split("/").pop() ?? host.fileName;
  if (!CODE_THREED.test(part)) return null;
  const name = studyNameFor(part);
  const flowName = flowStudyNameFor(part);
  const make = async (file: string, code: () => string) => {
    setFailure(null);
    try {
      const there = (await host.listFiles?.("folder").catch(() => [])) ?? [];
      if (!there.some((f) => f.name === file)) {
        if (!host.writeSibling) throw new Error(t("notWritable", { name: file }));
        await host.writeSibling(file, code(), "text/plain");
      }
      host.onOpenPart?.(file);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : String(e));
    }
  };
  const off = !host.canEdit || !host.writeSibling;
  return (
    <div className="section">
      <div className="section-title">{t("title")}</div>
      <div className="section-body">
        <button type="button" className={buttonClass} onClick={() => void make(name, () => newStudyCode(name, part))} disabled={off} title={t("hint", { name })}>
          <Icons.Scale className="text-muted h-4 w-4 shrink-0" /> {t("button")}
        </button>
        <button type="button" data-new-study="flow" className={buttonClass} onClick={() => void make(flowName, () => newFlowStudyCode(flowName, part))} disabled={off} title={t("flowHint", { name: flowName })}>
          <Icons.ArrowRight className="text-muted h-4 w-4 shrink-0" /> {t("flowButton")}
        </button>
        {failure && <p className="text-bad text-[12px]" role="alert">{failure}</p>}
      </div>
    </div>
  );
}
