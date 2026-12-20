/**
 * The local `slicer` kernel (docs/local-platform.md § kernels, docs/engineering.md § manufacturability): PrusaSlicer
 * behind the kernel contract, from `deployments/workloads/kernels/slicer` (the same service and image the platform runs
 * in the engineering worker's `Slicer` container). This host runs it on loopback (./kernel-service.mjs), started on first use and stopped with the host,
 * so `fab_slice`, `commandagi slicer slice` and the 3D app's slicing mode slice with no network. Which one, first
 * found wins:
 *
 *   COMMANDAGI_SLICER_URL + COMMANDAGI_SLICER_TOKEN   one run elsewhere, used as it is
 *   native        `prusa-slicer` on the PATH: the service's main.mjs runs here with this Node, on its config bundles
 *   the image     `commandagi-slicer:<hash of the service's files>`, built by `commandagi slicer install` (docker
 *                 build of the service's Dockerfile, then its selfcheck in the image: slices for the Ender-3 V3 SE);
 *                 Docker assigns its loopback port
 *
 * The printer is a device definition's `process.print` (`slicerPrinter`): an FDM printer's slice is G-code, a resin
 * printer's (`technology: "sla"`) PrusaSlicer's SL1 layer archive with its layers, resin and time. A slicing setup in
 * code (`<name>.slice.tsx`, docs/formats.md § machine jobs) names the mesh, the profile, its overrides and the unit it
 * runs on (`sliceSetup`). PrusaSlicer is an AGPL program that runs as its own process on files; nothing of it is
 * linked here.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildImage, createKernelService, kernelTransport, outputBuffer, ownEnv } from './kernel-service.mjs';
import { evaluateCodePart } from './code.mjs';

/** Where the service is, relative to an installation's root (the Dockerfile's build context is that root). */
const SERVICE = path.join('deployments', 'workloads', 'kernels', 'slicer');
/** The service's folder in an installation (the repo root, core submodule, or staged host tree). */
export const slicerDir = root => {
    const nested = path.join(root, 'core', SERVICE);
    return existsSync(nested) ? nested : path.join(root, SERVICE);
};

/** The files that make the image: its source, its Dockerfile and its config bundles. */
const imageFiles = dir => [
    ...readdirSync(dir).filter(f => f.endsWith('.mjs') || f === 'Dockerfile' || f === 'package.json').sort(),
    ...readdirSync(path.join(dir, 'config')).filter(f => f.endsWith('.ini') || f.endsWith('.py')).sort().map(f => path.join('config', f)),
];

/** The image's tag: a hash of the service's files, so a changed bundle is a new image and never a stale one. */
export function slicerImageTag(dir) {
    const h = createHash('sha256');
    for (const f of imageFiles(dir))
        h.update(f).update(readFileSync(path.join(dir, f)));
    return `commandagi-slicer:${h.digest('hex').slice(0, 12)}`;
}

/** How this computer can run the slicer: 'native', 'image', or null (with why not). */
export function slicerRuntime({ dir, spawnSyncImpl = spawnSync, env = process.env }) {
    if (!existsSync(path.join(dir, 'main.mjs')))
        return { via: null, reason: `the slicer is not in this installation (${dir})` };
    const ok = (cmd, args) => { const r = spawnSyncImpl(cmd, args, { env, stdio: 'ignore', timeout: 20000 }); return r.status === 0; };
    if (ok('prusa-slicer', ['--help']))
        return { via: 'native' };
    const tag = slicerImageTag(dir);
    if (ok('docker', ['image', 'inspect', tag]))
        return { via: 'image', tag };
    return { via: null, reason: `the local slicer is not installed: run \`commandagi slicer install\` (it builds ${tag} with docker), install PrusaSlicer (prusa-slicer on the PATH), or set COMMANDAGI_SLICER_URL + COMMANDAGI_SLICER_TOKEN` };
}

/**
 * Build the slicer's image (`commandagi slicer install`). Its Dockerfile copies the service by its path from the
 * installation's root, so the build context is a folder with only that path in it, not the whole tree. Then its
 * selfcheck slices for the Ender-3 V3 SE in the image it built (the Dockerfile runs no Node: it is built for amd64
 * under emulation too). → { tag } or throws.
 */
