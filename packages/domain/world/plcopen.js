/**
 * PLCopen XML (TC6 XML, IEC 61131-10): the file a CODESYS, TwinCAT or TIA Portal project exports, read into and
 * written from the program organisation units (POUs) it holds (docs/formats.md § PLCopen XML). Pure: no DOM, no
 * network, no files.
 *
 * The PLCopen file stays the file (an external standard, in its native form). This module reads its POUs, their
 * variables, types and structured-text bodies as a model, prints each POU as IEC 61131-3 text (`.st`), reads such
 * text back, and writes a PLCopen file from it. A write that starts from a base file changes only what the text
 * says; everything else (graphics, vendor data, configurations, data types, bodies in a language other than ST)
 * stays as the base has it. Ladder, function block and sequential function chart bodies are read for their
 * structure and refused by name: they are never converted.
 */
import { parseXml, attr, kids, kid, textOf, escapeXml, descendants } from './xml.js';
import { PlcError } from './plc/ir.js';
import { parseST } from './plc/st.js';

const XHTML = 'http://www.w3.org/1999/xhtml';
const NS_NEW = 'http://www.plcopen.org/xml/tc6_0201';
const POU_KW = { program: 'PROGRAM', functionBlock: 'FUNCTION_BLOCK', function: 'FUNCTION' };
const POU_OF = Object.fromEntries(Object.entries(POU_KW).map(([k, v]) => [v, k]));
/** The variable lists of an interface: the element, the section name, the ST keyword. */
const LISTS = [
    ['localVars', 'local', 'VAR'], ['tempVars', 'temp', 'VAR_TEMP'], ['inputVars', 'input', 'VAR_INPUT'],
    ['outputVars', 'output', 'VAR_OUTPUT'], ['inOutVars', 'inOut', 'VAR_IN_OUT'], ['externalVars', 'external', 'VAR_EXTERNAL'],
    ['globalVars', 'global', 'VAR_GLOBAL'],
];
const BY_TAG = Object.fromEntries(LISTS.map(([tag, section, kw]) => [tag, { section, kw }]));
const BY_SECTION = Object.fromEntries(LISTS.map(([tag, section, kw]) => [section, { tag, kw }]));
const BY_KW = Object.fromEntries(LISTS.map(([tag, section, kw]) => [kw, { tag, section }]));
const FLAGS = [['constant', 'CONSTANT'], ['retain', 'RETAIN'], ['nonretain', 'NON_RETAIN'], ['persistent', 'PERSISTENT'], ['nonpersistent', 'NON_PERSISTENT']];
const ELEMENTARY = new Set(['BOOL', 'BYTE', 'WORD', 'DWORD', 'LWORD', 'SINT', 'INT', 'DINT', 'LINT', 'USINT', 'UINT', 'UDINT', 'ULINT', 'REAL', 'LREAL', 'TIME', 'DATE', 'DT', 'TOD']);
const ALIAS = { DATE_AND_TIME: 'DT', TIME_OF_DAY: 'TOD' };
const BODY_LANGS = ['ST', 'IL', 'LD', 'FBD', 'SFC'];
const LANG_NAME = { IL: 'an instruction list', LD: 'a ladder diagram', FBD: 'a function block diagram', SFC: 'a sequential function chart' };

// ---- elements -----------------------------------------------------------------------------------------------------

const el = (name, attrs = {}, ...children) => ({ name, local: name, attrs: Object.fromEntries(Object.entries(attrs).filter(([, v]) => v !== undefined && v !== null && v !== false)), children: children.flat().filter(c => c !== undefined && c !== null) });
const clone = e => typeof e === 'string' ? e : { ...e, attrs: { ...e.attrs }, children: e.children.map(clone) };
const elementKids = e => (e?.children ?? []).filter(c => typeof c !== 'string');
const bool = v => v === 'true' || v === '1';

/** Canonical form of an XML text for comparing two files as graphs: names, attributes (sorted), children in order, text; layout whitespace between elements is dropped. */
export function xmlGraph(text) {
    const norm = e => {
        const els = elementKids(e);
        const children = els.length
            ? e.children.filter(c => typeof c !== 'string' || c.trim() !== '').map(c => typeof c === 'string' ? c : norm(c))
            : [e.children.filter(c => typeof c === 'string').join('')].filter(s => s !== '');
        return { name: e.name, attrs: Object.fromEntries(Object.entries(e.attrs).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)), children };
    };
    return norm(parseXml(String(text).replace(/\r\n?/g, '\n')));
}

/** An element tree as XML text: elements of elements are indented, an element that holds text is written as it is. */
export function serializeXml(root) {
    const open = e => `<${e.name}${Object.entries(e.attrs).map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join('')}`;
    const inline = e => {
        if (typeof e === 'string') return escapeXml(e);
        return e.children.length ? `${open(e)}>${e.children.map(inline).join('')}</${e.name}>` : `${open(e)}/>`;
    };
    const pretty = (e, d) => {
        const pad = '  '.repeat(d), els = elementKids(e);
        if (!e.children.length) return `${pad}${open(e)}/>`;
        const text = e.children.some(c => typeof c === 'string' && c.trim() !== '');
        if (!els.length || text) return pad + inline(e);
        return `${pad}${open(e)}>\n${els.map(c => pretty(c, d + 1)).join('\n')}\n${pad}</${e.name}>`;
    };
    return `<?xml version="1.0" encoding="utf-8"?>\n${pretty(root, 0)}\n`;
}

