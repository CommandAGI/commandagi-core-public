/**
 * RS-274X (Gerber X2) preview parser, read against KiCad 10's own plots (tests/workbench/fixtures/kicad/) and the
 * Gerber Layer Format Specification: the standard apertures (C, R, O, P) with their holes, aperture macros with variables
 * and expressions (primitives 1, 4, 5, 7, 20, 21, 22, and the legacy 2 and 6), aperture blocks (AB), step and repeat (SR),
 * regions (G36/G37, several contours), linear and circular interpolation (G01, G02, G03, G74, G75), dark and clear
 * polarity (LPD/LPC), aperture rotation, scale and mirror (LR, LS, LM), leading or trailing zero omission, absolute or
 * incremental coordinates, millimetres or inches, the X2 attributes (read, never drawn), and the deprecated image
 * commands (IPNEG, AS, MI, IR, SF, OF) as one transform over the whole layer. An image scaled differently in x and y is
 * refused: a circle under it is an ellipse, which this shape set cannot say. The parser returns every
 * geometry in millimetres. It throws on a construct that it does not understand and that would change the drawing: a
 * preview never passes off a part of a layer as the whole layer. It is a geometry picture, never a fabrication check.
 *
 * Shapes (all coordinates mm, `clear` marks negative polarity):
 *   { kind: 'C' | 'R' | 'O', x, y, w, h }                     a flashed circle, rectangle or obround
 *   { kind: 'line', x1, y1, x2, y2, w }                       a stroke drawn with a circular aperture
 *   { kind: 'path', points, w }                               an arc (flattened) drawn with a circular aperture
 *   { kind: 'region', points, contours }                      a filled region (`points` is the first contour)
 *   { kind: 'macro', x, y, items: [{ circle | poly, dark }] } a flash of anything else: macros, polygons, rotated shapes
 *   an aperture drawn along a stroke that is not circular is a `region` (the sweep's hull)
 */