export async function installSlicer({ root, spawnImpl = spawn, output = process.stdout } = {}) {
    const dir = slicerDir(root), tag = slicerImageTag(dir), context = mkdtempSync(path.join(os.tmpdir(), 'commandagi-slicer-'));
    try {
        cpSync(dir, path.join(context, SERVICE), { recursive: true, filter: src => !/__pycache__/.test(src) });
        const built = await buildImage({ tag, context, dockerfile: path.join(context, SERVICE, 'Dockerfile'), spawnImpl, output });
        const check = spawnSync('docker', ['run', '--rm', '--network', 'none', built.tag, 'node', 'selfcheck.mjs'], { encoding: 'utf8', timeout: 600000 });
        if (check.status !== 0)
            throw Error(`the slicer's selfcheck failed in ${built.tag}: ${(check.stderr || check.stdout || '').trim().split('\n').slice(-5).join(' ')}`);
        return built;
    }
    finally {
        rmSync(context, { recursive: true, force: true });
    }
}

/** A service of createSlicerService as a transport of the kernel contract. */
export const slicerTransport = (service, fetchImpl) => kernelTransport(service, 'slicer', fetchImpl);

/** { describe(), ensure() → { url, token }, stop(), close() }, as the fea kernel (./fea.mjs). */
export function createSlicerService({ root, env = process.env, dir = slicerDir(root), spawnImpl = spawn, spawnSyncImpl = spawnSync, fetchImpl = fetch, startTimeoutMs = 60000, log = () => { }, output } = {}) {
    return createKernelService({
        name: 'slicer',
        configured: env.COMMANDAGI_SLICER_URL && env.COMMANDAGI_SLICER_TOKEN ? { url: env.COMMANDAGI_SLICER_URL.replace(/\/$/, ''), token: env.COMMANDAGI_SLICER_TOKEN } : null,
        runtime: () => slicerRuntime({ dir, spawnSyncImpl, env }),
        native: (port, token) => ({ command: process.execPath, args: [path.join(dir, 'main.mjs')], cwd: dir, env: { ...ownEnv(env), SLICER_TOKEN: token, PORT: String(port), SLICER_CONFIG_DIR: path.join(dir, 'config') + path.sep } }),
        image: { port: 8092, env: token => ({ SLICER_TOKEN: token }) },
        spawnImpl, spawnSyncImpl, fetchImpl, startTimeoutMs, log, output,
    });
}

/**
 * The platform's slicing route's query names of the overrides (`/fab/slice?profile=…&layerHeight=…`: the 3D app's
 * `sliceRequestPath`, packages/domain/fab/src/slice/slice-params.ts, and the api worker's `sliceOverridesFromQuery`),
 * each to its override's name and kind.
 */
const SLICE_QUERY = Object.freeze({ layerHeight: ['layerHeightMm', Number], infill: ['infillPct', Number], nozzleTemp: ['nozzleTempC', Number], bedTemp: ['bedTempC', Number], perimeters: ['perimeters', Number], solidLayers: ['solidLayers', Number], speed: ['speedMmPerSec', Number], nozzleDiameter: ['nozzleDiameterMm', Number], supports: ['supports', v => v === '1' || v === 'true'], brim: ['brim', v => v === '1' || v === 'true'] });

/**
 * A slicing route's query → the kernel's params { profile?, overrides, printer? }. `printer` is the printer the page
 * read from the setup's device definition (`slicePrinterOf`, packages/domain/fab/src/slice/slice-params.ts), as JSON;
 * one that is not a printer throws, with `status` 400.
 */
export function sliceParamsFromQuery(query) {
    const overrides = {};
    for (const [q, [name, read]] of Object.entries(SLICE_QUERY))
        if (query.has(q))
            overrides[name] = read(query.get(q));
    let printer = null;
    if (query.has('printer')) {
        try {
            printer = JSON.parse(query.get('printer'));
        }
        catch {
            printer = null;
        }
        if (!printer || typeof printer !== 'object' || typeof printer.name !== 'string' || !Array.isArray(printer.slicer_bundles) || !printer.slicer_bundles.length || !printer.slicer_bundles.every(b => typeof b === 'string'))
            throw Object.assign(Error('printer is { name, build_mm, nozzle_mm, slicer_bundles }: a device definition\'s process.print'), { status: 400 });
    }
    return { ...(query.get('profile') ? { profile: query.get('profile') } : {}), overrides, ...(printer ? { printer } : {}) };
}