// ---- types and values ---------------------------------------------------------------------------------------------

/** A `<type>` (or `<baseType>`, `<returnType>`) as the text IEC 61131-3 writes it. */
export function typeText(holder) {
    const t = elementKids(holder).find(c => c.local !== 'documentation' && c.local !== 'addData');
    if (!t) return '';
    const l = t.local;
    if (l === 'derived') return attr(t, 'name') ?? '';
    if (l === 'string' || l === 'wstring') { const n = attr(t, 'length'); return l.toUpperCase() + (n ? `[${n}]` : ''); }
    if (l === 'array') return `ARRAY[${kids(t, 'dimension').map(d => `${attr(d, 'lower')}..${attr(d, 'upper')}`).join(', ')}] OF ${typeText(kid(t, 'baseType'))}`;
    if (l === 'pointer') return `POINTER TO ${typeText(kid(t, 'baseType'))}`;
    if (l === 'subrangeSigned' || l === 'subrangeUnsigned') { const r = kid(t, 'range'); return `${typeText(kid(t, 'baseType'))}(${attr(r, 'lower')}..${attr(r, 'upper')})`; }
    if (l === 'enum') return `(${kids(kid(t, 'values'), 'value').map(v => attr(v, 'value') !== undefined ? `${attr(v, 'name')} := ${attr(v, 'value')}` : attr(v, 'name')).join(', ')})`;
    if (l === 'struct') return `STRUCT ${kids(t, 'variable').map(v => `${attr(v, 'name')} : ${typeText(kid(v, 'type'))};`).join(' ')} END_STRUCT`;
    return l;
}

/** Split `text` at a separator found outside brackets, quotes and comments. */
function splitTop(text, sep) {
    const out = [];
    let depth = 0, q = null, from = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (q) { if (c === '$') i++; else if (c === q) q = null; continue; }
        if (c === "'" || c === '"') q = c;
        else if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if (depth === 0 && text.startsWith(sep, i)) { out.push(text.slice(from, i)); from = i + sep.length; i += sep.length - 1; }
    }
    out.push(text.slice(from));
    return out;
}

/** The element for a type written as text. Elementary names, STRING[n], ARRAY[a..b] OF t and POINTER TO t become their own elements; any other name is a derived type. */
export function typeNode(tag, text) {
    const t = String(text).trim();
    let m;
    const wrap = inner => el(tag, {}, inner);
    if ((m = /^(W?STRING)\s*(?:[[(]\s*([^\])]+?)\s*[\])])?$/i.exec(t))) return wrap(el(m[1].toLowerCase(), { length: m[2] }));
    if ((m = /^ARRAY\s*\[(.*)\]\s*OF\s+([\s\S]+)$/i.exec(t)))
        return wrap(el('array', {}, splitTop(m[1], ',').map(d => { const [lo, up] = d.split('..').map(s => s.trim()); return el('dimension', { lower: lo, upper: up }); }), typeNode('baseType', m[2])));
    if ((m = /^POINTER\s+TO\s+([\s\S]+)$/i.exec(t))) return wrap(el('pointer', {}, typeNode('baseType', m[1])));
    const up = (ALIAS[t.toUpperCase()] ?? t.toUpperCase());
    if (ELEMENTARY.has(up)) return wrap(el(up));
    return wrap(el('derived', { name: t }));
}

/** An `<initialValue>` as text. */
export function valueText(holder) {
    const v = elementKids(holder)[0];
    if (!v) return '';
    if (v.local === 'simpleValue') return attr(v, 'value') ?? '';
    if (v.local === 'arrayValue')
        return `[${kids(v, 'value').map(x => { const n = attr(x, 'repetitionValue'), s = valueText(x); return n ? `${n}(${s})` : s; }).join(', ')}]`;
    if (v.local === 'structValue') return `(${kids(v, 'value').map(x => `${attr(x, 'member')} := ${valueText(x)}`).join(', ')})`;
    return '';
}

function valueNode(text) {
    const t = String(text).trim();
    const sub = (tag, value) => {
        let m;
        const rep = (m = /^(\d+)\(([\s\S]*)\)$/.exec(value.trim()));
        return el(tag, rep ? { repetitionValue: m[1] } : {}, valueNode(rep ? m[2] : value));
    };
    if (t.startsWith('[') && t.endsWith(']')) return el('arrayValue', {}, splitTop(t.slice(1, -1), ',').map(s => sub('value', s)));
    if (t.startsWith('(') && t.endsWith(')')) {
        const parts = splitTop(t.slice(1, -1), ',').map(p => splitTop(p, ':='));
        if (parts.every(p => p.length === 2))
            return el('structValue', {}, parts.map(([name, value]) => { const n = el('value', { member: name.trim() }, valueNode(value)); return n; }));
    }
    return el('simpleValue', { value: t });
}

