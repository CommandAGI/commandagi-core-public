/** Small triangle/line geometry layer. Millimetres, right-handed Z up internally. */
/** Flat per-face normals unless `given` supplies one normal per vertex (e.g. smoothed CAD from a GLB). */
export function mesh(positions, color = [.55, .62, .67], given) {
    if (positions.length % 9 || positions.length > 9000000 || !positions.every(Number.isFinite))
        throw Error('invalid or oversized triangle geometry');
    if (given?.length === positions.length && given.every(Number.isFinite))
        return { positions, normals: given, color };
    const normals = [];
    for (let i = 0; i < positions.length; i += 9) {
        const a = positions.slice(i, i + 3), b = positions.slice(i + 3, i + 6), c = positions.slice(i + 6, i + 9);
        const u = b.map((x, j) => x - a[j]), v = c.map((x, j) => x - a[j]);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const len = Math.hypot(...n) || 1;
        for (let j = 0; j < 3; j++)
            normals.push(...n.map(x => x / len));
    }
    return { positions, normals, color };
}
export function box(size, center = [0, 0, 0], color) {
    const v = [];
    for (const z of [-1, 1])
        for (const y of [-1, 1])
            for (const x of [-1, 1])
                v.push([x, y, z].map((a, i) => center[i] + a * size[i] / 2));
    const faces = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
    return mesh(faces.flatMap(([a, b, c, d]) => [...v[a], ...v[b], ...v[c], ...v[a], ...v[c], ...v[d]]), color);
}
export function cylinder(radius, height, center = [0, 0, 0], sides = 16, color) {
    const p = [];
    for (let i = 0; i < sides; i++) {
        const a = i * 2 * Math.PI / sides, b = (i + 1) * 2 * Math.PI / sides;
        const at = (t, z) => [center[0] + radius * Math.cos(t), center[1] + radius * Math.sin(t), center[2] + z];
        const a0 = at(a, -height / 2), b0 = at(b, -height / 2), a1 = at(a, height / 2), b1 = at(b, height / 2);
        p.push(...a0, ...b0, ...b1, ...a0, ...b1, ...a1, ...[center[0], center[1], center[2] - height / 2], ...b0, ...a0, ...[center[0], center[1], center[2] + height / 2], ...a1, ...b1);
    }
    return mesh(p, color);
}
export function bounds(m) { const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < m.positions.length; i++) {
    const j = i % 3;
    min[j] = Math.min(min[j], m.positions[i]);
    max[j] = Math.max(max[j], m.positions[i]);
} if (!m.positions.length)
    return { min: [0, 0, 0], max: [0, 0, 0] }; return { min, max }; }
