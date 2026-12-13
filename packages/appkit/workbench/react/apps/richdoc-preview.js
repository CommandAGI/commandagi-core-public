/**
 * The picture of a Word document (.docx; docs/suggestions.md § previews): the top of its first page, as the document
 * viewer reads it (the web app's RichDocViewer: mammoth's conversion to HTML), set on a US Letter page with an inch of
 * margin. mammoth carries the document's images as data: URLs, so the picture loads nothing.
 */
import { htmlPage, palette } from '../../picture.js';

/** US Letter at 96 CSS pixels an inch, an inch of margin: the page Word opens on. */
const PAGE = { width: 816, height: 1056, margin: 96 };
/** The viewer's prose (RichDocViewer PROSE) as plain rules: a picture has no Tailwind. */
const PROSE = `.doc { font: 16px/1.6 Helvetica, Arial, sans-serif; color: #111; }
.doc h1 { font-size: 28px; font-weight: 700; margin: 0 0 12px; } .doc h2 { font-size: 22px; font-weight: 600; margin: 20px 0 8px; }
.doc h3 { font-size: 18px; font-weight: 600; margin: 16px 0 6px; } .doc p { margin: 10px 0; }
.doc ul { list-style: disc; padding-left: 24px; margin: 10px 0; } .doc ol { list-style: decimal; padding-left: 24px; margin: 10px 0; }
.doc table { border-collapse: collapse; width: 100%; margin: 12px 0; } .doc td, .doc th { border: 1px solid #ccc; padding: 4px 8px; }
.doc img { max-width: 100%; } .doc a { color: inherit; text-decoration: underline; }`;

export async function preview(file, ctx) {
    const mammoth = await import('mammoth/mammoth.browser');
    const { value } = await (mammoth.default ?? mammoth).convertToHtml({ arrayBuffer: file.bytes });
    // A <foreignObject> is XML: the converted HTML is parsed by the browser and its body serialized.
    const body = new DOMParser().parseFromString(`<!doctype html><body>${value}`, 'text/html').body;
    const xhtml = [...body.childNodes].map(n => new XMLSerializer().serializeToString(n)).join('');
    const html = `<style>${PROSE}</style><div class="doc" style="box-sizing:border-box;padding:${PAGE.margin}px;width:${PAGE.width}px;min-height:${PAGE.height}px;background:#fff">${xhtml}</div>`;
    return htmlPage(html, { width: ctx.width, height: ctx.height, pageWidth: PAGE.width, pageHeight: PAGE.height, crop: 'top', backdrop: palette(ctx.theme).bg, pad: 10 });
}
