/**
 * What a site folder is built and served from (docs/site-hosting.md). Pure: the api worker reads it to decide what a
 * `git push` does, and the host reads it to build a folder before `commandagi sites deploy` uploads it.
 *
 * A folder is a site because it holds `site.json`. Its files are one of two things:
 *   static     the files are the site: served as they are, `index.html` at `/`, and `app.mjs` (when present) is the
 *              server module that answers what no file does. No configuration.
 *   a build    the folder has a `package.json` whose dependencies name a framework (or that declares a `build`
 *              script, or `site.json` declares `build.command`): the build runs where Node runs (the host), and its
 *              output folder is the site.
 */

/** The two targets of a deploy: the production branch is the site's address; any other branch is a preview. */
export const PRODUCTION = 'production';
export const PREVIEW = 'preview';

/**
 * The frameworks that are detected, most specific first. `output` is where its build writes the static site; `spa`
 * serves `index.html` for an address no file answers. Next.js is hosted as a static export (`output: 'export'`):
 * its server rendering needs a Node server, and a site is a Worker.
 */
export const FRAMEWORKS = Object.freeze([
    { id: 'next', dependency: 'next', command: 'next build', output: 'out', spa: false },
    { id: 'astro', dependency: 'astro', command: 'astro build', output: 'dist', spa: false },
    { id: 'sveltekit', dependency: '@sveltejs/kit', command: 'vite build', output: 'build', spa: false },
    { id: 'vite', dependency: 'vite', command: 'vite build', output: 'dist', spa: true },
    { id: 'create-react-app', dependency: 'react-scripts', command: 'react-scripts build', output: 'build', spa: true },
]);

/** The package manager a lockfile names, and the install command that keeps to the lockfile. */
const INSTALLS = [
    ['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'],
    ['yarn.lock', 'yarn install --frozen-lockfile'],
    ['bun.lockb', 'bun install --frozen-lockfile'],
    ['bun.lock', 'bun install --frozen-lockfile'],
    ['package-lock.json', 'npm ci'],
];
const RUNNERS = { 'pnpm-lock.yaml': 'pnpm run build', 'yarn.lock': 'yarn build', 'bun.lockb': 'bun run build', 'bun.lock': 'bun run build' };

/**
 * A path of the folder that is never served: the folder's own machinery. A dot segment (`.env`, `.commandagi/`,
 * `.git/`), `site.json`, `node_modules/`, and the package files of a folder that builds.
 */
export function notServed(path) {
    const p = String(path).replace(/^\/+/, '');
    if (p.split('/').some(seg => seg.startsWith('.')))
        return true;
    if (p === 'site.json' || p.startsWith('node_modules/'))
        return true;
    return p === 'package.json' || INSTALLS.some(([lock]) => p === lock);
}

/**
 * How a folder is built. `paths` are the folder's file paths (relative, `/`); `packageJson` is its parsed
 * `package.json` (or null); `declared` is `site.json`'s `build` (each field optional: it wins over what is detected).
 * → { framework, needsBuild, install, command, output, spaFallback }. `install` and `command` are null for a static
 * folder; `output` is '' (the folder itself) for a static folder.
 */
export function detectBuild({ paths = [], packageJson = null, declared = null } = {}) {
    const has = new Set(paths.map(p => String(p).replace(/^\/+/, '')));
    const d = declared ?? {};
    const deps = { ...(packageJson?.dependencies ?? {}), ...(packageJson?.devDependencies ?? {}) };
    const found = FRAMEWORKS.find(f => Object.hasOwn(deps, f.dependency)) ?? null;
    const script = typeof packageJson?.scripts?.build === 'string' ? packageJson.scripts.build : null;
    const lock = INSTALLS.find(([file]) => has.has(file)) ?? null;
    const needsBuild = !!(d.command || (d.framework !== 'static' && (found || script)));
    const framework = d.framework ?? (found ? found.id : script || d.command ? 'custom' : 'static');
    if (!needsBuild)
        return { framework: 'static', needsBuild: false, install: null, command: null, output: d.output ?? '', spaFallback: false };
    const known = FRAMEWORKS.find(f => f.id === framework) ?? found;
    // The project's own build script is the command it was written for; the framework's command is the fallback.
    const command = d.command ?? (script ? (lock && RUNNERS[lock[0]]) || 'npm run build' : `npx ${known?.command ?? 'vite build'}`);
    const install = d.install ?? (packageJson ? (lock ? lock[1] : 'npm install') : null);
    const output = d.output ?? known?.output ?? 'dist';
    return { framework, needsBuild: true, install, command, output, spaFallback: !!known?.spa };
}