const MM_PER_IN = 25.4;
const rad = d => d * Math.PI / 180;
const ARC_STEP = rad(3);
/** Arithmetic in macro parameters: numbers, $n, + - x X / and parentheses. */
function evaluate(expression, vars) {
    const s = expression.replace(/\s+/g, '');
    let i = 0;
    const primary = () => {
        if (s[i] === '(') {
            i++;
            const v = sum();
            if (s[i++] !== ')')
                throw Error('aperture macro: unbalanced parentheses');
            return v;
        }
        if (s[i] === '-') {
            i++;
            return -primary();
        }
        if (s[i] === '+') {
            i++;
            return primary();
        }
        if (s[i] === '$') {
            const m = /^\$(\d+)/.exec(s.slice(i));
            if (!m)
                throw Error('aperture macro: bad variable');
            i += m[0].length;
            return vars[Number(m[1])] ?? 0;
        }
        const m = /^\d*\.?\d+(?:[eE][-+]?\d+)?|^\d+\.?/.exec(s.slice(i));
        if (!m)
            throw Error(`aperture macro: cannot read "${s.slice(i, i + 12)}"`);
        i += m[0].length;
        return Number(m[0]);
    };
    const product = () => {
        let v = primary();
        while (s[i] === 'x' || s[i] === 'X' || s[i] === '/' || s[i] === '*') {
            const op = s[i++], r = primary();
            v = op === '/' ? v / r : v * r;
        }
        return v;
    };
    const sum = () => {
        let v = product();
        while (s[i] === '+' || s[i] === '-') {
            const op = s[i++], r = product();
            v = op === '+' ? v + r : v - r;
        }
        return v;
    };
    const v = sum();
    if (i < s.length)
        throw Error(`aperture macro: cannot read "${s.slice(i, i + 12)}"`);
    if (!Number.isFinite(v))
        throw Error('aperture macro: not a finite number');
    return v;
}
function parseMacro(body) {
    const primitives = [];
    for (const raw of body.split('*')) {
        const t = raw.trim();
        if (!t || /^0(\s|$)/.test(t))
            continue;
        const a = /^\$(\d+)\s*=(.*)$/.exec(t);
        if (a) {
            primitives.push({ assign: Number(a[1]), expr: a[2] });
            continue;
        }
        const fields = t.split(',');
        if (!/^\d+$/.test(fields[0]))
            throw Error(`aperture macro: unreadable primitive "${t.slice(0, 40)}"`);
        primitives.push({ code: Number(fields[0]), args: fields.slice(1) });
    }
    return primitives;
}
const turn = (x, y, deg) => { const a = rad(deg), c = Math.cos(a), s = Math.sin(a); return [x * c - y * s, x * s + y * c]; };
const circlePoints = (cx, cy, r, n = 32) => Array.from({ length: n }, (_, k) => [cx + r * Math.cos(2 * Math.PI * k / n), cy + r * Math.sin(2 * Math.PI * k / n)]);
/** A macro instantiated with its parameters: circles and polygons around the aperture's origin, dark or clear. */
function expandMacro(primitives, params) {
    const vars = {};
    params.forEach((p, k) => { vars[k + 1] = p; });
    const items = [];
    for (const p of primitives) {
        if (p.assign !== undefined) {
            vars[p.assign] = evaluate(p.expr, vars);
            continue;
        }
        const v = p.args.map(a => evaluate(a, vars)), dark = v[0] === 1;
        const rot = (pts, deg) => deg ? pts.map(([x, y]) => turn(x, y, deg)) : pts;
        switch (p.code) {
            case 1: { // circle: exposure, diameter, cx, cy, [rotation]
                const [cx, cy] = turn(v[2], v[3], v[4] ?? 0);
                items.push({ circle: { cx, cy, r: v[1] / 2 }, dark });
                break;
            }
            case 2:
            case 20: { // vector line: exposure, width, x1, y1, x2, y2, rotation
                const [x1, y1, x2, y2] = v.slice(2, 6), dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1, nx = -dy / len * v[1] / 2, ny = dx / len * v[1] / 2;
                items.push({ poly: rot([[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]], v[6] ?? 0), dark });
                break;
            }
            case 21: { // center line: exposure, width, height, cx, cy, rotation
                const [w, h, cx, cy] = v.slice(1, 5);
                items.push({ poly: rot([[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]], v[5] ?? 0), dark });
                break;
            }
            case 22: { // lower-left line (deprecated): exposure, width, height, x, y, rotation
                const [w, h, x, y] = v.slice(1, 5);
                items.push({ poly: rot([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], v[5] ?? 0), dark });
                break;
            }
            case 4: { // outline: exposure, vertices, x0, y0, x1, y1 … xn, yn, rotation
                const n = v[1], pts = [];
                for (let k = 0; k <= n; k++)
                    pts.push([v[2 + 2 * k], v[3 + 2 * k]]);
                items.push({ poly: rot(pts.slice(0, -1), v[3 + 2 * n] ?? 0), dark });
                break;
            }
            case 5: { // polygon: exposure, vertices, cx, cy, diameter, rotation
                const n = v[1], [cx, cy, d] = v.slice(2, 5), pts = Array.from({ length: n }, (_, k) => [cx + d / 2 * Math.cos(2 * Math.PI * k / n), cy + d / 2 * Math.sin(2 * Math.PI * k / n)]);
                items.push({ poly: rot(pts, v[5] ?? 0), dark });
                break;
            }
            case 6: { // moiré (deprecated): cx, cy, outer diameter, ring thickness, gap, max rings, crosshair thickness, length, rotation
                const [cx, cy, od, thick, gap, rings, ct, cl] = v, rotDeg = v[8] ?? 0;
                let r = od / 2;
                for (let k = 0; k < rings && r > 0; k++) {
                    const inner = Math.max(0, r - thick);
                    items.push({ circle: { cx: turn(cx, cy, rotDeg)[0], cy: turn(cx, cy, rotDeg)[1], r }, dark: true });
                    if (inner > 0)
                        items.push({ circle: { cx: turn(cx, cy, rotDeg)[0], cy: turn(cx, cy, rotDeg)[1], r: inner }, dark: false });
                    r = inner - gap;
                }
                for (const [w, h] of [[cl, ct], [ct, cl]])
                    items.push({ poly: rot([[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]], rotDeg), dark: true });
                break;
            }
            case 7: { // thermal: cx, cy, outer diameter, inner diameter, gap, rotation
                const [cx, cy, od, id, gap] = v, rotDeg = v[5] ?? 0, ro = od / 2, ri = id / 2, half = gap / 2;
                for (let q = 0; q < 4; q++) {
                    const a0 = q * Math.PI / 2 + Math.asin(Math.min(1, half / ro)), a1 = (q + 1) * Math.PI / 2 - Math.asin(Math.min(1, half / ro)), steps = 12, pts = [];
                    for (let k = 0; k <= steps; k++) {
                        const a = a0 + (a1 - a0) * k / steps;
                        pts.push([cx + ro * Math.cos(a), cy + ro * Math.sin(a)]);
                    }
                    const b0 = q * Math.PI / 2 + Math.asin(Math.min(1, half / ri)), b1 = (q + 1) * Math.PI / 2 - Math.asin(Math.min(1, half / ri));
                    for (let k = steps; k >= 0; k--) {
                        const a = b0 + (b1 - b0) * k / steps;
                        pts.push([cx + ri * Math.cos(a), cy + ri * Math.sin(a)]);
                    }
                    items.push({ poly: rot(pts, rotDeg), dark: true });
                }
                break;
            }
            default:
                throw Error(`aperture macro primitive ${p.code} is not supported`);
        }
    }
    return items;
}
/**
 * One shape under the deprecated image commands' transform: axis select (AS swaps x and y), mirror (MI: A1 negates x, B1
 * negates y), rotation (IR, counter-clockwise), scale (SF, one factor for both axes), then offset (OF, in the file's
 * units). A rectangle or obround turns with the image; a circle's width and height stay equal.
 */
