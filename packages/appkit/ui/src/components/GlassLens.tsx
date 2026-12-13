/* ═══════════════════════════════════════════════════════════════════════════
 * THE LENS — glass as refraction, not as a drawn edge
 *
 * A translucent pane with a border, a blur and a shadow is a PICTURE of glass: nothing about it
 * touches the light passing through, which is the only thing that makes a material read as glass at
 * all. This is the light. The pane runs its own backdrop through an SVG displacement filter three
 * times at three slightly different strengths, and keeps red from the weakest pass, green from the
 * middle, blue from the strongest. That is dispersion — a medium whose index of refraction varies
 * with wavelength, bending blue harder than red — so the recombined image is split exactly where the
 * bend is steep (the rim) and identical to the original where it is flat (the middle). No border is
 * drawn anywhere. The colour fringe at the edge of the pane is the fringe a real slab would leave.
 *
 * THE MAP. `feDisplacementMap` reads a pixel's red channel as horizontal offset and green as
 * vertical, both centred on 128. The map is a DISTANCE FIELD of the rounded rectangle the pane is:
 * at every pixel, the inward normal at the nearest point of the edge, scaled by an eased falloff of
 * the distance to that edge — full bend on the rim, nothing past `band`. So the bevel follows the
 * pill's corners (a gradient-per-box-edge map gives a capsule square shoulders, and starts its bend
 * on a straight line that reads as a rectangle of clear glass), the ramp is a curve because a bevel
 * is one, and every sample comes from INSIDE the pane — the rim shows the magnified sliver you see
 * through the thick part of a lens, never a transparent bite at the border.
 *
 * THE ORDER. `backdrop-filter: blur() saturate() url(#lens)`: the backdrop is frosted FIRST,
 * homogeneously, and the lens bends that frosted image at its rim. Bending first and blurring after
 * (the first cut) left the middle of the pane nearly clear and smeared the bend — a pane that read as
 * clear glass with bent edges, when the material is frosted glass with a refracting rim.
 *
 * WHO USES IT. The effect only reads where the backdrop has structure to bend, so it belongs on the
 * surfaces that content actually passes UNDER: the composer pill floating over a scrolling page, the
 * shell header a page scrolls beneath, the quick-command pill, a viewport toolbar over a live scene,
 * and the marketing command pane over the stream wall. Those wear `.cagi-lens` / `.cagi-glass-refract`
 * (tokens.css), which reference the filters by id — so the defs are mounted ONCE, in the root layout,
 * and are a fact about the document rather than about any page. The docks stay blur-only on purpose:
 * a 240×900 pane over a live 3D scene would re-run three displacement passes at the scene's frame
 * rate for a bevel nobody can see on a flat wash. Reduced-motion and the high-contrast themes drop
 * back to plain blur (tokens.css owns that).
 *
 * Ported from the halo-prismatic playground (~/Documents/fun-playground, `GlassFilters.jsx`).
 * ═══════════════════════════════════════════════════════════════════════════ */

/* ─── THE MAP: a distance field, not two gradients ───────────────────────────────────────────────
   `feDisplacementMap` reads a pixel's red channel as a horizontal offset and green as vertical, both
   centred on 128. The first cut built that from two linear gradients — a band along each box edge —
   which has two tells a viewer catches at once: the bend follows the BOUNDING BOX, so a 26px pill gets
   square shoulders where its corners should curve, and the band starts on a straight line, so the
   un-bent middle reads as a rectangle of clear glass laid on the slab. A bevel is a fact about the
   distance to the EDGE, whatever shape the edge is. So the map is a signed-distance field of the
   rounded rectangle the pane actually is: at each pixel, the inward normal at the nearest boundary
   point, scaled by an eased falloff of the distance to that boundary — full bend on the rim, zero by
   `band`, continuous in between. SVG has no gradient that can draw that, so it is a raster: computed
   once per variant at module load and carried as an uncompressed PNG (stored deflate blocks, so no
   zlib and no dependency). Drawn small — the field is smooth and the filter resamples it — because
   every page carries these bytes: ~25 KB of base64 for all three variants. */

/** Inward normal × eased strength for a rounded rectangle of `w × h` with corner radius `r`. */
function distanceField(w: number, h: number, r: number, band: number, ease: number): Uint8Array {
  const px = new Uint8Array(w * h * 3);
  const hx = w / 2;
  const hy = h / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Rounded-rect SDF (Inigo Quilez): q = |p| − (half − r); outside distance = |max(q,0)| +
      // min(max(q.x,q.y),0) − r. Inside the shape that is negative; we want the depth INTO the shape.
      const pxc = x + 0.5 - hx;
      const pyc = y + 0.5 - hy;
      const qx = Math.abs(pxc) - (hx - r);
      const qy = Math.abs(pyc) - (hy - r);
      let nx: number;
      let ny: number;
      let d: number;
      if (qx > 0 && qy > 0) {
        // In a corner cell: nearest boundary point is on the corner arc; normal is radial.
        const len = Math.hypot(qx, qy) || 1;
        nx = qx / len;
        ny = qy / len;
        d = r - len;
      } else if (qx > qy) {
        // Nearest boundary is the left/right edge. Depth = r − qx, NOT −qx: q is measured from the
        // rectangle the corner circles are centred on, which sits r inside the real edge. With the
        // r term missing, a capsule (r = half the height) put every pixel at negative depth, bent the
        // whole bar at full strength, and left a seam where the normal flips sign on the centre line.
        nx = 1;
        ny = 0;
        d = r - qx;
      } else {
        nx = 0;
        ny = 1;
        d = r - qy;
      }
      // Restore the sign of the quadrant (the SDF was computed on |p|), then point INWARD.
      nx = -Math.sign(pxc || 1) * nx;
      ny = -Math.sign(pyc || 1) * ny;
      const t = d <= 0 ? 1 : d >= band ? 0 : Math.pow(1 - d / band, ease);
      const i = (y * w + x) * 3;
      px[i] = Math.round(128 + nx * t * 127);
      px[i + 1] = Math.round(128 + ny * t * 127);
      px[i + 2] = 0;
    }
  }
  return px;
}

