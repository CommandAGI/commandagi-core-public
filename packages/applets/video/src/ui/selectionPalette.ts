// VIDEO'S SELECTION PALETTE DECLARATION — see `@commandagi/appkit-ui`'s `SelectionPalette.tsx` for the
// primitive itself and `docs/records/decisions/2026-09-09-selection-palette-is-a-declaration-not-a-switch.md`
// for the design (Video's own row in its survey table: one `"clip"` kind, trim/split/add-effect, with
// `count>1` on the timeline offering a group ripple-delete the same way 3D's `count===2` offers pair
// ops). This file is Video's half of the contract: what a selected TIMELINE CLIP affords, as one
// resolver for the one kind Video declares — never a branch inside the palette renderer.
//
// A resolver is a plain function of the CURRENT selection (which clip(s), and their timing) to the
// action list, closed over the editor callbacks it needs (`deps`) — the same shape as
// `createDocsSelectionPalette` in `packages/applets/docs/src/ui/selectionPalette.ts`. The playhead position
// is a DEP, not a field on the selection: `currentTime` moves every frame during playback while the
// clip selection itself stays put, so it is read fresh on every resolve rather than baked into a
// `SelectionInfo` value that would otherwise go stale the instant the transport starts.
//
// Gating (why an action is disabled rather than a silent no-op):
//   - Split and both trim-to-playhead actions require `count === 1` — with more than one clip selected
//     "the playhead" doesn't pick out a single clip's local time unambiguously — AND the playhead must
//     sit STRICTLY inside that one clip's `[start, start+duration)` range. Split mirrors `splitAt`'s own
//     `within` test in `state/store.ts` verbatim. The two trims mirror `trimClip`'s own floor
//     (`MIN_CLIP_DURATION`, `state/store.ts`'s `minDur`) so a one-click trim can never leave a
//     zero/negative-length clip on the timeline, and only ever trims the edge INWARD to the playhead
//     (never re-purposed to extend a clip outward, which "trim to playhead" doesn't mean).
//   - Add-effect is `count === 1` because `LeftPanel.tsx`'s own `EffectLibrary.apply()` — the ONLY other
//     place an effect is applied by click rather than drag — resolves to `firstSelected()` and silently
//     ignores every clip after the first; this palette gates on the same cardinality instead of matching
//     that silent behavior.
//   - Duplicate, Delete and Ripple-delete are cardinality-agnostic (real for any `count >= 1`) — this is
//     the survey's "group ripple-delete" case: `rippleDeleteSelected()` already loops every selected
//     clip per track and closes each gap it leaves.
//
// NOTE: `deps.labels` carries already-RESOLVED strings, not a translator — a helper that takes `t` as a
// parameter breaks `check-catalog-freshness.mjs`'s static usage extraction (it pattern-matches `t(...)`
// only within the function body that declared `useTranslations`), so every `t(...)` call for these keys
// lives in `ui/Timeline.tsx`, right beside its `useTranslations(...)` calls, and this file only consumes
// the result. `deps.effectOptions` is the same deal: a flat, already-labeled list built in `Timeline.tsx`
// from the engine's `EFFECT_LIST`/`effectCategories()` plus the SAME `editors.video.leftPanel` catalog
// keys `LeftPanel.tsx`'s `EffectLibrary` already uses (`effects.names.<type>`) — not a duplicated label
// set.

import type { SelectionPaletteAction, SelectionPaletteSource } from "@commandagi/appkit-ui";
import type { ClipKind, EffectType } from "../types";

/** Mirrors `trimClip`'s own floor in `state/store.ts` — a one-click trim must never be allowed to
 *  request a result thinner than the mutator itself would ever produce. */
const MIN_CLIP_DURATION = 0.05;
/** Mirrors `splitAt`'s own edge tolerance in `state/store.ts` — the playhead must sit strictly inside
 *  the clip, not merely touching an edge. */
const EDGE_EPS = 1e-4;

/** Clip kinds the compositor's GLSL effect pipeline never touches — mirrors `TimelineClip`'s own
 *  effect-drop guard in `ui/Timeline.tsx` (`clip.kind !== "audio" && clip.kind !== "midi"`) verbatim,
 *  so Add-effect is never a control that renders, accepts a click, and silently does nothing. */
const NO_EFFECT_KINDS = new Set<ClipKind>(["audio", "midi"]);

export interface VideoClipSelection {
  kind: "clip";
  count: number;
  /** The single selected clip's id/timing/kind — present only when `count === 1`; the single-clip-only
   *  actions (split, both trims, add-effect) read these and are omitted from the palette when this is
   *  `null`, because with more than one clip selected there is no one clip for them to act on. */
  clipId: string | null;
  clipKind: ClipKind | null;
  start: number;
  duration: number;
  /** A clip of the selection is of a linked pair (one take's picture and sound): it can be unlinked. */
  linked: boolean;
  /** The selection is one picture clip and one sound clip, neither linked: they can be linked. */
  linkable: boolean;
}

export interface VideoSelectionPaletteLabels {
  split: string;
  trimStartToPlayhead: string;
  trimEndToPlayhead: string;
  addEffect: string;
  duplicate: string;
  delete: string;
  rippleDelete: string;
  detachAudio: string;
  more: string;
  link: string;
  unlink: string;
}

