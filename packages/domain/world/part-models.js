/**
 * A distributor's part → the KiCad 3D model that IS that part's body (docs/part-renders.md). Pure.
 *
 * The answer is a model path under KiCad's `3dmodels/` (`Resistor_SMD.3dshapes/R_0603_1608Metric.step`), or null.
 * Null is the usual answer: a part gets a model only when a declared rule below names its exact package, or its exact
 * manufacturer series. A body that only looks close is not the part (AGENTS.md: never turn an intention into a
 * different plausible thing), so an antenna with a U.FL lead is not a U.FL jack, a TO-220 heat sink is not a TO-220
 * transistor, and a package KiCad has no model for (SC-75) is not drawn as its neighbour (SC-70).
 *
 * The rules read only what the distributor stated: the part's manufacturer and MPN, its description, and its
 * attributes (DigiKey's parameters, Mouser's attributes, LCSC's package). `PART_MODEL_PATHS` lists every path a rule
 * can answer, so a test holds each one to the pinned library and the render script draws each one once.
 */

/** Chip sizes, imperial code → metric code, as KiCad names them (`R_0603_1608Metric`). */
const CHIP = {
  '0201': '0603', '0402': '1005', '0603': '1608', '0805': '2012', '1206': '3216', '1210': '3225',
  '1812': '4532', '2010': '5025', '2512': '6332',
};
/** The chip families KiCad models by size, and the sizes each folder holds. */
const CHIP_FAMILIES = [
  { id: 'resistor', test: /\bRES\b|\bresistors?\b|thick film|thin film/i, not: /array|network|\bshunt\b/i, folder: 'Resistor_SMD', prefix: 'R' },
  // Ceramic only: a tantalum or an electrolytic of the same code is another body.
  { id: 'capacitor', test: /\bCAP\b.*\bCER|ceramic capacitor|\bMLCC\b|capacitor.*\bceramic\b/i, not: /tantal|\bTANT\b|electrolytic|polymer|film cap/i, folder: 'Capacitor_SMD', prefix: 'C' },
  { id: 'inductor', test: /\binductors?\b|\bIND\b|ferrite bead/i, not: /drum core|power inductor|common mode/i, folder: 'Inductor_SMD', prefix: 'L' },
  { id: 'led', test: /\bLEDs?\b/i, folder: 'LED_SMD', prefix: 'LED' },
];

/**
 * Packages KiCad models once for every part in them, by the names distributors write. Order matters: a longer name
 * (SOT-23-6) is tried before its prefix (SOT-23). `pattern` is matched against the package text, word-bounded.
 */