// ---- reading ------------------------------------------------------------------------------------------------------

function readVariable(v) {
    const init = kid(v, 'initialValue'), doc = kid(v, 'documentation');
    return {
        name: attr(v, 'name'), type: typeText(kid(v, 'type')),
        ...(attr(v, 'address') ? { address: attr(v, 'address') } : {}),
        ...(init ? { init: valueText(init) } : {}),
        ...(doc && textOf(doc).trim() ? { doc: textOf(doc).trim() } : {}),
    };
}

function readBlocks(iface) {
    return elementKids(iface).filter(c => BY_TAG[c.local]).map(b => ({
        section: BY_TAG[b.local].section,
        ...Object.fromEntries(FLAGS.filter(([f]) => bool(attr(b, f))).map(([f]) => [f, true])),
        vars: kids(b, 'variable').map(readVariable),
    }));
}

function structureOf(lang) {
    const elements = {};
    for (const c of elementKids(lang)) elements[c.local] = (elements[c.local] ?? 0) + 1;
    const names = (tag, fn) => kids(lang, tag).map(fn).filter(Boolean);
    const out = { elements };
    const blocks = names('block', b => ({ type: attr(b, 'typeName'), ...(attr(b, 'instanceName') ? { instance: attr(b, 'instanceName') } : {}) }));
    if (blocks.length) out.blocks = blocks;
    const signals = [...names('inVariable', x => textOf(kid(x, 'expression')).trim()), ...names('outVariable', x => textOf(kid(x, 'expression')).trim()), ...names('inOutVariable', x => textOf(kid(x, 'expression')).trim()), ...names('contact', x => textOf(kid(x, 'variable')).trim()), ...names('coil', x => textOf(kid(x, 'variable')).trim())];
    if (signals.length) out.variables = [...new Set(signals)];
    const steps = names('step', s => ({ name: attr(s, 'name'), ...(bool(attr(s, 'initialStep')) ? { initial: true } : {}) }));
    if (steps.length) out.steps = steps;
    const tr = names('transition', t => attr(t, 'name') ?? '(unnamed)');
    if (tr.length) out.transitions = tr;
    return out;
}

/** A `<body>` → { lang, text } for structured text, { lang, structure } for another language, { lang: 'none' } for no body. */
function readBody(body) {
    const lang = elementKids(body).find(c => BODY_LANGS.includes(c.local));
    if (!lang) return { lang: 'none' };
    // The text is the xhtml element's; the layout whitespace around it in the file is not the program's.
    const text = () => kid(lang, 'xhtml') ? textOf(kid(lang, 'xhtml')) : textOf(lang);
    if (lang.local === 'ST') return { lang: 'ST', text: text() };
    if (lang.local === 'IL') return { lang: 'IL', text: text(), structure: {} };
    return { lang: lang.local, structure: structureOf(lang) };
}

const METHOD_DATA = /\/method$/;
const methodsOf = pou => kids(kid(pou, 'addData'), 'data').filter(d => METHOD_DATA.test(attr(d, 'name') ?? '')).map(d => kid(d, 'Method')).filter(Boolean);

function readMember(m, kind) {
    const iface = kid(m, 'interface');
    return { name: attr(m, 'name'), ...(kind === 'method' ? { returnType: kid(iface, 'returnType') ? typeText(kid(iface, 'returnType')) : '' } : {}), blocks: readBlocks(iface), body: readBody(kid(m, 'body')) };
}

function readPou(p) {
    const iface = kid(p, 'interface');
    const out = {
        name: attr(p, 'name'), pouType: attr(p, 'pouType'),
        returnType: kid(iface, 'returnType') ? typeText(kid(iface, 'returnType')) : '',
        blocks: readBlocks(iface), body: readBody(kid(p, 'body')),
        methods: methodsOf(p).map(m => readMember(m, 'method')),
        actions: kids(kid(p, 'actions'), 'action').map(a => readMember(a, 'action')),
    };
    const vendor = kids(kid(p, 'addData'), 'data').map(d => attr(d, 'name')).filter(n => !METHOD_DATA.test(n ?? ''));
    return { ...out, ...(vendor.length ? { vendorData: vendor } : {}) };
}

/** Every POU element: those of types/pous, then those a vendor nests in a task's instance (CODESYS puts a program there). */
const pouElements = root => [...kids(kid(kid(root, 'types'), 'pous'), 'pou'), ...descendants(kid(root, 'instances'), 'pou')];

function readInstances(root) {
    return kids(kid(kid(root, 'instances'), 'configurations'), 'configuration').map(c => ({
        name: attr(c, 'name'),
        resources: kids(c, 'resource').map(r => ({
            name: attr(r, 'name'),
            tasks: kids(r, 'task').map(t => ({ name: attr(t, 'name'), interval: attr(t, 'interval'), priority: attr(t, 'priority'), instances: kids(t, 'pouInstance').map(i => ({ name: attr(i, 'name'), type: attr(i, 'typeName') })) })),
            instances: kids(r, 'pouInstance').map(i => ({ name: attr(i, 'name'), type: attr(i, 'typeName') })),
        })),
    }));
}

