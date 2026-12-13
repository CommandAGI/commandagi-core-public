/**
 * DuckDB's Parquet and JSON readers for the browser, pinned. DuckDB-WASM loads them as extensions, by URL, from an
 * extension repository; the workbench's Content-Security-Policy lets a page fetch from its own origin only, so the
 * bundler copies these files into dist-apps/duckdb/extensions/ and duck.ts names that folder as DuckDB's repository.
 * Each file is fetched once from extensions.duckdb.org into a git-ignored cache and checked against its sha256.
 *
 * VERSION is the DuckDB core that @duckdb/duckdb-wasm (this package's dependency) is built from: an extension of
 * another core does not load. Change both together.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = 'v1.5.1';
/** `<platform>/<name>.duckdb_extension.wasm` → sha256 of its bytes. */
export const FILES = {
    'wasm_eh/parquet.duckdb_extension.wasm': '82dc14353de0d518f5824a799e69aedcc05eea82ff1a8d1814715ecf72bfc951',
    'wasm_eh/json.duckdb_extension.wasm': '29844ad96567fbc1f05ff1d4d99a22c1e6723ba290e2e83f019f1777beb240f6',
    'wasm_mvp/parquet.duckdb_extension.wasm': '625d6db32ca5cecbeb4a27bc700d312d89dc27c9fa948865211ec6f1e386b222',
    'wasm_mvp/json.duckdb_extension.wasm': '44a65c235bcdfd7ec68064db96dabeca12f429229fa3b4bdf6fcb72c3b215351',
};
/** Where fetched files are kept between bundles (git-ignored). */
export const CACHE = fileURLToPath(new URL('./duckdb-extensions/', import.meta.url));
const sha256 = buf => createHash('sha256').update(buf).digest('hex');

async function fetchPinned(url, digest, file) {
    const held = await readFile(file).catch(() => null);
    if (held && sha256(held) === digest)
        return file;
    const res = await fetch(url);
    if (!res.ok)
        throw Error(`${url}: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (sha256(buf) !== digest)
        throw Error(`${url}: sha256 ${sha256(buf)}, pinned ${digest}`);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file + '.part', buf);
    await rename(file + '.part', file);
    return file;
}
/** The repository folder (CACHE/, holding VERSION/<platform>/<file>), every file present and checked; fetches what is missing. */
export async function duckdbExtensions(cache = CACHE) {
    for (const [rel, digest] of Object.entries(FILES))
        await fetchPinned(`https://extensions.duckdb.org/${VERSION}/${rel}`, digest, path.join(cache, VERSION, rel));
    return cache;
}
