/**
 * HOW A MODULAR BODY LOOKS (docs/mech-engineer.md § the body's style): the shells a body may take, their radii, the
 * filament colours and the face, as the body step's model chooses them for the request (./body-agent.mjs). Pure: no
 * file, no network, so the job's edge (a Worker in the Workflow) and the host step (./mechanical.mjs) read one copy.
 *
 * Why (owner, 2026-11-13): HeyFabLab's customers care about "cute, works". The modules, their mounts, the cables and
 * the printer bound what a body may be; inside those bounds the model chooses its form, and `lookOf` holds each choice
 * to the bounds: a value out of range is moved to the nearest one that prints, and the move is reported (`adjusted`).
 * Nothing here chooses for the request: with no choice the body is the plain soft box.
 */

/**
 * The shells. Each is the box and its lid of the one print plan (box opening up, lid plate down, no support), in
 * another plan form: what the model chooses from, with what each suits.
 */
export const SHELLS = {
    'soft-box': 'a box with generous rounded corners in plan and softened edges: the calm default, suits a display or many modules',
    pebble: 'a stadium plan (the short ends fully round), a thick cap of a lid: soft and friendly, suits a small gadget, a pet-like character',
    puck: 'a round plan (a cylinder): suits a light ring, a near-square layout, a lamp or a dial; takes more room than a box',
};

/**
 * Filament colours (PLA, the matte basics most printers stock), by name: the model chooses from these, so a colour is
 * one a print shop can buy. Hex is the filament's look under daylight, for the pictures and the record's material.
 */
export const PALETTE = {
    'cloud white': '#f1eee7', oat: '#e6d8bd', butter: '#f3d266', peach: '#f2a985', coral: '#e9715c', tomato: '#d9472f',
    blush: '#efb5bf', lilac: '#b8a6da', sky: '#8cc3e6', ocean: '#2f78b7', mint: '#9ed7c2', sage: '#a7c39d',
    forest: '#2e6a4e', mustard: '#d4a22c', terracotta: '#c0643f', charcoal: '#3a3a3d', ink: '#1e2330', 'warm grey': '#9d968c',
};

/** The studio's print rules for a look (FDM, 0.4 mm nozzle, 0.2 mm layers), named so the brief and the checks agree. */
export const RULES = {
    /** A rounding on a face printed on the bed (the box's floor edge, the lid's visible top edge): its first layers overhang, so it stays small. */
    bedEdgeMaxMm: 2,
    /** The box's wall with a face pressed into it: a 1.2 mm pocket leaves 1.6 mm of wall. */
    faceWallMm: 2.8,
    /** An eye pocket's depth and an eye insert's: the insert stands 0.4 mm proud of the face. */
    pocketMm: 1.2, insertMm: 1.6, pressFitMm: 0.15,
    /** The lid's skin over a light ring: three 0.2 mm layers, thin enough for an LED to glow through a light PLA. */
    diffuserMm: 0.6,
    /** How far a body may grow past the size its modules need, per side and in volume: room for proportion, not waste. */
    growMax: 1.35, volumeMax: 3,
    /** A desk object's height against its short side: the default, and the most it may be. */
    heightShare: 0.5, tallMax: 0.8,
    /** How far the footprint grows on its own so the modules clear a round corner, before the corner is made smaller. */
    cornerGrow: 1.12,
    /** The lid's plate: thin prints flat and fast; a thick cap reads as a product. */
    lidMm: [2, 6],
};

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const r1 = x => Math.round(x * 10) / 10;
const num = (v, d) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const colourOf = (name, d) => {
    const k = String(name ?? '').toLowerCase().trim();
    return PALETTE[k] ? k : d;
};

/**
 * A body's look, every value within the rules: `choice` is the model's (any of its fields may be absent), `need` the
 * modules' room (`inner` mm, `wall`, the printer's `bed`, `displays` and `board` from the layout). → { look, adjusted }:
 * `look` is what the parts are drawn from; `adjusted` names each choice moved to the rules, with why.
 */
