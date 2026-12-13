/**
 * The public asset sources that are not SimReady catalogs (docs/libraries.md § Sand3D): Hugging Face datasets whose
 * files are placeable models, each the base account's anonymous, read-only mount under `assets/` (a public mount,
 * docs/libraries.md § 5) and a folder of global `library.folders`, so every person's Library lists it.
 *
 * A source states one licence for every file in it, read from its dataset card; the Library's tiles under its folder
 * say that licence and whom to credit (`assetSourceOf`). A source whose files carry different licences is read
 * through a connector instead (`CONNECTED_SOURCES` below): each entry of its listing says its own.
 *
 * Each entry: `id` (its folder under `ASSET_SOURCES_FOLDER`), `label` (the source's name, as its publisher writes it), `dataset` (the Hub's `owner/name`), `models` (the folder
 * in the dataset that holds the model files, the folder the Library lists), `licence` (SPDX, the card's), `credit`
 * (whom the licence asks to name), `card` (the dataset card that states both), `observed_at`.
 *
 * Pure: strings only.
 */
export const ASSET_SOURCES_FOLDER = 'assets/sand3d';

const SAND3D_CREDIT = 'Sandflow (sand3d), and the source object its row\'s attribution names';
const sand3d = (name, label, what) => Object.freeze({
    id: name,
    label: `Sand3D ${label}`,
    dataset: `Sandflow/sand3d-${name}`,
    models: 'usda',
    what,
    licence: 'CC-BY-4.0',
    credit: SAND3D_CREDIT,
    card: `https://huggingface.co/datasets/Sandflow/sand3d-${name}`,
    observed_at: '2026-11-06',
});

/**
 * Sandflow's Sand3D collection (huggingface.co/collections/Sandflow/sand3d): 3D objects written as sand3d programs, each
 * with the OpenUSD file the program exports (metres, Z up, materials; an articulated object's joints as UsdPhysics).
 * Every card says: the programs, renders and USD files are CC-BY-4.0; each source object is CC-BY-4.0, Apache-2.0 or
 * CC0, none non-commercial or share-alike. Object counts are the cards' (2026-11-06).
 */
export const ASSET_SOURCES = Object.freeze([
    sand3d('objaverse', 'Objaverse', '66,887 everyday objects rebuilt from Objaverse'),
    sand3d('cad', 'CAD', '24,495 mechanical CAD parts (Zero-To-CAD, CADFS)'),
    sand3d('articraft', 'Articraft', '9,209 articulated objects (Articraft), 33,444 joints'),
    sand3d('simready', 'SimReady', '2,334 objects rebuilt from NVIDIA SimReady, 434 articulated'),
    sand3d('automate', 'AutoMate', '3,169 assemblies and their parts (AutoMate)'),
]);

/** The folder a source is mounted at (a path of the base account's drive). */
export const assetSourceMount = source => `${ASSET_SOURCES_FOLDER}/${source.id}`;
/** The folder the Library lists for a source: its models' folder inside the mount. */
export const assetSourceFolder = source => `${assetSourceMount(source)}/${source.models}`;

const BY_ID = new Map(ASSET_SOURCES.map(s => [s.id, s]));
/** The source whose mount holds `location` (an address or a path inside it), or null. */
export function assetSourceOf(location) {
    const m = String(location ?? '').match(/(?:^|\/)assets\/sand3d\/([^/]+)(?:\/|$)/);
    return (m && BY_ID.get(m[1])) || null;
}

/**
 * THE CONNECTED SOURCES (docs/libraries.md § connectors): public 3D sources with no Hub or git host, each read through a
 * connector that ships (`global/connectors/<file>`), mounted by the base account at `assets/<id>` (a public mount,
 * docs/libraries.md § 5), and pinned in global `library.folders` by the folders in `pins`. Every entry of such a source
 * carries its own licence, author, source and credit (`provenance` of the listing), so nothing here states one licence
 * for all of it. `counts`: what was read on `observed_at`.
 */
