/* .xlsx (SpreadsheetML) values in and out. Pure given bytes: the caller injects inflate/deflate, or they come
   from the platform CompressionStream. Reading keeps each cell's cached value and, separately, its formula
   text. Writing emits a minimal package of values only. It does not write styles, formulas, merged cells,
   charts, comments or defined names. Callers must say so before they overwrite an original. */
import { readZip, zipFilesCompressed, platformInflateRaw, platformDeflateRaw } from './zip.js';
import { parseXml, escapeXml, attr, kids, kid, descendants, textOf } from './xml.js';
import { parseCellRef, cellRef } from './table.js';

const MAX_CELLS = 5_000_000;
const REL_DOC = /\/officeDocument$/, REL_SHEET = /\/worksheet$/, REL_STRINGS = /\/sharedStrings$/, REL_STYLES = /\/styles$/;

function resolveTarget(base, target) {
    if (target.startsWith('/'))
        return target.slice(1);
    const parts = base.split('/').slice(0, -1);
    for (const seg of target.split('/')) {
        if (seg === '..')
            parts.pop();
        else if (seg && seg !== '.')
            parts.push(seg);
    }
    return parts.join('/');
}
const relsPath = part => { const k = part.lastIndexOf('/'); return `${part.slice(0, k + 1)}_rels/${part.slice(k + 1)}.rels`; };
async function readRels(zip, part) {
    const entry = zip.get(relsPath(part));
    if (!entry)
        return [];
    return kids(parseXml(await entry.text()), 'Relationship').map(r => ({ id: attr(r, 'Id'), type: attr(r, 'Type') ?? '', target: resolveTarget(part, attr(r, 'Target') ?? ''), external: attr(r, 'TargetMode') === 'External' }));
}
/* Built-in date formats (ECMA-376 18.8.30) and custom codes containing date/time tokens outside quotes/brackets. */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
const isDateCode = code => /[dmyhs]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^(general|@)$/i.test(code.trim());
function serialToIso(serial, date1904) {
    const ms = Math.round((serial + (date1904 ? 1462 : 0) - 25569) * 86400000);
    if (!Number.isFinite(ms))
        return String(serial);
    const d = new Date(ms).toISOString();
    return serial % 1 === 0 ? d.slice(0, 10) : Math.floor(serial) === 0 ? d.slice(11, 19) : d.slice(0, 19).replace('T', ' ');
}
/** Excel shows at most 15 significant digits; cached values often carry binary noise past that. */
export const formatNumber = n => String(Number(n.toPrecision(15)));

/**
 * Read a workbook. Returns { sheets: [{ name, rows: Array<Array<Cell|null>> }] } where
 * Cell = { v: string|number|boolean|null, t: 's'|'n'|'b'|'e'|'d', f?: string, text: string }.
 * `text` is the display of the cached value; `f` is the formula without its leading '='.
 */
