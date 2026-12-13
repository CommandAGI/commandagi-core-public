// THE COLOUR OF A LAYER — asked once, answered once, for the whole package.
//
// ── WHY THIS FILE EXISTS ───────────────────────────────────────────────────────────────────────────
//
// It existed twice. `lib/render/pcb-scene.ts` carried KiCad's default pcbnew table keyed by layer
// NAME (its own docblock already says this table "existed twice, character for character… and there
// was no mechanism that would ever have told us they had drifted"), and `model/layer-planes.ts`
// carried a second `layerColor` deriving a hue from the layer's position in the cross-section. Both
// were exported from one package, both were rendered in one editor, and they disagreed about the same
// board: F.Cu was `#C83434` on the 2D canvas and `#cf3030` in the 3D tab's layer list, In2.Cu was
// orange in one and green in the other. One layer, two colours, two tabs.
//
// So this is the one table and the one function. `pcb-scene` draws with it and the layer list renders
// with it, which is what makes them the same colour BY CONSTRUCTION rather than by agreement.
//
// ── THE TWO DOMAINS, AND WHY BOTH ARE NEEDED ──────────────────────────────────────────────────────
//
// A board tool draws on layers that are not part of any cross-section — `Edge.Cuts`, `F.Fab`,
// `Dwgs.User`, the courtyards. They have no thickness, no position and no stack entry, so a colour
// derived from the cross-section cannot answer for them, and the 2D canvas has to render them for a
// board that states no stackup at all (most boards).
//
// An IC cross-section is the mirror image: `M1`, `M2`, `poly`, `nwell` are named by a PDK and by no
// published board convention, so a name table cannot answer for them and the stack's own position is
// the only thing that can.
//
// Hence one function over two disjoint domains, in this order and stated plainly:
//
//   1. THE PUBLISHED CONVENTION WINS where it names the layer. KiCad's default dark theme is what
//      every board designer already reads pre-attentively, and it is an EXTERNAL anchor: these hexes
//      are not ours and were not derived from this code.
//   2. THE CROSS-SECTION answers for a layer no convention names, when the caller states where it
//      sits — red at the top, blue at the bottom, inner levels between, which is the same convention
//      generalised past the four inner layers KiCad happens to name.
//   3. GREY otherwise, which is an honest "this package has no opinion", not a nearest fit.

import type { StackLayerRole } from "./layer-stack";

/**
 * KiCad's default pcbnew dark-theme layer colours. NOT OURS — an external published convention, and
 * the reason this half of the answer is anchored on something that is not this repository.
 */
const KICAD_LAYER_COLORS: Readonly<Record<string, string>> = Object.freeze({
  "F.Cu": "#C83434",
  "In1.Cu": "#7FC87F",
  "In2.Cu": "#CE7D2C",
  "In3.Cu": "#4FB8B8",
  "In4.Cu": "#CC4FCC",
  "B.Cu": "#4D7FC4",
  "F.Adhes": "#894597",
  "B.Adhes": "#3DC9C9",
  "F.Paste": "#969696",
  "B.Paste": "#21C290",
  "F.SilkS": "#E6E6E6",
  "B.SilkS": "#C2C200",
  "F.Mask": "#E55BBB",
  "B.Mask": "#A050A0",
  "Dwgs.User": "#C2C2C2",
  "Cmts.User": "#7171C6",
  "Eco1.User": "#008080",
  "Eco2.User": "#800000",
  "Edge.Cuts": "#D0D000",
  Margin: "#D357A4",
  "F.CrtYd": "#FF26E2",
  "B.CrtYd": "#0066FF",
  "F.Fab": "#AFAFAF",
  "B.Fab": "#585D84",
  "User.1": "#969696",
  "User.2": "#969696",
});

/** A layer no convention names and no cross-section places. Grey means "no opinion", not "grey". */
export const UNNAMED_LAYER_COLOR = "#888888";

/** Hue per non-conductor role, for a cross-section no published table names (a PDK's levels). */
const ROLE_HUE: Readonly<Record<StackLayerRole, number>> = Object.freeze({
  conductor: 0, // unused — a conductor's hue comes from its position, below
  dielectric: 38,
  mask: 300,
  silkscreen: 52,
  paste: 196,
  finish: 22,
  substrate: 88,
  implant: 128,
  poly: 268,
  via: 14,
});

/** Top of the conductor ramp — the outer TOP level. */
const CONDUCTOR_HUE_TOP = 0;
/** Bottom of the conductor ramp — the outer BOTTOM level. */
const CONDUCTOR_HUE_BOTTOM = 220;

/** HSL → `#rrggbb`. `h` in degrees, `s`/`l` in 0..1. */
function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] =
    hp < 1
      ? [c, x, 0]
      : hp < 2
        ? [x, c, 0]
        : hp < 3
          ? [0, c, x]
          : hp < 4
            ? [0, x, c]
            : hp < 5
              ? [x, 0, c]
              : [c, 0, x];
  const m = l - c / 2;
  const hex = (v: number) =>
    Math.round(Math.min(255, Math.max(0, (v + m) * 255)))
      .toString(16)
      .padStart(2, "0");
  return `#${hex(r1!)}${hex(g1!)}${hex(b1!)}`;
}

/** Where a layer sits in the cross-section — the only thing that can colour an unnamed level. */
export interface CrossSectionPosition {
  role: StackLayerRole;
  /** Position among the CONDUCTOR layers, top first. `-1` for a layer that is not one. */
  conductorIndex: number;
  /** How many conductors the cross-section states. */
  conductorCount: number;
}

/**
 * The colour of one layer.
 *
 * `cross` is what the STACK knows and is used only where the published convention does not name the
 * layer — so a board's `F.Cu` is KiCad's red on the 2D canvas and in the 3D layer list alike, while a
 * PDK's `M1` is coloured by where it sits. Adding an inner level therefore recolours the levels the
 * convention does not name and never the outer two, which is the behaviour a layer list wants.
 */
export function layerColor(name: string, cross?: CrossSectionPosition): string {
  const published = KICAD_LAYER_COLORS[name];
  if (published) return published;
  if (!cross) return UNNAMED_LAYER_COLOR;
  if (cross.role !== "conductor") return hslToHex(ROLE_HUE[cross.role], 0.42, 0.56);
  const span = cross.conductorCount > 1 ? cross.conductorIndex / (cross.conductorCount - 1) : 0;
  return hslToHex(CONDUCTOR_HUE_TOP + (CONDUCTOR_HUE_BOTTOM - CONDUCTOR_HUE_TOP) * span, 0.62, 0.5);
}
