/**
 * The market file in code (docs/formats.md § market file): `<name>.market.tsx`, `.market.py` or `.market.rs`, one
 * `<market>` element whose children are its records, in time order. The SDKs declare it (`commandagi/design`
 * `market.ts`, Python `commandagi.design.market`, Rust `commandagi::design::market`); this module reads and writes the
 * one form a recording takes, without running the file, so the host, the api worker and the page read a growing file
 * at the speed it grows. A record is an element with literal text attributes; anything the file computes is refused by
 * name and line, never guessed at.
 *
 * A writer inserts each new record after the last one, before the closing of `<market>`: the bytes before that point
 * never change, so a reader that holds the file reads again only from where its closing (`tailOf`) began.
 *
 *   TSX     <quote t="…" sym="NRTH" last="185.09" />          <book t="…" sym="NRTH"><bid price="…" qty="…" />…</book>
 *   Python  quote(t="…", sym="NRTH", last="185.09"),         book(bid(price="…", qty="…"), …, t="…", sym="NRTH"),
 *   Rust    quote().t("…").sym("NRTH").last("185.09"),        book([bid().price("…").qty("…"), …]).t("…").sym("NRTH"),
 *
 * Pure: no DOM, no network, no file system.
 */

/** The languages a market file is written in, by its name. */
export const MARKET_FILE = /\.market\.(tsx|py|rs)$/i;
export const marketLanguage = path => { const m = MARKET_FILE.exec(String(path ?? '')); return m && String(path).length > m[0].length ? m[1].toLowerCase() : null; };

/** Where a record's lists are children: a book's levels, an account's holdings, open orders and problems. */
const CHILD_LISTS = {
    book: [['bid', 'bids', 'level'], ['ask', 'asks', 'level']],
    account: [['holding', 'positions', 'attrs'], ['open-order', 'open', 'attrs'], ['problem', 'problems', 'text']],
};
const CHILD_TAGS = { book: ['bid', 'ask'], account: ['holding', 'open-order', 'problem'] };

class ReadError extends Error {
    constructor(message, at) { super(message); this.at = at; }
}

// ─── reading: one element tree, whatever the language ──────────────────────────────────────────────────────────────
// An element: { tag, attrs: [[name, value, at]], children: [element], at, end }. A value is text, or
// { number: '<digits as written>' } for a number literal, which the record reader refuses where text is required.

const isSpace = c => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const NAME = /[A-Za-z0-9_-]/;

function scanner(text) {
    let i = 0;
    const s = {
        get i() { return i; },
        set i(v) { i = v; },
        peek: (n = 0) => text[i + n],
        startsWith: w => text.startsWith(w, i),
        eof: () => i >= text.length,
        fail: (message, at = i) => { throw new ReadError(message, at); },
        name() {
            const from = i;
            while (i < text.length && NAME.test(text[i])) i++;
            if (i === from) s.fail(`a name is expected at "${text.slice(i, i + 12)}"`);
            return text.slice(from, i);
        },
        expect(w) { if (!text.startsWith(w, i)) s.fail(`"${w}" is expected at "${text.slice(i, i + 12)}"`); i += w.length; },
    };
    return s;
}

