import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpath } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
/**
 * The open-core root (`packages/{appkit/workbench,domain/world,runtime/adapters,runtime/local-host}`) and the enclosing
 * repository root (`working/`, `deployments/`, `scripts/`). In a standalone checkout or packaged install both are the
 * same folder; when mounted at `core/` inside the superproject, `repoRoot` is the parent directory.
 */
export function resolveRoots(moduleUrl = import.meta.url) {
    const coreRoot = fileURLToPath(new URL('../../../', moduleUrl));
    const trimmed = coreRoot.replace(/[\\/]+$/, '');
    const repoRoot = path.basename(trimmed) === 'core' ? path.dirname(trimmed) + path.sep : coreRoot;
    return { coreRoot, repoRoot };
}
export const { coreRoot, repoRoot } = resolveRoots(import.meta.url);
/** Host headers accepted by this machine's local host: loopback plus the workbench app subdomain (`app.localhost`). */
export const LOOPBACK_HOST = /^((?:app\.)?localhost|127\.0\.0\.1)(:\d+)?$/i;
/** The monorepo packages the page loads as plain ES modules (URL path = repo path, so relative imports agree in Node and the browser). */
export const SERVED_PACKAGES = ['packages/appkit/workbench/', 'packages/domain/world/', 'packages/runtime/adapters/'];
/**
 * Decoder folders served at the origin root, as old commandagi's web app served them from public/: three's
 * DRACOLoader and KTX2Loader in the bundled 3D editors and studios load `/draco/*` and `/basis/*` by absolute URL.
 * The bundler copies them into dist-apps (apps.json `copy`); the static build copies them to the site root.
 */
export const ROOT_RUNTIME = ['draco', 'basis'];
/**
 * The page's Content-Security-Policy, the same for the local host (server.mjs) and the hosted site (scripts/workbench/build.mjs
 * writes it into _headers, narrowed only by HOSTED_CSP below). 'wasm-unsafe-eval': the bundled editors compile WebAssembly (DuckDB, Rapier, PlaneGCS, ngspice).
 * No 'unsafe-eval': PlaneGCS is served from our -sDYNAMIC_EXECUTION=0 rebuild (packages/kernels/gcs-core/wasm),
 * whose embind glue builds no functions from strings. No inline script.
 * frame-src admits the hosted sites' addresses (docs/site-hosting.md § addresses): the sites app frames a site's live
 * page. A frame is its own origin; it reaches nothing of the page's.
 * connect-src admits the sockets of the platform's simulation sessions (wss://api[-dev].commandagi.com/v1/sim/sessions/…:
 * the address a ticket gives, answered at the client's edge by the simulation worker; routes/sim-sessions.ts). Every
 * other call goes through the page's own door.
 * The bank sign-ins the Money app opens (docs/financial-accounts.md § the workbench): Plaid Link (https://cdn.plaid.com,
 * its script and its frame), Stripe's Financial Connections (https://js.stripe.com, its script and its frame; Stripe.js
 * also calls https://api.stripe.com from the page, as https://docs.stripe.com/security/guide#content-security-policy
 * says) and Teller Connect (https://cdn.teller.io, its script, and https://teller.io, its frame). Each script is loaded
 * only when a person presses Connect on such a provider.
 */
export const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' https://cdn.plaid.com https://js.stripe.com https://cdn.teller.io; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' blob: data:; media-src 'self' blob:; frame-src blob: https://*.commandagi.app http://*.localhost:* https://cdn.plaid.com https://js.stripe.com https://teller.io; connect-src 'self' blob: data: wss://api.commandagi.com wss://api-dev.commandagi.com https://api.stripe.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
/**
 * The code sandbox's workers (docs/wave-h.md §3; bundled into dist-apps/code/ by scripts/workbench/bundle.mjs) are served
 * with their OWN policy, which is what takes the network away from a code file: nothing may be fetched or connected to
 * (`connect-src 'none'`), no worker started, and scripts come only from this origin. No code worker has
 * 'unsafe-eval'. The Python worker loads Pyodide from this origin (self-hosted beside it, dist-apps/code/pyodide/: PYODIDE_DIR, packages/
 * domain/document/code/python-worker.ts), so it may connect to this origin only, and it builds no code from strings
 * (no 'unsafe-eval': Pyodide and the Python file need none, only WebAssembly); it removes its network globals before the
 * file runs (docs/code-sandbox.md). The Rust worker gets its modules from the page (the file compiled by the local host,
 * and the source map's), so it connects to nothing; it runs only WebAssembly ('wasm-unsafe-eval'). The warm QuickJS
 * worker has the same policy, for the same reason: the page posts it QuickJS, and a file runs only inside QuickJS.
 */
