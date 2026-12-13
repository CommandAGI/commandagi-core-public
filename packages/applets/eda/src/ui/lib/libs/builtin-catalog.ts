// A built-in, generated footprint catalog so the PCB editor always has a comprehensive component
// library to drag from — even in a folder with no sibling `.kicad_mod` files. Every part is emitted as
// valid `.kicad_mod` s-expr text (consumed by `instantiateFootprint`) plus rich metadata (category,
// pad technology, pin count, package family, keywords) that powers the library panel's filtering.
//
// Pad geometry is sane/nominal (good for layout + placement), not certified IPC land patterns — the
// library panel says as much. Sibling libraries, when present, are merged in on top of this catalog.

export type PartCategory =
  | "Resistor"
  | "Capacitor"
  | "Inductor"
  | "Diode"
  | "LED"
  | "Transistor"
  | "IC"
  | "Connector"
  | "Crystal"
  | "Mechanical";

export type PadTech = "SMD" | "THT" | "mixed";

export interface CatalogPart {
  /** "lib:Name" — the id `instantiateFootprint`/placement uses. */
  id: string;
  lib: string;
  name: string;
  category: PartCategory;
  tech: PadTech;
  /** Pad/pin count. */
  pins: number;
  /** Package family, e.g. "0603", "SOIC", "QFP", "Header 2.54". */
  family: string;
  keywords: string[];
  /** `.kicad_mod` text. Absent for sibling-resolved parts (resolved lazily via readSibling). */
  mod?: string;
}

// ---- s-expr emit helpers ----------------------------------------------------

const r2 = (n: number) => (Math.round(n * 1000) / 1000).toString();

function padSmd(
  num: string,
  x: number,
  y: number,
  w: number,
  h: number,
  shape = "roundrect",
): string {
  const rr = shape === "roundrect" ? " (roundrect_rratio 0.25)" : "";
  return `(pad "${num}" smd ${shape} (at ${r2(x)} ${r2(y)}) (size ${r2(w)} ${r2(h)}) (layers "F.Cu" "F.Paste" "F.Mask")${rr})`;
}

function padTht(
  num: string,
  x: number,
  y: number,
  w: number,
  h: number,
  drill: number,
  shape = "circle",
): string {
  const sh = num === "1" ? "rect" : shape; // pin-1 square is the KiCad convention
  return `(pad "${num}" thru_hole ${sh} (at ${r2(x)} ${r2(y)}) (size ${r2(w)} ${r2(h)}) (drill ${r2(drill)}) (layers "*.Cu" "*.Mask"))`;
}

function silkRect(hw: number, hh: number): string {
  const p = (x: number, y: number) => `(start ${r2(x)} ${r2(y)})`;
  return [
    `(fp_line (start ${r2(-hw)} ${r2(-hh)}) (end ${r2(hw)} ${r2(-hh)}) (layer "F.SilkS") (width 0.12))`,
    `(fp_line (start ${r2(hw)} ${r2(-hh)}) (end ${r2(hw)} ${r2(hh)}) (layer "F.SilkS") (width 0.12))`,
    `(fp_line (start ${r2(hw)} ${r2(hh)}) (end ${r2(-hw)} ${r2(hh)}) (layer "F.SilkS") (width 0.12))`,
    `(fp_line (start ${r2(-hw)} ${r2(hh)}) (end ${r2(-hw)} ${r2(-hh)}) (layer "F.SilkS") (width 0.12))`,
  ].join("\n  ");
}

function footprint(
  name: string,
  pads: string[],
  silk?: string,
  courtyardHalf?: [number, number],
): string {
  const cy = courtyardHalf
    ? `\n  (fp_rect (start ${r2(-courtyardHalf[0])} ${r2(-courtyardHalf[1])}) (end ${r2(courtyardHalf[0])} ${r2(courtyardHalf[1])}) (layer "F.CrtYd") (width 0.05))`
    : "";
  return `(footprint "${name}" (layer "F.Cu")
  (fp_text reference "REF**" (at 0 ${r2(-(courtyardHalf?.[1] ?? 2) - 0.8)}) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))))
  (fp_text value "${name}" (at 0 ${r2((courtyardHalf?.[1] ?? 2) + 0.8)}) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))${silk ? "\n  " + silk : ""}${cy}
  ${pads.join("\n  ")}
)`;
}