/** A quoted string at `s.i` in JS, Python or Rust escapes. */
function quoted(s, text, lang) {
    const q = text[s.i];
    let raw = false, hashes = 0;
    if (lang === 'rs' && q === 'r') {
        raw = true;
        s.i++;
        while (text[s.i] === '#') { hashes++; s.i++; }
    }
    const open = text[s.i];
    if (open !== '"' && open !== "'" && open !== '`') s.fail('a quoted text is expected');
    if (lang === 'rs' && open !== '"') s.fail('a Rust text is written in double quotes');
    const start = s.i;
    s.i++;
    let out = '';
    for (;;) {
        if (s.i >= text.length) s.fail('a text is not closed', start);
        const c = text[s.i];
        if (raw) {
            if (c === '"' && text.slice(s.i + 1, s.i + 1 + hashes) === '#'.repeat(hashes)) { s.i += 1 + hashes; return out; }
            out += c;
            s.i++;
            continue;
        }
        if (c === open) { s.i++; return out; }
        if (open === '`' && c === '$' && text[s.i + 1] === '{') s.fail('a text that computes a value (${…}) is not read: write the text itself', s.i);
        if (c === '\n' && open !== '`' && !(lang === 'rs')) s.fail('a text is not closed on its line', start);
        if (c !== '\\') { out += c; s.i++; continue; }
        const e = text[s.i + 1];
        s.i += 2;
        if (e === 'n') out += '\n';
        else if (e === 't') out += '\t';
        else if (e === 'r') out += '\r';
        else if (e === '0') out += '\0';
        else if (e === 'b' && lang !== 'rs') out += '\b';
        else if (e === 'f' && lang !== 'rs') out += '\f';
        else if (e === 'v' && lang === 'tsx') out += '\v';
        else if (e === '\n') { if (lang === 'rs') while (isSpace(text[s.i])) s.i++; }
        else if (e === 'x') { out += String.fromCharCode(parseInt(text.slice(s.i, s.i + 2), 16)); s.i += 2; }
        else if (e === 'u' && text[s.i] === '{') {
            const close = text.indexOf('}', s.i);
            out += String.fromCodePoint(parseInt(text.slice(s.i + 1, close), 16));
            s.i = close + 1;
        }
        else if (e === 'u') { out += String.fromCharCode(parseInt(text.slice(s.i, s.i + 4), 16)); s.i += 4; }
        else if (e === 'U' && lang === 'py') { out += String.fromCodePoint(parseInt(text.slice(s.i, s.i + 8), 16)); s.i += 8; }
        else out += e;
    }
}

/** A literal value at `s.i`: text, or a number as written. Anything else is code that computes, refused by name. */
function literal(s, text, lang, what) {
    const c = text[s.i];
    if (c === '"' || c === "'" || c === '`' || (lang === 'rs' && c === 'r' && (text[s.i + 1] === '"' || text[s.i + 1] === '#')))
        return quoted(s, text, lang);
    const num = /^-?\d[\d_]*(\.\d+)?([eE][+-]?\d+)?(_?[a-z]\d*)?/.exec(text.slice(s.i));
    if (num) { s.i += num[0].length; return { number: num[0] }; }
    const end = text.slice(s.i).search(/[,)\]}\n]/);
    s.fail(`${what} is computed by \`${text.slice(s.i, s.i + Math.max(1, Math.min(end < 0 ? 40 : end, 40))).trim()}\`: a market file records literal text`);
}

/** Skip spaces and comments: `//` and `/* *\/` (TSX, Rust; and `{/* *\/}` between JSX children), `#` (Python). */
function skip(s, text, lang, jsxChildren = false) {
    for (;;) {
        while (s.i < text.length && isSpace(text[s.i])) s.i++;
        if (lang === 'py' && text[s.i] === '#') { while (s.i < text.length && text[s.i] !== '\n') s.i++; continue; }
        if (lang !== 'py' && text.startsWith('//', s.i)) { while (s.i < text.length && text[s.i] !== '\n') s.i++; continue; }
        if (lang !== 'py' && text.startsWith('/*', s.i)) { const e = text.indexOf('*/', s.i + 2); s.i = e < 0 ? text.length : e + 2; continue; }
        if (jsxChildren && /^\{\s*\/\*/.test(text.slice(s.i, s.i + 40))) {
            const e = text.indexOf('*/', s.i);
            const close = e < 0 ? -1 : text.indexOf('}', e);
            s.i = close < 0 ? text.length : close + 1;
            continue;
        }
        return;
    }
}

const decodeEntities = v => v.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()]);

