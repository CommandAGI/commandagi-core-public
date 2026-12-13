/**
 * AN RTF DOCUMENT'S WORDS (`.rtf`) AS MARKDOWN, pure (docs/suggestions.md § the media and office pictures). The one
 * reader a `.rtf` has: the shell's picture and the Drive's picture (plain-pictures.js, both) and the editor's page
 * read it here, so a letter reads the same on a tile, on a hosted page and in a pane.
 *
 * An RTF file is a tree of groups: `\word` control words with an optional number, `\'hh` bytes, and `{ … }`, where a
 * group inherits its parent's formatting and its parent's "ignore me" (a destination such as a font table or a
 * picture, which a reader that keeps the words throws away). Only what a person reads is kept: paragraphs, line and
 * page breaks, tabs, table cells, and bold, italic and strikethrough as Markdown emphasis. Everything else — fonts,
 * colours, styles, fields, images, headers, footers, metadata — informs a layout this reader does not do, and a page
 * laid out without it would claim a shape the document does not have.
 *
 * Bytes are decoded as Windows-1252 (RTF's default `\ansicpg1252`); a document that declares another code page keeps
 * the ASCII it writes and its `\uN` escapes, which carry every character that matters. Throws when the text is not an
 * RTF document.
 */

/** Groups whose words are not the document's: a reader that keeps the words reads none of them. */
const SKIP = new Set([
    'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'objdata', 'header', 'headerl', 'headerr', 'headerf',
    'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'listtable', 'listoverridetable', 'rsidtbl', 'generator',
    'themedata', 'colorschememapping', 'datastore', 'latentstyles', 'xmlnstbl', 'mmathPr', 'filetbl', 'revtbl',
    'pgptbl', 'protusertbl', 'userprops', 'docvar', 'fldinst', 'wgrffmtfilter', 'pnseclvl', 'listpicture',
]);
/** Windows-1252's 0x80–0x9F, where Latin-1 has no printable character. */
const CP1252 = {
    0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š',
    0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—',
    0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};
/** The control words that stand for one character, and the character. */
const SYMBOL = {
    emdash: '—', endash: '–', emspace: ' ', enspace: ' ', qmspace: '?', bullet: '•', lquote: '‘', rquote: '’',
    ldblquote: '“', rdblquote: '”', zwj: '', zwnj: '', ltrmark: '', rtlmark: '',
};
const MARK = '\\*_`[]~';

