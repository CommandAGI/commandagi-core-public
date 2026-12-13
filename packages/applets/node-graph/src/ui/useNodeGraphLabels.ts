"use client";

import { useMemo } from "react";
import { useTranslations } from "./intl";
import type { DemoGraphLabels } from "./adapters/demo";

/**
 * The words the node-graph demo registry renders: each node's port names, and the synthesized sample
 * graph's own title.
 *
 * `adapters/demo.ts` builds the registry at call time from plain data and cannot reach a translator,
 * so the surface that opens the editor resolves these once and hands them down.
 */
export function useNodeGraphLabels(): DemoGraphLabels {
  const t = useTranslations("app.nodegraph.document");
  const labels: DemoGraphLabels = {
    portImage: t("portImage"),
    portIn: t("portIn"),
    portOut: t("portOut"),
    portLayers: t("portLayers"),
    portAudio: t("portAudio"),
    portMidi: t("portMidi"),
    portValue: t("portValue"),
    demoPipeline: t("demoPipeline"),
  };
  // The SAME object while the words are the same: a document builds its binding from these, and a new
  // object on every render would rebuild the binding from the file as opened, dropping every edit.
  const key = Object.values(labels).join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => labels, [key]);
}
