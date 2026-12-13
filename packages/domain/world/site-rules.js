/**
 * A site's `_redirects` and `_headers` files, by the grammar of Cloudflare's Workers Static Assets
 * (developers.cloudflare.com/workers/static-assets/redirects and /headers, read 2026-11-13). In the cloud the files go
 * to Cloudflare as they are (the script's `assets.config`); the local platform applies them with this module, so a
 * site behaves the same in both places (docs/site-hosting.md § headers and redirects).
 *
 *   _redirects   one rule a line: `<from> <to> [status]`, status 301 (the default), 302, 303, 307, 308, or 200 (the
 *                file at `<to>` answers, the address stays). `<from>` may hold `:name` segments and one `*` at the end
 *                (`:splat` in `<to>`). `#` starts a comment.
 *   _headers     a path pattern on its own line (`/*`, `/blog/*`, `/:id/page`), then the headers indented under it,
 *                `Name: value`, or `! Name` to remove one an earlier rule set.
 */

const STATUSES = new Set([200, 301, 302, 303, 307, 308]);

/** A pattern → a matcher of a path that answers its placeholders, or null. */
function matcher(pattern) {
    const tokens = pattern.match(/:[A-Za-z]\w*|\*/g) ?? [];
    const source = pattern.split(/(:[A-Za-z]\w*|\*)/).map(bit =>
        bit === '*' ? '(.*)' : /^:[A-Za-z]\w*$/.test(bit) ? '([^/]+)' : bit.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('');
    const re = new RegExp(`^${source}$`);
    return path => {
        const m = re.exec(path);
        if (!m) return null;
        return Object.fromEntries(tokens.map((t, i) => [t === '*' ? 'splat' : t.slice(1), m[i + 1]]));
    };
}

const fill = (to, values) => to.replace(/:([A-Za-z]\w*)/g, (all, name) => values[name] ?? all);

/** `_redirects` text → { rules: [{ from, to, status }], errors: [line …] }. */
export function parseRedirects(text) {
    const rules = [], errors = [];
    String(text ?? '').split(/\r?\n/).forEach((raw, n) => {
        const line = raw.replace(/#.*$/, '').trim();
        if (!line) return;
        const [from, to, code, ...rest] = line.split(/\s+/);
        const status = code === undefined ? 301 : Number(code);
        if (!from?.startsWith('/') || !to || rest.length || !STATUSES.has(status)) { errors.push(`line ${n + 1}: ${raw.trim()}`); return; }
        rules.push({ from, to, status, match: matcher(from) });
    });
    return { rules, errors };
}

/** `_headers` text → { rules: [{ pattern, set: [[name, value]], remove: [name] }], errors }. */
export function parseHeaders(text) {
    const rules = [], errors = [];
    let rule = null;
    String(text ?? '').split(/\r?\n/).forEach((raw, n) => {
        if (!raw.trim() || raw.trim().startsWith('#')) return;
        if (!/^\s/.test(raw)) {
            rule = { pattern: raw.trim(), set: [], remove: [], match: matcher(raw.trim()) };
            rules.push(rule);
            return;
        }
        const line = raw.trim();
        if (!rule) { errors.push(`line ${n + 1}: a header before any path: ${line}`); return; }
        if (line.startsWith('!')) { rule.remove.push(line.slice(1).trim().toLowerCase()); return; }
        const at = line.indexOf(':');
        if (at <= 0) { errors.push(`line ${n + 1}: ${line}`); return; }
        rule.set.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    });
    return { rules, errors };
}

/** The first redirect for `pathname` (a path, with its query kept on the target) → { location, status } or null. */
export function redirectFor(redirects, pathname, search = '') {
    for (const r of redirects.rules) {
        const values = r.match(pathname);
        if (!values) continue;
        const to = fill(r.to, values).replace(/\*$/, '');
        return { location: to.includes('?') || !search ? to : `${to}${search}`, status: r.status };
    }
    return null;
}

/** Apply every `_headers` rule that matches `pathname` to `headers` (a Headers), in file order. */
export function applyHeaders(headersRules, pathname, headers) {
    for (const r of headersRules.rules) {
        const values = r.match(pathname);
        if (!values) continue;
        for (const name of r.remove) headers.delete(name);
        for (const [name, value] of r.set) {
            const v = fill(value, values);
            if (headers.has(name) && r.set.filter(([n]) => n.toLowerCase() === name.toLowerCase()).length > 1) headers.append(name, v);
            else headers.set(name, v);
        }
    }
    return headers;
}
