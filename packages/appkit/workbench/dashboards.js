/**
 * What a dashboard template's parameters offer to choose from (docs/formats.md "dashboards"). A template's questions
 * open in the shell's op panel, made from its declared parameters (domain/world/dashboards.js `paramsSchema`;
 * app.js `startDashboard`); the template itself is picked in the palette ("new dashboard <name>") or in the panel of
 * "new dashboard from a template…".
 */
import { streamFiles } from '../../domain/world/dashboards.js';
import { address, parseAddress, refTo, folderOf } from '../../domain/world/addresses.js';
import { joinPath } from '../../domain/world/drives.js';
import { DESIGN_FILE } from '../../domain/world/catalogs.js';
/**
 * The live streams a repeating pane grows from, as the files the dashboard's folder (`here`, an address) names them: each
 * stream's own file, named by its unit and channel (`devices.js liveStreams` gives them). A stream whose run root nobody
 * names is read from the world's own folder, where a run of that world is kept (docs/worlds-and-runs.md); one that names
 * neither is left out rather than guessed.
 */
export function liveItems(live, here) {
    return live.flatMap(s => {
        try {
            const root = parseAddress(s.root ?? folderOf(s.world)), file = address(root.drive, joinPath(root.path, s.stream, s.file));
            return [{ ref: refTo(here, file), title: `${s.unit} · ${s.channel}`.slice(0, 60) }];
        }
        catch {
            return [];
        }
    });
}
/**
 * The candidates a parameter type offers, from what the shell knows, each as a dashboard names it (a ref from the
 * folder it opens in): files (of a given ending), worlds (their world.tsx, and the folder's designs), devices (their definition.tsx), units
 * (`<world ref>#<uid>`), channels (`<world ref>#<uid>/<channel>`, from `channels`), runs (a run folder anywhere under a
 * runs/ folder), streams (streamFiles).
 */
export function candidates(type, param, { files, worlds, devices, channels = () => [] }) {
    // A design stands where a world does (a pane shows either; domain/world/dashboards.js `invalid` takes either).
    if (type === 'world')
        return Promise.resolve(files()).then(p => [...new Set([...worlds.map(w => w.id), ...p.filter(x => DESIGN_FILE.test(x))])]);
    if (type === 'device')
        return devices;
    if (type === 'unit')
        return worlds.flatMap(w => (w.units ?? []).map(u => `${w.id}#${u.uid}`));
    if (type === 'channel')
        return channels();
    const paths = files();
    if (type === 'run')
        return Promise.resolve(paths).then(p => [...new Set(p.map(x => /^((?:.*\/)?runs\/[^/]+)\/run\.json$/.exec(x)?.[1]).filter(Boolean))]);
    if (type === 'stream')
        return Promise.resolve(paths).then(streamFiles);
    return Promise.resolve(paths).then(p => param.accept?.length ? p.filter(x => param.accept.some(a => x.endsWith(a))) : p);
}
