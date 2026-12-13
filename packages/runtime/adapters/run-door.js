/**
 * A RUN WRITTEN THROUGH THE PLATFORM'S RUN DOOR (docs/formats.md § a simulation on a thread): a run sink (RunWriter's
 * `write`/`append`) that holds the run folder's files in memory and copies them into the account's Drive through the
 * api worker's `/rt/run/<thread>/files` (routes/rt.ts), on the runtime's embodiment token. A cloud run is a plain folder
 * of ordinary Drive files (docs/worlds-and-runs.md), and this is how the folder a simulation on a thread writes becomes them.
 *
 * Each file is copied whole and CONDITIONALLY, on the version the Drive holds (`expect`), so a run folder's one writer
 * (docs/sync.md § rule 2) cannot replace records another writer made; a refusal (412) is this writer's own earlier copy
 * whose answer was lost, so it is copied again on the version the Drive names. The version map is seeded once per run
 * from the Drive's listing, so a writer started again on a run the Drive holds goes on rather than colliding.
 *
 * While a run goes on, its line files (run.json, stream.json, records, members) are copied every `everyMs`; a growing
 * media file or `data.bin` is copied when the run ends (its run.json says `ended`), because copying it whole every
 * interval costs the square of its length (R2 has no append). A run copied whole after its end leaves memory. A failed
 * copy is said (`log`) and tried again at the next interval: the run keeps recording. One file is one request, so a file
 * past RUN_COPY_MAX is not copied, and the door says so.
 */
/** Most one file one request may carry (api-worker `routes/rt.ts` RUN_FILE_MAX, the same number). */
export const RUN_COPY_MAX = 64 * 1024 * 1024;
const TYPE = { 'run.json': 'application/json', 'stream.json': 'application/json', 'records.jsonl': 'application/x-ndjson', 'members.jsonl': 'application/x-ndjson', 'data.bin': 'application/octet-stream' };
const LINE_FILES = new Set(['run.json', 'stream.json', 'records.jsonl', 'members.jsonl']);
const dec = new TextDecoder();
/**
 * `url`: the door (`<api origin>/rt/run/<thread>/files`). `token`: the runtime's embodiment token. `fetch`: how the door
 * is reached (a Worker's binding to the api worker, or the platform's fetch). → { sink, flush(), close(), copied(runId) }.
 */
export function runDoor({ url, token, fetch: fetchImpl = (...a) => fetch(...a), everyMs = 30000, log = (...a) => console.error(...a) }) {
    const base = url.replace(/\/+$/, ''), auth = { authorization: `Bearer ${token}` };
    /** path → its bytes, as chunks (an append adds one). */
    const files = new Map(), held = new Map(), seeded = new Set(), ended = new Set(), done = new Set();
    let chain = Promise.resolve(), timer = null;
    const runOf = rel => /^runs\/([^/]+)\//.exec(rel)?.[1] ?? null;
    const safe = rel => { if (rel.split('/').some(x => !x || x === '..' || x === '.'))
        throw Error(`unsafe path ${rel}`); return rel; };
    const bytesOf = chunks => { if (chunks.length === 1)
        return chunks[0]; const n = chunks.reduce((s, c) => s + c.byteLength, 0), out = new Uint8Array(n); let at = 0; for (const c of chunks) {
        out.set(c, at);
        at += c.byteLength;
    } chunks.splice(0, chunks.length, out); return out; };
    const sink = {
        async write(rel, bytes) {
            const b = new Uint8Array(bytes);
            files.set(safe(rel), [b]);
            // A run ends when its run.json says so: then its whole folder is copied.
            if (rel.endsWith('/run.json') && /"ended"\s*:/.test(dec.decode(b)))
                ended.add(runOf(rel));
            return { version: null };
        },
        async append(rel, bytes) {
            const chunks = files.get(safe(rel)) ?? [];
            chunks.push(new Uint8Array(bytes));
            files.set(rel, chunks);
            return { size: chunks.reduce((s, c) => s + c.byteLength, 0) };
        }
    };
    async function listHeld(runId) {
        const r = await fetchImpl(`${base}?run=${encodeURIComponent(runId)}`, { headers: auth });
        if (!r.ok)
            throw Error(`the Drive's listing of ${runId} answered ${r.status}${r.status === 404 || r.status === 403 ? ' (is this runtime still admitted to the thread?)' : ''}`);
        const { files: list } = await r.json();
        return new Map(list.map(f => [f.path, f.version ?? null]));
    }
    async function put(rel, bytes) {
        const at = `${base}?path=${encodeURIComponent(rel)}&expect=${encodeURIComponent(held.get(rel) ?? 'absent')}`;
        const send = () => fetchImpl(at, { method: 'PUT', headers: { ...auth, 'content-type': TYPE[rel.split('/').pop()] ?? 'application/octet-stream' }, body: bytes });
        let r = await send();
        if (r.status === 412) {
            const answered = await r.json().catch(() => ({}));
            held.set(rel, answered.version ?? null);
            r = await send();
        }
        if (!r.ok)
            throw Error(`${rel} was refused (${r.status}) ${await r.text().catch(() => '')}`.trim());
        held.set(rel, (await r.json()).version ?? null);
    }
    /** The files of one run, stream.json before its strand's lines (the door reads a strand's direction from it first). */
    const filesOf = runId => [...files.keys()].filter(p => runOf(p) === runId).sort((a, b) => {
        const da = a.slice(0, a.lastIndexOf('/')), db = b.slice(0, b.lastIndexOf('/'));
        if (da !== db)
            return da < db ? -1 : 1;
        return a.endsWith('/stream.json') ? -1 : b.endsWith('/stream.json') ? 1 : a < b ? -1 : 1;
    });
    async function copy(runId, { live }) {
        if (!seeded.has(runId)) {
            for (const [p, v] of await listHeld(runId))
                held.set(p, v);
            seeded.add(runId);
        }
        for (const rel of filesOf(runId)) {
            if (live && !LINE_FILES.has(rel.split('/').pop()))
                continue;
            const bytes = bytesOf(files.get(rel));
            if (bytes.byteLength > RUN_COPY_MAX) {
                log(`[sim] ${rel} is ${bytes.byteLength} bytes, more than one copy takes (${RUN_COPY_MAX}): it is not in the Drive`);
                continue;
            }
            await put(rel, bytes);
        }
    }
    /** Copy what every run has so far: an ended run whole (then it leaves memory), an open one its line files. */
    function flush() {
        chain = chain.then(async () => {
            for (const runId of new Set([...files.keys()].map(runOf).filter(Boolean))) {
                const whole = ended.has(runId);
                try {
                    await copy(runId, { live: !whole });
                    if (whole) {
                        done.add(runId);
                        for (const p of filesOf(runId))
                            files.delete(p);
                    }
                }
                catch (e) {
                    log(`[sim] the run folder ${runId} is not in the Drive yet: ${e.message}`);
                }
            }
        });
        return chain;
    }
    return {
        sink,
        flush,
        /** Copy every interval (a Durable Object's alarm may call `flush` instead). */
        start() { timer ??= setInterval(() => void flush(), everyMs); },
        /** Stop the interval and copy what is left. */
        async close() { clearInterval(timer); timer = null; await flush(); },
        /** Whether a run that ended is whole in the Drive. */
        copied: runId => done.has(runId)
    };
}
