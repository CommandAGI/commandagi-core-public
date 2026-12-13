import { readZip } from '../zip.js';
import { decodeEntities } from './text.js';

/**
 * The first worksheet of an Office Open XML workbook (.xlsx) as rows of cell texts, by column letter order. Pure and
 * small: shared strings, inline strings and numbers as written; no styles, no formulas evaluated, no dates converted.
 * Enough for a publisher's data sheet (etf-holdings: SSGA's daily holdings).
 */
export async function xlsxRows(bytes) {
    const entries = readZip(bytes);
    const sheet = entries.get('xl/worksheets/sheet1.xml');
    if (!sheet)
        throw new Error('xlsx: no first worksheet');
    return sheetRows(await sheet.text(), await sharedStrings(entries));
}
/**
 * Every worksheet of a workbook, in the workbook's order: `[{ name, rows }]`. The names and the order come from
 * `xl/workbook.xml`; each sheet's file from its relationship. A sheet the workbook lists without a file is an error.
 */
export async function xlsxSheets(bytes) {
    const entries = readZip(bytes);
    const strings = await sharedStrings(entries);
    const book = await entries.get('xl/workbook.xml')?.text();
    const rels = await entries.get('xl/_rels/workbook.xml.rels')?.text();
    if (!book || !rels)
        throw new Error('xlsx: no workbook');
    const targets = new Map([...rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)].map(m => [/\bId="([^"]+)"/.exec(m[1])?.[1], /\bTarget="([^"]+)"/.exec(m[1])?.[1]]));
    const out = [];
    for (const m of book.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
        const name = decodeEntities(/\bname="([^"]*)"/.exec(m[1])?.[1] ?? '');
        const target = targets.get(/\br:id="([^"]+)"/.exec(m[1])?.[1]);
        const file = target && entries.get(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
        if (!file)
            throw new Error(`xlsx: sheet ${name} has no file`);
        out.push({ name, rows: sheetRows(await file.text(), strings) });
    }
    return out;
}
async function sharedStrings(entries) {
    const shared = entries.get('xl/sharedStrings.xml');
    return shared ? [...(await shared.text()).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => decodeEntities([...m[1].matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => t[1]).join(''))) : [];
}
function sheetRows(xml, strings) {
    const rows = [];
    for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [];
        for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
            const ref = /\br="([A-Z]+)\d+"/.exec(c[1])?.[1];
            const type = /\bt="([^"]+)"/.exec(c[1])?.[1];
            const v = /<v>([\s\S]*?)<\/v>/.exec(c[2] ?? '')?.[1];
            const inline = /<is>([\s\S]*?)<\/is>/.exec(c[2] ?? '')?.[1];
            const text = type === 's' ? strings[Number(v)] : type === 'inlineStr' ? decodeEntities([...(inline ?? '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(t => t[1]).join('')) : v != null ? decodeEntities(v) : '';
            const col = ref ? [...ref].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : cells.length;
            while (cells.length < col) cells.push('');
            cells[col] = text ?? '';
        }
        rows.push(cells);
    }
    return rows;
}