export function lookOf(choice, need) {
    const c = choice ?? {};
    const adjusted = [];
    const note = (what, from, to, why) => adjusted.push(`${what} ${from} → ${to}: ${why}`);
    const shell = SHELLS[c.shell] ? c.shell : 'soft-box';
    if (c.shell && !SHELLS[c.shell])
        note('shell', c.shell, shell, `not one of ${Object.keys(SHELLS).join(', ')}`);
    const face = ['eyes', 'eyes-cheeks'].includes(c.face?.kind) ? c.face.kind : 'none';
    const wall = face === 'none' ? need.wall : Math.max(need.wall, RULES.faceWallMm);
    const clearance = need.clearance ?? 0.4;
    // The least outer size the modules need, in this shell.
    const minW = need.inner.wMm + 2 * (wall + clearance), minD = need.inner.dMm + 2 * (wall + clearance);
    const minH = need.inner.hMm + clearance + wall;
    const bed = need.bed ?? { wMm: 220, dMm: 220, hMm: 250 };
    let minOuter;
    if (shell === 'puck') {
        const dia = r1(Math.hypot(need.inner.wMm, need.inner.dMm) + 2 * (wall + clearance));
        minOuter = { wMm: dia, dMm: dia };
    }
    else
        minOuter = { wMm: r1(minW), dMm: r1(minD) };
    const grow = (what, asked, least, cap) => {
        const hi = Math.min(least * RULES.growMax, cap);
        const v = asked == null ? least : clamp(asked, least, Math.max(least, hi));
        if (asked != null && Math.abs(v - asked) > 0.05)
            note(what, r1(asked), r1(v), asked < least ? 'the modules need at least this' : `at most ${RULES.growMax} x what the modules need, within the bed`);
        return r1(v);
    };
    let wMm = grow('width', c.widthMm, minOuter.wMm, bed.wMm);
    let dMm = shell === 'puck' ? wMm : grow('depth', c.depthMm, minOuter.dMm, bed.dMm);
    const lidT = r1(clamp(num(c.lidThicknessMm, 3), ...RULES.lidMm));
    if (c.lidThicknessMm != null && lidT !== r1(c.lidThicknessMm))
        note('lid thickness', c.lidThicknessMm, lidT, `${RULES.lidMm[0]} to ${RULES.lidMm[1]} mm`);
    // The height: a desk object reads well at about RULES.heightShare of its short side, so a flat layout grows up
    // (the modules need little height); at most RULES.tallMax of the short side, or the room the modules need.
    const short = Math.min(wMm, dMm);
    const hCap = r1(Math.min(Math.max(minH * RULES.growMax, short * RULES.tallMax), bed.hMm - 1));
    let hMm = r1(clamp(num(c.heightMm, short * RULES.heightShare), minH, Math.max(minH, hCap)));
    if (c.heightMm != null && Math.abs(hMm - c.heightMm) > 0.05)
        note('height', r1(c.heightMm), hMm, c.heightMm < minH ? 'the modules need at least this' : `at most ${RULES.tallMax} x the short side (or ${RULES.growMax} x what the modules need), within the bed`);
    const least = minOuter.wMm * minOuter.dMm * minH;
    if (wMm * dMm * hMm > least * RULES.volumeMax) {
        const h = r1(Math.max(minH, (least * RULES.volumeMax) / (wMm * dMm)));
        note('height', hMm, h, `the body at most ${RULES.volumeMax} x the volume its modules need`);
        hMm = h;
    }
    const plan = Math.min(wMm, dMm);
    const cornerDefault = shell === 'pebble' ? plan * 0.49 : clamp(plan * 0.2, 6, 20);
    let corner = shell === 'puck' ? plan / 2 : r1(clamp(num(c.cornerRadiusMm, cornerDefault), wall + 1, plan * 0.49));
    if (shell !== 'puck' && c.cornerRadiusMm != null && Math.abs(corner - c.cornerRadiusMm) > 0.05)
        note('corner radius', c.cornerRadiusMm, corner, `between ${r1(wall + 1)} (the wall and a little) and ${r1(plan * 0.49)} (half the short side)`);
    // The modules sit in a rectangle: a corner may not cut into it (the plan's corner leaves the inner box's corner).
    if (shell !== 'puck') {
        // The modules' rectangle's corner, against the cavity's corner arc (its centre at the plan corner's, its radius
        // the corner less the wall), with the clearance kept.
        const room = () => {
            const px = need.inner.wMm / 2 - (wMm / 2 - corner), py = need.inner.dMm / 2 - (dMm / 2 - corner);
            return px <= 0 || py <= 0 || Math.hypot(px, py) <= corner - wall - clearance;
        };
        if (!room()) {
            // Grow the footprint a little (at most RULES.cornerGrow) until the modules' rectangle clears the corner; past
            // that the corner is made smaller: a body much larger than its modules for a rounder corner is waste.
            let grew = false;
            for (let k = 0; k < 40 && !room(); k++) {
                const w2 = r1(wMm + 1), d2 = r1(dMm + 1);
                if (w2 > Math.min(Math.max(minOuter.wMm * RULES.cornerGrow, wMm), bed.wMm) || d2 > Math.min(Math.max(minOuter.dMm * RULES.cornerGrow, dMm), bed.dMm))
                    break;
                wMm = w2;
                dMm = d2;
                grew = true;
            }
            while (!room() && corner > wall + 1)
                corner = r1(corner - 0.5);
            if (grew)
                note('footprint', `${r1(minOuter.wMm)} x ${r1(minOuter.dMm)}`, `${wMm} x ${dMm}`, `the modules' rectangle clears the ${corner} mm corners`);
        }
    }
    const bedEdge = r1(clamp(num(c.bottomEdgeMm, 1.2), 0, RULES.bedEdgeMaxMm));
    const lidEdge = r1(clamp(num(c.lidEdgeMm, 1.6), 0, Math.min(RULES.bedEdgeMaxMm, lidT - 0.6)));
    for (const [k, v] of [['bottomEdgeMm', bedEdge], ['lidEdgeMm', lidEdge]])
        if (c[k] != null && Math.abs(c[k] - v) > 0.05)
            note(k === 'lidEdgeMm' ? 'lid edge rounding' : 'bottom edge rounding', c[k], v, `a rounding on a face printed on the bed is at most ${RULES.bedEdgeMaxMm} mm (and leaves 0.6 mm of the lid's side)`);
    const rim = r1(Math.min(wall * 0.45, 1.2));
    const colours = { body: colourOf(c.colors?.body, 'cloud white'), lid: colourOf(c.colors?.lid, colourOf(c.colors?.body, 'cloud white')), accent: colourOf(c.colors?.accent, 'charcoal') };
    for (const k of ['body', 'lid', 'accent'])
        if (c.colors?.[k] && colours[k] !== String(c.colors[k]).toLowerCase().trim())
            note(`${k} colour`, c.colors[k], colours[k], 'not a colour of the palette');
    // The face: two eyes on the front (the -y side), within its flat (or, on a puck, its middle third).
    let eyes = null;
    if (face !== 'none') {
        const frontW = shell === 'puck' ? wMm * 0.55 : wMm - 2 * corner;
        const dMax = r1(Math.max(4, Math.min(18, hMm * 0.5, frontW * 0.3)));
        const d = r1(clamp(num(c.face?.eyeDiameterMm, Math.min(10, dMax)), 4, dMax));
        if (c.face?.eyeDiameterMm != null && Math.abs(d - c.face.eyeDiameterMm) > 0.05)
            note('eye diameter', c.face.eyeDiameterMm, d, `4 to ${dMax} mm on this front`);
        const sMax = r1(Math.max(d + 2, frontW - d - 2));
        const s = r1(clamp(num(c.face?.eyeSpacingMm, d * 2.6), d + 2, sMax));
        if (c.face?.eyeSpacingMm != null && Math.abs(s - c.face.eyeSpacingMm) > 0.05)
            note('eye spacing', c.face.eyeSpacingMm, s, `${r1(d + 2)} to ${sMax} mm between centres on this front`);
        const zLo = d / 2 + Math.max(bedEdge, 1) + 1.5, zHi = hMm - d / 2 - 1.5;
        const z = r1(clamp(num(c.face?.eyeHeight, 0.58), 0, 1) * (zHi - zLo) + zLo);
        eyes = { d, spacing: s, z, cheeks: face === 'eyes-cheeks' ? { d: r1(Math.max(3, d * 0.6)), z: r1(Math.max(zLo - d / 2 + 1, z - d * 0.85)), spacing: r1(Math.min(frontW - d * 0.6 - 2, s + d * 1.3)) } : null };
    }
    const look = { shell, wallMm: r1(wall), clearance, outer: { wMm, dMm, hMm }, cornerMm: corner, bottomEdgeMm: bedEdge, rimMm: rim, lidThicknessMm: lidT, lidEdgeMm: lidEdge, colours, hex: { body: PALETTE[colours.body], lid: PALETTE[colours.lid], accent: PALETTE[colours.accent] }, face, eyes, why: typeof c.why === 'string' ? c.why.slice(0, 400) : null };
    return { look, adjusted };
}

