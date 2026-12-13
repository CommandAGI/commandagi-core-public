"use client";
import type { ReactNode } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";
import { KitIcon } from "./icons";

/** The hues a hub tool's icon may take (tokens in scripts/workbench/app-styles.mjs, one value per theme). */
export type HubHue = "red" | "orange" | "green" | "teal" | "blue" | "violet" | "pink";

export interface HubTool {
  id: string;
  label: string;
  icon: ReactNode;
  hue?: HubHue;
  /** The task tabs that list it (TaskTabs ids). Absent: every tab. */
  tasks?: readonly string[];
  run: () => void;
}

/**
 * printcraft's "All tools": a list of the app's tools as rows, each a line icon in its hue and a name, filtered by the
 * active task tab. It goes in the left dock (FocusFrame `leftPanels`), never a second sidebar inside the pane.
 */
export function ToolHub({ tools, task, title, onClose }: { tools: readonly HubTool[]; task?: string; title?: string; onClose?: () => void }) {
  const t = useTranslations("editors.kit.creative");
  const shown = task ? tools.filter((x) => !x.tasks || x.tasks.includes(task)) : tools;
  return (
    <nav aria-label={title ?? t("allTools")} data-tool-hub="" className="flex min-h-0 flex-col">
      <header className="flex h-9 shrink-0 items-center justify-between px-3">
        <h2 className="text-text-strong text-[13px] font-semibold">{title ?? t("allTools")}</h2>
        {onClose && (
          <button type="button" aria-label={t("dismiss")} title={t("dismiss")} onClick={onClose} className="text-muted hover:text-text grid h-6 w-6 place-items-center">
            <KitIcon.X size={12} />
          </button>
        )}
      </header>
      <ul className="min-h-0 space-y-0.5 overflow-y-auto px-2 pb-2">
        {shown.map((tool) => (
          <li key={tool.id}>
            <button
              type="button"
              data-hub-tool={tool.id}
              onClick={tool.run}
              className="text-text-soft hover:bg-panel-2/60 hover:text-text-strong flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors"
            >
              <span className={cn("grid h-5 w-5 shrink-0 place-items-center", tool.hue ? `cagi-hue-${tool.hue}` : "text-text-soft")}>{tool.icon}</span>
              <span className="truncate">{tool.label}</span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
