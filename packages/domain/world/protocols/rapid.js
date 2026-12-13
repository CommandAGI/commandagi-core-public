/**
 * RAPID, ABB's robot language (IRC5 and OmniCore, RobotWare 6 and 7): a program module is one `.mod` file, `MODULE name
 * … ENDMODULE`, of data declarations and routines. Pure: text in, text out (docs/formats.md § robot programs; the menu
 * is docs/research/industrial-standards.md, item 6).
 *
 * Sources. ABB's "Technical reference manual, RAPID Instructions, Functions and Data types" (3HAC050917-001, RobotWare
 * 6; RobotWare 7's is 3HAC065038-001): § Instructions MoveAbsJ, MoveJ, MoveL, MoveC, SetDO, WaitTime, ConfJ, ConfL, Stop;
 * § Data types robtarget, jointtarget, speeddata, zonedata, tooldata, wobjdata, confdata, orient (reported: the manual
 * is in ABB's library behind a sign-in and was not read here). The open module read in the tests follows ROS-Industrial's
 * `abb_driver/rapid/ROS_motion.mod` (BSD), whose `MoveAbsJ target, move_speed, \T:=…, stop_mode, tool0;` an IRC5 runs
 * (verified: its text).
 *
 * Conventions the data carry (and robot-programs.js holds them to):
 *   robtarget   [[x, y, z] mm, [q1, q2, q3, q4] the orientation as a unit quaternion, q1 the scalar (w, x, y, z),
 *               [cf1, cf4, cf6, cfx] the configuration, [eax_a … eax_f] external axes, 9E9 where there is none]
 *   jointtarget [[rax_1 … rax_6] degrees, [eax_a … eax_f]]
 *   speeddata   [v_tcp mm/s, v_ori deg/s, v_leax mm/s, v_reax deg/s]; zonedata [finep, pzone_tcp, pzone_ori, pzone_eax,
 *               zone_ori, zone_leax, zone_reax]; tooldata [robhold, [trans, rot], [mass kg, cog, aom, ix, iy, iz]];
 *               wobjdata [robhold, ufprog, ufmec, [uframe trans, rot], [oframe trans, rot]]
 *
 * The module as data (`readRapid` returns it, `writeRapid` writes it):
 *   { module, comments: [text], data: { <name>: { storage: CONST | PERS | VAR, type, value, local?, task? } },
 *     procs: [{ name, steps: [step] }] }
 *   a datum's value is its type's structure, or { ref: <another datum's name> } (`VAR speeddata s := v10;`)
 *   a step  { op: MoveAbsJ | MoveJ | MoveL, to, speed, time?, zone, tool, wobj? }   { op: MoveC, via, to, … }
 *           { op: SetDO, signal, value: 0 | 1 }   { op: WaitTime, sec }   { op: ConfJ | ConfL, on }   { op: Stop }
 *   `to`, `via`, `speed`, `zone`, `tool`, `wobj` are a datum's name, or (a target, speed or zone) its literal value.
 * What this reader does not read it refuses by line and name.
 */

export const EXTERNAL_NONE = 9e9;
/**
 * The predefined speeddata (v5 … v7000: the TCP's speed in mm/s; vmax: the robot's most) and zonedata (fine: a stop
 * point; z0 … z200: a corner zone of that many mm). Only their names are read here: their other components are the
 * manual's, and a program names them.
 */
const SPEEDS = [5, 10, 20, 30, 40, 50, 60, 80, 100, 150, 200, 300, 400, 500, 600, 800, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 7000];
export const PREDEFINED_SPEEDS = Object.freeze([...SPEEDS.map(v => `v${v}`), 'vmax']);
export const PREDEFINED_ZONES = Object.freeze(['fine', ...[0, 1, 5, 10, 15, 20, 30, 40, 50, 60, 80, 100, 150, 200].map(z => `z${z}`)]);
const PREDEFINED = { tooldata: ['tool0'], wobjdata: ['wobj0'], speeddata: PREDEFINED_SPEEDS, zonedata: PREDEFINED_ZONES };
const TYPES = ['robtarget', 'jointtarget', 'speeddata', 'zonedata', 'tooldata', 'wobjdata', 'num', 'bool'];
const MOVES = { MoveAbsJ: ['to', 'speed', 'zone', 'tool'], MoveJ: ['to', 'speed', 'zone', 'tool'], MoveL: ['to', 'speed', 'zone', 'tool'], MoveC: ['via', 'to', 'speed', 'zone', 'tool'] };
const TARGET_TYPE = { MoveAbsJ: 'jointtarget', MoveJ: 'robtarget', MoveL: 'robtarget', MoveC: 'robtarget' };
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;

