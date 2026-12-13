/**
 * THE SCENE A DESIGN'S RUN STEPS ON THIS HOST, BUILT AS THE PAGE BUILDS IT (docs/formats.md § a 3D document's units;
 * docs/fpv-walker.md § how an agent walks). The document's code runs and the files it places are read beside it, as
 * every 3D tool reads them (the operation tools' `threeDBuildRequest`); the 3D kernel's `sim` op (the 3D design service,
 * packages/applets/3d-design/eval/src/sim.ts `simSpecFromDoc`) builds its bodies and compiles them with its declared
 * scene and the scenes its placed files bring (`<externalPart … scene />`), by the one compiler the editor calls. So a
 * walk file's floor, its walked file's bench and the walked file's people are all in the scene the host steps.
 *
 * Where no place runs the kernel (the 3D design service is not installed here and the account is not signed in), the
 * build is refused by name, with the command that installs it: nothing steps a person over a floor it lacks.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeSandboxDir, hostRunner } from './code.mjs';
import { driveReader } from './drive-reader.mjs';
import { isAddress, nameOf, parseAddress, resolveRef } from '../../domain/world/addresses.js';

/** The command that installs the 3D design service on this computer. */
export const THREED_INSTALL = 'commandagi threed install';
const refuse = (message, status = 422) => Object.assign(Error(message), { status });
let tools = null;
/** The operation tools of this installation's code sandbox (scripts/workbench/bundle.mjs), loaded once. */
const operationTools = () => tools ??= import(pathToFileURL(path.join(codeSandboxDir(), 'operation-tools.js')).href).then(m => {
    m.useHost(hostRunner());
    return m;
}, e => {
    tools = null;
    throw refuse(`the operation tools are not built here (pnpm workbench:bundle): ${e.message}`, 503);
});

/**
 * `here` (./here.mjs): the drives this host reads; `kernel(route, body)`: the 3D kernel as this host places it
 * (./backend.mjs `kernel`, `kernels.3d.place`). → build(address) → { scene, bodies, unmapped }: the design's scene with
 * its built bodies, in the scene format (its people still `robots`: the engine places them as their bodies).
 */
export function designBuilder({ here, kernel }) {
    return async function build(address) {
        const bytesAt = a => { const at = parseAddress(a); return driveReader(here, at.drive).bytes(at.path); };
        const bytes = await bytesAt(address);
        if (bytes === null)
            throw refuse(`no file ${address}`, 404);
        // A file the document names: a ref from its folder, or an address (a shipped walked file, a definition).
        const read = rel => bytesAt(isAddress(rel) ? rel : resolveRef(address, rel));
        const { threeDBuildRequest } = await operationTools();
        let request;
        try {
            request = await threeDBuildRequest(nameOf(address), bytes, read);
        }
        catch (e) {
            throw refuse(`${address} does not read as a 3D document: ${e.message}`, 422);
        }
        try {
            const out = await kernel('/sim', { ...request, phase: 'simulation' });
            if (!out?.scene)
                throw refuse(`${address}: the 3D kernel compiled no scene`, 502);
            return { scene: out.scene, bodies: out.bodies ?? 0, unmapped: out.unmapped ?? [] };
        }
        catch (e) {
            if (e.status === 503 || e.answer?.error === 'kernel_unavailable')
                throw refuse(`${address}: its run steps the bodies the document builds (its floor, its benches, the files it places), which the 3D design service builds, and no place ran it (${e.message}). Install it on this computer: ${THREED_INSTALL}`, 503);
            if (e.answer?.error === 'build_failed')
                throw refuse(`${address} does not build whole, so its run would step what stands on a body it lacks: ${e.message}`, 422);
            throw e.status ? e : refuse(`${address}: the 3D kernel did not compile its scene: ${e.message}`, 502);
        }
    };
}
