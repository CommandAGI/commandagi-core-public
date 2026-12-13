/**
 * THE ENGINEERING JOB'S HOST FUNCTIONS (docs/next/serverless.md § B, one implementation, two edges): the work of a
 * job that needs this computer's programs and files: the KiCad libraries, the code sandbox, the layout loop, KiCad's
 * command line, mpy-cross, the 3D design service. The agents call them by name through their edge
 * (`edge.host(name, args)`); on a computer the edge calls them here, in this process; in the Workflow each call runs
 * in the `HostTools` container (deployments/platform/cloudflare/engineering-worker/host), which runs this same file on
 * the job's folder at `/job`. Paths in `args` are paths of the job's folder; each function writes only in it.
 *
 * A function's answer is JSON. `say` gets the lines a function says while it runs (the job's progress).
 */
export const HOST = {
    'electronics.part': async ({ symbol, footprint, id }) => {
        const [{ partCode }, { kicadSource }] = await Promise.all([import('./electronics.mjs'), import('./kicad-library.mjs')]);
        return partCode({ symbol: symbol ?? undefined, footprint, id: id ?? undefined }, kicadSource());
    },
    'electronics.library': async ({ query }) => {
        const [{ kicadLibraryAnswer }, { kicadSource }] = await Promise.all([import('../../domain/world/kicad-refs.js'), import('./kicad-library.mjs')]);
        return kicadLibraryAnswer(query, kicadSource());
    },
    'electronics.parts': async ({ query, limit }) => (await import('./electronics.mjs')).jlcParts().search(String(query ?? ''), Number(limit ?? 10)),
    'electronics.lcsc': async ({ lcsc }) => (await (await import('./electronics.mjs')).jlcParts().byLcsc(String(lcsc ?? ''))) ?? { lcsc, found: false },
    'electronics.gate': async ({ folder }) => (await import('./electronics.mjs')).gate(folder),
    'electronics.boardStart': async ({ folder }, { say }) => (await import('./electronics.mjs')).boardStart(folder, { say }),
    'electronics.candidate': async ({ folder, ...options }, { say }) => (await import('./electronics.mjs')).layoutCandidate(folder, { ...options, say }),
    'electronics.finishFrom': async ({ folder, record, candidate, judgeFirst = false }, { say }) => (await import('./electronics.mjs')).finishFrom(folder, { record, candidate, judgeFirst, say }),
    'firmware.prepare': async ({ folder }) => {
        const { folder: fw, target, pins } = await (await import('./firmware-writer.mjs')).prepare(folder);
        return { folder: fw, target, pins };
    },
    'firmware.gate': async ({ folder, keep = true }) => (await import('./firmware-writer.mjs')).gate(folder, { keep }),
    // The mechanical engineer's tools (./mech-engineer.mjs `MECH_HOST`): its loop is ./mech-agent.mjs, on the edge.
    'mechanical.board': a => mech('mechanical.board', a),
    'mechanical.start': a => mech('mechanical.start', a),
    'mechanical.tool': (a, { say }) => mech('mechanical.tool', { ...a, log: say }),
    'mechanical.views': a => mech('mechanical.views', a),
    'mechanical.end': (a, { say }) => mech('mechanical.end', { ...a, log: say }),
    'body.step': async ({ modular, folder, stem, style = null, preview = false }, { say }) => (await import('./mechanical.mjs')).bodyStep({ modular, folder, stem, style, preview, say }),
    /** The board's row of the price book, from its own record (./price-rows.mjs), added to `priceRows`. */
    'price.boardRow': async ({ result, creation, name, board, by, priceRows }) => {
        const { boardPartNumber, boardRow, addRow } = await import('./price-rows.mjs');
        const row = boardRow({ result, partNumber: boardPartNumber(creation), name, board, by });
        if (row.refused)
            return { refused: row.refused };
        await addRow(priceRows, row);
        return { partNumber: row.part_number, name: row.name };
    },
};

/**
 * A mechanical host function with what it needs here: the 3D design service this host reaches (in the container the
 * engineering worker's, by COMMANDAGI_THREED_URL; no process is started for it), and the job door's quotes.
 */
async function mech(name, { door, token, ...a }) {
    const [{ MECH_HOST, checkoutRoot }, { createThreeDService }] = await Promise.all([import('./mech-engineer.mjs'), import('./threed.mjs')]);
    const threeD = name === 'mechanical.board' ? null : createThreeDService({ root: checkoutRoot() });
    const quote = door ? async needs => {
        const r = await fetch(`${door}/quotes`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ needs }) });
        const b = await r.json().catch(() => ({}));
        if (!r.ok)
            throw Error(`the job's door answered the quotes ${r.status}: ${b.detail ?? b.error ?? ''}`);
        return b;
    } : null;
    try {
        return await MECH_HOST[name]({ ...a, ...(threeD ? { service: await threeD.ensure() } : {}), quote });
    }
    finally {
        threeD?.close();
    }
}

/** One host function, by its name. */
export async function runHost(name, args, { say = () => { } } = {}) {
    const fn = HOST[name];
    if (!fn)
        throw Error(`no host function ${name}`);
    return fn(args ?? {}, { say });
}