export async function readXlsx(bytes, { inflateRaw = platformInflateRaw() } = {}) {
    const zip = readZip(bytes, { inflateRaw });
    const rootRels = await readRels(zip, '');
    const wbPath = rootRels.find(r => REL_DOC.test(r.type))?.target ?? 'xl/workbook.xml';
    const wbEntry = zip.get(wbPath);
    if (!wbEntry)
        throw Error('not a spreadsheet: workbook part missing');
    const wb = parseXml(await wbEntry.text());
    const rels = await readRels(zip, wbPath);
    const date1904 = ['1', 'true'].includes(attr(kid(wb, 'workbookPr'), 'date1904'));
    const strings = [];
    const ssRel = rels.find(r => REL_STRINGS.test(r.type));
    const ssEntry = zip.get(ssRel?.target ?? 'xl/sharedStrings.xml');
    if (ssEntry)
        for (const si of kids(parseXml(await ssEntry.text()), 'si'))
            strings.push(richText(si));
    const dateStyles = new Set();
    const stEntry = zip.get(rels.find(r => REL_STYLES.test(r.type))?.target ?? 'xl/styles.xml');
    if (stEntry) {
        const st = parseXml(await stEntry.text()), custom = new Map();
        for (const f of descendants(kid(st, 'numFmts'), 'numFmt'))
            custom.set(Number(attr(f, 'numFmtId')), attr(f, 'formatCode') ?? '');
        kids(kid(st, 'cellXfs'), 'xf').forEach((xf, i) => { const id = Number(attr(xf, 'numFmtId') ?? 0); if (DATE_IDS.has(id) || (custom.has(id) && isDateCode(custom.get(id))))
            dateStyles.add(i); });
    }
    const sheets = [];
    for (const s of kids(kid(wb, 'sheets'), 'sheet')) {
        const name = attr(s, 'name') ?? `Sheet${sheets.length + 1}`;
        const rel = rels.find(r => r.id === attr(s, 'id'));
        if (rel && !REL_SHEET.test(rel.type))
            continue; // chartsheets and dialog sheets hold no cell values
        const entry = rel && zip.get(rel.target);
        if (!entry)
            throw Error(`sheet "${name}" part is missing`);
        sheets.push({ name, rows: readSheet(parseXml(await entry.text()), strings, dateStyles, date1904, name) });
    }
    if (!sheets.length)
        throw Error('workbook has no worksheets');
    return { sheets };
}
function richText(si) {
    // Direct <t>, or runs <r><t>. Phonetic hints (<rPh>) are not part of the value.
    return kids(si).map(c => c.local === 't' ? textOf(c) : c.local === 'r' ? kids(c, 't').map(textOf).join('') : '').join('');
}
function readSheet(ws, strings, dateStyles, date1904, name) {
    const rows = [];
    let nextRow = 0, cells = 0;
    for (const row of kids(kid(ws, 'sheetData'), 'row')) {
        const r = attr(row, 'r') ? Number(attr(row, 'r')) - 1 : nextRow;
        nextRow = r + 1;
        let nextCol = 0;
        for (const c of kids(row, 'c')) {
            const ref = attr(c, 'r') ? parseCellRef(attr(c, 'r')) : { row: r, col: nextCol };
            if (!ref)
                throw Error(`sheet "${name}": bad cell reference ${attr(c, 'r')}`);
            nextCol = ref.col + 1;
            const cell = readCell(c, strings, dateStyles, date1904);
            if (!cell)
                continue;
            if (++cells > MAX_CELLS || (ref.row + 1) * (ref.col + 1) > MAX_CELLS * 4)
                throw Error(`sheet "${name}" is too large for the editor`);
            while (rows.length <= ref.row)
                rows.push([]);
            const line = rows[ref.row];
            while (line.length < ref.col)
                line.push(null);
            line[ref.col] = cell;
        }
    }
    return rows;
}
function readCell(c, strings, dateStyles, date1904) {
    const t = attr(c, 't') ?? 'n', fEl = kid(c, 'f'), vEl = kid(c, 'v'), raw = vEl ? textOf(vEl) : null;
    const f = fEl && textOf(fEl) !== '' ? textOf(fEl) : undefined;
    let cell;
    if (t === 'inlineStr') {
        const is = kid(c, 'is');
        const v = is ? richText(is) : raw ?? '';
        cell = { v, t: 's', text: v };
    }
    else if (t === 's') {
        const v = raw === null ? '' : strings[Number(raw)] ?? '';
        cell = { v, t: 's', text: v };
    }
    else if (t === 'str')
        cell = { v: raw ?? '', t: 's', text: raw ?? '' };
    else if (t === 'b')
        cell = { v: raw === '1' || raw === 'true', t: 'b', text: raw === '1' || raw === 'true' ? 'TRUE' : 'FALSE' };
    else if (t === 'e')
        cell = { v: raw ?? '', t: 'e', text: raw ?? '' };
    else if (t === 'd')
        cell = { v: raw ?? '', t: 'd', text: raw ?? '' };
    else {
        if (raw === null || raw === '') {
            if (!f)
                return null;
            cell = { v: null, t: 'n', text: '' };
        }
        else {
            const n = Number(raw);
            const date = dateStyles.has(Number(attr(c, 's') ?? -1));
            cell = { v: n, t: date ? 'd' : 'n', text: date ? serialToIso(n, date1904) : formatNumber(n) };
        }
    }
    if (f !== undefined)
        cell.f = f;
    return cell;
}

