/**
 * A file placed in a world's model (docs/worlds-and-runs.md § a world's model): the world's environment is its model,
 * a 3D assembly in code (`world.tsx → model`, a `.3d.tsx`). A model file from the library (a SimReady asset's root
 * layer, a GLB, a STEP) is placed there as an `<externalPart>` that names the file by its ref, never a copy, so the
 * file's licence stays with the file. Pure: text in, text out.
 */

/** The files a world's library places in its model: the 3D formats the model reads a linked part as. */
export const WORLD_MODEL_ENDINGS = Object.freeze(['.usd', '.usda', '.usdc', '.usdz', '.glb', '.gltf', '.stl', '.obj', '.ply', '.step', '.stp', '.3d.tsx']);

/** The name a world's model file has when the world names none yet, beside its world.tsx. */
export const WORLD_MODEL_FILE = 'model.3d.tsx';

/** An attribute's value as JSX writes it: a plain string in quotes, anything else as a JS string. */
const attr = v => (/^[^"{}<>\\\n]*$/.test(v) ? `"${v}"` : `{${JSON.stringify(v)}}`);
const round = n => Math.round(n * 1000) / 1000;

/** An id no element of `code` has: the file's stem, made safe, numbered when taken. */
function freeId(code, base) {
    const stem = `part_${String(base).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'file'}`;
    for (let n = 1;; n++) {
        const id = n === 1 ? stem : `${stem}_${n}`;
        if (!code.includes(`id="${id}"`))
            return id;
    }
}

const stemOf = ref => ref.split('/').pop().replace(/\.3d\.tsx$|\.[^.]+$/i, '');
/**
 * The id the `<externalPart>` that places `ref` gets in `code` (withPlacedFile, newWorldModel's code: ''). The model
 * names the part it draws by that id, so a world's link names it as its node.
 */
export const placedPartId = (code, ref) => freeId(String(code ?? ''), stemOf(ref));

/** The `<externalPart>` element that places `ref` at `position` (mm, in the world's frame), indented by `pad`. */
function element(code, { ref, name, position = [0, 0, 0] }, pad) {
    const stem = stemOf(ref);
    const lines = [
        '<externalPart',
        `  id="${placedPartId(code, ref)}"`,
        `  name=${attr(name ?? stem)}`,
        `  path=${attr(ref)}`,
        `  placement={{ position: [${position.map(round).join(', ')}], quaternion: [0, 0, 0, 1], scale: 1 }}`,
        '  operation="new"',
        '/>',
    ];
    return lines.map(l => pad + l).join('\n');
}

/**
 * The model's code with one more file placed in it: the element goes before the last `</assembly>` (else `</part>`)
 * of the file, one level in. → the new code, or null when the code has neither (a model whose root is built some
 * other way: it is edited in the 3D editor).
 */
export function withPlacedFile(code, part) {
    const text = String(code ?? '');
    const assembly = text.lastIndexOf('</assembly>'), close = assembly >= 0 ? assembly : text.lastIndexOf('</part>');
    if (close < 0)
        return null;
    const lineStart = text.lastIndexOf('\n', close - 1) + 1, indent = /^[ \t]*/.exec(text.slice(lineStart))[0];
    // A closing tag on a line of its own takes the element on the lines above it; one after other text, a new line first.
    const own = text.slice(lineStart, close).trim() === '';
    const placed = element(text, part, `${indent}  `);
    return own ? `${text.slice(0, lineStart)}${placed}\n${text.slice(lineStart)}` : `${text.slice(0, close)}\n${placed}\n${indent}${text.slice(close)}`;
}

/** A value as JSX writes it in `{…}`, one entry per line, indented by `pad` after the first line. */
const literal = (v, pad) => JSON.stringify(v, null, 2).replace(/\n/g, `\n${pad}`);
/**
 * A world's model that holds the scene a simulated run of the world steps (`<slot name="scene">`, the scene format of
 * sim.js): what a world made from a design keeps of the design's simulation (world-operations.js `create`).
 */
export function sceneWorldModel(name, scene) {
    return [
        `// ${String(name).replace(/\n/g, ' ')}: the world's model, a 3D assembly in code. Its scene is what a simulated run of the world steps; the world's library places files in it, and the 3D editor edits it as well.`,
        'export default () => (',
        `  <assembly name=${attr(String(name))}>`,
        '    <slot',
        '      name="scene"',
        `      value={${literal(scene, '      ')}}`,
        '    />',
        '  </assembly>',
        ');',
        '',
    ].join('\n');
}

/** A value of a `<unit>` attribute: a string as is, anything else in `{…}`. */
const unitAttr = v => typeof v === 'string' ? attr(v) : `{${JSON.stringify(v)}}`;
/**
 * A design that places units (docs/formats.md § a 3D document's units): `<unit id …>` per unit (designs.js
 * DESIGN_UNIT_FIELDS, `id` the uid) and its description, written as the 3D editor reads them.
 */
export function designOfUnits(name, { description, units = [] }) {
    return [
        `// ${String(name).replace(/\n/g, ' ')}: a design in code: the units it places. Its runs are simulated.`,
        'export default () => (',
        `  <part name=${attr(String(name))}>`,
        ...units.map(u => `    <unit ${Object.entries(u).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${unitAttr(v)}`).join(' ')} />`),
        ...(description ? ['    <slot', '      name="description"', `      value=${attr(String(description))}`, '    />'] : []),
        '  </part>',
        ');',
        '',
    ].join('\n');
}
/** A world's model that places one file: a 3D assembly in code named after the world. */
export function newWorldModel(name, part) {
    const head = [
        `// ${String(name).replace(/\n/g, ' ')}: the world's model, a 3D assembly in code. The world's library places files in it; the 3D editor edits it as well.`,
        'export default () => (',
        `  <assembly name=${attr(String(name))}>`,
        '  </assembly>',
        ');',
        '',
    ].join('\n');
    return withPlacedFile(head, part);
}