/** The tool the model designs with: its schema is the library above. */
export const DESIGN_TOOL = {
    description: 'Draw the body in a shell and look of your choice and see it: the step lays the modules out, holds every value to the print rules (it says what it moved), builds the parts on the kernel and answers the checks and two pictures (three-quarter and front) in the chosen colours.',
    parameters: {
        type: 'object',
        properties: {
            shell: { type: 'string', enum: Object.keys(SHELLS) },
            widthMm: { type: 'number', description: 'outer width (x); at least what the modules need, at most 1.35 x that' },
            depthMm: { type: 'number', description: 'outer depth (y); ignored for a puck' },
            heightMm: { type: 'number', description: 'outer height of the box (the lid adds its thickness)' },
            cornerRadiusMm: { type: 'number', description: 'plan corner radius (soft-box, pebble)' },
            bottomEdgeMm: { type: 'number', description: `rounding of the floor's edge, at most ${RULES.bedEdgeMaxMm}` },
            lidThicknessMm: { type: 'number', description: `the lid's plate, ${RULES.lidMm[0]} to ${RULES.lidMm[1]} mm` },
            lidEdgeMm: { type: 'number', description: `rounding of the lid's top edge, at most ${RULES.bedEdgeMaxMm}` },
            colors: { type: 'object', properties: { body: { type: 'string', enum: Object.keys(PALETTE) }, lid: { type: 'string', enum: Object.keys(PALETTE) }, accent: { type: 'string', enum: Object.keys(PALETTE) } } },
            face: { type: 'object', properties: { kind: { type: 'string', enum: ['none', 'eyes', 'eyes-cheeks'] }, eyeDiameterMm: { type: 'number' }, eyeSpacingMm: { type: 'number', description: 'between the eyes\' centres' }, eyeHeight: { type: 'number', description: '0 (low) to 1 (high) on the front' } } },
            why: { type: 'string', description: 'one sentence: why this look suits this product' },
        },
        required: ['shell', 'colors', 'face', 'why'],
    },
};
