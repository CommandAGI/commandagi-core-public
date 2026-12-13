/** Conservative linear-path preview, not CAM or machine safety validation. */
/**
 * Standard modal words that the preview understands (RS274/NGC, as CAM post-processors write them). Each one either
 * leaves the programmed path as it is (units, planes, feed modes, path control, cutter/tool-length compensation: these
 * change where the TOOL is, not the programmed contour drawn), or changes how the preview reads later words. A few make
 * the position unknown until an absolute move names the axis again: moves in the machine frame (G28, G30, G53),
 * probing (G38.x), and G10 L2/L20 offset changes. The preview refuses none of them. It does not draw what it cannot
 * draw, and it says so.
 */
const MODAL = new Set([4, 10, 17, 18, 19, 20, 21, 28, 28.1, 30, 30.1, 38.2, 38.3, 38.4, 38.5, 40, 41, 42, 43, 43.1, 49, 53, 54, 55, 56, 57, 58, 59, 59.1, 59.2, 59.3, 61, 61.1, 64, 80, 90, 90.1, 91, 91.1, 92, 92.1, 93, 94, 98, 99]);
/** M words that move no axis: program flow, spindle/laser, coolant, tool change, heaters, fans, FDM settings. */
const KNOWN_M = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 17, 18, 30, 48, 49, 60, 62, 63, 64, 65, 73, 75, 76, 77, 82, 83, 84, 104, 105, 106, 107, 109, 110, 114, 115, 117, 118, 140, 141, 190, 191, 201, 203, 204, 205, 206, 207, 220, 221, 400, 486, 900]);
const AXES = 'XYZ';
/** Rotary axes (degrees, never scaled by G20). The preview carries their positions but does not draw them: it does not know the machine's rotary kinematics. */
const ROTARY = 'ABC';
/**
 * The drilling cycles of RS274/NGC as LinuxCNC runs them (G73 chip-break peck, G74 left-hand tap, G81 drill, G82
 * dwell, G83 peck, G84 tap, G85 bore, G86 bore/spindle stop, G87 back bore, G88 bore/manual out, G89 bore/dwell).
 * G76 is LinuxCNC's lathe threading cycle, and G75/G77–G79 are no RS274/NGC cycle: the preview refuses those.
 */
export const CANNED_CYCLES = Object.freeze([73, 74, 81, 82, 83, 84, 85, 86, 87, 88, 89]);
const CYCLES = new Set(CANNED_CYCLES);
/** The small clearance of a peck: G73's chip-break retract and G83's stop above the last depth (0.010 in, drawn in mm). */
export const PECK_CLEARANCE_MM = 0.254;
const WORD = /([A-Z])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/g;
/**
 * Marlin's flag parameters: `G28 X` homes X, `M18 X Y E` and `M84 X Y E` turn those steppers off. A bare axis letter
 * there names an axis and carries no value (a slicer's end code writes `M84 X Y E`). → the line with each bare letter
 * given 0, which neither command reads as a position, or the line as it was.
 */
const FLAGGED = /^(?:N\d+\s*)?(?:G0*28|M0*18|M0*84)(?![\d.])/;
const withFlags = line => FLAGGED.test(line) ? line.replace(/(^|\s)([A-Z])(?=\s|$)/g, '$1$20') : line;
/** Whether a block only turns steppers off (M18, M84 with no G word): its axis letters are steppers, never a move. */
const steppersOff = (g, m) => !g.length && m.some(v => v === 18 || v === 84);
/**
 * M100 and up are a firmware's settings in every dialect here (`M203 X500` is a rate, `M201 X1000` an acceleration, and
 * `M117 hello` a message), so their axis letters are no place to go. The M codes under 100 are CNC blocks, where an
 * axis word still moves the tool. A block with a G word is a move, whatever M it also carries.
 */
const FIRST_SETTING_M = 100;
const firmwareSetting = (g, m) => !g.length && m.some(v => v >= FIRST_SETTING_M);
const SETTING_LINE = /^(?:N\d+\s*)?M0*[1-9]\d{2}/;
/** The plane's hole axes (a, b) and its drilling axis d, as indexes into [x, y, z]: G17 XY/Z, G18 ZX/Y, G19 YZ/X. */
const planeAxes = plane => plane === 18 ? [2, 0, 1] : plane === 19 ? [1, 2, 0] : [0, 1, 2];
/**
 * A fresh canned-cycle state. `r`, `depth`, `q`, `p` and the G87 offsets stay set while cycles follow one another
 * (a hole on its own line takes the previous R and depth). The state forgets them when the motion mode leaves the cycles.
 */
const cycleState = () => ({ r: undefined, depth: undefined, q: undefined, p: undefined, i: undefined, j: undefined, k: undefined });
/**
 * One canned-cycle block as the moves it makes, from a known position (`pos`, [x, y, z] in mm). `w` is the block's
 * words; `cyc` the sticky parameters (updated in place). Distances follow the distance mode: in G91 the hole position
 * is an increment from the current one, R an increment from the drilling-axis position at the block's start and the
 * depth an increment from R; `L` repeats the hole (in G91 each repeat moves by the increment again). G98 retracts to
 * the higher of the start and R, G99 to R. -> { moves: [{ to, rapid }], end, holes: [[x, y, z]], notes } or { error }.
 */
