/* Markdown → a small node tree (CommonMark-ish subset + GFM tables, task lists, strikethrough,
   autolink literals). Pure: never produces HTML strings. Raw HTML in the source stays literal text;
   the client builds DOM nodes from this tree with textContent only.

   Block: doc | heading{level,id,line} | paragraph{line} | code{lang,text,line} | blockquote |
          list{ordered,start,tight,items:item{task}} | table{align,head,rows} | hr{line}
   Inline: text{value} | strong | em | del | code{value} | link{href,title} | image{src,alt,title} | break */

const PUNCT = /[!-/:-@[-`{-~]/;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', larr: '←', rarr: '→', times: '×', deg: '°', micro: 'µ', plusmn: '±' };
const decodeEntities = s => s.includes('&') ? s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, e) => {
    if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    }
    return ENT[e] ?? m;
}) : s;

const RE = {
    blank: /^\s*$/,
    fence: /^( {0,3})(`{3,}|~{3,})(.*)$/,
    atx: /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/,
    hr: /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/,
    quote: /^ {0,3}> ?/,
    list: /^( {0,3})([-*+]|\d{1,9}[.)])( +|$)(.*)$/,
    setext1: /^ {0,3}=+[ \t]*$/,
    setext2: /^ {0,3}-+[ \t]*$/,
    indented: /^ {4,}\S/,
    delimRow: /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/,
    refDef: /^ {0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/,
};
const normLabel = s => s.trim().replace(/\s+/g, ' ').toLowerCase();

export function parseMarkdown(source) {
    const lines = String(source).replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/^[ \t]+/, m => m.replace(/\t/g, '    ')));
    const ctx = { refs: new Map(), slugs: new Map() };
    // Collect reference definitions up front (outside fenced code) and remove them from the flow.
    let fence = null;
    const flow = lines.map((line, n) => {
        const f = RE.fence.exec(line);
        if (fence) {
            if (f && f[2][0] === fence[0] && f[2].length >= fence.length && !f[3].trim())
                fence = null;
            return line;
        }
        if (f && !(f[2][0] === '`' && f[3].includes('`'))) {
            fence = f[2];
            return line;
        }
        const d = RE.refDef.exec(line);
        if (d && !ctx.refs.has(normLabel(d[1])) && (n === 0 || RE.blank.test(lines[n - 1]) || RE.refDef.test(lines[n - 1]))) {
            ctx.refs.set(normLabel(d[1]), { href: decodeEntities(d[2]), title: d[3] ?? d[4] ?? d[5] });
            return null;
        }
        return line;
    });
    return { type: 'doc', children: blocks(flow, 0, ctx) };
}

function startsBlock(line) {
    if (line === null)
        return true;
    const f = RE.fence.exec(line);
    if (f && !(f[2][0] === '`' && f[3].includes('`')))
        return true;
    if (RE.atx.test(line) || RE.hr.test(line) || RE.quote.test(line))
        return true;
    const l = RE.list.exec(line);
    return !!l && l[4].trim() !== '' && (/[-*+]/.test(l[2]) || /^1[.)]$/.test(l[2]));
}
const indentOf = line => /^ */.exec(line)[0].length;

