/**
 * The blank document each editor starts from: old commandagi's starter builders (web-app-worker src/lib/newFiles.ts
 * `make*`), copied over the same document modules, so a new document is what its editor would have made.
 * react/host.jsx uses it when a pane opens an untitled document (workbench.newTab "editor:<id>"): several editors
 * correctly refuse empty bytes as "not a valid container". The serializers are the editors' own, so formats follow the
 * document packages.
 */
const text = s => new TextEncoder().encode(s);
const bytes = async b => b instanceof Uint8Array ? b : typeof b === 'string' ? text(b) : new Uint8Array(await b.arrayBuffer?.() ?? b);
const BLANKS = {
    // A 3D document is code: its blank is an empty `.3d.tsx` (no entry here), which the 3D app opens as an empty part.
    // A new circuit is one file, its schematic in code (`<name>.sch.tsx`, docs/formats.md); its board is written
    // beside it when one is made.
    async eda(title) {
        const { blankSchematicCode } = await import('../../../applets/eda/src/model/circuit-code.ts');
        return blankSchematicCode(title.replace(/\.sch$/i, ''));
    },
    // Old commandagi's empty notebook (CodeApp.tsx newNotebook, newFiles.ts makeNotebook): nbformat 4.5, no cells.
    notebook: () => JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 }),
    // A document in code needs no blank (a workbook, a page, a deck, a drawing, a nest, a paint document, a photo, a
    // video, a song, a machining or slicing setup): its editor opens an empty file as its empty document, and the
    // first edit writes the file.
    // A graph definition over this folder (packages/domain/world/graphs.js): the graph editor opens an empty or
    // untitled document as this, so a new graph can be saved before its view.
    async graph(title) {
        return JSON.stringify({ name: title, sources: [{ from: 'folder' }] }, null, 2) + '\n';
    },
    // A geo project is its `.geo.tsx` manifest; its folder is the project (newFiles.ts makeGeoProject).
    async geoeconomics(title) {
        const { makeGeoProjectCode } = await import('../../../applets/geoeconomics/src/newProject.ts');
        return makeGeoProjectCode(title);
    }
};
/** The blank document of bundled editor `app`, titled `title`; null when it starts from empty bytes. */
export async function blankDocument(app, title) {
    const make = BLANKS[app];
    return make ? bytes(await make(title)) : null;
}