export function cycleMoves(code, pos, w, cyc, { plane = 17, absolute = true, scale = 1, retract = 98 } = {}) {
    if (!CYCLES.has(code))
        return { error: `G${code} is not a drilling cycle this preview draws` };
    const [a, b, d] = planeAxes(plane), letter = i => AXES[i], offset = i => 'ijk'[i];
    const depthWord = w[letter(d)];
    if (depthWord !== undefined)
        cyc.depth = depthWord;
    for (const k of ['R', 'Q', 'P'])
        if (w[k] !== undefined)
            cyc[k.toLowerCase()] = w[k];
    for (const k of ['I', 'J', 'K'])
        if (w[k] !== undefined)
            cyc[k.toLowerCase()] = w[k];
    if (cyc.r === undefined)
        return { error: `G${code} has no R (retract plane)` };
    if (cyc.depth === undefined)
        return { error: `G${code} has no ${letter(d)} (hole bottom)` };
    const repeats = w.L ?? 1;
    if (!Number.isInteger(repeats) || repeats < 1)
        return { error: `G${code} L${w.L}: the repeat count must be a positive integer` };
    if ((code === 73 || code === 83) && !(cyc.q > 0))
        return { error: `G${code} needs a positive Q (peck increment)` };
    const start = pos[d];
    const r = absolute ? cyc.r * scale : start + cyc.r * scale;
    const bottom = absolute ? cyc.depth * scale : r + cyc.depth * scale;
    if (bottom > r)
        return { error: `G${code}: the hole bottom ${letter(d)}${round3(bottom)} is above the retract plane R${round3(r)}` };
    const clear = retract === 99 ? r : Math.max(r, start);
    let middle;
    if (code === 87) {
        if (cyc[offset(a)] === undefined || cyc[offset(b)] === undefined || cyc[offset(d)] === undefined)
            return { error: `G87 needs ${offset(a).toUpperCase()}, ${offset(b).toUpperCase()} (the offset to lower the bar through the hole) and ${offset(d).toUpperCase()} (the back-bore level)` };
        const kw = cyc[offset(d)];
        middle = absolute ? kw * scale : bottom + kw * scale;
        if (!(middle > bottom && middle < r))
            return { error: `G87: the back-bore level ${round3(middle)} must lie between the hole bottom and R` };
    }
    const q = (cyc.q ?? 0) * scale, delta = PECK_CLEARANCE_MM;
    const moves = [], holes = [], notes = [];
    let cur = [...pos];
    const go = (patch, rapid) => { const to = [...cur]; for (const [i, v] of Object.entries(patch))
        to[i] = v; if (to.some((v, i) => v !== cur[i]))
        moves.push({ from: cur, to, rapid }); cur = to; };
    for (let n = 0; n < repeats; n++) {
        const ha = w[letter(a)] === undefined ? cur[a] : absolute ? w[letter(a)] * scale : cur[a] + w[letter(a)] * scale;
        const hb = w[letter(b)] === undefined ? cur[b] : absolute ? w[letter(b)] * scale : cur[b] + w[letter(b)] * scale;
        // Preliminary motion: up to R if below it, across to the hole, down to R.
        if (cur[d] < r)
            go({ [d]: r }, true);
        go({ [a]: ha, [b]: hb }, true);
        go({ [d]: r }, true);
        holes.push([...cur]);
        if (code === 73 || code === 83) {
            let depth = r;
            while (depth > bottom) {
                const next = Math.max(depth - q, bottom);
                if (depth !== r)
                    go({ [d]: code === 83 ? Math.min(r, depth + delta) : depth + delta }, true);
                go({ [d]: next }, false);
                depth = next;
                if (depth > bottom)
                    go({ [d]: code === 83 ? r : depth + delta }, true);
            }
            go({ [d]: clear }, true);
        }
        else if (code === 87) {
            const oa = ha + cyc[offset(a)] * scale, ob = hb + cyc[offset(b)] * scale;
            go({ [a]: oa, [b]: ob }, true);
            go({ [d]: bottom }, true);
            go({ [a]: ha, [b]: hb }, true);
            go({ [d]: middle }, false);
            go({ [d]: bottom }, false);
            go({ [a]: oa, [b]: ob }, true);
            go({ [d]: clear }, true);
            go({ [a]: ha, [b]: hb }, true);
        }
        else {
            go({ [d]: bottom }, false);
            // Out at feed (tapping reverses, G85/G89 bore out) to R, then rapid to the clearance; else rapid straight out.
            if (code === 74 || code === 84 || code === 85 || code === 89)
                go({ [d]: r }, false);
            if (code === 88 && !notes.length)
                notes.push('G88 stops for a manual retract: drawn as a rapid out');
            go({ [d]: clear }, true);
        }
    }
    return { moves, end: cur, holes, notes };
}
/**
 * How far a program moves the tool, per axis, as the program alone can say. The host never knows the work offset, so
 * a span compares a program with itself. A frame holds coordinates that differ by a known amount: G92 stays in the
 * frame (where the tool stands is known, so its shift is too), and a move the controller alone can place (a home, a
 * probe, a change of work offset) starts a frame. A frame of G91 moves is measured from where it began, and an
 * absolute word after it starts a frame, because nothing relates the two. The assumed start is no place the tool has
 * been: a first absolute move adds its end only. G53's words are machine coordinates: their size is judged, and their
 * own span; `words` keeps the lowest and highest G53 word of each axis since its last home. → to, by, along, origin, machine, lose, loseAll, result.
 */