// ---- generators -------------------------------------------------------------

interface ChipSpec {
  size: string; // "0603"
  padW: number;
  padH: number;
  cx: number; // pad center |x|
}
const CHIPS: ChipSpec[] = [
  { size: "0201", padW: 0.34, padH: 0.44, cx: 0.33 },
  { size: "0402", padW: 0.6, padH: 0.62, cx: 0.51 },
  { size: "0603", padW: 0.9, padH: 0.95, cx: 0.825 },
  { size: "0805", padW: 1.15, padH: 1.4, cx: 1.0 },
  { size: "1206", padW: 1.15, padH: 1.75, cx: 1.5 },
  { size: "1210", padW: 1.15, padH: 2.65, cx: 1.5 },
  { size: "2512", padW: 1.5, padH: 3.35, cx: 2.9 },
];

function chip(prefix: string, s: ChipSpec, cat: PartCategory, kw: string[]): CatalogPart {
  const name = `${prefix}_${s.size}`;
  const hw = s.cx + s.padW / 2 + 0.15;
  const hh = s.padH / 2 + 0.15;
  const pads = [padSmd("1", -s.cx, 0, s.padW, s.padH), padSmd("2", s.cx, 0, s.padW, s.padH)];
  return {
    id: `Generic:${name}`,
    lib: "Generic",
    name,
    category: cat,
    tech: "SMD",
    pins: 2,
    family: s.size,
    keywords: [s.size, cat.toLowerCase(), ...kw],
    mod: footprint(name, pads, silkRect(hw, hh), [hw + 0.1, hh + 0.1]),
  };
}

/** Two-row DIP/SOIC-style parts (SMD or THT). Pins numbered CCW: left top→bottom, right bottom→top. */
function dualRow(opts: {
  name: string;
  count: number;
  pitch: number;
  rowDx: number; // pad center |x|
  padW: number;
  padH: number;
  tech: PadTech;
  drill?: number;
  category: PartCategory;
  family: string;
  keywords: string[];
}): CatalogPart {
  const per = opts.count / 2;
  const y0 = -((per - 1) * opts.pitch) / 2;
  const pads: string[] = [];
  for (let i = 0; i < per; i++) {
    const y = y0 + i * opts.pitch;
    pads.push(
      opts.tech === "THT"
        ? padTht(`${i + 1}`, -opts.rowDx, y, opts.padW, opts.padH, opts.drill ?? 0.8)
        : padSmd(`${i + 1}`, -opts.rowDx, y, opts.padW, opts.padH),
    );
  }
  for (let i = 0; i < per; i++) {
    const y = y0 + (per - 1 - i) * opts.pitch;
    const num = per + i + 1;
    pads.push(
      opts.tech === "THT"
        ? padTht(`${num}`, opts.rowDx, y, opts.padW, opts.padH, opts.drill ?? 0.8)
        : padSmd(`${num}`, opts.rowDx, y, opts.padW, opts.padH),
    );
  }
  const hw = opts.rowDx + opts.padW / 2 + 0.2;
  const hh = per * opts.pitch * 0.5 + 0.6;
  return {
    id: `Generic:${opts.name}`,
    lib: "Generic",
    name: opts.name,
    category: opts.category,
    tech: opts.tech,
    pins: opts.count,
    family: opts.family,
    keywords: opts.keywords,
    mod: footprint(opts.name, pads, silkRect(hw, hh), [hw + 0.1, hh + 0.1]),
  };
}

