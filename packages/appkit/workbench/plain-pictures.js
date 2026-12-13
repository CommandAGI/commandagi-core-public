/**
 * The pictures the Drive draws with no browser (docs/suggestions.md § the hosted renderer): SVG markup from a file's
 * text, by a pure function the api worker calls when a picture is asked for (drive-thumbnail.ts). The rows of the
 * preview table marked `plain` are drawn here: a run, a stream, a Markdown text, a delimited table. A browser costs
 * about a cent a minute; these cost one read of the file.
 *
 * Where the workbench's own preview draws with picture.js (a stream's lines, a table's grid), this draws with the same
 * functions on an SVG surface (`svgSurface`), so the picture is the tile's. A workbook's first worksheet is read by
 * the caller with the pure reader (domain/world/sources/xlsx.js) and handed here as a grid, so its tile costs no
 * browser either. A Markdown text is the editor's view as
 * HTML in SVG, with the view's own rules (MD_RULES, held to editors.css by tests/workbench/plain-pictures.test.mjs).
 * A run is not the tile's picture: the tile poses the world's 3D model from the run's streams, which needs WebGL and
 * the world's models. Here a run is its card: its title, state and span, and one lane per stream by when its files
 * were written.
 *
 * Null means "no plain picture": the file then has its browser picture (an `.xlsx` that is not a workbook, a frames
 * `data.bin` of another dtype) or none.
 */
import { palette, svgSurface, drawGrid, drawLines, viewPage, xml, firstLines, clip, MONO, SANS } from './picture.js';
import { parseRecords } from '../../domain/world/streams.js';
import { series, conversation } from '../../domain/world/streamview.js';
import { readFrames, lines } from '../../domain/world/charts.js';
import { parseDelimited, delimiterFor } from '../../domain/world/table.js';
import { parseMarkdown } from '../../domain/world/markdown.js';
import { rtfToMarkdown } from '../../domain/world/rtf.js';
import { previewOf } from '../../domain/world/previews.js';

/** How much of a file a plain picture reads: a stream's last bytes, a text's first. */
export const PLAIN_BYTES = 256 * 1024;
/** Points per line: more than a tile's width shows. */
const MAX_POINTS = 1600;

