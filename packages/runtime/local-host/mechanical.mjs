/**
 * THE BODY OF A DESIGN OF MODULES (docs/mech-engineer.md § the modular body): the modules the catalogue measured, in
 * a body made from one of the catalogue's patterns, sized to them. The engineering job's `body` step.
 *
 *   layout       the modules on the floor in rows, each on its standoffs, with clearance (`layout`, pure)
 *   the pattern  the catalogue's parametric KCL (`infra/maker-catalogue/<version>/patterns/<name>.kcl`) with its
 *                parameters set to the layout (`patternKcl`), and the mounts generated from each module's measured
 *                holes (`mountsKcl`): `mechanical/<Stem>.kcl`
 *   the record   `mechanical/<Stem>.3d.tsx`, the assembly the instant price reads: the printed parts from the same
 *                parameters (`parts/Box.3d.tsx`, `parts/Lid.3d.tsx`, primitives the platform's kernel slices), each
 *                module a bought part with its maker, MPN and holes; the assembly steps
 *   export       our 3D design service (`commandagi threed export`, OCCT) exports each printed part of record:
 *                `mechanical/out/Box.step`, `.stl`, and the lid's, so the files are the parts the record prices
 *   checks       fit with clearance, wall at least the pattern's minimum, each part within the printer's bed and the
 *                pattern's limit, printed opening up (no support), the exported mesh watertight
 *
 * A module with no measured size or no read mount stops the step by name: nothing is guessed. A mount is `holes` (a boss
 * under each) or `none` (no mounting hole by design: the module is seated on the floor). Nothing here reads the
 * proposal's words but the one line the copilot is given.
 */
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookOf, PALETTE, RULES } from './body-style.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** The printer definition the printed parts are made on (docs/mech-engineer.md: the one every part is checked for). */
export const PRINTER = 'cloud://home/user-commandagi/global/devices/creality-ender3-v3-se/definition.tsx';
/** Room round each module, mm: a finger's and a cable plug's, the studio's rule. */
export const CLEARANCE_MM = 3;
/** Room over the tallest module for its cables' bend, mm: the studio's rule (a Qwiic/JST plug and its lead stand about 8 mm). */
export const CABLE_ROOM_MM = 8;
/** A boss round a mounting hole: this much plastic past the hole's radius; its pilot is this share of the hole (a self-tapping screw in PLA/PETG). The studio's rules. */
export const BOSS_WALL_MM = 2.4, PILOT_SHARE = 0.85;

const r1 = x => Math.round(x * 10) / 10;

/**
 * The modules on the floor: rows left to right, each module turned so its long side runs along x, a row as wide as
 * about the square of the total footprint. → { placed: [{ id, x, y, z, w, d, h }], inner: { wMm, dMm, hMm } } in mm,
 * the floor's centre at x = y = 0, z from the floor's top. Pure.
 */
export function layout(items, { clearance = CLEARANCE_MM, cableRoom = CABLE_ROOM_MM } = {}) {
    const boxes = items.map(m => {
        const [w, d] = m.dims.wMm >= m.dims.dMm ? [m.dims.wMm, m.dims.dMm] : [m.dims.dMm, m.dims.wMm];
        return { id: m.id, w, d, h: m.dims.hMm, standoff: m.mount?.standoffMm ?? 0, turned: m.dims.wMm < m.dims.dMm, holes: m.mount?.holes ?? [] };
    }).sort((a, b) => b.d - a.d || b.w - a.w);
    const area = boxes.reduce((s, b) => s + (b.w + clearance) * (b.d + clearance), 0);
    const rowMax = Math.max(...boxes.map(b => b.w + clearance), Math.sqrt(area) * 1.3);
    const rows = [];
    let row = { items: [], w: 0, d: 0 };
    for (const b of boxes) {
        if (row.items.length && row.w + b.w + clearance > rowMax) {
            rows.push(row);
            row = { items: [], w: 0, d: 0 };
        }
        row.items.push({ ...b, x0: row.w + clearance });
        row.w += b.w + clearance;
        row.d = Math.max(row.d, b.d);
    }
    if (row.items.length)
        rows.push(row);
    const innerW = Math.max(...rows.map(r => r.w)) + clearance;
    const innerD = rows.reduce((s, r) => s + r.d + clearance, 0) + clearance;
    const innerH = Math.max(...boxes.map(b => b.standoff + b.h)) + cableRoom;
    const placed = [];
    let y0 = clearance;
    for (const r of rows) {
        for (const b of r.items)
            placed.push({ id: b.id, x: r1(b.x0 + b.w / 2 - innerW / 2), y: r1(y0 + b.d / 2 - innerD / 2), z: b.standoff, w: b.w, d: b.d, h: b.h, turned: b.turned, holes: b.holes, standoff: b.standoff });
        y0 += r.d + clearance;
    }
    return { placed, inner: { wMm: r1(innerW), dMm: r1(innerD), hMm: r1(innerH) } };
}

/**
 * A hole of a module turned by `layout` (a quarter turn, its long side along x), in the turned module's own frame: a
 * rotation, not a mirror, so the holes stay where they are on the board's face. `w` is the placed (long) side.
 */
export const turnedHole = (h, w) => [r1(w - h.y), h.x];
/** Each placed module's holes on the floor, in the body's frame (a module's holes are from its own lower-left corner). */
export function holesOf(placed) {
    return placed.flatMap(p => p.holes.map(h => {
        const [hx, hy] = p.turned ? turnedHole(h, p.w) : [h.x, h.y];
        return { module: p.id, x: r1(p.x - p.w / 2 + hx), y: r1(p.y - p.d / 2 + hy), dMm: h.dMm, standoff: p.standoff };
    }));
}

