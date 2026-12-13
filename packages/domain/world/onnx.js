/**
 * ONNX models run in plain JavaScript (docs/g1.md § the controller): the reader of the ONNX file (its protobuf,
 * onnx/onnx.proto3 of ONNX 1.17: ModelProto, GraphProto, NodeProto, AttributeProto, TensorProto) and an interpreter of
 * the operators a control policy is made of. A learned policy is an open standard's file (`.onnx`), read as it is and
 * evaluated in the simulation's control loop, in a page, in the host or in a test, with no runtime to install.
 *
 * The operators: Constant, Identity, Gemm, MatMul, Add, Sub, Mul, Div, Neg, Relu, Elu, Selu, LeakyRelu, Tanh, Sigmoid,
 * Softplus, Clip, Exp, Concat, Reshape, Flatten, Squeeze, Unsqueeze, Gather (axis 0), Slice, Transpose (2-D), LSTM (one
 * direction, ONNX's gate order i o f c, sigmoid / tanh / tanh) and GRU (one direction, z r h, linear_before_reset 0 or
 * 1). A model with any other operator is refused by name when it is loaded, not when it is run. Tensors are float32
 * (data_type 1) and int64 (7); arithmetic is in float64 and the outputs are rounded to float32, as a float32 runtime
 * gives them within its rounding.
 *
 * Pure: no DOM, no network, no files. `loadOnnx(bytes)` → { inputs, outputs, run({ <input>: { dims, data } | number[] })
 * → { <output>: { dims, data: Float32Array } } }.
 */
const OPS = new Set(['Constant', 'Identity', 'Gemm', 'MatMul', 'Add', 'Sub', 'Mul', 'Div', 'Neg', 'Relu', 'Elu', 'Selu', 'LeakyRelu', 'Tanh', 'Sigmoid', 'Softplus', 'Clip', 'Exp', 'Concat', 'Reshape', 'Flatten', 'Squeeze', 'Unsqueeze', 'Gather', 'Slice', 'Transpose', 'LSTM', 'GRU']);
export const ONNX_OPS = Object.freeze([...OPS]);

// ── protobuf: varints, length-delimited fields, fixed32/64 ──────────────────────────────────────────────────────────
function reader(u8) {
    let p = 0;
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const varint = () => {
        let lo = 0, hi = 0, shift = 0, b;
        do {
            b = u8[p++];
            if (shift < 28)
                lo |= (b & 0x7f) << shift;
            else if (shift === 28) {
                lo |= (b & 0x0f) << 28;
                hi |= (b & 0x7f) >> 4;
            }
            else
                hi |= (b & 0x7f) << (shift - 32);
            shift += 7;
        } while (b & 0x80 && p < u8.length);
        // int64 as a JS number (exact to 2^53; a negative one in two's complement).
        return hi & 0x80000000 ? -((~hi >>> 0) * 4294967296 + (~lo >>> 0) + 1) : (hi >>> 0) * 4294967296 + (lo >>> 0);
    };
    return {
        get done() { return p >= u8.length; },
        field() {
            const key = varint(), no = Math.floor(key / 8), wire = key & 7;
            if (wire === 0)
                return { no, wire, v: varint() };
            if (wire === 1) {
                const v = view.getFloat64(p, true);
                p += 8;
                return { no, wire, v };
            }
            if (wire === 2) {
                const n = varint(), v = u8.subarray(p, p + n);
                p += n;
                return { no, wire, v };
            }
            if (wire === 5) {
                const v = view.getFloat32(p, true);
                p += 4;
                return { no, wire, v };
            }
            throw Error(`onnx: protobuf wire type ${wire} is not read`);
        },
    };
}
const text = bytes => new TextDecoder().decode(bytes);
const fields = (bytes, f) => { const r = reader(bytes); while (!r.done)
    f(r.field()); };
