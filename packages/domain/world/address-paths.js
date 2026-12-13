/**
 * A drive's folder in the file browser's path space (docs/regions.md § the new tab). The file browser lists a path and
 * names a node by an id; a file of a drive this page reaches has an address (docs/addresses.md). This module is the
 * one translation between the two, so the shell (which holds addresses) and the browser (which holds paths and ids)
 * never spell the other's form themselves.
 *
 *   address   cloud://home/user-commandagi/global/devices/arm          local://<host>/home/parts        browser://notes
 *   path      ~address/cloud/global/devices/arm   ~address/local/<host>/home/parts ~address/browser/notes
 *   id        address:<path>
 *   page      /app/files/<the id, a path segment each>
 *
 * The path keeps the address's own segments, so a breadcrumb walks them. `~address` is a reserved root like the
 * browser's other `~<kind>` roots. Pure: strings only.
 *
 * An organisation's home that the person may write is a third form: the platform's own Drive of that organisation,
 * node by node, as the person's own Drive is (`ORG_ROOT` below).
 *
 *   address   cloud://home/<org id>/Parts/jigs
 *   path      ~org/<org id>/Parts/jigs
 *   id        the Drive's own id of the node (`org:~org/<org id>` for the home itself, which has no node)
 *   page      /app/files/at/~org/<org id>/Parts/jigs, which the browser replaces by the node's page
 */
import { address, isAddress, parseAddress } from './addresses.js';

export const ADDRESS_ROOT = '~address';
export const ADDRESS_TAG = 'address';
const FILES_PAGE = '/app/files';
const trim = p => String(p ?? '').replace(/^\/+|\/+$/g, '');

