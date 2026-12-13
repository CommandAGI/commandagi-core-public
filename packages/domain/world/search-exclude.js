/**
 * `search.exclude` (docs/statistics.md § the content index's D1 size): the folders and files a Drive's content index
 * leaves out, as VS Code's setting of the same name. Keys are globs on a path from the drive's root (`**` any folders,
 * `*` and `?` within one name, `{a,b}` either); a value is `true` (left out), `false` (kept: a narrower level undoes a
 * broader one, the setting merges key by key) or `{ when: [names] }`: left out only when the matched folder's parent
 * holds a file of one of these names. That is how a build folder is told from a person's folder of the same name: a
 * `target/` beside `Cargo.toml` is Cargo's output, `promotions/target/` is about a shop.
 *
 * A file is left out when it, or a folder above it, matches. Pure: the caller answers whether a sibling exists.
 */

const MAX_RULES = 200, MAX_GLOB = 200, MAX_WHEN = 16;
const NAME = /^[^/\0]{1,120}$/;

/** The defaults: dependency trees, virtual environments and build output of the code a Drive imports. */
export const SEARCH_EXCLUDE_DEFAULT = Object.freeze({
    '**/.git': true,
    '**/node_modules': true,
    '**/bower_components': true,
    '**/.venv': true,
    '**/venv': true,
    '**/site-packages': true,
    '**/__pycache__': true,
    '**/.next': true,
    '**/typechain': true,
    '**/typechain-types': true,
    '**/dist': Object.freeze({ when: Object.freeze(['package.json', 'pyproject.toml', 'setup.py']) }),
    '**/build': Object.freeze({ when: Object.freeze(['package.json', 'CMakeLists.txt', 'build.gradle', 'pyproject.toml', 'setup.py']) }),
    '**/out': Object.freeze({ when: Object.freeze(['package.json', 'foundry.toml']) }),
    '**/target': Object.freeze({ when: Object.freeze(['Cargo.toml', 'pom.xml']) }),
    '**/vendor': Object.freeze({ when: Object.freeze(['composer.json', 'go.mod', 'Gemfile']) }),
    // Foundry's dependencies (`forge install`): each a whole repository under lib/.
    '**/lib': Object.freeze({ when: Object.freeze(['foundry.toml']) }),
    '**/cache': Object.freeze({ when: Object.freeze(['foundry.toml', 'hardhat.config.js', 'hardhat.config.ts']) }),
    '**/artifacts': Object.freeze({ when: Object.freeze(['hardhat.config.js', 'hardhat.config.ts']) }),
});

const whenOk = (w) => (typeof w === 'string' && NAME.test(w)) || (Array.isArray(w) && w.length > 0 && w.length <= MAX_WHEN && w.every((x) => typeof x === 'string' && NAME.test(x)));

/** Whether a value is a `search.exclude` object. */
export function searchExcludeOk(v) {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const entries = Object.entries(v);
    return entries.length <= MAX_RULES && entries.every(([k, x]) => k.length > 0 && k.length <= MAX_GLOB && !k.includes('\0')
        && (typeof x === 'boolean' || (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 1 && whenOk(x.when))));
}

export const SEARCH_EXCLUDE_DESCRIBE = 'an object of glob (a path from the drive\'s root: **/node_modules) → true (left out of the content index), false (kept) or { when: a file name or a list of them } (left out when the matched folder\'s parent holds one)';

/** A glob as an anchored regular expression over a path without leading or trailing slashes. */
export function globRegExp(glob) {
    const g = glob.replace(/^\/+|\/+$/g, '');
    let re = '', i = 0, brace = 0;
    while (i < g.length) {
        const c = g[i];
        if (c === '*' && g[i + 1] === '*') {
            const slashAfter = g[i + 2] === '/';
            const atStart = i === 0 || g[i - 1] === '/';
            if (atStart && slashAfter) { re += '(?:[^/]+/)*'; i += 3; continue; }
            if (atStart && i + 2 === g.length) { re = re.endsWith('/') ? `${re.slice(0, -1)}(?:/.*)?` : `${re}.*`; i += 2; continue; }
            re += '.*'; i += 2; continue;
        }
        if (c === '*') re += '[^/]*';
        else if (c === '?') re += '[^/]';
        else if (c === '{') { re += '(?:'; brace++; }
        else if (c === '}' && brace) { re += ')'; brace--; }
        else if (c === ',' && brace) re += '|';
        else if (c === '/') re += '/';
        else re += c.replace(/[\\^$.|+()[\]{}]/g, '\\$&');
        i++;
    }
    while (brace-- > 0) re += ')';
    return new RegExp(`^${re}$`);
}

/**
 * The rules of a merged `search.exclude` over the defaults: [{ glob, re, when: names | null }], the `false` entries left
 * out. A level's object adds to the defaults (as VS Code's does) and `false` takes one away.
 */
export function excludeRules(value) {
    const out = [];
    for (const [glob, v] of Object.entries({ ...SEARCH_EXCLUDE_DEFAULT, ...value })) {
        if (v === false || v === undefined) continue;
        let re;
        try { re = globRegExp(glob); } catch { continue; }
        out.push({ glob, re, when: v === true ? null : [v.when].flat() });
    }
    return out;
}

/**
 * Why a path is left out: `{ at, glob }` when a rule with no condition matches it or a folder above it, else the
 * conditional matches the caller must check, `{ at, parent, when }` (left out when `parent` holds a file named in
 * `when`), shallowest first. `path` is the file's from the drive's root.
 */
export function exclusionOf(rules, path) {
    const parts = String(path).replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
    const pending = [];
    for (let n = 1; n <= parts.length; n++) {
        const at = parts.slice(0, n).join('/');
        for (const r of rules) {
            if (!r.re.test(at)) continue;
            if (!r.when) return { at, glob: r.glob };
            pending.push({ at, parent: parts.slice(0, n - 1).join('/'), when: r.when });
        }
    }
    return { pending };
}
