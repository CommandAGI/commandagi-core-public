/* Delimited text (CSV/TSV, RFC 4180) and the plain sheet model { name, rows: string[][] }.
   Pure: no DOM, no network. Rows may be ragged; this module never pads them behind the caller's back. */

/** Parse delimited text. Returns { rows, bom, eol, trailingNewline } so a save can reproduce the framing. */
export function parseDelimited(text, delimiter = ',') {
    const bom = text.charCodeAt(0) === 0xfeff;
    if (bom)
        text = text.slice(1);
    const eol = /\r\n/.test(text) ? '\r\n' : /\r(?!\n)/.test(text) && !/\n/.test(text) ? '\r' : '\n';
    const rows = [];
    let row = [], field = '', i = 0, quoted = false, fieldStarted = false;
    const n = text.length;
    const endField = () => { row.push(field); field = ''; fieldStarted = false; };
    const endRow = () => { endField(); rows.push(row); row = []; };
    while (i < n) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"') {
                if (text[i + 1] === '"') {
                    field += '"';
                    i += 2;
                    continue;
                }
                quoted = false;
                i++;
                continue;
            }
            field += ch;
            i++;
            continue;
        }
        if (ch === '"' && !fieldStarted && field === '') {
            quoted = true;
            fieldStarted = true;
            i++;
            continue;
        }
        if (ch === delimiter) {
            endField();
            i++;
            continue;
        }
        if (ch === '\r' || ch === '\n') {
            endRow();
            i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
            continue;
        }
        field += ch;
        fieldStarted = true;
        i++;
    }
    if (quoted)
        throw Error('unterminated quoted field');
    const trailingNewline = n > 0 && (text[n - 1] === '\n' || text[n - 1] === '\r');
    if (row.length || field !== '' || fieldStarted || (n > 0 && !trailingNewline))
        endRow();
    return { rows, bom, eol, trailingNewline };
}

const needsQuote = (value, delimiter) => value.includes(delimiter) || value.includes('"') || value.includes('\n') || value.includes('\r');

/** Serialize rows. Quote a field only when RFC 4180 requires it. */
export function serializeDelimited(rows, { delimiter = ',', eol = '\n', bom = false, trailingNewline = true } = {}) {
    const lines = rows.map(r => r.map(v => {
        const s = v === null || v === undefined ? '' : String(v);
        return needsQuote(s, delimiter) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(delimiter));
    return (bom ? '﻿' : '') + lines.join(eol) + (trailingNewline && rows.length ? eol : '');
}

export const delimiterFor = name => /\.tsv$/i.test(name) ? '\t' : ',';

/** Spreadsheet column label: 0 → A, 25 → Z, 26 → AA. */
export function columnName(index) {
    let s = '';
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
        s = String.fromCharCode(65 + (n - 1) % 26) + s;
    return s;
}
/** "BC12" → { row: 11, col: 54 } (zero-based); null when malformed. */
export function parseCellRef(ref) {
    const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(ref ?? '');
    if (!m)
        return null;
    let col = 0;
    for (const ch of m[1].toUpperCase())
        col = col * 26 + ch.charCodeAt(0) - 64;
    return { row: Number(m[2]) - 1, col: col - 1 };
}
export const cellRef = (row, col) => columnName(col) + (row + 1);

export const width = rows => rows.reduce((w, r) => Math.max(w, r.length), 0);

/* Edits mutate the given rows and return an inverse descriptor for an undo stack. */
export function setCell(rows, r, c, value) {
    while (rows.length <= r)
        rows.push([]);
    const row = rows[r];
    const old = row[c] ?? '';
    while (row.length <= c)
        row.push('');
    row[c] = value;
    return { op: 'set', r, c, value: old };
}
export function insertRow(rows, at, cells = []) {
    rows.splice(at, 0, cells);
    return { op: 'deleteRow', at };
}
export function deleteRow(rows, at) {
    const [cells] = rows.splice(at, 1);
    return { op: 'insertRow', at, cells: cells ?? [] };
}
/** Without `cells`, rows shorter than `at` stay short (the new column is implicitly empty there). */
export function insertColumn(rows, at, cells = null) {
    rows.forEach((row, r) => {
        const value = cells ? cells[r] : row.length > at ? '' : undefined;
        if (value === undefined)
            return;
        while (row.length < at)
            row.push('');
        row.splice(at, 0, value);
    });
    return { op: 'deleteColumn', at };
}
export function deleteColumn(rows, at) {
    const cells = rows.map(row => row.length > at ? row.splice(at, 1)[0] : undefined);
    return { op: 'insertColumn', at, cells };
}
/** Apply an inverse descriptor produced above; returns the inverse of the inverse (for redo). */
export function applyEdit(rows, edit) {
    if (edit.op === 'set')
        return setCell(rows, edit.r, edit.c, edit.value);
    if (edit.op === 'insertRow')
        return insertRow(rows, edit.at, edit.cells);
    if (edit.op === 'deleteRow')
        return deleteRow(rows, edit.at);
    if (edit.op === 'insertColumn')
        return insertColumn(rows, edit.at, edit.cells);
    if (edit.op === 'deleteColumn')
        return deleteColumn(rows, edit.at);
    throw Error('unknown edit ' + edit.op);
}

/** Row indices whose cells contain the query (case-insensitive); rows before `from` always pass. */
export function filterRows(rows, query, from = 0) {
    const q = query.trim().toLowerCase(), out = [];
    for (let r = 0; r < rows.length; r++)
        if (r < from || !q || rows[r].some(v => String(v ?? '').toLowerCase().includes(q)))
            out.push(r);
    return out;
}