/** One effect type, already resolved to its display name (`effects.names.<type>` from
 *  `editors.video.leftPanel`) — built once in `Timeline.tsx` from `effectCategories()`/`EFFECT_LIST`,
 *  flattened (the design note calls a flat list fine for this dropdown; `LeftPanel.tsx`'s own category
 *  grouping stays there, not duplicated here). */
export interface VideoSelectionPaletteEffectOption {
  type: EffectType;
  label: string;
}

export interface VideoSelectionPaletteDeps {
  labels: VideoSelectionPaletteLabels;
  /** The playhead, read fresh on every resolve — see the file header. */
  currentTime: number;
  effectOptions: VideoSelectionPaletteEffectOption[];
  /** Reuses `splitAt`'s own call shape (`s.splitAt(currentTime)`, exactly as the timeline's own split
   *  toolbar button calls it) — `clipId` is passed through only so a caller can name which clip it
   *  gated on; `splitAt` itself works from the store's live `selectedClipIds`. */
  onSplit: (clipId: string) => void;
  onTrimStart: (clipId: string, deltaSeconds: number) => void;
  onTrimEnd: (clipId: string, deltaSeconds: number) => void;
  onAddEffect: (clipId: string, type: EffectType) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onRippleDelete: () => void;
  /** Unlink the clip's soundtrack into a sound clip (a video clip with sound only). */
  onDetachAudio: () => void;
  /** Link the selected picture and sound as one pair; unlink the selected pairs. */
  onLink: () => void;
  onUnlink: () => void;
}

export function createVideoSelectionPalette(
  deps: VideoSelectionPaletteDeps,
): SelectionPaletteSource<VideoClipSelection> {
  const {
    labels: l,
    currentTime,
    effectOptions,
    onSplit,
    onTrimStart,
    onTrimEnd,
    onAddEffect,
    onDuplicate,
    onDelete,
    onRippleDelete,
    onDetachAudio,
    onLink,
    onUnlink,
  } = deps;

  return {
    clip: (sel) => {
      const actions: SelectionPaletteAction[] = [];
      const single = sel.count === 1 && sel.clipId !== null;

      if (single) {
        const clipId = sel.clipId as string;
        const end = sel.start + sel.duration;

        const withinClip = currentTime > sel.start + EDGE_EPS && currentTime < end - EDGE_EPS;
        actions.push({
          id: "split",
          type: "icon",
          // No house icon for a blade — a single letterform, same convention as Docs' "B"/"I"/"U".
          glyph: "S",
          label: l.split,
          section: "edit",
          disabled: !withinClip,
          onSelect: () => onSplit(clipId),
        });

        const trimStartDelta = currentTime - sel.start;
        const trimStartValid =
          currentTime > sel.start + EDGE_EPS && end - currentTime > MIN_CLIP_DURATION;
        actions.push({
          id: "trim-start",
          type: "icon",
          glyph: "[",
          label: l.trimStartToPlayhead,
          section: "edit",
          disabled: !trimStartValid,
          onSelect: () => onTrimStart(clipId, trimStartDelta),
        });

        const trimEndDelta = currentTime - end;
        const trimEndValid =
          currentTime < end - EDGE_EPS && currentTime - sel.start > MIN_CLIP_DURATION;
        actions.push({
          id: "trim-end",
          type: "icon",
          glyph: "]",
          label: l.trimEndToPlayhead,
          section: "edit",
          disabled: !trimEndValid,
          onSelect: () => onTrimEnd(clipId, trimEndDelta),
        });

        actions.push({
          id: "add-effect",
          type: "dropdown",
          icon: "Sparkles",
          label: l.addEffect,
          section: "fx",
          disabled:
            effectOptions.length === 0 ||
            (sel.clipKind !== null && NO_EFFECT_KINDS.has(sel.clipKind)),
          items: effectOptions.map((e) => ({
            value: e.type,
            label: e.label,
            onSelect: () => onAddEffect(clipId, e.type),
          })),
        });
      }

      // A linked picture's sound is a clip already: there is nothing to detach.
      if (single && sel.clipKind === "video" && !sel.linked) {
        actions.push({
          id: "detach-audio",
          type: "icon",
          glyph: "♪",
          label: l.detachAudio,
          section: "edit",
          onSelect: onDetachAudio,
        });
      }

      actions.push({
        id: "duplicate",
        type: "icon",
        icon: "Copy",
        label: l.duplicate,
        section: "clone",
        onSelect: onDuplicate,
      });

      actions.push({
        id: "delete",
        type: "icon",
        icon: "Trash",
        label: l.delete,
        section: "delete",
        destructive: true,
        onSelect: onDelete,
      });

      actions.push({
        id: "ripple-delete",
        type: "icon",
        // No house icon for ripple-delete either — the timeline toolbar draws it as a rotated
        // scissors glyph (`IconScissors` at 90deg); the palette stays on the letterform convention
        // instead of reaching into `ui/icons.tsx` for a one-off rotated variant.
        glyph: "R",
        label: l.rippleDelete,
        section: "delete",
        destructive: true,
        onSelect: onRippleDelete,
      });

      // The rarer actions, behind ⋯: link a picture and a sound as one pair, or break a pair's link.
      actions.push({
        id: "more",
        type: "dropdown",
        glyph: "⋯",
        label: l.more,
        section: "more",
        items: [
          { value: "link", label: l.link, disabled: !sel.linkable, onSelect: onLink },
          { value: "unlink", label: l.unlink, disabled: !sel.linked, onSelect: onUnlink },
        ],
      });

      return actions;
    },
  };
}
