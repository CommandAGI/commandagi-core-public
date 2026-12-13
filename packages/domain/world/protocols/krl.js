/**
 * KRL, the KUKA Robot Language of KUKA System Software 8.x (KR C4, KR C5): a program is a `.src` file (`DEF name( )
 * … END`) and a `.dat` file (`DEFDAT name … ENDDAT`) of the points it names. Pure: text in, text out
 * (docs/formats.md § robot programs; the menu is docs/research/industrial-standards.md, item 6).
 *
 * Sources. KUKA's manual is "KUKA System Software 8.x, Operating and Programming Instructions for System Integrators",
 * chapter "Programming for user group Expert (KRL syntax)": § Motion programming (PTP, LIN, CIRC, the approximation
 * C_PTP and C_DIS, CIRC's CA), § Variables and declarations (the structures AXIS, E6AXIS, POS, E6POS, FRAME and the
 * literals 'B…' and 'H…'), § System variables ($VEL_AXIS, $ACC_AXIS, $VEL.CP, $APO.CPTP, $APO.CDIS, $BASE, $TOOL,
 * $OUT, BASE_DATA, TOOL_DATA) and § "Status" and "Turn" (reported: the manual is KUKA's and was not read here; the copies
 * on the web are third parties'). The open program read in the tests is ROS-Industrial's `ros_rsi.src`
 * (kuka_experimental, BSD), which a KR C4 runs (verified: its text).
 *
 * The program as data (`readKrl` returns it, `writeKrl` writes it):
 *   { name, comments: [text], points: { <name>: { type, value } }, steps: [step] }
 *   a point     `type` E6AXIS | AXIS (A1..A6, E1..E6 in degrees or mm) or E6POS | POS | FRAME (X, Y, Z in mm, A, B, C in
 *               degrees: A about Z, then B about Y, then C about X, R = Rz(A)·Ry(B)·Rx(C); S and T integers)
 *   a step      { op: 'PTP' | 'LIN', to: <point name> | { type?, value }, approx: null | 'C_PTP' | 'C_DIS' | 'C_ORI' | 'C_VEL' }
 *               { op: 'CIRC', via, to, ca?: degrees, approx }
 *               { op: 'set', name: '$VEL_AXIS[1]' …, value: number | boolean | { type, value } | { data: 'BASE_DATA', index } | { system: '$NULLFRAME' } }
 *               { op: 'wait', sec }   { op: 'call', name: 'BAS', args: ['#INITMOV', 0] }   { op: 'halt' }
 * A partial aggregate (`PTP {A1 45}`) keeps only the components it names: the others are where the robot is.
 *
 * What this reader does not read it refuses by line and name; it never skips a statement silently, so a program it
 * reads means what it says.
 */

export const AXIS_NAMES = Object.freeze(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
const EXTERNAL = Object.freeze(['E1', 'E2', 'E3', 'E4', 'E5', 'E6']);
const CARTESIAN = Object.freeze(['X', 'Y', 'Z', 'A', 'B', 'C']);
/** Each structure's components, in the order KUKA writes them. */
export const STRUCTURES = Object.freeze({
    AXIS: AXIS_NAMES,
    E6AXIS: [...AXIS_NAMES, ...EXTERNAL],
    FRAME: CARTESIAN,
    POS: [...CARTESIAN, 'S', 'T'],
    E6POS: [...CARTESIAN, 'S', 'T', ...EXTERNAL]
});
const MOTION_APPROX = Object.freeze({ PTP: ['C_PTP', 'C_DIS', 'C_ORI', 'C_VEL'], LIN: ['C_DIS', 'C_ORI', 'C_VEL'], CIRC: ['C_DIS', 'C_ORI', 'C_VEL'] });
/** The system variables a step may set, and what each holds. */
const SETTABLE = [
    [/^\$(VEL|ACC)_AXIS\[[1-6]\]$/, 'number'],
    [/^\$(VEL|ACC)\.(CP|ORI1|ORI2)$/, 'number'],
    [/^\$APO\.(CPTP|CDIS|CORI|CVEL)$/, 'number'],
    [/^\$(BASE|TOOL)$/, 'frame'],
    [/^\$OUT\[\d{1,4}\]$/, 'boolean']
];
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,23}$/;

