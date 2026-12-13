/**
 * The index of a folder of SimReady assets (NVIDIA's release and SimReady Central's other publishers) (docs/libraries.md § SimReady assets): one entry for each asset, made
 * from the folder's file paths only (the Hugging Face Hub's recursive tree of `nvidia/simready-assets`, or a walk of a
 * folder on a drive). It is metadata: it names files, it copies none. An asset's licence is in its packaging file,
 * which the library reads when its tile is in view (`licenceOfPackaging`).
 *
 * An asset is a folder that holds `com.nvidia.simready.packaging.json`; its root layer is a USD file directly in its
 * `simready_usd/` (the release names `sm_<asset>_01.usd`), and its picture the 256×256 render in `simready_usd/.thumbs/`.
 *
 *   <asset>/com.nvidia.simready.packaging.json         licence and package id
 *   <asset>/.metadata/LICENSE.txt                      the licence's text
 *   <asset>/simready_usd/sm_<asset>_01.usd             the root layer: payloads/, Textures/ by relative paths
 *   <asset>/simready_usd/.thumbs/256x256/<root>.png    its picture
 *
 * Pure: strings only.
 */
export const SIMREADY_PACKAGING = 'com.nvidia.simready.packaging.json';
/** Who the SimReady licence names (each asset's `.metadata/LICENSE.txt`: copyright NVIDIA Corporation). */
export const SIMREADY_ATTRIBUTION = 'NVIDIA Corporation';

/**
 * SimReady Central's other publishers (huggingface.co/spaces/nvidia/simready-central; the dataset of each line of its
 * GitHub repository's `submissions/<publisher>/<dataset>`, read 2026-11-03): each a public, ungated Hub dataset of
 * assets in the same packaging, credited to its publisher as the Hub names the organization. NVIDIA's own release,
 * `nvidia/simready-assets`, is mounted at `assets/simready` and is not in this list. Each dataset here is the base
 * account's mount at `<SIMREADY_CENTRAL_FOLDER>/<simreadyMountName(dataset)>` (scripts/drive/lib/simready-mount.mjs).
 * An asset's licence is still its own packaging file's: a list entry credits; it never licenses.
 */
export const SIMREADY_CENTRAL_FOLDER = 'assets/simready-central';
export const SIMREADY_CENTRAL = Object.freeze([
    { dataset: 'agibot-assets/simready-assets', publisher: 'AGIBOT' },
    { dataset: 'AGIBOT-Yuanzheng/A3_Ultra_usd', publisher: 'AGIBOT' },
    { dataset: 'ALLSIDES/simready-scanned-objects', publisher: 'ALLSIDES' },
    { dataset: 'Comau/N220-27', publisher: 'Comau' },
    { dataset: 'Comau/S18-17', publisher: 'Comau' },
    { dataset: 'deeproboticslab/simready-assets', publisher: 'DEEP Robotics' },
    { dataset: 'FANUC-CORPORATION/SimReady-Assets', publisher: 'FANUC Corporation' },
    { dataset: 'ForgeCAD/simready-assets', publisher: 'ForgeCAD' },
    { dataset: 'frankarobotics/simready-assets', publisher: 'Franka Robotics' },
    { dataset: 'LGElectronics/simready-assets', publisher: 'LG Electronics' },
    { dataset: 'Menlo/asimov-1-simready-usd', publisher: 'Menlo Research' },
    { dataset: 'nvidia/simready-dsx', publisher: 'NVIDIA Corporation' },
    { dataset: 'onrobot/simready-grippers', publisher: 'OnRobot A/S' },
    { dataset: 'PalatialSim/palatial-nv-asset-library', publisher: 'Palatial Platforms' },
    { dataset: 'Robotiq-Official/simready-assets', publisher: 'Robotiq' },
    { dataset: 'standardbots/simready-core', publisher: 'Standard Bots' },
    { dataset: 'standardbots/simready-spark', publisher: 'Standard Bots' },
    { dataset: 'standardbots/simready-thor', publisher: 'Standard Bots' },
    { dataset: 'TeradyneRobotics/UniversalRobots', publisher: 'Teradyne Robotics' },
    { dataset: 'TraneTechnologies/simready-assets', publisher: 'Trane Technologies' },
    { dataset: 'Vertiv/simready-assets', publisher: 'Vertiv' },
]);

/** The folder a SimReady Central dataset is mounted at, under SIMREADY_CENTRAL_FOLDER: `owner--name`, lower case. */
export function simreadyMountName(dataset) {
    return String(dataset).toLowerCase().replace('/', '--');
}

const PUBLISHER_BY_MOUNT = new Map(SIMREADY_CENTRAL.map(d => [simreadyMountName(d.dataset), d.publisher]));