function extentTracker() {
    const axes = [0, 1, 2], at = [null, null, null], shift = [0, 0, 0], anchored = [false, false, false];
    const low = [null, null, null], high = [null, null, null], lowest = [null, null, null], highest = [null, null, null];
    // fromHome: whether the axis is still measured from its last home; reach: how far below and above that home it went.
    const fromHome = [false, false, false], span = {}, machine = {}, reach = {}, words = {};
    let touched = { axes: new Set(), machine: new Set(), offset: false, frame: null };
    const best = (table, i, mm, line) => { const k = AXES[i]; if (mm > (table[k]?.mm ?? 0))
        table[k] = { mm: round3(mm), line }; };
    const mark = (i, v, line) => {
        at[i] = v;
        low[i] = low[i] === null ? v : Math.min(low[i], v);
        high[i] = high[i] === null ? v : Math.max(high[i], v);
        best(span, i, high[i] - low[i], line);
        if (!fromHome[i])
            return;
        const r = reach[AXES[i]] ??= { low: 0, high: 0, lowLine: 0, highLine: 0 };
        if (v < r.low)
            Object.assign(r, { low: round3(v), lowLine: line });
        if (v > r.high)
            Object.assign(r, { high: round3(v), highLine: line });
    };
    const lose = i => { at[i] = low[i] = high[i] = null; shift[i] = 0; anchored[i] = false; fromHome[i] = false; delete reach[AXES[i]]; };
    const to = (i, v, line) => {
        touched.axes.add(i);
        if (!anchored[i]) {
            lose(i);
            anchored[i] = true;
        }
        mark(i, v + shift[i], line);
    };
    const by = (i, d, line) => {
        touched.axes.add(i);
        if (at[i] === null)
            mark(i, 0, line);
        mark(i, at[i] + d, line);
    };
    return {
        to, by, lose,
        loseAll: () => axes.forEach(lose),
        /** A move drawn from its parts (an arc's, a cycle's): an axis that stays put says nothing of it. */
        along(from, end, absolute, line) {
            for (const i of axes)
                if (end[i] !== from[i])
                    absolute ? to(i, end[i], line) : by(i, end[i] - from[i], line);
        },
        /** G92: the tool's place is now called `v`. */
        origin(i, v, line) {
            if (at[i] === null)
                mark(i, v, line);
            else
                shift[i] = at[i] - v;
            anchored[i] = true;
        },
        machine(i, v, line) {
            touched.machine.add(i);
            lowest[i] = lowest[i] === null ? v : Math.min(lowest[i], v);
            highest[i] = highest[i] === null ? v : Math.max(highest[i], v);
            best(machine, i, Math.max(Math.abs(v), highest[i] - lowest[i]), line);
            // The G53 words themselves since the last home: the machine box holds them (`words`, admission.js).
            const w = words[AXES[i]] ??= { low: v, high: v, lowLine: line, highLine: line };
            if (v < w.low)
                Object.assign(w, { low: round3(v), lowLine: line });
            if (v > w.high)
                Object.assign(w, { high: round3(v), highLine: line });
            lose(i);
        },
        /** A change of work offset: what the line's words mean now is the controller's. */
        offset() { touched.offset = true; },
        /** A work coordinate system named: whether it changes anything depends on the one in use. */
        frame(wcs) { touched.frame = wcs; },
        /** Where the axis homed: the origin of what is measured from now on. */
        home(i) {
            lose(i);
            lowest[i] = highest[i] = null;
            delete span[AXES[i]];
            delete machine[AXES[i]];
            delete words[AXES[i]];
            fromHome[i] = true;
            mark(i, 0, 0);
            anchored[i] = true;
        },
        /** What the line read since the last call: the axes it moves, in the work frame and in machine coordinates. */
        report() { const r = touched; touched = { axes: new Set(), machine: new Set(), offset: false, frame: null }; return r; },
        save: () => structuredClone({ at, shift, anchored, fromHome, low, high, lowest, highest, span, machine, reach, words }),
        load(s) {
            for (const [from, into] of [[s.at, at], [s.shift, shift], [s.anchored, anchored], [s.fromHome, fromHome], [s.low, low], [s.high, high], [s.lowest, lowest], [s.highest, highest]])
                into.splice(0, 3, ...from);
            for (const [from, into] of [[s.span, span], [s.machine, machine], [s.reach, reach], [s.words, words]]) {
                AXES.split('').forEach(k => delete into[k]);
                Object.assign(into, from);
            }
        },
        result: () => ({ span, machine, reach, words })
    };
}
const round3 = v => Math.round(v * 1000) / 1000;
/**
 * `start`: the position before the first line (a simulation forked from a moment starts where the machine was then):
 * [x, y, z] and, optionally, the rotary axes [x, y, z, a, b, c] (0 when not given).
 * -> { segments, commands, warnings, notes, executable, frame, units, assumedStart, rotary }
 *   segments  [{ from, to, line, rapid, arc?, cycle?, axes?, frame? }] in XYZ mm; `frame` is the work coordinate system
 *             the program selected before the move (none while it selects none); `axes` is { a?, b?, c? } in degrees after the
 *             move when the program names a rotary axis (a rotary-only move is a segment with from = to).
 *   warnings  what the preview does not understand (syntax, U/V/W, a refused cycle, a bad arc); one or more → not executable.
 *   notes     what it understood but does not draw exactly (compensation, machine-frame moves, an unknown position,
 *             rotary axes carried but not applied to the drawing).
 *   frame     the work coordinate system the program selects (G54…G59.3), or null when it selects none.
 *   rotary    the rotary axes the program names ('A', 'B', 'C'), in order.
 *   extents   { span: { X, Y, Z: { mm, line } }, machine: { X, Y, Z: { mm, line } }, reach: { X, Y, Z: { low, high,
 *             lowLine, highLine } }, unread: [text] }: the tool's largest reach on each axis, for the admission gate
 *             (`extentTracker`); `reach` is how far below and above its last home an axis went, while it is measured
 *             from that home. `unread` lists what leaves it unknown.
 * The preview interpolates arcs (G2/G3 with I/J/K or R, in the selected plane); an arc whose end is off its circle is a
 * warning. It expands canned cycles (G73, G74, G81–G89, `CANNED_CYCLES`) into the moves they make, in any plane.
 */
export function parseGcode(text, options) {
    if (typeof text !== 'string' || text.length > 16000000)
        throw Error('gcode exceeds 16 MB');
    const reader = gcodeReader(options);
    for (const [idx, raw] of text.split(/\r?\n/).entries())
        reader.read(raw, idx + 1);
    return reader.result();
}
/**
 * The one reading of G-code, a line at a time: `parseGcode` over a program, the admission gate over the lines of a
 * session (admission.js `lineReach`), which keeps its modes and position from line to line. read(line, n) → what the
 * line did (`{ axes, machine, offset, frame, relative }`); result() → parseGcode's answer; drain() forgets what was
 * read and keeps the state; save() and load() take a state back; lose() makes the position unknown; home(i) puts axis
 * i at the origin; place(i, v) says the controller calls the tool's place `v`; at() → the position; jog(words) reads a
 * jog, whose modes last one line. `followed`: a controller's own word settles a change of offset (place), so the
 * change leaves the tool's place and its measure standing; without it, nothing relates the words before and after.
 */