class KrlError extends Error {
    constructor(file, line, message) { super(`${file}${line ? ` line ${line}` : ''}: ${message}`); this.line = line; }
}

// ---------------------------------------------------------------------------------------------------------- reading
/** A KRL integer literal: decimal, 'B0101' (binary) or 'H1F' (hex). */
function intLiteral(s) {
    const t = s.trim(), q = /^'([BH])([0-9A-Fa-f]+)'$/.exec(t);
    if (q)
        return parseInt(q[2], q[1] === 'B' ? 2 : 16);
    if (/^[+-]?\d+$/.test(t))
        return Number(t);
    return null;
}
const realLiteral = s => /^[+-]?(\d+\.?\d*|\.\d+)([Ee][+-]?\d+)?$/.test(s.trim()) ? Number(s) : null;

/** `{E6POS: X 1, Y 2, …}` or `{X 1, …}` → { type, value } (type null when the aggregate does not name it). */
function aggregate(text, where) {
    const m = /^\{\s*(?:([A-Za-z0-9_]+)\s*:)?([^{}]*)\}$/.exec(text.trim());
    if (!m)
        throw where(`${text}: not an aggregate { … }`);
    const type = m[1] ? m[1].toUpperCase() : null;
    if (type && !STRUCTURES[type])
        throw where(`${type}: a structure this reader does not read (it reads ${Object.keys(STRUCTURES).join(', ')})`);
    const value = {};
    for (const part of m[2].split(',').map(s => s.trim()).filter(Boolean)) {
        const p = /^([A-Za-z][A-Za-z0-9_]*)\s+(.+)$/.exec(part);
        if (!p)
            throw where(`${part}: an aggregate component is a name and a value`);
        const k = p[1].toUpperCase(), allowed = type ? STRUCTURES[type] : STRUCTURES.E6AXIS.concat(STRUCTURES.E6POS);
        if (!allowed.includes(k))
            throw where(`${k}: not a component of ${type ?? 'an axis or position structure'}`);
        if (k in value)
            throw where(`${k}: named twice`);
        const v = k === 'S' || k === 'T' ? intLiteral(p[2]) : realLiteral(p[2]);
        if (v === null)
            throw where(`${k} ${p[2]}: not a ${k === 'S' || k === 'T' ? 'KRL integer' : 'number'}`);
        value[k] = v;
    }
    const axis = Object.keys(value).some(k => AXIS_NAMES.includes(k)), cart = Object.keys(value).some(k => CARTESIAN.includes(k) || k === 'S' || k === 'T');
    if (axis && cart)
        throw where('an aggregate holds axis values or a position, not both');
    return { type, value };
}

/** Split a statement's argument list at top-level commas (outside braces). */
function topLevel(text) {
    const out = [];
    let depth = 0, cur = '';
    for (const ch of text) {
        if (ch === '{')
            depth++;
        if (ch === '}')
            depth--;
        if (ch === ',' && depth === 0) {
            out.push(cur.trim());
            cur = '';
        }
        else
            cur += ch;
    }
    if (cur.trim())
        out.push(cur.trim());
    return out;
}

/** A statement's lines with comments cut: [{ n, text }]. A `;FOLD`/`;ENDFOLD` line is a comment (it folds lines in the editor). */
function lines(text) {
    const out = [];
    text.replace(/\r\n?/g, '\n').split('\n').forEach((raw, i) => {
        const c = raw.indexOf(';'), comment = c >= 0 ? raw.slice(c + 1).trim() : null, code = (c >= 0 ? raw.slice(0, c) : raw).trim();
        out.push({ n: i + 1, code, comment });
    });
    return out;
}

