/**
 * WHERE AN ADDRESS IS ON THIS COMPUTER, for a command that runs without a host's drives (`commandagi check`): the
 * copies a check can read. `cloud://home/user-commandagi/global/<path>` is this checkout's global, and the example folders are
 * `cloud://home/user-commandagi/examples/<name>/<path>` (examples, docs/addresses.md); a cloud home is a seeded account's Drive
 * (`homeFolder`: its working copy working/home+<account>/<path>, or a folder this repository holds). Any other address has no
 * file here, and a check says so rather than guessing.
 *
 * The same two copies the host serves and the browser offers, mapped by string: this module reads nothing else.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAddress } from '../../domain/world/addresses.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const segs = p => p.split('/').filter(Boolean);

/** CommandAGI's own account. */
export const SHIPPED_HOME = 'user-commandagi';
/**
 * The Drives' checkouts: one folder each, directly under `working/`, named by the address it holds
 * (`checkoutName`): `working/home+user-commandagi/` is `cloud://home/user-commandagi/`, and
 * `working/home+user-commandagi+assets/` is `cloud://home/user-commandagi/assets/` alone. Checkouts may overlap; the
 * person who holds two keeps them in step (docs/namespace.md § the Drives' checkouts). Git tracks none by default.
 */
export const WORKING_TREE = 'working';
/** The example folders' checkout: cloud://home/user-commandagi/examples/, which every build serves at /examples/. */
export const EXAMPLES = `${WORKING_TREE}/home+user-commandagi+examples`;
/** What ships' checkout: cloud://home/user-commandagi/global/, which every build serves at /global/. */
export const GLOBAL = `${WORKING_TREE}/home+user-commandagi+global`;
/** The folder name of a checkout of `<path>` (`home/user-commandagi/assets`): '/' becomes '+', a '%' or '+' of a name %25 or %2B. */
export const checkoutName = p => segs(p).map(s => s.replace(/%/g, '%25').replace(/\+/g, '%2B')).join('+');
/** The address path a checkout folder's name holds (`home/user-commandagi/assets`), or null for a name that is no checkout. */
export function checkoutPath(name) {
    if (!/^home\+[^+]/.test(name))
        return null;
    return name.split('+').map(s => s.replace(/%2B/gi, '+').replace(/%25/g, '%')).join('/');
}
/** An account's whole checkout, repository-relative: `working/home+<id>`. */
export const accountCheckout = home => `${WORKING_TREE}/${checkoutName(`home/${home}`)}`;
/** The tests' fixture Drives (docs/testing.md § fixtures): the mock population lives there whole. */
export const FIXTURE_DRIVES = 'tests/workbench/fixtures/drives';
/** The mock population's ids: `user-mock-<slug>`, `org-mock-<slug>`. */
export const MOCK_POPULATION = /^(user|org)-mock-/;

/**
 * The folder of this checkout that holds a cloud home's `path` (repository-relative): the most specific checkout here
 * that holds it (`working/home+<id>+assets/kicad` before `working/home+<id>/assets/kicad`), else the account's whole
 * checkout, whether or not it is here.
 */
export function homeFolder(home, p = '', root = ROOT) {
    if (MOCK_POPULATION.test(home))
        return [FIXTURE_DRIVES, home, ...segs(p)].join('/');
    const parts = segs(p);
    for (let k = parts.length; k > 0; k--) {
        const dir = `${WORKING_TREE}/${checkoutName(['home', home, ...parts.slice(0, k)].join('/'))}`;
        if (existsSync(path.join(root, dir)))
            return [dir, ...parts.slice(k)].join('/');
    }
    return [accountCheckout(home), ...parts].join('/');
}

/**
 * A file of a Drive by its path in the Drive, given the folder of that Drive's checkout `dir`
 * (`…/working/home+user-commandagi`): the most specific sibling checkout that holds it
 * (`…/working/home+user-commandagi+infra/vantages/x` for `infra/vantages/x`), else `dir`'s own.
 */
export function inCheckout(dir, rel = '') {
    const parts = segs(rel), up = path.dirname(dir), base = path.basename(dir);
    for (let k = parts.length; k > 0; k--) {
        const sibling = path.join(up, `${base}+${checkoutName(parts.slice(0, k).join('/'))}`);
        if (existsSync(sibling))
            return path.join(sibling, ...parts.slice(k));
    }
    return path.join(dir, ...parts);
}

/** Whether an absolute path is in the copies this checkout holds of the shipped files and the seeded Drives. */
export function inShippedCopies(abs) {
    const roots = [WORKING_TREE, FIXTURE_DRIVES].map(r => path.join(ROOT, r));
    return roots.some(r => abs === r || abs.startsWith(r + path.sep));
}

/** The absolute path an address names in this checkout (or an explicit host checkout for an embedded core), or null when this computer has no copy of it. */
export function addressPath(address, { root = ROOT } = {}) {
    let a;
    try {
        a = parseAddress(address);
    }
    catch {
        return null;
    }
    const home = /^cloud:\/\/home\/([^/]+)$/.exec(a.drive)?.[1];
    if (!home)
        return null;
    // A seeded account's folder is its id (scripts/drive/lib/drive-paths.mjs): its working copy, or for the mock
    // population, its fixture Drive.
    if (!/^(user|org)-/.test(home))
        return null;
    const at = path.join(root, homeFolder(home, a.path, root));
    return existsSync(path.join(root, homeFolder(home, segs(a.path)[0] ?? '', root))) ? at : null;
}
