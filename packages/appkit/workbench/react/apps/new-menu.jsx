/**
 * + New: the dock's foot opens the Drive's "+ New" items (old commandagi's `drive` page config, lib/newMenu) in the
 * shell's one menu (`services.newMenu.show`, app.js openMenu): the top items, then each section as a level of its own.
 * This part supplies the items and their icons, does what a pick asks, and goes away when the menu (and any sheet it
 * opened) has closed.
 *
 * What the Drive page does in its own cloud folder, the shell does in the focused pane's folder: a file kind writes its
 * starter there and opens it; a folder kind writes its seeds there. Folder and Mount are left out: a drive has no empty
 * folder (a folder exists by its files) and mounting is the cloud Drive page's. A route item (an agent thread) opens
 * its page as any link does; a resource form (an agent) and a launch open their sheets here.
 */
import { createElement as h, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RouteProvider } from 'next/navigation';
import { CreateArtifactSheet } from '@/components/CreateArtifactSheet';
import { EmbodimentLauncher } from '@/components/launch/EmbodimentLauncher';
import { useFlags } from '@/components/AccountContext';
import { menuConfigFor, visibleConfig } from '@/lib/newMenu';
import { useNewMenuLabels } from '@/lib/useNewMenuLabels';
import { findNewFileDef, pickName, folderNameOf, isFolderKind, titleOf } from '@/lib/newFiles';
import { BaseProviders, usePlatform } from '../pages.jsx';

const bytesOf = async body => new Uint8Array(await new Response(body).arrayBuffer());

/** Writes `def`'s starter in the folder the shell names, then opens it. */
async function create(def, place) {
    const { folder, taken } = await place.where();
    const name = pickName(def, new Set(taken), { folder: folderNameOf(folder) });
    if (isFolderKind(def)) {
        for (const seed of def.seed ?? [])
            await place.write(`${name}/${seed.name}`, await bytesOf(await seed.make(name)));
        return def.openSeed ? place.open(`${name}/${def.openSeed}`, def.preferredApp) : place.open(name, def.preferredApp, { folder: true });
    }
    await place.write(name, await bytesOf(await def.make(titleOf(name, def))));
    return place.open(name, def.preferredApp);
}

function Menu({ workbench }) {
    const place = workbench.services.newMenu, labels = useNewMenuLabels(), flags = useFlags();
    const config = useMemo(() => {
        const drive = menuConfigFor('drive', labels);
        return visibleConfig({ top: drive.top.filter(i => i.dispatch.via !== 'action' || i.dispatch.action.startsWith('make:')), sections: drive.sections.filter(s => s.id !== 'mount') }, flags);
    }, [labels, flags]);
    const [shown, setShown] = useState(true), [formKind, setFormKind] = useState(null), [launchKind, setLaunchKind] = useState(null);
    const icons = useRef(null);
    const all = [...config.top, ...config.sections.flatMap(s => s.items)];
    useEffect(() => { if (!shown && !formKind && !launchKind)
        place.done(); }, [shown, formKind, launchKind]);
    // The icons are React components: drawn once, hidden, then copied into the shell's rows.
    useLayoutEffect(() => {
        const glyphs = [...icons.current.children].map(span => span.firstElementChild);
        const pick = item => () => {
            const d = item.dispatch;
            if (d.via === 'file') {
                const def = findNewFileDef(d.fileId);
                if (def)
                    void create(def, place).catch(e => workbench.services.toast(e, true));
            }
            else if (d.via === 'route')
                workbench.navigate(d.href);
            else if (d.via === 'resourceForm')
                setFormKind(d.kind);
            else if (d.via === 'launch')
                setLaunchKind(d.kind);
            // A website or a robot: the shell's own first-make door (app.js firstMake).
            else if (d.via === 'action' && d.action.startsWith('make:'))
                workbench.navigate(`/app/make?kind=${d.action.slice('make:'.length)}`);
        };
        // A node is in one place only: each level drawn gets its own copy of an icon.
        let n = 0;
        const row = item => { const at = n++; return () => ({ label: item.label, glyph: glyphs[at]?.cloneNode(true), run: pick(item) }); };
        const top = config.top.map(row).map(make => make());
        const sections = config.sections.map(s => { const rows = s.items.map(row); return { label: s.label, items: () => rows.map(make => make()) }; });
        place.show([...top, top.length && sections.length ? { sep: true } : null, ...sections], { onClose: () => setShown(false) });
    }, []);
    return h('div', null,
        h('div', { ref: icons, hidden: true }, all.map((item, i) => h('span', { key: i }, h(item.Icon, {})))),
        formKind ? h(CreateArtifactSheet, { kind: formKind, open: true, onClose: () => setFormKind(null) }) : null,
        launchKind ? h(EmbodimentLauncher, { kind: launchKind, onClose: () => setLaunchKind(null) }) : null);
}

export default function NewMenuPart({ workbench }) {
    const platform = usePlatform();
    const route = useMemo(() => ({ pathname: '/app/files', search: '', params: {}, navigate: (href, how) => workbench.navigate(href, how), back: () => false, refresh: () => { } }), []);
    return h(RouteProvider, { value: route }, h(BaseProviders, { platform }, h(Menu, { workbench })));
}
