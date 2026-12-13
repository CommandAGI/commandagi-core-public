"use client";

import * as React from "react";
import { useTranslations } from "../intl";
import { cn, Icons } from "@commandagi/ui";

/**
 * **Where you are standing, when that is somewhere.**
 *
 * The path through the nodes that hold graphs. It is the ONE thing left in the editor's own chrome after
 * the tools moved into the region's row (`components/regions/panelActions.ts`), and it stays here rather
 * than joining them for two reasons: it is navigation *within* this panel rather than a control *of* it,
 * and it is the only piece that is absent most of the time. A flat document has nowhere to go back to,
 * so it renders NOTHING and the pane is all canvas — which is the whole point of the move.
 *
 * (This file is what `GraphToolbar` became. The buttons it used to carry are now published by the editor
 * as panel actions; there is exactly one definition of them and the host decides where they hang.)
 */
export interface GraphBreadcrumbProps {
  /** The descent path, innermost last. Never rendered empty — the caller checks. */
  path: { nodeId: string; title: string }[];
  rootTitle: string;
  onAscendTo: (depth: number) => void;
  coarse: boolean;
}

export function GraphBreadcrumb({ path, rootTitle, onAscendTo, coarse }: GraphBreadcrumbProps) {
  const t = useTranslations("app.nodegraph.breadcrumb");
  return (
    <nav aria-label={t("navLabel")} className="flex min-w-0 flex-1 items-center overflow-x-auto">
      <button
        type="button"
        onClick={() => onAscendTo(0)}
        className={cn(
          "text-text-soft hover:text-text-strong flex shrink-0 items-center gap-1.5 px-2 text-xs transition-colors",
          coarse ? "h-11" : "h-8",
        )}
      >
        <Icons.Graph className="h-3.5 w-3.5" />
        <span className="max-w-[8rem] truncate">{rootTitle}</span>
      </button>
      {path.map((level, i) => {
        const current = i === path.length - 1;
        return (
          <React.Fragment key={`${level.nodeId}:${i}`}>
            <Icons.ChevronRight className="text-text-soft/60 h-3.5 w-3.5 shrink-0" />
            <button
              type="button"
              onClick={() => !current && onAscendTo(i + 1)}
              aria-current={current ? "page" : undefined}
              disabled={current}
              className={cn(
                "flex shrink-0 items-center px-2 text-xs transition-colors",
                coarse ? "h-11" : "h-8",
                current ? "text-text-strong font-medium" : "text-text-soft hover:text-text-strong",
              )}
            >
              <span className="max-w-[8rem] truncate">{level.title}</span>
            </button>
          </React.Fragment>
        );
      })}
    </nav>
  );
}
