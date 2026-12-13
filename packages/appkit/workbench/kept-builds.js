/**
 * MODELS THAT SHIP BUILT. A device's model in `cloud://home/user-commandagi/global` (a machine of the library: `global/devices/<name>/
 * model.3d.tsx` and the kit files it imports) ships with the app, so what the kernel makes of it at a unit's values is
 * the same for every visitor. The bundle builds each model at its definition's values and at every unit's values a
 * facility that ships places it at, once (`packages/applets/3d-design/eval/scripts/kept-builds.ts`, the 3D service's
 * compact build: docs/embeds.md § the build answer), and serves it beside the app as `kept-builds/<digest>.bin`, named
 * by the SHA-256 of the document text the page's store sends its kernel. A page that draws the model (a factory's unit)
 * runs its code as before and asks for that name before its kernel builds anything.
 *
 * A model whose document came out otherwise (a checkout's edit since the bundle) has another digest, no kept build,
 * and is built by the page's kernel, as every model was before: nothing stale is drawn.
 */

import { shippedPath } from '../../domain/world/addresses.js';

/** The folder of the app's files the kept builds are in. */
export const KEPT_BUILDS = 'kept-builds';

/** A model that ships: its address is in `cloud://home/user-commandagi/global` (by either of its names). */
export const ships = address => typeof address === 'string' && /^global\/./.test(shippedPath(address) ?? '');

/**
 * The kept build of the document whose text has the SHA-256 `digest`, as the app's files serve it (`base`: their URL),
 * or null when the bundle kept none.
 */
export async function keptBuild(digest, base = globalThis.__COMMANDAGI_WASM_BASE) {
    if (!base || !/^[0-9a-f]{64}$/.test(digest ?? ''))
        return null;
    const r = await fetch(`${base}/${KEPT_BUILDS}/${digest}.bin`).catch(() => null);
    const bytes = r?.ok ? new Uint8Array(await r.arrayBuffer().catch(() => new ArrayBuffer(0))) : null;
    // A compact build is gzip (`@commandagi/3d-core/build-binary`): a server that answers a missing file with a page is no build.
    return bytes && bytes[0] === 0x1f && bytes[1] === 0x8b ? bytes : null;
}