export function gcodeReader({ start = [0, 0, 0], followed = false } = {}) {
    let position = [start[0], start[1], start[2]], absolute = true, arcAbsolute = false, scale = 1, motion = 0, plane = 17, frame = null, moved = false, retract = 98, feed = null;
    const dwells = [];
    let rot = [start[3] ?? 0, start[4] ?? 0, start[5] ?? 0], cyc = cycleState();
    const segments = [], warnings = [], notes = [], commands = [], rotaryNamed = new Set(), unread = [], reach = extentTracker();
    // A warning about motion leaves the program's extents unread; one about a firmware setting does not (`setting`).
    const warn = text => { warnings.push(text); unread.push(text); };
    const note = (n, text) => { if (notes.length < 50)
        notes.push(`line ${n}: ${text}`); };
    const unknown = () => [null, null, null];
    const axesOf = () => { const o = {}; for (const [i, k] of [...ROTARY].entries())
        if (rotaryNamed.has(k) && rot[i] !== null)
            o[k.toLowerCase()] = rot[i]; return o; };
    const readLine = (raw, n) => {
        const line = withFlags(raw.replace(/\([^)]*\)/g, '').split(';')[0].trim().toUpperCase());
        if (!line || line === '%')
            return;
        const words = [...line.matchAll(WORD)];
        const residual = line.replace(WORD, '').trim();
        if (residual || !words.length) {
            // M117 and its kind carry free text. It is no motion, so the position stands.
            if (SETTING_LINE.test(line)) {
                warnings.push(`line ${n}: invalid syntax`);
                return;
            }
            warn(`line ${n}: invalid syntax`);
            position = unknown();
            return;
        }
        const g = [], m = [], w = {};
        let bad = false;
        for (const [, key, num] of words) {
            const v = Number(num);
            if (!Number.isFinite(v)) {
                warn(`line ${n}: invalid number`);
                bad = true;
            }
            else if (key === 'G')
                g.push(v);
            else if (key === 'M')
                m.push(v);
            else if (key in w) {
                warn(`line ${n}: duplicate ${(AXES + ROTARY).includes(key) ? 'axis' : 'word'} ${key}`);
                bad = true;
            }
            else
                w[key] = v;
        }
        if (bad) {
            position = unknown();
            return;
        }
        commands.push(line);
        for (const v of m)
            if (!KNOWN_M.has(v))
                (v >= FIRST_SETTING_M ? warnings.push(`line ${n}: M${v} unsupported`) : warn(`line ${n}: M${v} unsupported`));
        // A program's end goes back to G54 (RS274/NGC, GRBL).
        if (m.includes(2) || m.includes(30))
            reach.frame('G54');
        if (steppersOff(g, m) || firmwareSetting(g, m))
            return;
        for (const k of Object.keys(w))
            if (!'XYZABCIJKRFSTHDPQLEN'.includes(k)) {
                warn(`line ${n}: ${k} unsupported${'UVW'.includes(k) ? ' (the parallel linear axes U, V and W are not drawn)' : ''}`);
                bad = true;
            }
        let nonModal = null;
        for (const v of g) {
            if (v === 0 || v === 1 || v === 2 || v === 3) {
                motion = v;
                cyc = cycleState();
            }
            else if (CYCLES.has(v)) {
                if (!CYCLES.has(motion))
                    cyc = cycleState();
                motion = v;
            }
            else if (v === 80) {
                if (CYCLES.has(motion))
                    motion = null;
                cyc = cycleState();
            }
            else if (v === 98 || v === 99)
                retract = v;
            else if (v === 20)
                scale = 25.4;
            else if (v === 21)
                scale = 1;
            else if (v === 90)
                absolute = true;
            else if (v === 91)
                absolute = false;
            else if (v === 90.1)
                arcAbsolute = true;
            else if (v === 91.1)
                arcAbsolute = false;
            else if (v === 17 || v === 18 || v === 19)
                plane = v;
            else if (v >= 54 && v <= 59.3 && MODAL.has(v)) {
                const wcs = `G${v}`;
                reach.frame(wcs);
                if (frame && frame !== wcs && moved && !followed) {
                    note(n, `${wcs} after moves in ${frame}: the offset between them is the controller's, so the position is unknown until an absolute move`);
                    position = unknown();
                    reach.loseAll();
                }
                frame = wcs;
            }
            else if (v === 41 || v === 42)
                note(n, `G${v} cutter compensation: the programmed contour is drawn, not the tool center`);
            else if (v === 43) {
                reach.offset();
                note(n, `G43 tool length offset${w.H !== undefined ? ` H${w.H}` : ''}: Z is drawn as programmed`);
            }
            else if (v === 43.1 || v === 49)
                reach.offset();
            else if ([4, 10, 28, 28.1, 30, 30.1, 53, 92, 92.1, 38.2, 38.3, 38.4, 38.5].includes(v))
                nonModal = v;
            else if (v === 29) {
                // Bed levelling: the preview cannot follow it, and the tool ends where the program's next word says.
                warnings.push(`line ${n}: G${v} unsupported; subsequent position unknown`);
                bad = true;
            }
            else if (v >= 73 && v <= 89) {
                warn(`line ${n}: G${v} ${v === 76 ? 'threading cycle (lathe)' : 'is no drilling cycle'} not drawn; subsequent position unknown`);
                bad = true;
            }
            else if (!MODAL.has(v)) {
                warn(`line ${n}: G${v} unsupported; subsequent position unknown`);
                bad = true;
            }
        }
        if (bad) {
            position = unknown();
            return;
        }
        // The commanded feed is modal (mm/min; in inches under G20); G4 dwells P (or S) seconds.
        if (Number.isFinite(w.F) && w.F > 0)
            feed = w.F * scale;
        if (nonModal === 4)
            dwells.push({ line: n, seconds: Number.isFinite(w.P) && w.P > 0 ? w.P : Number.isFinite(w.S) && w.S > 0 ? w.S : 0 });
        const named = [...AXES].filter(k => w[k] !== undefined), namedRot = [...ROTARY].filter(k => w[k] !== undefined);
        for (const k of namedRot)
            if (!rotaryNamed.has(k)) {
                rotaryNamed.add(k);
                note(n, `rotary axis ${k} (degrees) is carried, not drawn: the path is shown in X, Y and Z as programmed, not wrapped by the machine's rotary kinematics`);
            }
        const axisIndex = k => AXES.indexOf(k);
        const go = k => absolute ? reach.to(axisIndex(k), w[k] * scale, n) : reach.by(axisIndex(k), w[k] * scale, n);
        const forget = () => { position = position.map((v, i) => w[AXES[i]] === undefined ? v : null); rot = rot.map((v, i) => w[ROTARY[i]] === undefined ? v : null); };
        if (nonModal === 4 || nonModal === 28.1 || nonModal === 30.1)
            return;
        if (nonModal === 10) {
            // G10 L2 P… / L20 P… set a work offset; the one in use shifts the named axes by an amount not known here.
            if (w.L === 2 || w.L === 20) {
                reach.offset();
                note(n, `G10 L${w.L} changes a work offset: the named axes are unknown until an absolute move`);
                if (!followed) {
                    forget();
                    named.forEach(k => reach.lose(axisIndex(k)));
                }
            }
            return;
        }
        // A G92 that names the extruder alone (a slicer's `G92 E0`) resets E, not the place of the tool.
        if (nonModal === 92 && !named.length && !namedRot.length && w.E !== undefined)
            return;
        if (nonModal === 92 || nonModal === 92.1) {
            reach.offset();
            if (named.length || namedRot.length) {
                note(n, 'G92 shifts the coordinate origin: the path continues in the new coordinates');
                named.forEach(k => reach.origin(axisIndex(k), w[k] * scale, n));
                position = position.map((v, i) => w[AXES[i]] === undefined ? v : w[AXES[i]] * scale);
                rot = rot.map((v, i) => w[ROTARY[i]] === undefined ? v : w[ROTARY[i]]);
            }
            else if (nonModal === 92.1 && !followed) {
                note(n, 'G92.1 clears the origin shift: the position is unknown until an absolute move');
                position = unknown();
                rot = [null, null, null];
                reach.loseAll();
            }
            return;
        }
        if (nonModal !== null) {
            // G53's words are machine coordinates. G28, G30 and G38 go to their words in the work frame first, and where
            // they end is known to the controller only.
            for (const k of named)
                nonModal === 53 ? reach.machine(axisIndex(k), w[k] * scale, n) : go(k);
            if (named.length)
                named.forEach(k => reach.lose(axisIndex(k)));
            else
                reach.loseAll();
            const what = nonModal === 53 ? 'G53 moves in the machine frame' : nonModal >= 38 ? `G${nonModal} probes` : `G${nonModal} returns to a stored machine position`;
            note(n, `${what}: the position is unknown until an absolute move names each axis`);
            // G28/G30 with no axis move every axis; with axes, only those (through the intermediate point).
            if ((nonModal === 28 || nonModal === 30) && !named.length && !namedRot.length) {
                position = unknown();
                rot = [null, null, null];
            }
            else
                forget();
            moved = true;
            return;
        }
        if (!named.length && !namedRot.length)
            return;
        const known = p => p.every(v => v !== null);
        if (CYCLES.has(motion)) {
            if (namedRot.length) {
                warn(`line ${n}: G${motion} with a rotary axis word; subsequent position unknown`);
                position = unknown();
                return;
            }
            const out = known(position) ? cycleMoves(motion, position, w, cyc, { plane, absolute, scale, retract }) : { error: `G${motion} from an unknown position` };
            if (out.error) {
                warn(`line ${n}: ${out.error}; subsequent position unknown`);
                position = unknown();
                return;
            }
            for (const t of out.notes)
                note(n, t);
            for (const mv of out.moves) {
                segments.push({ from: mv.from, to: mv.to, line: n, rapid: mv.rapid, cycle: motion, feed, ...(frame ? { frame } : {}) });
                reach.along(mv.from, mv.to, absolute, n);
            }
            position = out.end;
            moved = true;
            return;
        }
        if (motion === null) {
            warn(`line ${n}: axis words after G80 with no motion mode; subsequent position unknown`);
            position = unknown();
            return;
        }
        const to = position.map((v, i) => { const a = w[AXES[i]]; return a === undefined ? v : absolute ? a * scale : v === null ? null : v + a * scale; });
        rot = rot.map((v, i) => { const a = w[ROTARY[i]]; return a === undefined ? v : absolute ? a : v === null ? null : v + a; });
        const axes = namedRot.length || rotaryNamed.size ? { axes: axesOf() } : {};
        if (motion === 2 || motion === 3) {
            const parts = known(position) && known(to) ? arcSegments(position, to, motion === 2, w, { plane, scale, arcAbsolute }) : null;
            if (!parts) {
                warn(`line ${n}: G${motion} ${known(position) ? 'arc end is not on its circle, or it has no center' : 'arc from an unknown position'}; subsequent position unknown`);
                position = unknown();
                return;
            }
            for (const [a, b] of parts) {
                segments.push({ from: a, to: b, line: n, rapid: false, arc: true, feed, ...axes, ...(frame ? { frame } : {}) });
                reach.along(a, b, absolute, n);
            }
        }
        else {
            named.forEach(go);
            if (known(position) && known(to))
                segments.push({ from: [...position], to, line: n, rapid: motion === 0, feed, ...axes, ...(frame ? { frame } : {}) });
        }
        position = to;
        moved = true;
    };
    const read = (raw, n) => { readLine(raw, n); return { ...reach.report(), relative: !absolute }; };
    const modes = () => [absolute, arcAbsolute, scale, motion, plane];
    const setModes = m => { [absolute, arcAbsolute, scale, motion, plane] = m; };
    return {
        read,
        jog(words) { const m = modes(), did = read(`G1 ${words}`, 1); setModes(m); return did; },
        at: () => [...position],
        unread: () => [...unread],
        extents: () => ({ ...reach.result(), unread }),
        lose() { position = unknown(); rot = [null, null, null]; reach.loseAll(); },
        home(i) { position[i] = 0; reach.home(i); },
        place(i, v) { position[i] = v; reach.origin(i, v, 0); },
        drain() { for (const list of [segments, commands, dwells, warnings, notes, unread])
            list.length = 0; },
        save: () => ({ modes: modes(), position: [...position], rot: [...rot], cyc: { ...cyc }, frame, moved, retract, feed, reach: reach.save() }),
        load(s) { setModes(s.modes); position = [...s.position]; rot = [...s.rot]; cyc = { ...s.cyc }; ({ frame, moved, retract, feed } = s); reach.load(s.reach); },
        result: () => ({ segments, commands, dwells, warnings, notes, executable: warnings.length === 0, frame, units: 'mm', assumedStart: [...start], rotary: [...rotaryNamed], extents: { ...reach.result(), unread } })
    };
}
/**
 * What a G-code program is for and what it will do, for the toolpath viewer (not a machining validation):
 *   flavor   'fdm' (extrusion, heaters) | 'cnc' (spindle with depth) | 'laser' (M3/M4 S power, no Z while on, no E)
 *            | 'unknown'; `why` names the evidence that decided it.
 *   hints    firmware guesses [{ firmware: grbl|marlin|smoothie|klipper|reprap, why }]; hints, never a verdict.
 *   moves    [{ from, to, type: rapid|travel|feed|cut|extrude|retract|laser, power?, s?, feed, line, level, cycle?, e? }]
 *            `e`: the filament the move feeds (mm of E; under 0 a retraction), when it feeds any.
 *            arcs (G2/G3, I/J/K or R) interpolated in their plane (G17 XY, G18 ZX, G19 YZ), so the viewer draws an arc
 *            as an arc; canned cycles (G73, G74, G81–G89) expanded into their moves (`cycle` names the G code).
 *   holes    [{ at: [x, y, z], cycle, line }] where a canned cycle drilled (at the retract plane over the hole).
 *   rotary   the rotary axes (A, B, C) the program names: carried by the machine, not applied to the drawing.
 *   levels   layer heights (fdm, ascending) or pass depths (cnc, top first); a scrubber at level k shows level ≤ k.
 *   estimate lengths per type; `seconds` is Σ distance ÷ commanded feed — a LOWER BOUND (no acceleration, heat-up,
 *            dwells or rapids). It is null when some feed move had no F yet (`untimedMm`), rather than a low number.
 *   laser    for laser programs: S range and whether S looks mis-scaled against `laserMax` (the controller's $30).
 */
