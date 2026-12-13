/**
 * PDF TOOLS FOR AN AGENT (docs/creative-apps.md § pdf: the agent tools): read, see, search, edit, sign, compare,
 * extract, combine and build PDFs on this host's drives, with the PDF app's own engine
 * (packages/applets/pdf, loaded from this checkout; a host without it says so). The PDF editor's declared operations
 * (split, compress, protect, OCR, export, header and footer, Bates numbers, a layer deleted or merged, create) are not
 * written here: their tools are made from their declarations
 * (packages/applets/pdf/src/host-tools.ts, docs/operations-and-tools.md § pdf) and this host runs them with the same
 * engine (`pdfEngine`).
 *
 * Reading needs no principal. Every tool that writes a file writes it as write_file does: under a files grant naming
 * a folder that holds it, against the version read (`expect`), recorded with the principal before the bytes land.
 * Nothing here makes or widens a grant. A password or a signing key's password given to a tool is used in memory for
 * that call only: it is never written, logged or returned.
 */
import { parseAddress, folderOf, nameOf } from '../../domain/world/addresses.js';
import { readFile } from 'node:fs/promises';
import { SETTINGS, defineSettings } from '../../domain/world/settings.js';
import { settingsFromJson } from '../../appkit/workbench/apps.js';

// A Node that strips types runs the engine's TypeScript as itself; one that does not (the desktop app's Electron, Node
// 20) runs it built to JavaScript (scripts/workbench/pdf-engine.mjs: the staged host carries it, with its packages).
const ENGINE = new URL(process.features?.typescript ? '../../applets/pdf/src/index.ts' : '../../applets/pdf/dist/engine.mjs', import.meta.url).href;
let engine = null;
/** The engine module. */
export async function pdfEngine() {
    engine ??= import(ENGINE).catch(e => {
        engine = null;
        throw Error(`the PDF engine is not in this installation (packages/applets/pdf, with its packages installed: pnpm install; on a Node that does not strip TypeScript, built by scripts/workbench/pdf-engine.mjs): ${e.message}`);
    });
    return engine;
}

const str = description => ({ type: 'string', description });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const PATH = str('a PDF: an address, or a path in the folder');
const PASSWORD = str('the password that opens a protected PDF (used for this call only)');
const EXPECT = { type: ['string', 'null'], description: 'the version of the file you are about to replace (pdf_read gives it), or null to create a new file' };

/** The editor's declared operations an agent may look for among pdf_edit's ops: each is its own tool. */
const OPERATION_TOOLS = { protect: 'pdf_protect', compress: 'pdf_compress', ocr: 'pdf_ocr', header_footer: 'pdf_header_footer', bates: 'pdf_bates', delete_layer: 'pdf_delete_layer', merge_layer: 'pdf_merge_layer', watermark: 'pdf_watermark', transitions: 'pdf_transitions' };

