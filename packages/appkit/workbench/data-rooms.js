// The data rooms a person's own Drive can link (docs/shares.md § a data room). A company file lives by convention at the
// Drive's root or in `companies/<name>/` (docs/organization.md); both are listed one level deep, never walked: a Drive
// holds millions of entries and a walk of it would hang the page.
export const COMPANY_CODE = /\.company\.(tsx|jsx)$/i;
/** `companies/` is listed, then at most this many of its folders. */
export const COMPANY_FOLDERS_MAX = 40;

/** The paths of the company files at the root and in `companies/<name>/`: 2 list calls, plus one per company folder. */
export async function companyFiles(source) {
    const found = [];
    const take = entries => { for (const e of entries) if (e.kind !== 'directory' && COMPANY_CODE.test(e.name ?? e.path)) found.push(e.path); };
    take(await source.list('').catch(() => []));
    const folders = (await source.list('companies').catch(() => [])).filter(e => e.kind === 'directory').slice(0, COMPANY_FOLDERS_MAX);
    for (const f of folders)
        take(await source.list(f.path).catch(() => []));
    return found;
}

/**
 * The `<DataRoom>`s of a company file that have not ended, by name; none for any other file or a code that does not run.
 * `run(input)` is the code sandbox's `runInWorker`; a company file runs to `{ document: { format: 'company', document } }`.
 */
export async function openDataRooms(source, path, run) {
    if (!COMPANY_CODE.test(path))
        return [];
    try {
        const text = new TextDecoder().decode((await source.read(path)).bytes);
        const today = new Date().toISOString().slice(0, 10);
        const out = (await run({ path, source: text, inputs: {} })).document;
        const rooms = out?.format === 'company' ? out.document?.finance?.dataRooms ?? [] : [];
        return rooms.filter(r => r?.name && (!r.expires || r.expires >= today)).map(r => r.name);
    }
    catch {
        return [];
    }
}

/** Each company file of `source`'s account with its open rooms; only the files found run. */
export async function dataRoomChoices(source, run) {
    const out = [];
    for (const path of await companyFiles(source)) {
        const rooms = await openDataRooms(source, path, run);
        if (rooms.length)
            out.push({ account: source.account, path, rooms });
    }
    return out;
}
