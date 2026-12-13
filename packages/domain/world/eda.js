/**
 * Deliberately bounded circuit generator. Unknown intentions must not become plausible-looking boards.
 *
 * This module writes the board and its schematic the way KiCad 10 writes them (docs/formats.md "The LED-board generator"):
 * parts are KiCad's own library footprints and symbols, embedded unchanged (kicad-library.js) and instantiated (Resistor_SMD:
 * R_0805_2012Metric, LED_SMD:LED_0805_2012Metric, TestPoint:TestPoint_Pad_3.0x3.0mm, MountingHole:MountingHole_2.2mm_M2,
 * Device:R, Device:LED, Connector:TestPoint); each footprint sits at its own position with its pads relative to it; and the
 * outputs a fabricator or a pick-and-place machine reads (Gerber, Excellon, positions) are Y-up from the board's
 * lower-left corner, the auxiliary origin the board file declares.
 *
 * A test loads the generated files in KiCad's `kicad-cli` (tests/workbench/eda-kicad.test.mjs): DRC, ERC and the
 * schematic-parity check are clean, and its own plots agree with these. That validates the file format and the geometry.
 * It is never a fabrication-ready claim: the parts are unselected and the process is not commissioned.
 */
const kicadSubmodule = '../kicad-library/index.js';
const kicadLocal = './kicad-library.js';
const { KICAD_LIBRARY } = await import(kicadSubmodule).catch(() => import(kicadLocal));
import { parseSexpr, stringifySexpr, q, kid, kids } from './sexpr.js';
export function parseIntent(text) {
    const m = String(text).trim().match(/^(?:make|build|produce)\s+(\d+)\s+(?:(\d+(?:\.\d+)?)\s*v\s+)?led(?:\s+indicator)?\s+(?:boards?|pcbs?)\.?$/i);
    if (!m)
        throw Error('supported template: "make 10 5v led indicator boards". Arbitrary circuit synthesis is not implemented.');
    return { template: 'led-indicator', quantity: Number(m[1]), supplyV: m[2] ? Number(m[2]) : 5 };
}
const NETS = { 1: '+V', 2: 'LED_A', 3: 'GND' };
const num = v => Number(v);
const rnd = v => Math.round(v * 1e6) / 1e6;
const fmt = n => String(rnd(n));
const libPart = id => {
    const text = KICAD_LIBRARY.footprints[id];
    if (!text)
        throw Error(`no library footprint ${id}`);
    return parseSexpr(text);
};
/** A footprint's pads as the library draws them (local mm). */
function libPads(id) {
    return kids(libPart(id), 'pad').map(p => {
        const at = kid(p, 'at'), size = kid(p, 'size'), drill = kid(p, 'drill'), layers = kid(p, 'layers').slice(1).map(String), rr = kid(p, 'roundrect_rratio');
        return { n: String(p[1]), x: num(at[1]), y: num(at[2]), w: num(size[1]), h: num(size[2]), shape: String(p[3]), rratio: rr ? num(rr[1]) : 0, drill: drill ? num(drill[1]) : 0, np: String(p[2]) === 'np_thru_hole', paste: layers.includes('F.Paste') };
    });
}
export function designBoard(input) {
    if (input.template !== 'led-indicator')
        throw Error('unknown board template');
    if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 1000)
        throw Error('quantity must be 1–1000');
    if (typeof input.supplyV !== 'number' || !Number.isFinite(input.supplyV) || input.supplyV < 3 || input.supplyV > 12)
        throw Error('supply must be 3–12 V');
    const required = (input.supplyV - 2) / .005, e24 = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91], values = [];
    for (let decade = 0; decade < 5; decade++)
        for (const x of e24)
            values.push(x * 10 ** decade);
    const resistorOhms = values.find(x => x >= required);
    // Footprints: reference, library footprint, position on the board (mm, board-file coordinates: Y down), rotation
    // (degrees, counterclockwise on the screen), value, and the net each pad sits on (D1's pad 1 is the cathode).
    const footprints = [
        { ref: 'TP1', symbol: 'Connector:TestPoint', library: 'TestPoint:TestPoint_Pad_3.0x3.0mm', x: 5, y: 8, rotation: 0, value: 'TP_+V', nets: { 1: 1 } },
        { ref: 'TP2', symbol: 'Connector:TestPoint', library: 'TestPoint:TestPoint_Pad_3.0x3.0mm', x: 5, y: 16, rotation: 0, value: 'TP_GND', nets: { 1: 3 } },
        { ref: 'R1', symbol: 'Device:R', library: 'Resistor_SMD:R_0805_2012Metric', x: 16, y: 8, rotation: 0, value: String(resistorOhms), nets: { 1: 1, 2: 2 } },
        { ref: 'D1', symbol: 'Device:LED', library: 'LED_SMD:LED_0805_2012Metric', x: 28, y: 8, rotation: 180, value: 'LED_RED', nets: { 1: 3, 2: 2 } },
        { ref: 'H1', library: 'MountingHole:MountingHole_2.2mm_M2', x: 3, y: 3, rotation: 0, value: 'MountingHole', nets: {}, boardOnly: true },
        { ref: 'H2', library: 'MountingHole:MountingHole_2.2mm_M2', x: 37, y: 21, rotation: 0, value: 'MountingHole', nets: {}, boardOnly: true }
    ];
    const pads = footprints.flatMap(f => libPads(f.library).map(p => ({ ref: f.ref, pin: p.n, ...absolute(f, p), w: p.w, h: p.h, shape: p.shape, rratio: p.rratio, drill: p.drill, np: p.np, paste: p.paste, net: f.nets[p.n] ?? 0 })));
    const at = (ref, pin) => { const p = pads.find(x => x.ref === ref && x.pin === String(pin)); return [p.x, p.y]; };
    const tracks = [{ from: at('TP1', 1), to: at('R1', 1), net: 1 }, { from: at('R1', 2), to: at('D1', 2), net: 2 }, { from: at('D1', 1), to: [33, 8], net: 3 }, { from: [33, 8], to: [33, 16], net: 3 }, { from: [33, 16], to: at('TP2', 1), net: 3 }];
    const inPositions = f => !String(kid(libPart(f.library), 'attr')).includes('exclude_from_pos_files') && !f.boardOnly;
    return { ...input, name: 'indicator', widthMm: 40, heightMm: 24, thicknessMm: 1.6, resistorOhms, ledForwardV: 2, estimatedCurrentMa: (input.supplyV - 2) / resistorOhms * 1000, footprints, pads, tracks, holes: footprints.filter(f => f.boardOnly).map(f => [f.x, f.y]), traceWidthMm: .65, maskExpansionMm: .1, components: footprints.filter(f => !String(kid(libPart(f.library), 'attr')).includes('exclude_from_pos_files')).map(f => ({ ref: f.ref, value: f.ref === 'R1' ? `${resistorOhms} ohm` : 'red LED; assumed Vf 2.0V', footprint: f.library.split(':')[1], library: f.library, x: f.x, y: f.y, rotation: f.rotation })), limits: ['land patterns are the KiCad library 0805 patterns: verify against the selected manufacturer parts', 'LED Vf is an assumption; no component MPN has been released', 'KiCad DRC, ERC and schematic parity pass on these files; that is not a fabrication check: the board still needs engineering review and a first article'] };
}
/** A pad's centre on the board: the footprint's rotation (counterclockwise on a Y-down screen) applied to its local offset. */
function absolute(f, pad) {
    const a = f.rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    return { x: rnd(f.x + pad.x * c + pad.y * s), y: rnd(f.y - pad.x * s + pad.y * c) };
}
/** Deterministic version-4-shaped ids: the same design always writes the same file. */
function uuid(...parts) {
    const text = parts.join('/'), out = [];
    for (let k = 0; k < 4; k++) {
        let h = 2166136261 ^ Math.imul(k + 1, 16777619);
        for (let i = 0; i < text.length; i++)
            h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
        out.push(h.toString(16).padStart(8, '0'));
    }
    const s = out.join('');
    return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-a${s.slice(17, 20)}-${s.slice(20, 32)}`;
}
/** A library footprint's pads and body (the box its F.Fab drawing spans), in the footprint's own coordinates: what a placement machine needs of its package. */
export function footprintGeometry(id) {
    const lib = libPart(id), xs = [], ys = [];
    for (const g of lib.filter(x => Array.isArray(x) && ['fp_line', 'fp_rect'].includes(x[0]) && String(kid(x, 'layer')[1]) === 'F.Fab'))
        for (const k of ['start', 'end']) {
            xs.push(num(kid(g, k)[1]));
            ys.push(num(kid(g, k)[2]));
        }
    return { name: String(lib[1]), pads: libPads(id), body: xs.length ? { width: rnd(Math.max(...xs) - Math.min(...xs)), height: rnd(Math.max(...ys) - Math.min(...ys)) } : null };
}
const AUX = d => [0, d.heightMm];
/** Board-file coordinates → the fabrication outputs' (Y up from the lower-left corner: the board's auxiliary origin). */
const fab = (d, x, y) => [rnd(x - AUX(d)[0]), rnd(AUX(d)[1] - y)];
const g = n => rnd(n).toFixed(6);
const gx = (d, x, y) => { const [fx, fy] = fab(d, x, y); return `X${Math.round(fx * 1e6)}Y${Math.round(fy * 1e6)}`; };
/** The pad's aperture on a layer (a rectangle grown by the mask expansion is a rounded rectangle, as KiCad plots it). */
function aperture(pad, grow) {
    const w = pad.w + 2 * grow, h = pad.h + 2 * grow;
    if (pad.shape === 'circle')
        return { key: `C,${g(w)}`, def: `C,${g(w)}` };
    if (pad.shape === 'rect' && !grow)
        return { key: `R,${g(w)}X${g(h)}`, def: `R,${g(w)}X${g(h)}` };
    const r0 = pad.shape === 'rect' ? 0 : pad.rratio * Math.min(pad.w, pad.h), r = r0 + grow, hx = pad.w / 2 - r0, hy = pad.h / 2 - r0;
    const corners = [[-hx, -hy], [hx, -hy], [hx, hy], [-hx, hy]].map(([x, y]) => `${g(x)}X${g(y)}`).join('X');
    return { key: `RoundRect,${g(r)}X${corners}`, def: `RoundRect,${g(r)}X${corners}X0`, macro: true };
}
// KiCad's rounded-rectangle aperture macro, as it writes it (a polygon body, four corner circles, four edge strips).
const ROUNDRECT = '%AMRoundRect*\n0 Rectangle with rounded corners*\n0 $1 Rounding radius*\n0 $2 $3 $4 $5 $6 $7 $8 $9 X,Y pos of 4 corners*\n0 Add a 4 corners polygon primitive as box body*\n4,1,4,$2,$3,$4,$5,$6,$7,$8,$9,$2,$3,0*\n0 Add four circle primitives for the rounded corners*\n1,1,$1+$1,$2,$3*\n1,1,$1+$1,$4,$5*\n1,1,$1+$1,$6,$7*\n1,1,$1+$1,$8,$9*\n0 Add four rect primitives between the rounded corners*\n20,1,$1+$1,$2,$3,$4,$5,0*\n20,1,$1+$1,$4,$5,$6,$7,0*\n20,1,$1+$1,$6,$7,$8,$9,0*\n20,1,$1+$1,$8,$9,$2,$3,0*%';
/** One plotted layer: KiCad-style X2 file, aperture and object attributes, apertures numbered from D10, mm with 6 decimals. */
function gerber(d, layer) {
    const grow = layer === 'mask' ? d.maskExpansionMm : 0, function_ = { copper: 'Copper,L1,Top', mask: 'Soldermask,Top', paste: 'Paste,Top', outline: 'Profile,NP' }[layer];
    const apertures = new Map(), body = [];
    let selected = null;
    const select = (key, fn) => {
        const id = `${fn}|${key.key}`;
        if (!apertures.has(id))
            apertures.set(id, { ...key, fn, code: 10 + apertures.size });
        const a = apertures.get(id);
        if (a.code !== selected) {
            body.push(`D${a.code}*`);
            selected = a.code;
        }
    };
    if (layer === 'copper') {
        for (const t of d.tracks) {
            select({ key: `C,${g(d.traceWidthMm)}`, def: `C,${g(d.traceWidthMm)}` }, 'Conductor');
            body.push(`%TO.N,${NETS[t.net]}*%`, `${gx(d, t.from[0], t.from[1])}D02*`, `${gx(d, t.to[0], t.to[1])}D01*`, '%TD*%');
        }
    }
    if (['copper', 'mask', 'paste'].includes(layer))
        for (const pad of d.pads) {
            // A non-plated hole has no copper or paste; the mask is open over it.
            if ((pad.np && layer !== 'mask') || (layer === 'paste' && !pad.paste))
                continue;
            select(aperture(pad, grow), layer === 'copper' ? 'SMDPad,CuDef' : null);
            if (layer === 'copper') {
                body.push(`%TO.P,${pad.ref},${pad.pin}*%`);
                if (pad.net)
                    body.push(`%TO.N,${NETS[pad.net]}*%`);
            }
            else
                body.push(`%TO.C,${pad.ref}*%`);
            body.push(`${gx(d, pad.x, pad.y)}D03*`, '%TD*%');
        }
    if (layer === 'outline') {
        select({ key: 'C,0.100000', def: 'C,0.100000' }, 'Profile');
        const c = [[0, 0], [d.widthMm, 0], [d.widthMm, d.heightMm], [0, d.heightMm], [0, 0]];
        body.push(`${gx(d, ...c[0])}D02*`);
        for (const p of c.slice(1))
            body.push(`${gx(d, ...p)}D01*`);
    }
    const list = [...apertures.values()], defs = list.map(a => a.fn ? `%TA.AperFunction,${a.fn}*%\n%ADD${a.code}${a.def}*%\n%TD*%` : `%ADD${a.code}${a.def}*%`);
    return `G04 commandagi LED indicator; ${layer}; draft, KiCad-checked, not fabrication-approved*\n%TF.GenerationSoftware,commandagi,LED indicator generator*%\n%TF.SameCoordinates,Original*%\n%TF.FileFunction,${function_}*%\n${layer === 'outline' ? '' : `%TF.FilePolarity,${layer === 'mask' ? 'Negative' : 'Positive'}*%\n`}%FSLAX46Y46*%\nG04 Gerber Fmt 4.6, Leading zero omitted, Abs format (unit mm)*\n%MOMM*%\n%LPD*%\nG01*\nG04 APERTURE LIST*\n${list.some(a => a.macro) ? `G04 Aperture macros list*\n${ROUNDRECT}\nG04 Aperture macros list end*\n` : ''}${defs.join('\n')}\nG04 APERTURE END LIST*\n${body.join('\n')}\nM02*\n`;
}
/** A library footprint made an instance on the board: placed, named, its pads on nets, every item with an id. */
function instantiate(d, f) {
    const u = (...k) => uuid(d.name, f.ref, ...k), lib = libPart(f.library), rot = f.rotation, out = ['footprint', q(f.library)];
    const turn = (a) => { const angle = (a === undefined ? 0 : num(a)) + rot; return angle ? [String(angle)] : []; };
    const withId = (n, id) => { const i = n.findIndex(c => Array.isArray(c) && c[0] === 'effects'); return i < 0 ? [...n, ['uuid', q(id)]] : [...n.slice(0, i), ['uuid', q(id)], ...n.slice(i)]; };
    let graphics = 0;
    for (const c of lib.slice(2)) {
        const tag = c[0];
        if (['version', 'generator', 'generator_version'].includes(tag))
            continue;
        if (tag === 'layer') {
            out.push(c, ['uuid', q(u('fp'))], ['at', fmt(f.x), fmt(f.y), ...turn(0).slice(0, 1).filter(() => rot)]);
            continue;
        }
        if (tag === 'property') {
            const name = String(c[1]);
            let p = c.map(x => x);
            const a = kid(p, 'at');
            p = p.map(x => x === a ? ['at', a[1], a[2], ...(turn(a[3]).length ? turn(a[3]) : rot ? [] : [a[3] ?? '0'])] : x);
            if (name === 'Reference')
                p[2] = q(f.ref);
            if (name === 'Value')
                p[2] = q(f.value);
            if (name === 'Description' && f.symbol)
                p[2] = symbolDescription(f.symbol);
            if (f.boardOnly && ['Reference', 'Value'].includes(name)) {
                const layerAt = p.findIndex(x => Array.isArray(x) && x[0] === 'layer');
                p.splice(layerAt + 1, 0, ['hide', 'yes']);
            }
            out.push(withId(p, u('property', name)));
            if (name === 'Value' && f.symbol) {
                // The symbol's own fields, so that the schematic-parity check finds that the pair agree.
                for (const [key, text] of [['Datasheet', q('')], ['Description', symbolDescription(f.symbol)]].filter(([key]) => !kids(lib, 'property').some(x => String(x[1]) === key)))
                    out.push(['property', q(key), text, ['at', '0', '0', String(rot)], ['layer', q('F.Fab')], ['hide', 'yes'], ['uuid', q(u('property', key))], ['effects', ['font', ['size', '1.27', '1.27']]]]);
            }
            continue;
        }
        if (tag === 'attr') {
            if (!f.boardOnly)
                out.push(['path', q(`/${uuid(d.name, 'sheet')}/${uuid(d.name, 'symbol', f.ref)}`)]);
            out.push(f.boardOnly ? [...c, 'board_only'] : c);
            continue;
        }
        if (tag === 'pad') {
            const pin = String(c[1]), net = f.nets[pin] ?? 0, p = c.map(x => Array.isArray(x) && x[0] === 'at' ? ['at', x[1], x[2], ...(turn(x[3]).length ? turn(x[3]) : [])] : x);
            if (net)
                p.push(['net', q(NETS[net])]);
            p.push(['uuid', q(u('pad', pin))]);
            out.push(p);
            continue;
        }
        if (['fp_line', 'fp_rect', 'fp_circle', 'fp_arc', 'fp_poly', 'fp_curve'].includes(tag)) {
            out.push([...c, ['uuid', q(u('g', graphics++))]]);
            continue;
        }
        if (tag === 'fp_text') {
            out.push(withId(c.map(x => Array.isArray(x) && x[0] === 'at' ? ['at', x[1], x[2], ...turn(x[3])] : x), u('g', graphics++)));
            continue;
        }
        out.push(c);
    }
    return out;
}
const LAYERS = ['layers', ...[[0, 'F.Cu', 'signal'], [2, 'B.Cu', 'signal'], [9, 'F.Adhes', 'user', 'F.Adhesive'], [11, 'B.Adhes', 'user', 'B.Adhesive'], [13, 'F.Paste', 'user'], [15, 'B.Paste', 'user'], [5, 'F.SilkS', 'user', 'F.Silkscreen'], [7, 'B.SilkS', 'user', 'B.Silkscreen'], [1, 'F.Mask', 'user'], [3, 'B.Mask', 'user'], [17, 'Dwgs.User', 'user', 'User.Drawings'], [19, 'Cmts.User', 'user', 'User.Comments'], [25, 'Edge.Cuts', 'user'], [27, 'Margin', 'user'], [31, 'F.CrtYd', 'user', 'F.Courtyard'], [29, 'B.CrtYd', 'user', 'B.Courtyard'], [35, 'F.Fab', 'user'], [33, 'B.Fab', 'user']].map(([n, name, type, user]) => [String(n), q(name), type, ...(user ? [q(user)] : [])])];
const yes = v => v ? 'yes' : 'no';
function setup(d) {
    return ['setup', ['pad_to_mask_clearance', String(d.maskExpansionMm)], ['allow_soldermask_bridges_in_footprints', 'no'], ['tenting', ['front', 'yes'], ['back', 'yes']], ['covering', ['front', 'no'], ['back', 'no']], ['plugging', ['front', 'no'], ['back', 'no']], ['capping', 'no'], ['filling', 'no'], ['aux_axis_origin', ...AUX(d).map(fmt)],
        ['pcbplotparams', ['layerselection', '0x00000000_00000000_55555555_5755f5ff'], ['plot_on_all_layers_selection', '0x00000000_00000000_00000000_00000000'], ['disableapertmacros', 'no'], ['usegerberextensions', 'no'], ['usegerberattributes', 'yes'], ['usegerberadvancedattributes', 'yes'], ['creategerberjobfile', 'yes'], ['dashed_line_dash_ratio', '12'], ['dashed_line_gap_ratio', '3'], ['svgprecision', '4'], ['plotframeref', 'no'], ['mode', '1'], ['useauxorigin', yes(true)], ['pdf_front_fp_property_popups', 'yes'], ['pdf_back_fp_property_popups', 'yes'], ['pdf_metadata', 'yes'], ['pdf_single_document', 'no'], ['dxfpolygonmode', 'yes'], ['dxfimperialunits', 'yes'], ['dxfusepcbnewfont', 'yes'], ['psnegative', 'no'], ['psa4output', 'no'], ['plot_black_and_white', 'yes'], ['sketchpadsonfab', 'no'], ['plotpadnumbers', 'no'], ['hidednponfab', 'no'], ['sketchdnponfab', 'yes'], ['crossoutdnponfab', 'yes'], ['subtractmaskfromsilk', 'no'], ['outputformat', '1'], ['mirror', 'no'], ['drillshape', '0'], ['scaleselection', '1'], ['outputdirectory', q('')]]];
}
function kicad(d) {
    const board = ['kicad_pcb', ['version', '20260206'], ['generator', q('commandagi')], ['generator_version', q('1')], ['general', ['thickness', String(d.thicknessMm)], ['legacy_teardrops', 'no']], ['paper', q('A4')], LAYERS, setup(d)];
    for (const f of d.footprints)
        board.push(instantiate(d, f));
    d.tracks.forEach((t, i) => board.push(['segment', ['start', fmt(t.from[0]), fmt(t.from[1])], ['end', fmt(t.to[0]), fmt(t.to[1])], ['width', String(d.traceWidthMm)], ['layer', q('F.Cu')], ['net', q(NETS[t.net])], ['uuid', q(uuid(d.name, 'track', i))]]));
    const c = [[0, 0], [d.widthMm, 0], [d.widthMm, d.heightMm], [0, d.heightMm], [0, 0]];
    for (let i = 0; i < 4; i++)
        board.push(['gr_line', ['start', ...c[i].map(String)], ['end', ...c[i + 1].map(String)], ['stroke', ['width', '0.1'], ['type', 'default']], ['layer', q('Edge.Cuts')], ['uuid', q(uuid(d.name, 'edge', i))]]);
    board.push(['embedded_fonts', 'no']);
    return stringifySexpr(board) + '\n';
}
/** The schematic: the same three nets drawn with KiCad's own symbols; every pin ends on the 1.27 mm grid at a wire and a global label. */
const font = ['effects', ['font', ['size', '1.27', '1.27']]];
const symbolDescription = id => q(kids(symbolNode(id), 'property').find(x => String(x[1]) === 'Description')[2]);
const symbolNode = id => { const s = parseSexpr(KICAD_LIBRARY.symbols[id]); s[1] = q(id); return s; };
function symbolPins(sym) {
    return sym.flatMap(sub => Array.isArray(sub) && sub[0] === 'symbol' ? kids(sub, 'pin') : []).map(p => { const at = kid(p, 'at'); return { number: String(kid(p, 'number')[1]), x: num(at[1]), y: num(at[2]), angle: num(at[3]) }; });
}
function kicadSch(d) {
    const sheet = uuid(d.name, 'sheet'), u = (...k) => uuid(d.name, 'sch', ...k);
    const placed = [['TP1', 'Connector:TestPoint', 25.4, 50.8, 0], ['R1', 'Device:R', 63.5, 50.8, 0], ['D1', 'Device:LED', 101.6, 50.8, 180], ['TP2', 'Connector:TestPoint', 25.4, 88.9, 0]];
    const wires = [], labels = [], symbols = [], STUB = 5.08;
    const turn = (x, y, deg) => { const a = deg * Math.PI / 180; return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]; };
    for (const [ref, id, x, y, rot] of placed) {
        const lib = symbolNode(id), f = d.footprints.find(z => z.ref === ref), inBom = !ref.startsWith('TP');
        const props = kids(lib, 'property').map(p => {
            const name = String(p[1]);
            const at = kid(p, 'at'), [ox, oy] = turn(num(at[1]), num(at[2]), rot), hidden = kid(p, 'hide') !== undefined;
            const value = name === 'Reference' ? ref : name === 'Value' ? f.value : name === 'Footprint' ? f.library : String(p[2]);
            return ['property', q(name), q(value), ['at', fmt(x + ox), fmt(y - oy), '0'], ...(hidden ? [['hide', 'yes']] : []), ['show_name', 'no'], ['do_not_autoplace', 'no'], name === 'Reference' || name === 'Value' ? ['effects', ['font', ['size', '1.27', '1.27']], ['justify', 'left']] : font];
        }).filter(p => ['Reference', 'Value', 'Footprint', 'Datasheet', 'Description'].includes(String(p[1])));
        for (const pin of symbolPins(lib)) {
            const [px, py] = turn(pin.x, pin.y, rot), end = [rnd(x + px), rnd(y - py)];
            // The wire leaves the pin's end away from the symbol body: opposite the direction in which the pin is drawn.
            const [dx, dy] = turn(-Math.cos(pin.angle * Math.PI / 180), -Math.sin(pin.angle * Math.PI / 180), rot), sx = Math.round(dx), sy = -Math.round(dy), far = [rnd(end[0] + sx * STUB), rnd(end[1] + sy * STUB)];
            wires.push(['wire', ['pts', ['xy', fmt(end[0]), fmt(end[1])], ['xy', fmt(far[0]), fmt(far[1])]], ['stroke', ['width', '0'], ['type', 'default']], ['uuid', q(u('wire', ref, pin.number))]]);
            const angle = sx > 0 ? 0 : sx < 0 ? 180 : sy < 0 ? 90 : 270;
            labels.push(['global_label', q(NETS[f.nets[pin.number]]), ['shape', 'passive'], ['at', fmt(far[0]), fmt(far[1]), String(angle)], ['effects', ['font', ['size', '1.27', '1.27']], ['justify', angle === 180 || angle === 270 ? 'right' : 'left']], ['uuid', q(u('label', ref, pin.number))], ['property', q('Intersheet References'), q('${INTERSHEET_REFS}'), ['at', '0', '0', '0'], ['effects', ['font', ['size', '1.27', '1.27']], ['hide', 'yes']]]]);
        }
        symbols.push(['symbol', ['lib_id', q(id)], ['at', fmt(x), fmt(y), String(rot)], ['unit', '1'], ['body_style', '1'], ['exclude_from_sim', 'no'], ['in_bom', yes(inBom)], ['on_board', 'yes'], ['in_pos_files', yes(inBom)], ['dnp', 'no'], ['uuid', q(uuid(d.name, 'symbol', ref))], ...props, ...symbolPins(lib).map(p => ['pin', q(p.number), ['uuid', q(u('pin', ref, p.number))]]), ['instances', ['project', q(d.name), ['path', q(`/${sheet}`), ['reference', q(ref)], ['unit', '1']]]]]);
    }
    const sch = ['kicad_sch', ['version', '20260306'], ['generator', q('commandagi')], ['generator_version', q('1')], ['uuid', q(sheet)], ['paper', q('A4')], ['lib_symbols', ...['Device:R', 'Device:LED', 'Connector:TestPoint'].map(symbolNode)], ...wires, ...labels, ...symbols, ['sheet_instances', ['path', q('/'), ['page', q('1')]]], ['embedded_fonts', 'no']];
    return stringifySexpr(sch) + '\n';
}
/** Excellon: non-plated holes, metric, decimal, absolute, Y up from the board's lower-left corner. */
function excellon(d) {
    const dia = [...new Set(d.pads.filter(p => p.drill).map(p => p.drill))].sort((a, b) => a - b);
    let s = `M48\n; DRILL file commandagi LED indicator\n; FORMAT={-:-/ absolute / metric / decimal}\n; #@! TF.GenerationSoftware,commandagi,LED indicator generator\n; #@! TF.FileFunction,NonPlated,1,2,NPTH\nFMAT,2\nMETRIC\n`;
    dia.forEach((v, i) => { s += `; #@! TA.AperFunction,NonPlated,NPTH,ComponentDrill\nT${i + 1}C${v.toFixed(3)}\n`; });
    s += '%\nG90\nG05\n';
    dia.forEach((v, i) => { s += `T${i + 1}\n` + d.pads.filter(p => p.drill === v).map(p => { const [x, y] = fab(d, p.x, p.y); return `X${x.toFixed(3)}Y${y.toFixed(3)}`; }).join('\n') + '\n'; });
    return s + 'M30\n';
}
export function generateBoardFiles(d) {
    const files = {};
    files['indicator.kicad_pcb'] = kicad(d);
    files['indicator.kicad_sch'] = kicadSch(d);
    files['top-copper.gbr'] = gerber(d, 'copper');
    files['top-mask.gbr'] = gerber(d, 'mask');
    files['top-paste.gbr'] = gerber(d, 'paste');
    files['outline.gbr'] = gerber(d, 'outline');
    files['holes.drl'] = excellon(d);
    files['bom.csv'] = `reference,quantity_per_board,value,package,manufacturer_part_number,status\nR1,1,${d.resistorOhms} ohm,0805,,selection-required\nD1,1,red LED Vf assumed 2V,0805,,selection-required\n`;
    // Placement: Y up from the lower-left corner (the board's auxiliary origin), the convention KiCad's own position file
    // uses with that origin and the one OpenPnP's board files use.
    files['positions.csv'] = 'Designator,Mid X,Mid Y,Layer,Rotation\n' + d.components.map(c => { const [x, y] = fab(d, c.x, c.y); return `${c.ref},${fmt(x)}mm,${fmt(y)}mm,Top,${c.rotation}`; }).join('\n') + '\n';
    files['schematic.svg'] = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 300"><rect width="800" height="300" fill="#f3f3e9"/><g stroke="#1a4230" stroke-width="3" fill="none"><path d="M100 150H270M370 150H490M535 150H680V230H100"/><rect x="270" y="135" width="100" height="30"/><path d="M490 125L530 150L490 175ZM535 125V175M518 114L540 92M532 124L554 102"/><circle cx="100" cy="150" r="7"/><circle cx="100" cy="230" r="7"/></g><g font-family="monospace" fill="#1a4230" font-size="18"><text x="80" y="110">+${d.supplyV}V</text><text x="265" y="112">R1 ${d.resistorOhms}Ω</text><text x="485" y="207">D1 red</text><text x="76" y="267">GND</text><text x="28" y="35">indicator / reference circuit / verify selected components</text></g></svg>`;
    files['test-plan.json'] = JSON.stringify({ design: 'indicator', supplyV: d.supplyV, currentLimitMa: 15, expectedCurrentMa: d.estimatedCurrentMa, checks: ['visual polarity', 'unpowered rail-short check', 'current-limited power test', 'LED optical response'], evidenceRequired: true, results: null }, null, 2);
    files['manifest.json'] = JSON.stringify({ ...d, release: 'draft-unverified', manufacturingRoute: 'external-fab-or-commissioned-local-process', physicalOutput: null, notice: 'Generated design files, NOT accepted physical boards. They load in KiCad 10 and pass its DRC, ERC and schematic parity; selected component footprints, a fabrication review and process qualification are still required.' }, null, 2);
    return files;
}