/** A motion target: a point's name, or an aggregate. */
function target(text, where) {
    const t = text.trim();
    if (t.startsWith('{'))
        return aggregate(t, where);
    if (NAME.test(t))
        return t;
    throw where(`${t}: a motion's target is a point's name or an aggregate`);
}

function motion(op, rest, where) {
    const args = topLevel(rest);
    let approx = null;
    const last = args.at(-1) ?? '', ap = /^(.*?)\s+(C_PTP|C_DIS|C_ORI|C_VEL)$/i.exec(last);
    if (ap) {
        args[args.length - 1] = ap[1];
        approx = ap[2].toUpperCase();
        if (!MOTION_APPROX[op].includes(approx))
            throw where(`${op} … ${approx}: ${op} is approximated by ${MOTION_APPROX[op].join(', ')}`);
    }
    if (op === 'CIRC') {
        let ca;
        if (args.length === 3) {
            const m = /^CA\s+(.+)$/i.exec(args[2]);
            if (!m || realLiteral(m[1]) === null)
                throw where(`CIRC's third argument is CA <degrees>, not ${args[2]}`);
            ca = Number(m[1]);
        }
        else if (args.length !== 2)
            throw where('CIRC takes an auxiliary point and an end point (and CA)');
        return { op, via: target(args[0], where), to: target(args[1], where), ...(ca !== undefined ? { ca } : {}), approx };
    }
    if (args.length !== 1)
        throw where(`${op} takes one target`);
    return { op, to: target(args[0], where), approx };
}

function assignment(name, rhs, where) {
    const up = name.toUpperCase(), kind = SETTABLE.find(([re]) => re.test(up))?.[1];
    if (!kind)
        throw where(`${name}: a system variable this reader does not set (it sets $VEL_AXIS[n], $ACC_AXIS[n], $VEL.CP, $VEL.ORI1/2, $ACC.CP, $APO.CPTP, $APO.CDIS, $APO.CORI, $APO.CVEL, $BASE, $TOOL, $OUT[n])`);
    const r = rhs.trim();
    if (kind === 'number') {
        const v = realLiteral(r);
        if (v === null)
            throw where(`${name}=${r}: a number`);
        return { op: 'set', name: up, value: v };
    }
    if (kind === 'boolean') {
        if (!/^(TRUE|FALSE)$/i.test(r))
            throw where(`${name}=${r}: TRUE or FALSE`);
        return { op: 'set', name: up, value: /^TRUE$/i.test(r) };
    }
    if (/^\$NULLFRAME$/i.test(r))
        return { op: 'set', name: up, value: { system: '$NULLFRAME' } };
    const d = /^(BASE_DATA|TOOL_DATA)\[(\d+)\]$/i.exec(r);
    if (d)
        return { op: 'set', name: up, value: { data: d[1].toUpperCase(), index: Number(d[2]) } };
    if (r.startsWith('{')) {
        const a = aggregate(r, where);
        if (Object.keys(a.value).some(k => !CARTESIAN.includes(k)))
            throw where(`${name}: a FRAME has X, Y, Z, A, B, C only`);
        return { op: 'set', name: up, value: { type: 'FRAME', value: a.value } };
    }
    throw where(`${name}=${r}: a FRAME, $NULLFRAME, BASE_DATA[n] or TOOL_DATA[n]`);
}