function blocks(lines, base, ctx) {
    const out = [];
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (line === null || RE.blank.test(line)) {
            i++;
            continue;
        }
        const start = i;
        let m;
        if ((m = RE.fence.exec(line)) && !(m[2][0] === '`' && m[3].includes('`'))) {
            const indent = m[1].length, fence = m[2], body = [];
            i++;
            while (i < lines.length) {
                const l = lines[i] ?? '';
                const c = RE.fence.exec(l);
                if (c && c[2][0] === fence[0] && c[2].length >= fence.length && !c[3].trim())
                    break;
                body.push(l.replace(new RegExp(`^ {0,${indent}}`), ''));
                i++;
            }
            i++;
            out.push({ type: 'code', lang: decodeEntities(m[3].trim().split(/\s+/)[0] ?? ''), text: body.join('\n'), line: base + start });
            continue;
        }
        if ((m = RE.atx.exec(line))) {
            out.push(heading(Number(m[1].length), m[2] ?? '', base + start, ctx));
            i++;
            continue;
        }
        if (RE.hr.test(line)) {
            out.push({ type: 'hr', line: base + start });
            i++;
            continue;
        }
        if (line.includes('|') && lines[i + 1] && RE.delimRow.test(lines[i + 1])) {
            const head = splitRow(line), delims = splitRow(lines[i + 1]);
            if (head.length === delims.length) {
                const align = delims.map(d => { const t = d.trim(); return t.startsWith(':') && t.endsWith(':') ? 'center' : t.endsWith(':') ? 'right' : t.startsWith(':') ? 'left' : null; });
                const rows = [];
                i += 2;
                while (i < lines.length && lines[i] !== null && !RE.blank.test(lines[i]) && !startsBlock(lines[i])) {
                    const cells = splitRow(lines[i]);
                    rows.push(head.map((_, k) => inline(cells[k] ?? '', ctx)));
                    i++;
                }
                out.push({ type: 'table', align, head: head.map(c => inline(c, ctx)), rows, line: base + start });
                continue;
            }
        }
        if (RE.quote.test(line)) {
            const inner = [];
            while (i < lines.length && lines[i] !== null && !RE.blank.test(lines[i]) && (RE.quote.test(lines[i]) || (inner.length && !startsBlock(lines[i])))) {
                inner.push(lines[i].replace(RE.quote, ''));
                i++;
            }
            out.push({ type: 'blockquote', children: blocks(inner, base + start, ctx), line: base + start });
            continue;
        }
        if ((m = RE.list.exec(line))) {
            const r = list(lines, i, base, ctx);
            out.push(r.node);
            i = r.end;
            continue;
        }
        if (RE.indented.test(line)) {
            const body = [];
            while (i < lines.length && lines[i] !== null && (RE.indented.test(lines[i]) || (RE.blank.test(lines[i]) && lines.slice(i).some(l => l !== null && !RE.blank.test(l)) && /^ {4,}\S/.test(lines.slice(i).find(l => l !== null && !RE.blank.test(l)))))) {
                body.push(lines[i].slice(4));
                i++;
            }
            out.push({ type: 'code', lang: '', text: body.join('\n'), line: base + start });
            continue;
        }
        const para = [line];
        i++;
        let level = 0;
        while (i < lines.length && lines[i] !== null && !RE.blank.test(lines[i])) {
            if (RE.setext1.test(lines[i])) {
                level = 1;
                i++;
                break;
            }
            if (RE.setext2.test(lines[i])) {
                level = 2;
                i++;
                break;
            }
            if (startsBlock(lines[i]))
                break;
            para.push(lines[i]);
            i++;
        }
        const text = para.map(l => l.replace(/^ +/, '')).join('\n').replace(/[ \t]+$/, '');
        out.push(level ? heading(level, text, base + start, ctx) : { type: 'paragraph', children: inline(text, ctx), line: base + start });
    }
    return out;
}

function heading(level, text, line, ctx) {
    const children = inline(text.trim(), ctx);
    let slug = plainText(children).toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').trim().replace(/ /g, '-') || 'section';
    const n = ctx.slugs.get(slug) ?? 0;
    ctx.slugs.set(slug, n + 1);
    if (n)
        slug += '-' + n;
    return { type: 'heading', level, id: slug, line, children };
}

