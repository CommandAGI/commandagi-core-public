/**
 * GPU-accelerated WebGL2 instanced renderer for the 1M+ entity spherical graph view.
 *
 * - Draws up to 1,000,000+ nodes in ONE `gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, drawCount)` call using
 *   analytic SDF anti-aliased shapes (circle, folder square, address diamond, missing ring) and a subtle background
 *   separation rim.
 * - Draws batched visible/LOD edges in ONE `gl.drawArrays(gl.LINES, 0, vertexCount)` call.
 * - Uploads directly from Struct-of-Arrays (SoA) TypedArrays (`x, y, z, colorRGBA, flags, radius`) ordered by
 *   `lodOrder` so LOD scaling is simply adjusting `drawCount`!
 * - Returns `null` cleanly when WebGL2 is unavailable (Node/JSDOM, software fallback), allowing seamless Canvas2D fallback.
 */
import { cameraBasis } from '../../domain/world/sphere-graph.js';

const NODE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_quad;
layout(location = 1) in vec3 a_pos;
layout(location = 2) in vec4 a_color;
layout(location = 3) in vec2 a_meta; // x: sizeScale, y: flags

uniform vec3 u_eye;
uniform vec3 u_fwd;
uniform vec3 u_right;
uniform vec3 u_up;
uniform vec3 u_radial;
uniform vec2 u_viewport;
uniform float u_focal;
uniform float u_pointSize;
uniform float u_dimAlpha;

out vec2 v_uv;
out vec4 v_color;
out float v_flags;
out float v_radiusPx;

void main() {
    vec3 v = a_pos - u_eye;
    float depth = dot(v, u_fwd);
    if (depth < 0.05) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    float cx = dot(v, u_right);
    float cy = dot(v, u_up);
    float sx = (u_viewport.x * 0.5) + (cx / depth) * u_focal;
    float sy = (u_viewport.y * 0.5) - (cy / depth) * u_focal;

    float len = max(length(a_pos), 1e-5);
    float facing = dot(a_pos, u_radial) / len;
    float depthNorm = clamp((facing + 1.0) * 0.5, 0.0, 1.0);
    float rPx = u_pointSize * clamp(0.78 + depthNorm * 0.36 + a_meta.x, 0.65, 1.6);
    float pad = rPx + 2.5;

    vec2 px = vec2(sx, sy) + a_quad * pad;
    vec2 ndc = vec2((px.x / u_viewport.x) * 2.0 - 1.0, 1.0 - (px.y / u_viewport.y) * 2.0);
    float ndcZ = clamp((depth - 0.05) / 19.95, 0.0, 0.9999) * 2.0 - 1.0;

    gl_Position = vec4(ndc, ndcZ, 1.0);
    v_uv = a_quad * (pad / max(rPx, 0.5));
    float alpha = (0.36 + depthNorm * 0.64) * u_dimAlpha;
    v_color = vec4(a_color.rgb, alpha);
    v_flags = a_meta.y;
    v_radiusPx = rPx;
}`;

const NODE_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_color;
in float v_flags;
in float v_radiusPx;
uniform vec3 u_bg;
out vec4 fragColor;

void main() {
    int flags = int(v_flags + 0.5);
    float d;
    if ((flags & 2) != 0) {
        // Folder: square SDF
        d = max(abs(v_uv.x), abs(v_uv.y));
    } else if ((flags & 8) != 0) {
        // Address-only: diamond SDF
        d = (abs(v_uv.x) + abs(v_uv.y)) * 0.86;
    } else {
        // Default / missing: circle SDF
        d = length(v_uv);
    }
    float aa = max(1.0 / max(v_radiusPx, 1.0), 0.04);
    float rimOuter = 1.0 + 1.4 / max(v_radiusPx, 1.5);
    if (d > rimOuter + aa) discard;

    float coreMask = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
    float rimMask = 1.0 - smoothstep(rimOuter - aa, rimOuter + aa, d);

    if ((flags & 1) != 0) {
        // Missing node: hollow ring
        float inner = 1.0 - 2.0 / max(v_radiusPx, 2.5);
        float ring = coreMask * smoothstep(inner - aa, inner + aa, d);
        if (ring < 0.01) discard;
        fragColor = vec4(v_color.rgb * v_color.a * ring, v_color.a * ring);
        return;
    }

    vec3 rgb = mix(u_bg, v_color.rgb, coreMask);
    float a = mix(min(1.0, v_color.a * 0.85), v_color.a, coreMask) * rimMask;
    if (a < 0.01) discard;
    fragColor = vec4(rgb * a, a);
}`;