/* A minimal PNG writer: 8-bit RGB, filter 0 on every row, one zlib stream of STORED deflate blocks. */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function be32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}
function chunk(type: string, data: number[] | Uint8Array): number[] {
  const body = [...type].map((ch) => ch.charCodeAt(0)).concat(Array.from(data));
  return [...be32(data.length), ...body, ...be32(crc32(Uint8Array.from(body)))];
}
function pngDataUri(w: number, h: number, rgb: Uint8Array): string {
  // Raw scanlines: a filter byte (0 = none) before each row.
  const raw = new Uint8Array(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0;
    raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (1 + w * 3) + 1);
  }
  // zlib: header, stored blocks of ≤ 65535 bytes, adler32.
  const z: number[] = [0x78, 0x01];
  for (let off = 0; off < raw.length; off += 65535) {
    const n = Math.min(65535, raw.length - off);
    const last = off + n >= raw.length ? 1 : 0;
    z.push(last, n & 255, n >>> 8, ~n & 255, (~n >>> 8) & 255, ...raw.subarray(off, off + n));
  }
  let a = 1;
  let b = 0;
  for (let i = 0; i < raw.length; i++) {
    a = (a + (raw[i] ?? 0)) % 65521;
    b = (b + a) % 65521;
  }
  z.push(...be32(((b << 16) | a) >>> 0));
  const png = Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...chunk("IHDR", [...be32(w), ...be32(h), 8, 2, 0, 0, 0]),
    ...chunk("IDAT", z),
    ...chunk("IEND", []),
  ]);
  let bin = "";
  for (let i = 0; i < png.length; i++) bin += String.fromCharCode(png[i] ?? 0);
  return "data:image/png;base64," + btoa(bin);
}

/** Index of refraction per channel, as a multiplier on the bend. Red bends least, blue most. */
const IOR = { r: 0.82, g: 1.0, b: 1.22 } as const;

/* Each variant is a map drawn at (roughly) the aspect ratio of the pane it is for, since the map is
   stretched to the pane by preserveAspectRatio="none". `r` and `band` are in MAP pixels; `scale` is the
   bend in SCREEN pixels. The rim is where the bend lives — `band` is a fraction of the short side, and
   past it the map is flat 128, so the middle of the pane is the blurred backdrop, undisturbed. */
const LENSES = [
  // The marketing command pane: wide, ~2:1, 2rem corners. Bend over the outer quarter.
  { id: "cagi-lens", w: 96, h: 48, r: 5, band: 12, ease: 1.8, scale: 40 },
  { id: "cagi-lens-deep", w: 96, h: 48, r: 5, band: 13, ease: 1.8, scale: 72 },
  // A wide, thin bar — the composer pill, the shell header, a toolbar. A capsule: the corner radius
  // is half the height, and the bend lives in the outer 40% of the half-height, so a 44px pill bends
  // its outer ~9px on each side and leaves the middle to the blur.
  { id: "cagi-lens-bar", w: 128, h: 16, r: 8, band: 6, ease: 1.6, scale: 18 },
] as const;

function Lens({
  id,
  w,
  h,
  r,
  band,
  ease,
  scale,
}: {
  id: string;
  w: number;
  h: number;
  r: number;
  band: number;
  ease: number;
  scale: number;
}) {
  const map = pngDataUri(w, h, distanceField(w, h, r, band, ease));
  return (
    // The region is the pane's own box exactly (objectBoundingBox 0 0 1 1), which is what lets the
    // map's edge band line up with the pane's edge.
    <filter
      id={id}
      x="0%"
      y="0%"
      width="100%"
      height="100%"
      filterUnits="objectBoundingBox"
      primitiveUnits="userSpaceOnUse"
      colorInterpolationFilters="sRGB"
    >
      <feImage href={map} preserveAspectRatio="none" result="map" />
      {(["r", "g", "b"] as const).map((c) => (
        <feDisplacementMap
          key={c}
          in="SourceGraphic"
          in2="map"
          scale={scale * IOR[c]}
          xChannelSelector="R"
          yChannelSelector="G"
          result={`bend-${c}`}
        />
      ))}
      {/* keep one channel from each pass */}
      <feColorMatrix
        in="bend-r"
        values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0"
        result="only-r"
      />
      <feColorMatrix
        in="bend-g"
        values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0"
        result="only-g"
      />
      <feColorMatrix
        in="bend-b"
        values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0"
        result="only-b"
      />
      {/* disjoint channels, so screening them is exactly recombining them */}
      <feBlend in="only-r" in2="only-g" mode="screen" result="rg" />
      <feBlend in="rg" in2="only-b" mode="screen" />
    </filter>
  );
}

/**
 * The filter definitions themselves — mounted ONCE, in the app's root layout (beside
 * `SelectionHaloDefs`), and referenced from CSS (`backdrop-filter: url(#cagi-lens-bar)` via
 * `.cagi-lens`). Deterministic and stateless, so it stays a server component and costs the page
 * nothing but markup.
 */
export function GlassLensDefs() {
  return (
    <svg className="glass-lens-defs" aria-hidden="true" focusable="false">
      <defs>
        {LENSES.map((l) => (
          <Lens key={l.id} {...l} />
        ))}
      </defs>
    </svg>
  );
}
