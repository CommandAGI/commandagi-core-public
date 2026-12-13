/**
 * A body's photographed maps (`<body material={{ maps }}>`, docs/formats.md § a body's material): the one rule every
 * view that draws a body follows, so the 3D app's viewport (3d-design/src/ui/ui/surfaceMaps.ts, three.js) and the
 * simulation editor's scene view (appkit/workbench/scene.js, its own WebGL) draw the same body the same way.
 *
 *   - the coordinates: each vertex takes the two axes across the one its normal is most nearly along, in millimetres
 *     over the maps' `size` (a face along z takes x and y; along x, y and z; along y, x and z). A box, a wall or a
 *     floor needs no unwrap, and the images keep their real size on every face;
 *   - the slots: `color` is an sRGB image, the others (`normal` in OpenGL's convention, `roughness`, `metalness`,
 *     `ao`) are data. A packed image (Poly Haven's `arm`: occlusion, roughness, metalness in r, g, b) is read by the
 *     channel each slot takes: occlusion r, roughness g, metalness b, as glTF and three.js read them;
 *   - the scalars: a map multiplies the material's own value, and what the material leaves out is 1 under a map (the
 *     map as it is), not its preset's.
 *
 * Pure: arrays in, arrays out.
 */
/** The size one copy of the images covers when the maps state none. @unit mm */
export const DEFAULT_MAP_SIZE = Object.freeze([1000, 1000]);
/** Each map of a material: its field, the slot a renderer puts it in, and whether it is a colour (sRGB) image. */
export const MAP_SLOTS = Object.freeze([
    Object.freeze({ field: 'color', slot: 'map', colour: true }),
    Object.freeze({ field: 'normal', slot: 'normalMap', colour: false }),
    Object.freeze({ field: 'roughness', slot: 'roughnessMap', colour: false }),
    Object.freeze({ field: 'metalness', slot: 'metalnessMap', colour: false }),
    Object.freeze({ field: 'ao', slot: 'aoMap', colour: false }),
    Object.freeze({ field: 'alpha', slot: 'alphaMap', colour: false }),
]);
/** Whether a material has any map to draw. */
export const hasMaps = material => !!material?.maps && MAP_SLOTS.some(s => typeof material.maps[s.field] === 'string');
/**
 * The scalars a material's maps multiply, where the material states none: white under a colour map, 1 under a
 * roughness or a metalness map. → { color?, roughness?, metalness? } (only the ones its maps set).
 */
export function underMaps(material) {
    const maps = material?.maps, out = {};
    if (!maps)
        return out;
    if (typeof maps.color === 'string' && material.color === undefined)
        out.color = '#ffffff';
    if (typeof maps.roughness === 'string' && material.roughness === undefined)
        out.roughness = 1;
    if (typeof maps.metalness === 'string' && material.metalness === undefined)
        out.metalness = 1;
    return out;
}
/**
 * The coordinates a body's maps repeat over, two numbers a vertex: `positions` and `normals` three numbers a vertex
 * (mm), `size` the maps' [u, v] in mm (else {@link DEFAULT_MAP_SIZE}). Written into `out` when given.
 */
export function surfaceUv(positions, normals, size, out) {
    const n = Math.floor(positions.length / 3), [su, sv] = size ?? DEFAULT_MAP_SIZE, uv = out ?? new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
        const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
        const ax = Math.abs(normals[3 * i]), ay = Math.abs(normals[3 * i + 1]), az = Math.abs(normals[3 * i + 2]);
        const along = az >= ax && az >= ay ? 2 : ax >= ay ? 0 : 1;
        const u = along === 2 ? x : along === 0 ? y : x, v = along === 2 ? y : z;
        uv[2 * i] = u / su;
        uv[2 * i + 1] = v / sv;
    }
    return uv;
}
/** A map's size as the material states it, else the default: [u, v] mm. */
export const mapSize = material => (Array.isArray(material?.maps?.size) && material.maps.size.length === 2 && material.maps.size.every(v => v > 0) ? material.maps.size : DEFAULT_MAP_SIZE);