/** Where a POU's body or member cannot become text: one refusal per construct, named. */
function refusalsOf(pou) {
    const out = [];
    const one = (where, body, what) => {
        if (body.lang === 'none' || body.lang === 'ST') return;
        out.push({ what: `${what} is ${LANG_NAME[body.lang]} (${body.lang})`, where, why: `a ${body.lang} body is not converted to structured text, whatever its names suggest; it stays as the PLCopen file has it, and an export keeps it as it is` });
    };
    one(`pou ${pou.name}`, pou.body, `the body of ${pou.name}`);
    for (const m of pou.methods) one(`pou ${pou.name}, method ${m.name}`, m.body, `the body of method ${m.name}`);
    for (const a of pou.actions) one(`pou ${pou.name}, action ${a.name}`, a.body, `the body of action ${a.name}`);
    return out;
}

/**
 * PLCopen XML text → { tree, namespace, header, dataTypes, pous, configurations, refused }. Each POU: name, pouType
 * (program, function, functionBlock), returnType, blocks (variable lists with their variables: name, type, address,
 * init, doc), body ({ lang: 'ST', text } or { lang, structure } for a language this does not convert), methods (CODESYS
 * vendor data), actions, the vendor data it does not read. A file that is no PLCopen project throws.
 */
export function readPlcopen(text) {
    let root;
    try { root = parseXml(String(text).replace(/\r\n?/g, '\n')); }
    catch (e) { throw Error(`not XML: ${e.message}`); }
    const ns = attr(root, 'xmlns') ?? '';
    if (root.local !== 'project' || !/^http:\/\/www\.plcopen\.org\/xml\/tc6/.test(ns))
        throw Error(`not a PLCopen XML project: the root is <${root.name}> in "${ns}" (PLCopen TC6 XML is <project xmlns="http://www.plcopen.org/xml/tc6_0201">)`);
    const types = kid(root, 'types');
    const pous = pouElements(root).map(readPou);
    const fh = kid(root, 'fileHeader'), ch = kid(root, 'contentHeader');
    return {
        tree: root, namespace: ns,
        header: { ...(fh ? { company: attr(fh, 'companyName'), product: attr(fh, 'productName'), version: attr(fh, 'productVersion'), created: attr(fh, 'creationDateTime') } : {}), ...(ch ? { name: attr(ch, 'name') } : {}) },
        dataTypes: kids(kid(types, 'dataTypes'), 'dataType').map(d => ({ name: attr(d, 'name'), type: typeText(kid(d, 'baseType')), ...(kid(d, 'initialValue') ? { init: valueText(kid(d, 'initialValue')) } : {}) })),
        pous, configurations: readInstances(root),
        refused: pous.flatMap(refusalsOf),
    };
}

// ---- printing: a POU as IEC 61131-3 text --------------------------------------------------------------------------

const trimLines = s => String(s ?? '').replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');

function printBlocks(blocks) {
    const out = [];
    for (const b of blocks) {
        out.push(`${BY_SECTION[b.section].kw}${FLAGS.filter(([f]) => b[f]).map(([, w]) => ` ${w}`).join('')}`);
        for (const v of b.vars)
            out.push(`    ${v.name}${v.address ? ` AT ${v.address}` : ''} : ${v.type}${v.init !== undefined ? ` := ${v.init}` : ''};${v.doc ? ` (* ${v.doc.replace(/\*\)/g, '* )')} *)` : ''}`);
        out.push('END_VAR');
    }
    return out;
}

const textual = m => m.body?.lang === 'ST' || m.body?.lang === 'none';

/** A POU as structured text: its header, variable lists, body, then its actions and methods. A method or action in another language is left out (readPlcopen refuses it by name). */
export function printStructuredText(pou) {
    const out = [`${POU_KW[pou.pouType]} ${pou.name}${pou.pouType === 'function' && pou.returnType ? ` : ${pou.returnType}` : ''}`, ...printBlocks(pou.blocks)];
    const body = trimLines(pou.body?.text);
    if (body) out.push(body);
    for (const a of (pou.actions ?? []).filter(textual)) out.push(`ACTION ${a.name}:`, ...(trimLines(a.body?.text) ? [trimLines(a.body.text)] : []), 'END_ACTION');
    for (const m of (pou.methods ?? []).filter(textual)) out.push(`METHOD ${m.name}${m.returnType ? ` : ${m.returnType}` : ''}`, ...printBlocks(m.blocks), ...(trimLines(m.body?.text) ? [trimLines(m.body.text)] : []), 'END_METHOD');
    out.push(`END_${POU_KW[pou.pouType]}`);
    return out.join('\n') + '\n';
}

// ---- parsing: IEC 61131-3 text → POUs -----------------------------------------------------------------------------

