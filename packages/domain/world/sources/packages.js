/**
 * What the registry adapters share (docs/sources.md § npm-registry, pypi, crates-io): a package's subject by its
 * Package URL (https://github.com/package-url/purl-spec), and how each registry marks a pre-release.
 */

/** `pkg:<type>/<name>` (no version): a scoped npm name's `@` is written `%40`; PyPI names are normalized (PEP 503). */
export function purl(type, name) {
    if (type === 'npm') return `pkg:npm/${name.replace(/^@/, '%40')}`;
    if (type === 'pypi') return `pkg:pypi/${name.toLowerCase().replace(/[-_.]+/g, '-')}`;
    return `pkg:${type}/${name}`;
}

/** A semver pre-release has a hyphen after its version core (`19.3.0-canary-…`, `1.0.0-rc.1`). */
export const semverPre = (version) => /^\d+\.\d+\.\d+-/.test(version);

/** A PEP 440 pre-release or development release (`2.14.0rc1`, `5.0.0a2`, `1.2.dev3`). */
export const pep440Pre = (version) => /\d(a|b|rc|alpha|beta|c|pre|preview|dev)\.?\d*/i.test(version);

/** An npm package name (scoped or not), a PyPI name, a crate name: what each registry lets a name be. */
export const NAMES = {
    npm: /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/,
    pypi: /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$/,
    cargo: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
};
