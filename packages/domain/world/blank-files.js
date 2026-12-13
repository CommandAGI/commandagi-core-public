/**
 * The bytes of a new, empty file of a kind (pure; docs/home.md § the Blank): what an app's `blank: "file:<ext>"`
 * writes before it opens the file. A kind is here only when an empty file of it is a valid one.
 *
 *   .csv, .tsv  a header row and no rows: a dataset that a person or an agent fills
 *   .duckdb     an embedded DuckDB database with no tables (storage version 64, the format DuckDB 0.10 to 1.5 reads
 *               and writes; DuckDB opens it read-only and read-write). A zero-byte file is not one: DuckDB refuses
 *               it ("not a valid DuckDB database file").
 */
const BLOCK = 4096;
/** The main header and the two database headers of an empty DuckDB file, at their offsets (what DuckDB 1.5.1 writes). */
const DUCKDB_EMPTY = [
    [0x0000, [0x3d, 0x0c, 0x3b, 0x02, 0x7f, 0xea, 0xfc, 0x2c]], // the main header's checksum
    [0x0008, [...'DUCK'].map(c => c.charCodeAt(0))], [0x000c, [0x40]], // the magic and storage version 64
    [0x0034, [...'v1.5.1'].map(c => c.charCodeAt(0))], [0x0054, [...'7dbb2e646f'].map(c => c.charCodeAt(0))],
    ...[BLOCK, 2 * BLOCK].flatMap(at => [
        [at, [0x9e, 0xe3, 0x71, 0x51, 0x0b, 0x03, 0x72, 0xbb]], // the database header's checksum
        [at + 0x10, new Array(16).fill(0xff)], // no meta block, no free list
        [at + 0x2a, [0x04]], [at + 0x31, [0x08]], [at + 0x38, [0x01]], // block size 262144, vector size 2048, compatibility 1
        [at + 0x54, [...'7dbb2e646f'].map(c => c.charCodeAt(0))]
    ])
];

/** A header row of a new dataset: two columns a person renames. */
const HEADER = { '.csv': 'name,value\n', '.tsv': 'name\tvalue\n' };

/**
 * The bytes of an empty `ext` file (a Uint8Array), or null when this module does not make that kind. A dataset
 * (`.csv`, `.tsv`) may take its `source` at creation: the text it starts with, its header row first, in the file as
 * given (one final newline). A blank source leaves the default header.
 */
export function blankFile(ext, source = '') {
    if (HEADER[ext]) {
        const given = String(source ?? '').replace(/\s+$/, '');
        return new TextEncoder().encode(given ? `${given}\n` : HEADER[ext]);
    }
    if (ext === '.duckdb') {
        const bytes = new Uint8Array(3 * BLOCK);
        for (const [at, values] of DUCKDB_EMPTY)
            bytes.set(values, at);
        return bytes;
    }
    return null;
}
