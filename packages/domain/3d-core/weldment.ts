/**
 * WELDMENTS, WITHOUT A KERNEL: the structural sections a `<frameMember>` sweeps (the standard sizes of each), each
 * section's outline, and the cut list of a frame. The kernel sweeps and trims the members (3d-design `ui/model/rebuild.ts`
 * `frameMember`); this module says what a section is and how a frame is cut.
 *
 * Sizes are the common hot-finished and cold-formed ones (EN 10219 hollow sections, EN 10056 equal angles, EN 10255
 * tubes, channels by their outside dimensions); a size is named as the steel trade writes it, in millimetres.
 */
import type { FrameProfile } from "./types";

/** A section's numbers: outside width (across the sketch plane) and height (out of it), wall; or diameter and wall. */
export interface SectionSize {
  name: string;
  width: number;
  height: number;
  wall: number;
}

const sizes = (list: [number, number, number][]): SectionSize[] => list.map(([w, h, t]) => ({ name: `${w}x${h}x${t}`, width: w, height: h, wall: t }));
const round = (list: [number, number][]): SectionSize[] => list.map(([d, t]) => ({ name: `${d}x${t}`, width: d, height: d, wall: t }));

/** Every section and its standard sizes, smallest first. */
export const PROFILES: Record<FrameProfile, { label: string; sizes: SectionSize[] }> = {
  squareTube: { label: "Square tube", sizes: sizes([[20, 20, 2], [25, 25, 2], [30, 30, 2], [40, 40, 3], [50, 50, 3], [60, 60, 4], [80, 80, 4], [100, 100, 5]]) },
  rectTube: { label: "Rectangular tube", sizes: sizes([[40, 20, 2], [50, 25, 2], [60, 40, 3], [80, 40, 3], [100, 50, 4], [120, 60, 4]]) },
  angle: { label: "Angle", sizes: sizes([[20, 20, 3], [25, 25, 3], [30, 30, 3], [40, 40, 4], [50, 50, 5], [60, 60, 6]]) },
  channel: { label: "Channel", sizes: sizes([[50, 25, 5], [65, 42, 5.5], [80, 45, 6], [100, 50, 6], [120, 55, 7]]) },
  roundTube: { label: "Round tube", sizes: round([[21.3, 2.6], [26.9, 2.6], [33.7, 3.2], [42.4, 3.2], [48.3, 3.2], [60.3, 3.6]]) },
};

/** The size a member names, or a refusal that lists the sizes there are. */
export function sectionSize(profile: FrameProfile, size: string): SectionSize {
  const p = PROFILES[profile];
  if (!p) throw new Error(`no section "${profile}": ${Object.keys(PROFILES).join(", ")}`);
  const found = p.sizes.find((s) => s.name === size);
  if (!found) throw new Error(`no ${p.label.toLowerCase()} ${size}: the sizes are ${p.sizes.map((s) => s.name).join(", ")}`);
  return found;
}

type P2 = [number, number];

/**
 * The section's outline about the member's axis, in (across, up): its outer polygon and its hollows (a tube's), or a
 * circle and its bore. Centred on its box; an angle's and a channel's open side faces +across, their back −up.
 */
export function sectionOutline(profile: FrameProfile, s: SectionSize): { outer: P2[]; holes: P2[][] } | { circle: number; bore: number } {
  const w = s.width / 2, h = s.height / 2, t = s.wall;
  const rect = (a: number, b: number): P2[] => [[-a, -b], [a, -b], [a, b], [-a, b]];
  switch (profile) {
    case "squareTube":
    case "rectTube":
      return { outer: rect(w, h), holes: [rect(w - t, h - t)] };
    case "roundTube":
      return { circle: w, bore: w - t };
    case "angle":
      return { outer: [[-w, -h], [w, -h], [w, -h + t], [-w + t, -h + t], [-w + t, h], [-w, h]], holes: [] };
    case "channel":
      return { outer: [[-w, -h], [w, -h], [w, -h + t], [-w + t, -h + t], [-w + t, h - t], [w, h - t], [w, h], [-w, h]], holes: [] };
  }
}

/** A member as the frame cut it: its section, its overall length, and the angle of each end's cut off square (degrees). */
export interface FrameMemberCut {
  feature: string;
  segment: string;
  body: string;
  profile: FrameProfile;
  size: string;
  length: number;
  startAngle: number;
  endAngle: number;
  /** Whether each end is coped (cut to another member's shape) rather than cut flat. */
  coped?: [boolean, boolean];
}

/** The cut list: members of one section, length and end cuts counted together, longest first. */
export function cutList(members: readonly FrameMemberCut[]): { item: number; quantity: number; profile: FrameProfile; label: string; size: string; length: number; startAngle: number; endAngle: number; copes: number; bodies: string[] }[] {
  const key = (m: FrameMemberCut) => {
    const [a, b] = [m.startAngle, m.endAngle].map((x) => Math.round(x * 10) / 10).sort((x, y) => x - y);
    return `${m.profile}|${m.size}|${m.length.toFixed(1)}|${a}|${b}|${(m.coped ?? []).filter(Boolean).length}`;
  };
  const rows = new Map<string, { quantity: number; profile: FrameProfile; size: string; length: number; startAngle: number; endAngle: number; copes: number; bodies: string[] }>();
  for (const m of members) {
    const k = key(m);
    const row = rows.get(k);
    if (row) {
      row.quantity++;
      row.bodies.push(m.body);
    } else rows.set(k, { quantity: 1, profile: m.profile, size: m.size, length: m.length, startAngle: m.startAngle, endAngle: m.endAngle, copes: (m.coped ?? []).filter(Boolean).length, bodies: [m.body] });
  }
  return [...rows.values()]
    .sort((a, b) => a.profile.localeCompare(b.profile) || a.size.localeCompare(b.size) || b.length - a.length)
    .map((r, i) => ({ item: i + 1, label: PROFILES[r.profile].label, ...r }));
}

/** The cut list as CSV. */
export function cutListCsv(members: readonly FrameMemberCut[]): string {
  const q = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const rows = cutList(members).map((r) => [r.item, r.quantity, r.label, r.size, r.length.toFixed(2), r.startAngle.toFixed(1), r.endAngle.toFixed(1), r.copes]);
  return ["item,quantity,section,size,length_mm,start_cut_deg,end_cut_deg,coped_ends", ...rows.map((r) => r.map(q).join(","))].join("\n") + "\n";
}
