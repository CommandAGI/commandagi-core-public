/**
 * COLOUR SPACES — the four a 2D document may declare, and the conversions between them.
 *
 * A `SurfaceDescriptor` names a colour space; a backend declares which ones it can write; a render
 * report says which one the output actually is. Without conversions here, "display-p3" would be a
 * label a surface carries and nothing honours, which is worse than not offering it.
 *
 * Everything converts through LINEAR CIE XYZ (D65). Each space is defined by its primaries matrix and
 * its transfer function; sRGB and Display P3 share the sRGB transfer curve and differ only in
 * primaries, Rec. 2020 has its own (the BT.1886 OETF with the 4.5 slope toe).
 */

import { linearToSrgb, srgbToLinear } from "./srgb.js";

export const COLOR_SPACES = ["srgb", "linear-srgb", "display-p3", "rec2020"] as const;
export type ColorSpace = (typeof COLOR_SPACES)[number];

export function isColorSpace(v: unknown): v is ColorSpace {
  return typeof v === "string" && (COLOR_SPACES as readonly string[]).includes(v);
}

export type RGB = [number, number, number];
type Mat3 = readonly [number, number, number, number, number, number, number, number, number];

function mul(m: Mat3, c: RGB): RGB {
  return [
    m[0] * c[0] + m[1] * c[1] + m[2] * c[2],
    m[3] * c[0] + m[4] * c[1] + m[5] * c[2],
    m[6] * c[0] + m[7] * c[1] + m[8] * c[2],
  ];
}

// Primaries → XYZ (D65). Transcribed from the CSS Color 4 sample code, not derived, so a P3 document
// round-trips identically here and in a browser.
const SRGB_TO_XYZ: Mat3 = [
  0.4123907992659595, 0.35758433938387796, 0.1804807884018343, 0.21263900587151036,
  0.7151686787677559, 0.07219231536073371, 0.01933081871559185, 0.11919477979462599,
  0.9505321522496606,
];
const XYZ_TO_SRGB: Mat3 = [
  3.2409699419045213, -1.5373831775700935, -0.4986107602930033, -0.9692436362808798,
  1.8759675015077206, 0.04155505740717561, 0.05563007969699361, -0.20397695888897657,
  1.0569715142428786,
];
const P3_TO_XYZ: Mat3 = [
  0.4865709486482162, 0.26566769316909306, 0.1982172852343625, 0.2289745640697488,
  0.6917385218365064, 0.079286914093745, 0.0, 0.04511338185890264, 1.043944368900976,
];
const XYZ_TO_P3: Mat3 = [
  2.493496911941425, -0.9313836179191239, -0.40271078445071684, -0.8294889695615747,
  1.7626640603183465, 0.023624685841943577, 0.03584583024378447, -0.07617238926804182,
  0.9568845240076872,
];
const REC2020_TO_XYZ: Mat3 = [
  0.6369580483012914, 0.14461690358620832, 0.1688809751641721, 0.2627002120112671,
  0.6779980715188708, 0.05930171646986196, 0.0, 0.028072693049087428, 1.060985057710791,
];
const XYZ_TO_REC2020: Mat3 = [
  1.716651187971268, -0.355670783776392, -0.25336628137366, -0.6666843518324893,
  1.6164812366349395, 0.01576854581391113, 0.017639857445310783, -0.042770613257808524,
  0.9421031212354738,
];

/** Rec. 2020's transfer function (BT.1886 OETF), encoded -> linear. */
function rec2020ToLinear(v: number): number {
  const a = 1.09929682680944;
  const b = 0.018053968510807;
  const s = v < 0 ? -1 : 1;
  const x = Math.abs(v);
  return s * (x < b * 4.5 ? x / 4.5 : Math.pow((x + a - 1) / a, 1 / 0.45));
}
function linearToRec2020(v: number): number {
  const a = 1.09929682680944;
  const b = 0.018053968510807;
  const s = v < 0 ? -1 : 1;
  const x = Math.abs(v);
  return s * (x < b ? 4.5 * x : a * Math.pow(x, 0.45) - (a - 1));
}

/** Signed sRGB transfer (negative values mirror, so out-of-gamut intermediates survive a round trip). */
function srgbDecode(v: number): number {
  return v < 0 ? -srgbToLinear(-v) : srgbToLinear(v);
}
function srgbEncode(v: number): number {
  return v < 0 ? -linearToSrgb(-v) : linearToSrgb(v);
}

/** A colour in `space` -> linear CIE XYZ (D65). */
export function toXYZ(space: ColorSpace, c: RGB): RGB {
  switch (space) {
    case "linear-srgb":
      return mul(SRGB_TO_XYZ, c);
    case "srgb":
      return mul(SRGB_TO_XYZ, [srgbDecode(c[0]), srgbDecode(c[1]), srgbDecode(c[2])]);
    case "display-p3":
      return mul(P3_TO_XYZ, [srgbDecode(c[0]), srgbDecode(c[1]), srgbDecode(c[2])]);
    case "rec2020":
      return mul(REC2020_TO_XYZ, [
        rec2020ToLinear(c[0]),
        rec2020ToLinear(c[1]),
        rec2020ToLinear(c[2]),
      ]);
  }
}

/** Linear CIE XYZ (D65) -> a colour in `space`. Never clamps: an out-of-gamut result stays out of gamut,
 *  which is what lets an intermediate leave and re-enter a narrow space without being crushed. */
export function fromXYZ(space: ColorSpace, c: RGB): RGB {
  switch (space) {
    case "linear-srgb":
      return mul(XYZ_TO_SRGB, c);
    case "srgb": {
      const l = mul(XYZ_TO_SRGB, c);
      return [srgbEncode(l[0]), srgbEncode(l[1]), srgbEncode(l[2])];
    }
    case "display-p3": {
      const l = mul(XYZ_TO_P3, c);
      return [srgbEncode(l[0]), srgbEncode(l[1]), srgbEncode(l[2])];
    }
    case "rec2020": {
      const l = mul(XYZ_TO_REC2020, c);
      return [linearToRec2020(l[0]), linearToRec2020(l[1]), linearToRec2020(l[2])];
    }
  }
}

/** Convert a colour between two spaces. Identity when they match - the common case, and free. */
export function convertColor(from: ColorSpace, to: ColorSpace, c: RGB): RGB {
  if (from === to) return [c[0], c[1], c[2]];
  return fromXYZ(to, toXYZ(from, c));
}

/** True when `c` is inside `space`'s gamut (every channel within 0..1, with a small epsilon). */
export function inGamut(c: RGB, epsilon = 1e-4): boolean {
  return c.every((v) => v >= -epsilon && v <= 1 + epsilon);
}