/**
 * Whom an asset's tile credits (its licence asks for credit): the publisher of the SimReady Central dataset whose mount
 * holds `location` (an address or a path inside it), else NVIDIA Corporation, whose release every other SimReady
 * folder is.
 */
export function simreadyAttribution(location) {
    const m = String(location ?? '').match(/(?:^|\/)assets\/simready-central\/([^/]+)/);
    return (m && PUBLISHER_BY_MOUNT.get(m[1])) || SIMREADY_ATTRIBUTION;
}

const ROOT_LAYER = /^simready_usd\/[^/]+\.(usd|usda|usdc|usdz)$/i;
const PICTURE = /^simready_usd\/\.thumbs\/(?:256x256\/[^/]+\.usd[acz]?\.png|[^/]+_thumbnail\.png)$/i;

/**
 * Whether the index needs the file at `path` (relative to anything): a packaging file, a root layer or a picture. A
 * reader of a large tree keeps only these, so an index of 100,000 files holds a few per asset.
 */
export function simreadyKeeps(path) {
    const p = String(path ?? '');
    return p === SIMREADY_PACKAGING || p.endsWith(`/${SIMREADY_PACKAGING}`) || /(^|\/)simready_usd\/[^/]+\.(usd|usda|usdc|usdz)$/i.test(p)
        || /(^|\/)simready_usd\/\.thumbs\/(?:256x256\/[^/]+\.usd[acz]?\.png|[^/]+_thumbnail\.png)$/i.test(p);
}

/**
 * The SimReady assets under the folder `root` (a path; '' for the top), from the paths of the files under it
 * (`files`: strings or { path }). → { kind: 'simready', assets: [{ name, folder, root, picture, packaging }],
 * unplaceable: [names] } with every path the files' own (so a drive reads it as listed), or null when no folder there
 * holds a packaging file. An asset with no root layer has nothing to place: it is named in `unplaceable`.
 */
export function simreadyIndex(files, root = '') {
    const base = String(root ?? '').replace(/^\/+|\/+$/g, ''), prefix = base ? `${base}/` : '';
    const byFolder = new Map(); // asset folder → the paths in it, relative to the folder
    const paths = [];
    for (const f of files ?? []) {
        const p = typeof f === 'string' ? f : f?.path;
        if (typeof p !== 'string' || (base && p !== base && !p.startsWith(prefix)))
            continue;
        paths.push(p);
        if (p === `${prefix}${SIMREADY_PACKAGING}` || p.endsWith(`/${SIMREADY_PACKAGING}`))
            byFolder.set(p.slice(0, -SIMREADY_PACKAGING.length).replace(/\/$/, ''), []);
    }
    if (!byFolder.size)
        return null;
    for (const p of paths) {
        // The deepest asset folder that holds the file (an asset's own folders hold no packaging file).
        let folder = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
        while (folder && !byFolder.has(folder))
            folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/')));
        if (byFolder.has(folder))
            byFolder.get(folder).push(folder ? p.slice(folder.length + 1) : p);
    }
    const assets = [], unplaceable = [];
    for (const [folder, inside] of byFolder) {
        const name = folder.split('/').pop() || base.split('/').pop() || '';
        const at = rel => (folder ? `${folder}/${rel}` : rel);
        // The release's root is `sm_<asset>_NN.usd`; another layer directly in simready_usd/ is a root only when it is the one.
        const layers = inside.filter(r => ROOT_LAYER.test(r)).sort((a, b) => Number(!/\/sm_/i.test(a)) - Number(!/\/sm_/i.test(b)) || (a < b ? -1 : a > b ? 1 : 0));
        if (!layers.length) {
            unplaceable.push(name);
            continue;
        }
        const layer = layers[0], file = layer.split('/').pop(), stem = file.replace(/\.[^.]+$/, '');
        const pictures = inside.filter(r => PICTURE.test(r));
        const picture = pictures.find(r => r === `simready_usd/.thumbs/256x256/${file}.png`) ?? pictures.find(r => r === `simready_usd/.thumbs/${stem}_thumbnail.png`) ?? null;
        assets.push({ name, folder, root: at(layer), picture: picture ? at(picture) : null, packaging: at(SIMREADY_PACKAGING) });
    }
    assets.sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0));
    return { kind: 'simready', assets, unplaceable: unplaceable.sort() };
}

/** The licence an asset's packaging file states (its SPDX id, `CC-BY-4.0`), or null when it states none or does not read. */
export function licenceOfPackaging(text) {
    try {
        const doc = JSON.parse(typeof text === 'string' ? text : new TextDecoder().decode(text));
        return typeof doc?.license === 'string' && doc.license.trim() ? doc.license.trim() : null;
    }
    catch {
        return null;
    }
}