function tokenize(src) {
    const toks = [];
    let i = 0, line = 1, col = 1;
    const step = n => { for (let k = 0; k < n; k++) { if (src[i] === '\n') { line++; col = 1; } else col++; i++; } };
    const fail = (msg, at) => { throw new PlcError(msg, at); };
    while (i < src.length) {
        const c = src[i], at = { line, col }, s = i;
        if (/\s/.test(c)) { step(1); continue; }
        if (src.startsWith('(*', i)) {
            let depth = 0, j = i;
            for (; j < src.length; j++) {
                if (src.startsWith('(*', j)) { depth++; j++; }
                else if (src.startsWith('*)', j)) { depth--; j++; if (!depth) break; }
            }
            if (depth) fail('a comment (* is never closed', at);
            step(j + 1 - i);
            toks.push({ t: 'comment', v: src.slice(s + 2, j - 1), s, e: i, at, line0: at.line });
            continue;
        }
        if (src.startsWith('//', i)) { const end = src.indexOf('\n', i); step((end < 0 ? src.length : end) - i); toks.push({ t: 'comment', v: src.slice(s + 2, i), s, e: i, at, line: true }); continue; }
        if (c === '{') fail('a pragma { } is vendor data; this export does not write it', at);
        if (c === "'" || c === '"') {
            let j = i + 1;
            while (j < src.length && src[j] !== c) j += src[j] === '$' ? 2 : 1;
            if (j >= src.length) fail('a string is never closed', at);
            step(j + 1 - i);
            toks.push({ t: 'string', v: src.slice(s, i), s, e: i, at });
            continue;
        }
        let m;
        if ((m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i, i + 200)))) { step(m[0].length); toks.push({ t: 'word', v: m[0], u: m[0].toUpperCase(), s, e: i, at }); continue; }
        if (src.startsWith(':=', i)) { step(2); toks.push({ t: 'op', v: ':=', s, e: i, at }); continue; }
        step(1);
        toks.push({ t: 'op', v: c, s, e: i, at });
    }
    return toks;
}

/**
 * Structured text → { pous } in the model readPlcopen gives. `PROGRAM`, `FUNCTION_BLOCK` and `FUNCTION` with their
 * `VAR…END_VAR` lists (a trailing `(* doc *)` on a variable's line is its documentation), body text, `ACTION` and
 * `METHOD`. EXTENDS, IMPLEMENTS, pragmas and method modifiers are vendor data: they throw a PlcError naming the line.
 */