/** The shell's tokens (style.css `:root`, `:root[data-theme=light]`) that the Markdown view's rules name. */
export const SHELL_TOKENS = {
    dark: { 'bg-0': '0 0% 0%', 'bg-1': '0 0% 2%', 'bg-2': '0 0% 4%', 'border-1': '0 0% 10%', 'border-2': '0 0% 16%', 'text-1': '0 0% 93%', 'text-2': '0 0% 66%', 'text-3': '0 0% 42%', 'text-4': '0 0% 25%', brand: '45 86% 69%', danger: '0 100% 68%' },
    light: { 'bg-0': '0 0% 100%', 'bg-1': '240 5% 97%', 'bg-2': '240 6% 93%', 'border-1': '240 5% 90%', 'border-2': '240 5% 84%', 'text-1': '240 6% 10%', 'text-2': '240 5% 26%', 'text-3': '240 4% 42%', 'text-4': '240 5% 65%', brand: '42 89% 40%', danger: '0 72% 51%' },
};
const FONTS = `--font-sans: Inter, system-ui, -apple-system, "Segoe UI", sans-serif; --font-mono: ${MONO}`;
/** The Markdown view's rules (editors.css `.md …`) that a picture of the top of a page shows. */
export const MD_RULES = [
    '.md { font-size: 12.5px; line-height: 1.6; color: hsl(var(--text-2)); max-width: 820px; }',
    '.md > :first-child { margin-top: 0; }',
    '.md h1, .md h2, .md h3, .md h4, .md h5, .md h6 { font-family: var(--font-sans); letter-spacing: 0; text-transform: none; color: hsl(var(--text-1)); margin: 22px 0 8px; line-height: 1.3; }',
    '.md h1 { font-size: 17px; font-weight: 600; padding-bottom: 6px; border-bottom: 1px solid hsl(var(--border-1)); }',
    '.md h2 { font-size: 14px; font-weight: 600; padding-bottom: 4px; border-bottom: 1px solid hsl(var(--border-1)); }',
    '.md h3 { font-size: 12.5px; font-weight: 600; }',
    '.md h4, .md h5, .md h6 { font-size: 12px; font-weight: 600; color: hsl(var(--text-2)); }',
    '.md p, .md ul, .md ol, .md blockquote, .md pre, .md .md-table { margin: 0 0 10px; }',
    '.md ul, .md ol { padding-left: 20px; }',
    '.md li { margin: 2px 0; }',
    '.md li > p { margin: 0 0 4px; }',
    '.md li.md-task { list-style: none; margin-left: -18px; }',
    '.md a { color: hsl(var(--text-1)); }',
    '.md code { font: 11px var(--font-mono); color: hsl(var(--text-1)); background: hsl(var(--bg-2)); padding: 1px 4px; border-radius: 2px; }',
    '.md pre.md-code { font: 11px/1.6 var(--font-mono); background: hsl(var(--bg-1)); border: 1px solid hsl(var(--border-1)); padding: 10px 12px; overflow: auto; position: relative; }',
    '.md pre.md-code code { background: none; padding: 0; color: hsl(var(--text-2)); }',
    '.md blockquote { margin-left: 0; padding: 2px 12px; border-left: 2px solid hsl(var(--border-2)); color: hsl(var(--text-3)); }',
    '.md hr { border: 0; border-top: 1px solid hsl(var(--border-1)); margin: 16px 0; }',
    '.md table { border-collapse: collapse; font: 11px/1.5 var(--font-mono); }',
    '.md th, .md td { border: 1px solid hsl(var(--border-1)); padding: 3px 8px; text-align: left; vertical-align: top; }',
    '.md th { font: 500 10px/1.5 var(--font-mono); letter-spacing: .08em; text-transform: uppercase; color: hsl(var(--text-3)); background: hsl(var(--bg-1)); }',
    '.md .md-img { color: hsl(var(--text-4)); font: 10.5px var(--font-mono); }',
    '.md del { color: hsl(var(--text-4)); }',
];
// The page's edge, as editors/view-picture.js draws it.
const FRAME = '.pv-page { box-shadow: inset 0 0 0 1px hsl(var(--border-1)); color: hsl(var(--text-2)); }';
const tokens = theme => Object.entries(SHELL_TOKENS[theme] ?? SHELL_TOKENS.dark).map(([k, v]) => `--${k}: ${v}`).join('; ');
const hsl = (theme, name) => `hsl(${(SHELL_TOKENS[theme] ?? SHELL_TOKENS.dark)[name]})`;

/** Whether `path`'s row is drawn here (the preview table's `plain`). */
export const drawsPlain = path => previewOf(path)?.plain === true;

/**
 * The plain picture of the file at `path` (a path in its home), as SVG markup, or null.
 *   text     the file's text (a stream: the records' last PLAIN_BYTES, cut to whole lines; else its first)
 *   streams  a run's streams: [{ name, from, to, bytes }] (ms since 1970), by when their files were written
 *   grid     a workbook's first worksheet as rows of cell texts (`.xlsx`; the caller reads it)
 *   stream   a frames `data.bin`'s stream.json, parsed; bytes is the file's bytes (its frame boundary aligns with them)
 */