/**
 * The platform's slicer as the slicer kernel's `cloud` place: the contract's `slice` sent to its `/fab/slice` route
 * (`post(route, stlBytes)` → Response, as the signed-in account), with the printer asked (`?printer=`). A slicer that
 * answers for another printer (an image built before it took `printer`) is refused (502 `wrong_printer`), never passed
 * on as the asked printer's G-code.
 */
export function platformSlicer(post) {
    return async (route, request) => {
        if (request === null)
            return { status: 200, body: { kernel: 'slicer', build: null } };
        if (route !== '/v1/slice')
            return { status: 404, body: { error: `no op ${route.slice(4)}` } };
        const { profile, overrides = {}, printer } = request.params ?? {};
        const q = new URLSearchParams();
        if (profile)
            q.set('profile', profile);
        for (const [key, [name]] of Object.entries(SLICE_QUERY))
            if (overrides[name] !== undefined)
                q.set(key, typeof overrides[name] === 'boolean' ? (overrides[name] ? '1' : '0') : String(overrides[name]));
        if (printer)
            q.set('printer', JSON.stringify(printer));
        const r = await post(`/fab/slice?${q}`, Buffer.from(request.inputs.stl.bytes, 'base64'));
        const out = await r.json().catch(() => null);
        if (out?.status === 'unconfigured')
            throw Object.assign(Error(`the platform's slicer is not configured${out.detail ? `: ${out.detail}` : ''}`), { absent: true });
        if (!r.ok || out?.status !== 'ok' || typeof out.gcode !== 'string')
            return { status: r.ok ? 502 : r.status, body: { error: out?.error ?? 'slice_failed', reason: out?.reason ?? out?.detail ?? out?.error ?? `the platform's slicer answered ${r.status}`, ...(out?.problems ? { problems: out.problems } : {}) } };
        if (printer && out.printer !== printer.name)
            return { status: 502, body: { error: 'wrong_printer', reason: `the platform's slicer sliced for ${out.printer ?? out.machineProfile ?? 'another printer'}, not the ${printer.name}` } };
        const bytes = Buffer.from(out.gcode, 'utf8');
        const { gcode: _g, status: _s, ...result } = out;
        return { status: 200, body: { outputs: { gcode: { id: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.toString('base64') } }, result } };
    };
}

/** A slicer kernel's answer in the shape of the platform's slicing route (what the 3D app's slicing mode reads). */
export function sliceRouteAnswer(out) {
    if (out.status === 200 && out.body.outputs?.gcode?.bytes)
        return { status: 200, body: { status: 'ok', gcode: outputBuffer(out.body.outputs.gcode).toString('utf8'), ...out.body.result, ran: out.body.ran } };
    if (out.status === 503)
        return { status: 503, body: { status: 'unconfigured', detail: out.body.reason ?? out.body.detail ?? out.body.error } };
    if (out.body?.problems)
        return { status: 400, body: { error: 'bad_slice_params', problems: out.body.problems } };
    return { status: out.status >= 400 ? out.status : 502, body: { status: 'failed', reason: out.body?.reason ?? out.body?.detail ?? out.body?.error ?? `HTTP ${out.status}` } };
}

const THREED = /\.3d\.(tsx|jsx|py|rs)$/i;

/**
 * A 3D document in code as binary STL: tessellated by the 3D kernel and written by the operation tool `threed_export`
 * (what `commandagi threed export --format stl` writes). `file`, `read`, `kernel`, `tools`: as sliceFile's.
 */
export async function meshStl({ file, read, kernel, tools }) {
    const exporter = (await tools()).find(t => t.name === 'threed_export');
    if (!exporter)
        throw Error('the operation tools bundle has no threed_export (pnpm workbench:bundle)');
    const io = { read, siblings: async () => [], list: async () => [], files: async () => [], kernel, pdfEngine: async () => { throw Error('no PDF engine here'); } };
    const out = await exporter.run(file, { format: 'stl' }, io);
    if (out.error || !out.writes?.[0])
        throw Object.assign(Error(`${file.name} was not tessellated: ${out.result?.error ?? 'no mesh'}${out.result?.detail?.failures ? ` (${out.result.detail.failures.map(f => f.message ?? f.feature).join('; ')})` : ''}`), { status: 422 });
    return out.writes[0].bytes;
}

