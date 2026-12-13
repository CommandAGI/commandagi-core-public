"use client";

/**
 * A painting's or a photo's tools from their declarations (operations.ts PAINT_TOOLS): each tool's name and key for
 * the rail, one Ctrl+K entry per tool (`useDeclaredCommands`), and the keys.
 *
 * The keys are bound here, once, and not by the tools' commands (`bind: false`: the entry only shows the key),
 * because a key is a group's, not a tool's: M is the marquee used last, Shift+M the next marquee (Photoshop's rule).
 * A command per tool with the same key would run the first of them every time.
 */

import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useDeclaredCommands, type Tool } from "@commandagi/appkit-ui/operations";
import { useTranslations } from "@commandagi/appkit-ui/i18n";
import { isTyping, matchesShortcut, ownsKeys, type StudioCommand } from "@commandagi/appkit-ui/studio/creative";
import { PAINT_TOOLS, type PaintToolId } from "../operations";

export function useDeclaredTools<Id extends PaintToolId>({
  ids,
  active,
  activate,
  scope,
  group,
}: {
  /** The editor's tools, in the rail's order. */
  ids: readonly Id[];
  active: string;
  activate: (id: Id) => void;
  /** The editor's root: the keys act only while its pane has the keyboard. */
  scope: RefObject<HTMLElement | null>;
  /** The group Ctrl+K shows the tools in ("Tools"). */
  group: string;
}): {
  /** A tool's name and key, for its place in the rail. */
  rail: (id: Id) => { id: Id; label: string; shortcut?: string };
  commands: StudioCommand[];
} {
  const t = useTranslations("");
  const tools = useMemo(() => ids.map((id) => PAINT_TOOLS[id] as Tool<any>), [ids]);
  const live = useRef({ ids, active, activate });
  live.current = { ids, active, activate };
  // The tool a key chose last in each group, so the key returns to it.
  const lastOf = useRef<Record<string, Id>>({});
  const key = PAINT_TOOLS[active as PaintToolId]?.shortcut;
  if (key && (ids as readonly string[]).includes(active)) lastOf.current[key] = active as Id;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTyping(e.target) || !ownsKeys(scope.current)) return;
      const { ids, active, activate } = live.current;
      const groups = new Map<string, Id[]>();
      for (const id of ids) {
        const k = PAINT_TOOLS[id].shortcut;
        if (k) groups.set(k, [...(groups.get(k) ?? []), id]);
      }
      for (const [k, members] of groups) {
        const at = members.indexOf(active as Id);
        const next = matchesShortcut(e, k) ? (at >= 0 ? members[at]! : (lastOf.current[k] ?? members[0]!)) : members.length > 1 && matchesShortcut(e, `Shift+${k}`) ? members[(at + 1) % members.length]! : null;
        if (!next) continue;
        e.preventDefault();
        e.stopPropagation();
        activate(next);
        return;
      }
    };
    // Capture, as the commands' own keys are (useCommands): a tool key reaches the editor before the canvas.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [scope]);

  const declared = useDeclaredCommands({
    tools,
    ctx: null,
    open: () => {},
    activate: (tool) => {
      const id = live.current.ids.find((x) => PAINT_TOOLS[x] === tool);
      if (id) live.current.activate(id);
    },
  });
  const commands = useMemo(() => declared.map((c) => ({ ...c, group, bind: false })), [declared, group]);
  const rail = (id: Id) => {
    const tool = PAINT_TOOLS[id];
    return { id, label: t(tool.label), ...(tool.shortcut ? { shortcut: tool.shortcut } : {}) };
  };
  return { rail, commands };
}
