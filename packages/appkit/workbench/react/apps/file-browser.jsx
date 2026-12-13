// The file browser: old commandagi's /app/files, /app/files/[...node], /app/files/ref/[kind]/[id]
// (deployments/platform/cloudflare/web-app-worker), which react/pages.jsx runs in a pane.
//
// It is the one view of a folder (docs/regions.md § the new tab). The shell takes a pane to a folder of a drive
// (app.js openFolderAt) by one of two pages:
//   - a folder of the person's own Drive, or of the home of an organisation the person may write:
//     /app/files/at/<path> (an organisation's under its root, `~org/<org id>/…`), which this file replaces by the
//     page of the folder's node, the page the browser reaches by its tiles. One folder, one node, one page. The
//     platform's Drive serves both; a request for an organisation's folder names that organisation
//     (web-app-worker lib/orgDrive.ts);
//   - a folder of any other drive: the page of its address (domain/world/address-paths.js). The browser lists it
//     through the drive the shell's explorer reads and writes it by the shell's own writers
//     (web-app-worker lib/addressDrive.ts, app.js driveWrites), and a file of it opens in the pane's own editors.
// A guest's home (/app/files with nobody signed in) is the root of such a drive: this browser's storage, `browser://`
// (@commandagi/core accountDriveRoot). It lists what the guest's writers and the New menu made.
// The browser says which folder it shows (FolderPlaceContext), so the pane's folder follows a tile, the breadcrumb
// and back.
import { createElement as h, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Notice, pages } from '../pages.jsx';
import { platformNow } from '../platform.js';
import { l10n } from '../../i18n.js';
import M0 from '@web/routes/app/files/page.tsx';
import M2 from '@web/routes/app/files/[...node]/page.tsx';
import M3 from '@web/routes/app/files/ref/[kind]/[id]/page.tsx';
import { AddressOpenContext, FolderPlaceContext } from '@web/components/files/folderPlaceContext';
import { filesNodeHref, folderNodeIdAt } from '@web/routes/app/files/location';
import { serveAddresses } from '@web/lib/addressDrive';
import { orgOfPath, orgRootId, pathInHome, serveOrgs } from '@web/lib/orgDrive';
import { addressOfBrowserPath, addressOfPath, pathOfAddressId } from '../../../../domain/world/address-paths.js';

/**
 * /app/files/at/<path>: a folder of the person's own Drive, or of an organisation's home (`~org/<org id>/…`), named
 * by its path. The folder's node is read from its parent's listing, and the pane goes to that node's page (replacing
 * this one, so back() does not return here). An organisation's home itself has no node: it is its own page.
 */
function AtPath({ path }) {
    const router = useRouter(), [gone, setGone] = useState(false);
    useEffect(() => {
        let alive = true;
        const home = orgOfPath(path);
        if (home && !home.path)
            return void router.replace(filesNodeHref(orgRootId(home.org)));
        void folderNodeIdAt(path).then(id => {
            if (!alive)
                return;
            if (id)
                router.replace(filesNodeHref(id));
            else
                setGone(true);
        });
        return () => { alive = false; };
    }, [path]);
    return gone ? h(Notice, { title: l10n('workbench.ui.not-found', 'Not found'), body: l10n('workbench.ui.no-folder-at-path-in-your-drive', 'No folder {path} in your Drive.', { path: pathInHome(path) }) }) : null;
}
async function AtPathPage({ params }) {
    const { path = [] } = await params;
    return h(AtPath, { path: path.join('/') });
}

const Files = pages({
    "/app/files": { page: M0 },
    "/app/files/at/[...path]": { page: AtPathPage },
    "/app/files/[...node]": { page: M2 },
    "/app/files/ref/[kind]/[id]": { page: M3 }
}, { home: "/app/files" });

export default function FileBrowser(props) {
    const workbench = props.workbench ?? {}, latest = useRef(workbench);
    latest.current = workbench;
    // Before the page's first listing, which a child's effect asks: one page has one way to its drives.
    serveAddresses(a => latest.current.locate?.(a) ?? null, workbench.driveWrites ?? null, a => Promise.resolve(latest.current.picture?.(a) ?? null));
    // The organisations whose homes the person may write: where the browser offers a write in an organisation's Drive.
    serveOrgs(workbench.writableOrgs?.() ?? null);
    // A file of a drive the shell reaches opens as the shell opens it (its editor, this tab or a new one by the
    // person's setting), not as the platform's preview of a Drive node.
    const open = useCallback(file => {
        const path = pathOfAddressId(file.id), a = path ? addressOfPath(path) : null;
        if (a)
            latest.current.openPath?.(a);
    }, []);
    // The folder the browser shows, as an address the shell knows: a path of a drive it reaches, a path under an
    // organisation's root, or a plain path of the signed-in person's own Drive. A smart folder and a common listing are no drive's folder.
    const place = useCallback(cwd => {
        const me = platformNow()?.state === 'linked' ? platformNow().account?.id : null;
        const a = addressOfBrowserPath(cwd, me ? `cloud://home/${me}` : null);
        if (a)
            latest.current.atFolder?.(a);
    }, []);
    return h(FolderPlaceContext.Provider, { value: place },
        h(AddressOpenContext.Provider, { value: open }, h(Files, props)));
}
