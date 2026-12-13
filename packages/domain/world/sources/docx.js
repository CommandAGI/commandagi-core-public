import { readZip } from '../zip.js';
import { decodeEntities } from './text.js';

/**
 * The text of a Word document (.docx, Office Open XML) by its grammar: the body's paragraphs of `word/document.xml`, one
 * line each, a run's text in order, a tab as a tab and a line break as a newline. Tables read as their cells' paragraphs
 * in order. No styles, headers, footnotes or tracked deletions (`w:delText` is not text). Pure.
 */
export async function docxText(bytes) {
    const body = await readZip(bytes).get('word/document.xml')?.text();
    if (!body)
        throw new Error('docx: no word/document.xml');
    const lines = [];
    for (const p of body.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)) {
        let line = '';
        for (const t of (p[1] ?? '').matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\b[^>]*\/>|<w:cr\s*\/>/g))
            line += t[1] !== undefined ? decodeEntities(t[1]) : t[0].startsWith('<w:tab') ? '\t' : '\n';
        lines.push(line);
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
