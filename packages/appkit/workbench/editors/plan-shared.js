/**
 * What the test plan view (testplan.js) and the rollout view (rollout.js) share: the code session of the file they
 * open, the host calls they make as the page's person, and the worlds along the file's folder.
 *
 * The file is code (`.testplan.tsx`, `.rollout.tsx`, or `.py` / `.rs`): the shared layer's session loop
 * (dist-apps/code/documents.js `documentSession`) runs it, writes each edit of the view back into it as the smallest
 * change, and runs it again when it changes elsewhere (the host's watch of its folder), so the view shows it.
 */
import { codeDocuments } from '../apps.js';
import { folderHeader } from '../../../runtime/adapters/files.js';
import { address, folderOf } from '../../../domain/world/addresses.js';

const enc = new TextEncoder(), dec = new TextDecoder();
export const dirOf = p => String(p ?? '').split('/').slice(0, -1).join('/');
const join = (...parts) => parts.filter(Boolean).join('/');
const windowToken = () => document.querySelector('meta[name="commandagi-window"]')?.content ?? '';

/** The address of `path` in the editor's source, or null for a source with no address. */
export function addressIn(ctx, path) {
    try {
        return ctx.source?.id && path !== null ? address(ctx.source.id, path) : null;
    }
    catch {
        return null;
    }
}

/**
 * Open the file's code session. `on`: { shown() → the document shown now, outside(doc) (a change from elsewhere, run),
 * refused(reason, declaredDoc), problem(message | null) }. → { session, doc, stop }.
 */
export async function openCode(ctx, file, on) {
    const m = await codeDocuments(), path = ctx.path ?? file.path;
    let version = file.version ?? null;
    const io = {
        read: async () => {
            const r = await ctx.source.read(path).catch(() => null);
            version = r?.version ?? null;
            return r ? dec.decode(r.bytes) : null;
        },
        write: async next => {
            const r = await ctx.source.write(path, enc.encode(next), { expect: version });
            version = r?.version ?? null;
        },
        // What the file imports (a scout's `./workloads/*.ts`), by its path in the drive: a run is given its imports, it
        // reads none (code/imports.ts). An import stays in the file's drive.
        importText: async at => {
            if (at.startsWith('..'))
                return null;
            const r = await ctx.source.read(at).catch(() => null);
            return r ? dec.decode(r.bytes) : null;
        },
        ...(typeof ctx.source?.watch === 'function' ? {
            watchFile: (onChange, imported = () => []) => ctx.source.watch(({ paths = [], more = false }) => { if (more || paths.includes(path) || imported().some(p => paths.includes(p))) onChange(); }, { path: dirOf(path) }),
        } : {}),
    };
    const session = m.documentSession(path, io, {
        shown: on.shown,
        onOutside: declared => on.outside(declared?.doc ?? null),
        onRefused: (reason, _edited, declared) => on.refused(reason, declared?.doc ?? null),
        onProblem: message => on.problem(message),
    });
    const doc = await session.open();
    const stop = session.watch();
    // `declare`: what any code file declares ({ format, document }), an ontology document or not (a company).
    return { session, doc, stop, run: (p, text) => m.runCodeDocument(p, text), declare: async (p, text) => (await m.runInWorker({ path: p, source: text, inputs: {} })).document ?? null };
}

/** A POST to this computer's host as the page's person, about the folder `folder` (an address). → { ok, status, json }. */
export async function hostPost(url, body, folder) {
    try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': windowToken(), ...folderHeader(folder) }, body: JSON.stringify(body) });
        return { ok: r.ok, status: r.status, json: await r.json().catch(() => ({})) };
    }
    catch (e) {
        return { ok: false, status: 0, json: { error: e.message } };
    }
}

/**
 * The worlds along the file's folder: `<folder>/worlds/<name>/world.tsx` in its folder and in every folder above it,
 * nearest first, each run as code. → [{ path, address, name, kind, units }].
 */
export async function worldsAlong(ctx, run) {
    const out = [];
    let d = dirOf(ctx.path);
    for (;;) {
        const entries = await ctx.source.list(join(d, 'worlds')).catch(() => []);
        for (const e of entries.filter(x => x.kind === 'directory').sort((a, b) => a.name.localeCompare(b.name))) {
            const path = join(d, 'worlds', e.name, 'world.tsx');
            const f = await ctx.source.read(path).catch(() => null);
            if (!f)
                continue;
            const doc = await run(path, dec.decode(f.bytes)).then(r => r.doc, () => null);
            if (doc)
                out.push({ path, address: addressIn(ctx, path), name: doc.name ?? e.name, units: doc.units ?? [] });
        }
        if (!d)
            break;
        d = dirOf(d);
    }
    return out;
}

/** The ref the file at `fromPath` holds for `toPath` (both paths of one source). */
export function refBetween(fromPath, toPath) {
    const here = dirOf(fromPath).split('/').filter(Boolean), there = toPath.split('/').filter(Boolean);
    let i = 0;
    while (i < here.length && i < there.length - 1 && here[i] === there[i])
        i++;
    return [...here.slice(i).map(() => '..'), ...there.slice(i)].join('/');
}

/** The folder the host acts in for this file: the file's own (the page's x-commandagi-folder). */
export const folderFor = (ctx, path) => { const a = addressIn(ctx, path); return a ? folderOf(a) : null; };

/** Replace an element's children, leaving out the parts that are not there. */
export const put = (el, ...kids) => el.replaceChildren(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));

/** A number field's value: a number, or undefined when it is empty. */
export const numberOf = v => { const t = String(v ?? '').trim(); if (!t) return undefined; const n = Number(t); return Number.isFinite(n) ? n : undefined; };