export function plainPicture(path, { text = '', streams = [], grid = null, bytes = null, stream = null, theme = 'dark', width = 640, height = 480 } = {}) {
    const row = previewOf(path), name = String(path).split('/').pop().toLowerCase(), t = palette(theme).theme;
    if (row?.plain !== true)
        return null;
    if (row.id === 'stream')
        return /data\.bin$/.test(name) ? framesPicture(stream, bytes, t, width, height) : streamPicture(text, t, width, height);
    if (row.id === 'table')
        return grid ? gridPicture(grid, t, width, height) : /\.(csv|tsv)$/.test(name) ? tablePicture(text, name, t, width, height) : null;
    if (row.id === 'doc')
        return docPicture(text, t, width, height);
    if (row.id === 'rtf')
        return rtfPicture(text, t, width, height);
    if (row.id === 'run')
        return runPicture(text, streams, t, width, height);
    return null;
}

/** As editors/stream.js `preview`: the values over time, each on a scale of its own; else the last messages. */
function streamPicture(text, theme, width, height) {
    const { records } = parseRecords(text);
    const lanes = Object.entries(series(records)).map(([label, points]) => ({ label, points: thin(points) }));
    if (lanes.length) {
        const s = drawLines(svgSurface(width, height), lanes, { colors: palette(theme), each: true });
        return s ? s.svg() : null;
    }
    const rows = conversation(records).slice(-12);
    return rows.length ? textPicture(rows.map(r => `${r.dir} ${String(r.text ?? '').replace(/\s+/g, ' ')}`).join('\n'), theme, width, height) : null;
}
const thin = points => points.length <= MAX_POINTS ? points : points.filter((_, i) => i % Math.ceil(points.length / MAX_POINTS) === 0 || i === points.length - 1);

/**
 * A frames stream's `data.bin` as the chart view's lines (editors/chart.js `preview`): the fields its stream.json
 * names, folded by the same two functions (`charts.js readFrames`, `lines`) and drawn with the same `drawLines`, so the
 * Drive's picture is the tile's. Only an f64 encoding: `readFrames` reads every field as a little-endian f64, and a
 * picture of a frame read at another width would be a picture of numbers nobody recorded.
 */
function framesPicture(stream, bytes, theme, width, height) {
    const enc = stream?.encoding;
    if (enc?.type !== 'frames' || (enc.dtype && enc.dtype !== 'f64') || !Array.isArray(enc.fields) || !enc.fields.length || !bytes?.byteLength)
        return null;
    let model;
    try {
        model = lines(readFrames(enc.fields, bytes), {});
    }
    catch {
        return null;
    }
    if (!model.series.length)
        return null;
    const s = drawLines(svgSurface(width, height), model.series, { colors: palette(theme) });
    return s ? s.svg() : null;
}

/** As the preview page draws a `{ text }` picture (style.css `.preview-text`): the lines, mono, on the page. */
function textPicture(text, theme, width, height) {
    const lines = String(text).split('\n'), size = 12, lead = size * 1.5, pad = 16, chars = Math.floor((width - pad) / (size * .6));
    const out = lines.slice(0, Math.floor((height - pad) / lead)).map((l, i) => `<text x="${pad}" y="${(pad + lead * i + lead / 2).toFixed(1)}" dominant-baseline="central" xml:space="preserve">${xml(l.length > chars ? l.slice(0, chars) : l)}</text>`);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${hsl(theme, 'bg-0')}"/>`
        + `<g font-family="${xml(MONO)}" font-size="${size}" fill="${hsl(theme, 'text-2')}">${out.join('')}</g></svg>`;
}

/** As editors/table.js `preview`: the first cells as the grid shows them, the first row a header. */
const NUMERIC = /^[-+]?[$€£¥]?\s?\d[\d,]*(\.\d+)?%?$/;
function tablePicture(text, name, theme, width, height) {
    return gridPicture(parseDelimited(text, delimiterFor(name)).rows, theme, width, height);
}
/** A grid of cell texts as the table editor draws it (a delimited file's rows, a workbook's first worksheet). */
export function gridPicture(rows, theme, width, height) {
    if (!rows.length)
        return null;
    const cells = rows.slice(0, 12).map(r => r.slice(0, 10).map(v => ({ text: String(v ?? ''), align: NUMERIC.test(String(v ?? '').trim()) ? 'right' : 'left' })));
    return drawGrid(svgSurface(width, height), cells, { colors: palette(theme), header: true }).svg();
}