/**
 * Slice a file of this computer: an STL as it is, or a 3D document in code, tessellated by the 3D kernel and written as
 * STL by the operation tool `threed_export` (the same mesh `commandagi threed export --format stl` writes).
 *
 *   file       { name, bytes }: the file's name (its extension decides) and bytes
 *   read       (ref) → bytes | null: a file beside it (the files an assembly places)
 *   kernel     (route, body) → result: the 3D kernel, placed (./backend.mjs `kernel`, or the CLI's own service)
 *   tools      the operation tools (./threed-cli.mjs `loadDocumentTools`), for a 3D document
 *   slice      (op, files, params) → { status, body }: the slicer kernel, placed
 *   params     { profile?, overrides?, printer? }
 *
 * → { gcode, stl, result, ran } (a resin printer: { sl1, stl, result, ran }, the archive's bytes); throws the refusal's
 * reason, with `status`.
 */
export async function sliceFile({ file, read, kernel, tools, slice, params }) {
    let stl;
    if (/\.stl$/i.test(file.name))
        stl = file.bytes;
    else if (THREED.test(file.name))
        stl = await meshStl({ file, read, kernel, tools });
    else
        throw Object.assign(Error(`${file.name} is not a mesh or a 3D document: slice an .stl or a .3d.tsx (.3d.py, .3d.rs), or run a slicing setup (.slice.tsx)`), { status: 400 });
    const out = await slice('slice', { stl }, params);
    if (out.status !== 200)
        throw Object.assign(Error(out.body?.reason ?? out.body?.detail ?? out.body?.error ?? `the slicer answered ${out.status}`), { status: out.status, answer: out.body });
    if (out.body.outputs.sl1)
        return { sl1: new Uint8Array(outputBuffer(out.body.outputs.sl1)), stl, result: out.body.result, ran: out.body.ran };
    return { gcode: outputBuffer(out.body.outputs.gcode).toString('utf8'), stl, result: out.body.result, ran: out.body.ran };
}

/** A slicing setup in code. */
export const SLICE_SETUP = /\.slice\.(tsx|jsx|py|rs)$/i;

/**
 * What a slicing setup (`<name>.slice.tsx`, .py, .rs) declares: { profile, params, source?, design?, spool?, machine? }
 * (the SDK's `<slice>`, docs/formats.md § machine jobs). `read(rel)` → a file's text beside it. Throws when the file
 * does not run or declares another document.
 */
export async function sliceSetup(rel, read) {
    const result = await evaluateCodePart({ rel, read, ir: true });
    const run = result.runs[0];
    if (run?.error)
        throw Object.assign(Error(`${rel}: ${run.error}`), { status: 422 });
    if (run?.document?.format !== 'slice')
        throw Object.assign(Error(`${rel} declares ${run?.document?.format ?? 'no document'}, not a slicing setup (<slice>)`), { status: 422 });
    const setup = run.document.document;
    if (!setup.source?.fileId && !setup.design?.fileId)
        throw Object.assign(Error(`${rel} names no mesh to slice: a <source fileId> (an STL) or a <design fileId> (a 3D document)`), { status: 422 });
    return setup;
}

/** The file a setup slices: its mesh (`source`), else the 3D document it names (`design`), as a ref from the setup. */
export const setupMesh = setup => setup.source?.fileId ?? setup.design.fileId;

/**
 * The printer a slice is made for, from a device definition (`readDevice`'s answer): its name and its
 * `process.print` (build_mm, nozzle_mm, slicer_bundles). Throws when the definition declares no print process or no
 * slicer bundle: a slice is never made for a guessed machine.
 */
export function slicerPrinter(definition, ref = 'the device') {
    const print = definition?.process?.print;
    if (!print || typeof print !== 'object')
        throw Error(`${ref} declares no print process (process.print in its definition)`);
    if (!Array.isArray(print.slicer_bundles) || !print.slicer_bundles.length)
        throw Error(`${ref} names no slicer bundle (process.print.slicer_bundles)`);
    if (print.technology === 'sla')
        return { name: definition.name ?? ref, technology: 'sla', build_mm: print.build_mm, slicer_bundles: print.slicer_bundles };
    return { name: definition.name ?? ref, build_mm: print.build_mm, nozzle_mm: print.nozzle_mm, slicer_bundles: print.slicer_bundles };
}