function placeShape(s, t) {
    const place = ([px, py]) => {
        let x = t.swap ? py : px, y = t.swap ? px : py;
        if (t.mirror.includes('X'))
            x = -x;
        if (t.mirror.includes('Y'))
            y = -y;
        if (t.rotation)
            [x, y] = turn(x, y, t.rotation);
        return [x * t.scale + t.dx, y * t.scale + t.dy];
    };
    const k = t.scale, quarter = t.swap || t.rotation % 180 !== 0;
    if (s.kind === 'line') {
        const [[x1, y1], [x2, y2]] = [place([s.x1, s.y1]), place([s.x2, s.y2])];
        return { ...s, x1, y1, x2, y2, w: s.w * k };
    }
    if (s.kind === 'path')
        return { ...s, points: s.points.map(place), w: s.w * k };
    if (s.kind === 'region')
        return { ...s, points: s.points.map(place), contours: (s.contours ?? [s.points]).map(c => c.map(place)) };
    if (s.kind === 'macro')
        return { ...s, items: s.items.map(it => {
                if (it.circle) {
                    const [cx, cy] = place([it.circle.cx, it.circle.cy]);
                    return { ...it, circle: { cx, cy, r: it.circle.r * k } };
                }
                return { ...it, poly: it.poly.map(place) };
            }) };
    const [x, y] = place([s.x, s.y]), [w, h] = quarter ? [s.h * k, s.w * k] : [s.w * k, s.h * k];
    return { ...s, x, y, w, h, ...(s.hole ? { hole: s.hole * k } : {}) };
}
/** Where an aperture's transformation leaves a point: mirrored (LM), then rotated (LR), then scaled (LS). */
const transform = (t, x, y) => { let px = x, py = y; if (t.mirror.includes('X'))
    px = -px; if (t.mirror.includes('Y'))
    py = -py; if (t.rotation)
    [px, py] = turn(px, py, t.rotation); return [px * t.scale, py * t.scale]; };