/** Whether `text` begins an RTF document (an optional byte-order mark and blanks, then `{\rtf`). */
export const looksRtf = text => /^﻿?\s*\{\\rtf/.test(String(text ?? '').slice(0, 64));

/**
 * The document's words as Markdown: paragraphs separated by a blank line, a list item `- `, a table row its cells
 * joined by `|`. Throws when `text` is not an RTF document.
 */
export function rtfToMarkdown(text) {
    const source = String(text ?? '');
    if (!looksRtf(source))
        throw Error('not an RTF document: it does not begin with {\\rtf');
    /** One per open group: its formatting, whether it is ignored, and the fallback characters after a `\uN`. */
    const stack = [{ bold: false, italic: false, strike: false, skip: false, uc: 1, fallback: 0 }];
    const state = () => stack[stack.length - 1];
    const paragraphs = [];
    let runs = [{ text: '', bold: false, italic: false, strike: false }];
    const run = () => runs[runs.length - 1];
    /** Start a run in `format` (a formatting toggle never reaches text before it). */
    const switchTo = (format) => {
        const now = run();
        if (now.text)
            runs.push({ text: '', ...format });
        else
            Object.assign(now, format);
    };
    const emit = (ch) => {
        if (state().skip)
            return;
        if (ch === '\n') {
            // A paragraph: its runs become Markdown, spaces outside the emphasis.
            const line = runs.map(r => {
                if (!r.text)
                    return '';
                const lead = /^\s*/.exec(r.text)[0], trail = /\s*$/.exec(r.text)[0], body = r.text.slice(lead.length, r.text.length - trail.length);
                if (!body)
                    return ' ';
                const open = `${r.bold ? '**' : ''}${r.italic ? '*' : ''}${r.strike ? '~~' : ''}`;
                const close = `${r.strike ? '~~' : ''}${r.italic ? '*' : ''}${r.bold ? '**' : ''}`;
                return `${lead}${open}${body}${close}${trail}`;
            }).join('').replace(/[ \t]+$/, '');
            if (line.trim())
                paragraphs.push(line);
            runs = [{ text: '', bold: run().bold, italic: run().italic, strike: run().strike }];
            return;
        }
        const now = run();
        if (now.bold !== state().bold || now.italic !== state().italic || now.strike !== state().strike)
            switchTo({ bold: state().bold, italic: state().italic, strike: state().strike });
        run().text += ch;
    };
    /** A character of the document's words: escaped for Markdown, and dropped when it is a `\uN`'s fallback. */
    const literal = (ch) => {
        const st = state();
        if (st.fallback > 0) {
            st.fallback--;
            return;
        }
        emit(MARK.includes(ch) ? `\\${ch}` : ch);
    };

    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '{') {
            stack.push({ ...state() });
            continue;
        }
        if (ch === '}') {
            if (stack.length > 1)
                stack.pop();
            continue;
        }
        if (ch !== '\\') {
            if (ch === '\r')
                continue;
            literal(ch);
            continue;
        }
        const next = source[i + 1] ?? '';
        if (next === "'") {
            const byte = parseInt(source.slice(i + 2, i + 4), 16);
            i += 3;
            if (Number.isFinite(byte))
                literal(byte < 0x80 || byte > 0x9f ? String.fromCharCode(byte) : CP1252[byte] ?? '');
            continue;
        }
        if (!/[A-Za-z]/.test(next)) {
            i++;
            if (next === '*')
                state().skip = true; // an ignorable destination: its words are not the document's
            else if (next === '\\' || next === '{' || next === '}')
                literal(next);
            else if (next === '~')
                literal(' ');
            else if (next === '_')
                literal('-');
            // \- is an optional hyphen and \: a subentry break: nothing on the page.
            continue;
        }
        let j = i + 1;
        while (j < source.length && /[A-Za-z]/.test(source[j]))
            j++;
        const word = source.slice(i + 1, j);
        let parameter = '';
        if (source[j] === '-' || /[0-9]/.test(source[j] ?? '')) {
            const at = j++;
            while (j < source.length && /[0-9]/.test(source[j]))
                j++;
            parameter = source.slice(at, j);
        }
        if (source[j] === ' ')
            j++;
        i = j - 1;
        const n = parameter === '' ? null : Number(parameter);
        const st = state();
        if (SKIP.has(word)) {
            st.skip = true;
            continue;
        }
        if (word === 'par' || word === 'sect' || word === 'page' || word === 'row')
            emit('\n');
        else if (word === 'line') {
            // A line break inside a paragraph: Markdown's own hard break, which the page draws as a new line.
            if (!st.skip && !st.fallback)
                run().text += '\\\n';
        }
        else if (word === 'tab') {
            // A bullet's tab is the marker's layout, not a character of the item.
            if (!/^- $/.test(run().text))
                emit('\t');
        }
        else if (word === 'cell')
            emit(' | ');
        else if (word === 'b')
            st.bold = n !== 0;
        else if (word === 'i')
            st.italic = n !== 0;
        else if (word === 'strike')
            st.strike = n !== 0;
        // Underline is a line's weight, not a word's kind: Markdown has no emphasis for it, and neither has a page's
        // picture. It is read as its words, like the fonts and colours.
        else if (word === 'plain')
            Object.assign(st, { bold: false, italic: false, strike: false });
        else if (word === 'u' && n !== null) {
            // A Unicode escape: the code point, then `\ucN` fallback characters a reader that knows Unicode skips.
            literal(String.fromCodePoint(n < 0 ? n + 65536 : n));
            st.fallback = st.uc;
        }
        else if (word === 'uc' && n !== null)
            st.uc = Math.max(0, n);
        else if (word === 'bullet')
            emit('- ');
        else if (SYMBOL[word] !== undefined)
            literal(SYMBOL[word]);
        // Any other control word describes a layout (a font, a size, an indent, a colour): the words stand without it.
    }
    emit('\n');
    return paragraphs.map(p => p.replace(/\s+$/, '')).join('\n\n').trim() + '\n';
}