export function parseStructuredText(src) {
    src = String(src).replace(/\r\n?/g, '\n');
    const toks = tokenize(src);
    let p = 0;
    const sig = () => { while (toks[p]?.t === 'comment') p++; return toks[p]; };
    /** The next token that is no comment, without moving: comments stay in the text that follows. */
    const peek = () => { let q = p; while (toks[q]?.t === 'comment') q++; return toks[q]; };
    const fail = (msg, t) => { throw new PlcError(msg, t?.at ?? toks.at(-1)?.at ?? { line: 1, col: 1 }); };
    const lineEnd = from => { const k = src.indexOf('\n', from); return k < 0 ? src.length : k; };

    function parseBlock() {
        const t = toks[p++];
        const { section } = BY_KW[t.u];
        const block = { section, vars: [] };
        for (;;) {
            const w = sig();
            if (!w) fail(`${t.v} is never closed by END_VAR`, t);
            if (w.u === 'CONSTANT' || w.u === 'RETAIN' || w.u === 'NON_RETAIN' || w.u === 'PERSISTENT' || w.u === 'NON_PERSISTENT') { block[FLAGS.find(([, k]) => k === w.u)[0]] = true; p++; continue; }
            break;
        }
        for (;;) {
            const first = sig();
            if (!first) fail(`${t.v} is never closed by END_VAR`, t);
            if (first.u === 'END_VAR') { p++; return block; }
            // one declaration: names [AT address] : type [:= init] ;
            let q = p, depth = 0, colon = -1, assign = -1, at = -1, semi = -1;
            for (; q < toks.length; q++) {
                const k = toks[q];
                if (k.t === 'op') {
                    if (k.v === '(' || k.v === '[') depth++;
                    else if (k.v === ')' || k.v === ']') depth--;
                    else if (depth === 0 && k.v === ':' && colon < 0) colon = q;
                    else if (depth === 0 && k.v === ':=' && assign < 0) assign = q;
                    else if (depth === 0 && k.v === ';') { semi = q; break; }
                }
                else if (k.t === 'word' && k.u === 'AT' && colon < 0 && at < 0) at = q;
                else if (k.t === 'word' && k.u === 'END_VAR') break;
            }
            if (colon < 0 || semi < 0) fail(`a declaration needs "name : type;" up to its semicolon`, first);
            const nameEnd = at >= 0 ? at : colon;
            const names = toks.slice(p, nameEnd).filter(k => k.t !== 'comment');
            const ids = [];
            for (let k = 0; k < names.length; k++) {
                if (k % 2 === 0) { if (names[k].t !== 'word') fail(`expected a variable name`, names[k]); ids.push(names[k].v); }
                else if (names[k].v !== ',') fail(`expected "," between variable names`, names[k]);
            }
            if (!ids.length) fail('a declaration has no name', first);
            const address = at >= 0 ? src.slice(toks[at].e, toks[colon].s).trim() : undefined;
            const typeEnd = assign >= 0 ? toks[assign].s : toks[semi].s;
            const type = src.slice(toks[colon].e, typeEnd).trim();
            if (!type) fail('a declaration has no type', toks[colon]);
            const init = assign >= 0 ? src.slice(toks[assign].e, toks[semi].s).trim() : undefined;
            p = semi + 1;
            let doc;
            const c = toks[p];
            if (c?.t === 'comment' && !c.line && !src.slice(toks[semi].e, c.s).includes('\n')) { doc = c.v.trim(); p++; }
            for (const name of ids)
                block.vars.push({ name, type, ...(address ? { address } : {}), ...(init !== undefined ? { init } : {}), ...(doc ? { doc } : {}) });
        }
    }

    /** Variable lists, then the body up to a stop word: → { blocks, body, bodyEnd }. `from`: where the declarations start. */
    function parseUnit(from, stops) {
        const blocks = [];
        let bodyStart = from;
        for (;;) {
            const w = peek();
            if (w && w.t === 'word' && BY_KW[w.u]) { p = toks.indexOf(w); blocks.push(parseBlock()); bodyStart = toks[p - 1].e; }
            else break;
        }
        let end = null;
        for (; p < toks.length; p++) {
            const k = toks[p];
            if (k.t === 'word' && (stops.includes(k.u))) { end = k; break; }
            if (k.t === 'word' && BY_KW[k.u]) fail(`${k.v} after the body began: put every variable list before the code`, k);
        }
        if (!end) fail(`expected ${stops.at(-1)}`, toks.at(-1));
        return { blocks, text: trimLines(src.slice(bodyStart, end.s)), end };
    }

    const pous = [];
    while (sig()) {
        const head = toks[p++];
        const pouType = POU_OF[head.u];
        if (!pouType || head.t !== 'word') fail(`expected PROGRAM, FUNCTION_BLOCK or FUNCTION, found "${head.v}"`, head);
        const nameTok = toks[p++];
        if (!nameTok || nameTok.t !== 'word') fail(`expected the name of the ${head.u.toLowerCase()}`, nameTok ?? head);
        let returnType = '';
        const afterName = peek();
        if (afterName?.v === ':') {
            const from = afterName.e, to = lineEnd(from);
            returnType = src.slice(from, to).trim();
            p = toks.indexOf(afterName);
            while (toks[p] && toks[p].s < to) p++;
        }
        else if (afterName && (afterName.u === 'EXTENDS' || afterName.u === 'IMPLEMENTS'))
            fail(`${afterName.v} is CODESYS inheritance (vendor data of the PLCopen file); this export does not write it`, afterName);
        if (pouType === 'function' && !returnType) fail('a FUNCTION needs a result type: FUNCTION name : type', nameTok);
        const unit = parseUnit(toks[p - 1].e, ['METHOD', 'ACTION', `END_${head.u}`]);
        const pou = { name: nameTok.v, pouType, returnType, blocks: unit.blocks, body: { lang: 'ST', text: unit.text }, methods: [], actions: [] };
        let stop = unit.end;
        while (stop.u !== `END_${head.u}`) {
            const isMethod = stop.u === 'METHOD';
            p++;
            const nt = toks[p++];
            if (!nt || nt.t !== 'word') fail(`expected the name of the ${stop.v.toLowerCase()}`, nt ?? stop);
            if (isMethod && ['PUBLIC', 'PRIVATE', 'PROTECTED', 'INTERNAL', 'FINAL', 'ABSTRACT', 'OVERRIDE'].includes(nt.u))
                fail(`${nt.v} is a CODESYS method modifier (vendor data); this export does not write it`, nt);
            let rt = '';
            const sep = peek();
            if (sep?.v === ':') {
                const from = sep.e, to = lineEnd(from);
                rt = src.slice(from, to).trim();
                p = toks.indexOf(sep);
                while (toks[p] && toks[p].s < to) p++;
            }
            const endKw = isMethod ? 'END_METHOD' : 'END_ACTION';
            const u = parseUnit(toks[p - 1].e, [endKw]);
            if (isMethod) pou.methods.push({ name: nt.v, returnType: rt, blocks: u.blocks, body: { lang: 'ST', text: u.text } });
            else pou.actions.push({ name: nt.v, blocks: [], body: { lang: 'ST', text: u.text } });
            p++; // the END_METHOD / END_ACTION
            if (!isMethod && u.blocks.length) fail('an ACTION has no variable lists of its own', nt);
            const next = sig();
            if (!next || !['METHOD', 'ACTION', `END_${head.u}`].includes(next.u)) fail(`expected METHOD, ACTION or END_${head.u}`, next ?? stop);
            stop = next;
            if (stop.u === `END_${head.u}`) break;
        }
        p = toks.indexOf(stop) + 1;
        pous.push(pou);
    }
    if (!pous.length) throw new PlcError('no PROGRAM, FUNCTION_BLOCK or FUNCTION in the text');
    return { pous };
}