// Packed varints have no keys; read them by a small loop of their own.
function packedVarints(bytes) {
    const out = [];
    let p = 0;
    while (p < bytes.length) {
        let lo = 0, hi = 0, shift = 0, b;
        do {
            b = bytes[p++];
            if (shift < 28)
                lo |= (b & 0x7f) << shift;
            else if (shift === 28) {
                lo |= (b & 0x0f) << 28;
                hi |= (b & 0x7f) >> 4;
            }
            else
                hi |= (b & 0x7f) << (shift - 32);
            shift += 7;
        } while (b & 0x80);
        out.push(hi & 0x80000000 ? -((~hi >>> 0) * 4294967296 + (~lo >>> 0) + 1) : (hi >>> 0) * 4294967296 + (lo >>> 0));
    }
    return out;
}
function tensorOf(bytes) {
    const t = { name: '', dims: [], type: 1, floats: [], ints: [], raw: null, doubles: [] };
    fields(bytes, ({ no, wire, v }) => {
        if (no === 1)
            wire === 2 ? t.dims.push(...packedVarints(v)) : t.dims.push(v);
        else if (no === 2)
            t.type = v;
        else if (no === 4)
            wire === 2 ? t.floats.push(...new Float32Array(v.slice().buffer)) : t.floats.push(v);
        else if (no === 7 || no === 5)
            wire === 2 ? t.ints.push(...packedVarints(v)) : t.ints.push(v);
        else if (no === 8)
            t.name = text(v);
        else if (no === 9)
            t.raw = v.slice();
        else if (no === 10)
            wire === 2 ? t.doubles.push(...new Float64Array(v.slice().buffer)) : t.doubles.push(v);
    });
    let data;
    if (t.type === 1)
        data = t.raw ? new Float64Array(new Float32Array(t.raw.buffer, 0, t.raw.byteLength / 4)) : Float64Array.from(t.floats);
    else if (t.type === 7)
        data = t.raw ? Float64Array.from(new BigInt64Array(t.raw.buffer, 0, t.raw.byteLength / 8), Number) : Float64Array.from(t.ints);
    else if (t.type === 6)
        data = t.raw ? Float64Array.from(new Int32Array(t.raw.buffer, 0, t.raw.byteLength / 4)) : Float64Array.from(t.ints);
    else if (t.type === 11)
        data = t.raw ? new Float64Array(t.raw.buffer, 0, t.raw.byteLength / 8).slice() : Float64Array.from(t.doubles);
    else
        throw Error(`onnx: tensor ${t.name || '(unnamed)'} has data_type ${t.type}; float32, float64, int32 and int64 are read`);
    const n = t.dims.reduce((a, d) => a * d, 1);
    if (data.length !== n)
        throw Error(`onnx: tensor ${t.name} holds ${data.length} values, its dims [${t.dims}] ${n}`);
    return { name: t.name, dims: t.dims, data };
}
function attributeOf(bytes) {
    const a = { name: '', type: 0, f: 0, i: 0, s: null, t: null, floats: [], ints: [] };
    fields(bytes, ({ no, wire, v }) => {
        if (no === 1)
            a.name = text(v);
        else if (no === 2)
            a.f = v;
        else if (no === 3)
            a.i = v;
        else if (no === 4)
            a.s = text(v);
        else if (no === 5)
            a.t = tensorOf(v);
        else if (no === 7)
            wire === 2 ? a.floats.push(...new Float32Array(v.slice().buffer)) : a.floats.push(v);
        else if (no === 8)
            wire === 2 ? a.ints.push(...packedVarints(v)) : a.ints.push(v);
        else if (no === 20)
            a.type = v;
    });
    // AttributeType: FLOAT 1, INT 2, STRING 3, TENSOR 4, FLOATS 6, INTS 7.
    const value = { 1: a.f, 2: a.i, 3: a.s, 4: a.t, 6: a.floats, 7: a.ints }[a.type];
    return [a.name, value === undefined ? null : value];
}
function nodeOf(bytes) {
    const n = { inputs: [], outputs: [], name: '', op: '', domain: '', attrs: {} };
    fields(bytes, ({ no, v }) => {
        if (no === 1)
            n.inputs.push(text(v));
        else if (no === 2)
            n.outputs.push(text(v));
        else if (no === 3)
            n.name = text(v);
        else if (no === 4)
            n.op = text(v);
        else if (no === 7)
            n.domain = text(v);
        else if (no === 5) {
            const [k, val] = attributeOf(v);
            n.attrs[k] = val;
        }
    });
    return n;
}
function valueInfoOf(bytes) {
    let name = '';
    const dims = [];
    fields(bytes, ({ no, v }) => {
        if (no === 1)
            name = text(v);
        else if (no === 2) // TypeProto.tensor_type(1).shape(2).dim(1).dim_value(1) | dim_param(2)
            fields(v, t => t.no === 1 && fields(t.v, tt => tt.no === 2 && fields(tt.v, sh => sh.no === 1 && (() => { let d = null; fields(sh.v, dd => { if (dd.no === 1)
                d = dd.v;
            else if (dd.no === 2)
                d = text(dd.v); }); dims.push(d); })())));
    });
    return { name, dims };
}
/** The ONNX file read: its opset, its graph's nodes, initializers, inputs and outputs. */
export function readOnnx(bytes) {
    // A plain Uint8Array view (a Node Buffer's slice() shares its pool, so a tensor's bytes would not be its own).
    const u8 = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
    const model = { ir: 0, opset: 0, producer: '', graph: null };
    try {
        fields(u8, ({ no, v }) => {
            if (no === 1)
                model.ir = v;
            else if (no === 2)
                model.producer = text(v);
            else if (no === 8)
                fields(v, f => { if (f.no === 2)
                    model.opset = Math.max(model.opset, f.v); });
            else if (no === 7) {
                const g = { nodes: [], initializers: [], inputs: [], outputs: [] };
                fields(v, f => {
                    if (f.no === 1)
                        g.nodes.push(nodeOf(f.v));
                    else if (f.no === 5)
                        g.initializers.push(tensorOf(f.v));
                    else if (f.no === 11)
                        g.inputs.push(valueInfoOf(f.v));
                    else if (f.no === 12)
                        g.outputs.push(valueInfoOf(f.v));
                });
                model.graph = g;
            }
        });
    }
    catch (e) {
        if (String(e.message).startsWith('onnx:'))
            throw e;
        throw Error(`onnx: the file is not an ONNX model its protobuf reads (${e.message})`);
    }
    if (!model.graph)
        throw Error('onnx: the file has no graph (not an ONNX model)');
    return model;
}