function jsxElement(s, text) {
    const at = s.i;
    s.expect('<');
    const tag = s.name();
    const attrs = [], children = [];
    for (;;) {
        skip(s, text, 'tsx');
        if (s.eof()) s.fail(`<${tag}> is not closed`, at);
        if (s.startsWith('/>')) { s.i += 2; return { tag, attrs, children, at, end: s.i }; }
        if (s.peek() === '>') { s.i++; break; }
        if (s.startsWith('{...')) s.fail(`<${tag}> takes its attributes from a spread: a market file records literal text`);
        const nameAt = s.i, name = s.name();
        skip(s, text, 'tsx');
        if (s.peek() !== '=') s.fail(`<${tag}> ${name} has no value: a market file records text`, nameAt);
        s.i++;
        skip(s, text, 'tsx');
        let value;
        if (s.peek() === '"' || s.peek() === "'") {
            const q = s.peek(), close = text.indexOf(q, s.i + 1);
            if (close < 0) s.fail(`<${tag}> ${name}'s text is not closed`, nameAt);
            value = decodeEntities(text.slice(s.i + 1, close));
            s.i = close + 1;
        }
        else if (s.peek() === '{') {
            s.i++;
            skip(s, text, 'tsx');
            value = literal(s, text, 'tsx', `<${tag}> ${name}`);
            skip(s, text, 'tsx');
            if (s.peek() !== '}') s.fail(`<${tag}> ${name} is computed: a market file records literal text`, nameAt);
            s.i++;
        }
        else s.fail(`<${tag}> ${name} has no value`, nameAt);
        attrs.push([name, value, nameAt]);
    }
    for (;;) {
        skip(s, text, 'tsx', true);
        if (s.eof()) s.fail(`<${tag}> is not closed`, at);
        if (s.startsWith('</')) {
            s.i += 2;
            const close = s.name();
            if (close !== tag) s.fail(`</${close}> closes <${tag}>`);
            skip(s, text, 'tsx');
            s.expect('>');
            return { tag, attrs, children, at, end: s.i };
        }
        if (s.peek() === '<') { children.push(jsxElement(s, text)); continue; }
        if (s.peek() === '{') s.fail(`<${tag}> holds code between its tags: a market file records one element per record`);
        const textEnd = text.indexOf('<', s.i);
        s.fail(`<${tag}>: text is not read ("${text.slice(s.i, textEnd < 0 ? s.i + 30 : Math.min(textEnd, s.i + 30)).trim()}")`);
    }
}

const camel = name => name.replace(/_+$/, '').replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

function pyCall(s, text) {
    const at = s.i, callee = s.name();
    const tag = callee.replace(/_+$/, '').replace(/_/g, '-');
    skip(s, text, 'py');
    s.expect('(');
    const attrs = [], children = [];
    for (;;) {
        skip(s, text, 'py');
        if (s.eof()) s.fail(`${callee}(…) is not closed`, at);
        if (s.peek() === ')') { s.i++; return { tag, attrs, children, at, end: s.i }; }
        if (s.peek() === '*') s.fail(`${callee}(…) takes its children from an expression (*…): a market file records one call per record`);
        const argAt = s.i;
        const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(s.i))?.[0];
        if (!word) s.fail(`${callee}(…) holds an expression: a market file records one call per record`);
        s.i += word.length;
        skip(s, text, 'py');
        if (s.peek() === '=' && text[s.i + 1] !== '=') {
            s.i++;
            skip(s, text, 'py');
            if (word === 'True' || word === 'False' || word === 'None') s.fail(`${word} is not an attribute`, argAt);
            const valueAt = s.i;
            if (/^(True|False|None)\b/.test(text.slice(s.i))) s.fail(`${callee}(…) ${word} is ${text.slice(s.i).match(/^\w+/)[0]}: a market file records text`, valueAt);
            attrs.push([camel(word), literal(s, text, 'py', `${callee}(…) ${word}`), argAt]);
            if (attrs.at(-1)[0] === camel(word) && /__/.test(word)) attrs.at(-1)[0] = word.replace(/__/g, '_');
        }
        else if (s.peek() === '(') {
            s.i = argAt;
            if (attrs.length) s.fail(`${callee}(…): a child after its keywords`, argAt);
            children.push(pyCall(s, text));
        }
        else s.fail(`${callee}(…) holds \`${word}\`: a market file records one call per record`, argAt);
        skip(s, text, 'py');
        if (s.peek() === ',') { s.i++; continue; }
        if (s.peek() !== ')') s.fail(`"," or ")" is expected in ${callee}(…)`);
    }
}