/** The target of a push to `branch`: the production branch deploys the site; any other branch is a preview. */
export function deployTarget(branch, productionBranch) {
    return branch === productionBranch ? PRODUCTION : PREVIEW;
}

/** A short, stable hash (FNV-1a, 32 bits, hex): what tells two long branch names apart once they are cut. */
function shortHash(text) {
    let h = 0x811c9dc5;
    for (const ch of String(text)) {
        h ^= ch.codePointAt(0);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0').slice(0, 6);
}

/** The longest label a site's address may have (a Worker's name is `site-<label>`, at most 63 characters). */
export const LABEL_MAX = 54;

/**
 * The address label of a branch's preview: `<slug>--git-<branch>` (Vercel's form), the branch lowercased with every
 * other character a hyphen. A label that would pass {@link LABEL_MAX} is cut and ends in a hash of the whole branch
 * name, so two long branches never share one. Null when the slug leaves no room for a branch.
 */
export function branchLabel(slug, branch) {
    const clean = String(branch).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'branch';
    const head = `${slug}--git-`;
    if (head.length + clean.length <= LABEL_MAX)
        return `${head}${clean}`;
    const room = LABEL_MAX - head.length - 7;
    if (room < 1)
        return null;
    return `${head}${clean.slice(0, room).replace(/-+$/, '')}-${shortHash(branch)}`;
}

/** The env files of a target, broadest first: `.env`, then `.env.<target>` (each with its encrypted `.enc` twin). */
export function envFiles(target) {
    return target ? ['.env', `.env.${target}`] : ['.env'];
}

/**
 * Site templates (docs/site-hosting.md § templates): plain folders in `cloud://home/user-commandagi/global/site-templates/<name>/`, each a
 * site (`site.json`, `index.html` …) with its `LICENSE` and the still image of its front page (`poster.webp`). Starting
 * from one copies the folder into the person's Drive; the copy is theirs, and nothing links it to the template.
 */
export const TEMPLATES_DIR = 'site-templates';
export const TEMPLATE_POSTER = 'poster.webp';
/** A template's name: what its folder is called, and what `--from` and `template` take. */
export const isTemplateName = name => /^[a-z0-9][a-z0-9-]{0,62}$/.test(String(name ?? ''));

/**
 * The templates in a listing of cloud://home/user-commandagi/global (`/fs/list/global.json`: `[{ path }]`), by name → [{ name, folder,
 * files }], `files` relative to the template's folder. A folder with no `site.json` or no `index.html` is not one.
 */
export function templatesIn(listing) {
    const byName = new Map();
    for (const { path: p } of listing ?? []) {
        const m = /^site-templates\/([^/]+)\/(.+)$/.exec(String(p ?? ''));
        if (!m || !isTemplateName(m[1]) || m[2].split('/').some(seg => seg.startsWith('.') || seg === '..'))
            continue;
        if (!byName.has(m[1]))
            byName.set(m[1], []);
        byName.get(m[1]).push(m[2]);
    }
    return [...byName]
        .filter(([, files]) => files.includes('site.json') && files.includes('index.html'))
        .map(([name, files]) => ({ name, folder: `${TEMPLATES_DIR}/${name}`, files: files.sort() }))
        .sort((a, b) => a.name.localeCompare(b.name));
}
