import { docxText } from './docx.js';
import { plain } from './text.js';
import { gridFromRuns } from '../statistics.js';

/** A PDF page's text as its lines: the grid of its text runs by position (`gridFromRuns`), a row a line. */
export const pdfPageLines = runs => gridFromRuns(runs).map(r => r.filter(c => c !== '').join(' ')).join('\n');

/**
 * The text of a document by its format (`pdf`, `docx`, `html`, `htm` or `txt`), as its grammar gives it: a Word
 * document's paragraphs, a page's text outside its scripts and styles (a block ends a line). Never a model. A PDF needs
 * an engine, which the caller owns (`pdf(bytes)` gives the text; Node's is the PDF app, the api worker's is pdf.js); any
 * other kind throws. Pure but for that.
 */
export async function documentText(bytes, kind, { pdf } = {}) {
    if (kind === 'pdf') {
        if (!pdf) throw new Error('this reader has no PDF engine');
        return pdf(bytes);
    }
    if (kind === 'docx') return docxText(bytes);
    const text = new TextDecoder().decode(bytes);
    if (kind === 'txt') return text;
    if (kind === 'html' || kind === 'htm') {
        const body = text.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi, '').replace(/\s+/g, ' ').replace(/<\/(p|div|li|tr|h[1-6]|table|ul|ol)>|<br\s*\/?>/gi, '$&\n');
        return body.split('\n').map(plain).filter(Boolean).join('\n');
    }
    throw new Error(`the reader takes pdf, docx, html and txt documents, not ${kind}`);
}