function list(lines, i, base, ctx) {
    const first = RE.list.exec(lines[i]);
    const ordered = /\d/.test(first[2]), kind = ordered ? first[2].slice(-1) : first[2];
    const node = { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, tight: true, items: [], line: base + i };
    let blankBetween = false;
    const sameKind = l => { const m = l !== null && l !== undefined && RE.list.exec(l); return !!m && !RE.hr.test(l) && (ordered ? /\d/.test(m[2]) && m[2].slice(-1) === kind : m[2] === kind) && m; };
    while (i < lines.length) {
        const m = sameKind(lines[i]);
        if (!m)
            break;
        const markerEnd = m[1].length + m[2].length;
        const contentIndent = m[4] === '' ? markerEnd + 1 : m[3].length > 4 ? markerEnd + 1 : markerEnd + m[3].length;
        const itemStart = i, body = [m[3].length > 4 ? ' '.repeat(m[3].length - 1) + m[4] : m[4]];
        i++;
        let lastBlank = false;
        while (i < lines.length) {
            const l = lines[i];
            if (l === null) {
                i++;
                continue;
            }
            if (RE.blank.test(l)) {
                body.push('');
                lastBlank = true;
                i++;
                continue;
            }
            if (indentOf(l) >= contentIndent) {
                body.push(l.slice(contentIndent));
                lastBlank = false;
                i++;
                continue;
            }
            if (lastBlank || startsBlock(l) || RE.list.test(l))
                break;
            body.push(l.trimStart()); // lazy paragraph continuation
            i++;
        }
        while (body.length > 1 && body.at(-1) === '')
            body.pop(); // trailing blanks separate items; they are not item content
        if (lastBlank && sameKind(lines[i]))
            blankBetween = true;
        const inner = body;
        if (inner.slice(1).includes(''))
            node.tight = false;
        let task = null;
        const t = /^\[([ xX])\][ \t]+/.exec(inner[0]);
        if (t) {
            task = t[1] !== ' ';
            inner[0] = inner[0].slice(t[0].length);
        }
        node.items.push({ type: 'item', task, children: blocks(inner, base + itemStart, ctx), line: base + itemStart });
        if (lastBlank && !sameKind(lines[i]))
            break;
    }
    if (blankBetween)
        node.tight = false;
    return { node, end: i };
}

function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|'))
        s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|'))
        s = s.slice(0, -1);
    const cells = [];
    let cur = '', code = 0;
    for (let k = 0; k < s.length; k++) {
        const c = s[k];
        if (c === '\\' && s[k + 1] === '|') {
            cur += '|';
            k++;
        }
        else if (c === '`') {
            code = code ? 0 : 1;
            cur += c;
        }
        else if (c === '|' && !code) {
            cells.push(cur.trim());
            cur = '';
        }
        else
            cur += c;
    }
    cells.push(cur.trim());
    return cells;
}