/** The `.dat` file's points: { <name>: { type, value } }. */
function readDat(text, file) {
    const points = {};
    let name = null, ended = false;
    for (const { n, code } of lines(text)) {
        const where = m => new KrlError(file, n, m);
        if (!code || code.startsWith('&'))
            continue;
        if (ended)
            throw where(`${code}: after ENDDAT`);
        const head = /^DEFDAT\s+([A-Za-z_$][\w$]*)(\s+PUBLIC)?$/i.exec(code);
        if (head) {
            if (name)
                throw where('a second DEFDAT');
            name = head[1];
            continue;
        }
        if (/^ENDDAT$/i.test(code)) {
            ended = true;
            continue;
        }
        if (!name)
            throw where(`${code}: before DEFDAT`);
        const d = /^(?:DECL\s+)?(?:GLOBAL\s+)?(E6AXIS|AXIS|E6POS|POS|FRAME)\s+([A-Za-z_$][\w$]*)\s*=\s*(\{.*\})$/i.exec(code);
        if (!d)
            throw where(`${code}: a declaration this reader does not read (it reads DECL E6AXIS, AXIS, E6POS, POS and FRAME points with their values)`);
        const type = d[1].toUpperCase(), a = aggregate(d[3], where);
        if (a.type && a.type !== type)
            throw where(`${d[2]}: declared ${type}, valued as ${a.type}`);
        if (points[d[2]])
            throw where(`${d[2]}: declared twice`);
        points[d[2]] = { type, value: a.value };
    }
    if (!name || !ended)
        throw new KrlError(file, 0, 'a .dat file is DEFDAT <name> … ENDDAT');
    return { name, points };
}

/**
 * Read a KRL program: its `.src` text and, when it names points, its `.dat` text. → the program as data (header).
 * Throws the first statement it does not read, with its line.
 */