/** As editors/doc.js `preview`: the top of the page as the view renders it, in the theme. An image is its alt text. */
function docPicture(text, theme, width, height) {
    if (!text.trim())
        return null;
    const html = `<article class="md">${blocks(parseMarkdown(text).children)}</article>`;
    return viewPage(html, { css: `${MD_RULES.join('\n')}\n${FRAME}`, vars: `${tokens(theme)}; ${FONTS}`, width, height, pageWidth: 420, background: hsl(theme, 'bg-0'), backdrop: hsl(theme, 'bg-2') });
}
/** An RTF document's words, read by the one reader (domain/world/rtf.js), as the page a document draws. */
function rtfPicture(text, theme, width, height) {
    let markdown;
    try {
        markdown = rtfToMarkdown(text);
    }
    catch {
        return null; // not an RTF document: it keeps its glyph
    }
    return docPicture(markdown, theme, width, height);
}
const TOP_BLOCKS = 40;
function blocks(nodes = []) {
    return nodes.slice(0, TOP_BLOCKS).map(n => {
        switch (n.type) {
            case 'heading': return `<h${n.level}>${inline(n.children)}</h${n.level}>`;
            case 'paragraph': return `<p>${inline(n.children)}</p>`;
            case 'code': return `<pre class="md-code"><code>${xml(String(n.text ?? '').split('\n').slice(0, 30).join('\n'))}</code></pre>`;
            case 'blockquote': return `<blockquote>${blocks(n.children)}</blockquote>`;
            case 'list': {
                const tag = n.ordered ? 'ol' : 'ul';
                return `<${tag}${n.ordered && n.start !== 1 ? ` start="${Number(n.start) || 1}"` : ''}>${(n.items ?? []).slice(0, 30).map(i => `<li${i.task === null || i.task === undefined ? '' : ' class="md-task"'}>${i.task === null || i.task === undefined ? '' : (i.task ? '☑ ' : '☐ ')}${n.tight ? (i.children ?? []).map(c => c.type === 'paragraph' ? inline(c.children) : blocks([c])).join('') : blocks(i.children)}</li>`).join('')}</${tag}>`;
            }
            case 'table': return `<div class="md-table"><table><thead><tr>${(n.head ?? []).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${(n.rows ?? []).slice(0, 20).map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
            case 'hr': return '<hr/>';
            default: return '';
        }
    }).join('');
}
function inline(nodes = []) {
    return nodes.map(n => {
        switch (n.type) {
            case 'text': return xml(n.value);
            case 'strong': return `<strong>${inline(n.children)}</strong>`;
            case 'em': return `<em>${inline(n.children)}</em>`;
            case 'del': return `<del>${inline(n.children)}</del>`;
            case 'code': return `<code>${xml(n.value)}</code>`;
            // A link is its words: a picture links nowhere.
            case 'link': return `<a>${inline(n.children)}</a>`;
            case 'image': return `<span class="md-img">[${xml(n.alt || n.src || '')}]</span>`;
            case 'break': return '<br/>';
            default: return '';
        }
    }).join('');
}

/** A time as a run reads (ISO, or ms since 1970), in ms; NaN when it is neither. */
const at = v => typeof v === 'number' ? v : Date.parse(v ?? '');
const span = ms => !(ms >= 0) ? '' : ms < 60e3 ? `${Math.round(ms / 1e3)} s` : ms < 3600e3 ? `${Math.round(ms / 60e3)} min` : ms < 86400e3 ? `${(ms / 3600e3).toFixed(1)} h` : `${(ms / 86400e3).toFixed(1)} d`;
const bytes = n => !(n >= 0) ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const stamp = ms => Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '';

/** A run's card: its title, what it is, its span, its result, and one lane per stream on the run's time. */
function runPicture(text, streams, theme, width, height) {
    let run;
    try {
        run = JSON.parse(text);
    }
    catch {
        return null;
    }
    if (!run || typeof run !== 'object' || Array.isArray(run))
        return null;
    const c = palette(theme), s = svgSurface(width, height), { g } = s, pad = 18;
    g.fillStyle = c.bg;
    g.fillRect(0, 0, width, height);
    const started = at(run.started ?? run.startedAt), ended = at(run.ended ?? run.endedAt);
    const lanes = streams.filter(x => Number.isFinite(x.from) && Number.isFinite(x.to)).sort((a, b) => a.name.localeCompare(b.name));
    const last = Math.max(Number.isFinite(ended) ? ended : -Infinity, ...lanes.map(x => x.to));
    const from = Math.min(Number.isFinite(started) ? started : Infinity, ...lanes.map(x => x.from)), to = Number.isFinite(last) && last > from ? last : from + 1;
    g.textBaseline = 'middle';
    g.font = `600 16px ${SANS}`;
    g.fillStyle = c.text;
    g.fillText(clip(g, run.title ?? run.id ?? 'run', width - 2 * pad), pad, pad + 10);
    // What it is and where it stands: open until it ends (a stream with no end is "interrupted: state unknown" only
    // when its writer is gone, which a picture cannot know).
    const state = run.result?.status ?? run.status ?? (Number.isFinite(ended) ? 'ended' : 'open');
    g.font = `11px ${MONO}`;
    g.fillStyle = c.muted;
    g.fillText(clip(g, [run.kind, run.reality, state].filter(v => typeof v === 'string' && v).join(' · '), width - 2 * pad), pad, pad + 32);
    g.fillStyle = c.dim;
    g.fillText(clip(g, [stamp(started), Number.isFinite(ended) ? `→ ${stamp(ended)}` : '→ …', span((Number.isFinite(ended) ? ended : last) - started)].filter(Boolean).join('  '), width - 2 * pad), pad, pad + 50);
    const top = pad + 72, foot = run.result?.summary ? 40 : 12, lane = Math.max(14, Math.min(28, (height - top - foot) / Math.max(1, lanes.length))), shown = Math.max(0, Math.floor((height - top - foot) / lane));
    const label = Math.min(220, width * .34), x0 = pad + label, x1 = width - pad - 64, px = v => x0 + (v - from) / (to - from) * (x1 - x0);
    g.strokeStyle = c.faint;
    g.lineWidth = 1;
    lanes.slice(0, shown).forEach((x, i) => {
        const y = top + lane * i + lane / 2;
        g.beginPath();
        g.moveTo(x0, y);
        g.lineTo(x1, y);
        g.stroke();
        g.fillStyle = c.accent;
        g.fillRect(px(x.from), y - Math.min(5, lane / 4), Math.max(2, px(x.to) - px(x.from)), Math.min(10, lane / 2));
        g.font = `10px ${MONO}`;
        g.fillStyle = c.muted;
        g.textAlign = 'left';
        g.fillText(clip(g, x.name, label - 8), pad, y);
        g.fillStyle = c.dim;
        g.textAlign = 'right';
        g.fillText(bytes(x.bytes), width - pad, y);
        g.textAlign = 'left';
    });
    if (lanes.length > shown) {
        g.font = `10px ${MONO}`;
        g.fillStyle = c.dim;
        g.fillText(`+${lanes.length - shown}`, pad, top + lane * shown + 6);
    }
    if (!lanes.length) {
        g.font = `11px ${MONO}`;
        g.fillStyle = c.dim;
        g.fillText('no streams', pad, top + 10); // i18n-ignore: a picture's words are the file's, as a tile's text is
    }
    if (run.result?.summary) {
        g.font = `12px ${SANS}`;
        g.fillStyle = c.text;
        g.fillText(clip(g, firstLines(run.result.summary, { lines: 1, width: 200 }), width - 2 * pad), pad, height - 22);
    }
    return s.svg();
}