export const CONNECTED_SOURCES = Object.freeze([
    Object.freeze({ id: 'polyhaven', label: 'Poly Haven', connector: 'polyhaven.connector.tsx', pins: Object.freeze({ models: 'Poly Haven models', textures: 'Poly Haven textures', hdris: 'Poly Haven HDRIs' }), counts: '521 models, 869 textures, 997 HDRIs; CC0', observed_at: '2026-11-06' }),
    Object.freeze({ id: 'khronos-gltf-sample-assets', label: 'Khronos glTF Sample Assets', connector: 'khronos-gltf-sample-assets.connector.tsx', pins: Object.freeze({ '': 'Khronos glTF Sample Assets' }), counts: '150 models: 86 name CC0, 62 CC BY 4.0, 1 BY-NC, 1 BY-NC-SA, 4 Stanford, 1 each Poser EULA, Adobe Stock, CRYENGINE, SCEA, 3DRT', observed_at: '2026-11-06' }),
    Object.freeze({ id: 'objaverse', label: 'Objaverse', connector: 'objaverse.connector.tsx', pins: Object.freeze({ '': 'Objaverse' }), counts: '160 groups of 5,000 Sketchfab objects; each its own licence (group 000-000: 4,419 CC BY, 292 BY-NC-SA, 156 BY-NC, 108 BY-SA, 25 CC0)', observed_at: '2026-11-06' }),
    Object.freeze({ id: 'smithsonian-3d', label: 'Smithsonian 3D', connector: 'smithsonian-3d.connector.tsx', pins: Object.freeze({ '': 'Smithsonian 3D' }), counts: '1,873 record folders of 1,937 records, 2,486 packages; CC0', observed_at: '2026-11-06' }),
    Object.freeze({ id: 'quaternius', label: 'Quaternius', connector: 'quaternius.connector.tsx', pins: Object.freeze({ '': 'Quaternius' }), counts: '71 packs; the Quaternius Asset License 1.0, by reference only', observed_at: '2026-11-06' }),
]);
/**
 * THE INGESTED SOURCES (docs/libraries.md § ingestion): a source no program may list, so a person downloads its packs
 * and `scripts/drive/ingest.mjs` copies them once into the base account's Drive at `assets/<id>/<pack>/`, public, with
 * one record per pack in `assets/.sources/<id>/manifest.json`. A licence that forbids redistribution is never
 * ingested (licences.js `ingestPlan`): such a source is a connector, by reference. `why`: why it is not a connector.
 */
export const INGESTED_SOURCES = Object.freeze([
    Object.freeze({ id: 'kenney', label: 'Kenney', licence: 'CC0-1.0', author: 'Kenney', credit: 'Kenney (kenney.nl)', home: 'https://kenney.nl', page: 'https://kenney.nl/assets/{pack}', why: 'kenney.nl/robots.txt disallows /assets/, /downloads/ and /files/ for every agent and names ClaudeBot and Claude-User (read 2026-11-06): no program reads its packs; a person downloads them', observed_at: '2026-11-06' }),
]);

/** The address of the connector a connected source is read through. */
export const connectorAddress = source => `cloud://home/user-commandagi/global/connectors/${source.connector}`;
/** The folder a connected source is mounted at (a path of the base account's drive). */
export const connectedMount = source => `assets/${source.id}`;
/** The folders of connected sources the Library pins: [{ path, label }]. */
export const connectedPins = () => CONNECTED_SOURCES.flatMap(s => Object.entries(s.pins).map(([sub, label]) => ({ path: [connectedMount(s), sub].filter(Boolean).join('/'), label })));

/** The name a Library shows for the folder at `location`: a source's label for its pinned folder, else null. */
export function assetSourceLabel(location) {
    const at = String(location ?? '').replace(/\/+$/, '');
    const pin = connectedPins().find(p => at.endsWith(`/${p.path}`));
    if (pin)
        return pin.label;
    const source = assetSourceOf(location);
    return source && at.endsWith(`/${assetSourceFolder(source)}`) ? source.label : null;
}