/* ---- inline ---- */
const WORD = /[\p{L}\p{N}]/u;
function codeSpanEnd(s, i) {
    let n = 0;
    while (s[i + n] === '`')
        n++;
    for (let k = i + n; k < s.length; k++) {
        if (s[k] !== '`')
            continue;
        let r = 0;
        while (s[k + r] === '`')
            r++;
        if (r === n)
            return { open: n, close: k, end: k + r };
        k += r - 1;
    }
    return { open: n, close: -1, end: i + n };
}
function bracketEnd(s, i) {
    let depth = 0;
    for (let k = i; k < s.length; k++) {
        const c = s[k];
        if (c === '\\') {
            k++;
            continue;
        }
        if (c === '`') {
            const r = codeSpanEnd(s, k);
            if (r.close >= 0)
                k = r.end - 1;
            continue;
        }
        if (c === '[')
            depth++;
        else if (c === ']' && --depth === 0)
            return k;
    }
    return -1;
}
function linkAt(s, i, ctx) {
    const close = bracketEnd(s, i);
    if (close < 0)
        return null;
    const text = s.slice(i + 1, close);
    let k = close + 1;
    if (s[k] === '(') {
        k++;
        while (s[k] === ' ' || s[k] === '\n')
            k++;
        let href = '';
        if (s[k] === '<') {
            const e = s.indexOf('>', k);
            if (e < 0)
                return null;
            href = s.slice(k + 1, e);
            k = e + 1;
        }
        else {
            let depth = 0;
            while (k < s.length && !/\s/.test(s[k])) {
                if (s[k] === '\\' && PUNCT.test(s[k + 1] ?? '')) {
                    href += s[k + 1];
                    k += 2;
                    continue;
                }
                if (s[k] === '(')
                    depth++;
                else if (s[k] === ')') {
                    if (!depth)
                        break;
                    depth--;
                }
                href += s[k++];
            }
        }
        while (s[k] === ' ' || s[k] === '\n')
            k++;
        let title;
        const q = s[k];
        if (q === '"' || q === "'" || q === '(') {
            const e = s.indexOf(q === '(' ? ')' : q, k + 1);
            if (e < 0)
                return null;
            title = decodeEntities(s.slice(k + 1, e));
            k = e + 1;
            while (s[k] === ' ' || s[k] === '\n')
                k++;
        }
        if (s[k] !== ')')
            return null;
        return { text, href: decodeEntities(href), title, end: k + 1 };
    }
    let label = text, end = close + 1;
    if (s[k] === '[') {
        const e = s.indexOf(']', k);
        if (e > k + 1)
            label = s.slice(k + 1, e);
        if (e >= 0)
            end = e + 1;
    }
    const ref = ctx.refs.get(normLabel(label));
    return ref ? { text, href: ref.href, title: ref.title, end } : null;
}
function findCloser(s, from, ch, n) {
    for (let k = from; k < s.length; k++) {
        const c = s[k];
        if (c === '\\') {
            k++;
            continue;
        }
        if (c === '`') {
            const r = codeSpanEnd(s, k);
            k = (r.close >= 0 ? r.end : r.end) - 1;
            continue;
        }
        if (c !== ch)
            continue;
        let run = 0;
        while (s[k + run] === ch)
            run++;
        const okRun = ch === '~' ? run === n : n === 1 ? run === 1 || run === 3 : n === 2 ? run >= 2 : run >= 3;
        const prev = s[k - 1] ?? ' ', next = s[k + run] ?? ' ';
        if (okRun && k > from && !/\s/.test(prev) && (ch !== '_' || !WORD.test(next)))
            return k + run - n;
        k += run - 1;
    }
    return -1;
}
const AUTOLINK = /^(?:https?:\/\/|www\.)[^\s<]*[^\s<?!.,:*_~)'"]/i;