const identity = t => t.scale === 1 && !t.rotation && !t.mirror;
/** An aperture's items (circle/poly around its origin), untransformed. */
function apertureItems(a) {
    if (a.items)
        return a.items;
    if (a.kind === 'C')
        return [{ circle: { cx: 0, cy: 0, r: a.w / 2 }, dark: true }];
    if (a.kind === 'R')
        return [{ poly: [[-a.w / 2, -a.h / 2], [a.w / 2, -a.h / 2], [a.w / 2, a.h / 2], [-a.w / 2, a.h / 2]], dark: true }];
    if (a.kind === 'O') {
        // A capsule along its longer side: two half circles joined by straight sides.
        const long = Math.max(a.w, a.h), short = Math.min(a.w, a.h), r = short / 2, c = long / 2 - r, pts = [];
        for (let k = 0; k <= 16; k++) {
            const t = -Math.PI / 2 + Math.PI * k / 16;
            pts.push([c + r * Math.cos(t), r * Math.sin(t)]);
        }
        for (let k = 0; k <= 16; k++) {
            const t = Math.PI / 2 + Math.PI * k / 16;
            pts.push([-c + r * Math.cos(t), r * Math.sin(t)]);
        }
        return [{ poly: a.h > a.w ? pts.map(([px, py]) => [-py, px]) : pts, dark: true }];
    }
    if (a.kind === 'P') {
        const n = a.vertices, pts = Array.from({ length: n }, (_, k) => turn(a.w / 2 * Math.cos(2 * Math.PI * k / n), a.w / 2 * Math.sin(2 * Math.PI * k / n), a.rotation ?? 0));
        return [{ poly: pts, dark: true }];
    }
    throw Error(`unsupported aperture ${a.kind}`);
}
export function parseGerber(text) {
    if (text.length > 16e6)
        throw Error('gerber exceeds preview limit');
    let format = null, unit = null;
    const apertures = new Map(), macros = new Map(), blocks = new Map(), attributes = {}, warnings = [];
    let shapes = [];
    let dmode = 2, x = 0, y = 0, current = null, mode = 'linear', quadrant = 'multi', clear = false, incremental = false;
    let region = null, contour = null, aperturePlacement = { scale: 1, rotation: 0, mirror: '' };
    const image = { swap: false, mirror: '', rotation: 0, scale: 1, dx: 0, dy: 0, negative: false };
    let blockName = null, blockShapes = null, blockStack = [];
    let repeat = null;
    const scale = () => unit === 'in' ? MM_PER_IN : 1;
    const need = what => { if (!format)
        throw Error(`gerber: ${what} before the coordinate format (%FS)`); if (!unit)
        throw Error(`gerber: ${what} before the units (%MO)`); };
    const bump = () => { if (shapes.length > 200000)
        throw Error('too many Gerber elements'); };
    /** Coordinates as written → mm. */
    function number(str, digits) {
        const neg = str.startsWith('-'), sign = neg ? -1 : 1;
        let d = str.replace(/^[-+]/, '');
        if (d.includes('.'))
            return sign * Number(d) * scale();
        const total = format.int + format.dec;
        if (format.zeros === 'T')
            d = d.padEnd(total, '0');
        return sign * Number(d) / 10 ** format.dec * scale();
    }
    const push = s => { if (clear)
        s.clear = true; (blockShapes ?? shapes).push(s); bump(); };
    const flashItems = (items, ox, oy) => push({ kind: 'macro', x: ox, y: oy, items: items.map(it => it.circle ? { circle: { cx: ox + it.circle.cx, cy: oy + it.circle.cy, r: it.circle.r }, dark: it.dark } : { poly: it.poly.map(([px, py]) => [ox + px, oy + py]), dark: it.dark }) });
    function flash(ox, oy) {
        if (!current)
            throw Error('flash without aperture');
        const a = current;
        if (a.block) {
            for (const s of a.block)
                (blockShapes ?? shapes).push(clear ? { ...shiftShape(s, ox, oy), clear: true } : shiftShape(s, ox, oy));
            bump();
            return;
        }
        const t = aperturePlacement;
        if (!a.items && identity(t) && ['C', 'R', 'O'].includes(a.kind)) {
            push({ kind: a.kind, x: ox, y: oy, w: a.w, h: a.h, ...(a.hole ? { hole: a.hole } : {}) });
            return;
        }
        flashItems(apertureItems(a).map(it => it.circle ? { circle: { cx: transform(t, it.circle.cx, it.circle.cy)[0], cy: transform(t, it.circle.cx, it.circle.cy)[1], r: it.circle.r * t.scale }, dark: it.dark } : { poly: it.poly.map(([px, py]) => transform(t, px, py)), dark: it.dark }), ox, oy);
    }
    /** A stroke from (x0, y0) to (x1, y1), or along a flattened arc, with the current aperture. */
    function stroke(points) {
        if (!current)
            throw Error('draw without aperture');
        if (current.kind === 'C' && !current.items && !current.block) {
            const w = current.w * aperturePlacement.scale;
            if (points.length === 2)
                push({ kind: 'line', x1: points[0][0], y1: points[0][1], x2: points[1][0], y2: points[1][1], w });
            else
                push({ kind: 'path', points, w });
            return;
        }
        // A non-circular aperture swept along a stroke: the hull of it at every step, as one region.
        const outlines = apertureItems(current).map(it => it.poly ? it.poly.map(([px, py]) => transform(aperturePlacement, px, py)) : circlePoints(it.circle.cx, it.circle.cy, it.circle.r * aperturePlacement.scale));
        for (let k = 0; k + 1 < points.length; k++) {
            const hull = convexHull(outlines.flatMap(poly => [...poly.map(([px, py]) => [points[k][0] + px, points[k][1] + py]), ...poly.map(([px, py]) => [points[k + 1][0] + px, points[k + 1][1] + py])]));
            push({ kind: 'region', points: hull, contours: [hull] });
        }
    }
    function arcPoints(x0, y0, x1, y1, i, j) {
        let cx, cy;
        if (quadrant === 'multi') {
            cx = x0 + i;
            cy = y0 + j;
        }
        else {
            // Single-quadrant (G74, deprecated): the offsets carry no sign; the centre is the one that makes a quarter turn at most.
            const clockwise = mode === 'cw';
            let best = null;
            for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
                const ccx = x0 + sx * Math.abs(i), ccy = y0 + sy * Math.abs(j), r0 = Math.hypot(x0 - ccx, y0 - ccy), r1 = Math.hypot(x1 - ccx, y1 - ccy), sweep = sweepOf(x0, y0, x1, y1, ccx, ccy, clockwise);
                const score = Math.abs(r0 - r1) + (sweep > Math.PI / 2 + 1e-9 ? 1e3 : 0);
                if (!best || score < best.score)
                    best = { score, cx: ccx, cy: ccy };
            }
            cx = best.cx;
            cy = best.cy;
        }
        const clockwise = mode === 'cw', r = Math.hypot(x0 - cx, y0 - cy);
        let sweep = sweepOf(x0, y0, x1, y1, cx, cy, clockwise);
        if (sweep === 0 && x0 === x1 && y0 === y1 && quadrant === 'multi')
            sweep = 2 * Math.PI;
        const n = Math.max(2, Math.ceil(sweep / ARC_STEP)), a0 = Math.atan2(y0 - cy, x0 - cx), sign = clockwise ? -1 : 1, pts = [[x0, y0]];
        for (let k = 1; k < n; k++)
            pts.push([cx + r * Math.cos(a0 + sign * sweep * k / n), cy + r * Math.sin(a0 + sign * sweep * k / n)]);
        pts.push([x1, y1]);
        return pts;
    }
    const commands = text.replace(/\r/g, '').split(/(%[^%]*%)/);
    const tokens = [];
    for (const part of commands) {
        if (part.startsWith('%'))
            tokens.push({ ext: part.slice(1, -1) });
        else
            for (const t of part.split('*'))
                tokens.push({ word: t.replace(/\s/g, '') });
    }
    for (const tok of tokens) {
        if (tok.ext !== undefined) {
            if (tok.ext.startsWith('AM')) {
                const [name, ...rest] = tok.ext.slice(2).split('*');
                if (!name.trim())
                    throw Error('an aperture macro without a name');
                macros.set(name.trim(), parseMacro(rest.join('*')));
                continue;
            }
            for (const block of tok.ext.split('*').map(b => b.trim()).filter(Boolean)) {
                const c = block.slice(0, 2);
                if (c === 'FS') {
                    const m = block.match(/^FS([LTD])([AI])X(\d)(\d)Y(\d)(\d)$/);
                    if (!m)
                        throw Error('unsupported or absent coordinate format');
                    if (m[3] !== m[5] || m[4] !== m[6])
                        throw Error('only equal X and Y coordinate formats are supported');
                    format = { zeros: m[1] === 'T' ? 'T' : 'L', int: Number(m[3]), dec: Number(m[4]) };
                    incremental = m[2] === 'I';
                }
                else if (c === 'MO') {
                    unit = /^MOIN$/.test(block) ? 'in' : /^MOMM$/.test(block) ? 'mm' : null;
                    if (!unit)
                        throw Error(`unknown unit ${block}`);
                }
                else if (c === 'AD') {
                    const m = block.match(/^ADD(\d+)([A-Za-z_.$][\w.$]*)(?:,(.*))?$/);
                    if (!m)
                        throw Error(`unreadable aperture definition ${block.slice(0, 40)}`);
                    need('an aperture');
                    const code = Number(m[1]);
                    if (code < 10)
                        throw Error('aperture numbers start at D10');
                    const args = (m[3] ?? '').split('X').filter(s => s !== '').map(Number), k = scale();
                    if (args.some(v => !Number.isFinite(v)))
                        throw Error('invalid aperture');
                    if (['C', 'R', 'O', 'P'].includes(m[2])) {
                        if (args.length < 1 || args[0] <= 0 && m[2] !== 'C')
                            throw Error('invalid aperture');
                        if (m[2] === 'C')
                            apertures.set(code, { kind: 'C', w: args[0] * k, h: args[0] * k, ...(args[1] ? { hole: args[1] * k } : {}) });
                        else if (m[2] === 'P')
                            apertures.set(code, { kind: 'P', w: args[0] * k, h: args[0] * k, vertices: args[1], rotation: args[2] ?? 0 });
                        else
                            apertures.set(code, { kind: m[2], w: args[0] * k, h: (args[1] ?? args[0]) * k, ...(args[2] ? { hole: args[2] * k } : {}) });
                    }
                    else {
                        const macro = macros.get(m[2]);
                        if (!macro)
                            throw Error(`undefined aperture macro ${m[2]}`);
                        // Macro dimensions are in the file's units: scale after expansion.
                        const items = expandMacro(macro, args).map(it => it.circle ? { circle: { cx: it.circle.cx * k, cy: it.circle.cy * k, r: it.circle.r * k }, dark: it.dark } : { poly: it.poly.map(([px, py]) => [px * k, py * k]), dark: it.dark });
                        apertures.set(code, { kind: 'macro', items });
                    }
                }
                else if (c === 'AB') {
                    const m = block.match(/^ABD(\d+)$/);
                    if (m) {
                        blockStack.push({ name: blockName, shapes: blockShapes });
                        blockName = Number(m[1]);
                        blockShapes = [];
                    }
                    else {
                        if (blockName === null)
                            throw Error('AB closes no aperture block');
                        apertures.set(blockName, { kind: 'block', block: blockShapes });
                        const outer = blockStack.pop();
                        blockName = outer.name;
                        blockShapes = outer.shapes;
                    }
                }
                else if (c === 'SR') {
                    const m = block.match(/^SR(?:X(\d+)Y(\d+)I([-\d.]+)J([-\d.]+))?$/);
                    if (!m)
                        throw Error('unreadable step and repeat');
                    if (repeat) {
                        const inner = (blockShapes ?? shapes), made = inner.splice(repeat.start);
                        for (let ix = 0; ix < repeat.nx; ix++)
                            for (let iy = 0; iy < repeat.ny; iy++)
                                for (const s of made)
                                    inner.push(shiftShape(s, ix * repeat.dx, iy * repeat.dy));
                        bump();
                        repeat = null;
                    }
                    if (m[1])
                        repeat = { nx: Number(m[1]), ny: Number(m[2]), dx: Number(m[3]) * scale(), dy: Number(m[4]) * scale(), start: (blockShapes ?? shapes).length };
                }
                else if (c === 'LP') {
                    clear = block === 'LPC';
                    if (!/^LP[CD]$/.test(block))
                        throw Error(`unknown polarity ${block}`);
                }
                else if (c === 'LM')
                    aperturePlacement = { ...aperturePlacement, mirror: block.slice(2).replace(/^N$/, '').replace(/^XY$/, 'XY') };
                else if (c === 'LR')
                    aperturePlacement = { ...aperturePlacement, rotation: Number(block.slice(2)) };
                else if (c === 'LS')
                    aperturePlacement = { ...aperturePlacement, scale: Number(block.slice(2)) };
                else if (c === 'TF' || c === 'TA' || c === 'TO' || c === 'TD') {
                    if (c === 'TF') {
                        const [k, ...v] = block.slice(3).split(',');
                        attributes[k] = v.join(',');
                    }
                }
                else if (c === 'IP') {
                    if (block === 'IPNEG')
                        image.negative = true;
                    else if (block !== 'IPPOS')
                        throw Error(`unknown image polarity ${block}`);
                }
                // The deprecated image commands: one transform over the whole layer (what LM, LR and LS do to one aperture).
                else if (c === 'AS') {
                    const m = block.match(/^ASA([XY])B([XY])$/);
                    if (!m || m[1] === m[2])
                        throw Error(`unreadable axis select ${block}`);
                    image.swap = m[1] === 'Y';
                }
                else if (c === 'MI') {
                    const m = block.match(/^MI(?:A([01]))?(?:B([01]))?$/);
                    if (!m || (!m[1] && !m[2]))
                        throw Error(`unreadable mirror image ${block}`);
                    image.mirror = `${m[1] === '1' ? 'X' : ''}${m[2] === '1' ? 'Y' : ''}`;
                }
                else if (c === 'IR') {
                    const m = block.match(/^IR(\d+)$/);
                    if (!m || ![0, 90, 180, 270].includes(Number(m[1])))
                        throw Error(`image rotation ${block.slice(2)}° is not 0, 90, 180 or 270`);
                    image.rotation = Number(m[1]);
                }
                else if (c === 'SF') {
                    const m = block.match(/^SFA([-+\d.]+)B([-+\d.]+)$/);
                    if (!m || !(Number(m[1]) > 0) || Number(m[1]) !== Number(m[2]))
                        throw Error(`unreadable or non-uniform scale factor ${block}; a circle scaled differently in x and y is not a circle`);
                    image.scale = Number(m[1]);
                }
                else if (c === 'OF') {
                    const m = block.match(/^OFA([-+\d.]+)B([-+\d.]+)$/);
                    if (!m)
                        throw Error(`unreadable offset ${block}`);
                    image.dx = Number(m[1]) * scale();
                    image.dy = Number(m[2]) * scale();
                }
                else if (['IN', 'LN', 'IJ', 'KO', 'ICLN'].includes(c))
                    warnings.push(`ignored: ${block.slice(0, 40)}`);
                else
                    throw Error(`unsupported command %${block.slice(0, 40)}%`);
            }
            continue;
        }
        let word = tok.word;
        if (!word || /^G0?4/.test(word) || /^M0?2$/.test(word) || /^M0?0$/.test(word))
            continue;
        // A word may carry a G code before its coordinates and D code: G01X…Y…D01.
        let g = null;
        const gm = word.match(/^G0?(\d+)/);
        if (gm) {
            g = Number(gm[1]);
            word = word.slice(gm[0].length);
            if (g === 1)
                mode = 'linear';
            else if (g === 2)
                mode = 'cw';
            else if (g === 3)
                mode = 'ccw';
            else if (g === 74)
                quadrant = 'single';
            else if (g === 75)
                quadrant = 'multi';
            else if (g === 70)
                unit = 'in';
            else if (g === 71)
                unit = 'mm';
            else if (g === 90)
                incremental = false;
            else if (g === 91)
                incremental = true;
            else if (g === 36) {
                region = [];
                contour = null;
                continue;
            }
            else if (g === 37) {
                if (contour && contour.length > 1)
                    region.push(contour);
                else if (contour)
                    warnings.push('a region contour of one point was dropped');
                const gathered = region.filter(c => c.length > 2);
                if (gathered.length)
                    push({ kind: 'region', points: gathered[0], contours: gathered });
                region = null;
                contour = null;
                continue;
            }
            else if (g === 54 || g === 55) { /* deprecated tool select prefix */ }
            else if (![1, 2, 3, 74, 75, 70, 71, 90, 91, 54, 55].includes(g))
                throw Error(`unsupported G${g}`);
        }
        if (!word)
            continue;
        const dm = word.match(/^D0*(\d+)$/);
        if (dm && Number(dm[1]) >= 10) {
            const a = apertures.get(Number(dm[1]));
            if (!a)
                throw Error(`undefined aperture D${dm[1]}`);
            current = a;
            continue;
        }
        const m = word.match(/^(?:X([-+]?[\d.]+))?(?:Y([-+]?[\d.]+))?(?:I([-+]?[\d.]+))?(?:J([-+]?[\d.]+))?(?:D0*([123]))?$/);
        if (!m) {
            if (/^[MND]\d*/.test(word) && word.length < 2)
                continue;
            throw Error(`unreadable Gerber word "${word.slice(0, 60)}"`);
        }
        need('a coordinate');
        const nx = m[1] !== undefined ? incremental ? x + number(m[1]) : number(m[1]) : x, ny = m[2] !== undefined ? incremental ? y + number(m[2]) : number(m[2]) : y;
        const oi = m[3] !== undefined ? number(m[3]) : 0, oj = m[4] !== undefined ? number(m[4]) : 0;
        if (m[5])
            dmode = Number(m[5]);
        if (dmode === 1) {
            const points = mode === 'linear' ? [[x, y], [nx, ny]] : arcPoints(x, y, nx, ny, oi, oj);
            if (region) {
                if (!contour)
                    contour = [points[0]];
                contour.push(...points.slice(1));
            }
            else
                stroke(points);
        }
        else if (dmode === 2) {
            if (region) {
                if (contour && contour.length > 1)
                    region.push(contour);
                contour = [[nx, ny]];
            }
        }
        else if (dmode === 3) {
            if (region)
                throw Error('a flash inside a region');
            flash(nx, ny);
        }
        x = nx;
        y = ny;
    }
    if (region)
        throw Error('unclosed region');
    if (repeat)
        throw Error('unclosed step and repeat');
    if (blockShapes)
        throw Error('unclosed aperture block');
    // The image commands were read before the shapes they move: apply them now, to every shape, in the order the commands'
    // names put them: axis select, mirror, rotation, scale, offset. Then a negative image: the shape set's extents dark,
    // everything drawn in it clear.
    if (image.swap || image.mirror || image.rotation || image.scale !== 1 || image.dx || image.dy)
        shapes = shapes.map(s => placeShape(s, image));
    if (image.negative && shapes.length) {
        const b = boundsOf(shapes);
        const field = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];
        shapes = [{ kind: 'region', points: field, contours: [field] }, ...shapes.map(s => ({ ...s, clear: !s.clear }))];
        warnings.push('a negative image (IPNEG): shown as its extents dark, over what the file draws');
    }
    return { shapes, warnings, units: 'mm', bounds: boundsOf(shapes), attributes, ...(image.negative ? { negative: true } : {}) };
}
const sweepOf = (x0, y0, x1, y1, cx, cy, clockwise) => {
    const a0 = Math.atan2(y0 - cy, x0 - cx), a1 = Math.atan2(y1 - cy, x1 - cx);
    let d = clockwise ? a0 - a1 : a1 - a0;
    while (d < 0)
        d += 2 * Math.PI;
    while (d >= 2 * Math.PI)
        d -= 2 * Math.PI;
    return d;
};
function convexHull(points) {
    const p = points.map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3)
        return p;
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), lower = [], upper = [];
    for (const q of p) {
        while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0)
            lower.pop();
        lower.push(q);
    }
    for (const q of p.reverse()) {
        while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0)
            upper.pop();
        upper.push(q);
    }
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}
/** A copy of a shape moved by (dx, dy): step and repeat, aperture blocks. */
function shiftShape(s, dx, dy) {
    const move = ([px, py]) => [px + dx, py + dy], out = { ...s };
    if (s.x !== undefined) {
        out.x = s.x + dx;
        out.y = s.y + dy;
    }
    if (s.kind === 'line') {
        out.x1 = s.x1 + dx;
        out.y1 = s.y1 + dy;
        out.x2 = s.x2 + dx;
        out.y2 = s.y2 + dy;
    }
    if (s.points)
        out.points = s.points.map(move);
    if (s.contours)
        out.contours = s.contours.map(c => c.map(move));
    if (s.items)
        out.items = s.items.map(it => it.circle ? { circle: { ...it.circle, cx: it.circle.cx + dx, cy: it.circle.cy + dy }, dark: it.dark } : { poly: it.poly.map(move), dark: it.dark });
    return out;
}
/** The rectangle every shape lies within (mm), or null for an empty layer. */
export function boundsOf(shapes) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (x, y, pad = 0) => { x0 = Math.min(x0, x - pad); y0 = Math.min(y0, y - pad); x1 = Math.max(x1, x + pad); y1 = Math.max(y1, y + pad); };
    for (const s of shapes) {
        if (s.kind === 'line') {
            add(s.x1, s.y1, s.w / 2);
            add(s.x2, s.y2, s.w / 2);
        }
        else if (s.kind === 'path')
            for (const [px, py] of s.points)
                add(px, py, s.w / 2);
        else if (s.kind === 'region')
            for (const c of s.contours ?? [s.points])
                for (const [px, py] of c)
                    add(px, py);
        else if (s.kind === 'macro') {
            for (const it of s.items) {
                if (!it.dark)
                    continue;
                if (it.circle) {
                    add(it.circle.cx, it.circle.cy, it.circle.r);
                }
                else
                    for (const [px, py] of it.poly)
                        add(px, py);
            }
        }
        else {
            add(s.x - s.w / 2, s.y - s.h / 2);
            add(s.x + s.w / 2, s.y + s.h / 2);
        }
    }
    return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}