export const PYODIDE_DIR = 'packages/appkit/workbench/dist-apps/code/pyodide/';
export const PYTHON_WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; base-uri 'none'";
export const RUST_WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'none'; worker-src 'none'; base-uri 'none'";
/**
 * The page's 3D kernel worker (scripts/workbench/page-kernel.mjs, packages/appkit/workbench/page-kernel.js): it
 * compiles OCCT and PlaneGCS ('wasm-unsafe-eval'; both glues are -sDYNAMIC_EXECUTION=0 builds, so no 'unsafe-eval':
 * scripts/workbench/occt-wasm/) and fetches the two WebAssembly files from this origin. It reads a document and
 * answers. The workers it starts are its own file again, as source workers (each a kernel that builds placed files at
 * once with the others, eval/src/engine-worker.ts): this origin's scripts only.
 */
export const PAGE_KERNEL_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'; base-uri 'none'";
/**
 * The 3D editor's booleans worker (dist-apps/3d/booleans.js, packages/applets/3d-design/src/ui/model/mesh-boolean-worker.ts):
 * it compiles Manifold ('wasm-unsafe-eval'; its glue is patched to build no code from strings, as emscripten's
 * -sDYNAMIC_EXECUTION=0 does: patches/manifold-3d@3.5.1.patch, so no 'unsafe-eval'), fetches only Manifold's wasm
 * from this origin, and starts no worker.
 */
export const BOOLEANS_WORKER_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; base-uri 'none'";
/** The workers served with a policy of their own, by path. */
export const WORKER_POLICIES = { 'packages/appkit/workbench/dist-apps/3d/booleans.js': BOOLEANS_WORKER_CSP, 'packages/appkit/workbench/dist-apps/code/quickjs-worker.js': RUST_WORKER_CSP, 'packages/appkit/workbench/dist-apps/code/python-worker.js': PYTHON_WORKER_CSP, 'packages/appkit/workbench/dist-apps/code/rust-worker.js': RUST_WORKER_CSP, 'packages/appkit/workbench/dist-apps/kernel/3d/worker.js': PAGE_KERNEL_CSP };
/**
 * The embed page (embed.html: one shipped file in its editor, no shell; docs/shares.md § embedding a file) is the one
 * response the site's own pages may frame. Every other page keeps `frame-ancestors 'none'`.
 */