// ── the operators ──────────────────────────────────────────────────────────────────────────────────────────────────
const size = dims => dims.reduce((a, d) => a * d, 1);
const T = (dims, data) => ({ dims, data });
/** Numpy broadcasting of two tensors under a binary function. */
function broadcast(a, b, f) {
    const n = Math.max(a.dims.length, b.dims.length), da = [...Array(n - a.dims.length).fill(1), ...a.dims], db = [...Array(n - b.dims.length).fill(1), ...b.dims];
    const dims = da.map((d, i) => {
        if (d !== db[i] && d !== 1 && db[i] !== 1)
            throw Error(`onnx: shapes [${a.dims}] and [${b.dims}] do not broadcast`);
        return Math.max(d, db[i]);
    });
    const out = new Float64Array(size(dims)), idx = new Array(n).fill(0);
    const strides = ds => { const s = new Array(n); let k = 1; for (let i = n - 1; i >= 0; i--) {
        s[i] = ds[i] === 1 ? 0 : k;
        k *= ds[i];
    } return s; };
    const sa = strides(da), sb = strides(db);
    for (let o = 0; o < out.length; o++) {
        let ia = 0, ib = 0;
        for (let i = 0; i < n; i++) {
            ia += idx[i] * sa[i];
            ib += idx[i] * sb[i];
        }
        out[o] = f(a.data[ia], b.data[ib]);
        for (let i = n - 1; i >= 0; i--) {
            if (++idx[i] < dims[i])
                break;
            idx[i] = 0;
        }
    }
    return T(dims, out);
}
const unary = (x, f) => T(x.dims, x.data.map(f));
function matmul(a, b) {
    // 2-D (and a leading batch of 1s): [m, k] x [k, n].
    const A = a.dims.length === 1 ? [1, a.dims[0]] : a.dims.slice(-2), B = b.dims.length === 1 ? [b.dims[0], 1] : b.dims.slice(-2);
    if (size(a.dims) !== size(A) || size(b.dims) !== size(B) || A[1] !== B[0])
        throw Error(`onnx: MatMul of [${a.dims}] and [${b.dims}] is not read (2-D only)`);
    const [m, k] = A, n = B[1], out = new Float64Array(m * n);
    for (let i = 0; i < m; i++)
        for (let j = 0; j < n; j++) {
            let s = 0;
            for (let l = 0; l < k; l++)
                s += a.data[i * k + l] * b.data[l * n + j];
            out[i * n + j] = s;
        }
    return T(a.dims.length === 1 ? [n] : [...a.dims.slice(0, -2), m, n], out);
}
function gemm(a, b, c, { alpha = 1, beta = 1, transA = 0, transB = 0 }) {
    const [m, k] = transA ? [a.dims[1], a.dims[0]] : a.dims, [k2, n] = transB ? [b.dims[1], b.dims[0]] : b.dims;
    if (k !== k2)
        throw Error(`onnx: Gemm of [${a.dims}] and [${b.dims}] does not agree`);
    const A = (i, l) => transA ? a.data[l * m + i] : a.data[i * k + l], B = (l, j) => transB ? b.data[j * k + l] : b.data[l * n + j];
    const out = new Float64Array(m * n);
    for (let i = 0; i < m; i++)
        for (let j = 0; j < n; j++) {
            let s = 0;
            for (let l = 0; l < k; l++)
                s += A(i, l) * B(l, j);
            out[i * n + j] = alpha * s;
        }
    const res = T([m, n], out);
    return c ? broadcast(res, unary(c, v => v * beta), (x, y) => x + y) : res;
}
const sigmoid = x => 1 / (1 + Math.exp(-x));
/** ONNX LSTM, forward, batch 1 or more, seq_len steps: W [1, 4H, I], R [1, 4H, H], B [1, 8H]; gates i o f c. */
function lstm(X, W, R, B, h0, c0, H) {
    const [S, N, I] = X.dims, Y = new Float64Array(S * N * H), h = h0 ? Float64Array.from(h0.data) : new Float64Array(N * H), c = c0 ? Float64Array.from(c0.data) : new Float64Array(N * H);
    const g = new Float64Array(4 * H);
    for (let s = 0; s < S; s++)
        for (let b = 0; b < N; b++) {
            const x = X.data.subarray((s * N + b) * I, (s * N + b + 1) * I), hb = h.slice(b * H, (b + 1) * H);
            for (let r = 0; r < 4 * H; r++) {
                let v = B ? B.data[r] + B.data[4 * H + r] : 0;
                for (let k = 0; k < I; k++)
                    v += W.data[r * I + k] * x[k];
                for (let k = 0; k < H; k++)
                    v += R.data[r * H + k] * hb[k];
                g[r] = v;
            }
            for (let j = 0; j < H; j++) {
                const i = sigmoid(g[j]), o = sigmoid(g[H + j]), f = sigmoid(g[2 * H + j]), cc = Math.tanh(g[3 * H + j]);
                const cn = f * c[b * H + j] + i * cc;
                c[b * H + j] = cn;
                h[b * H + j] = o * Math.tanh(cn);
                Y[(s * N + b) * H + j] = h[b * H + j];
            }
        }
    return [T([S, 1, N, H], Y), T([1, N, H], h), T([1, N, H], c)];
}
/** ONNX GRU, forward: W [1, 3H, I], R [1, 3H, H], B [1, 6H]; gates z r h. */
function gru(X, W, R, B, h0, H, lbr) {
    const [S, N, I] = X.dims, Y = new Float64Array(S * N * H), h = h0 ? Float64Array.from(h0.data) : new Float64Array(N * H);
    const wx = new Float64Array(3 * H), rh = new Float64Array(3 * H), r = new Float64Array(H);
    const Rx = (row, v) => { let u = 0; for (let k = 0; k < H; k++)
        u += R.data[row * H + k] * v[k]; return u; };
    for (let s = 0; s < S; s++)
        for (let b = 0; b < N; b++) {
            const x = X.data.subarray((s * N + b) * I, (s * N + b + 1) * I), hb = h.slice(b * H, (b + 1) * H);
            for (let row = 0; row < 3 * H; row++) {
                let v = B ? B.data[row] : 0;
                for (let k = 0; k < I; k++)
                    v += W.data[row * I + k] * x[k];
                wx[row] = v;
                rh[row] = (B ? B.data[3 * H + row] : 0) + (row < 2 * H || lbr ? Rx(row, hb) : 0);
            }
            for (let j = 0; j < H; j++)
                r[j] = sigmoid(wx[H + j] + rh[H + j]);
            const rhb = hb.map((v, k) => r[k] * v);
            for (let j = 0; j < H; j++) {
                const z = sigmoid(wx[j] + rh[j]);
                const n = Math.tanh(wx[2 * H + j] + (lbr ? r[j] * rh[2 * H + j] : rh[2 * H + j] + Rx(2 * H + j, rhb)));
                h[b * H + j] = (1 - z) * n + z * hb[j];
                Y[(s * N + b) * H + j] = h[b * H + j];
            }
        }
    return [T([S, 1, N, H], Y), T([1, N, H], h)];
}
const axesOf = (node, env, k, rank) => { const v = node.inputs[k] ? env(node.inputs[k]).data : node.attrs.axes; return v ? Array.from(v, a => a < 0 ? a + rank : a) : null; };
function evalNode(node, env) {
    const I = k => (node.inputs[k] ? env(node.inputs[k]) : null), A = node.attrs;
    switch (node.op) {
        case 'Constant': {
            if (A.value)
                return [T(A.value.dims, A.value.data)];
            if (A.value_float !== undefined)
                return [T([], Float64Array.of(A.value_float))];
            if (A.value_floats)
                return [T([A.value_floats.length], Float64Array.from(A.value_floats))];
            if (A.value_ints)
                return [T([A.value_ints.length], Float64Array.from(A.value_ints))];
            if (A.value_int !== undefined)
                return [T([], Float64Array.of(A.value_int))];
            throw Error(`onnx: Constant ${node.name} has no value it reads`);
        }
        case 'Identity': return [I(0)];
        case 'Gemm': return [gemm(I(0), I(1), I(2), A)];
        case 'MatMul': return [matmul(I(0), I(1))];
        case 'Add': return [broadcast(I(0), I(1), (a, b) => a + b)];
        case 'Sub': return [broadcast(I(0), I(1), (a, b) => a - b)];
        case 'Mul': return [broadcast(I(0), I(1), (a, b) => a * b)];
        case 'Div': return [broadcast(I(0), I(1), (a, b) => a / b)];
        case 'Neg': return [unary(I(0), v => -v)];
        case 'Relu': return [unary(I(0), v => v > 0 ? v : 0)];
        case 'Elu': { const al = A.alpha ?? 1; return [unary(I(0), v => v > 0 ? v : al * (Math.exp(v) - 1))]; }
        case 'Selu': { const al = A.alpha ?? 1.67326319217681884765625, g = A.gamma ?? 1.05070102214813232421875; return [unary(I(0), v => g * (v > 0 ? v : al * (Math.exp(v) - 1)))]; }
        case 'LeakyRelu': { const al = A.alpha ?? 0.01; return [unary(I(0), v => v > 0 ? v : al * v)]; }
        case 'Tanh': return [unary(I(0), Math.tanh)];
        case 'Sigmoid': return [unary(I(0), sigmoid)];
        case 'Softplus': return [unary(I(0), v => Math.log1p(Math.exp(v)))];
        case 'Exp': return [unary(I(0), Math.exp)];
        case 'Clip': {
            const lo = I(1)?.data[0] ?? A.min ?? -Infinity, hi = I(2)?.data[0] ?? A.max ?? Infinity;
            return [unary(I(0), v => Math.min(hi, Math.max(lo, v)))];
        }
        case 'Concat': {
            const xs = node.inputs.map(n => env(n)), r = xs[0].dims.length, ax = (A.axis ?? 0) < 0 ? A.axis + r : A.axis ?? 0;
            const outer = size(xs[0].dims.slice(0, ax)), dims = [...xs[0].dims];
            dims[ax] = xs.reduce((s, x) => s + x.dims[ax], 0);
            const out = new Float64Array(size(dims));
            let o = 0;
            for (let i = 0; i < outer; i++)
                for (const x of xs) {
                    const chunk = size(x.dims.slice(ax));
                    out.set(x.data.subarray(i * chunk, (i + 1) * chunk), o);
                    o += chunk;
                }
            return [T(dims, out)];
        }
        case 'Reshape': {
            const x = I(0), shape = Array.from(I(1).data);
            const dims = shape.map((d, i) => d === 0 ? x.dims[i] : d), known = dims.filter(d => d !== -1).reduce((a, d) => a * d, 1);
            return [T(dims.map(d => d === -1 ? size(x.dims) / known : d), x.data)];
        }
        case 'Flatten': {
            const x = I(0), ax = (A.axis ?? 1) < 0 ? A.axis + x.dims.length : A.axis ?? 1;
            return [T([size(x.dims.slice(0, ax)), size(x.dims.slice(ax))], x.data)];
        }
        case 'Squeeze': {
            const x = I(0), axes = axesOf(node, env, 1, x.dims.length);
            return [T(x.dims.filter((d, i) => axes ? !axes.includes(i) : d !== 1), x.data)];
        }
        case 'Unsqueeze': {
            const x = I(0), axes = axesOf(node, env, 1, x.dims.length + (node.inputs[1] ? env(node.inputs[1]).data.length : A.axes.length)).sort((a, b) => a - b), dims = [...x.dims];
            for (const a of axes)
                dims.splice(a, 0, 1);
            return [T(dims, x.data)];
        }
        case 'Gather': {
            const x = I(0), idx = I(1);
            if ((A.axis ?? 0) !== 0)
                throw Error('onnx: Gather is read on axis 0');
            const row = size(x.dims.slice(1)), out = new Float64Array(idx.data.length * row);
            idx.data.forEach((v, i) => out.set(x.data.subarray((v < 0 ? v + x.dims[0] : v) * row, ((v < 0 ? v + x.dims[0] : v) + 1) * row), i * row));
            return [T([...idx.dims, ...x.dims.slice(1)], out)];
        }
        case 'Slice': {
            const x = I(0), starts = Array.from(I(1).data), ends = Array.from(I(2).data), axes = I(3) ? Array.from(I(3).data) : starts.map((_, i) => i), steps = I(4) ? Array.from(I(4).data) : starts.map(() => 1);
            if (steps.some(s => s !== 1))
                throw Error('onnx: Slice is read with steps of 1');
            const lo = x.dims.map(() => 0), hi = [...x.dims];
            axes.forEach((a0, i) => { const a = a0 < 0 ? a0 + x.dims.length : a0, d = x.dims[a]; const cl = v => Math.max(0, Math.min(d, v < 0 ? v + d : v)); lo[a] = cl(starts[i]); hi[a] = cl(ends[i]); });
            const dims = hi.map((h, i) => Math.max(0, h - lo[i])), out = new Float64Array(size(dims)), idx = dims.map(() => 0), st = x.dims.map((_, i) => size(x.dims.slice(i + 1)));
            for (let o = 0; o < out.length; o++) {
                out[o] = x.data[idx.reduce((s, v, i) => s + (v + lo[i]) * st[i], 0)];
                for (let i = dims.length - 1; i >= 0; i--) {
                    if (++idx[i] < dims[i])
                        break;
                    idx[i] = 0;
                }
            }
            return [T(dims, out)];
        }
        case 'Transpose': {
            const x = I(0);
            if (x.dims.length !== 2 || (A.perm && !(A.perm[0] === 1 && A.perm[1] === 0)))
                throw Error('onnx: Transpose is read for 2-D tensors');
            const [m, n] = x.dims, out = new Float64Array(m * n);
            for (let i = 0; i < m; i++)
                for (let j = 0; j < n; j++)
                    out[j * m + i] = x.data[i * n + j];
            return [T([n, m], out)];
        }
        case 'LSTM': {
            if ((A.direction ?? 'forward') !== 'forward' || A.activations || A.clip !== undefined || node.inputs[4] || node.inputs[7])
                throw Error(`onnx: LSTM ${node.name} is read forward, with its default activations, no clip, no sequence lengths and no peepholes`);
            if (A.layout)
                throw Error(`onnx: LSTM ${node.name}: layout 1 is not read`);
            return lstm(I(0), I(1), I(2), I(3), I(5), I(6), A.hidden_size);
        }
        case 'GRU': {
            if ((A.direction ?? 'forward') !== 'forward' || A.activations || A.clip !== undefined || node.inputs[4] || A.layout)
                throw Error(`onnx: GRU ${node.name} is read forward, with its default activations, no clip and no sequence lengths`);
            return gru(I(0), I(1), I(2), I(3), I(5), A.hidden_size, A.linear_before_reset ?? 0);
        }
    }
    throw Error(`onnx: operator ${node.op} is not read`);
}