/** Whether a POU opens in the PLC view (docs/plc.md): its text is in the subset of the IR. */
export function inPlcSubset(pou) {
    if (pou.pouType !== 'program' || pou.methods?.length || pou.actions?.length || pou.body?.lang !== 'ST') return false;
    try { parseST(printStructuredText(pou)); return true; }
    catch { return false; }
}

// ---- writing --------------------------------------------------------------------------------------------------------

const varElement = v => el('variable', { name: v.name, address: v.address },
    typeNode('type', v.type), v.init !== undefined ? el('initialValue', {}, valueNode(v.init)) : null,
    v.doc ? el('documentation', {}, el('xhtml', { xmlns: XHTML }, v.doc)) : null);
const blockElement = b => el(BY_SECTION[b.section].tag, Object.fromEntries(FLAGS.filter(([f]) => b[f]).map(([f]) => [f, 'true'])), b.vars.map(varElement));
const stBody = text => el('body', {}, el('ST', {}, el('xhtml', { xmlns: XHTML }, text)));
const sorted = v => Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v;
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const normBody = b => b?.lang === 'ST' ? { lang: 'ST', text: trimLines(b.text) } : b?.lang === 'none' ? { lang: 'ST', text: '' } : b;

/** The interface of `host` rebuilt from blocks (and a result type); a list or variable the text left as it was stays the same element. */
function setInterface(host, blocks, returnType, oldModel) {
    let iface = kid(host, 'interface');
    if (!iface) {
        iface = el('interface');
        host.children.splice(Math.max(0, host.children.findIndex(c => typeof c !== 'string' && ['body', 'actions', 'transitions', 'addData'].includes(c.local))), 0, iface);
    }
    const oldLists = elementKids(iface).filter(c => BY_TAG[c.local]);
    const pool = oldLists.map((e, i) => ({ e, model: oldModel.blocks[i] }));
    const lists = blocks.map(b => {
        const k = pool.findIndex(o => same(o.model, b));
        if (k >= 0) return pool.splice(k, 1)[0].e;
        return blockElement(b);
    });
    const oldRt = kid(iface, 'returnType');
    const rt = returnType ? (oldRt && typeText(oldRt) === returnType ? oldRt : typeNode('returnType', returnType)) : null;
    const rest = elementKids(iface).filter(c => !BY_TAG[c.local] && c.local !== 'returnType');
    iface.children = [rt, ...lists, ...rest].filter(Boolean);
}

function setBody(host, text) {
    let body = kid(host, 'body');
    if (!body) {
        body = stBody(text);
        const at = host.children.findIndex(c => typeof c !== 'string' && ['addData', 'documentation'].includes(c.local));
        if (at < 0) host.children.push(body);
        else host.children.splice(at, 0, body);
        return;
    }
    let st = kid(body, 'ST');
    if (!st) { st = el('ST'); body.children = [st, ...body.children]; }
    const x = kid(st, 'xhtml');
    if (x) x.children = [text];
    else st.children = [el('xhtml', { xmlns: XHTML }, text)];
}

function modelOf(m, kind) { return readMember(m, kind); }

/** Apply a member (method or action) of the text onto its element; → whether it changed. */
function applyMember(host, m, oldModel, kind) {
    const wasInterface = { blocks: oldModel.blocks, returnType: oldModel.returnType ?? '' };
    const next = { blocks: m.blocks, returnType: m.returnType ?? '' };
    let changed = false;
    if (!same(wasInterface, next)) { setInterface(host, m.blocks, m.returnType ?? '', { blocks: oldModel.blocks }); changed = true; }
    if (trimLines(oldModel.body.text) !== trimLines(m.body.text) || oldModel.body.lang === 'none') {
        if (!(oldModel.body.lang === 'none' && !trimLines(m.body.text))) { setBody(host, m.body.text); changed = true; }
    }
    return changed;
}

function pouElement(pou) {
    const iface = el('interface', {}, pou.returnType ? typeNode('returnType', pou.returnType) : null, pou.blocks.map(blockElement));
    const actions = pou.actions.length ? el('actions', {}, pou.actions.map(a => el('action', { name: a.name }, stBody(a.body.text)))) : null;
    const methods = pou.methods.length ? el('addData', {}, pou.methods.map(methodData)) : null;
    return el('pou', { name: pou.name, pouType: pou.pouType }, iface, actions, stBody(pou.body.text), methods);
}
const methodData = m => el('data', { name: 'http://www.3s-software.com/plcopenxml/method', handleUnknown: 'implementation' },
    el('Method', { name: m.name }, el('interface', {}, m.returnType ? typeNode('returnType', m.returnType) : null, m.blocks.map(blockElement)), stBody(m.body.text), el('addData')));

/**
 * Write PLCopen XML for `pous` (from parseStructuredText). With `base` (PLCopen XML text) the base is the document: a
 * POU the text names replaces its variables and structured-text body in the base's element and nothing else of it; a
 * POU the base lacks is added; every other POU, data type, configuration, graphic and vendor datum stays as the base
 * has it. A POU the text names that the base holds in another language (LD, FBD, SFC, IL), or as another kind of POU,
 * is refused by name and left as it is. Without a base, a new project is written (`now`: its creation time).
 * → { xml, added, replaced, unchanged, kept, refused }.
 */