export const EMBED_PAGE = 'embed.html';
export const framedBySite = csp => csp.replace("frame-ancestors 'none'", "frame-ancestors 'self'");
/** The policy a response gets: a worker's own, the embed page's, else the page's. */
export const cspFor = (pathname, page = CSP) => { const p = String(pathname ?? '').replace(/^\//, ''); return WORKER_POLICIES[p] ?? (p === EMBED_PAGE ? framedBySite(page) : page); };
/**
 * The hosted site's policy: CSP less the local platform's sites. It frames only the hosted sites' https addresses: the
 * local platform's `http://<label>.localhost:<port>` sites are for the local host's sites app, not commandagi.com's.
 * The site analytics script the edge worker adds is a `'self'` script (docs/site-analytics.md § the script).
 */
export const LOCAL_SITES_FRAME = 'http://*.localhost:*';
const narrow = (csp, directive, source) => csp.replace(new RegExp(`(^|; )${directive} ([^;]+)`), (m, sep, list) => `${sep}${directive} ${list.split(' ').filter(s => s !== source).join(' ')}`);
export const HOSTED_CSP = narrow(CSP, 'frame-src', LOCAL_SITES_FRAME);
/**
 * Dotfiles are not served or written, with one named exception: a folder's own `.view.json` (how the folder is drawn,
 * old commandagi's per-directory view config: react/apps/dir-view.js), a real file of the folder it sits in, as the
 * last segment of a path only. (A folder's `.commandagi/settings.json` and `recents.json` are answered by their own route;
 * an example folder's settings.json is served under /examples/.)
 */
export const VIEW_FILE = '.view.json';
export const hiddenSegments = p => p.split('/').some((x, i, all) => x.startsWith('.') && !(x === VIEW_FILE && i === all.length - 1));
/** URL -> repo-relative path (string), or { scope, relative } for this host's copy of cloud://home/user-commandagi/global, the user level and the examples (a drive's files are /drive/<mount>/…, answered by the server). */
export function resolveRequest(url) {
    let p;
    try {
        p = decodeURIComponent(url.split('?')[0]);
    }
    catch {
        return null;
    }
    // An example folder's settings level is served too: an example cannot be listed through a drive's door.
    const level = /^\/examples\/.+\/\.commandagi\/settings\.json$/.test(p) && !hiddenSegments(p.slice(0, -'/.commandagi/settings.json'.length));
    if (p.includes('\0') || p.includes('\\') || p.split('/').some(x => x === '..') || (hiddenSegments(p) && !level))
        return null;
    // The shell's one address: `/` (docs/regions.md § the address); no path names an app or a page, not even /app.
    if (p === '/' || p === '/index.html')
        return 'packages/appkit/workbench/index.html';
    // One file's picture, no shell (docs/suggestions.md § the hosted renderer).
    if (p === '/preview.html')
        return 'packages/appkit/workbench/preview.html';
    // One shipped file in its editor, for a frame on the public sites (docs/shares.md § embedding a file).
    if (p === '/embed.html')
        return 'packages/appkit/workbench/embed.html';
    if (SERVED_PACKAGES.some(prefix => p.startsWith('/' + prefix)) && !p.split('/').includes('node_modules'))
        return p.slice(1);
    const runtime = /^\/([a-z]+)\/([A-Za-z0-9_.-]+)$/.exec(p);
    if (runtime && ROOT_RUNTIME.includes(runtime[1]))
        return `packages/appkit/workbench/dist-apps/${runtime[1]}/${runtime[2]}`;
    const scope = /^\/(global|user|examples)\/(.+)$/.exec(p);
    if (scope)
        return { scope: scope[1], relative: scope[2] };
    return null;
}
export async function resolveWithin(root, relative) { if (typeof relative !== 'string' || relative.includes('\0') || relative.includes('\\') || path.isAbsolute(relative) || relative.split('/').includes('..'))
    throw Error('unsafe relative path'); const realRoot = await realpath(root), target = await realpath(path.resolve(realRoot, relative)); if (target !== realRoot && !target.startsWith(realRoot + path.sep))
    throw Error('path outside permitted directory'); return target; }
/**
 * The real path of a file a code file may read in the folder `root`: `resolveWithin`, then no dotfile segment in the
 * path asked for or in where a link leads (the rule of the one drive reader, ./drive-reader.mjs, for a folder).
 */
export async function readableWithin(root, relative) {
    const target = await resolveWithin(root, relative), realRoot = await realpath(root);
    if (hiddenSegments(relative) || hiddenSegments(path.relative(realRoot, target).split(path.sep).join('/')))
        throw Object.assign(Error(`${relative}: dotfiles are not read`), { status: 403 });
    return target;
}
const inside = (dir, p) => { const r = path.relative(dir, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
/**
 * Whether `dir` holds a repository as git finds one: a `.git` file (a linked worktree's or a submodule's) or a `.git`
 * folder with its HEAD. A `.git` folder without HEAD is none: on 2026-11-03 /tmp held only `.git/hooks`, and every check
 * under /tmp read /tmp.
 */
const isRepository = dir => existsSync(path.join(dir, '.git', 'HEAD')) || statSync(path.join(dir, '.git'), { throwIfNoEntry: false })?.isFile() === true;
/**
 * The folder a command reads for a file when no --folder names one: the files a design imports or places are read
 * inside it, never above it. It is the file's repository (the nearest folder at or above the file that holds `.git`),
 * so the answer does not depend on the folder the command runs in. A file in no repository is read in the current
 * folder when the file is inside it, else in its own folder.
 */
export function readsFolder(file) {
    const abs = path.resolve(file);
    for (let d = path.dirname(abs); ; d = path.dirname(d)) {
        if (isRepository(d))
            return d;
        if (d === path.dirname(d))
            break;
    }
    return inside(process.cwd(), abs) ? process.cwd() : path.dirname(abs);
}
/**
 * The file a command names, inside the folder it works in (--folder, default `readsFolder`): { base, rel, abs }.
 * With --folder, a relative name is a path in that folder, or from the current folder when the file is there
 * (`--folder a a/x.3d.tsx`); without, it is a path from the current folder.
 */
export function namedFile(named, folder) {
    const here = path.resolve(named);
    const base = path.resolve(folder ?? readsFolder(here));
    const inFolder = path.resolve(base, named);
    const abs = folder === undefined || (!path.isAbsolute(named) && !existsSync(inFolder) && existsSync(here)) ? here : inFolder;
    const rel = path.relative(base, abs).split(path.sep).join('/');
    if (!rel || rel.startsWith('../') || path.isAbsolute(rel))
        throw Error(`${named} is not inside the folder ${base} (--folder names another)`);
    return { base, rel, abs };
}
/**
 * The paths a command line names: each word that is not a flag and not the value of one. Any flag takes a value, so
 * the word after a flag is one (`--only clash` names no path); `skip` drops the verb a command puts first
 * (`study run <study>` skips one).
 */
export function namedPaths(argv, skip = 0) {
    return argv.filter((a, i) => i >= skip && !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));
}
/**
 * The one path a command answers for. A command that answers for one file refuses a second by name and never drops it:
 * `commandagi check` once took the first path it was given, so a batch answered with one file's verdict and exited 0
 * while another file of it was broken. `answer` is how the command is written (`slicer slice`).
 */
export function onePath(argv, answer, { skip = 0, noun = 'file' } = {}) {
    const named = namedPaths(argv, skip);
    if (named.length > 1)
        throw Error(`${answer} takes one ${noun}: ${named.length} are named (${named.join(', ')}); run it once for each`);
    return named[0];
}
