/**
 * Where the calendar and contacts apps find their files. Two sources, one format:
 *
 *   this folder    the pane's files (a folder on this machine or in the browser): every `.ics` / `.vcf`
 *   my account     the signed-in account's drive (`/platform/v1/accounts/me/files`): its `calendar/` and `contacts/`
 *                  folders. The api worker indexes these files and serves them over CalDAV, so the cloud calendar,
 *                  a phone and an agent see what the app writes
 *
 * `?on=account` picks the account (offered when signed in); the project is the default.
 */
import { createElement as h } from 'react';
import Link from 'next/link';
import { AccountSource, walk } from '../../../../runtime/adapters/files.js';
import { loadPlatform, pageToken } from '../platform.js';
import { l10n } from '../../i18n.js';

/** The project files of the last mounted calendar or contacts pane (the default source). */
let current = null;
export function pimFiles() {
    if (!current)
        throw Error(l10n('workbench.ui.the-calendar-and-contacts-apps-have', 'The calendar and contacts apps have no project files (open them from the workbench)'));
    return current;
}
/** Wraps an app's page component: the pane's `files` become its pages' project source. */
/** `what` names the pane's content (a function, read when drawn, in the current locale). */
export function withProjectFiles(Inner, what) {
    return function ProjectFilesApp(props) {
        const files = props.files ?? null;
        if (files)
            current = files;
        if (!files)
            return h('div', { className: 'p-6 text-sm text-muted' }, l10n('workbench.ui.this-pane-has-no-project-files-2', 'This pane has no project files: open {what} from a project', { what: typeof what === 'function' ? what() : what }));
        return h(Inner, props);
    };
}

/**
 * The account's drive as `files` ({ list(dir) → every path under it, read, write, remove }) over the platform's
 * `AccountSource`. It lists a folder at a time and writes with the version it read: a file changed elsewhere is
 * refused, never overwritten.
 */
function accountFiles(root) {
    const source = new AccountSource('me', { name: 'my account', writable: true, token: pageToken() });
    const readAt = new Map();
    return {
        name: 'my account',
        list: dir => walk(source, dir || undefined),
        // The cloud pushes no change to a page: this one lists the app's folder every few seconds and names what moved
        // (a file added, gone or written since the last look, by its version), so an edit from the phone, an agent or this page's own
        // write reaches the open view like a project's. No poll while the page is hidden.
        watch(onChange, { intervalMs = 5000 } = {}) {
            let seen = null, stopped = false, timer = null;
            const look = async () => {
                if (stopped) return;
                if (typeof document === 'undefined' || !document.hidden) {
                    const listed = await source.files(root || '', { fresh: true }).catch(() => null);
                    const now = listed && new Map(listed.map(f => [f.path, `${f.version ?? ''}:${f.size ?? ''}`]));
                    if (seen && now) {
                        const paths = [...new Set([...now.keys(), ...seen.keys()])].filter(p => now.get(p) !== seen.get(p));
                        if (paths.length) onChange({ paths });
                    }
                    if (now) seen = now;
                }
                if (!stopped) timer = setTimeout(look, intervalMs);
            };
            look();
            return () => { stopped = true; clearTimeout(timer); };
        },
        async read(path) {
            const file = await source.read(path).catch(() => null);
            if (!file)
                return null;
            readAt.set(path, file.version);
            return file.bytes;
        },
        async write(path, bytes) {
            const r = await source.write(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), { expect: readAt.get(path) ?? null });
            readAt.set(path, r.version);
            return { path };
        },
        async remove(path) {
            await source.remove(path, readAt.has(path) ? { expect: readAt.get(path) } : {});
            readAt.delete(path);
            return { path };
        }
    };
}
/**
 * A page's source: { files, kind: 'project' | 'account', roots, linked }. `on` is the page's `?on=`; `root` is the
 * app's account folder (`calendar`, `contacts`). With no linked account the project is used; `linked` is false and the
 * page hides the switch.
 */
export async function sourceFor(on, root) {
    const platform = await loadPlatform().catch(() => null);
    const linked = platform?.state === 'linked';
    if (on === 'account' && linked)
        return { files: accountFiles(root), kind: 'account', roots: [root], linked };
    return { files: pimFiles(), kind: 'project', roots: [''], linked };
}

/** "this folder · my account": the source switch, shown only when an account is linked. */
export function SourceSwitch({ href, kind, linked, project }) {
    if (!linked)
        return null;
    const tab = (id, label, to) => h(Link, { key: id, href: to, className: `rounded-pill px-3 py-1 text-xs font-medium transition ${kind === id ? 'bg-accent text-[var(--btn-primary-fg)]' : 'text-text-soft hover:text-text-strong'}`, 'aria-current': kind === id ? 'true' : undefined }, label);
    return h('div', { className: 'mb-3 flex items-center gap-1', role: 'group', 'aria-label': l10n('workbench.ui.source', 'Source') },
        tab('project', project || l10n('workbench.ui.this-folder', 'This folder'), href('project')),
        tab('account', l10n('workbench.ui.my-account', 'My account'), href('account')));
}

/** A one-line notice above a page (unreadable files, a read-only project). */
export function Notice({ tone = 'warn', children }) {
    return h('div', { role: 'status', className: `mb-4 rounded-2xl border px-4 py-3 text-sm ${tone === 'bad' ? 'border-bad/40 bg-bad/5 text-text' : 'border-warn/40 bg-warn/5 text-text'}` }, children);
}
export const unreadableNote = list => l10n('workbench.ui.files-were-not-read', '{count, plural, one {# file was} other {# files were}} not read: {list}', { count: list.length, list: list.map(u => `${u.path} (${u.reason})`).join('; ') });
