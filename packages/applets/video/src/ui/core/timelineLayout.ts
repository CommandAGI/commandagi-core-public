// The timeline's layout rules, in CSS pixels: the editor's timeline (../ui/Timeline.tsx, ../editor.css) and the
// picture of a video in code (../../preview.ts) both lay tracks and clips out with these.

/** The ruler's height. */
export const RULER_H = 28;
/** The track headers' width (editor.css `.track-headers`). */
export const HEADER_W = 118;
/** A clip's inset from its lane's top and bottom (editor.css `.clip`). */
export const CLIP_INSET = 2;

/**
 * Neutral, monochrome-on-our-palette tints for clip/track kind differentiation.
 * vid-x used saturated per-kind hues (KIND_COLORS); the CommandAGI design system is
 * strict monochrome, so kinds are distinguished by subtle gray value only (mirrors the
 * `--video/--image/--audio/--text-clip` editor vars). Selection/playhead carry --accent.
 * `fill` is the clip body gradient base; `label` is the (muted) track-header label color.
 * A kind not in the table (a node type the vocabulary adds later) gets the neutral tint.
 */
export const KIND_TINT: Record<string, { fill: string; label: string }> = {
  video: { fill: "120, 120, 120", label: "var(--text-1)" },
  image: { fill: "110, 110, 110", label: "var(--text-1)" },
  audio: { fill: "96, 96, 96", label: "var(--text-1)" },
  text: { fill: "84, 84, 90", label: "var(--text-1)" },
  shape: { fill: "108, 108, 108", label: "var(--text-1)" },
  midi: { fill: "124, 124, 124", label: "var(--text-1)" },
  adjustment: { fill: "100, 100, 100", label: "var(--text-1)" },
  /** A nested composition: a clip whose source is another video in code. */
  composition: { fill: "134, 134, 140", label: "var(--text-1)" },
};
export const kindTint = (kind: string) => KIND_TINT[kind] ?? { fill: "112, 112, 112", label: "var(--text-1)" };