const PACKAGES = [
  { pattern: /\bSOT-?23-6\b|\bSC-74\b(?!A)/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-23-6.step' },
  { pattern: /\bSOT-?23-5\b|\bSC-74A\b/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-23-5.step' },
  { pattern: /\bSOT-?23-3\b|\bTO-236(?:AB|-3)?\b|\bSOT-?23\b(?![-\d])/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-23.step' },
  { pattern: /\bSOT-?323-5\b|\bSOT-?353\b|\bSC-70-5\b|\bSC-88A\b/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-353_SC-70-5.step' },
  { pattern: /\bSOT-?363\b|\bSC-70-6\b|\bSC-88\b(?!A)/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-363_SC-70-6.step' },
  { pattern: /\bSOT-?323\b(?!-)|\bSC-70-3\b|\bSC-70\b(?![-\d])/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-323_SC-70.step' },
  { pattern: /\bSOT-?223(?:-4)?\b(?!-\d)|\bTO-261-4\b|\bTO-261AA\b/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-223.step' },
  { pattern: /\bSOT-?89-3\b|\bTO-243AA\b/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-89-3.step' },
  { pattern: /\bSOT-?583\b/i, model: 'Package_TO_SOT_SMD.3dshapes/SOT-583-8.step' },
  { pattern: /\bSOD-?123F\b/i, model: 'Diode_SMD.3dshapes/D_SOD-123F.step' },
  { pattern: /\bSOD-?123\b(?![FW])/i, model: 'Diode_SMD.3dshapes/D_SOD-123.step' },
  { pattern: /\bSOD-?323F\b/i, model: 'Diode_SMD.3dshapes/D_SOD-323F.step' },
  { pattern: /\bSOD-?323\b(?!F)/i, model: 'Diode_SMD.3dshapes/D_SOD-323.step' },
  { pattern: /\bSOD-?523\b/i, model: 'Diode_SMD.3dshapes/D_SOD-523.step' },
  { pattern: /\bSOD-?923\b/i, model: 'Diode_SMD.3dshapes/D_SOD-923.step' },
  // DO-214 by its JEDEC name only: "SMA" alone is also a coaxial connector.
  { pattern: /\bDO-214AC\b/i, model: 'Diode_SMD.3dshapes/D_SMA.step' },
  { pattern: /\bDO-214AA\b/i, model: 'Diode_SMD.3dshapes/D_SMB.step' },
  { pattern: /\bDO-214AB\b/i, model: 'Diode_SMD.3dshapes/D_SMC.step' },
  // A plain TO-220 with three straight leads, standing up. A full pack or formed leads is another body.
  { pattern: /\bTO-220-3\b|\bTO-220AB\b/i, not: /full ?pack|TO-220F|isolated|formed/i, model: 'Package_TO_SOT_THT.3dshapes/TO-220-3_Vertical.step' },
  { pattern: /\bTO-92-3\b|\bTO-226AA\b/i, not: /formed|bent/i, model: 'Package_TO_SOT_THT.3dshapes/TO-92_Inline.step' },
];

/** Narrow SOIC (3.9 mm body) by lead count; a wide one (7.5 mm) is refused. */
const SOIC = { 8: 'SOIC-8_3.9x4.9mm_P1.27mm', 14: 'SOIC-14_3.9x8.7mm_P1.27mm', 16: 'SOIC-16_3.9x9.9mm_P1.27mm' };
/** DIP at 0.3 in row spacing by lead count; a 0.6 in DIP is refused. */
const DIP = [4, 6, 8, 14, 16, 18, 20, 24, 28];

/**
 * A manufacturer's series that KiCad models by name. `mpn` is matched against the whole MPN (spaces ignored), and
 * the model is that series' own file. A suffix that changes the body (a longer tail, another height) does not match.
 */
const SERIES = [
  { maker: /\bGCT\b|global connector/i, mpn: /^USB4105-G[FS]-A$/i, model: 'Connector_USB.3dshapes/USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal.step' },
  { maker: /C&K|C ?& ?K|ck components/i, mpn: /^PTS810/i, model: 'Button_Switch_SMD.3dshapes/SW_SPST_PTS810.step' },
  { maker: /hirose/i, mpn: /^U\.FL-R-SMT-1(\(\d+\))?$/i, model: 'Connector_Coaxial.3dshapes/U.FL_Hirose_U.FL-R-SMT-1_Vertical.step' },
  { maker: /amphenol/i, mpn: /^132134-10$/, model: 'Connector_Coaxial.3dshapes/SMA_Amphenol_132134-10_Vertical.step' },
  { maker: /amphenol/i, mpn: /^132134-11$/, model: 'Connector_Coaxial.3dshapes/SMA_Amphenol_132134-11_Vertical.step' },
  { maker: /amphenol/i, mpn: /^132289$/, model: 'Connector_Coaxial.3dshapes/SMA_Amphenol_132289_EdgeMount.step' },
  { maker: /amphenol/i, mpn: /^132291-12$/, model: 'Connector_Coaxial.3dshapes/SMA_Amphenol_132291-12_Vertical.step' },
  { maker: /amphenol/i, mpn: /^132291$/, model: 'Connector_Coaxial.3dshapes/SMA_Amphenol_132291_Vertical.step' },
  { maker: /amphenol/i, mpn: /^B6252HB-NPP3G-50$/i, model: 'Connector_Coaxial.3dshapes/BNC_Amphenol_B6252HB-NPP3G-50_Horizontal.step' },
  { maker: /molex/i, mpn: /^0?732511153$|^73251-1153$/, model: 'Connector_Coaxial.3dshapes/SMA_Molex_73251-1153_EdgeMount_Horizontal.step' },
  { maker: /molex/i, mpn: /^0?732512200$|^73251-2200$/, model: 'Connector_Coaxial.3dshapes/SMA_Molex_73251-2200_Horizontal.step' },
  { maker: /molex/i, mpn: /^0?734150961$|^73415-0961$/, model: 'Connector_Coaxial.3dshapes/MMCX_Molex_73415-0961_Horizontal.step' },
  { maker: /molex/i, mpn: /^0?734151471$|^73415-1471$/, model: 'Connector_Coaxial.3dshapes/MMCX_Molex_73415-1471_Vertical.step' },
  { maker: /samtec/i, mpn: /^SMA-J-P-H-ST-EM1$/i, model: 'Connector_Coaxial.3dshapes/SMA_Samtec_SMA-J-P-H-ST-EM1_EdgeMount.step' },
  { maker: /aavid|boyd/i, mpn: /^573300D00010G$/i, model: 'Heatsink.3dshapes/Heatsink_AAVID_573300D00010G_TO-263.step' },
  ...['531002B00000G', '531002B02100G', '531002B02500G'].map((m) => ({ maker: /aavid|boyd/i, mpn: new RegExp(`^${m}$`, 'i'), model: `Heatsink.3dshapes/Heatsink_AAVID_Extruded_${m}_34.9x12.7mm_H25.4mm.step` })),
  ...['531102B00000G', '531102B02100G', '531102B02500G', '531102V02500G'].map((m) => ({ maker: /aavid|boyd/i, mpn: new RegExp(`^${m}$`, 'i'), model: `Heatsink.3dshapes/Heatsink_AAVID_Extruded_${m}_34.9x12.7mm_H38.1mm.step` })),
  ...['531202B00000G', '531202B02100G', '531202B02500G'].map((m) => ({ maker: /aavid|boyd/i, mpn: new RegExp(`^${m}$`, 'i'), model: `Heatsink.3dshapes/Heatsink_AAVID_Extruded_${m}_34.9x12.7mm_H50.8mm.step` })),
  { maker: /aavid|boyd/i, mpn: /^531302B02500G$/i, model: 'Heatsink.3dshapes/Heatsink_AAVID_Extruded_531302B02500G_34.9x12.7mm_H63.5mm.step' },
];

/** Phoenix Contact MKDS 1,5 terminal blocks, by positions and pitch (`MKDS-1,5-<n>[-5.08]`). */
const MKDS_POSITIONS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
const mkdsModel = (n, pitch) =>
  `TerminalBlock_Phoenix.3dshapes/TerminalBlock_Phoenix_MKDS-1,5-${n}${pitch === '5.08' ? '-5.08' : ''}_1x${String(n).padStart(2, '0')}_P${pitch}mm_Horizontal.step`;

/**
 * Pin headers and sockets (KiCad's `Connector_PinHeader_2.54mm` / `Connector_PinSocket_2.54mm`), from what the
 * distributor states: the kind (header or receptacle), the pitch, the rows, the positions, the mounting and, for a
 * single SMD row, the side pin 1 is on. A parameter that is not stated is not guessed: the part gets no model and
 * `pinHeaderRefusal` says which parameter was missing. Only 0.100" (2.54 mm) is named; KiCad's 2 mm and 1.27 mm
 * headers are not drawn yet. Positions per row are 2 to 20 and 40.
 */
const HEADER_PER_ROW = [...Array.from({ length: 19 }, (_, i) => i + 2), 40];
const headerModel = (kind, rows, perRow, shape) => {
  const n = String(perRow).padStart(2, '0');
  const name = kind === 'header' ? 'PinHeader' : 'PinSocket';
  return `Connector_${name}_2.54mm.3dshapes/${name}_${rows}x${n}_P2.54mm_${shape}.step`;
};
const HEADER_MODELS = ['header', 'socket'].flatMap((kind) => HEADER_PER_ROW.flatMap((n) => [
  headerModel(kind, 1, n, 'Vertical'), headerModel(kind, 1, n, 'Horizontal'),
  headerModel(kind, 1, n, 'Vertical_SMD_Pin1Left'), headerModel(kind, 1, n, 'Vertical_SMD_Pin1Right'),
  headerModel(kind, 2, n, 'Vertical'), headerModel(kind, 2, n, 'Horizontal'), headerModel(kind, 2, n, 'Vertical_SMD'),
]));
const PIN_STRIP = /\bheader\b|\breceptacle\b|female socket|male pins?\b/i;
/** A strip of another kind: shrouded, boxed, keyed, stacking, wire-to-board, IDC, a DIP socket, a terminal. */
const NOT_A_STRIP = /shroud|\bbox\b|polariz|keyed|stack|wire[- ]to[- ]board|jumper|\bdip\b|\bidc\b|ribbon|crimp|\bcable\b|\bhousing\b|\bcap\b|card edge|\bterminal/i;

/**
 * The header model of one part, or the reason there is none.
 * @returns {{ model: string } | { reason: string } | null} null: the part is not a pin strip at all
 */
function pinHeaderOf(part, description) {
  const all = `${description}; ${attrsOf(part).map(([k, v]) => `${k}: ${v}`).join('; ')}`;
  if (!PIN_STRIP.test(all) || !/\bpositions?\b|\bpos\b|\bpins?\b/i.test(all) || NOT_A_STRIP.test(all)) return null;
  const socket = /receptacle|female|\bsockets?\b/i.test(all);
  const header = /\bheader\b|male pins?\b/i.test(all.replace(/female/gi, ''));
  if (socket && header) return { reason: 'kind (header or socket) is ambiguous' };
  const kind = socket ? 'socket' : 'header';
  const pitch = all.match(/\b(\d\.\d{1,2})\s*mm\b/i)?.[1] ?? all.match(/0\.100"/)?.[0];
  if (!pitch) return { reason: 'pitch is not stated' };
  if (pitch !== '2.54' && pitch !== '0.100"') return { reason: `pitch ${pitch} mm has no header rule` };
  const rowsText = attr(part, /^number of rows$/i) || all.match(/\b(single|dual|1|2)[ -]rows?\b/i)?.[1] || '';
  const rows = /^(1|single)$/i.test(rowsText) ? 1 : /^(2|dual)$/i.test(rowsText) ? 2 : 0;
  if (!rows) return { reason: 'rows are not stated' };
  const total = Number((attr(part, /^number of (positions|pins)( loaded)?$/i).match(/\d+/)?.[0] ?? all.match(/(\d+)\s*(?:positions?|pos\b|pins?\b)/i)?.[1]));
  const perRow = total / rows;
  if (!Number.isInteger(perRow) || !HEADER_PER_ROW.includes(perRow)) return { reason: `${total || 'an unstated number of'} positions in ${rows} row(s) has no model` };
  const smd = /surface mount|\bsmd\b|\bsmt\b/i.test(all);
  const tht = /through hole/i.test(all);
  if (smd === tht) return { reason: 'mounting is not stated' };
  const angled = /right[- ]angle/i.test(all);
  if (smd) {
    if (angled) return { reason: 'a right-angle surface-mount strip has no model' };
    if (rows === 2) return { model: headerModel(kind, 2, perRow, 'Vertical_SMD') };
    const side = all.match(/pin ?1\b[^;,]{0,24}?\b(left|right)\b/i)?.[1]?.toLowerCase();
    if (!side) return { reason: 'pin 1 side is not stated' };
    return { model: headerModel(kind, 1, perRow, `Vertical_SMD_Pin1${side === 'left' ? 'Left' : 'Right'}`) };
  }
  return { model: headerModel(kind, rows, perRow, angled ? 'Horizontal' : 'Vertical') };
}

/** Why a pin header or socket got no model, or null (it has one, or it is not a pin strip). */
export function pinHeaderRefusal(part) {
  const r = part ? pinHeaderOf(part, String(part.description ?? '')) : null;
  return r && 'reason' in r ? r.reason : null;
}

/**
 * What the part is not a body of: an accessory or an assembly names a package it fits (a heat sink "for TO-220", a
 * socket "SOIC-8", an antenna "U.FL"), not its own.
 */
const NOT_A_PACKAGED_PART = /heat ?sinks?|thermal (pad|interface)|\bsockets?\b|\badapters?\b|\bantennas?\b|\bcables?\b|\bkits?\b|evaluation|development|\bboards?\b|\bmodules?\b|insulat|\bwashers?\b|\bclips?\b|\bcovers?\b|programmer|\bassortment|\bbreakout/i;

/** The attribute values that name a package, from any distributor's spelling. */
const PACKAGE_KEYS = /^(package ?\/ ?case|package|case|supplier device package|case\/package|package\/case|encapsulation|mounting style|footprint)$/i;

const attrsOf = (part) => Object.entries(part?.attributes ?? {}).filter(([k, v]) => typeof v === 'string' && typeof k === 'string');
const attr = (part, re) => attrsOf(part).find(([k]) => re.test(k))?.[1] ?? '';

/**
 * The KiCad model of one part, or null.
 *
 * @param {{ manufacturer?: string, mpn?: string, description?: string, title?: string,
 *           attributes?: Record<string, string> }} part
 * @returns {{ model: string, rule: string } | null}
 */
export function kicadModelOfPart(part) {
  if (!part) return null;
  const maker = String(part.manufacturer ?? '');
  const mpn = String(part.mpn ?? '').replace(/\s+/g, '');
  const description = String(part.description ?? '');
  const packageText = attrsOf(part).filter(([k]) => PACKAGE_KEYS.test(k)).map(([, v]) => v).join('; ');
  const words = `${description}; ${attrsOf(part).map(([, v]) => v).join('; ')}`;

  // 1. The manufacturer's own series, by exact MPN.
  for (const s of SERIES) if (mpn && s.mpn.test(mpn) && s.maker.test(maker)) return { model: s.model, rule: 'series' };

  // 2. Phoenix MKDS 1,5 terminal blocks, by the series the distributor names, positions and pitch.
  if (/phoenix/i.test(maker) && /\bMKDS ?1,5\b/i.test(`${attr(part, /^series$/i)} ${description}`)) {
    const n = Number((attr(part, /number of (positions|pins)/i) || description).match(/(\d+)\s*(?:position|pos\b|pin)/i)?.[1] ?? attr(part, /number of (positions|pins)/i));
    const pitch = (`${attr(part, /pitch/i)} ${description}`.match(/\b(5\.08|5\.00?|5)\s*mm/i)?.[1] ?? '').replace(/^5(\.00?)?$/, '5.00');
    if (MKDS_POSITIONS.includes(n) && (pitch === '5.00' || pitch === '5.08')) return { model: mkdsModel(n, pitch), rule: 'series' };
    return null;
  }

  // 2b. Pin headers and sockets, by the parameters stated. Before the accessory test: "Wire to Board" names a board.
  const strip = pinHeaderOf(part, description);
  if (strip) return 'model' in strip ? { model: strip.model, rule: 'pin-header' } : null;

  if (NOT_A_PACKAGED_PART.test(`${description} ${attr(part, /^(category|product category|product type)$/i)}`)) return null;
  const text = `${packageText}; ${description}`;

  // 3. Chip passives and LEDs, by family and size. A family with no chip size (an LED driver in a SOT-23-6) goes on.
  const family = CHIP_FAMILIES.find((f) => f.test.test(words) && !(f.not && f.not.test(words)));
  const size = family ? chipSize(text) : null;
  if (family && size) return { model: `${family.folder}.3dshapes/${family.prefix}_${size}_${CHIP[size]}Metric.step`, rule: `chip:${family.id}` };

  // 4. SOIC and DIP, by lead count and body width.
  const soic = text.match(/\b(\d{1,2})-SOIC\b|\bSOIC-?(\d{1,2})\b/i);
  if (soic) {
    if (/7\.5\d?\s*mm|0\.29\d"|\bwide\b|SOIC-?\d+W\b/i.test(text)) return null;
    const leads = SOIC[Number(soic[1] ?? soic[2])];
    return leads ? { model: `Package_SO.3dshapes/${leads}.step`, rule: 'package' } : null;
  }
  const dip = text.match(/\b(\d{1,2})-(?:P|C)?DIP\b|\b(?:P|C)?DIP-?(\d{1,2})\b/i);
  if (dip) {
    if (/15\.24\s*mm|0\.600"|\bwide\b/i.test(text)) return null;
    const n = Number(dip[1] ?? dip[2]);
    return DIP.includes(n) ? { model: `Package_DIP.3dshapes/DIP-${n}_W7.62mm.step`, rule: 'package' } : null;
  }

  // 5. Packages KiCad models once.
  for (const p of PACKAGES) if (p.pattern.test(text) && !(p.not && p.not.test(text))) return { model: p.model, rule: 'package' };
  return null;
}

/**
 * The imperial chip code a package text states, or null. "0603 (1608 Metric)" agrees with itself; a bare code is the
 * distributors' imperial; a metric code alone ("1608 Metric") is read back to its imperial name.
 */
function chipSize(text) {
  const paired = text.match(/\b(\d{4})\s*\((\d{4,5})\s*metric\)/i);
  if (paired) return CHIP[paired[1]] === paired[2] ? paired[1] : null;
  const metric = text.match(/\b(\d{4,5})\s*metric\b/i);
  if (metric) return Object.keys(CHIP).find((k) => CHIP[k] === metric[1]) ?? null;
  const bare = [...text.matchAll(/(?<![\d.])(\d{4})(?![\d.])/g)].map((m) => m[1]).filter((c) => c in CHIP);
  return bare.length === 1 || (bare.length > 1 && bare.every((c) => c === bare[0])) ? bare[0] : null;
}

/** Every model path a rule can answer: what the render script draws, and what a test holds to the pinned library. */
export const PART_MODEL_PATHS = Object.freeze([...new Set([
  ...SERIES.map((s) => s.model),
  ...MKDS_POSITIONS.flatMap((n) => [mkdsModel(n, '5.00'), mkdsModel(n, '5.08')]),
  ...CHIP_FAMILIES.flatMap((f) => Object.keys(CHIP).map((c) => `${f.folder}.3dshapes/${f.prefix}_${c}_${CHIP[c]}Metric.step`)),
  ...Object.values(SOIC).map((n) => `Package_SO.3dshapes/${n}.step`),
  ...DIP.map((n) => `Package_DIP.3dshapes/DIP-${n}_W7.62mm.step`),
  ...PACKAGES.map((p) => p.model),
  ...HEADER_MODELS,
])].sort());

/** Where a model's picture is, in the same account as the library: `assets/kicad-renders/<model path>.png`. */
export const PART_RENDERS_FOLDER = 'assets/kicad-renders';
export const partRenderPath = (model) => `${model.replace(/\.(step|stp)$/i, '')}.png`;
