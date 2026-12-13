// FRAMING — which box the viewport's camera frames and how far away it stands to see all of it. Pure (no
// THREE, no DOM) so the rule is testable: the viewport collects what it draws, this answers the pose.
//
// Found on `hardware/Sensor mount.3d.tsx` (four 10 mm standoffs linked from spacer.stl, a bracket built by the 3D
// service, a dozen GD&T annotations placed around them): the editor opened with the annotations filling the pane
// and Views → Fit changed nothing. Fit framed only the bodies (the annotations' leaders and labels reach well
// past them), stood at 1.4 × the box diagonal whatever the pane's field of view and aspect, and a note's label
// was one line as wide as its text, several times wider than the part. Fit now frames everything drawn, from a
// distance computed from the frustum; the viewport wraps a label's text (`wrapLabel`) and sizes it from its own
// distance to the camera.

export type Vec3 = readonly [number, number, number];

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

/** The box around `points` (non-finite points skipped), or null when there is none. */
export function boundsOf(points: Iterable<Vec3>): Bounds | null {
  let out: Bounds | null = null;
  for (const p of points) {
    if (!p.every(Number.isFinite)) continue;
    if (!out) {
      out = { min: [p[0], p[1], p[2]], max: [p[0], p[1], p[2]] };
      continue;
    }
    for (let i = 0; i < 3; i++) {
      out.min[i] = Math.min(out.min[i]!, p[i]!);
      out.max[i] = Math.max(out.max[i]!, p[i]!);
    }
  }
  return out;
}

/** The box around every given box (nulls skipped), or null when there is none. */
export function unionBounds(...boxes: Array<Bounds | null | undefined>): Bounds | null {
  return boundsOf(boxes.flatMap((b) => (b ? [b.min, b.max] : [])));
}

export interface FramePose {
  target: [number, number, number];
  /** Distance from the target to the camera (the orbit radius). */
  radius: number;
}

/** Where the camera looks when there is nothing to frame (an empty document), unchanged from before. */
export const EMPTY_FRAME: FramePose = { target: [0, 0, 0], radius: 200 };

/**
 * The orbit pose that shows all of `bounds` from any direction: the target is the box's centre and the radius is
 * the distance at which the box's bounding sphere fits the NARROWER of the perspective camera's two fields of view
 * (vertical `fovDeg`; horizontal from `aspect` = width / height), times `margin`. A point-sized box (one vertex, a
 * single annotation) gets `minRadius` so the camera never stands on it.
 */
export function framePose(
  bounds: Bounds | null,
  { fovDeg, aspect, margin = 1.15, minRadius = 10 }: { fovDeg: number; aspect: number; margin?: number; minRadius?: number },
): FramePose {
  if (!bounds) return { target: [...EMPTY_FRAME.target], radius: EMPTY_FRAME.radius };
  const target: [number, number, number] = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const sphere = Math.hypot(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  ) / 2;
  const vHalf = ((fovDeg > 0 && fovDeg < 180 ? fovDeg : 45) * Math.PI) / 360;
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const hHalf = Math.atan(Math.tan(vHalf) * a);
  const half = Math.min(vHalf, hHalf);
  const radius = Math.max((sphere / Math.sin(half)) * margin, minRadius);
  return { target, radius };
}

/**
 * Whether new content re-frames the camera by itself. Only while the person has not moved it: after an orbit,
 * pan or zoom the camera is theirs until they ask for Fit (or open another document). Content that did not
 * change (a re-render of the same bodies) never re-frames.
 */
export function shouldAutoFrame({
  contentChanged,
  hasContent,
  movedByPerson,
}: {
  contentChanged: boolean;
  hasContent: boolean;
  movedByPerson: boolean;
}): boolean {
  return hasContent && contentChanged && !movedByPerson;
}

/**
 * A label's text as lines of at most `maxChars` characters, broken at spaces (a word longer than that is cut).
 * The viewport draws each annotation label at a world height proportional to the view; one line as long as a
 * paragraph note made that label several times wider than the part it annotates.
 */
export function wrapLabel(text: string, maxChars = 36): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (let word of para.split(/\s+/).filter(Boolean)) {
      while (word.length > maxChars) {
        if (line) {
          lines.push(line);
          line = "";
        }
        lines.push(word.slice(0, maxChars));
        word = word.slice(maxChars);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= maxChars) line += ` ${word}`;
      else {
        lines.push(line);
        line = word;
      }
    }
    lines.push(line);
  }
  return lines.length ? lines : [""];
}