function inline(s, ctx, inLink = false) {
    const out = [];
    let buf = '', i = 0;
    const flush = () => { if (buf) {
        out.push({ type: 'text', value: decodeEntities(buf) });
        buf = '';
    } };
    while (i < s.length) {
        const c = s[i];
        if (c === '\\') {
            if (s[i + 1] === '\n') {
                flush();
                out.push({ type: 'break' });
                i += 2;
                continue;
            }
            if (PUNCT.test(s[i + 1] ?? '')) {
                buf += s[i + 1] === '&' ? '&amp;' : s[i + 1];
                i += 2;
                continue;
            }
        }
        if (c === '`') {
            const r = codeSpanEnd(s, i);
            if (r.close >= 0) {
                flush();
                let v = s.slice(i + r.open, r.close).replace(/\n/g, ' ');
                if (/^ .*[^ ].* $/.test(v))
                    v = v.slice(1, -1);
                out.push({ type: 'code', value: v });
            }
            else
                buf += s.slice(i, r.end);
            i = r.end;
            continue;
        }
        if (c === '!' && s[i + 1] === '[') {
            const r = linkAt(s, i + 1, ctx);
            if (r) {
                flush();
                out.push({ type: 'image', src: r.href, alt: plainText(inline(r.text, ctx, true)), title: r.title });
                i = r.end;
                continue;
            }
        }
        if (c === '[' && !inLink) {
            const r = linkAt(s, i, ctx);
            if (r) {
                flush();
                out.push({ type: 'link', href: r.href, title: r.title, children: inline(r.text, ctx, true) });
                i = r.end;
                continue;
            }
        }
        if (c === '<') {
            const m = /^<([a-z][a-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>@]+\.[a-z]{2,})>/i.exec(s.slice(i));
            if (m && !inLink) {
                flush();
                const href = m[1].includes(':') ? m[1] : 'mailto:' + m[1];
                out.push({ type: 'link', href, children: [{ type: 'text', value: m[1] }] });
                i += m[0].length;
                continue;
            }
        }
        if ((c === 'h' || c === 'w' || c === 'H' || c === 'W') && !inLink && !WORD.test(s[i - 1] ?? ' ')) {
            const m = AUTOLINK.exec(s.slice(i));
            if (m) {
                let url = m[0];
                while (url.endsWith(')') && (url.match(/\(/g) ?? []).length < (url.match(/\)/g) ?? []).length)
                    url = url.slice(0, -1);
                flush();
                out.push({ type: 'link', href: /^www\./i.test(url) ? 'https://' + url : url, children: [{ type: 'text', value: url }] });
                i += url.length;
                continue;
            }
        }
        if (c === '*' || c === '_' || c === '~') {
            let run = 0;
            while (s[i + run] === c)
                run++;
            const next = s[i + run] ?? ' ', prev = s[i - 1] ?? ' ';
            const n = Math.min(run, c === '~' ? 2 : 3);
            if (!/\s/.test(next) && !(c === '_' && WORD.test(prev)) && run <= (c === '~' ? 2 : 3)) {
                const close = findCloser(s, i + n, c, n);
                if (close > i + n) {
                    flush();
                    const children = inline(s.slice(i + n, close), ctx, inLink);
                    out.push(c === '~' ? { type: 'del', children } : n === 3 ? { type: 'strong', children: [{ type: 'em', children }] } : { type: n === 2 ? 'strong' : 'em', children });
                    i = close + n;
                    continue;
                }
            }
            buf += s.slice(i, i + run);
            i += run;
            continue;
        }
        if (c === '\n') {
            if (/ {2,}$/.test(buf)) {
                buf = buf.replace(/ +$/, '');
                flush();
                out.push({ type: 'break' });
            }
            else
                buf = buf.replace(/ +$/, '') + '\n';
            i++;
            continue;
        }
        buf += c;
        i++;
    }
    flush();
    return out;
}

export function plainText(nodes) {
    return nodes.map(n => n.type === 'text' || n.type === 'code' ? n.value : n.type === 'image' ? n.alt : n.type === 'break' ? ' ' : n.children ? plainText(n.children) : '').join('');
}

/** Headings in document order: [{ level, text, id, line }]. */
export function outline(tree) {
    const out = [];
    const walk = nodes => { for (const n of nodes) {
        if (n.type === 'heading')
            out.push({ level: n.level, text: plainText(n.children), id: n.id, line: n.line });
        else if (n.type === 'blockquote')
            walk(n.children);
        else if (n.type === 'list')
            for (const it of n.items)
                walk(it.children);
    } };
    walk(tree.children);
    return out;
}

/** 'external' (http/https or //host) | 'mailto' | 'anchor' | 'relative' | null (any other scheme: never followed). */
export function linkKind(href) {
    const h = String(href ?? '').replace(/[\u0000- \u007f]/g, '');
    if (!h)
        return null;
    if (/^https?:/i.test(h) || h.startsWith('//'))
        return 'external';
    if (/^mailto:/i.test(h))
        return 'mailto';
    if (h.startsWith('#'))
        return 'anchor';
    if (/^[a-z][a-z0-9+.-]*:/i.test(h))
        return null;
    return 'relative';
}

/** Resolve a relative link against the linking file's workspace path. null when it escapes the root. */
export function resolvePath(fromFile, href) {
    let target = String(href).split('#')[0].split('?')[0];
    try {
        target = decodeURIComponent(target);
    }
    catch { /* keep the literal text */ }
    if (!target)
        return null;
    const parts = target.startsWith('/') ? [] : String(fromFile ?? '').split('/').slice(0, -1);
    for (const seg of target.split('/')) {
        if (!seg || seg === '.')
            continue;
        if (seg === '..') {
            if (!parts.length)
                return null;
            parts.pop();
        }
        else
            parts.push(seg);
    }
    return parts.join('/') || null;
}