/** Quad (QFP/QFN) — pins CCW from top-left of the left edge. */
function quad(opts: {
  name: string;
  perSide: number;
  pitch: number;
  rowDx: number; // distance from center to pad center on left/right edges
  padLong: number;
  padShort: number;
  category: PartCategory;
  family: string;
  keywords: string[];
}): CatalogPart {
  const { perSide, pitch, rowDx } = opts;
  const span = (perSide - 1) * pitch;
  const start = -span / 2;
  const pads: string[] = [];
  let n = 1;
  // left edge (top→bottom), pads horizontal
  for (let i = 0; i < perSide; i++)
    pads.push(padSmd(`${n++}`, -rowDx, start + i * pitch, opts.padLong, opts.padShort));
  // bottom edge (left→right), pads vertical
  for (let i = 0; i < perSide; i++)
    pads.push(padSmd(`${n++}`, start + i * pitch, rowDx, opts.padShort, opts.padLong));
  // right edge (bottom→top)
  for (let i = 0; i < perSide; i++)
    pads.push(
      padSmd(`${n++}`, rowDx, start + (perSide - 1 - i) * pitch, opts.padLong, opts.padShort),
    );
  // top edge (right→left)
  for (let i = 0; i < perSide; i++)
    pads.push(
      padSmd(`${n++}`, start + (perSide - 1 - i) * pitch, -rowDx, opts.padShort, opts.padLong),
    );
  const half = rowDx + opts.padLong / 2 + 0.2;
  return {
    id: `Generic:${opts.name}`,
    lib: "Generic",
    name: opts.name,
    category: opts.category,
    tech: "SMD",
    pins: perSide * 4,
    family: opts.family,
    keywords: opts.keywords,
    mod: footprint(opts.name, pads, silkRect(half, half), [half + 0.1, half + 0.1]),
  };
}

/** Pin header, single or double row, 2.54mm THT. */
function header(cols: number, rows: 1 | 2, pitch = 2.54): CatalogPart {
  const name = `PinHeader_${rows}x${cols.toString().padStart(2, "0")}_P${pitch.toFixed(2)}mm`;
  const pads: string[] = [];
  const x0 = -((rows - 1) * pitch) / 2;
  const y0 = -((cols - 1) * pitch) / 2;
  let n = 1;
  for (let c = 0; c < cols; c++)
    for (let r = 0; r < rows; r++)
      pads.push(padTht(`${n++}`, x0 + r * pitch, y0 + c * pitch, 1.7, 1.7, 1.0, "oval"));
  const hw = (rows - 1) * pitch * 0.5 + 1.27;
  const hh = (cols - 1) * pitch * 0.5 + 1.27;
  return {
    id: `Generic:${name}`,
    lib: "Generic",
    name,
    category: "Connector",
    tech: "THT",
    pins: cols * rows,
    family: `Header ${pitch.toFixed(2)}`,
    keywords: ["header", "connector", "pin", `${rows}x${cols}`],
    mod: footprint(name, pads, silkRect(hw, hh), [hw + 0.1, hh + 0.1]),
  };
}

function screwTerminal(count: number, pitch = 5.08): CatalogPart {
  const name = `ScrewTerminal_1x${count.toString().padStart(2, "0")}_P${pitch.toFixed(2)}mm`;
  const y0 = -((count - 1) * pitch) / 2;
  const pads = Array.from({ length: count }, (_, i) =>
    padTht(`${i + 1}`, 0, y0 + i * pitch, 2.4, 2.4, 1.3),
  );
  const hh = (count - 1) * pitch * 0.5 + pitch / 2;
  return {
    id: `Generic:${name}`,
    lib: "Generic",
    name,
    category: "Connector",
    tech: "THT",
    pins: count,
    family: "Screw terminal",
    keywords: ["terminal", "screw", "connector", "power"],
    mod: footprint(name, pads, silkRect(3.2, hh), [3.3, hh + 0.1]),
  };
}

// ---- assemble the catalog ---------------------------------------------------

let CACHE: CatalogPart[] | null = null;