/** Place a mesh: its own `tilt` about its x (front up, degrees) first, then its heading about z (radians), then where it stands. */
export function transform(m, position = [0, 0, 0], rotation = 0, tilt_deg = 0) { const c = Math.cos(rotation), s = Math.sin(rotation), tc = Math.cos(tilt_deg * Math.PI / 180), ts = Math.sin(tilt_deg * Math.PI / 180), p = [], n = []; for (let i = 0; i < m.positions.length; i += 3) {
    const [x, y, z] = m.positions.slice(i, i + 3), [a, b, d] = m.normals.slice(i, i + 3), y1 = y * tc + z * ts, z1 = -y * ts + z * tc, b1 = b * tc + d * ts, d1 = -b * ts + d * tc;
    p.push(position[0] + x * c - y1 * s, position[1] + x * s + y1 * c, position[2] + z1);
    n.push(a * c - b1 * s, a * s + b1 * c, d1);
} return { ...m, ...mesh(p, m.color, n) }; }
export function parseSTL(buffer) {
    const b = buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const view = new DataView(b);
    let p = [];
    if (b.byteLength >= 84 && 84 + view.getUint32(80, true) * 50 === b.byteLength) {
        const n = view.getUint32(80, true);
        if (n > 1000000)
            throw Error('STL too large');
        for (let i = 0; i < n; i++)
            for (let j = 0; j < 9; j++)
                p.push(view.getFloat32(84 + i * 50 + 12 + j * 4, true));
    }
    else {
        const text = new TextDecoder().decode(b);
        p = [...text.matchAll(/vertex\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/g)].flatMap(m => m.slice(1).map(Number));
    }
    if (!p.length)
        throw Error('invalid STL');
    return mesh(p);
}
export function parseOBJ(text) {
    const vertices = [], p = [];
    for (const line of text.split(/\r?\n/)) {
        const [tag, ...args] = line.trim().split(/\s+/);
        if (tag === 'v') {
            const v = args.slice(0, 3).map(Number);
            if (v.length !== 3 || !v.every(Number.isFinite))
                throw Error('invalid OBJ vertex');
            vertices.push(v);
        }
        if (tag === 'f') {
            const face = args.map(t => { const n = Number(t.split('/')[0]); const i = n < 0 ? vertices.length + n : n - 1; if (!Number.isInteger(n) || !vertices[i])
                throw Error('invalid OBJ index'); return vertices[i]; });
            if (face.length < 3)
                throw Error('invalid OBJ face');
            for (let i = 1; i < face.length - 1; i++)
                p.push(...face[0], ...face[i], ...face[i + 1]);
        }
    }
    if (!p.length)
        throw Error('OBJ has no faces');
    return mesh(p);
}
/** In memory, mesh colours are sRGB (as authored and as the renderer expects); glTF stores baseColorFactor linear. */
export const srgbToLinear = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
export const linearToSrgb = c => c <= .0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - .055;
export function encodeGLB(meshes) {
    const doc = { asset: { version: '2.0', generator: 'commandagi', extras: { sourceUnits: 'mm', sourceUp: 'Z', purpose: 'layout proxy; not manufacturer CAD' } }, scene: 0, scenes: [{ nodes: [] }], nodes: [], meshes: [], materials: [], buffers: [{ byteLength: 0 }], bufferViews: [], accessors: [] };
    const parts = [];
    let offset = 0;
    const shared = new Map();
    for (const [i, m] of meshes.entries()) {
        const b = bounds(m), center = b.min.map((v, j) => (v + b.max[j]) / 2);
        const p = [], n = [];
        const round = x => Math.round(x * 1e9) / 1e9;
        for (let j = 0; j < m.positions.length; j += 3) {
            p.push(round((m.positions[j] - center[0]) / 1000), round((m.positions[j + 2] - center[2]) / 1000), round(-(m.positions[j + 1] - center[1]) / 1000));
            n.push(round(m.normals[j]), round(m.normals[j + 2]), round(-m.normals[j + 1]));
        }
        const color = m.color ?? [.5, .6, .7];
        const signature = JSON.stringify([p, n, color]);
        let meshId = shared.get(signature);
        if (meshId === undefined) {
            meshId = doc.meshes.length;
            shared.set(signature, meshId);
            const accessor = doc.accessors.length;
            for (const data of [p, n]) {
                const a = new Float32Array(data);
                parts.push(new Uint8Array(a.buffer));
                doc.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: a.byteLength, target: 34962 });
                offset += a.byteLength;
                const bb = bounds({ positions: data });
                doc.accessors.push({ bufferView: doc.bufferViews.length - 1, componentType: 5126, count: data.length / 3, type: 'VEC3', min: bb.min, max: bb.max });
            }
            const material = doc.materials.length;
            doc.materials.push({ pbrMetallicRoughness: { baseColorFactor: [...color.map(srgbToLinear), 1], metallicFactor: .15, roughnessFactor: .65 }, doubleSided: true });
            doc.meshes.push({ primitives: [{ attributes: { POSITION: accessor, NORMAL: accessor + 1 }, material }] });
        }
        doc.nodes.push({ name: m.name ?? `part-${i}`, mesh: meshId, translation: [center[0] / 1000, center[2] / 1000, -center[1] / 1000] });
        doc.scenes[0].nodes.push(i);
    }
    doc.buffers[0].byteLength = offset;
    let json = new TextEncoder().encode(JSON.stringify(doc));
    const padding = (4 - json.length % 4) % 4;
    const padded = new Uint8Array(json.length + padding);
    padded.fill(32);
    padded.set(json);
    json = padded;
    const out = new Uint8Array(12 + 8 + json.length + 8 + offset);
    const v = new DataView(out.buffer);
    v.setUint32(0, 0x46546c67, true);
    v.setUint32(4, 2, true);
    v.setUint32(8, out.length, true);
    v.setUint32(12, json.length, true);
    v.setUint32(16, 0x4e4f534a, true);
    out.set(json, 20);
    let at = 20 + json.length;
    v.setUint32(at, offset, true);
    v.setUint32(at + 4, 0x004e4942, true);
    at += 8;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}