export function writePlcopen({ pous, base, name = 'project', company = '', product = 'CommandAGI', version = '', now = '' } = {}) {
    const report = { added: [], replaced: [], unchanged: [], kept: [], refused: [] };
    let root, pousEl;
    if (base !== undefined && base !== null) {
        root = readPlcopen(base).tree;
        let types = kid(root, 'types');
        if (!types) { types = el('types', {}, el('dataTypes')); root.children.push(types); }
        pousEl = kid(types, 'pous');
        if (!pousEl) { pousEl = el('pous'); types.children.push(pousEl); }
    }
    else {
        const scale = el('scaling', { x: '1', y: '1' });
        pousEl = el('pous');
        root = el('project', { xmlns: NS_NEW, 'xmlns:xhtml': XHTML },
            el('fileHeader', { companyName: company, productName: product, productVersion: version, creationDateTime: now }),
            el('contentHeader', { name }, el('coordinateInfo', {}, el('fbd', {}, scale), el('ld', {}, clone(scale)), el('sfc', {}, clone(scale)))),
            el('types', {}, el('dataTypes'), pousEl),
            el('instances', {}, el('configurations')));
    }
    const named = new Set();
    for (const pou of pous) {
        if (named.has(pou.name)) throw Error(`the POU ${pou.name} is named twice`);
        named.add(pou.name);
        const target = pouElements(root).find(e => attr(e, 'name') === pou.name);
        if (!target) { pousEl.children.push(pouElement(pou)); report.added.push(pou.name); continue; }
        const old = readPou(target);
        const refuse = why => report.refused.push({ what: `the POU ${pou.name} of the text`, where: `pou ${pou.name}`, why });
        if (old.pouType !== pou.pouType) { refuse(`the base holds ${pou.name} as a ${old.pouType}, the text as a ${pou.pouType}; the kind of a POU is not changed by an export`); continue; }
        if (!['ST', 'none'].includes(old.body.lang)) { refuse(`the base holds ${pou.name} as ${LANG_NAME[old.body.lang]} (${old.body.lang}); the text would replace a diagram, which is never done; the base's POU is kept`); continue; }
        let changed = false;
        if (!same({ blocks: old.blocks, returnType: old.returnType }, { blocks: pou.blocks, returnType: pou.returnType })) { setInterface(target, pou.blocks, pou.returnType, old); changed = true; }
        if (trimLines(old.body.text) !== trimLines(pou.body.text) && !(old.body.lang === 'none' && !trimLines(pou.body.text))) { setBody(target, pou.body.text); changed = true; }
        // actions
        for (const a of pou.actions) {
            const actions = kid(target, 'actions') ?? (() => { const e = el('actions'), at = target.children.indexOf(kid(target, 'body')); if (at < 0) target.children.push(e); else target.children.splice(at, 0, e); return e; })();
            const ae = kids(actions, 'action').find(x => attr(x, 'name') === a.name);
            if (!ae) { actions.children.push(el('action', { name: a.name }, stBody(a.body.text))); changed = true; continue; }
            const om = modelOf(ae, 'action');
            if (!['ST', 'none'].includes(om.body.lang)) { report.refused.push({ what: `the action ${a.name} of the text`, where: `pou ${pou.name}, action ${a.name}`, why: `the base holds it as ${LANG_NAME[om.body.lang]} (${om.body.lang}); kept` }); continue; }
            if (applyMember(ae, a, om, 'action')) changed = true;
        }
        // methods (CODESYS vendor data)
        for (const m of pou.methods) {
            let addData = kid(target, 'addData');
            if (!addData) { addData = el('addData'); target.children.push(addData); }
            const me = methodsOf(target).find(x => attr(x, 'name') === m.name);
            if (!me) { addData.children.push(methodData(m)); changed = true; continue; }
            const om = modelOf(me, 'method');
            if (!['ST', 'none'].includes(om.body.lang)) { report.refused.push({ what: `the method ${m.name} of the text`, where: `pou ${pou.name}, method ${m.name}`, why: `the base holds it as ${LANG_NAME[om.body.lang]} (${om.body.lang}); kept` }); continue; }
            if (applyMember(me, m, om, 'method')) changed = true;
        }
        const keptMembers = [...old.methods.map(m => m.name).filter(n => !pou.methods.some(m => m.name === n)).map(n => `method ${n}`), ...old.actions.map(a => a.name).filter(n => !pou.actions.some(a => a.name === n)).map(n => `action ${n}`)];
        if (keptMembers.length) report.kept.push(...keptMembers.map(m => `${pou.name}: ${m}`));
        (changed ? report.replaced : report.unchanged).push(pou.name);
    }
    for (const p of pouElements(root)) if (!named.has(attr(p, 'name'))) report.kept.push(attr(p, 'name'));
    return { xml: serializeXml(root), ...report };
}