function rsExpr(s, text) {
    const at = s.i, callee = s.name();
    const tag = callee.replace(/_+$/, '').replace(/_/g, '-');
    skip(s, text, 'rs');
    s.expect('(');
    skip(s, text, 'rs');
    const attrs = [], children = [];
    if (s.peek() === '[' || (s.startsWith('vec!') && (s.i += 4))) {
        skip(s, text, 'rs');
        s.expect('[');
        for (;;) {
            skip(s, text, 'rs');
            if (s.eof()) s.fail(`${callee}([…]) is not closed`, at);
            if (s.peek() === ']') { s.i++; break; }
            children.push(rsExpr(s, text));
            skip(s, text, 'rs');
            if (s.peek() === ',') { s.i++; continue; }
            if (s.peek() !== ']') s.fail(`"," or "]" is expected in ${callee}([…])`);
        }
        skip(s, text, 'rs');
    }
    else if (s.peek() !== ')') s.fail(`${callee}(…) takes no argument: its fields are methods (.sym("…"))`);
    s.expect(')');
    for (;;) {
        const before = s.i;
        skip(s, text, 'rs');
        if (s.peek() !== '.') { s.i = before; return { tag, attrs, children, at, end: s.i }; }
        s.i++;
        skip(s, text, 'rs');
        const nameAt = s.i, method = s.name();
        skip(s, text, 'rs');
        s.expect('(');
        skip(s, text, 'rs');
        let name = camel(method.replace(/^r#/, ''));
        if (method === 'attr') {
            name = quoted(s, text, 'rs');
            skip(s, text, 'rs');
            s.expect(',');
            skip(s, text, 'rs');
        }
        if (/^(true|false)\b/.test(text.slice(s.i))) s.fail(`${tag} ${name} is ${text.slice(s.i).match(/^\w+/)[0]}: a market file records text`);
        attrs.push([name, literal(s, text, 'rs', `${callee}().${method}(…)`), nameAt]);
        skip(s, text, 'rs');
        if (s.peek() === ',') { s.i++; skip(s, text, 'rs'); }
        s.expect(')');
    }
}

/** The root `market` element of a file's text and where it starts, or a ReadError. */
function rootOf(text, lang) {
    const s = scanner(text);
    const find = lang === 'tsx' ? /<market[\s/>]/g : lang === 'py' ? /\bresult\s*=\s*(market)\s*\(/g : /\bfn\s+document\s*\(\s*\)\s*->\s*El\s*\{\s*(market)\s*\(/g;
    // The first match outside a comment: a comment that mentions <market> is not the root.
    let m;
    for (;;) {
        m = find.exec(text);
        if (!m) throw new ReadError(lang === 'tsx' ? 'the file declares no <market> element' : lang === 'py' ? 'the file declares no `result = market(…)`' : 'the file declares no `fn document() -> El { market(…) }`', 0);
        const lineStart = text.lastIndexOf('\n', m.index) + 1, before = text.slice(lineStart, m.index);
        if (lang === 'py' ? !before.includes('#') : !before.includes('//')) break;
    }
    s.i = lang === 'tsx' ? m.index : m.index + m[0].lastIndexOf('market');
    const root = lang === 'tsx' ? jsxElement(s, text) : lang === 'py' ? pyCall(s, text) : rsExpr(s, text);
    return root;
}

// ─── the records an element tree declares ─────────────────────────────────────────────────────────────────────────

/** Attributes whose text is a decimal. A number literal is refused for every attribute, and these say so in their words. */
export const DECIMAL_FIELDS = Object.freeze({
    quote: ['last', 'bid', 'ask', 'vol'],
    trade: ['price', 'qty'],
    bid: ['price', 'qty'],
    ask: ['price', 'qty'],
    position: ['qty', 'avg'],
    fill: ['price', 'qty'],
    order: ['qty', 'limit', 'stop', 'takeProfit', 'stopLoss'],
    'order-update': ['filled', 'avg'],
    amend: ['qty', 'limit', 'stop'],
    account: ['value', 'buyingPower', 'cash', 'equity', 'dayChange', 'dayChangePct'],
    holding: ['qty', 'avg', 'price', 'value', 'pl', 'plPct'],
    'open-order': ['qty', 'filled', 'avgPrice', 'limit'],
});
/** Plain decimal text: digits, at most one point, an optional minus. No exponent, no plus, no separators. */
export const DECIMAL = /^-?\d+(\.\d+)?$/;

/** The attributes of each tag (the SDKs' vocabulary, `market.ts`). */
export const MARKET_ATTRS = Object.freeze({
    note: ['t', 'text'],
    quote: ['t', 'sym', 'last', 'bid', 'ask', 'vol'],
    trade: ['t', 'sym', 'price', 'qty', 'side'],
    book: ['t', 'sym'],
    bid: ['price', 'qty'],
    ask: ['price', 'qty'],
    news: ['t', 'sym', 'headline', 'source', 'tone'],
    position: ['t', 'sym', 'qty', 'avg'],
    fill: ['t', 'sym', 'side', 'price', 'qty', 'by', 'order', 'leg', 'mode', 'ref', 'at'],
    order: ['t', 'id', 'sym', 'side', 'qty', 'type', 'limit', 'stop', 'takeProfit', 'stopLoss', 'effect', 'tif', 'venue', 'mode', 'instrument', 'by', 'grant', 'account', 'connection'],
    'order-update': ['t', 'order', 'leg', 'state', 'mode', 'ref', 'filled', 'avg', 'error', 'src'],
    cancel: ['t', 'id', 'venue', 'mode', 'ref', 'order', 'leg', 'connection', 'by', 'grant', 'account'],
    'cancel-update': ['t', 'cancel', 'state', 'mode', 'error'],
    amend: ['t', 'id', 'order', 'sym', 'side', 'qty', 'type', 'limit', 'stop', 'effect', 'tif', 'venue', 'mode', 'ref', 'connection', 'by', 'grant', 'account'],
    'amend-update': ['t', 'amend', 'state', 'mode', 'ref', 'error'],
    account: ['t', 'venue', 'mode', 'connection', 'currency', 'status', 'value', 'buyingPower', 'cash', 'equity', 'dayChange', 'dayChangePct'],
    holding: ['sym', 'side', 'qty', 'avg', 'price', 'value', 'pl', 'plPct'],
    'open-order': ['ref', 'client', 'order', 'sym', 'side', 'type', 'tif', 'status', 'state', 'submitted', 'qty', 'filled', 'avgPrice', 'limit'],
    problem: ['text'],
});

function attrsOf(el) {
    const allowed = MARKET_ATTRS[el.tag], out = {};
    for (const [name, value, at] of el.attrs) {
        if (!allowed.includes(name)) throw new ReadError(`<${el.tag}>: ${name} is not read (${allowed.join(', ')})`, at);
        if (typeof value !== 'string')
            throw new ReadError(DECIMAL_FIELDS[el.tag]?.includes(name) ? `<${el.tag}> ${name} is decimal text ("${value.number}"), not a number` : `<${el.tag}> ${name} is text, not a number`, at);
        if (name in out) throw new ReadError(`<${el.tag}> has ${name} twice`, at);
        out[name] = value;
    }
    return out;
}

/** One record of the file from its element → the record (`{ kind, …fields }`, the time first), or a ReadError. */
function recordOf(el) {
    if (!MARKET_ATTRS[el.tag] || ['bid', 'ask', 'holding', 'open-order', 'problem'].includes(el.tag))
        throw new ReadError(`<${el.tag}> is not a record of a market file (${Object.keys(MARKET_ATTRS).filter(k => !['bid', 'ask', 'holding', 'open-order', 'problem'].includes(k)).map(k => `<${k}>`).join(', ')})`, el.at);
    const own = attrsOf(el);
    const record = { t: own.t, kind: el.tag, ...own };
    const lists = CHILD_LISTS[el.tag];
    if (!lists && el.children.length) throw new ReadError(`<${el.tag}> holds no elements`, el.children[0].at);
    if (lists) {
        for (const c of el.children)
            if (!CHILD_TAGS[el.tag].includes(c.tag)) throw new ReadError(`<${c.tag}> stands in ${Object.entries(CHILD_TAGS).filter(([, v]) => v.includes(c.tag)).map(([k]) => `<${k}>`).join(' or ') || 'no element of a market file'}, not in <${el.tag}>`, c.at);
        for (const [tag, key, shape] of lists) {
            const kids = el.children.filter(c => c.tag === tag);
            for (const k of kids) if (k.children.length) throw new ReadError(`<${tag}> holds no elements`, k.children[0].at);
            const items = kids.map(k => { const a = attrsOf(k); return shape === 'level' ? [a.price, a.qty] : shape === 'text' ? a.text : a; });
            if (el.tag === 'book' || items.length) record[key] = items;
        }
    }
    return record;
}

const lineAt = (text, at) => { let n = 1; for (let i = 0; i < at && i < text.length; i++) if (text.charCodeAt(i) === 10) n++; return n; };
/** Lines of offsets in increasing order, counted in one pass. */
function liner(text) {
    let pos = 0, line = 1;
    return at => { for (; pos < at && pos < text.length; pos++) if (text.charCodeAt(pos) === 10) line++; return line; };
}

/**
 * Read a market file's text → { records, lines, problems: [{ line, message }], open, insertAt }: `lines[i]` is the line
 * `records[i]` starts on. A record that does not read is left out and named with its line; nothing is repaired. `open` is true when the text stops before the root closes (a
 * writer that has not finished: a reader waits for the rest), and `insertAt` is where the next record goes (null when
 * the text does not read).
 */
export function readMarketText(text, lang) {
    text = String(text ?? '');
    if (!text.trim()) return { records: [], lines: [], problems: [], open: false, insertAt: null };
    let root;
    try {
        root = rootOf(text, lang);
    }
    catch (e) {
        if (!(e instanceof ReadError)) throw e;
        const open = /is not closed|is expected/.test(e.message) && e.at >= 0 && !/[)\]>]\s*;?\s*\}?\s*$/.test(text.slice(-20)) ;
        return { records: [], lines: [], problems: [{ line: lineAt(text, e.at), message: e.message }], open, insertAt: null };
    }
    if (root.tag !== 'market') return { records: [], lines: [], problems: [{ line: lineAt(text, root.at), message: `the file's root is ${root.tag}, not market` }], open: false, insertAt: null };
    if (root.attrs.length) return { records: [], lines: [], problems: [{ line: lineAt(text, root.attrs[0][2]), message: `<market> has no attributes (${root.attrs[0][0]})` }], open: false, insertAt: null };
    const records = [], lines = [], problems = [], line = liner(text);
    for (const el of root.children) {
        const at = line(el.at);
        try {
            records.push(recordOf(el));
            lines.push(at);
        }
        catch (e) {
            if (!(e instanceof ReadError)) throw e;
            problems.push({ line: e.at === el.at ? at : lineAt(text, e.at), message: e.message });
        }
    }
    return { records, lines, problems, open: false, insertAt: insertPoint(text, lang, root) };
}

// ─── writing ───────────────────────────────────────────────────────────────────────────────────────────────────────

const INDENT = { tsx: '  ', py: '    ', rs: '    ' };
const snake = name => name.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
const RS_KEYWORDS = new Set(['type', 'ref', 'in', 'as', 'fn', 'impl', 'loop', 'match', 'move', 'mut', 'self', 'struct', 'trait', 'use', 'where', 'async', 'await', 'dyn', 'box', 'enum', 'mod', 'pub', 'static', 'super', 'unsafe', 'crate', 'extern', 'false', 'true', 'if', 'else', 'for', 'while', 'let', 'const', 'continue', 'break', 'return']);
const rsMethod = name => { const n = snake(name); return RS_KEYWORDS.has(n) ? `${n}_` : n; };
const callee = tag => tag.replace(/-/g, '_');
/** Text as each language writes it. TSX takes it between quotes as it is where it can (no escapes there). */
const jsxValue = v => /^[^"&\n\r{}<>\\]*$/.test(v) ? `"${v}"` : `{${JSON.stringify(v)}}`;
const pyValue = v => JSON.stringify(v);
const rsValue = v => `"${v.replace(/[\\"\u0000-\u001f\u007f]/g, c => c === '\\' ? '\\\\' : c === '"' ? '\\"' : c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : `\\u{${c.charCodeAt(0).toString(16)}}`)}"`;

/** The element of one record: its attributes in the record's order, its lists as children. */
function treeOf(record) {
    const kind = record.kind, lists = CHILD_LISTS[kind] ?? [];
    const listKeys = lists.map(l => l[1]);
    const attrs = Object.entries(record).filter(([k, v]) => k !== 'kind' && !listKeys.includes(k) && v !== undefined && v !== null).map(([k, v]) => [k, String(v)]);
    const children = [];
    for (const [tag, key, shape] of lists)
        for (const item of record[key] ?? [])
            children.push({ tag, attrs: shape === 'level' ? [['price', String(item[0])], ['qty', String(item[1])]] : shape === 'text' ? [['text', String(item)]] : Object.entries(item).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]), children: [] });
    return { tag: kind, attrs, children };
}

function writeTsx(el, indent) {
    const open = `<${el.tag}${el.attrs.map(([k, v]) => ` ${k}=${jsxValue(v)}`).join('')}`;
    if (!el.children.length) return `${indent}${open} />`;
    return [`${indent}${open}>`, ...el.children.map(c => writeTsx(c, indent + INDENT.tsx)), `${indent}</${el.tag}>`].join('\n');
}
function writePy(el, indent) {
    const kw = el.attrs.map(([k, v]) => `${snake(k)}=${pyValue(v)}`);
    if (!el.children.length) return `${indent}${callee(el.tag)}(${kw.join(', ')}),`;
    const inner = indent + INDENT.py;
    return [`${indent}${callee(el.tag)}(`, ...el.children.map(c => writePy(c, inner)), ...kw.map(k => `${inner}${k},`), `${indent}),`].join('\n');
}
function writeRs(el, indent) {
    const methods = el.attrs.map(([k, v]) => `.${rsMethod(k)}(${rsValue(v)})`);
    if (!el.children.length) return `${indent}${callee(el.tag)}()${methods.join('')},`;
    return [`${indent}${callee(el.tag)}([`, ...el.children.map(c => writeRs(c, indent + INDENT.rs)), `${indent}])`, ...methods.map(m => `${indent}${m}`)].join('\n') + ',';
}
const WRITE = { tsx: writeTsx, py: writePy, rs: writeRs };

/** One record as its element in the file's language, at `indent`. */
export function recordText(record, lang, indent = '') {
    return WRITE[lang](treeOf(record), indent);
}

/** Where the next record goes: after the last record (and its comma), else just inside the root's opening. */
function insertPoint(text, lang, root) {
    const last = root.children.at(-1);
    if (last) {
        let i = last.end;
        if (lang !== 'tsx') {
            let j = i;
            while (isSpace(text[j]) && text[j] !== '\n') j++;
            if (text[j] === ',') i = j + 1;
        }
        return i;
    }
    if (lang === 'tsx') {
        const open = text.indexOf('>', root.at);
        return text[open - 1] === '/' ? null : open + 1;
    }
    const paren = text.indexOf('(', root.at);
    if (lang === 'py') return paren + 1;
    const bracket = text.indexOf('[', paren);
    return bracket >= 0 && bracket < root.end ? bracket + 1 : null;
}

/** The comment over a market file the host writes first. */
const firstComment = (lang, name) => {
    const words = [`${name}: a market recording in code. The market view shows it, and the host writes each order,`, 'outcome and read-back into it as one element after the last. Prices and quantities are decimal', 'text ("185.09"), never numbers.'];
    return words.map(l => `${lang === 'py' ? '#' : '//'} ${l}`).join('\n');
};

/** A market file with no records yet, in its language. */
export function emptyMarketText(lang, name = 'market') {
    if (lang === 'tsx') return `${firstComment(lang, name)}\nexport default () => (\n  <market>\n  </market>\n);\n`;
    if (lang === 'py') return `${firstComment(lang, name)}\nfrom commandagi.design.market import *\n\nresult = market(\n)\n`;
    if (lang === 'rs') return `${firstComment(lang, name)}\nuse commandagi::design::market::*;\n\nfn document() -> El {\n    market([\n    ])\n}\n`;
    throw Error(`a market file is .market.tsx, .market.py or .market.rs, not ${lang}`);
}

/** The indent of the line `at` is on. */
const indentAt = (text, at) => { const start = text.lastIndexOf('\n', at - 1) + 1; return /^[ \t]*/.exec(text.slice(start))[0]; };

/**
 * The file's text with `records` written after its last record → { text, at }: `at` is where the new text starts
 * (every character before it is the file as it was). An empty text becomes a market file
 * first (`name` names it in its comment). A file that does not read takes nothing: what it holds would be lost.
 */
export function appendMarketText(text, lang, records, { name = 'market' } = {}) {
    if (!records.length) return { text, at: text.length, added: '' };
    let base = String(text ?? '');
    if (!base.trim()) base = emptyMarketText(lang, name);
    const read = readMarketText(base, lang);
    if (read.insertAt === null) {
        // A TSX root written `<market />` opens for its first record.
        const selfClosed = lang === 'tsx' && /<market\s*\/>/.exec(base);
        if (selfClosed && !read.problems.length) {
            const indent = indentAt(base, selfClosed.index);
            base = `${base.slice(0, selfClosed.index)}<market>\n${indent}</market>${base.slice(selfClosed.index + selfClosed[0].length)}`;
            return appendMarketText(base, lang, records, { name });
        }
        throw Error(`the market file does not read (line ${read.problems[0]?.line ?? 1}: ${read.problems[0]?.message ?? 'no market element'}); nothing was written`);
    }
    const at = read.insertAt;
    const root = rootOf(base, lang);
    const last = root.children.at(-1);
    const indent = last ? indentAt(base, last.at) : indentAt(base, root.at) + INDENT[lang];
    let added = records.map(r => `\n${recordText(r, lang, indent)}`).join('');
    // A record written as the last argument with no comma after it takes one before the next.
    let head = base.slice(0, at);
    if (last && lang !== 'tsx' && !/,\s*$/.test(head)) head += ',';
    let rest = base.slice(at);
    // A root that closes on the line it opens (`market()`, `market([])`) closes on a line of its own.
    if (!/^[ \t]*\n/.test(rest)) rest = `\n${indentAt(base, root.at)}${rest.replace(/^[ \t]*/, '')}`;
    const out = head + added + rest;
    // Every character before `at` is the file as it was: a writer writes only from there.
    const was = String(text ?? '');
    let same = 0;
    const most = Math.min(at, was.length);
    while (same < most && was.charCodeAt(same) === out.charCodeAt(same)) same++;
    return { text: out, at: same };
}

/**
 * How many characters at the end of a market file a writer writes again (its closing, after the last record): a
 * reader that holds the text reads again from there. 0 when the text does not read.
 */
export function tailOf(text, lang) {
    const r = readMarketText(text, lang);
    return r.insertAt === null ? 0 : String(text).length - r.insertAt;
}
