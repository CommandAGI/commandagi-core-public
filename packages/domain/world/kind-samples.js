/**
 * What pictures an action that has no file yet (pure; docs/suggestions.md § a picture for every suggestion). A new
 * document, an app's recommended action and an ask for something new make a file that does not exist, so the tile
 * shows a shipped example of the kind the action makes: its picture is drawn by that kind's own preview, as every
 * picture is (previews.js). The tile marks it as an example with its verb's badge.
 *
 * `SAMPLES`: a file ending, or the ref of a view of the shell (`app:devices`), → the address of a file under
 * `cloud://home/user-commandagi/global` (the repository's `global/` and `examples/`, which ship with every build). One sample per kind, and a
 * small one: a tile draws it when it scrolls into view. tests/workbench/kind-samples.test.mjs holds every address to a file
 * that ships and to a row of the preview table.
 */
export const SAMPLES = Object.freeze({
    '.3d.tsx': 'cloud://home/user-commandagi/examples/mechanical/code/Bracket.3d.tsx',
    '.cam.tsx': 'cloud://home/user-commandagi/examples/template-library/cad/bracket-plate.cam.tsx',
    '.slice.tsx': 'cloud://home/user-commandagi/examples/template-library/cad/carrier.slice.tsx',
    '.sch.tsx': 'cloud://home/user-commandagi/examples/change-control/ee/Divider.sch.tsx',
    '.pcb.tsx': 'cloud://home/user-commandagi/examples/design-checks/eda/Divider.pcb.tsx',
    '.sheet.tsx': 'cloud://home/user-commandagi/examples/office/code/Budget.sheet.tsx',
    '.page.tsx': 'cloud://home/user-commandagi/examples/office/code/Notes.page.tsx',
    '.deck.tsx': 'cloud://home/user-commandagi/examples/office/code/Pitch.deck.tsx',
    '.draw.tsx': 'cloud://home/user-commandagi/examples/2d/code/Poster.draw.tsx',
    '.nest.tsx': 'cloud://home/user-commandagi/examples/2d/code/Brackets.nest.tsx',
    '.pdf.tsx': 'cloud://home/user-commandagi/examples/pdf/Packet.pdf.tsx',
    '.paint.tsx': 'cloud://home/user-commandagi/examples/2d/code/Sketch.paint.tsx',
    '.img.tsx': 'cloud://home/user-commandagi/examples/2d/code/Harbour.img.tsx',
    '.vid.tsx': 'cloud://home/user-commandagi/examples/media/code/Trailer.vid.tsx',
    '.mus.tsx': 'cloud://home/user-commandagi/examples/media/code/Invention.mus.tsx',
    '.opgraph.tsx': 'cloud://home/user-commandagi/examples/ontology/code/Mix.opgraph.tsx',
    '.geo.tsx': 'cloud://home/user-commandagi/examples/ontology/Chokepoints.geo.tsx',
    '.rfc.tsx': 'cloud://home/user-commandagi/examples/business/code/Rest rules.rfc.tsx',
    '.company.tsx': 'cloud://home/user-commandagi/examples/business/code/Holdings.company.tsx',
    '.flow.tsx': 'cloud://home/user-commandagi/examples/systems/code/Marks.flow.tsx',
    '.graph.json': 'cloud://home/user-commandagi/examples/template-library/research/claims.graph.json',
    '.md': 'cloud://home/user-commandagi/examples/template-library/cad/bracket-review.md',
    '.txt': 'cloud://home/user-commandagi/examples/eda/intent.txt',
    '': 'cloud://home/user-commandagi/examples/bio/examples/water-96.py',
    'app:devices': 'cloud://home/user-commandagi/global/devices/abb-irb-120/definition.tsx',
    'app:simulator': 'cloud://home/user-commandagi/global/simulations/arm-cell/arm-cell.3d.tsx',
});
/** The sample of a file ending or of a shell view's ref, or null: the tile then draws its poster. */
export const sampleOf = key => SAMPLES[key] ?? null;
/**
 * The file that shows what a suggestion makes, or null: the address it declares (`shows`: an app action's `picture`),
 * else the sample of the kind it starts (`ext`: a new document's ending), else the sample of its ref (a shell view).
 */
export const showsOf = ({ shows, ext, ref } = {}) => (typeof shows === 'string' && shows ? shows : null) ?? (typeof ext === 'string' ? sampleOf(ext) : null) ?? (typeof ref === 'string' ? sampleOf(ref) : null);