export function readKrl(src, dat = null, { file = 'program.src', datFile = file.replace(/\.src$/i, '.dat') } = {}) {
    const data = dat ? readDat(dat, datFile) : { name: null, points: {} };
    let name = null, ended = false;
    const steps = [], comments = [];
    for (const { n, code, comment } of lines(src)) {
        const where = m => new KrlError(file, n, m);
        if (comment && !code && !/^(END)?FOLD\b/i.test(comment))
            comments.push(comment);
        if (!code || code.startsWith('&'))
            continue;
        if (ended)
            throw where(`${code}: after END`);
        const head = /^(?:GLOBAL\s+)?DEF\s+([A-Za-z_$][\w$]*)\s*\(\s*\)$/i.exec(code);
        if (head) {
            if (name)
                throw where('a second DEF: this reader reads a program of one routine');
            name = head[1];
            continue;
        }
        if (!name)
            throw where(`${code}: before DEF`);
        if (/^END$/i.test(code)) {
            ended = true;
            continue;
        }
        const mv = /^(PTP|LIN|CIRC)\s+(.+)$/i.exec(code);
        if (mv) {
            steps.push(motion(mv[1].toUpperCase(), mv[2], where));
            continue;
        }
        if (/^(SPTP|SLIN|SCIRC|PTP_REL|LIN_REL|CIRC_REL)\b/i.test(code))
            throw where(`${code.split(/\s/)[0]}: a motion this reader does not read (it reads PTP, LIN and CIRC)`);
        const set = /^(\$[A-Za-z_][A-Za-z0-9_.]*(?:\[\d+\])?)\s*=\s*(.+)$/.exec(code);
        if (set) {
            steps.push(assignment(set[1], set[2], where));
            continue;
        }
        const wait = /^WAIT\s+SEC\s+(.+)$/i.exec(code);
        if (wait) {
            const s = realLiteral(wait[1]);
            if (s === null || s < 0)
                throw where(`WAIT SEC ${wait[1]}: seconds, 0 or more`);
            steps.push({ op: 'wait', sec: s });
            continue;
        }
        if (/^HALT$/i.test(code)) {
            steps.push({ op: 'halt' });
            continue;
        }
        const bas = /^BAS\s*\(\s*(#[A-Z_]+)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*\)$/i.exec(code);
        if (bas) {
            if (bas[1].toUpperCase() !== '#INITMOV')
                throw where(`BAS(${bas[1]}, …): this reader reads BAS(#INITMOV, n) only`);
            steps.push({ op: 'call', name: 'BAS', args: ['#INITMOV', Number(bas[2])] });
            continue;
        }
        throw where(`${code}: a statement this reader does not read`);
    }
    if (!name || !ended)
        throw new KrlError(file, 0, 'a .src file is DEF <name>( ) … END');
    if (data.name && data.name.toUpperCase() !== name.toUpperCase())
        throw new KrlError(datFile, 0, `DEFDAT ${data.name} is not the data of DEF ${name}`);
    for (const s of steps)
        for (const k of ['to', 'via'])
            if (typeof s[k] === 'string' && !data.points[s[k]] && !/^\$/.test(s[k]))
                throw new KrlError(file, 0, `${s.op} ${s[k]}: no point ${s[k]} is declared in the .dat file`);
    return { name, comments, points: data.points, steps };
}

// ---------------------------------------------------------------------------------------------------------- writing
/** A number as KRL writes it: at most `d` decimals, no trailing zeros, never "-0". */
export function krlNumber(x, d = 4) {
    if (!Number.isFinite(x))
        throw Error(`KRL: ${x} is not a number`);
    const s = x.toFixed(d).replace(/\.?0+$/, '');
    return s === '-0' || s === '' ? '0' : s;
}
/** An integer as KRL's binary literal, at least `bits` digits ('B010'). */
export const krlBits = (v, bits) => `'B${v.toString(2).padStart(bits, '0')}'`;

function aggregateText({ type, value }, withType = false) {
    const order = STRUCTURES[type] ?? [...new Set([...STRUCTURES.E6AXIS, ...STRUCTURES.E6POS])];
    const parts = order.filter(k => value[k] !== undefined).map(k => `${k} ${k === 'S' ? krlBits(value[k], 3) : k === 'T' ? krlBits(value[k], 6) : krlNumber(value[k])}`);
    return `{${withType && type ? `${type}: ` : ''}${parts.join(', ')}}`;
}
const targetText = t => typeof t === 'string' ? t : aggregateText(t);
function valueText(v) {
    if (typeof v === 'number')
        return krlNumber(v);
    if (typeof v === 'boolean')
        return v ? 'TRUE' : 'FALSE';
    if (v?.system)
        return v.system;
    if (v?.data)
        return `${v.data}[${v.index}]`;
    return aggregateText(v);
}

/** The program as KRL: → { src, dat } (the `.dat` holds every named point; none: an empty DEFDAT). */
export function writeKrl(program) {
    const { name, comments = [], points = {}, steps = [] } = program;
    if (!NAME.test(name))
        throw Error(`KRL: ${JSON.stringify(name)} is not a KRL name (a letter or _, then letters, digits, _ or $; at most 24)`);
    for (const p of Object.keys(points))
        if (!NAME.test(p))
            throw Error(`KRL: ${JSON.stringify(p)} is not a KRL name`);
    const body = steps.map(s => {
        switch (s.op) {
            case 'PTP':
            case 'LIN': return `${s.op} ${targetText(s.to)}${s.approx ? ` ${s.approx}` : ''}`;
            case 'CIRC': return `CIRC ${targetText(s.via)}, ${targetText(s.to)}${s.ca !== undefined ? `, CA ${krlNumber(s.ca)}` : ''}${s.approx ? ` ${s.approx}` : ''}`;
            case 'set': return `${s.name}=${valueText(s.value)}`;
            case 'wait': return `WAIT SEC ${krlNumber(s.sec, 6)}`;
            case 'halt': return 'HALT';
            case 'call': return `${s.name}(${s.args.map(a => typeof a === 'number' ? krlNumber(a) : a).join(',')})`;
            default: throw Error(`KRL: a step ${JSON.stringify(s.op)} is not written`);
        }
    });
    const src = ['&ACCESS RVP', '&REL 1', `DEF ${name}( )`, ...comments.map(c => `  ; ${c}`), ...body.map(l => `  ${l}`), 'END', ''].join('\r\n');
    const dat = ['&ACCESS RVP', '&REL 1', `DEFDAT ${name}`, ...Object.entries(points).map(([n, p]) => `  DECL ${p.type} ${n}=${aggregateText(p)}`), 'ENDDAT', ''].join('\r\n');
    return { src, dat };
}
