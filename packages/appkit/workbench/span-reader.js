/**
 * THE EDIT PATH'S SPANS, GATHERED (docs/research/3d-performance.md § the whole edit path measured). Each realm records
 * into its own ring (`packages/domain/world/spans.js`): the page, each worker of the page's kernel, each code lane's
 * worker, the local host and the 3D service it runs. This reads every ring a page can reach, the page's own, its
 * kernel's workers (page-kernel.js `spans`), the code lanes' (docs/code-sandbox.md § the lanes' spans) and the host's
 * with its service's (`GET /backend/kernels/3d/spans`), and puts them in one timeline, edit by
 * edit (`timeline`, by revision). The answer is plain JSON: an eval script or a journey saves it as it is.
 *
 * `on` turns every recorder on (true) or off (false) after the read; a first read with `on: true` starts a recording,
 * and the next one takes it. `globalThis.__commandagiSpans` is this function, for a journey and the console.
 */
import { drain, spans, timeline } from '../../domain/world/spans.js';

export async function readSpans({ on, pageKernel = globalThis.__COMMANDAGI_PAGE_KERNEL, codeLanes = globalThis.__COMMANDAGI_CODE_LANES, fetchImpl = (...a) => fetch(...a), token = () => globalThis.document?.querySelector('meta[name="commandagi-window"]')?.content ?? '' } = {}) {
    const drains = [drain('page', spans, on)];
    if (pageKernel?.spans)
        drains.push(...await pageKernel.spans({ on }));
    // The code lanes' workers (`@commandagi/document/code` warm.ts laneSpans): each file's run, open and step.
    if (codeLanes?.spans)
        drains.push(...await codeLanes.spans({ on }));
    // A page with no local host (the static build) has no host ring: its answer is not JSON, or no answer.
    try {
        const r = await fetchImpl(`/backend/kernels/3d/spans${typeof on === 'boolean' ? `?on=${on ? 1 : 0}` : ''}`, { headers: { 'x-commandagi-window': token() } });
        if (r.ok)
            drains.push(...((await r.json()).drains ?? []));
    }
    catch {
        // No host: the page's rings are all there is.
    }
    return { drains: drains.map(({ records: _r, ...d }) => ({ ...d, records: _r.length })), ...timeline(drains) };
}

globalThis.__commandagiSpans = readSpans;