export const PDF_TOOLS = [
    { name: 'pdf_read', description: 'Read a PDF: its version, pages (1-based, size in points, rotation, label), metadata, bookmarks, form fields and values, annotations (each with its id, kind, author, text, rect), signatures (with verify: whether each still covers what it signed, and who signed), attachments, layers, and what its protection lets you do. With text: true (or a list of pages) the text of the pages too; with objects: true (or a list of pages) each page\'s own text blocks (paragraphs, with font, size, colour, alignment) and images, with the ids edit_text, move_objects, delete_objects and replace_image name them by in this version. Coordinates are PDF points from the page\'s lower-left corner.', inputSchema: obj({ path: PATH, password: PASSWORD, text: { description: 'true for every page\'s text, or a list of 1-based pages' }, objects: { description: 'true for every page\'s text blocks and images, or a list of 1-based pages' }, verify: { type: 'boolean', description: 'check each signature\'s integrity (default true)' } }, ['path']) },
    { name: 'pdf_render', description: 'See a page of a PDF as an image (PNG), drawn as a viewer draws it, with its annotations and form values.', inputSchema: obj({ path: PATH, page: { type: 'integer', description: '1-based' }, dpi: { type: 'number', description: 'resolution (default 96)' }, password: PASSWORD }, ['path', 'page']) },
    { name: 'pdf_search', description: 'Find text in a PDF: each hit with its 1-based page, the rects it covers (points) and the text around it. The rects are what a highlight or a redaction takes.', inputSchema: obj({ path: PATH, query: str('the text to find (whitespace matches any whitespace)'), caseSensitive: { type: 'boolean' }, wholeWord: { type: 'boolean' }, password: PASSWORD }, ['path', 'query']) },
    { name: 'pdf_edit', description: 'Edit a PDF with a list of operations, in order, written as one new version of the file (in place, or to out). Pages are 1-based. Operations: annotate {page, type: highlight|underline|strikeout|squiggly (rects), note (at, icon), freetext (rect, text, fontSize), ink (strokes), square|circle (rect, fill), line (from, to, arrow), polygon|polyline (points), stamp (rect, name: Approved|Draft|… or image: ref), author, contents, color [r,g,b] 0..1}; reply {id, text, author, state?: Completed (resolves the thread)|None (reopens)|Accepted|Rejected|Cancelled}; update_annotation {id, contents?, color?, rect?}; delete_annotations {ids}; reorder {order}; move_pages {pages, to}; rotate {pages, by}; delete_pages {pages}; insert_blank {at, width?, height?}; insert_from {at, src (ref), pages?}; fill {values: {name: value}}; add_fields {fields: [{type: text|checkbox|radio|dropdown|list|signature, name, page, rect, …}]}; remove_fields {names}; add_radio_options {name, options: [{value, page, rect}]}; move_field {name, widget? (0-based, default 0), rect} (move or resize one widget on its page, its appearance drawn again); rename_field {name, to}; field_properties {name, required?, readOnly?, tooltip?, default?, options?, multiline?, maxLength?}; tab_order {page, order: row|column|structure or [field names]}; flatten {names?}; place_signature {page, rect, typed | strokes (0..1 in the rect) | image (ref), flatten?}; redact {marks: [{page, rect}], fill?, overlay?, repeats?} (removes the text, image pixels and vector content under each mark, and rewrites the file; repeats: true also removes metadata fields, bookmarks, attachments, scripts, form values and comments that repeat the removed words); remove_hidden {categories: [metadata|attachments|comments|formFields|hiddenText|hiddenLayers|bookmarks|actions|privateData]}; rename_layer {layer, name}; layer_default {layer, on}; lock_layer {layer, locked}; layer_order {order: [{layer, children?} | {label, children}]} (the tree a layers panel lists); layer_radio_groups {groups: [[layer, …]]} (at most one of each group on); annotation_layer {ids, layer|null} (a layer is named by its id from pdf_read); unprotect {}; outline {bookmarks: [{title, page, children}]}; labels {ranges: [{from, style: D|r|R|a|A, prefix?, start?}]}; metadata {title?, author?, subject?, keywords?}; attach {src (ref), name?, description?}; remove_attachments {names}; print_ready {}; edit_text {page, id (a text block of pdf_read objects), text?, size?, color?, family?: own|sans|serif|mono, bold?, italic?, align?: left|center|right, underline?, charSpacing? (points), hScale? (percent, the block\'s own font only)} (the block\'s words written again in place, in its own font when it has the glyphs, else an embedded Noto face; a paragraph reflows in its width); move_objects {page, moves: [{id, to: rect, turn? (90|180|270|-90, an image\'s quarter turns), flip? (x|y|both, an image mirrored)}]} (move or resize text blocks and images; an image turns or flips); delete_objects {page, ids}; replace_image {page, id, image (ref)}; add_text {page, rect, text, size?, color?, family?, bold?, italic?, align?} and add_image {page, rect, image (ref)} (page content); remove_header_footer {}; remove_bates {}; remove_watermark {}. Text in any script. A comment is added as an incremental update (what was signed stays signed); redact, delete_pages, remove_hidden, unprotect and print_ready rewrite the file. The PDF editor\'s operations are tools of their own, which search_tools finds: pdf_split, pdf_compress, pdf_protect, pdf_ocr, pdf_export, pdf_header_footer, pdf_bates, pdf_delete_layer, pdf_merge_layer, pdf_create, pdf_watermark, pdf_transitions. Writing needs a files grant over the file (as write_file), against the version you read (expect).', inputSchema: obj({ path: PATH, ops: { type: 'array', items: { type: 'object' }, description: 'the operations, in order' }, out: str('write the result here instead (a new file: expect null)'), expect: EXPECT, password: PASSWORD }, ['path', 'ops', 'expect']), principal: true },
    { name: 'pdf_sign', description: 'Sign a PDF with a certificate (a CMS detached signature, SHA-256, as an incremental update so earlier signatures stay valid): with a PKCS #12 file of the folder (p12 and its password) or, for a check of integrity only, a self-signed identity made for this call (selfSigned: {name, email?}). Into an empty signature field (field) or a new one (page, rect; no rect: invisible). An RSA or EC (P-256, P-384, P-521) key. With timestampAuthority, a timestamp from that authority; with validation, the long-term validation data. The key and its password are used in memory only.', inputSchema: obj({ path: PATH, p12: str('a .p12 or .pfx file: an address, or a path in the folder'), p12Password: str('its password'), selfSigned: { type: 'object', description: '{ name, email?, organization? }' }, field: str('an empty signature field to sign'), page: { type: 'integer', description: '1-based' }, rect: { type: 'array', items: { type: 'number' } }, reason: str('why'), location: str('where'), timestampAuthority: str('the http(s) URL of an RFC 3161 timestamp authority: the signature is timestamped there (only the hash of the signature is sent)'), validation: { type: 'boolean', description: 'after signing, add long-term validation data (every certificate, and the CRLs and OCSP responses their http URLs give now) as an incremental update' }, out: str('write the signed PDF here instead'), expect: EXPECT, password: PASSWORD }, ['path', 'expect']), principal: true },
    { name: 'pdf_pages', description: 'Make a new PDF from pages: extract {pages} to out; combine {paths} (others after this one, each a top-level bookmark) to out. The new file is written under a files grant (as write_file, expect null). Splitting a PDF into several files is pdf_split.', inputSchema: obj({ path: PATH, action: { type: 'string', enum: ['extract', 'combine'] }, pages: { type: 'array', items: { type: 'integer' } }, paths: { type: 'array', items: { type: 'string' } }, out: str('the new file'), password: PASSWORD }, ['path', 'action', 'out']), principal: true },
    { name: 'pdf_compare', description: 'Compare two PDFs: the text changes (inserted, deleted, replaced words, with where they are on the old and the new pages) and, per page, the share of pixels that differ and where.', inputSchema: obj({ a: PATH, b: PATH, visual: { type: 'boolean', description: 'compare the pages\' pixels too (default true)' } }, ['a', 'b']) },
    { name: 'pdf_build', description: 'Build the .pdf a PDF in code declares (a .pdf.tsx, .pdf.py or .pdf.rs: pages from other PDFs by ref, blank pages, comments, stamps, signatures, redactions, form fields and values, bookmarks, labels, attachments, metadata). It runs in this host\'s code sandbox, then the engine assembles it; written to out (default: beside it, <name>.pdf) under a files grant.', inputSchema: obj({ path: str('the .pdf.tsx (.py, .rs): an address, or a path in the folder'), out: str('the .pdf to write (default <name>.pdf beside it)'), expect: EXPECT }, ['path', 'expect']), principal: true },
];