export function analyzeGcode(text, { laserMax = 1000 } = {}) {
    if (typeof text !== 'string' || text.length > 16000000)
        throw Error('gcode exceeds 16 MB');
    const raw = [], warnings = [], hints = new Map(), evidence = { extrude: 0, heat: 0, toolChange: 0, fractionalS: 0 };
    const hint = (firmware, why) => { if (!hints.has(firmware))
        hints.set(firmware, why); };
    let pos = { x: 0, y: 0, z: 0 }, e = 0, absolute = true, eAbsolute = true, scale = 1, motion = 0, feed = null, on = false, s = 0, homedAssumed = false;
    let plane = 17, arcAbsolute = false, retract = 98, cyc = cycleState();
    const holes = [], rotary = new Set(), arr = p => [p.x, p.y, p.z], obj = a => ({ x: a[0], y: a[1], z: a[2] });
    for (const [idx, rawLine] of text.split(/\r?\n/).entries()) {
        const n = idx + 1, comment = rawLine.match(/;(.*)$/)?.[1] ?? '';
        const flavorTag = /FLAVOR:\s*(Marlin|RepRap|Smoothie|Klipper|Grbl)/i.exec(comment)?.[1];
        if (flavorTag)
            hint(flavorTag.toLowerCase(), `line ${n}: ;FLAVOR:${flavorTag}`);
        const line = withFlags(rawLine.replace(/\([^)]*\)/g, '').split(';')[0].trim().toUpperCase());
        if (!line || line === '%')
            continue;
        if (line.startsWith('$')) {
            hint('grbl', `line ${n}: ${line.slice(0, 12)} is a grbl system command`);
            continue;
        }
        if (/^[A-Z][A-Z0-9]*_[A-Z0-9_]*(\s|$)/.test(line)) {
            hint('klipper', `line ${n}: macro ${line.split(/\s/)[0]}`);
            continue;
        }
        const WORD = /([A-Z])\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))/g;
        const words = [...line.matchAll(WORD)];
        const residual = line.replace(/\*\d+$/, '').replace(WORD, '').trim();
        if (residual || !words.length) {
            warnings.push(`line ${n}: invalid syntax`);
            continue;
        }
        const g = [], m = [], w = {};
        for (const [, k, v] of words) {
            const num = Number(v);
            if (k === 'G')
                g.push(num);
            else if (k === 'M')
                m.push(num);
            else
                w[k] = num;
        }
        for (const code of g) {
            if (code === 20)
                scale = 25.4;
            else if (code === 21)
                scale = 1;
        }
        if (w.F !== undefined && w.F > 0)
            feed = w.F * scale;
        for (const code of m) {
            if (code === 82)
                eAbsolute = true;
            else if (code === 83)
                eAbsolute = false;
            else if ([104, 109, 140, 190].includes(code)) {
                evidence.heat++;
                hint('marlin', `line ${n}: M${code} heater`);
            }
            else if (code === 3 || code === 4) {
                on = true;
                if (code === 4)
                    hint('grbl', `line ${n}: M4 dynamic laser power`);
            }
            else if (code === 5)
                on = false;
            else if (code === 6)
                evidence.toolChange++;
            else if ([106, 107, 84, 201, 203, 204, 205].includes(code))
                hint('marlin', `line ${n}: M${code}`);
            else if (code === 569 || code === 584)
                hint('reprap', `line ${n}: M${code}`);
        }
        if (steppersOff(g, m))
            continue;
        if (w.S !== undefined && !m.some(c => [104, 109, 140, 190, 106].includes(c))) {
            s = w.S;
            if (s > 0 && s < 1)
                evidence.fractionalS++;
        }
        let set = false;
        for (const k of ROTARY)
            if (w[k] !== undefined)
                rotary.add(k);
        for (const code of g) {
            if ([0, 1, 2, 3].includes(code)) {
                motion = code;
                cyc = cycleState();
            }
            else if (CYCLES.has(code)) {
                if (!CYCLES.has(motion))
                    cyc = cycleState();
                motion = code;
            }
            else if (code === 80) {
                if (CYCLES.has(motion))
                    motion = null;
                cyc = cycleState();
            }
            else if (code === 98 || code === 99)
                retract = code;
            else if (code === 17 || code === 18 || code === 19)
                plane = code;
            else if (code === 90.1)
                arcAbsolute = true;
            else if (code === 91.1)
                arcAbsolute = false;
            else if (code === 90)
                absolute = true;
            else if (code === 91)
                absolute = false;
            else if (code === 92) {
                for (const k of 'XYZ')
                    if (w[k] !== undefined)
                        pos = { ...pos, [k.toLowerCase()]: w[k] * scale };
                if (w.E !== undefined)
                    e = w.E;
                set = true;
            }
            else if (code === 28) {
                const named = ['X', 'Y', 'Z'].filter(k => w[k] !== undefined);
                for (const k of named.length ? named : ['X', 'Y', 'Z'])
                    pos = { ...pos, [k.toLowerCase()]: 0 };
                homedAssumed = true;
                set = true;
            }
            else if (code === 29)
                hint('marlin', `line ${n}: G29 bed levelling`);
            else if (code === 76 || code === 75 || (code >= 77 && code <= 79))
                warnings.push(`line ${n}: G${code} ${code === 76 ? 'threading cycle (lathe)' : 'is no drilling cycle'}; not drawn`);
        }
        if (set || !['X', 'Y', 'Z', 'E'].some(k => w[k] !== undefined))
            continue;
        if ((CYCLES.has(motion) || motion === null) && ['X', 'Y', 'Z'].some(k => w[k] !== undefined)) {
            const out = motion === null ? { error: 'axis words after G80 with no motion mode' } : cycleMoves(motion, arr(pos), w, cyc, { plane, absolute, scale, retract });
            if (out.error) {
                warnings.push(`line ${n}: ${out.error}; not drawn`);
                continue;
            }
            for (const mv of out.moves)
                raw.push({ rapid: mv.rapid, s, on, feed, line: n, from: obj(mv.from), to: obj(mv.to), eDelta: 0, cycle: motion });
            for (const at of out.holes)
                holes.push({ at, cycle: motion, line: n });
            pos = obj(out.end);
            continue;
        }
        const to = { ...pos };
        for (const k of ['x', 'y', 'z']) {
            const v = w[k.toUpperCase()];
            if (v !== undefined)
                to[k] = absolute ? v * scale : pos[k] + v * scale;
        }
        let eDelta = 0;
        if (w.E !== undefined) {
            const rel = !eAbsolute || !absolute;
            eDelta = rel ? w.E : w.E - e;
            e = rel ? e + w.E : w.E;
        }
        const base = { rapid: motion === 0, s, on, feed, line: n };
        if ((motion === 2 || motion === 3) && ['I', 'J', 'K', 'R'].some(k => w[k] !== undefined)) {
            const found = arcSegments(arr(pos), arr(to), motion === 2, w, { plane, scale, arcAbsolute });
            if (!found)
                warnings.push(`line ${n}: G${motion} arc end is not on its circle, or it has no center in the G${plane} plane; drawn as a chord`);
            const parts = found ? found.map(([a, b]) => [obj(a), obj(b)]) : [[pos, to]];
            const total = parts.reduce((a, [p, q]) => a + Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z), 0) || 1;
            for (const [a, b] of parts)
                raw.push({ ...base, from: a, to: b, eDelta: eDelta * Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / total });
        }
        else
            raw.push({ ...base, from: pos, to, eDelta });
        if (eDelta > 0 && motion !== 0)
            evidence.extrude++;
        pos = to;
    }
    // Flavor from evidence: extrusion or heaters → fdm; spindle on with depth moves or tool changes → cnc;
    // beam on with no Z motion while on → laser.
    const onMoves = raw.filter(r => !r.rapid && r.on);
    const zWhileOn = onMoves.some(r => r.from.z !== r.to.z || r.to.z < 0);
    let flavor = 'unknown', why = 'no extrusion, heaters, spindle or beam commands';
    if (evidence.extrude || evidence.heat) {
        flavor = 'fdm';
        why = evidence.extrude ? `${evidence.extrude} extruding moves (E)` : 'heater commands (M104/M140)';
    }
    else if (onMoves.length && (zWhileOn || evidence.toolChange)) {
        flavor = 'cnc';
        why = zWhileOn ? 'spindle on (M3/M4 S) with Z depth moves' : 'tool changes (M6)';
    }
    else if (onMoves.length) {
        flavor = 'laser';
        why = 'M3/M4 S power with G1 moves, no Z while on, no E';
    }
    else if (raw.some(r => !r.rapid && r.to.z < 0)) {
        flavor = 'cnc';
        why = 'feed moves below Z0 (no spindle command seen)';
    }
    if (flavor === 'laser' && evidence.fractionalS)
        hint('smoothie', 'S between 0 and 1: Smoothie-style fractional laser power');
    const type = r => {
        if (r.rapid)
            return 'rapid';
        const moved = r.from.x !== r.to.x || r.from.y !== r.to.y || r.from.z !== r.to.z;
        if (flavor === 'fdm')
            return r.eDelta > 0 && moved ? 'extrude' : r.eDelta < 0 ? 'retract' : 'travel';
        if (flavor === 'laser')
            return r.on && r.s > 0 ? 'laser' : 'travel';
        if (flavor === 'cnc')
            return r.on || r.to.z < 0 ? 'cut' : 'feed';
        return 'feed';
    };
    const moves = raw.map(r => {
        const t = type(r), mv = { from: [r.from.x, r.from.y, r.from.z], to: [r.to.x, r.to.y, r.to.z], type: t, feed: r.feed, line: r.line };
        if (r.cycle)
            mv.cycle = r.cycle;
        if (r.eDelta)
            mv.e = r.eDelta;
        if (t === 'laser') {
            mv.s = r.s;
            mv.power = Math.max(0, Math.min(1, r.s / laserMax));
        }
        return mv;
    });
    // Levels: z of the moves that make the part (layers up for fdm, passes down for cnc).
    const drawing = new Set(flavor === 'fdm' ? ['extrude'] : flavor === 'cnc' ? ['cut'] : ['laser', 'cut', 'feed']);
    const round = z => Math.round(z * 100) / 100;
    const levels = [...new Set(moves.filter(mv => drawing.has(mv.type)).map(mv => round(mv.to[2])))].sort((a, b) => flavor === 'cnc' ? b - a : a - b);
    const index = new Map(levels.map((z, i) => [z, i]));
    let current = -1;
    for (const mv of moves) {
        if (drawing.has(mv.type))
            current = index.get(round(mv.to[2]));
        mv.level = Math.max(0, current);
    }
    // Estimates at commanded feed.
    const length = {};
    let seconds = 0, untimedMm = 0, filamentMm = 0;
    for (const [i, mv] of moves.entries()) {
        const d = Math.hypot(mv.to[0] - mv.from[0], mv.to[1] - mv.from[1], mv.to[2] - mv.from[2]);
        length[mv.type] = (length[mv.type] ?? 0) + d;
        if (mv.type !== 'rapid' && d > 0) {
            if (mv.feed)
                seconds += d / (mv.feed / 60);
            else
                untimedMm += d;
        }
        filamentMm += raw[i].eDelta;
    }
    const shown = moves.filter(mv => mv.type !== 'rapid');
    const result = {
        flavor, why, hints: [...hints].map(([firmware, w]) => ({ firmware, why: w })), moves, levels, bounds: boundsOf(shown.length ? shown : moves), warnings, homedAssumed, holes, rotary: [...rotary],
        estimate: { length, seconds: untimedMm > 0 ? null : seconds, untimedMm, atCommandedFeed: true, filamentMm: flavor === 'fdm' ? filamentMm : null }
    };
    if (moves.some(mv => mv.type === 'laser'))
        result.laser = laserReport(moves, laserMax);
    return result;
}
/** S range of the beam-on moves against the configured max (the controller's $30), with scaling problems named. */
export function laserReport(moves, laserMax = 1000) {
    const ss = moves.filter(mv => mv.type === 'laser').map(mv => mv.s);
    const sMax = ss.length ? Math.max(...ss) : 0, sMin = ss.length ? Math.min(...ss) : 0, warnings = [];
    const pct = v => `${Math.round(v / laserMax * 1000) / 10}%`;
    if (sMax > laserMax)
        warnings.push(`S reaches ${sMax}, above the configured max ${laserMax}: the controller clamps it to full power.`);
    else if (laserMax >= 1000 && sMax > 1 && sMax <= 100)
        warnings.push(`S peaks at ${sMax} while max is ${laserMax}: these look like raw percentages. On a controller with $30=${laserMax} that is at most ${pct(sMax)} power — scale S to the controller's $30.`);
    else if (sMax > 0 && sMax <= 1 && laserMax > 1)
        warnings.push(`S values are 0..1 (Smoothie-style fractions); against max ${laserMax} that is at most ${pct(sMax)} power — check the controller's scale.`);
    return { sMin, sMax, laserMax, powers: [...new Set(ss)].sort((a, b) => a - b), warnings };
}
/** Seconds as "2 h 41 min" / "3 min 20 s", rounded up; never days (a job is something you come back to). */
export function formatDuration(seconds) {
    if (!Number.isFinite(seconds))
        return '–';
    if (seconds < 600)
        return `${Math.floor(seconds / 60)} min ${Math.ceil(seconds % 60)} s`.replace(/^0 min /, '');
    const total = Math.ceil(seconds / 60);
    return total >= 60 ? `${Math.floor(total / 60)} h ${total % 60} min` : `${total} min`;
}
function boundsOf(moves) {
    if (!moves.length)
        return null;
    const b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    for (const mv of moves)
        for (const p of [mv.from, mv.to])
            for (let i = 0; i < 3; i++) {
                b.min[i] = Math.min(b.min[i], p[i]);
                b.max[i] = Math.max(b.max[i], p[i]);
            }
    return b;
}
/**
 * An arc as short chords in its plane (G17 XY, G18 ZX, G19 YZ; the third axis makes a helix), or null when the end is
 * off the circle by more than 0.5 % of the radius + 0.002 mm (what GRBL refuses as error 33 and LinuxCNC as a bad arc).
 */