/**
 * A model ready to run. Its operators are checked now: one this interpreter does not read refuses the model by name.
 * `run(feeds)`: each input a { dims, data } or a flat array (its declared shape); every output, rounded to float32.
 */
export function loadOnnx(bytes) {
    const model = readOnnx(bytes), g = model.graph;
    for (const n of g.nodes)
        if (n.domain && n.domain !== 'ai.onnx')
            throw Error(`onnx: node ${n.name || n.op} is of domain ${n.domain}; only the default domain is read`);
        else if (!OPS.has(n.op))
            throw Error(`onnx: operator ${n.op} (node ${n.name || '?'}) is not read; this interpreter reads ${[...OPS].join(', ')}`);
    const inits = new Map(g.initializers.map(t => [t.name, T(t.dims, t.data)]));
    const inputs = g.inputs.filter(i => !inits.has(i.name)), outputs = g.outputs;
    return {
        opset: model.opset, producer: model.producer,
        inputs: inputs.map(i => ({ name: i.name, dims: i.dims })), outputs: outputs.map(o => ({ name: o.name, dims: o.dims })),
        run(feeds) {
            const vals = new Map(inits);
            for (const i of inputs) {
                const f = feeds[i.name];
                if (f === undefined)
                    throw Error(`onnx: input ${i.name} is not given`);
                const t = Array.isArray(f) || ArrayBuffer.isView(f) ? T(i.dims.map(d => typeof d === 'number' ? d : 1), Float64Array.from(f)) : T(f.dims, Float64Array.from(f.data));
                const want = i.dims.every(d => typeof d === 'number') ? size(i.dims) : null;
                if (want !== null && size(t.dims) !== want)
                    throw Error(`onnx: input ${i.name} has ${size(t.dims)} values, its shape [${i.dims}] ${want}`);
                vals.set(i.name, t);
            }
            const env = name => { const v = vals.get(name); if (!v)
                throw Error(`onnx: ${name} is used before it is made`); return v; };
            for (const n of g.nodes)
                evalNode(n, env).forEach((v, k) => { if (n.outputs[k])
                    vals.set(n.outputs[k], v); });
            return Object.fromEntries(outputs.map(o => [o.name, { dims: env(o.name).dims, data: Float32Array.from(env(o.name).data) }]));
        },
    };
}