/**
 * Excellon drill files (the Gerber X2 comments and KiCad, Altium, Eagle, EasyEDA flavours): metric or inch, decimal or fixed
 * format with leading or trailing zeros omitted, absolute or incremental, tools with diameters, drilled holes and slots
 * (G85 and the routed M15/G01/M16 form). Returns holes as circle shapes (mm) and slots as thick lines, with `tool`,
 * `plated` (from the X2 file function comment, else null) and the diameter table.
 */
export function parseExcellon(text) {
    if (text.length > 16e6)
        throw Error('drill file exceeds preview limit');
    let unit = 'mm', zeros = 'L', int = 3, dec = 3, incremental = false, header = true, tool = null, plated = null, routing = false, down = false, mode = 0, x = 0, y = 0;
    const tools = new Map(), shapes = [], warnings = [], attributes = {};
    const toMm = () => unit === 'in' ? MM_PER_IN : 1;
    const num = s => {
        const sign = s.startsWith('-') ? -1 : 1, d = s.replace(/^[-+]/, '');
        if (d.includes('.'))
            return sign * Number(d) * toMm();
        const total = int + dec, digits = zeros === 'T' ? d.padEnd(total, '0') : d.padStart(total, '0');
        return sign * Number(digits) / 10 ** dec * toMm();
    };
    for (const raw of text.replace(/\r/g, '').split('\n')) {
        let line = raw.trim();
        if (!line)
            continue;
        if (line.startsWith(';')) {
            const f = /^;\s*(?:#@!\s*)?TF\.FileFunction,(.*)$/.exec(line);
            if (f) {
                attributes.FileFunction = f[1];
                plated = /NonPlated|NPTH/i.test(f[1]) ? false : /Plated|PTH/i.test(f[1]) && !/MixedPlating/i.test(f[1]) ? true : null;
            }
            const fm = /FORMAT=\{(\d+|-):(\d+|-)/.exec(line);
            if (fm && fm[1] !== '-') {
                int = Number(fm[1]);
                dec = Number(fm[2]);
            }
            if (/;\s*#@!\s*TA\.AperFunction,(?:Non)?Plated/i.test(line))
                attributes.AperFunction = line.split(',').slice(1).join(',');
            continue;
        }
        if (line === '%' || line === 'M95') {
            header = false;
            continue;
        }
        if (line === 'M48') {
            header = true;
            continue;
        }
        if (/^M30$|^M00$/.test(line))
            break;
        let m;
        if ((m = /^(METRIC|INCH)(?:,\s*(LZ|TZ))?(?:,\s*(\d+)\.(\d+))?$/i.exec(line))) {
            unit = m[1].toUpperCase() === 'INCH' ? 'in' : 'mm';
            if (m[2])
                zeros = m[2].toUpperCase() === 'TZ' ? 'L' : 'T'; // LZ/TZ name the zeros kept, the omission is the other
            if (m[3]) {
                int = Number(m[3]);
                dec = Number(m[4]);
            }
            else if (unit === 'in') {
                int = 2;
                dec = 4;
            }
            else {
                int = 3;
                dec = 3;
            }
            continue;
        }
        if (/^FMAT/.test(line) || /^ICI/.test(line) || /^VER/.test(line) || /^(M71|M72)$/.test(line)) {
            if (line === 'M71')
                unit = 'mm';
            if (line === 'M72')
                unit = 'in';
            if (/^ICI,ON/.test(line))
                incremental = true;
            continue;
        }
        if (/^G90$/.test(line)) {
            incremental = false;
            continue;
        }
        if (/^G91$/.test(line)) {
            incremental = true;
            continue;
        }
        if (/^G05$/.test(line)) {
            routing = false;
            continue;
        }
        if (/^G40$|^G81$|^G93/.test(line))
            continue;
        if ((m = /^T(\d+)((?:[CFSBHZ][-+\d.]+)+)?$/.exec(line))) {
            const id = Number(m[1]);
            if (m[2] && header) {
                const c = /C([\d.]+)/.exec(m[2]);
                if (c)
                    tools.set(id, { d: Number(c[1]) * toMm() });
            }
            else if (id > 0 || m[2]) {
                if (!tools.has(id))
                    throw Error(`drill tool T${id} has no diameter`);
                tool = id;
            }
            else
                tool = null;
            routing = false;
            continue;
        }
        if (line === 'M15') {
            down = true;
            continue;
        }
        if (line === 'M16' || line === 'M17') {
            down = false;
            continue;
        }
        if (/^G00/.test(line)) {
            mode = 0;
            routing = true;
            line = line.slice(3);
        }
        else if (/^G01/.test(line)) {
            mode = 1;
            line = line.slice(3);
        }
        else if (/^G0[23]/.test(line))
            throw Error('drill file arcs are not supported');
        const slot = /^X([-+\d.]+)Y([-+\d.]+)G85X([-+\d.]+)Y([-+\d.]+)$/.exec(line);
        if (slot) {
            const t = tools.get(tool);
            if (!t)
                throw Error('a slot before a tool is selected');
            shapes.push({ kind: 'line', x1: num(slot[1]), y1: num(slot[2]), x2: num(slot[3]), y2: num(slot[4]), w: t.d, tool, ...(plated === null ? {} : { plated }) });
            continue;
        }
        const c = /^(?:X([-+\d.]+))?(?:Y([-+\d.]+))?$/.exec(line);
        if (c && (c[1] !== undefined || c[2] !== undefined)) {
            const nx = c[1] !== undefined ? incremental ? x + num(c[1]) : num(c[1]) : x, ny = c[2] !== undefined ? incremental ? y + num(c[2]) : num(c[2]) : y;
            if (routing && mode === 1 && down) {
                const t = tools.get(tool);
                if (!t)
                    throw Error('routing before a tool is selected');
                shapes.push({ kind: 'line', x1: x, y1: y, x2: nx, y2: ny, w: t.d, tool, ...(plated === null ? {} : { plated }) });
            }
            else if (!routing) {
                const t = tools.get(tool);
                if (!t)
                    throw Error('a hole before a tool is selected');
                shapes.push({ kind: 'C', x: nx, y: ny, w: t.d, h: t.d, tool, ...(plated === null ? {} : { plated }) });
            }
            x = nx;
            y = ny;
            continue;
        }
        if (header)
            continue;
        warnings.push(`not read: ${line.slice(0, 60)}`);
    }
    if (shapes.length > 200000)
        throw Error('too many drill hits');
    return { shapes, warnings, units: 'mm', bounds: boundsOf(shapes), attributes, tools: [...tools].map(([id, t]) => ({ tool: id, diameter: t.d })) };
}