function arcSegments(from, to, cw, w, { plane, scale, arcAbsolute }) {
    // Plane axes (a, b) and the helical axis h, as indexes into [x, y, z], with their offset words.
    const [a, b, h, oa, ob] = plane === 18 ? [2, 0, 1, 'K', 'I'] : plane === 19 ? [1, 2, 0, 'J', 'K'] : [0, 1, 2, 'I', 'J'];
    let ca, cb;
    if (w.R !== undefined) {
        const r = w.R * scale, da = to[a] - from[a], db = to[b] - from[b], d = Math.hypot(da, db);
        if (!d || Math.abs(r) < d / 2 - 1e-6)
            return null;
        const hgt = Math.sqrt(Math.max(0, r * r - d * d / 4)), ma = (from[a] + to[a]) / 2, mb = (from[b] + to[b]) / 2;
        // The center sits right of the chord for a short clockwise arc; a negative R takes the long way round.
        const sign = (cw ? 1 : -1) * (r > 0 ? 1 : -1);
        ca = ma + sign * hgt * db / d;
        cb = mb - sign * hgt * da / d;
    }
    else {
        if (w[oa] === undefined && w[ob] === undefined)
            return null;
        const ia = (w[oa] ?? 0) * scale, ib = (w[ob] ?? 0) * scale;
        ca = arcAbsolute ? ia : from[a] + ia;
        cb = arcAbsolute ? ib : from[b] + ib;
    }
    const r0 = Math.hypot(from[a] - ca, from[b] - cb), r1 = Math.hypot(to[a] - ca, to[b] - cb);
    if (!(r0 > 0) || Math.abs(r0 - r1) > 0.005 * r0 + 0.002)
        return null;
    const a0 = Math.atan2(from[b] - cb, from[a] - ca), a1 = Math.atan2(to[b] - cb, to[a] - ca);
    const full = Math.abs(from[a] - to[a]) < 1e-9 && Math.abs(from[b] - to[b]) < 1e-9;
    let d = a1 - a0;
    if (cw && (d > 0 || full))
        d -= 2 * Math.PI;
    else if (!cw && (d < 0 || full))
        d += 2 * Math.PI;
    const steps = Math.max(2, Math.min(64, Math.ceil(Math.abs(d) / (Math.PI / 18)))), out = [];
    let prev = [...from];
    for (let i = 1; i <= steps; i++) {
        if (i === steps) {
            out.push([prev, [...to]]);
            break;
        }
        const f = i / steps, ang = a0 + d * f, p = [0, 0, 0];
        p[a] = ca + r0 * Math.cos(ang);
        p[b] = cb + r0 * Math.sin(ang);
        p[h] = from[h] + (to[h] - from[h]) * f;
        out.push([prev, p]);
        prev = p;
    }
    return out;
}
