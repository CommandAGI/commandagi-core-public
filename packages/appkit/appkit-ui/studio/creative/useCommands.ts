"use client";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { usePaneChrome } from "../../paneChrome";
import { isAnnotating, isBareKey, isTyping, matchesShortcut, ownsKeys } from "./keys";

/**
 * One command of an app: what Ctrl+K (ToolSearch) finds, what its shortcut runs, and what the shell's command palette
 * (Ctrl+Shift+P) lists while the app's pane has focus. Tools, menu items and panel actions are all commands, so an
 * agent, the palette and the keyboard reach the same handler.
 */
export interface StudioCommand {
  id: string;
  /** Resolved text (the app's catalog), e.g. "Rotate pages clockwise". */
  label: string;
  /** The group shown at the right of a search row, and the palette category ("Pages", "Organize"). */
  group?: string;
  /** "Mod+Shift+Z", "B", "[" (keys.ts). A bare key never fires while a field has the keyboard. */
  shortcut?: string;
  /** More words the search matches ("flip turn" for rotate). */
  keywords?: string;
  icon?: ReactNode;
  /** False: listed dimmed in the search, skipped by its shortcut, left out of the palette. Default true. */
  enabled?: boolean;
  /** False: the shell's palette does not list it (an internal step); Ctrl+K still finds it. Default true. */
  palette?: boolean;
  /** False: the shortcut is only shown; the app binds the key itself (its own key rules). Default true. */
  bind?: boolean;
  run: () => void;
}

export interface CommandSet {
  list: readonly StudioCommand[];
  get(id: string): StudioCommand | undefined;
  /** Runs an enabled command; false when it is unknown or disabled. */
  run(id: string): boolean;
  /** Ranked matches for a query (empty query: every command, in list order). */
  search(query: string): StudioCommand[];
  /** ToolSearch's open state (Ctrl+K inside the app). */
  searchOpen: boolean;
  setSearchOpen(open: boolean): void;
}

/**
 * What a text or number field does itself (select all, the clipboard, undo, stepping with the arrow keys): an app's
 * command never takes these from a field.
 */
const FIELD_KEYS = new Set(["Mod+A", "Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Mod+Shift+Z", "Mod+Y", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Shift+ArrowLeft", "Shift+ArrowRight", "Shift+ArrowUp", "Shift+ArrowDown"]);

/**
 * Score of `query` against `text`: every query character in order, with bonuses for word starts and runs; -1 when it
 * does not match. Lower-cased both sides.
 */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase().replace(/\s+/g, " ").trim();
  const t = text.toLowerCase();
  if (!q) return 0;
  const at = t.indexOf(q);
  if (at >= 0) return 1000 - at * 2 - (t.length - q.length) * 0.1 + (at === 0 || t[at - 1] === " " ? 200 : 0);
  let score = 0, ti = 0, run = 0;
  for (const ch of q) {
    if (ch === " ") continue;
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    const wordStart = found === 0 || /[\s\-_/.]/.test(t[found - 1] ?? "");
    run = found === ti ? run + 1 : 0;
    score += 10 + (wordStart ? 25 : 0) + run * 5 - (found - ti);
    ti = found + 1;
  }
  return score;
}

export function rankCommands(list: readonly StudioCommand[], query: string): StudioCommand[] {
  if (!query.trim()) return [...list];
  return list
    .map((c, i) => {
      const own = fuzzyScore(query, c.label);
      const extra = Math.max(fuzzyScore(query, `${c.group ?? ""} ${c.keywords ?? ""}`), -1);
      const s = own >= 0 ? own + 50 : extra >= 0 ? extra * 0.5 : -1;
      return { c, s, i };
    })
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.c);
}

/**
 * The app's command registry. `scope` is the app's root element: its shortcuts and Ctrl+K act only while its pane has
 * the keyboard (keys.ts ownsKeys). Commands go to the shell's palette through the pane (paneChrome.ts), once per change
 * of their ids, labels or enabled state.
 */
export function useCommands(commands: readonly StudioCommand[], { scope }: { scope: RefObject<HTMLElement | null> }): CommandSet {
  const latest = useRef(commands);
  latest.current = commands;
  const [searchOpen, setSearchOpen] = useState(false);
  const chrome = usePaneChrome();
  const owner = useId();

  const get = useCallback((id: string) => latest.current.find((c) => c.id === id), []);
  const run = useCallback((id: string) => {
    const c = latest.current.find((x) => x.id === id);
    if (!c || c.enabled === false) return false;
    c.run();
    return true;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isAnnotating(e) || !ownsKeys(scope.current)) return;
      if (matchesShortcut(e, "Mod+K")) {
        e.preventDefault();
        e.stopPropagation();
        setSearchOpen((o) => !o);
        return;
      }
      const typing = isTyping(e);
      for (const c of latest.current) {
        if (!c.shortcut || c.enabled === false || c.bind === false) continue;
        if (typing && (isBareKey(c.shortcut) || FIELD_KEYS.has(c.shortcut))) continue;
        if (!matchesShortcut(e, c.shortcut)) continue;
        e.preventDefault();
        e.stopPropagation();
        c.run();
        return;
      }
    };
    // Capture, so a tool key reaches the app before a canvas handler that would read it as text.
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [scope]);

  const shape = commands.map((c) => `${c.id}|${c.label}|${c.group ?? ""}|${c.shortcut ?? ""}|${c.enabled !== false}|${c.palette !== false}`).join("\n");
  useEffect(() => {
    if (!chrome) return;
    chrome.setCommands(
      owner,
      latest.current
        .filter((c) => c.enabled !== false && c.palette !== false)
        .map((c) => ({ id: c.id, label: c.label, group: c.group, shortcut: c.shortcut, run: () => run(c.id) })),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chrome, owner, shape]);
  useEffect(() => () => chrome?.setCommands(owner, []), [chrome, owner]);

  return useMemo(
    () => ({ list: commands, get, run, search: (q: string) => rankCommands(latest.current, q), searchOpen, setSearchOpen }),
    [commands, get, run, searchOpen],
  );
}