/**
 * The tools' handlers. `io`: { named(ref) → address in the call's folder, bytesAt(address) → bytes | null,
 * refIn(address, ref) → the address of a ref relative to a file, write(who, { path, base64, expect }) → write_file's
 * answer, versionOf(bytes), evaluate(address) → the code file's declared document }.
 */
export function pdfToolHandlers(io) {
    const open = async (path, password) => {
        const E = await pdfEngine();
        const a = io.named(path);
        const bytes = await io.bytesAt(a);
        if (!bytes)
            throw Object.assign(Error(`${a} does not exist`), { status: 404 });
        return { E, a, bytes, pdf: await E.openPdf(new Uint8Array(bytes), password !== undefined ? { password } : {}) };
    };
    const reader = a => async ref => {
        const at = io.refIn(a, ref);
        const b = await io.bytesAt(at);
        if (!b)
            throw Error(`${at} does not exist`);
        return new Uint8Array(b);
    };
    const write = (who, path, bytes, expect) => io.write(who, { path, base64: Buffer.from(bytes).toString('base64'), expect });
    const oneBased = p => p + 1;
    return {
        async pdf_read(who, { path, password, text, objects, verify }) {
            const { E, a, bytes, pdf } = await open(path, password);
            try {
                const pages = (await pdf.pages()).map(p => ({ page: oneBased(p.index), width: p.width, height: p.height, rotate: p.rotate, label: p.label }));
                const shift = bs => bs.map(b => ({ ...b, page: b.page === null ? null : b.page + 1, children: shift(b.children) }));
                const sigs = verify === false ? await pdf.signatures() : await E.verifySignatures(pdf);
                const out = {
                    path: a,
                    version: io.versionOf(bytes),
                    size: bytes.length,
                    pageCount: pdf.pageCount,
                    pages,
                    metadata: await pdf.metadata(),
                    rights: await E.rightsOf(pdf),
                    bookmarks: shift(await pdf.outline()),
                    fields: (await pdf.fields()).map(f => ({ ...f, widgets: f.widgets.map(w => ({ ...w, page: w.page + 1 })) })),
                    annotations: (await pdf.annotations()).filter(x => x.subtype !== 'Widget' && x.subtype !== 'Popup').map(x => ({ ...x, page: x.page + 1 })),
                    signatures: sigs.map(s => ({ ...s, page: s.page === null ? null : s.page + 1 })),
                    attachments: (await pdf.attachments()).map(x => ({ name: x.name, size: x.bytes.length, ...(x.description ? { description: x.description } : {}) })),
                    layers: await pdf.layers(),
                };
                if (text) {
                    const want = text === true ? [...Array(pdf.pageCount).keys()] : text.map(p => p - 1);
                    out.text = [];
                    for (const p of want)
                        out.text.push({ page: p + 1, text: await pdf.pageText(p) });
                }
                if (objects) {
                    const want = objects === true ? [...Array(pdf.pageCount).keys()] : objects.map(p => p - 1);
                    out.objects = [];
                    for (const p of want)
                        out.objects.push({ page: p + 1, objects: await E.pageObjects(pdf, p) });
                }
                return out;
            }
            finally {
                await pdf.close();
            }
        },
        async pdf_render(who, { path, page, dpi, password }) {
            const { E, pdf } = await open(path, password);
            try {
                const [img] = await E.exportImages(pdf, { pages: [page - 1], dpi: dpi ?? 96, format: 'png' });
                return { image: Buffer.from(img.bytes).toString('base64'), width: img.width, height: img.height, page };
            }
            finally {
                await pdf.close();
            }
        },
        async pdf_search(who, { path, query, caseSensitive, wholeWord, password }) {
            const { pdf } = await open(path, password);
            try {
                return { hits: (await pdf.search(query, { caseSensitive: !!caseSensitive, wholeWord: !!wholeWord })).map(h => ({ ...h, page: h.page + 1 })) };
            }
            finally {
                await pdf.close();
            }
        },
        async pdf_edit(who, { path, ops, out, expect, password }) {
            if (!Array.isArray(ops) || !ops.length)
                throw Error('ops is a list of operations');
            // A declared operation has one tool, made from its declaration: it is not also an op of this list.
            const declared = ops.find(o => OPERATION_TOOLS[o?.op]);
            if (declared)
                throw Error(`pdf_edit has no operation ${declared.op}: it is the tool ${OPERATION_TOOLS[declared.op]} (describe_tool gives its arguments)`);
            const { E, a, bytes, pdf } = await open(path, password);
            if (out === undefined && expect !== io.versionOf(bytes))
                throw Object.assign(Error(`${a} changed since you read it (its version is ${io.versionOf(bytes)}): read it again`), { status: 409 });
            const r = await E.applyOperations(pdf, ops, { read: reader(a) });
            const written = await write(who, out ?? path, r.pdf.bytes, out === undefined ? expect : (expect ?? null));
            return { ...written, pageCount: r.pdf.pageCount, results: r.results };
        },
        async pdf_sign(who, { path, p12, p12Password, selfSigned, field, page, rect, reason, location, timestampAuthority, validation, out, expect, password }) {
            const { E, a, bytes, pdf } = await open(path, password);
            if (out === undefined && expect !== io.versionOf(bytes))
                throw Object.assign(Error(`${a} changed since you read it: read it again`), { status: 409 });
            let identity;
            if (p12) {
                const p = io.named(p12), b = await io.bytesAt(p);
                if (!b)
                    throw Error(`${p} does not exist`);
                identity = E.identityFromP12(new Uint8Array(b), String(p12Password ?? ''));
            }
            else if (selfSigned?.name)
                identity = await E.selfSignedIdentity(selfSigned);
            else
                throw Error('sign with p12 (and p12Password), or selfSigned: { name }');
            if (timestampAuthority !== undefined && !/^https?:\/\/\S+$/.test(String(timestampAuthority)))
                throw Error('timestampAuthority is the http(s) URL of an RFC 3161 timestamp authority');
            let signed = await E.signWithCertificate(pdf, { identity, ...(field ? { field } : {}), ...(page ? { page: page - 1 } : {}), ...(rect ? { rect } : {}), ...(reason ? { reason } : {}), ...(location ? { location } : {}), ...(timestampAuthority ? { timestamp: { url: timestampAuthority } } : {}) });
            let validationReport;
            if (validation) {
                const v = await E.addValidationData(signed);
                signed = v.pdf;
                validationReport = v.report;
            }
            const written = await write(who, out ?? path, signed.bytes, out === undefined ? expect : (expect ?? null));
            return { ...written, signatures: (await E.verifySignatures(signed)).map(s => ({ field: s.field, integrity: s.integrity, signer: s.signer?.commonName, ...(s.timestamp ? { timestamp: s.timestamp } : {}) })), ...(validationReport ? { validation: validationReport } : {}) };
        },
        async pdf_pages(who, { path, action, pages, paths, out, password }) {
            const { E, a, pdf } = await open(path, password);
            if (action === 'extract') {
                if (!out || !Array.isArray(pages))
                    throw Error('extract takes pages and out');
                const x = await E.extractPages(pdf, pages.map(p => p - 1));
                return { written: [await write(who, out, x.bytes, null)] };
            }
            if (action === 'combine') {
                if (!out || !Array.isArray(paths) || !paths.length)
                    throw Error('combine takes paths (the others, in order) and out');
                const files = [{ pdf, name: nameOf(a).replace(/\.pdf$/i, '') }];
                for (const p of paths) {
                    const o = await open(p);
                    files.push({ pdf: o.pdf, name: nameOf(o.a).replace(/\.pdf$/i, '') });
                }
                const c = await E.combinePdfs(files);
                return { written: [await write(who, out, c.bytes, null)], pageCount: c.pageCount };
            }
            throw Error('action is extract or combine');
        },
        async pdf_compare(who, { a, b, visual }) {
            const A = await open(a), B = await open(b);
            const r = await A.E.compare(A.pdf, B.pdf, { visual: visual !== false });
            const at = xs => xs.map(x => ({ ...x, page: x.page + 1 }));
            return { identical: r.identical, changes: r.changes.map(c => ({ ...c, old: at(c.old), new: at(c.new) })), pages: r.pages.map(p => ({ ...p, page: p.page + 1 })) };
        },
        async pdf_build(who, { path, out, expect }) {
            const E = await pdfEngine();
            const a = io.named(path);
            if (!/\.pdf\.(tsx|jsx|py|rs)$/i.test(a))
                throw Error(`${a} is not a PDF in code (<name>.pdf.tsx, .pdf.py or .pdf.rs)`);
            const doc = await io.evaluate(a);
            const target = out ?? `${folderOf(a)}/${nameOf(a).replace(/\.pdf\.(tsx|jsx|py|rs)$/i, '.pdf')}`;
            const built = await E.buildPdf(doc, { read: reader(a), file: nameOf(target) });
            const written = await write(who, target, built.pdf.bytes, expect);
            return { ...written, pageCount: built.pdf.pageCount };
        },
    };
}