export function builtinCatalog(): CatalogPart[] {
  if (CACHE) return CACHE;
  const parts: CatalogPart[] = [];

  // Passives across every chip size.
  for (const s of CHIPS) {
    parts.push(chip("R", s, "Resistor", ["r", "res"]));
    parts.push(chip("C", s, "Capacitor", ["c", "cap", "mlcc"]));
    if (["0402", "0603", "0805", "1206"].includes(s.size)) {
      parts.push(chip("L", s, "Inductor", ["l", "ind", "coil"]));
      parts.push(chip("LED", s, "LED", ["led", "light"]));
      parts.push(chip("D", s, "Diode", ["d", "diode"]));
    }
  }

  // Transistors / small SMD packages.
  parts.push(
    dualRow({
      name: "SOT-23",
      count: 2,
      pitch: 1.9,
      rowDx: 1.0,
      padW: 0.6,
      padH: 1.0,
      tech: "SMD",
      category: "Transistor",
      family: "SOT-23",
      keywords: ["sot23", "transistor", "mosfet", "bjt"],
    }),
  );
  // SOT-23-3 has a 3rd pad on the far side — emit explicitly.
  {
    const pads = [
      padSmd("1", -0.95, 0.95, 0.6, 1.0),
      padSmd("2", 0.95, 0.95, 0.6, 1.0),
      padSmd("3", 0, -0.95, 0.6, 1.0),
    ];
    parts.push({
      id: "Generic:SOT-23-3",
      lib: "Generic",
      name: "SOT-23-3",
      category: "Transistor",
      tech: "SMD",
      pins: 3,
      family: "SOT-23",
      keywords: ["sot23", "transistor", "mosfet", "bjt", "regulator"],
      mod: footprint("SOT-23-3", pads, silkRect(1.6, 1.6), [1.7, 1.7]),
    });
  }
  {
    const pads = [
      padSmd("1", -0.95, 1.1, 0.6, 0.9),
      padSmd("2", 0, 1.1, 0.6, 0.9),
      padSmd("3", 0.95, 1.1, 0.6, 0.9),
      padSmd("4", 0.95, -1.1, 0.6, 0.9),
      padSmd("5", -0.95, -1.1, 0.6, 0.9),
    ];
    parts.push({
      id: "Generic:SOT-23-5",
      lib: "Generic",
      name: "SOT-23-5",
      category: "IC",
      tech: "SMD",
      pins: 5,
      family: "SOT-23",
      keywords: ["sot23", "regulator", "opamp", "ic"],
      mod: footprint("SOT-23-5", pads, silkRect(1.7, 1.7), [1.8, 1.8]),
    });
  }
  parts.push(
    dualRow({
      name: "SOT-223",
      count: 4,
      pitch: 2.3,
      rowDx: 3.15,
      padW: 1.2,
      padH: 2.0,
      tech: "SMD",
      category: "IC",
      family: "SOT-223",
      keywords: ["sot223", "regulator", "ldo"],
    }),
  );

  // SOIC / TSSOP / SSOP.
  for (const n of [8, 14, 16])
    parts.push(
      dualRow({
        name: `SOIC-${n}`,
        count: n,
        pitch: 1.27,
        rowDx: 2.7,
        padW: 0.6,
        padH: 1.55,
        tech: "SMD",
        category: "IC",
        family: "SOIC",
        keywords: ["soic", "ic", "so"],
      }),
    );
  for (const n of [8, 14, 16, 20, 24])
    parts.push(
      dualRow({
        name: `TSSOP-${n}`,
        count: n,
        pitch: 0.65,
        rowDx: 2.95,
        padW: 0.4,
        padH: 1.5,
        tech: "SMD",
        category: "IC",
        family: "TSSOP",
        keywords: ["tssop", "ic"],
      }),
    );
  for (const n of [8, 16])
    parts.push(
      dualRow({
        name: `MSOP-${n}`,
        count: n,
        pitch: 0.65,
        rowDx: 2.4,
        padW: 0.4,
        padH: 1.45,
        tech: "SMD",
        category: "IC",
        family: "MSOP",
        keywords: ["msop", "ic"],
      }),
    );

  // DIP THT.
  for (const n of [8, 14, 16, 28])
    parts.push(
      dualRow({
        name: `DIP-${n}_W7.62mm`,
        count: n,
        pitch: 2.54,
        rowDx: 3.81,
        padW: 1.6,
        padH: 1.6,
        drill: 0.8,
        tech: "THT",
        category: "IC",
        family: "DIP",
        keywords: ["dip", "ic", "through-hole"],
      }),
    );

  // QFP / QFN.
  parts.push(
    quad({
      name: "LQFP-32_0.8mm",
      perSide: 8,
      pitch: 0.8,
      rowDx: 4.0,
      padLong: 1.5,
      padShort: 0.5,
      category: "IC",
      family: "QFP",
      keywords: ["lqfp", "qfp", "mcu", "ic"],
    }),
  );
  parts.push(
    quad({
      name: "LQFP-44_0.8mm",
      perSide: 11,
      pitch: 0.8,
      rowDx: 5.5,
      padLong: 1.5,
      padShort: 0.5,
      category: "IC",
      family: "QFP",
      keywords: ["lqfp", "qfp", "mcu", "ic"],
    }),
  );
  parts.push(
    quad({
      name: "LQFP-64_0.5mm",
      perSide: 16,
      pitch: 0.5,
      rowDx: 5.5,
      padLong: 1.5,
      padShort: 0.3,
      category: "IC",
      family: "QFP",
      keywords: ["lqfp", "qfp", "mcu", "ic"],
    }),
  );
  parts.push(
    quad({
      name: "QFN-16_0.5mm",
      perSide: 4,
      pitch: 0.5,
      rowDx: 1.6,
      padLong: 0.75,
      padShort: 0.28,
      category: "IC",
      family: "QFN",
      keywords: ["qfn", "dfn", "ic"],
    }),
  );
  parts.push(
    quad({
      name: "QFN-32_0.5mm",
      perSide: 8,
      pitch: 0.5,
      rowDx: 2.6,
      padLong: 0.75,
      padShort: 0.28,
      category: "IC",
      family: "QFN",
      keywords: ["qfn", "ic", "mcu"],
    }),
  );

  // Pin headers (single + double row).
  for (const c of [2, 3, 4, 5, 6, 8, 10]) parts.push(header(c, 1));
  for (const c of [2, 3, 4, 5, 8]) parts.push(header(c, 2));

  // Screw terminals.
  for (const c of [2, 3, 4]) parts.push(screwTerminal(c));

  // THT specials.
  {
    // TO-92 (3 inline THT, 2.54 pitch)
    const pads = [
      padTht("1", -2.54, 0, 1.6, 1.6, 0.8),
      padTht("2", 0, 1.27, 1.6, 1.6, 0.8),
      padTht("3", 2.54, 0, 1.6, 1.6, 0.8),
    ];
    parts.push({
      id: "Generic:TO-92",
      lib: "Generic",
      name: "TO-92",
      category: "Transistor",
      tech: "THT",
      pins: 3,
      family: "TO-92",
      keywords: ["to92", "transistor", "through-hole"],
      mod: footprint("TO-92", pads, silkRect(3.6, 1.6), [3.7, 1.7]),
    });
  }
  {
    // TO-220 (3 inline THT, 2.54 pitch, big tab)
    const pads = [
      padTht("1", -2.54, 0, 2.0, 2.0, 1.1),
      padTht("2", 0, 0, 2.0, 2.0, 1.1),
      padTht("3", 2.54, 0, 2.0, 2.0, 1.1),
    ];
    parts.push({
      id: "Generic:TO-220-3",
      lib: "Generic",
      name: "TO-220-3",
      category: "Transistor",
      tech: "THT",
      pins: 3,
      family: "TO-220",
      keywords: ["to220", "regulator", "mosfet", "power"],
      mod: footprint("TO-220-3", pads, silkRect(5.2, 2.4), [5.3, 2.5]),
    });
  }
  {
    // Radial electrolytic cap D8 P3.5
    const pads = [padTht("1", -1.75, 0, 1.8, 1.8, 0.9), padTht("2", 1.75, 0, 1.8, 1.8, 0.9)];
    parts.push({
      id: "Generic:CP_Radial_D8.0mm_P3.50mm",
      lib: "Generic",
      name: "CP_Radial_D8.0mm_P3.50mm",
      category: "Capacitor",
      tech: "THT",
      pins: 2,
      family: "Radial",
      keywords: ["electrolytic", "cap", "radial", "through-hole"],
      mod: footprint("CP_Radial_D8.0mm_P3.50mm", pads, undefined, [4.2, 4.2]),
    });
  }
  {
    // 3.2mm mounting hole (no electrical pad — NPTH-ish, single pad for placement)
    const pads = [padTht("", 0, 0, 6.0, 6.0, 3.2)];
    parts.push({
      id: "Generic:MountingHole_3.2mm_M3",
      lib: "Generic",
      name: "MountingHole_3.2mm_M3",
      category: "Mechanical",
      tech: "THT",
      pins: 0,
      family: "Mounting hole",
      keywords: ["mounting", "hole", "m3", "mechanical"],
      mod: footprint("MountingHole_3.2mm_M3", pads, undefined, [3.3, 3.3]),
    });
  }
  {
    // Crystal SMD 3.2x2.5 (4 pad)
    const pads = [
      padSmd("1", -1.1, 0.85, 1.2, 1.0),
      padSmd("2", 1.1, 0.85, 1.2, 1.0),
      padSmd("3", 1.1, -0.85, 1.2, 1.0),
      padSmd("4", -1.1, -0.85, 1.2, 1.0),
    ];
    parts.push({
      id: "Generic:Crystal_SMD_3.2x2.5mm",
      lib: "Generic",
      name: "Crystal_SMD_3.2x2.5mm",
      category: "Crystal",
      tech: "SMD",
      pins: 4,
      family: "Crystal",
      keywords: ["crystal", "xtal", "oscillator", "clock"],
      mod: footprint("Crystal_SMD_3.2x2.5mm", pads, silkRect(2.0, 1.6), [2.1, 1.7]),
    });
  }

  CACHE = parts;
  return parts;
}

