/* Minimal, DOM-free XML reader/writer helpers for OOXML parts. Not a validating parser:
   no DTDs, no external entities (never fetched), only the five predefined entities and char refs. */

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export function unescapeXml(s) {
    if (!s.includes('&'))
        return s;
    return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e) => {
        if (e[0] === '#') {
            const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return code <= 0x10ffff ? String.fromCodePoint(code) : m;
        }
        return ENT[e.toLowerCase()] ?? m;
    });
}
// XML 1.0 forbids most C0 controls. Drop them; do not write an unreadable part.
const INVALID = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g;
export const escapeXml = s => String(s).replace(INVALID, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Element: { name, local, attrs: {qname: value}, children: Array<Element|string> }. */
export function parseXml(text) {
    const root = { name: '#document', local: '#document', attrs: {}, children: [] };
    const stack = [root];
    let i = 0;
    const n = text.length;
    while (i < n) {
        const lt = text.indexOf('<', i);
        if (lt < 0) {
            pushText(stack.at(-1), text.slice(i));
            break;
        }
        if (lt > i)
            pushText(stack.at(-1), text.slice(i, lt));
        if (text.startsWith('<?', lt)) {
            i = end(text, '?>', lt);
            continue;
        }
        if (text.startsWith('<!--', lt)) {
            i = end(text, '-->', lt);
            continue;
        }
        if (text.startsWith('<![CDATA[', lt)) {
            const close = text.indexOf(']]>', lt);
            if (close < 0)
                throw Error('xml: unterminated CDATA');
            stack.at(-1).children.push(text.slice(lt + 9, close));
            i = close + 3;
            continue;
        }
        if (text.startsWith('<!', lt)) {
            i = end(text, '>', lt);
            continue;
        }
        const gt = tagEnd(text, lt);
        const body = text.slice(lt + 1, gt);
        i = gt + 1;
        if (body[0] === '/') {
            const name = body.slice(1).trim();
            const open = stack.pop();
            if (!open || open === root || open.name !== name)
                throw Error(`xml: mismatched </${name}>`);
            continue;
        }
        const selfClosing = body.endsWith('/');
        const inner = selfClosing ? body.slice(0, -1) : body;
        const m = /^([^\s/>]+)/.exec(inner);
        if (!m)
            throw Error('xml: malformed tag');
        const name = m[1], attrs = {};
        const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
        let a;
        re.lastIndex = name.length;
        while ((a = re.exec(inner)))
            attrs[a[1]] = unescapeXml(a[3] ?? a[4]);
        const el = { name, local: name.includes(':') ? name.slice(name.indexOf(':') + 1) : name, attrs, children: [] };
        stack.at(-1).children.push(el);
        if (!selfClosing)
            stack.push(el);
    }
    if (stack.length !== 1)
        throw Error(`xml: unclosed <${stack.at(-1).name}>`);
    const top = root.children.find(c => typeof c !== 'string');
    if (!top)
        throw Error('xml: no root element');
    return top;
}
function end(text, token, from) {
    const k = text.indexOf(token, from);
    if (k < 0)
        throw Error('xml: unterminated markup');
    return k + token.length;
}
function tagEnd(text, from) {
    let q = null;
    for (let k = from + 1; k < text.length; k++) {
        const c = text[k];
        if (q) {
            if (c === q)
                q = null;
        }
        else if (c === '"' || c === "'")
            q = c;
        else if (c === '>')
            return k;
    }
    throw Error('xml: unterminated tag');
}
function pushText(el, raw) {
    if (el.local === '#document')
        return;
    el.children.push(unescapeXml(raw));
}
/** Attribute by qualified name, or by local name with any prefix (r:id, x:name). */
export function attr(el, name) {
    if (!el)
        return undefined;
    if (name in el.attrs)
        return el.attrs[name];
    for (const [k, v] of Object.entries(el.attrs))
        if (k.endsWith(':' + name))
            return v;
    return undefined;
}
export const kids = (el, local) => (el?.children ?? []).filter(c => typeof c !== 'string' && (!local || c.local === local));
export const kid = (el, local) => kids(el, local)[0];
/** All descendants with a local name, depth-first document order. */
export function descendants(el, local, out = []) {
    for (const c of el?.children ?? [])
        if (typeof c !== 'string') {
            if (c.local === local)
                out.push(c);
            descendants(c, local, out);
        }
    return out;
}
export const textOf = el => (el?.children ?? []).map(c => typeof c === 'string' ? c : textOf(c)).join('');
