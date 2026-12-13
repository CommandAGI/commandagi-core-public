/**
 * An SQLite script split into its statements, by SQLite's lexical grammar (docs/site-hosting.md § importing data):
 * strings ('…' with '' inside), quoted names ("…", `…`, […]), comments (-- to the line's end, /* … *\/), and a
 * trigger's body, whose statements end in `;` before its `END`. A `CASE … END` inside a trigger does not end it.
 *
 * `forD1` drops what D1 refuses in a script it is sent (developers.cloudflare.com/d1/best-practices/import-export-data,
 * read 2026-11-13): the transaction statements a `sqlite3 .dump` writes (BEGIN TRANSACTION, COMMIT) and
 * `PRAGMA foreign_keys`. Each part of an import is applied as one query, so the dump's own transaction is not kept.
 */

const WORD = /[A-Za-z_][A-Za-z0-9_$]*/y;

/** The statements of `text` (each trimmed, without its `;`), in order. */
export function splitSqlStatements(text) {
    const out = [];
    let start = 0, i = 0;
    let words = [];          // the statement's first words, upper case (to see CREATE … TRIGGER)
    let trigger = false, inBody = false, caseDepth = 0, last = '';
    const n = text.length;
    const end = at => {
        const s = text.slice(start, at).trim();
        if (s) out.push(s);
        start = at + 1;
        words = []; trigger = false; inBody = false; caseDepth = 0; last = '';
    };
    while (i < n) {
        const c = text[i];
        if (c === '-' && text[i + 1] === '-') { const e = text.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
        if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); if (e < 0) throw Error(`a comment that never ends, at ${i}`); i = e + 2; continue; }
        if (c === "'" || c === '"' || c === '`' || c === '[') {
            const close = c === '[' ? ']' : c;
            let j = i + 1;
            for (;;) {
                const k = text.indexOf(close, j);
                if (k < 0) throw Error(`a ${c === "'" ? 'string' : 'quoted name'} that never ends, at ${i}: ${text.slice(i, i + 40)}`);
                if (close !== ']' && text[k + 1] === close) { j = k + 2; continue; }
                i = k + 1;
                break;
            }
            last = '';
            continue;
        }
        WORD.lastIndex = i;
        const m = WORD.exec(text);
        if (m) {
            const w = m[0].toUpperCase();
            if (words.length < 4) {
                words.push(w);
                if (words[0] === 'CREATE' && w === 'TRIGGER') trigger = true;
            }
            if (trigger) {
                if (w === 'BEGIN' && !inBody) inBody = true;
                else if (inBody && w === 'CASE') caseDepth++;
                else if (inBody && w === 'END' && caseDepth > 0) { caseDepth--; last = 'CASE_END'; i += m[0].length; continue; }
            }
            last = w;
            i += m[0].length;
            continue;
        }
        if (c === ';') {
            if (!trigger || (inBody && last === 'END')) end(i);
            else last = '';
            i++;
            continue;
        }
        if (!/\s/.test(c)) last = '';
        i++;
    }
    end(n);
    return out;
}

const TRANSACTION = /^(BEGIN(\s+(DEFERRED|IMMEDIATE|EXCLUSIVE))?(\s+TRANSACTION)?|COMMIT(\s+TRANSACTION)?|END(\s+TRANSACTION)?|ROLLBACK(\s+TRANSACTION)?|SAVEPOINT\s+\S+|RELEASE(\s+SAVEPOINT)?\s+\S+|PRAGMA\s+foreign_keys\s*=\s*\w+)$/i;

/** The statements of a dump as D1 takes them → { statements, dropped }: what was left out, said by its words. */
export function d1Statements(text) {
    const statements = [], dropped = [];
    for (const s of splitSqlStatements(text)) (TRANSACTION.test(s.replace(/\s+/g, ' ')) ? dropped : statements).push(s);
    return { statements, dropped };
}

/** Statements in parts of at most `maxBytes` (UTF-8) and `maxCount` each, in order. */
export function sqlParts(statements, { maxBytes = 1024 * 1024, maxCount = 1000 } = {}) {
    const parts = [];
    let part = [], bytes = 0;
    const enc = new TextEncoder();
    for (const s of statements) {
        const b = enc.encode(s).byteLength + 2;
        if (part.length && (bytes + b > maxBytes || part.length >= maxCount)) { parts.push(part); part = []; bytes = 0; }
        part.push(s);
        bytes += b;
    }
    if (part.length) parts.push(part);
    return parts;
}
