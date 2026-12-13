// The files a source tree reaches by relative import: the 3D service's image set, found from its import graph instead
// of a list kept by hand (docs/deploy.md § the 3D design service). Three readers use it: the service's prepare.mjs (what
// to vendor), threed-build.mjs (what the source build hashes) and the staging test (what a staged tree must resolve).
// Pure: the caller gives `list` and `read`, so a working tree and a git revision read the same way.
import path from 'node:path';

const posix = path.posix;
export const CODE = /\.(?:[cm]?[jt]sx?)$/;
const SKIP = /(?:\.test\.[cm]?[jt]sx?$|\.d\.ts$|(?:^|\/)node_modules\/|(?:^|\/)dist-apps\/)/;
const JS_TO_TS = { '.js': ['.ts', '.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'], '.jsx': ['.tsx'] };
const TRY = ['.ts', '.tsx', '.js', '.mjs', '.json'];

/**
 * The module specifiers a source text imports or re-exports, static or `import('literal')`; `import type` only with
 * `types`. A member call named `import` (JXA's `ObjC.import("AppKit")` in a string) is no import.
 */
export function specifiersOf(text, { types = true } = {}) {
    const out = [];
    // Comment lines hold examples of imports (a doc's `import … from "../x"`), which no code runs.
    const code = text.replace(/^[ \t]*(?:\*|\/\/|\/\*).*$/gm, '');
    const re = /(?:^|[\s;}])(?:import|export)\s+(type\s+)?(?:[^'"`;]*?\s+from\s+)?["']([^"']+)["']|(?<!@link\s)(?<![.$\w])import\(\s*["']([^"']+)["']\s*\)/g;
    for (let m; (m = re.exec(code));) {
        if (m[1] && !types)
            continue;
        out.push(m[2] ?? m[3]);
    }
    return out;
}

/** The file a relative specifier names from `fromFile` (a repo path), or null; `read(path)` is null for a missing file. */
export function resolveRelative(fromFile, spec, read) {
    const base = posix.normalize(posix.join(posix.dirname(fromFile), spec));
    const ext = posix.extname(base);
    const candidates = [base, ...(JS_TO_TS[ext] ?? []).map(e => base.slice(0, -ext.length) + e), ...TRY.map(e => base + e), ...TRY.map(e => `${base}/index${e}`)];
    return candidates.find(c => read(c) !== null) ?? null;
}

const within = (p, roots) => roots.some(r => p === r || p.startsWith(`${r}/`));

/**
 * The repo paths outside `roots` that code inside them imports by relative path, followed through their own imports.
 * `roots`: repo paths of files and folders; `list(root)`: the files under one; `read(path)`: a file's text, or null.
 */
export function reachedOutside(roots, { list, read }) {
    const found = new Set();
    const queue = roots.flatMap(r => list(r)).filter(p => CODE.test(p) && !SKIP.test(p));
    for (let file; (file = queue.pop());) {
        const text = read(file);
        if (text === null)
            continue;
        for (const spec of specifiersOf(text)) {
            if (!spec.startsWith('./') && !spec.startsWith('../'))
                continue;
            if (within(posix.normalize(posix.join(posix.dirname(file), spec)), roots))
                continue;
            const target = resolveRelative(file, spec, read);
            // Data files (the editors' message catalogs) are the UI's: the service never reads them.
            if (!target || !CODE.test(target) || within(target, roots) || found.has(target))
                continue;
            found.add(target);
            queue.push(target);
        }
    }
    return [...found].sort();
}

/** The npm package a bare specifier names (`@scope/name` or `name`), or null for a path or a scheme (`node:`, `virtual:`, `data:`). */
export function packageOf(spec) {
    if (spec.startsWith('.') || spec.startsWith('/') || /^[a-z-]+:/.test(spec))
        return null;
    const parts = spec.split('/');
    return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

/** The `paths` of a tsconfig text (it holds comments, so it is not JSON). */
export function tsconfigPaths(text) {
    const block = /"paths":\s*(\{[\s\S]*?\n {4}\})/.exec(text);
    return Function(`return (${block[1]})`)();
}

const aliased = (spec, patterns) => patterns.some(p => (p.includes('*') ? spec.startsWith(p.slice(0, p.indexOf('*'))) : spec === p));

/**
 * The scripts that run only in a checkout, never in the image: they read the repository beyond the service (its seed
 * documents, the workbench's page kernel, the local host's door) or the editor's store (zustand, which needs React, which
 * the image does not install). CI's threed-service job runs them.
 */
export const CHECKOUT_ONLY_SCRIPTS = ['selfcheck:corpus'];

/**
 * The entry points of a staged 3D service tree: its sources (not the stubs), the scripts its package.json runs in the
 * image (not CHECKOUT_ONLY_SCRIPTS), and the vendored host's modules. `list(dir)`: the staged files under `dir`;
 * `scripts`: the package.json scripts.
 */
export function serviceEntries({ list, scripts }) {
    const inImage = Object.entries(scripts).filter(([name]) => !CHECKOUT_ONLY_SCRIPTS.includes(name)).map(([, run]) => run);
    return [
        ...list('src').filter(p => CODE.test(p) && !p.startsWith('src/stubs/')),
        ...new Set(inImage.join(' ').match(/scripts\/[\w-]+\.(?:test\.)?ts/g)),
        ...list('vendor/runtime/local-host').filter(p => p.endsWith('.mjs')),
    ];
}

/**
 * What a staged 3D service tree loads: the files its entry points reach through relative imports and the tsconfig `paths`
 * (the way tsx resolves them), the imports that name no file, and the npm packages those files import that `declared`
 * (the service's package.json dependencies) does not name, each with the files importing it. The image's `npm install`
 * installs only `declared`, so a bare import it lacks fails at the first load, even where a parent folder's node_modules
 * hides that on a checkout.
 *   `read(path)`: a staged file's text or null; `paths`: the tsconfig `paths`; `builtins`: Node's module names.
 * Type-only imports and `.wasm` imports (the service reads the wasm from its node_modules) are not followed.
 */
export function stagedGraph(entries, { read, paths, declared, builtins }) {
    const patterns = Object.keys(paths);
    const targetsOf = spec => {
        for (const [pattern, targets] of Object.entries(paths)) {
            const star = pattern.indexOf('*');
            if (star < 0 ? spec === pattern : spec.startsWith(pattern.slice(0, star)))
                return targets.map(t => (star < 0 ? t : t.replace('*', spec.slice(star))));
        }
        return null;
    };
    const seen = new Set();
    const missing = [];
    const packages = new Map();
    const visit = file => {
        if (seen.has(file))
            return;
        seen.add(file);
        const text = read(file);
        if (text === null) {
            missing.push(`${file} (named by an entry point)`);
            return;
        }
        for (const spec of specifiersOf(text, { types: false }).filter(s => !s.endsWith('.wasm'))) {
            let target = null;
            if (spec.startsWith('.')) {
                target = resolveRelative(file, spec, read);
            }
            else if (targetsOf(spec)) {
                for (const t of targetsOf(spec))
                    target ??= resolveRelative('x', t.startsWith('.') ? t : `./${t}`, read);
            }
            else {
                const name = packageOf(spec);
                if (name && !builtins.includes(name) && !aliased(spec, patterns) && !(name in declared)) {
                    if (!packages.has(name))
                        packages.set(name, new Set());
                    packages.get(name).add(file);
                }
                continue;
            }
            if (!target)
                missing.push(`${spec} imported by ${file}`);
            else if (CODE.test(target) && !/\.d\.ts$/.test(target))
                visit(target);
        }
    };
    entries.forEach(visit);
    return { files: [...seen], missing, undeclared: Object.fromEntries([...packages].sort().map(([n, f]) => [n, [...f].sort()])) };
}