/** The pattern's KCL with its parameters set: each `export <name> = …` line the pattern declares is rewritten. */
export function patternKcl(text, values) {
    let out = text;
    for (const [k, v] of Object.entries(values)) {
        const line = new RegExp(`^export ${k} = .*$`, 'm');
        if (!line.test(out))
            throw Error(`the pattern declares no parameter ${k}`);
        out = out.replace(line, `export ${k} = ${typeof v === 'boolean' ? v : `${v}mm`}`);
    }
    return out;
}
/** The mounts: a boss on the floor under each hole, its pilot through it, written from the measured holes. */
export function mountsKcl(holes, wall) {
    if (!holes.length)
        return '';
    const lines = ['', '// ── mounts: a boss under each module\'s measured hole, its pilot through it (generated) ──'];
    holes.forEach((h, i) => {
        const r = r1(h.dMm / 2 + BOSS_WALL_MM), pilot = r1((h.dMm * PILOT_SHARE) / 2), height = Math.max(h.standoff, 1);
        lines.push(`boss${i} = startSketchOn(XY)`, `  |> circle(center = [${h.x}mm, ${h.y}mm], radius = ${r}mm)`, `  |> extrude(length = ${height}mm)`, `  |> translate(z = ${wall}mm)`);
        lines.push(`pilot${i} = startSketchOn(XY)`, `  |> circle(center = [${h.x}mm, ${h.y}mm], radius = ${pilot}mm)`, `  |> extrude(length = ${height + 0.2}mm)`, `  |> translate(z = ${wall}mm)`);
    });
    lines.push(`export mounts = subtract(union([${holes.map((_, i) => `boss${i}`).join(', ')}]), tools = [${holes.map((_, i) => `pilot${i}`).join(', ')}])`);
    return lines.join('\n');
}
/** A binary or ASCII STL: watertight when every edge is shared by exactly two triangles. */
export function watertight(bytes) {
    const buf = Buffer.from(bytes);
    const tris = [];
    if (buf.length >= 84 && buf.readUInt32LE(80) * 50 + 84 === buf.length) {
        const n = buf.readUInt32LE(80);
        for (let i = 0; i < n; i++) {
            const o = 84 + i * 50 + 12;
            tris.push([0, 1, 2].map(k => [0, 1, 2].map(c => buf.readFloatLE(o + k * 12 + c * 4))));
        }
    }
    else {
        const v = [...buf.toString('utf8').matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map(m => [Number(m[1]), Number(m[2]), Number(m[3])]);
        for (let i = 0; i + 2 < v.length; i += 3)
            tris.push([v[i], v[i + 1], v[i + 2]]);
    }
    if (!tris.length)
        return false;
    const key = p => p.map(c => c.toFixed(4)).join(',');
    const edges = new Map();
    for (const t of tris)
        for (let k = 0; k < 3; k++) {
            const a = key(t[k]), b = key(t[(k + 1) % 3]);
            const e = a < b ? `${a}|${b}` : `${b}|${a}`;
            edges.set(e, (edges.get(e) ?? 0) + 1);
        }
    return [...edges.values()].every(n => n === 2);
}

// ── the export: our own kernel ────────────────────────────────────────────────────────────────────────────────

/**
 * A part file exported by the 3D design service (`commandagi threed export <file> --format <fmt>`: STEP exact from the
 * kernel, STL a mesh), the service this host's `threed` reaches (installed here, or `COMMANDAGI_THREED_URL`: the
 * engineering worker's `ThreeD` container in the Workflow). → { ok, why? }.
 */
export function threedExport(file, to, format, { folder, env = process.env, root = ROOT, timeout = 600_000 } = {}) {
    [file, to, folder] = [file, to, folder].map(p => path.resolve(p));
    return new Promise(resolve => execFile(process.execPath, [path.join(root, 'packages/runtime/local-host/cli.mjs'), 'threed', 'export', file, '--format', format, '--out', to, '--folder', folder], { env, cwd: folder, timeout, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        // The command's answer names the feature that did not build (`result.error`); its stderr is often empty.
        const said = (() => { try { return JSON.parse(stdout)?.result?.error ?? null; } catch { return null; } })();
        resolve(err || !existsSync(to) ? { ok: false, why: `${path.basename(file)} did not export as ${format}: ${said ?? String(stderr || err?.message || 'no file').trim().split('\n').slice(-2).join(' ')}` } : { ok: true });
    }));
}

// ── the record ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A JSX attribute's value: quoted when it can be, else an expression of a JSON string. JSX reads no backslash escape
 * in a quoted attribute, so `name="0.96\" OLED"` did not parse (every modular design with a 0.96" OLED until 2026-11-13).
 */
const q = s => (/["\\{}<>\n]/.test(String(s)) ? `{${JSON.stringify(String(s))}}` : `"${s}"`);
const partFile = (m, d) => `// ${m.name}: a bought part, its box from the catalogue's measured size (${m.dims.wMm} x ${m.dims.dMm} x ${m.dims.hMm} mm), its holes from the maker's drawing.
export default () => (
  <part name=${q(m.name)}>
    <box id="body" name=${q(m.name)} center={[${d.w / 2}, ${d.d / 2}, ${m.dims.hMm / 2}]} size={[${d.w}, ${d.d}, ${m.dims.hMm}]} operation="new" />
    <body id="body" name=${q(m.name)} material={{ preset: "pcb" }} engineering={${JSON.stringify({ partNumber: m.id, description: m.name, process: 'purchased', manufacturer: m.maker, mpn: m.mpn, ...(m.massG != null ? { mass: { grams: m.massG, source: 'the catalogue' } } : {}), mountingHoles: (m.mount?.holes ?? []).map(h => ({ at: d.turned ? [...turnedHole(h, d.w), m.dims.hMm] : [h.x, h.y, m.dims.hMm], axis: [0, 0, -1], diameter: h.dMm, depth: m.dims.hMm })) })}} />
  </part>
);
`;
const edgeSel = select => `[{ kind: "edge", select: ${JSON.stringify(select).replace(/"(\w+)":/g, '$1: ')} }]`;
const fillet = (id, radius, select, of) => (radius > 0.05 ? `    <fillet id="${id}" radius={${r1(radius)}} edges={${edgeSel(select)}} consumes={["${of}"]} />` : null);
/** A printed body's look: the filament's colour on PLA (docs/formats.md § a body's material). */
const plastic = hex => `material={{ preset: "pla", color: "${hex}" }}`;
const make = { device: PRINTER, parameters: { layer_mm: 0.2, walls: 3, supports: false } };

/**
 * The shell's solid in plan: a rounded box (soft-box, pebble) or a cylinder (puck), `height` tall from z0, with its
 * plan corners rounded; `id` its feature, `op` new, add or cut. → lines.
 */
function planSolid(look, { id, w, d, z0, height, corner, op, of, name }) {
    const named = name ? ` name="${name}"` : '';
    const consumes = op === 'new' ? '' : ` consumes={["${of}"]}`;
    if (look.shell === 'puck')
        return [`    <cylinder id="${id}"${named} center={[0, 0, ${r1(z0)}]} axis={[0, 0, 1]} radius={${r1(w / 2)}} height={${r1(height)}} operation="${op}"${consumes} />`];
    return [`    <box id="${id}"${named} center={[0, 0, ${r1(z0 + height / 2)}]} size={[${r1(w)}, ${r1(d)}, ${r1(height)}]} operation="${op}"${consumes} />`,
        fillet(`${id}Corners`, Math.min(corner, Math.min(w, d) * 0.49), { createdBy: id, parallel: [0, 0, 1] }, op === 'new' ? id : of)].filter(Boolean);
}

/** Where the board's USB-C plug passes the wall: the side wall nearest the board, at its height. Box frame, mm. */
function usbSlot(look, board) {
    if (!board)
        return null;
    const { wMm: W, dMm: D } = look.outer, wall = look.wallMm;
    const side = board.x <= 0 ? -1 : 1;
    const y = r1(clamp(board.y, -(D / 2 - wall - 7), D / 2 - wall - 7));
    const wallX = look.shell === 'puck' ? Math.sqrt(Math.max(0, (W / 2) ** 2 - y ** 2)) : W / 2;
    const z = r1(Math.max(wall + 3.65, wall + board.z + board.h / 2));
    return { side, x: r1(side * (wallX - wall / 2)), y, z, w: 12, h: 6.5, through: r1(wall * 2 + 6) };
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Each eye's (and cheek's) place on the front (-y), box frame: its centre on the wall's outer face. */
function facePlaces(look) {
    if (!look.eyes)
        return [];
    const { wMm: W, dMm: D } = look.outer;
    const surfaceY = x => (look.shell === 'puck' ? -Math.sqrt(Math.max(0, (W / 2) ** 2 - x ** 2)) : -D / 2);
    const out = [];
    for (const s of [-1, 1])
        out.push({ part: 'Eye', x: r1((s * look.eyes.spacing) / 2), z: look.eyes.z, d: look.eyes.d });
    if (look.eyes.cheeks)
        for (const s of [-1, 1])
            out.push({ part: 'Cheek', x: r1((s * look.eyes.cheeks.spacing) / 2), z: look.eyes.cheeks.z, d: look.eyes.cheeks.d });
    // On a puck the front is round: each insert faces along the surface's normal there (its angle `a` about z, 0 on a
    // flat front), so its disc sits whole in its pocket.
    const R = W / 2;
    return out.map(f => {
        const a = look.shell === 'puck' ? Math.asin(clamp(f.x / R, -1, 1)) : 0;
        return { ...f, y: r1(surfaceY(f.x)), a, n: [Math.sin(a), -Math.cos(a)] };
    });
}

/**
 * What a module needs of the lid over it, by its catalogue functions (the catalogue's words, not a person's): a display
 * a window (`show`), a light ring a thin skin it glows through (`light`), a distance or light sensor a clear aperture
 * (`sense_distance`, `sense_light`), a speaker a grille (`speak`, a module with no data bus: the driver itself), an air
 * sensor or a microphone vents (`sense_carbon_dioxide`, `sense_humidity`, `sense_temperature` alone, `hear`). Each in
 * the lid's own frame (its plate down: the assembly turns it about x, so y is mirrored). A module the lid cannot reach
 * over (its opening would cross the lip) gets none.
 */
export function openingsOf(look, placed, modules) {
    const { wMm: W, dMm: D } = look.outer, wall = look.wallMm, c = look.clearance;
    const limW = (W - 4 * wall - c) / 2 - 1, limD = (D - 4 * wall - c) / 2 - 1;
    const out = [];
    for (const p of placed) {
        const m = modules.find(x => x.id === p.id);
        // A module whose input names no functions (the test's Pot Sip fixture) is read by its category.
        const fn = new Set(m?.functions ?? (m?.category === 'display' ? ['show'] : []));
        const bus = (m?.interfaces ?? []).some(i => ['i2c', 'spi', 'i2s', 'uart'].includes(i.bus));
        const kind = fn.has('show') ? 'window' : fn.has('light') ? 'diffuser' : fn.has('sense_distance') || fn.has('sense_light') ? 'aperture'
            : fn.has('speak') && !bus ? 'grille' : ['sense_carbon_dioxide', 'sense_humidity', 'hear'].some(f => fn.has(f)) || (fn.has('sense_temperature') && fn.size === 1) ? 'vents' : null;
        if (!kind)
            continue;
        const [w, d] = { window: [Math.max(8, p.w - 5), Math.max(8, p.d - 6)], diffuser: [Math.min(p.w, p.d) - 2, Math.min(p.w, p.d) - 2], aperture: [8, 8], grille: [13, 13], vents: [Math.min(16, p.w - 4), 9] }[kind];
        if (w / 2 > limW || d / 2 > limD || w < 6 || d < 6)
            continue;
        out.push({ module: p.id, kind, x: r1(clamp(p.x, -limW + w / 2, limW - w / 2)), y: r1(clamp(-p.y, -limD + d / 2, limD - d / 2)), w: r1(w), d: r1(d) });
    }
    return out;
}

function boxPartText(p, holes, material, look, extra) {
    const { wMm: W, dMm: D, hMm: H } = look.outer, wall = look.wallMm;
    // The shell's solid, rounded, then hollowed by the kernel's shell (MakeThickSolid): one wall thickness everywhere,
    // the inner corners following the outer ones; the floor's edge rounded after it. In OCCT a concave fillet of a cut
    // cavity's corners fails at these radii, and so does a shell of a solid whose floor edge is already rounded.
    const lines = [
        ...planSolid(look, { id: 'shell', name: 'Box', w: W, d: D, z0: 0, height: H, corner: look.cornerMm, op: 'new' }),
        `    <shell id="hollow" faces={[{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }]} thickness={${wall}} consumes={["shell"]} />`,
        fillet('floorEdge', look.bottomEdgeMm, { ofFace: { normal: [0, 0, -1], at: [0, 0, 0] } }, 'shell'),
        fillet('rim', look.rimMm, { ofFace: { normal: [0, 0, 1], at: [0, r1(-(D / 2 - wall / 2)), H] } }, 'shell'),
    ].filter(Boolean);
    holes.forEach((h, i) => {
        const hh = Math.max(h.standoff, 1);
        lines.push(`    <cylinder id="boss${i}" center={[${h.x}, ${h.y}, ${wall}]} axis={[0, 0, 1]} radius={${r1(h.dMm / 2 + BOSS_WALL_MM)}} height={${hh}} operation="add" consumes={["shell"]} />`);
        lines.push(`    <cylinder id="pilot${i}" center={[${h.x}, ${h.y}, ${wall}]} axis={[0, 0, 1]} radius={${r1((h.dMm * PILOT_SHARE) / 2)}} height={${hh + 0.2}} operation="cut" consumes={["shell"]} />`);
    });
    const u = extra.usb;
    if (u)
        lines.push(`    <box id="usb" name="USB-C slot" center={[${u.x}, ${u.y}, ${u.z}]} size={[${u.through}, ${u.w}, ${u.h}]} operation="cut" consumes={["shell"]} />`);
    // Each face pocket, cut from 1 mm outside the surface inward along its normal.
    const v3 = v => `[${v.map(x => Math.round(x * 1e4) / 1e4).join(', ')}]`;
    extra.face.forEach((f, i) => lines.push(`    <cylinder id="pocket${i}" center={[${r1(f.x + f.n[0])}, ${r1(f.y + f.n[1])}, ${f.z}]} axis={${v3([-f.n[0], -f.n[1], 0])}} radius={${r1(f.d / 2)}} height={${r1(1 + RULES.pocketMm)}} operation="cut" consumes={["shell"]} />`));
    return `// The box (${look.shell}), printed opening up (+z the build direction): no overhang past the ${RULES.bedEdgeMaxMm} mm floor rounding, no support. Inner ${p.innerW} x ${p.innerD} x ${p.innerH} mm, wall ${wall}, clearance ${look.clearance}; ${look.colours.body} PLA.${look.why ? ` Look: ${look.why.replace(/\n/g, ' ')}` : ''}
export default () => (
  <part name="Box">
${lines.join('\n')}
    <body id="shell" name="Box" ${plastic(look.hex.body)} engineering={${JSON.stringify({ partNumber: `${p.stem}-BOX`, description: `${p.stem} box with its module bosses, ${look.colours.body} ${material}`, process: 'fdm-printing', material, make })}} />
  </part>
);
`;
}
function lidPartText(p, material, look, windows) {
    const { wMm: W, dMm: D } = look.outer, wall = look.wallMm, c = look.clearance, T = look.lidThicknessMm, lip = p.lipHeight;
    // The plate, rounded; the lip a ring of its own (a rounded solid shelled open at both ends), joined to it.
    const lines = [
        ...planSolid(look, { id: 'plate', name: 'Lid', w: W, d: D, z0: 0, height: T, corner: look.cornerMm, op: 'new' }),
        fillet('topEdge', look.lidEdgeMm, { ofFace: { normal: [0, 0, -1], at: [0, 0, 0] } }, 'plate'),
        ...planSolid(look, { id: 'lip', w: W - 2 * wall - c, d: D - 2 * wall - c, z0: T - 0.01, height: lip + 0.01, corner: Math.max(look.cornerMm - wall - c / 2, 0.5), op: 'new' }),
        `    <shell id="lipRing" faces={[{ kind: "face", select: { normal: [0, 0, 1], farthest: [0, 0, 1] } }, { kind: "face", select: { normal: [0, 0, -1], farthest: [0, 0, -1] } }]} thickness={${wall}} consumes={["lip"]} />`,
        `    <combine id="lid" name="Lid" operation="union" consumes={["plate", "lip"]} />`,
    ].filter(Boolean);
    windows.forEach((wn, i) => {
        const id = `open${i}`, cut = `height={${r1(T + 0.2)}} operation="cut" consumes={["lid"]}`;
        if (wn.kind === 'diffuser')
            // A light ring glows through a skin of the lid left over it (cut from the inside: no support), not a hole.
            lines.push(`    <cylinder id="${id}" name="Diffuser: ${wn.module}" center={[${wn.x}, ${wn.y}, ${RULES.diffuserMm}]} axis={[0, 0, 1]} radius={${r1(wn.w / 2)}} height={${r1(T + lip)}} operation="cut" consumes={["lid"]} />`);
        else if (wn.kind === 'aperture')
            lines.push(`    <cylinder id="${id}" name="Aperture: ${wn.module}" center={[${wn.x}, ${wn.y}, -0.1]} axis={[0, 0, 1]} radius={${r1(wn.w / 2)}} ${cut} />`);
        else if (wn.kind === 'grille')
            [[0, 0], ...[0, 1, 2, 3, 4, 5].map(k => [5 * Math.cos((k * Math.PI) / 3), 5 * Math.sin((k * Math.PI) / 3)])].forEach(([dx, dy], k) =>
                lines.push(`    <cylinder id="${id}h${k}" name="Grille: ${wn.module}" center={[${r1(wn.x + dx)}, ${r1(wn.y + dy)}, -0.1]} axis={[0, 0, 1]} radius={1.1} ${cut} />`));
        else if (wn.kind === 'vents')
            [-3, 0, 3].forEach((dy, k) => lines.push(`    <box id="${id}s${k}" name="Vent: ${wn.module}" center={[${wn.x}, ${r1(wn.y + dy)}, ${r1(T / 2)}]} size={[${wn.w}, 1.6, ${r1(T + 0.2)}]} operation="cut" consumes={["lid"]} />`));
        else
            lines.push(`    <box id="${id}" name="Window: ${wn.module}" center={[${wn.x}, ${wn.y}, ${r1(T / 2)}]} size={[${wn.w}, ${wn.d}, ${r1(T + 0.2)}]} operation="cut" consumes={["lid"]} />`,
                fillet(`${id}Corners`, Math.min(2, Math.min(wn.w, wn.d) * 0.3), { createdBy: id, parallel: [0, 0, 1] }, 'lid'));
    });
    return `// The lid (${look.shell}), printed plate down (its visible top on the bed): a ${T} mm plate, a ${lip} mm locating lip inside the box's walls${windows.length ? `; over its modules ${windows.map(w => `${w.kind === 'diffuser' ? `a ${RULES.diffuserMm} mm skin` : `a ${w.kind}`} (${w.module})`).join(', ')}` : ''}; ${look.colours.lid} PLA.
export default () => (
  <part name="Lid">
${lines.filter(Boolean).join('\n')}
    <body id="lid" name="Lid" ${plastic(look.hex.lid)} engineering={${JSON.stringify({ partNumber: `${p.stem}-LID`, description: `${p.stem} lid, ${look.colours.lid} ${material}`, process: 'fdm-printing', material, make })}} />
  </part>
);
`;
}
/** A face insert (an eye, a cheek): a disc pressed into its pocket, printed flat, its outer edge softened. */
function insertPartText(p, name, d, material, colour, hex) {
    const r = r1(d / 2 - RULES.pressFitMm), h = RULES.insertMm;
    return `// ${name}: a disc pressed into its pocket in the box's front (a ${RULES.pressFitMm} mm press fit), printed flat; ${colour} PLA.
export default () => (
  <part name="${name}">
    <cylinder id="disc" name="${name}" center={[0, 0, 0]} axis={[0, 0, 1]} radius={${r}} height={${h}} operation="new" />
${fillet('dome', Math.min(0.8, r * 0.3), { ofFace: { normal: [0, 0, 1], at: [0, 0, h] } }, 'disc')}
    <body id="disc" name="${name}" ${plastic(hex)} engineering={${JSON.stringify({ partNumber: `${p.stem}-${name.toUpperCase()}`, description: `${p.stem} ${name.toLowerCase()}, ${colour} ${material}`, process: 'fdm-printing', material, make })}} />
  </part>
);
`;
}

/** The body's pictures for the model: the assembly's bodies by the kernel, shaded in their filament colours. */
async function bodyPictures({ folder, design, look, env, root }) {
    const { meshesOf3mf, shadedViews } = await import('./mech-engineer.mjs');
    const to = path.join(folder, '.preview.3mf');
    const r = await threedExport(path.join(folder, design), to, '3mf', { folder, env, root });
    if (!r.ok)
        return { error: r.why };
    const parts = meshesOf3mf(await readFile(to)).map(m => {
        const n = m.name.split('/')[0];
        const hex = n === 'Box' ? look.hex.body : n === 'Lid' ? look.hex.lid : /^(Eye|Cheek)/.test(n) ? (n.startsWith('Cheek') ? PALETTE.blush : look.hex.accent) : '#2b6b45';
        return { ...m, color: [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) };
    });
    const views = shadedViews(parts, { size: 512 }).filter(v => /^(iso|front)/.test(v.name));
    await mkdir(path.join(folder, 'views'), { recursive: true });
    const out = [];
    for (const v of views) {
        const file = `views/look-${v.name.split(' ')[0]}.png`;
        await writeFile(path.join(folder, file), v.png);
        out.push({ name: v.name, file, png: Buffer.from(v.png).toString('base64') });
    }
    return { views: out };
}

/**
 * THE STEP. `modular`: the API's input (maker-harness: lines, modules with their measured facts, the pattern, the
 * process, the design's title). `style`: the look the model chose (./body-style.mjs `lookOf`; none: the plain soft
 * box). `preview`: draw the parts and the pictures only (no STEP, no STL), for the model to judge. → { state, verdict,
 * design, why?, summary, look, adjusted, pictures? } as engineering.mjs records it; `summary` is { body, assembly, lineSteps }.
 */
export async function bodyStep({ modular, folder, stem = 'Design', style = null, preview = false, say = () => { }, env = process.env, root = ROOT, now = () => Date.now() }) {
    const lines = modular?.lines ?? [];
    const modules = (modular?.modules ?? []).filter(m => m.category !== 'connector');
    const blind = modules.filter(m => !m.dims), loose = modules.filter(m => m.dims && !m.mount);
    if (blind.length || loose.length)
        return { state: 'done', verdict: 'fail', why: [blind.length ? `we have no measured dimensions for ${blind.map(m => m.name).join(', ')} yet` : '', loose.length ? `we have not read how ${loose.map(m => m.name).join(', ')} mount${loose.length > 1 ? '' : 's'} yet` : ''].filter(Boolean).join('; ') };
    const pattern = modular.pattern, proc = modular.process;
    if (pattern?.name !== 'box_lid')
        return { state: 'not_available', why: `the body step sizes the box_lid pattern; ${pattern?.name ?? 'no pattern'} is not drawn by it yet` };
    const lineOf = id => lines.find(l => l.catalogueId === id);
    // A part the creator orders themself gets a bay of the size they typed, unverified, and no mount.
    const bays = (modular.outside ?? []).map((o, i) => ({ id: `outside-${i}`, name: o.want, dims: o.dims, mount: { kind: 'none', holes: [], standoffMm: null, keepoutMm: null }, unverified: true }));
    const { placed, inner } = layout([...modules, ...bays]);
    const clearance = 0.4, lipHeight = 3;
    const bed = proc.bedMm ?? { wMm: 0, dMm: 0, hMm: 0 };
    const { look, adjusted } = lookOf(style, { inner, wall: Math.max(pattern.limits?.minWallMm ?? 1.6, 2), clearance, bed });
    const wall = look.wallMm, lidThickness = look.lidThicknessMm;
    const board = modules.find(m => m.category === 'mcu_board');
    const usbPort = !!board?.interfaces?.some(i => i.connector === 'usb_c');
    const usbZ = board ? r1((board.mount?.standoffMm ?? 0) + board.dims.hMm / 2) : 6;
    const p = { stem, innerW: inner.wMm, innerD: inner.dMm, innerH: inner.hMm, wall, clearance, lidThickness, lipHeight, outerW: look.outer.wMm, outerD: look.outer.dMm, outerH: look.outer.hMm };
    const holes = holesOf(placed);
    const usb = usbPort ? usbSlot(look, placed.find(x => x.id === board.id)) : null;
    const face = facePlaces(look);
    const windows = openingsOf(look, placed, modules);
    await mkdir(path.join(folder, 'parts'), { recursive: true });
    await mkdir(path.join(folder, 'out'), { recursive: true });
    // The pattern's own parametric file, its parameters set, and the mounts: the catalogue's box_lid form at this size
    // (its corner within the pattern's range); the assembly of record below is the look's.
    const patternFile = path.join(root, 'working/home+user-commandagi+infra/maker-catalogue', modular.catalogueVersion ?? '', pattern.kcl);
    if (!existsSync(patternFile))
        return { state: 'failed', error: `the pattern's file ${pattern.kcl} of the catalogue ${modular.catalogueVersion} is not in this checkout` };
    const cornerRange = pattern.params?.cornerMm ?? [0, 8];
    const sized = patternKcl(await readFile(patternFile, 'utf8'), { innerWidth: inner.wMm, innerDepth: inner.dMm, innerHeight: inner.hMm, wall, corner: Math.min(Math.max(look.cornerMm, cornerRange[0]), cornerRange[1]), clearance, lidThickness, lipHeight, usbPort, usbPortZ: usbZ });
    await writeFile(path.join(folder, `${stem}.kcl`), `${sized}\n${mountsKcl(holes, wall)}\n`);
    const t0 = now();
    // The assembly of record, from the same parameters.
    const material = proc.materials?.[0] ?? 'PLA';
    await writeFile(path.join(folder, 'parts', 'Box.3d.tsx'), boxPartText(p, holes, material, look, { usb, face }));
    await writeFile(path.join(folder, 'parts', 'Lid.3d.tsx'), lidPartText(p, material, look, windows));
    const inserts = [...new Set(face.map(f => f.part))];
    for (const name of inserts) {
        const f = face.find(x => x.part === name);
        const colour = name === 'Cheek' ? 'blush' : look.colours.accent;
        await writeFile(path.join(folder, 'parts', `${name}.3d.tsx`), insertPartText(p, name, f.d, material, colour, PALETTE[colour]));
    }
    for (const m of modules) {
        const d = placed.find(x => x.id === m.id);
        await writeFile(path.join(folder, 'parts', `${m.id}.3d.tsx`), partFile(m, d));
    }
    const printed = lines.find(l => l.kind === 'printed');
    const screws = lines.filter(l => l.kind === 'fastener');
    const cables = lines.filter(l => /^cable to /.test(l.role ?? ''));
    const steps = [];
    const lineSteps = {};
    const addStep = (text, parts, tools, mins, ids) => {
        const n = steps.length + 1;
        steps.push({ n, text, parts, tools, minutes: mins, ids });
        for (const id of parts)
            lineSteps[id] = n;
        return n;
    };
    if (printed)
        addStep('Lay the printed box on the bench, opening up.', [printed.id], [], 1, ['box']);
    if (face.length)
        addStep(`Press the ${inserts.map(n => `${n.toLowerCase()}s`).join(' and ')} into their pockets in the box's front.`, [], [], 1, face.map((_, i) => `face${i}`));
    for (const m of modules) {
        const l = lineOf(m.id);
        if (!l)
            continue;
        const mine = screws.filter(s => s.role === `mount of ${m.name}`);
        if (m.mount.kind === 'none' || !m.mount.holes.length)
            addStep(`Seat the ${m.name} on the floor with a double-sided foam pad (it has no mounting hole).`, [l.id], [], 1, [m.id]);
        else
            addStep(`Set the ${m.name} on its ${m.mount.holes.length} bosses and drive its screws into the pilots.`, [l.id, ...mine.map(s => s.id)], mine.length ? ['Phillips #1 driver'] : [], 2, [m.id]);
    }
    if (cables.length)
        addStep(`Plug each cable between its module and the dev board (the wiring drawing names each)${usb ? '; the USB-C cable goes in through the slot in the side' : ''}.`, cables.map(c => c.id), [], cables.length, []);
    addStep(`Press the lid onto the box, its lip inside the walls${windows.length ? ' and each opening over its module' : ''}.`, [], [], 1, ['lid']);
    // An insert stands along -y: its disc's +z turned onto -y (a quarter turn about x), its base at the pocket's floor.
    // An insert's disc +z turned onto its outward normal: a quarter turn about x (onto -y), then its angle about z.
    const facePlacements = face.map((f, i) => {
        const s = Math.SQRT1_2, ca = Math.cos(f.a / 2), sa = Math.sin(f.a / 2), k = x => Math.round(x * 1e7) / 1e7;
        const quat = [ca * s, sa * s, sa * s, ca * s].map(k);
        return `    <externalPart id="face${i}" name="${f.part} ${i + 1}" fileName="parts/${f.part}.3d.tsx" importer="3d" placement={{ position: [${r1(f.x - f.n[0] * RULES.pocketMm)}, ${r1(f.y - f.n[1] * RULES.pocketMm)}, ${f.z}], quaternion: [${quat.join(', ')}], scale: 1 }} operation="new" />`;
    });
    const assembly = `// ${stem}: the body sized to its modules (docs/mech-engineer.md § the modular body), in its look (§ the body's style): ${look.shell}, ${look.colours.body} and ${look.colours.lid}${look.face !== 'none' ? `, a face of ${look.face}` : ''}. Millimetres, z up, the box's floor on z = 0, its front -y.
export default () => (
  <assembly name=${q(stem)}>
    <externalPart id="box" name="Box" fileName="parts/Box.3d.tsx" importer="3d" placement={{ position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />
    <externalPart id="lid" name="Lid" fileName="parts/Lid.3d.tsx" importer="3d" placement={{ position: [0, 0, ${r1(p.outerH + lidThickness)}], quaternion: [1, 0, 0, 0], scale: 1 }} operation="new" />
${[...facePlacements, ...placed.filter(x => modules.some(m => m.id === x.id)).map(x => `    <externalPart id=${q(x.id)} name=${q(modules.find(m => m.id === x.id).name)} fileName=${q(`parts/${x.id}.3d.tsx`)} importer="3d" placement={{ position: [${r1(x.x - x.w / 2)}, ${r1(x.y - x.d / 2)}, ${r1(wall + x.z)}], quaternion: [0, 0, 0, 1], scale: 1 }} operation="new" />`)].join('\n')}
${steps.map(s => `    <assemble id="s${s.n}" order={${s.n}} parts={${JSON.stringify(s.ids)}} fasteners={[]} tools={${JSON.stringify(s.tools)}} by="in-house" minutes={${s.minutes}} ratePerHour={30} currency="USD" instruction=${q(s.text)} />`).join('\n')}
    <check id="clash" kind="interference" />
    <check id="print" kind="printability" options={{ device: ${JSON.stringify(PRINTER)} }} />
    <check id="assembly" kind="assembly" />
    <check id="cost" kind="cost" />
  </assembly>
);
`;
    const design = `${stem}.3d.tsx`;
    await writeFile(path.join(folder, design), assembly);
    const fits = (d) => d.wMm <= Math.min(bed.wMm, pattern.limits?.maxPartMm ?? Infinity) && d.dMm <= Math.min(bed.dMm, pattern.limits?.maxPartMm ?? Infinity) && d.hMm <= Math.min(bed.hMm, pattern.limits?.maxPartMm ?? Infinity);
    const boxDims = { wMm: p.outerW, dMm: p.outerD, hMm: p.outerH }, lidDims = { wMm: p.outerW, dMm: p.outerD, hMm: r1(lidThickness + lipHeight) };
    const wallOk = wall >= (pattern.limits?.minWallMm ?? 1.6);
    const needVol = [...modules, ...bays].reduce((s, m) => s + (m.dims.wMm * m.dims.dMm * m.dims.hMm) / 1000, 0);
    const lookSummary = { shell: look.shell, colours: look.colours, face: look.face, cornerMm: look.cornerMm, lidThicknessMm: lidThickness, outer: look.outer, why: look.why, openings: windows.map(w => `${w.kind}: ${w.module}`), usbSlot: usb ? (usb.side < 0 ? '-x' : '+x') : null, adjusted };
    if (preview) {
        const pics = await bodyPictures({ folder, design, look, env, root });
        return { state: 'preview', look: lookSummary, adjusted, fit: { ok: fits(boxDims) && wallOk, outer: { ...boxDims, lidMm: lidDims.hMm }, volumeOverNeed: r1((p.outerW * p.outerD * p.outerH) / 1000 / needVol) }, parts: ['Box', 'Lid', ...inserts], ...pics, seconds: r1((now() - t0) / 1000) };
    }
    // The printed parts of record, exported by our kernel: STEP for the record, STL for the printer and the mesh check.
    const exported = {};
    for (const name of ['Box', 'Lid', ...inserts]) {
        const file = path.join(folder, 'parts', `${name}.3d.tsx`);
        for (const format of ['step', 'stl']) {
            const r = await threedExport(file, path.join(folder, 'out', `${name}.${format}`), format, { folder, env, root });
            if (!r.ok)
                return { state: 'not_available', why: r.why };
        }
        exported[name] = watertight(await readFile(path.join(folder, 'out', `${name}.stl`)));
    }
    say(`body: ${['Box', 'Lid', ...inserts].join(', ')} exported by the 3D design service in ${Math.round((now() - t0) / 100) / 10} s`);
    // The checks.
    const shell = (o, i) => (o.wMm * o.dMm * o.hMm - i.wMm * i.dMm * i.hMm) / 1000;
    const boxCm3 = r1(shell(boxDims, { wMm: p.outerW - 2 * wall, dMm: p.outerD - 2 * wall, hMm: p.outerH - wall }));
    const lidCm3 = r1((p.outerW * p.outerD * lidThickness) / 1000 + shell({ wMm: p.outerW - 2 * wall - clearance, dMm: p.outerD - 2 * wall - clearance, hMm: lipHeight }, { wMm: p.outerW - 4 * wall - clearance, dMm: p.outerD - 4 * wall - clearance, hMm: lipHeight }));
    const outSet = name => ({ step: `mechanical/out/${name}.step`, stl: `mechanical/out/${name}.stl` });
    const printable = (dims, orientation, volumeCm3, closed) => ({ ok: wallOk && fits(dims) && closed, orientation, wallMm: wall, volumeCm3, minutes: null, printer: proc.machine ?? proc.printer, material, bedOk: fits(dims), watertight: closed });
    const parts = [
        { id: printed?.id ?? 'box', name: 'Box', artifacts: outSet('Box'), mountsFor: modules.map(m => lineOf(m.id)?.id).filter(Boolean), printable: printable(boxDims, 'opening up', boxCm3, exported.Box), dims: boxDims, colour: look.colours.body },
        { id: `${printed?.id ?? 'box'}.lid`, name: 'Lid', artifacts: outSet('Lid'), mountsFor: [], printable: printable(lidDims, 'plate down', lidCm3, exported.Lid), dims: lidDims, colour: look.colours.lid },
        ...inserts.map(name => {
            const f = face.find(x => x.part === name), dims = { wMm: f.d, dMm: f.d, hMm: RULES.insertMm };
            return { id: `${printed?.id ?? 'box'}.${name.toLowerCase()}`, name, qty: face.filter(x => x.part === name).length, artifacts: outSet(name), mountsFor: [], printable: printable(dims, 'flat', r1((Math.PI * (f.d / 2) ** 2 * RULES.insertMm) / 1000), exported[name]), dims, colour: name === 'Cheek' ? 'blush' : look.colours.accent };
        }),
    ];
    const neededCm3 = Math.round(needVol * 1.5);
    const innerCm3 = Math.round((inner.wMm * inner.dMm * inner.hMm) / 1000);
    const fit = { ok: placed.length === modules.length + bays.length && fits(boxDims), innerCm3, neededCm3, clearanceMm: CLEARANCE_MM };
    // No Zoo minutes are spent (the body is our kernel's since 2026-11-13); the API's record keeps the field at 0.
    const body = { pattern: pattern.id, design: `mechanical/${design}`, kcl: `mechanical/${stem}.kcl`, parts, fit, zooMinutes: 0, outerForm: look.shell, look: lookSummary, ...(bays.length ? { unverifiedBays: bays.map(b => b.name) } : {}) };
    const fastenerIds = new Map();
    for (const s of screws)
        if (s.catalogueId)
            fastenerIds.set(s.catalogueId, (fastenerIds.get(s.catalogueId) ?? 0) + s.qty);
    const pass = fit.ok && parts.every(x => x.printable.ok);
    say(`body: ${look.shell} ${p.outerW} x ${p.outerD} x ${p.outerH} mm, ${holes.length} mounts, ${pass ? 'every check passes' : 'a check fails'}`);
    await writeFile(path.join(folder, 'engineering.json'), JSON.stringify({ stem, pattern: pattern.id, parameters: p, look, adjusted, placed, holes, windows, usb, face, body, at: new Date(now()).toISOString() }, null, 2) + '\n');
    return { state: 'done', verdict: pass ? 'pass' : 'fail', design, look: lookSummary, adjusted, summary: { body, assembly: { steps: steps.map(({ ids, ...s }) => s), fasteners: [...fastenerIds].map(([catalogueId, qty]) => ({ catalogueId, qty })) }, lineSteps } };
}