/** The browser's path of an address (a drive's root included); null for what is not an address. */
export function pathOfAddress(a) {
    try {
        const { scheme, drive, path } = parseAddress(a);
        return trim(`${ADDRESS_ROOT}/${scheme}/${drive.slice(scheme.length + 3)}/${path}`.replace(/\/{2,}/g, '/'));
    }
    catch {
        return null;
    }
}
/** Whether a path of the browser names a file of a drive by its address. */
export function isAddressPath(path) {
    const p = trim(path);
    return p.startsWith(`${ADDRESS_ROOT}/`) && addressOfPath(p) !== null;
}
/** The address a path of the browser names; null for any other path, and for one that names no whole drive. */
export function addressOfPath(path) {
    const [root, scheme, ...rest] = trim(path).split('/');
    if (root !== ADDRESS_ROOT || !scheme)
        return null;
    const a = `${scheme}://${rest.join('/')}`;
    try {
        const { drive, path: inDrive } = parseAddress(a);
        return address(drive, inDrive);
    }
    catch {
        return null;
    }
}
/** The node id of a path (`address:<path>`), and the path of such an id (null for any other id). */
export const addressNodeId = path => `${ADDRESS_TAG}:${trim(path)}`;
export function pathOfAddressId(id) {
    const s = String(id ?? '');
    if (!s.startsWith(`${ADDRESS_TAG}:`))
        return null;
    const p = trim(s.slice(ADDRESS_TAG.length + 1));
    return isAddressPath(p) ? p : null;
}
/** The file browser's page of a folder at an address. */
export function filesPageOfAddress(a) {
    const path = isAddress(a) ? pathOfAddress(a) : null;
    if (!path)
        return null;
    return `${FILES_PAGE}/${addressNodeId(path).split('/').map(s => encodeURIComponent(s).replace(/%3A/gi, ':')).join('/')}`;
}
/** The address a page of the file browser shows; null for a page that shows something else (the account's own drive). */
export function addressOfFilesPage(href) {
    const clean = String(href ?? '').split(/[?#]/)[0];
    if (!clean.startsWith(`${FILES_PAGE}/`))
        return null;
    let id;
    try {
        id = clean.slice(FILES_PAGE.length + 1).split('/').map(decodeURIComponent).join('/');
    }
    catch {
        return null;
    }
    const path = pathOfAddressId(id);
    return path ? addressOfPath(path) : null;
}

/** Top folders of a cloud Drive that the platform serves as trees of its own, not as the account's plain files. */
export const DRIVE_TREES = new Set(['.commandagi', 'marketplace', 'explore', 'markets', 'integrations', 'apps']);

/**
 * The reserved root of an organisation's home in the browser's path space: `~org/<org id>/<path in that home>`. The
 * person's own Drive has no root (its paths are plain), so a path names its owner by its spelling and by nothing
 * else: the browser's transport sends a path under this root to the platform's Drive with that organisation as the
 * owner, and never to the person's own tree (web-app-worker lib/orgDrive.ts).
 */
export const ORG_ROOT = '~org';
export const ORG_TAG = 'org';
const HOME_DRIVE = /^cloud:\/\/home\/([^/]+)$/;
/** The browser's path of the folder `path` of the organisation `org`'s home. */
export const orgPath = (org, path = '') => trim(`${ORG_ROOT}/${org}/${trim(path)}`);
/** `{ org, path }` of a browser path under an organisation's home (`path` in that home, '' its root); null for any other. */
export function orgOfPath(path) {
    const [root, org, ...rest] = trim(path).split('/');
    return root === ORG_ROOT && org ? { org, path: rest.join('/') } : null;
}
/** The node id of an organisation's home itself: the one folder of it with no node of the Drive. */
export const orgRootId = org => `${ORG_TAG}:${orgPath(org)}`;
/** The organisation whose home a node id names (`org:~org/<id>`); null for any other id. */
export function orgOfRootId(id) {
    const s = String(id ?? '');
    const at = s.startsWith(`${ORG_TAG}:`) ? orgOfPath(s.slice(ORG_TAG.length + 1)) : null;
    return at && !at.path ? at.org : null;
}
/**
 * The browser's path of the folder `path` of the drive `drive`: what it lists as `cwd` there. `ownDrive`: the
 * signed-in person's own Drive (`cloud://home/<their id>`), or null. `orgDrives`: the homes of the organisations the
 * person may write (`cloud://home/<org id>`). A plain folder of the person's own Drive is its plain path; one of
 * such an organisation's home is under that organisation's root. A folder of any other drive, and one of a Drive's
 * own trees, is the path of its address.
 */
export function browserPathOf(drive, path, ownDrive = null, orgDrives = []) {
    const p = trim(path), plain = !DRIVE_TREES.has(p.split('/')[0]);
    if (ownDrive && drive === ownDrive && plain)
        return p;
    const org = plain && drive !== ownDrive && [...orgDrives].includes(drive) ? HOME_DRIVE.exec(drive)?.[1] : null;
    return org ? orgPath(org, p) : pathOfAddress(address(drive, p));
}
/**
 * The file browser's page of the folder `path` of the drive `drive` (`ownDrive`, `orgDrives`: as `browserPathOf`
 * takes them). A plain folder of the person's own Drive, or of the home of an organisation the person writes, is the Drive's own
 * node, the page the browser reaches by its tiles: it is named by its path (`/app/files/at/<path>`; the person's
 * Home itself at the root), and the browser goes on to the node's page. A folder of any other drive, and one of a
 * Drive's own trees, is the page of its address.
 */
export function folderPageOf(drive, path, ownDrive = null, orgDrives = []) {
    const cwd = browserPathOf(drive, path, ownDrive, orgDrives);
    if (cwd === null || isAddressPath(cwd))
        return filesPageOfAddress(address(drive, trim(path)));
    return cwd ? `${FILES_PAGE}/at/${cwd.split('/').map(encodeURIComponent).join('/')}` : FILES_PAGE;
}
/**
 * The address of the folder the browser lists at `cwd` (its own path space): a drive's folder by its address path, a
 * plain folder of an organisation's home (`~org/<org id>/…`), or a plain folder of the signed-in person's Drive
 * (`ownDrive`). Null for what is no drive's folder: a smart folder, a common listing, one of a
 * Drive's own trees, and any plain Drive path while nobody is signed in.
 * The inverse of `browserPathOf` (and so of `folderPageOf`), so the pane's folder follows the browser to the folder the shell would open.
 */
export function addressOfBrowserPath(cwd, ownDrive = null) {
    const p = trim(cwd);
    if (isAddressPath(p))
        return addressOfPath(p);
    const org = orgOfPath(p);
    if (org)
        return DRIVE_TREES.has(org.path.split('/')[0]) ? null : address(`cloud://home/${org.org}`, org.path);
    if (!ownDrive || p.startsWith('~') || DRIVE_TREES.has(p.split('/')[0]))
        return null;
    return address(ownDrive, p);
}
