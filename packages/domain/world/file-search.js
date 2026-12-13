/**
 * FILE SEARCH BY MEANING (docs/system-one.md § file search): find the passages of a folder's files that answer a
 * question in plain words, when the name to grep for is not known yet. The search is sgrep
 * (github.com/context-dot-dev/sgrep, MIT): ripgrep lists the files, static embeddings (one learned vector for each
 * token, averaged: no transformer pass, no model server, no key) and BM25 rank the passages. It runs on this computer.
 *
 * This file is the grammar: the tool, the command line, and how the answer is read. The run is the host's
 * (packages/runtime/local-host/file-search.mjs). Pure.
 *
 * A rank is not proof that a passage does what the question says: read the passage.
 */
export const FILE_SEARCH = Object.freeze({
    bin: 'sgrep', needs: 'rg', version: '0.3.0',
    install: 'cargo install --git https://github.com/context-dot-dev/sgrep --locked (Rust 1.90 or later), and ripgrep (rg) on PATH',
    // The first search downloads one static embedding model (32 to 34 MB) and code parsers from Hugging Face.
    kinds: Object.freeze(['auto', 'code', 'text']), maxCount: 20, maxQuery: 500,
});

export const FILE_SEARCH_TOOL = Object.freeze({
    name: 'search_files',
    description: `Find passages in a folder's files by meaning: ask in plain words ("where is a failed payment retried") and get the file, the line range and the text of each passage, best first. It runs on this computer with a small local model: no key, no cost, nothing leaves the computer after the model's first download. Use it when you do not know a name to search for; for a known name or exact text, read or grep. A rank is not proof: read the passage. It follows ripgrep's ignore rules and skips hidden and binary files.`,
    inputSchema: {
        type: 'object',
        properties: {
            query: { type: 'string', description: 'what to find, in plain words' },
            path: { type: 'string', description: 'the folder to search: an address, an absolute path, or a path relative to the call\'s folder (default: the call\'s folder)' },
            count: { type: 'integer', minimum: 1, maximum: FILE_SEARCH.maxCount, description: 'how many passages (default 5)' },
            kind: { type: 'string', enum: [...FILE_SEARCH.kinds], description: 'code or text embeddings (default auto: text when every candidate file is prose)' },
        },
        required: ['query'],
        additionalProperties: false,
    },
});

/** The search a caller asked for, checked: { query, count, kind }. */
export function validateSearch({ query, count = 5, kind = 'auto' } = {}) {
    if (typeof query !== 'string' || !query.trim() || query.length > FILE_SEARCH.maxQuery) throw Error(`query is text of at most ${FILE_SEARCH.maxQuery} characters`);
    if (!Number.isInteger(count) || count < 1 || count > FILE_SEARCH.maxCount) throw Error(`count is a whole number from 1 to ${FILE_SEARCH.maxCount}`);
    if (!FILE_SEARCH.kinds.includes(kind)) throw Error(`kind is one of ${FILE_SEARCH.kinds.join(', ')}`);
    return { query: query.trim(), count, kind };
}

/** sgrep's arguments for one search of the current directory. `--` ends the options: a query may start with a dash. */
export const searchArgs = ({ query, count, kind }, cacheDir) => ['--json', '-n', String(count), '--model', kind, '--cache-dir', cacheDir, '--', query, '.'];

/**
 * sgrep's JSON answer → [{ path (an address in `folder`), start, end (lines), text }], best first. A passage whose
 * path leaves the folder is dropped: the search was of that folder.
 */
export function parseSearch(stdout, folder) {
    let found;
    try { found = JSON.parse(stdout); } catch { throw Error('the search answered no JSON'); }
    if (!Array.isArray(found)) throw Error('the search answered no list');
    const base = folder.replace(/\/+$/, '');
    return found
        .filter(c => typeof c?.path === 'string' && Number.isInteger(c.start) && Number.isInteger(c.end) && typeof c.content === 'string' && !c.path.split('/').includes('..') && !c.path.startsWith('/'))
        .map(c => ({ path: `${base}/${c.path.replace(/^\.\//, '')}`, start: c.start, end: c.end, text: c.content.length > 4000 ? `${c.content.slice(0, 4000)}…` : c.content }));
}
