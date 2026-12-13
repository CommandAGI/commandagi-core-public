"use client";
import { useCallback } from "react";
import { useEditor } from "../state/store";
import { findClip, projectDuration, withLinked } from "../../project";
import { clamp } from "../../utils";
import { isInteractiveKeyboardTarget } from "./keyboard";

/**
 * Whether a focused control keeps this key for itself. A field keeps every key; a button (which the last click
 * leaves focused) keeps only the ones that press it, so Delete, J and the arrows still work after a toolbar click.
 */
export function controlKeepsKey(target: EventTarget | null, key: string): boolean {
  if (!isInteractiveKeyboardTarget(target)) return false;
  const tag = (target as { tagName?: string } | null)?.tagName?.toUpperCase();
  if (tag === "BUTTON" || tag === "A" || tag === "SUMMARY") return key === " " || key === "Enter";
  return true;
}

/** What the handler reads of a key event (a DOM `KeyboardEvent` or React's synthetic one). */
export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
  preventDefault: () => void;
  stopPropagation: () => void;
}

/** The times where a clip starts or ends, sorted (the "edit points" Up and Down jump between). */
export function editPoints(project: {
  tracks: { clips: { start: number; duration: number }[] }[];
}): number[] {
  const pts = new Set<number>([0]);
  for (const t of project.tracks)
    for (const c of t.clips) {
      pts.add(c.start);
      pts.add(c.start + c.duration);
    }
  return [...pts].sort((a, b) => a - b);
}

/**
 * The editor's keyboard, as a handler for the editor's own React tree (the panes' `onKeyDown`): it runs when the focus
 * is in this editor, and a key the editor takes is stopped there so the shell's keymap (Mod+D splits a pane, Mod+P
 * opens the palette…) never also fires. Keys the editor does not take pass through to the shell untouched.
 *
 *   Space play/pause · J / K / L shuttle backward / stop / forward (again = 2×, 4×, 8×) · ← → one frame (Shift: one
 *   second) · ↑ ↓ previous / next edit point · Home End · I / O in and out of the work area · S split at the playhead ·
 *   Q / W ripple-trim the start / end to the playhead · V B N C Y H T the select, ripple, roll, razor, slip, hand and type tools · M marker · , . insert and overwrite
 *   the source monitor's in–out (while it is shown, Space, J / K / L, I / O and the arrows are its own) · F match frame · Alt+← → nudge the selection a frame · Delete removes (Shift: and closes the gap) · + − \ zoom · Mod+Z / Mod+Shift+Z undo, redo ·
 *   Mod+C / X / V copy, cut, paste · Mod+L links a picture and a sound, or unlinks a pair (Premiere's key).
 */