class RapidError extends Error {
    constructor(file, line, message) { super(`${file}${line ? ` line ${line}` : ''}: ${message}`); this.line = line; }
}

// ---------------------------------------------------------------------------------------------------------- literals
/** A RAPID literal `[…]` as nested arrays of numbers, booleans and strings. */
function literal(text, where) {
    let i = 0;
    const s = text.trim(), ws = () => { while (/\s/.test(s[i] ?? ''))
        i++; };
    const value = () => {
        ws();
        if (s[i] === '[') {
            i++;
            const out = [];
            ws();
            if (s[i] === ']') {
                i++;
                return out;
            }
            for (;;) {
                out.push(value());
                ws();
                if (s[i] === ',') {
                    i++;
                    continue;
                }
                if (s[i] === ']') {
                    i++;
                    return out;
                }
                throw where(`${s}: expected , or ] at ${i}`);
            }
        }
        if (s[i] === '"') {
            const j = s.indexOf('"', i + 1);
            if (j < 0)
                throw where(`${s}: a string with no end`);
            const str = s.slice(i + 1, j);
            i = j + 1;
            return str;
        }
        const m = /^(TRUE|FALSE|[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?)/.exec(s.slice(i));
        if (!m)
            throw where(`${s.slice(i, i + 20)}: not a RAPID number, boolean, string or [ … ]`);
        i += m[0].length;
        return m[0] === 'TRUE' ? true : m[0] === 'FALSE' ? false : Number(m[0]);
    };
    const v = value();
    ws();
    if (i !== s.length)
        throw where(`${s}: text after the value`);
    return v;
}
const nums = (a, n, what, where) => {
    if (!Array.isArray(a) || a.length !== n || !a.every(x => typeof x === 'number' && Number.isFinite(x)))
        throw where(`${what}: ${n} numbers`);
    return a;
};
const pose = (a, what, where) => { if (!Array.isArray(a) || a.length !== 2)
    throw where(`${what}: [[x, y, z], [q1, q2, q3, q4]]`); return { trans: nums(a[0], 3, `${what} trans`, where), rot: nums(a[1], 4, `${what} rot`, where) }; };

/** A literal held to its type's shape → the structured value of the header. */
function typed(type, v, where) {
    switch (type) {
        case 'robtarget':
            if (!Array.isArray(v) || v.length !== 4)
                throw where('a robtarget is [trans, rot, robconf, extax]');
            return { trans: nums(v[0], 3, 'trans', where), rot: nums(v[1], 4, 'rot', where), robconf: nums(v[2], 4, 'robconf', where).map(x => { if (!Number.isInteger(x))
                    throw where('robconf: integers'); return x; }), extax: nums(v[3], 6, 'extax', where) };
        case 'jointtarget':
            if (!Array.isArray(v) || v.length !== 2)
                throw where('a jointtarget is [robax, extax]');
            return { robax: nums(v[0], 6, 'robax', where), extax: nums(v[1], 6, 'extax', where) };
        case 'speeddata': return nums(v, 4, 'speeddata', where);
        case 'zonedata':
            if (!Array.isArray(v) || v.length !== 7 || typeof v[0] !== 'boolean')
                throw where('a zonedata is [finep, pzone_tcp, pzone_ori, pzone_eax, zone_ori, zone_leax, zone_reax]');
            return [v[0], ...nums(v.slice(1), 6, 'zonedata', where)];
        case 'tooldata': {
            if (!Array.isArray(v) || v.length !== 3 || typeof v[0] !== 'boolean' || !Array.isArray(v[2]) || v[2].length !== 6)
                throw where('a tooldata is [robhold, tframe, tload]');
            const [mass, cog, aom, ix, iy, iz] = v[2];
            return { robhold: v[0], tframe: pose(v[1], 'tframe', where), tload: { mass: nums([mass], 1, 'mass', where)[0], cog: nums(cog, 3, 'cog', where), aom: nums(aom, 4, 'aom', where), ix, iy, iz } };
        }
        case 'wobjdata':
            if (!Array.isArray(v) || v.length !== 5 || typeof v[0] !== 'boolean' || typeof v[1] !== 'boolean' || typeof v[2] !== 'string')
                throw where('a wobjdata is [robhold, ufprog, ufmec, uframe, oframe]');
            return { robhold: v[0], ufprog: v[1], ufmec: v[2], uframe: pose(v[3], 'uframe', where), oframe: pose(v[4], 'oframe', where) };
        case 'num':
            if (typeof v !== 'number')
                throw where('a num is a number');
            return v;
        case 'bool':
            if (typeof v !== 'boolean')
                throw where('a bool is TRUE or FALSE');
            return v;
    }
    throw where(`${type}: a data type this reader does not read`);
}

// ---------------------------------------------------------------------------------------------------------- reading
/** Statements of a module: text split at `;` (outside strings), with the line each starts on; `!` comments cut. */
function statements(text) {
    const out = [], comments = [];
    let cur = '', start = 0, inStr = false;
    text.replace(/\r\n?/g, '\n').split('\n').forEach((raw, k) => {
        const n = k + 1;
        let code = '';
        for (let i = 0; i < raw.length; i++) {
            const ch = raw[i];
            if (ch === '"')
                inStr = !inStr;
            if (ch === '!' && !inStr) {
                if (!code.trim() && !cur.trim())
                    comments.push({ n, text: raw.slice(i + 1).trim() });
                break;
            }
            code += ch;
        }
        for (const ch of code) {
            if (!cur.trim() && ch.trim())
                start = n;
            if (ch === ';' && !inStr) {
                out.push({ n: start, text: cur.trim(), semi: true });
                cur = '';
            }
            else
                cur += ch;
        }
        // MODULE, PROC, ENDPROC and ENDMODULE end at their line, with no `;`.
        if (/^(MODULE|ENDMODULE|PROC|ENDPROC|LOCAL\s+PROC)\b/i.test(cur.trim())) {
            out.push({ n: start || n, text: cur.trim(), semi: false });
            cur = '';
        }
        else if (cur.trim())
            cur += ' ';
    });
    if (cur.trim())
        out.push({ n: start, text: cur.trim(), semi: false, open: true });
    return { out, comments };
}

/** A move's arguments: positional ones in order, optional ones (`\T:=5`, `\WObj:=w`) by name. */
function moveArgs(op, text, where) {
    const parts = [];
    let depth = 0, cur = '';
    for (const ch of text) {
        if (ch === '[')
            depth++;
        if (ch === ']')
            depth--;
        if ((ch === ',' || ch === '\\') && depth === 0) {
            if (cur.trim())
                parts.push(cur.trim());
            cur = ch === '\\' ? '\\' : '';
        }
        else
            cur += ch;
    }
    if (cur.trim())
        parts.push(cur.trim());
    const positional = [], optional = {};
    for (const p of parts) {
        if (p.startsWith('\\')) {
            const m = /^\\([A-Za-z]+)(?:\s*:=\s*(.+))?$/.exec(p);
            if (!m)
                throw where(`${op} ${p}: an optional argument is \\Name or \\Name:=value`);
            const k = m[1];
            if (k === 'T') {
                const t = Number(m[2]);
                if (!(Number.isFinite(t) && t >= 0))
                    throw where(`${op} \\T:=${m[2]}: seconds, 0 or more`);
                optional.time = t;
            }
            else if (k === 'WObj') {
                if (!NAME.test(m[2] ?? ''))
                    throw where(`${op} \\WObj:=${m[2]}: a wobjdata's name`);
                optional.wobj = m[2];
            }
            else
                throw where(`${op} \\${k}: an optional argument this reader does not read (it reads \\T and \\WObj)`);
            continue;
        }
        positional.push(p);
    }
    const names = MOVES[op];
    if (positional.length !== names.length)
        throw where(`${op} takes ${names.join(', ')} (${positional.length} given)`);
    return { positional: Object.fromEntries(names.map((k, i) => [k, positional[i]])), optional };
}

/**
 * Read a RAPID program module (one `.mod` file's text). → the module as data (header). Throws the first statement it
 * does not read, with its line. Every datum a step names must be declared in the module or predefined (tool0, wobj0,
 * v5 … vmax, fine, z0 … z200).
 */
export function readRapid(text, { file = 'program.mod' } = {}) {
    const { out, comments } = statements(text);
    let module = null, ended = false, proc = null;
    const data = {}, procs = [];
    const ref = (type, v, where) => {
        if (v.startsWith('['))
            return typed(type, literal(v, where), where);
        if (v === '*')
            throw where(`* is a target the FlexPendant fills in when it is taught; a program to run names its ${type}`);
        if (!NAME.test(v))
            throw where(`${v}: a ${type}'s name or literal`);
        if (data[v]) {
            if (data[v].type !== type)
                throw where(`${v} is a ${data[v].type}, not a ${type}`);
        }
        else if (!PREDEFINED[type]?.includes(v))
            throw where(`${v}: no ${type} of that name is declared in the module`);
        return v;
    };
    for (const { n, text: st, semi, open } of out) {
        const where = m => new RapidError(file, n, m);
        if (open)
            throw where(`${st}: a statement with no ;`);
        if (ended)
            throw where(`${st}: after ENDMODULE`);
        const mod = /^MODULE\s+([A-Za-z][\w]*)(\s*\([A-Z_, ]*\))?$/i.exec(st);
        if (mod && !semi) {
            if (module)
                throw where('a second MODULE');
            module = mod[1];
            continue;
        }
        if (!module)
            throw where(`${st}: before MODULE`);
        if (/^ENDMODULE$/i.test(st)) {
            if (proc)
                throw where(`ENDMODULE inside PROC ${proc.name}`);
            ended = true;
            continue;
        }
        const p = /^(?:LOCAL\s+)?PROC\s+([A-Za-z][\w]*)\s*\(\s*\)$/i.exec(st);
        if (p && !semi) {
            if (proc)
                throw where(`PROC ${p[1]} inside PROC ${proc.name}`);
            proc = { name: p[1], steps: [] };
            continue;
        }
        if (/^ENDPROC$/i.test(st)) {
            if (!proc)
                throw where('ENDPROC with no PROC');
            procs.push(proc);
            proc = null;
            continue;
        }
        const decl = /^(LOCAL\s+)?(TASK\s+)?(CONST|PERS|VAR)\s+([A-Za-z]+)\s+([A-Za-z][\w]*)\s*:=\s*([\s\S]+)$/i.exec(st);
        if (decl) {
            const type = decl[4];
            if (!TYPES.includes(type))
                throw where(`${type} ${decl[5]}: a data type this reader does not read (it reads ${TYPES.join(', ')})`);
            if (data[decl[5]])
                throw where(`${decl[5]}: declared twice`);
            // A datum may be another's value by name (`VAR speeddata move_speed := v10;`): { ref } keeps the name.
            const init = decl[6].trim(), value = NAME.test(init) && !/^(TRUE|FALSE)$/.test(init) ? { ref: ref(type, init, where) } : typed(type, literal(init, where), where);
            const datum = { storage: decl[3].toUpperCase(), type, value, ...(decl[1] ? { local: true } : {}), ...(decl[2] ? { task: true } : {}) };
            if (proc)
                throw where(`${decl[5]}: this reader reads data declared in the module, not in a routine`);
            data[decl[5]] = datum;
            continue;
        }
        if (!proc)
            throw where(`${st}: a statement this reader does not read in a module (it reads declarations and PROCs)`);
        const ins = /^([A-Za-z]+)\b\s*([\s\S]*)$/.exec(st), op = ins?.[1], rest = ins?.[2] ?? '';
        if (MOVES[op]) {
            const { positional: a, optional } = moveArgs(op, rest, where);
            const step = { op, ...(op === 'MoveC' ? { via: ref('robtarget', a.via, where) } : {}), to: ref(TARGET_TYPE[op], a.to, where), speed: ref('speeddata', a.speed, where), ...(optional.time !== undefined ? { time: optional.time } : {}), zone: ref('zonedata', a.zone, where), tool: ref('tooldata', a.tool, where), ...(optional.wobj ? { wobj: ref('wobjdata', optional.wobj, where) } : {}) };
            proc.steps.push(step);
            continue;
        }
        if (op === 'SetDO') {
            const m = /^([A-Za-z][\w]*)\s*,\s*([01])$/.exec(rest.trim());
            if (!m)
                throw where(`SetDO ${rest}: a signal's name and 0 or 1`);
            proc.steps.push({ op, signal: m[1], value: Number(m[2]) });
            continue;
        }
        if (op === 'WaitTime') {
            const t = Number(rest.trim());
            if (!(rest.trim() && Number.isFinite(t) && t >= 0))
                throw where(`WaitTime ${rest}: seconds, 0 or more`);
            proc.steps.push({ op, sec: t });
            continue;
        }
        if (op === 'ConfJ' || op === 'ConfL') {
            const m = /^\\(On|Off)$/i.exec(rest.trim());
            if (!m)
                throw where(`${op} ${rest}: \\On or \\Off`);
            proc.steps.push({ op, on: /^on$/i.test(m[1]) });
            continue;
        }
        if (op === 'Stop' && !rest.trim()) {
            proc.steps.push({ op });
            continue;
        }
        throw where(`${st}: an instruction this reader does not read (it reads MoveAbsJ, MoveJ, MoveL, MoveC, SetDO, WaitTime, ConfJ, ConfL, Stop)`);
    }
    if (!module || !ended)
        throw new RapidError(file, 0, 'a program module is MODULE <name> … ENDMODULE');
    if (proc)
        throw new RapidError(file, 0, `PROC ${proc.name} has no ENDPROC`);
    return { module, comments: comments.map(c => c.text), data, procs };
}

// ---------------------------------------------------------------------------------------------------------- writing
/** A number as RAPID writes it: at most `d` decimals, no trailing zeros; 9E9 for an axis that is not there. */
export function rapidNumber(x, d = 4) {
    if (x === EXTERNAL_NONE)
        return '9E+09';
    if (!Number.isFinite(x))
        throw Error(`RAPID: ${x} is not a number`);
    const s = x.toFixed(d).replace(/\.?0+$/, '');
    return s === '-0' || s === '' ? '0' : s;
}
const list = (a, d) => `[${a.map(x => typeof x === 'boolean' ? (x ? 'TRUE' : 'FALSE') : rapidNumber(x, d)).join(',')}]`;
const poseText = p => `[${list(p.trans, 3)},${list(p.rot, 6)}]`;
/** A typed value as its RAPID literal. */
export function rapidLiteral(type, v) {
    if (typeof v?.ref === 'string')
        return v.ref;
    switch (type) {
        case 'robtarget': return `[${list(v.trans, 3)},${list(v.rot, 6)},${list(v.robconf, 0)},${list(v.extax, 3)}]`;
        case 'jointtarget': return `[${list(v.robax, 4)},${list(v.extax, 3)}]`;
        case 'speeddata': return list(v, 3);
        case 'zonedata': return list(v, 3);
        case 'tooldata': return `[${v.robhold ? 'TRUE' : 'FALSE'},${poseText(v.tframe)},[${rapidNumber(v.tload.mass)},${list(v.tload.cog, 3)},${list(v.tload.aom, 6)},${rapidNumber(v.tload.ix)},${rapidNumber(v.tload.iy)},${rapidNumber(v.tload.iz)}]]`;
        case 'wobjdata': return `[${v.robhold ? 'TRUE' : 'FALSE'},${v.ufprog ? 'TRUE' : 'FALSE'},"${v.ufmec}",${poseText(v.uframe)},${poseText(v.oframe)}]`;
        case 'num': return rapidNumber(v);
        case 'bool': return v ? 'TRUE' : 'FALSE';
    }
    throw Error(`RAPID: a ${type} is not written`);
}

/** The module as RAPID text (one `.mod` file). */
export function writeRapid(mod) {
    const { module, comments = [], data = {}, procs = [] } = mod;
    if (!NAME.test(module))
        throw Error(`RAPID: ${JSON.stringify(module)} is not a RAPID name (a letter, then letters, digits or _; at most 32)`);
    const arg = (type, v) => typeof v === 'string' ? v : rapidLiteral(type, v);
    const step = s => {
        if (MOVES[s.op])
            return `${s.op} ${s.op === 'MoveC' ? `${arg('robtarget', s.via)}, ` : ''}${arg(TARGET_TYPE[s.op], s.to)}, ${arg('speeddata', s.speed)}${s.time !== undefined ? `, \\T:=${rapidNumber(s.time, 6)}` : ''}, ${arg('zonedata', s.zone)}, ${s.tool}${s.wobj ? ` \\WObj:=${s.wobj}` : ''};`;
        switch (s.op) {
            case 'SetDO': return `SetDO ${s.signal}, ${s.value};`;
            case 'WaitTime': return `WaitTime ${rapidNumber(s.sec, 6)};`;
            case 'ConfJ':
            case 'ConfL': return `${s.op} \\${s.on ? 'On' : 'Off'};`;
            case 'Stop': return 'Stop;';
        }
        throw Error(`RAPID: a step ${JSON.stringify(s.op)} is not written`);
    };
    for (const n of [...Object.keys(data), ...procs.map(p => p.name)])
        if (!NAME.test(n))
            throw Error(`RAPID: ${JSON.stringify(n)} is not a RAPID name`);
    return [
        `MODULE ${module}`,
        ...comments.map(c => `    ! ${c}`),
        ...Object.entries(data).map(([n, d]) => `    ${d.local ? 'LOCAL ' : ''}${d.task ? 'TASK ' : ''}${d.storage} ${d.type} ${n} := ${rapidLiteral(d.type, d.value)};`),
        ...procs.flatMap(p => ['', `    PROC ${p.name}()`, ...p.steps.map(s => `        ${step(s)}`), '    ENDPROC']),
        'ENDMODULE',
        ''
    ].join('\n');
}