const EDGE_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
uniform vec3 u_eye;
uniform vec3 u_fwd;
uniform vec3 u_right;
uniform vec3 u_up;
uniform vec2 u_viewport;
uniform float u_focal;
void main() {
    vec3 v = a_pos - u_eye;
    float depth = dot(v, u_fwd);
    if (depth < 0.05) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        return;
    }
    float cx = dot(v, u_right);
    float cy = dot(v, u_up);
    float sx = (u_viewport.x * 0.5) + (cx / depth) * u_focal;
    float sy = (u_viewport.y * 0.5) - (cy / depth) * u_focal;
    vec2 ndc = vec2((sx / u_viewport.x) * 2.0 - 1.0, 1.0 - (sy / u_viewport.y) * 2.0);
    float ndcZ = clamp((depth - 0.05) / 19.95, 0.0, 0.9999) * 2.0 - 1.0;
    gl_Position = vec4(ndc, ndcZ, 1.0);
}`;

const EDGE_FS = `#version 300 es
precision highp float;
uniform vec4 u_color;
out vec4 fragColor;
void main() {
    fragColor = vec4(u_color.rgb * u_color.a, u_color.a);
}`;

function compile(gl, type, src) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
    }
    return sh;
}

function link(gl, vsSrc, fsSrc) {
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) {
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        return null;
    }
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        return null;
    }
    return prog;
}

/**
 * Create a WebGL2 instanced renderer attached to `canvas`. Returns `null` if WebGL2 is unavailable.
 */
export function createGraphWebGL2(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function')
        return null;
    let gl = null;
    try {
        gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
    } catch {
        return null;
    }
    if (!gl)
        return null;

    const nodeProg = link(gl, NODE_VS, NODE_FS);
    const edgeProg = link(gl, EDGE_VS, EDGE_FS);
    if (!nodeProg || !edgeProg) {
        if (nodeProg) gl.deleteProgram(nodeProg);
        if (edgeProg) gl.deleteProgram(edgeProg);
        return null;
    }

    const uNode = {
        eye: gl.getUniformLocation(nodeProg, 'u_eye'),
        fwd: gl.getUniformLocation(nodeProg, 'u_fwd'),
        right: gl.getUniformLocation(nodeProg, 'u_right'),
        up: gl.getUniformLocation(nodeProg, 'u_up'),
        radial: gl.getUniformLocation(nodeProg, 'u_radial'),
        viewport: gl.getUniformLocation(nodeProg, 'u_viewport'),
        focal: gl.getUniformLocation(nodeProg, 'u_focal'),
        pointSize: gl.getUniformLocation(nodeProg, 'u_pointSize'),
        dimAlpha: gl.getUniformLocation(nodeProg, 'u_dimAlpha'),
        bg: gl.getUniformLocation(nodeProg, 'u_bg'),
    };
    const uEdge = {
        eye: gl.getUniformLocation(edgeProg, 'u_eye'),
        fwd: gl.getUniformLocation(edgeProg, 'u_fwd'),
        right: gl.getUniformLocation(edgeProg, 'u_right'),
        up: gl.getUniformLocation(edgeProg, 'u_up'),
        viewport: gl.getUniformLocation(edgeProg, 'u_viewport'),
        focal: gl.getUniformLocation(edgeProg, 'u_focal'),
        color: gl.getUniformLocation(edgeProg, 'u_color'),
    };

    const nodeVao = gl.createVertexArray();
    const quadBuf = gl.createBuffer();
    const posBuf = gl.createBuffer();
    const colorBuf = gl.createBuffer();
    const metaBuf = gl.createBuffer();

    gl.bindVertexArray(nodeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(3, 1);
    gl.bindVertexArray(null);

    const edgeVao = gl.createVertexArray();
    const edgeBuf = gl.createBuffer();
    gl.bindVertexArray(edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    let uploadedNodes = 0;
    let uploadedEdgeVerts = 0;
    let posStaging = new Float32Array(0);
    let colorStaging = new Uint32Array(0);
    let metaStaging = new Float32Array(0);
    let edgeStaging = new Float32Array(0);

    const MAX_GPU_EDGES = 120000;

    /** Upload SoA store in descending `lodOrder` so LOD scaling is simply `drawCount <= uploadedNodes`. */
    function upload(store) {
        const n = store.nodeCount;
        uploadedNodes = n;
        if (posStaging.length < n * 3) posStaging = new Float32Array(n * 3);
        if (colorStaging.length < n) colorStaging = new Uint32Array(n);
        if (metaStaging.length < n * 2) metaStaging = new Float32Array(n * 2);

        const { x, y, z, colorRGBA, degree, flags, lodOrder } = store;
        for (let k = 0; k < n; k++) {
            const idx = lodOrder[k];
            posStaging[3 * k] = x[idx];
            posStaging[3 * k + 1] = y[idx];
            posStaging[3 * k + 2] = z[idx];
            colorStaging[k] = colorRGBA[idx];
            metaStaging[2 * k] = degree[idx] > 3 ? 0.12 : 0;
            metaStaging[2 * k + 1] = flags[idx];
        }

        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, posStaging.subarray(0, n * 3), gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, colorBuf);
        gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(colorStaging.buffer, 0, n * 4), gl.DYNAMIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, metaBuf);
        gl.bufferData(gl.ARRAY_BUFFER, metaStaging.subarray(0, n * 2), gl.STATIC_DRAW);

        const eCap = Math.min(store.edgeCount, MAX_GPU_EDGES);
        uploadedEdgeVerts = eCap * 2;
        if (eCap > 0) {
            if (edgeStaging.length < eCap * 6) edgeStaging = new Float32Array(eCap * 6);
            const { edgeSrc, edgeDst } = store;
            const stride = store.edgeCount > eCap ? store.edgeCount / eCap : 1;
            for (let i = 0; i < eCap; i++) {
                const ei = stride === 1 ? i : Math.min(store.edgeCount - 1, Math.floor(i * stride));
                const a = edgeSrc[ei], b = edgeDst[ei];
                const o = i * 6;
                edgeStaging[o] = x[a]; edgeStaging[o + 1] = y[a]; edgeStaging[o + 2] = z[a];
                edgeStaging[o + 3] = x[b]; edgeStaging[o + 4] = y[b]; edgeStaging[o + 5] = z[b];
            }
            gl.bindBuffer(gl.ARRAY_BUFFER, edgeBuf);
            gl.bufferData(gl.ARRAY_BUFFER, edgeStaging.subarray(0, eCap * 6), gl.DYNAMIC_DRAW);
        }
    }

    /** Fast position-only GPU buffer refresh after an incremental layout refinement slice. */
    function updatePositions(store) {
        const n = Math.min(uploadedNodes, store.nodeCount);
        if (!n) return;
        const { x, y, z, lodOrder } = store;
        for (let k = 0; k < n; k++) {
            const idx = lodOrder[k];
            posStaging[3 * k] = x[idx];
            posStaging[3 * k + 1] = y[idx];
            posStaging[3 * k + 2] = z[idx];
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, posStaging.subarray(0, n * 3));
    }

    function render(cam, width, height, dpr, { showEdges = true, pointSize = 5, dim = false, isLight = false, fov = 34, maxNodes = uploadedNodes, basis = null } = {}) {
        const pw = Math.max(1, Math.round(width * dpr));
        const ph = Math.max(1, Math.round(height * dpr));
        if (canvas.width !== pw || canvas.height !== ph) {
            canvas.width = pw;
            canvas.height = ph;
        }
        gl.viewport(0, 0, pw, ph);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);

        const b = basis ?? cameraBasis(cam);
        const focal = (height * 0.5) / Math.tan((fov * Math.PI) / 360);

        // 1. Batched edges (single draw call)
        if (showEdges && uploadedEdgeVerts > 0) {
            gl.depthMask(false);
            gl.useProgram(edgeProg);
            gl.uniform3f(uEdge.eye, b.ex, b.ey, b.ez);
            gl.uniform3f(uEdge.fwd, b.fx, b.fy, b.fz);
            gl.uniform3f(uEdge.right, b.rtx, b.rty, b.rtz);
            gl.uniform3f(uEdge.up, b.ux, b.uy, b.uz);
            gl.uniform2f(uEdge.viewport, width, height);
            gl.uniform1f(uEdge.focal, focal);
            const ink = isLight ? 0.14 : 0.85;
            gl.uniform4f(uEdge.color, ink, ink + 0.02, ink + 0.05, dim ? 0.09 : 0.24);
            gl.bindVertexArray(edgeVao);
            gl.drawArrays(gl.LINES, 0, uploadedEdgeVerts);
            gl.depthMask(true);
        }

        // 2. Instanced nodes (single draw call for up to 1M+ entities!)
        const drawCount = Math.min(uploadedNodes, Math.max(0, maxNodes | 0));
        if (drawCount > 0) {
            gl.useProgram(nodeProg);
            gl.uniform3f(uNode.eye, b.ex, b.ey, b.ez);
            gl.uniform3f(uNode.fwd, b.fx, b.fy, b.fz);
            gl.uniform3f(uNode.right, b.rtx, b.rty, b.rtz);
            gl.uniform3f(uNode.up, b.ux, b.uy, b.uz);
            gl.uniform3f(uNode.radial, b.rx, b.ry, b.rz);
            gl.uniform2f(uNode.viewport, width, height);
            gl.uniform1f(uNode.focal, focal);
            gl.uniform1f(uNode.pointSize, pointSize);
            gl.uniform1f(uNode.dimAlpha, dim ? 0.35 : 1.0);
            if (isLight) gl.uniform3f(uNode.bg, 247 / 255, 247 / 255, 248 / 255);
            else gl.uniform3f(uNode.bg, 10 / 255, 11 / 255, 14 / 255);
            gl.bindVertexArray(nodeVao);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, drawCount);
        }
        gl.bindVertexArray(null);
    }

    function dispose() {
        gl.deleteBuffer(quadBuf);
        gl.deleteBuffer(posBuf);
        gl.deleteBuffer(colorBuf);
        gl.deleteBuffer(metaBuf);
        gl.deleteBuffer(edgeBuf);
        gl.deleteVertexArray(nodeVao);
        gl.deleteVertexArray(edgeVao);
        gl.deleteProgram(nodeProg);
        gl.deleteProgram(edgeProg);
    }

    return { upload, updatePositions, render, dispose };
}