/** Synchronous mod-text lookup for a built-in part id. */
export function builtinMod(id: string): string | null {
  return builtinCatalog().find((p) => p.id === id)?.mod ?? null;
}

// ---- filtering --------------------------------------------------------------

export interface CatalogFilters {
  query: string;
  categories: PartCategory[]; // empty = all
  tech: PadTech | "all";
  minPins: number | null;
  maxPins: number | null;
  family: string | null; // exact family, else all
}

export const EMPTY_FILTERS: CatalogFilters = {
  query: "",
  categories: [],
  tech: "all",
  minPins: null,
  maxPins: null,
  family: null,
};

export function filterParts(parts: CatalogPart[], f: CatalogFilters): CatalogPart[] {
  const q = f.query.trim().toLowerCase();
  return parts.filter((p) => {
    if (f.categories.length && !f.categories.includes(p.category)) return false;
    if (f.tech !== "all" && p.tech !== f.tech) return false;
    if (f.family && p.family !== f.family) return false;
    if (f.minPins != null && p.pins < f.minPins) return false;
    if (f.maxPins != null && p.pins > f.maxPins) return false;
    if (q) {
      const hay =
        `${p.id} ${p.name} ${p.family} ${p.category} ${p.keywords.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** All distinct families present in a part list (for the family filter dropdown). */
export function familiesOf(parts: CatalogPart[]): string[] {
  return [...new Set(parts.map((p) => p.family))].sort((a, b) => a.localeCompare(b));
}

export const ALL_CATEGORIES: PartCategory[] = [
  "Resistor",
  "Capacitor",
  "Inductor",
  "Diode",
  "LED",
  "Transistor",
  "IC",
  "Connector",
  "Crystal",
  "Mechanical",
];