/** Workbook cells → the editor's { name, rows: string[][], formulas: Map<"r,c", string> }. */
export function sheetToTable(sheet) {
    const formulas = new Map();
    const rows = sheet.rows.map((line, r) => line.map((cell, c) => { if (cell?.f !== undefined)
        formulas.set(`${r},${c}`, cell.f); return cell ? cell.text : ''; }));
    return { name: sheet.name, rows, formulas };
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;
/** Edited text → a typed value for writing: numbers stay numbers, TRUE/FALSE booleans, '' empty. */
export function inferValue(text) {
    if (text === null || text === undefined || text === '')
        return null;
    if (typeof text !== 'string')
        return text;
    if (NUMBER.test(text) && Number.isFinite(Number(text)) && text.replace(/^-|[.eE].*$/g, '').length <= 15)
        return Number(text);
    if (text === 'TRUE' || text === 'FALSE')
        return text === 'TRUE';
    return text;
}

function sheetNames(names) {
    const used = new Set(), out = [];
    for (const [i, raw] of names.entries()) {
        let base = String(raw ?? '').replace(/[[\]:*?/\\]/g, '_').replace(/^'+|'+$/g, '').slice(0, 31) || `Sheet${i + 1}`;
        let name = base, k = 2;
        while (used.has(name.toLowerCase()))
            name = base.slice(0, 31 - String(k).length - 1) + '_' + k++;
        used.add(name.toLowerCase());
        out.push(name);
    }
    return out;
}
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NSR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/**
 * Write sheets [{ name, rows: Array<Array<string|number|boolean|null>> }] as a values-only .xlsx.
 * Strings go through sharedStrings. Returns Uint8Array.
 */
export async function writeXlsx(sheets, { deflateRaw = platformDeflateRaw() } = {}) {
    if (!sheets.length)
        throw Error('a workbook needs at least one sheet');
    const names = sheetNames(sheets.map(s => s.name));
    const strings = [], index = new Map();
    const sst = s => { let k = index.get(s); if (k === undefined) {
        k = strings.length;
        strings.push(s);
        index.set(s, k);
    } return k; };
    const parts = {};
    let refs = 0;
    sheets.forEach((sheet, i) => {
        const out = [];
        let maxCol = 0;
        sheet.rows.forEach((line, r) => {
            const cells = [];
            (line ?? []).forEach((value, c) => {
                if (value === null || value === undefined || value === '')
                    return;
                maxCol = Math.max(maxCol, c + 1);
                const ref = cellRef(r, c);
                if (typeof value === 'number') {
                    if (!Number.isFinite(value))
                        throw Error(`${names[i]}!${ref}: non-finite number`);
                    cells.push(`<c r="${ref}"><v>${value}</v></c>`);
                }
                else if (typeof value === 'boolean')
                    cells.push(`<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`);
                else {
                    cells.push(`<c r="${ref}" t="s"><v>${sst(String(value))}</v></c>`);
                    refs++;
                }
            });
            if (cells.length)
                out.push(`<row r="${r + 1}">${cells.join('')}</row>`);
        });
        const dim = maxCol ? `A1:${cellRef(Math.max(0, sheet.rows.length - 1), maxCol - 1)}` : 'A1';
        parts[`xl/worksheets/sheet${i + 1}.xml`] = `${XML}<worksheet xmlns="${NS}" xmlns:r="${NSR}"><dimension ref="${dim}"/><sheetData>${out.join('')}</sheetData></worksheet>`;
    });
    const files = {
        '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
        '_rels/.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
        'xl/workbook.xml': `${XML}<workbook xmlns="${NS}" xmlns:r="${NSR}"><sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
        'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="${REL}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId${names.length + 2}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
        'xl/styles.xml': `${XML}<styleSheet xmlns="${NS}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
        ...parts,
    };
    files['xl/sharedStrings.xml'] = `${XML}<sst xmlns="${NS}" count="${refs}" uniqueCount="${strings.length}">${strings.map(s => `<si><t${/^\s|\s$|\n/.test(s) ? ' xml:space="preserve"' : ''}>${escapeXml(s)}</t></si>`).join('')}</sst>`;
    return zipFilesCompressed(files, { deflateRaw });
}

/** Editor tables (string cells) → writable sheets with inferred value types. */
export const tablesToSheets = tables => tables.map(t => ({ name: t.name, rows: t.rows.map(line => line.map(inferValue)) }));