/** The node names a definition's links may name: each mesh's node, and a skinned mesh's joints (bones draw nothing). */
export const modelNodeNames = meshes => new Set(meshes.flatMap(m => [m.name, ...(m.skin?.joints ?? [])]));
/**
 * A GLB's triangle meshes (millimetres, Z up), each with its node's `name`, its colour and material. A skinned mesh
 * (a glTF skin: JOINTS_0 and WEIGHTS_0) is read at its bind pose and also carries `skin`: `joints` (the skin's joint
 * node names), and per drawn vertex its four `index`es into them and their `weight`s, its `colors` (COLOR_0 times the
 * material's colour, sRGB) and `base` (COLOR_0 alone): how a view poses it (sim-mesh.js skinned). `scenes: 'all'`
 * reads every scene of the file, each mesh with its scene's `scene` name; else the file's own scene.
 */
export function parseGLB(buffer, { scenes = null, allowAnimations = false, includeCharacterData = false } = {}) {
    const v = new DataView(buffer);
    if (v.byteLength < 20 || v.getUint32(0, true) !== 0x46546c67 || v.getUint32(4, true) !== 2 || v.getUint32(8, true) !== v.byteLength)
        throw Error('invalid GLB 2');
    let doc, bin;
    for (let p = 12; p < v.byteLength;) {
        const len = v.getUint32(p, true), type = v.getUint32(p + 4, true);
        if (p + 8 + len > v.byteLength)
            throw Error('invalid GLB chunk');
        const b = buffer.slice(p + 8, p + 8 + len);
        if (type === 0x4e4f534a)
            doc = JSON.parse(new TextDecoder().decode(b));
        if (type === 0x004e4942)
            bin = b;
        p += 8 + len;
    }
    const unsupportedMeshExt = (doc?.extensionsRequired ?? []).filter(ext => ext === 'KHR_draco_mesh_compression' || ext === 'EXT_meshopt_compression' || ext === 'KHR_mesh_quantization' || (!includeCharacterData && !allowAnimations && !ext.startsWith('KHR_materials_') && ext !== 'VRMC_vrm' && ext !== 'VRM'));
    if (!doc || !bin || unsupportedMeshExt.length || (!allowAnimations && !includeCharacterData && doc.animations?.length))
        throw Error('GLB requires unsupported compression or animation');
    const read = (id) => { const a = doc.accessors[id], view = doc.bufferViews[a.bufferView]; if (a.sparse)
        throw Error('sparse accessor unsupported'); const sizes = { 5121: 1, 5123: 2, 5125: 4, 5126: 4 }, methods = { 5121: 'getUint8', 5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32' }, unit = a.normalized ? { 5121: 255, 5123: 65535 }[a.componentType] ?? 1 : 1; const components = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type], size = sizes[a.componentType]; if (!components || !size)
        throw Error('unsupported GLB accessor'); const data = new DataView(bin), out = []; for (let i = 0; i < a.count; i++)
        for (let k = 0; k < components; k++)
            out.push(data[methods[a.componentType]]((view.byteOffset ?? 0) + (a.byteOffset ?? 0) + i * (view.byteStride ?? size * components) + k * size, true) / unit); return out; };
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const mul = (a, b) => { const o = Array(16).fill(0); for (let c = 0; c < 4; c++)
        for (let r = 0; r < 4; r++)
            for (let k = 0; k < 4; k++)
                o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
    const nodeMatrix = n => { if (n.matrix)
        return n.matrix; const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], s = n.scale ?? [1, 1, 1], t = n.translation ?? [0, 0, 0]; return [(1 - 2 * y * y - 2 * z * z) * s[0], (2 * x * y + 2 * w * z) * s[0], (2 * x * z - 2 * w * y) * s[0], 0, (2 * x * y - 2 * w * z) * s[1], (1 - 2 * x * x - 2 * z * z) * s[1], (2 * y * z + 2 * w * x) * s[1], 0, (2 * x * z + 2 * w * y) * s[2], (2 * y * z - 2 * w * x) * s[2], (1 - 2 * x * x - 2 * y * y) * s[2], 0, ...t, 1]; };
    const result = [], active = new Set();
    const nodeWorldPos = new Map();
    const texImageIndex = (texRef) => {
        if (texRef === undefined || texRef === null) return undefined;
        const idx = typeof texRef === 'number' ? texRef : texRef.index;
        if (typeof idx !== 'number') return undefined;
        const src = doc.textures?.[idx]?.source;
        return typeof src === 'number' ? src : undefined;
    };
    function collectWorldPositions(id, parent = identity, seen = new Set()) {
        if (seen.has(id) || !doc.nodes?.[id]) return;
        seen.add(id);
        const node = doc.nodes[id];
        const m = mul(parent, nodeMatrix(node));
        // Convert glTF Y-up metres → CommandAGI Z-up millimetres.
        nodeWorldPos.set(id, [m[12] * 1000, -m[14] * 1000, m[13] * 1000]);
        for (const child of node.children ?? []) collectWorldPositions(child, m, seen);
        seen.delete(id);
    }
    for (const sc of (scenes === 'all' ? doc.scenes ?? [] : [doc.scenes?.[doc.scene ?? 0]].filter(Boolean)))
        for (const id of sc.nodes ?? []) collectWorldPositions(id, identity);
    function visit(id, parent = identity, scene = null) { if (active.has(id))
        throw Error('cyclic GLB scene'); active.add(id); const node = doc.nodes[id], skin = node.skin !== undefined ? doc.skins?.[node.skin] : null;
        // A skinned mesh's vertices are where its bind pose has them: glTF ignores its node's own transform.
        const m = skin ? identity : mul(parent, nodeMatrix(node)); if (node.mesh !== undefined) {
        const meshObj = doc.meshes[node.mesh];
        const targetNames = Array.isArray(meshObj?.extras?.targetNames) ? meshObj.extras.targetNames : null;
        for (const prim of meshObj.primitives) {
            if ((prim.mode ?? 4) !== 4)
                throw Error('GLB primitive is not triangles');
            const positions = read(prim.attributes.POSITION), indices = prim.indices === undefined ? Array.from({ length: positions.length / 3 }, (_, i) => i) : read(prim.indices);
            const normals = prim.attributes.NORMAL === undefined ? null : read(prim.attributes.NORMAL);
            const uvsRaw = prim.attributes.TEXCOORD_0 === undefined ? null : read(prim.attributes.TEXCOORD_0);
            const p = [], nn = normals ? [] : undefined, uvs = uvsRaw ? new Float32Array(indices.length * 2) : undefined;
            for (let ki = 0; ki < indices.length; ki++) {
                const index = indices[ki];
                const [x, y, z] = positions.slice(index * 3, index * 3 + 3);
                const q = [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
                p.push(q[0] * 1000, -q[2] * 1000, q[1] * 1000);
                if (normals) {
                    // Rigid/uniform-scale node transforms only (what CAD exporters emit), so the linear part rotates normals.
                    const [a, b, d] = normals.slice(index * 3, index * 3 + 3), r = [m[0] * a + m[4] * b + m[8] * d, m[1] * a + m[5] * b + m[9] * d, m[2] * a + m[6] * b + m[10] * d], len = Math.hypot(...r) || 1;
                    nn.push(r[0] / len, -r[2] / len, r[1] / len);
                }
                if (uvs) {
                    uvs[ki * 2] = uvsRaw[index * 2];
                    uvs[ki * 2 + 1] = uvsRaw[index * 2 + 1];
                }
            }
            const mat = doc.materials?.[prim.material], pbr = mat?.pbrMetallicRoughness ?? {};
            // Material pass-through for renderers: when the factors are absent, glTF's defaults are metallic 1 / roughness 1.
            const metalness = pbr.metallicFactor ?? 1;
            const alpha = pbr.baseColorFactor?.[3];
            const ef = mat?.emissiveFactor;
            const hasEmissive = Array.isArray(ef) && ef.some(v => v > 0.001);
            const emissiveHex = hasEmissive ? '#' + ef.slice(0, 3).map(v => Math.round(Math.max(0, Math.min(1, linearToSrgb(v))) * 255).toString(16).padStart(2, '0')).join('') : undefined;
            const extras = mat?.extras && typeof mat.extras === 'object' ? mat.extras : null;
            const emissiveIntensity = hasEmissive ? (mat?.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? extras?.emissiveIntensity ?? 1) : undefined;
            const pbrMaps = mat ? {
                ...(texImageIndex(pbr.baseColorTexture) !== undefined ? { baseColor: texImageIndex(pbr.baseColorTexture) } : {}),
                ...(texImageIndex(mat.normalTexture) !== undefined ? { normal: texImageIndex(mat.normalTexture), normalScale: mat.normalTexture?.scale ?? 1 } : {}),
                ...(texImageIndex(pbr.metallicRoughnessTexture) !== undefined ? { metallicRoughness: texImageIndex(pbr.metallicRoughnessTexture) } : {}),
                ...(texImageIndex(mat.occlusionTexture) !== undefined ? { occlusion: texImageIndex(mat.occlusionTexture), occlusionStrength: mat.occlusionTexture?.strength ?? 1 } : {}),
                ...(texImageIndex(mat.emissiveTexture) !== undefined ? { emissive: texImageIndex(mat.emissiveTexture) } : {}),
                ...(extras?.charbaby?.aux_texture_indices ? {
                    aux: Object.fromEntries(Object.entries(extras.charbaby.aux_texture_indices)
                        .map(([k, texId]) => [k, texImageIndex(texId)])
                        .filter(([, imgId]) => imgId !== undefined)),
                } : {}),
            } : null;
            const hasPbrMaps = pbrMaps && Object.keys(pbrMaps).length > 0;
            const material = mat ? {
                ...(typeof mat.name === 'string' ? { name: mat.name } : {}),
                metallic: metalness,
                metalness,
                roughness: pbr.roughnessFactor ?? 1,
                ...(typeof alpha === 'number' && alpha < 0.99 ? { opacity: alpha } : {}),
                ...(mat.alphaMode ? { alphaMode: mat.alphaMode } : {}),
                ...(typeof mat.alphaCutoff === 'number' ? { alphaCutoff: mat.alphaCutoff } : {}),
                ...(mat.doubleSided ? { doubleSided: true } : {}),
                ...(emissiveHex ? { emissive: emissiveHex, emissiveIntensity } : {}),
                ...(typeof extras?.clearcoat === 'number' ? { clearcoat: extras.clearcoat } : {}),
                ...(typeof extras?.clearcoatRoughness === 'number' ? { clearcoatRoughness: extras.clearcoatRoughness } : {}),
                ...(typeof extras?.transmission === 'number' ? { transmission: extras.transmission } : {}),
                ...(extras?.charbaby && typeof extras.charbaby === 'object' ? { charbaby: extras.charbaby } : {}),
                ...(hasPbrMaps ? { pbrMaps } : {}),
            } : undefined;
            const color = pbr.baseColorFactor?.slice(0, 3).map(linearToSrgb);
            let skinned = {};
            if (skin && prim.attributes.JOINTS_0 !== undefined && prim.attributes.WEIGHTS_0 !== undefined) {
                // glTF's vertex colour is linear and multiplies the material's; a view draws sRGB.
                const J = read(prim.attributes.JOINTS_0), W = read(prim.attributes.WEIGHTS_0), C = prim.attributes.COLOR_0 === undefined ? null : read(prim.attributes.COLOR_0);
                const cw = C ? doc.accessors[prim.attributes.COLOR_0].type === 'VEC4' ? 4 : 3 : 0, f = pbr.baseColorFactor ?? [1, 1, 1, 1];
                // Support >255-bone rigs (MetaHuman, Rigify, CC5) with Uint16Array while preserving Uint8Array for <=255-bone rigs.
                const IndexArray = skin.joints.length > 255 ? Uint16Array : Uint8Array;
                const index = new IndexArray(indices.length * 4), weight = new Float32Array(indices.length * 4), base = new Float32Array(indices.length * 3), colors = new Float32Array(indices.length * 3);
                indices.forEach((i, k) => {
                    for (let c = 0; c < 4; c++) {
                        index[k * 4 + c] = J[i * 4 + c];
                        weight[k * 4 + c] = W[i * 4 + c];
                    }
                    for (let c = 0; c < 3; c++) {
                        const lin = C ? C[i * cw + c] : 1;
                        base[k * 3 + c] = linearToSrgb(lin);
                        colors[k * 3 + c] = linearToSrgb(lin * f[c]);
                    }
                });
                const jointWorldPositions = new Float32Array(skin.joints.length * 3);
                for (let ji = 0; ji < skin.joints.length; ji++) {
                    const jp = nodeWorldPos.get(skin.joints[ji]);
                    if (jp) {
                        jointWorldPositions[ji * 3] = jp[0];
                        jointWorldPositions[ji * 3 + 1] = jp[1];
                        jointWorldPositions[ji * 3 + 2] = jp[2];
                    }
                }
                skinned = { colors, skin: { joints: skin.joints.map(j => doc.nodes[j]?.name ?? `joint_${j}`), jointWorldPositions, index, weight, base } };
            }
            let morphTargets;
            if ((includeCharacterData || skin) && Array.isArray(prim.targets) && prim.targets.length > 0) {
                morphTargets = [];
                for (let ti = 0; ti < prim.targets.length; ti++) {
                    const tPosAcc = prim.targets[ti]?.POSITION;
                    if (tPosAcc === undefined) continue;
                    const rawDelta = read(tPosAcc);
                    // Store sparse non-zero deltas (vertex indices + mm Z-up dx/dy/dz) so 52+ ARKit targets stay fast & compact.
                    const idxList = [], deltaList = [];
                    for (let ki = 0; ki < indices.length; ki++) {
                        const vi = indices[ki];
                        const dx = rawDelta[vi * 3] * 1000;
                        const dy = -rawDelta[vi * 3 + 2] * 1000;
                        const dz = rawDelta[vi * 3 + 1] * 1000;
                        if (Math.abs(dx) > 1e-4 || Math.abs(dy) > 1e-4 || Math.abs(dz) > 1e-4) {
                            idxList.push(ki);
                            deltaList.push(dx, dy, dz);
                        }
                    }
                    morphTargets.push({
                        name: targetNames?.[ti] ?? `target_${ti}`,
                        idx: new Uint32Array(idxList),
                        d: new Float32Array(deltaList),
                    });
                }
            }
            result.push({
                ...mesh(p, color, nn),
                name: node.name ?? meshObj.name ?? `mesh_${node.mesh}`,
                ...(uvs ? { uvs } : {}),
                ...(material ? { material } : {}),
                ...(scene !== null ? { scene } : {}),
                ...(morphTargets?.length ? { morphTargets } : {}),
                ...skinned,
            });
        } } for (const child of node.children ?? [])
        visit(child, m, scene); active.delete(id); }
    const all = scenes === 'all';
    for (const [k, sc] of (all ? doc.scenes : [doc.scenes[doc.scene ?? 0]]).entries())
        for (const id of sc.nodes)
            visit(id, identity, all ? sc.name ?? String(k) : null);
    if (!result.length)
        throw Error('GLB contains no triangle meshes');
    // A person's model (extras.makehuman, scripts/workbench/cad/human_avatar.mjs): every body and everything it may
    // wear, which a view fits to the look (sim-mesh.js skinnedLook). Read with every scene, and kept on each mesh.
    if (all && doc.extras?.makehuman) {
        result[0].person = personModel(doc, bin);
    }
    // Universal character metadata (images, VRM humanoid extension, generator, charbaby/CC5/MetaHuman/MHR extras).
    const hasRigOrCharExt = includeCharacterData || result.some(r => r.skin || r.material?.charbaby) || doc.extensions?.VRMC_vrm || doc.extensions?.VRM || doc.extras?.charbaby;
    if (hasRigOrCharExt) {
        const images = (doc.images ?? []).map(im => {
            const bv = doc.bufferViews?.[im.bufferView];
            if (!bv) return null;
            return { mimeType: im.mimeType ?? 'image/png', bytes: new Uint8Array(bin.slice(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength)) };
        });
        const vrm1 = doc.extensions?.VRMC_vrm ?? null;
        const vrm0 = doc.extensions?.VRM ?? null;
        const vrmHumanBones = {};
        if (vrm1?.humanoid?.humanBones) {
            for (const [boneName, spec] of Object.entries(vrm1.humanoid.humanBones)) {
                const nodeName = doc.nodes?.[spec?.node]?.name;
                if (nodeName) vrmHumanBones[boneName] = nodeName;
            }
        } else if (Array.isArray(vrm0?.humanoid?.humanBones)) {
            for (const spec of vrm0.humanoid.humanBones) {
                const nodeName = doc.nodes?.[spec?.node]?.name;
                if (spec?.bone && nodeName) vrmHumanBones[spec.bone] = nodeName;
            }
        }
        result[0].characterMeta = {
            generator: doc.asset?.generator ?? null,
            extras: doc.extras ?? null,
            vrmVersion: vrm1 ? '1.0' : vrm0 ? '0.x' : null,
            vrmHumanBones: Object.keys(vrmHumanBones).length ? vrmHumanBones : null,
            images,
        };
    }
    return result;
}
/** An accessor as a typed array, a normalized one as fractions (signed or unsigned). */
function typedAccessor(doc, bin, id) {
    const a = doc.accessors[id], view = doc.bufferViews[a.bufferView], n = a.count * { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const Kind = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
    if (!Kind || a.sparse || view.byteStride)
        throw Error('unsupported GLB accessor');
    const raw = new Kind(bin.slice((view.byteOffset ?? 0) + (a.byteOffset ?? 0), (view.byteOffset ?? 0) + (a.byteOffset ?? 0) + n * Kind.BYTES_PER_ELEMENT));
    if (!a.normalized)
        return raw;
    const unit = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType], out = new Float32Array(n);
    for (let i = 0; i < n; i++)
        out[i] = Math.max(-1, raw[i] / unit);
    return out;
}
/**
 * A person's model: the base vertices it keeps (`used`) and their segments (`joints`, four per vertex, and `weights`);
 * each body's average (`base`, mm), its components (mm per unit) and its corners' places along them (`corners`, k per
 * corner); and each item it may wear: per vertex three refs (used vertices), their weights, its offset (mm) and its
 * colour (sRGB), its triangles, and what its extras say (scale, mean, hides, outfit, footwear). `segments`: the skin's
 * joint names, which `joints` index.
 */
function personModel(doc, bin) {
    const mh = doc.extras.makehuman, T = id => typedAccessor(doc, bin, id);
    const bodies = Object.fromEntries(Object.entries(mh.bodies).map(([name, b]) => {
        const components = b.components.map(c => { const v = T(c.accessor); for (let i = 0; i < v.length; i++)
            v[i] *= c.scale_mm; return v; });
        return [name, { base: T(b.base), corners: T(b.corners), races: b.races === undefined ? null : T(b.races), k: components.length, components }];
    }));
    const items = mh.items.map(({ refs, ref_weights, ref_weight_step, offsets, offset_mm, colors, indices, uvs, ...rest }) => {
        const off = Float32Array.from(T(offsets), x => x * offset_mm);
        return { ...rest, refs: T(refs), refWeights: Float32Array.from(T(ref_weights), x => x * ref_weight_step), offsets: off, colors: T(colors), indices: T(indices), ...(uvs !== undefined ? { uvs: T(uvs) } : {}) };
    });
    // The face's units: each a move (mm) of some used vertices.
    const faces = (mh.faces ?? []).map(f => ({ name: f.name, vertices: T(f.vertices), moves: Float32Array.from(T(f.moves), x => x * f.move_mm) }));
    // Embedded glTF PBR textures referenced by extras.makehuman.pbr (skin, woven fabric, hair, leather).
    const pbr = mh.pbr ? {
        sets: mh.pbr,
        images: (doc.images ?? []).map(im => {
            const bv = doc.bufferViews?.[im.bufferView];
            if (!bv) return null;
            return { mimeType: im.mimeType ?? 'image/png', bytes: new Uint8Array(bin.slice(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength)) };
        }),
    } : null;
    return { used: T(mh.used), joints: T(mh.joints), weights: T(mh.weights), bodies, items, faces, segments: doc.skins[0].joints.map(j => doc.nodes[j].name), bake_mean: doc.extras.skin_bake_mean, ...(pbr ? { pbr } : {}) };
}