export function useShortcuts(): (e: KeyLike) => void {
  return useCallback((e: KeyLike) => {
    if (controlKeepsKey(e.target, e.key)) return;
    const s = useEditor.getState();
    const dur = projectDuration(s.project);
    const fps = s.project.settings.fps;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    const take = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    const keys = s.selectedKeyIds.length > 0;
    if (mod) {
      if (e.altKey) return;
      if (key === "z" && !e.shiftKey) return take(), s.undo();
      if (key === "y" || (key === "z" && e.shiftKey)) return take(), s.redo();
      // Keys picked in a lane are what is copied; pasted keys go to the selected clip at the playhead.
      if (key === "c") return take(), keys ? void s.copySelectedKeys() : s.copySelected();
      if (key === "x") return take(), s.cutSelected();
      if (key === "v") return take(), keys || (s.keyClipboard.length && !s.clipboard.length) ? void s.pasteKeys() : s.paste();
      if (key === "l" && s.selectedClipIds.length) {
        take();
        const linked = s.selectedClipIds.some((id) => findClip(s.project, id)?.clip.link);
        return linked ? s.unlinkSelected() : s.linkSelected();
      }
      return;
    }
    if (e.altKey) {
      // Alt+← / Alt+→ nudge the selected clips one frame (Premiere's keys; , and . are insert and overwrite).
      if ((key === "ArrowLeft" || key === "ArrowRight") && s.selectedClipIds.length && s.viewerMode === "program") {
        take();
        const dir = key === "ArrowLeft" ? -1 : 1;
        // A linked pair moves once, with whichever of its clips comes first.
        const moved = new Set<string>();
        for (const id of s.selectedClipIds) {
          if (moved.has(id)) continue;
          for (const m of withLinked(useEditor.getState().project, [id])) moved.add(m);
          const found = findClip(useEditor.getState().project, id);
          if (found) s.moveClip(id, found.track.id, Math.max(0, found.clip.start + dir / fps));
        }
      }
      return;
    }
    // While the source monitor is shown, the transport and the marks are the source's.
    const src = s.monitor === "source" && s.source ? s.source : null;
    if (src && s.viewerMode === "program") {
      const sd = s.assets[src.assetId]?.duration ?? 0;
      const seek = (t: number) => {
        s.setSourcePlaying(false);
        s.setSourceTime(clamp(t, 0, sd));
      };
      const own: Record<string, () => void> = {
        " ": () => s.setSourcePlaying(!s.sourcePlaying),
        j: () => s.shuttleSource(-1),
        k: () => s.setSourcePlaying(false),
        l: () => s.shuttleSource(1),
        i: () => s.markSourceIn(),
        o: () => s.markSourceOut(),
        ArrowLeft: () => seek(src.time - (e.shiftKey ? 1 : 1 / fps)),
        ArrowRight: () => seek(src.time + (e.shiftKey ? 1 : 1 / fps)),
        Home: () => seek(0),
        End: () => seek(sd),
      };
      const run = own[key];
      if (run) return take(), run();
    }

    // In an editor viewer (clip/curves/midi/audio), let the editor own keys like Delete/S — only the global
    // transport (Space) and Escape apply.
    if (s.viewerMode !== "program" && key !== " " && key !== "Escape") return;

    const step = (t: number) => {
      s.setPlaying(false);
      s.setCurrentTime(clamp(t, 0, dur));
    };
    switch (key) {
      case " ":
        take();
        s.togglePlay();
        break;
      case "j":
        take();
        s.shuttle(-1);
        break;
      case "k":
        take();
        s.stopShuttle();
        break;
      case "l":
        take();
        s.shuttle(1);
        break;
      case "s":
        take();
        s.splitAt(s.currentTime);
        break;
      case "q":
        take();
        s.rippleTrimToPlayhead("start");
        break;
      case "w":
        take();
        s.rippleTrimToPlayhead("end");
        break;
      case "v":
        take();
        s.setEditTool("select");
        break;
      case "b":
        take();
        s.setEditTool("ripple");
        break;
      case "n":
        take();
        s.setEditTool("roll");
        break;
      case "c":
        take();
        s.setEditTool("razor");
        break;
      case "y":
        take();
        s.setEditTool("slip");
        break;
      case "h":
        take();
        s.setEditTool("hand");
        break;
      case "t":
        take();
        s.setEditTool("type");
        break;
      case "m":
        take();
        s.addMarker();
        break;
      case "i":
        take();
        s.setRangeIn();
        break;
      case "o":
        take();
        s.setRangeOut();
        break;
      case "Delete":
      case "Backspace":
        take();
        if (keys) s.deleteSelectedKeys();
        else if (e.shiftKey) s.rippleDeleteSelected();
        else s.deleteSelected();
        break;
      case "ArrowLeft":
        take();
        step(s.currentTime - (e.shiftKey ? 1 : 1 / fps));
        break;
      case "ArrowRight":
        take();
        step(s.currentTime + (e.shiftKey ? 1 : 1 / fps));
        break;
      case "ArrowUp": {
        take();
        const before = editPoints(s.project).filter((t) => t < s.currentTime - 1e-4);
        step(before.length ? before[before.length - 1]! : 0);
        break;
      }
      case "ArrowDown": {
        take();
        const after = editPoints(s.project).find((t) => t > s.currentTime + 1e-4);
        step(after ?? dur);
        break;
      }
      case "Home":
        take();
        step(0);
        break;
      case "End":
        take();
        step(dur);
        break;
      case ",":
      case ".":
        take();
        s.editSource(key === "," ? "insert" : "overwrite");
        break;
      case "f":
        take();
        s.matchFrame();
        break;
      case "+":
      case "=":
        take();
        s.zoomBy(1.3);
        break;
      case "-":
      case "_":
        take();
        s.zoomBy(1 / 1.3);
        break;
      case "\\":
        take();
        s.zoomToFit();
        break;
      case "Escape":
        // Something to leave (a clip focus, a selection): leave it and keep the key; with nothing to leave the
        // key goes on to the shell (it closes the phone drawer, then cinema).
        if (s.viewerMode !== "program") {
          take();
          s.focusClip(null);
        } else if (keys) {
          take();
          s.selectKeys([]);
        } else if (s.monitor === "source") {
          take();
          s.setMonitor("program");
        } else if (s.editTool !== "select") {
          take();
          s.setEditTool("select");
        } else if (s.selectedClipIds.length > 0) {
          take();
          s.clearSelection();
        }
        break;
      default:
        break;
    }
  }, []);
}