export { parseAddress };

const TSA_SETTING = 'pdf.timestampAuthority';
/** The pdf app's settings as apps.json declares them: one declaration, for the page and for this host. */
async function pdfSettingsDefined() {
    if (SETTINGS[TSA_SETTING])
        return true;
    const index = JSON.parse(await readFile(new URL('../../appkit/workbench/apps.json', import.meta.url), 'utf8'));
    const app = (index.apps ?? []).find(a => a.name === 'pdf');
    if (app?.settings && !SETTINGS[TSA_SETTING])
        defineSettings('pdf', settingsFromJson('pdf', app.settings));
    return !!SETTINGS[TSA_SETTING];
}

/**
 * POST /pdf/timestamp: the page's RFC 3161 request, sent to the timestamp authority this computer's own settings name
 * (`pdf.timestampAuthority` at its global or user level; `settings()` merges only those, never a folder's). An
 * authority sends no CORS headers, so the page asks through its host; the host posts to that one URL and no other, so
 * it is not a proxy. → [status, body, type].
 */
export async function forwardTimestamp(settings, body) {
    if (!(await pdfSettingsDefined()))
        return [409, 'this installation declares no pdf.timestampAuthority setting', 'text/plain'];
    const url = (await settings()).get(TSA_SETTING);
    if (typeof url !== 'string' || !/^https?:\/\/\S+$/.test(url))
        return [409, 'no timestamp authority: set pdf.timestampAuthority in this computer\'s settings', 'text/plain'];
    if (!body.length || body[0] !== 0x30)
        return [400, 'the body is an RFC 3161 TimeStampReq (DER)', 'text/plain'];
    try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/timestamp-query' }, body, signal: AbortSignal.timeout(20_000) });
        if (!r.ok)
            return [502, `the timestamp authority answered ${r.status}`, 'text/plain'];
        return [200, Buffer.from(await r.arrayBuffer()), 'application/timestamp-reply'];
    }
    catch (e) {
        return [502, `the timestamp authority could not be reached: ${e.message}`, 'text/plain'];
    }
}
