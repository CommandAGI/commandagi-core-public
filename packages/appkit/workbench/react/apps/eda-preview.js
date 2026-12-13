/**
 * The circuit editor's picture of a file (docs/suggestions.md § previews), drawn by its own renderers without its React
 * editor: a schematic (`.sch.tsx`, `.sch.py`, `.sch.rs`, `.kicad_sch`) as its sheet, a board (`.pcb.tsx`, `.kicad_pcb`)
 * as its copper, silkscreen and outline, a KiCad symbol library (`.kicad_sym`) as its first symbol on a sheet, a
 * footprint (`.kicad_mod`) as a board that holds it alone, and a KiCad project (`.kicad_pro`) as the schematic of its name beside it,
 * else the board of its name. The bundler builds it as dist-apps/previews/eda.js (apps.json `preview`).
 *
 * A schematic follows the theme: in the light theme it is on white paper, in KiCad's and the editor's colours; in the
 * dark theme on a dark sheet, each of those colours taken to a shell token (sch-theme.ts DARK_SHEET, the editor's own
 * mapping). A board is drawn on the plot's dark or light background.
 */
import { runInWorker } from '../../../../domain/document/code/index.ts';
import { openCodeDocument, codeKindOf } from '../../../../applets/eda/src/model/code-document.ts';
import { exportKicadSch } from '../../../../applets/eda/src/model/kicad-export.ts';
import { importKicad } from '../../../../applets/eda/src/model/kicad-import.ts';
import { circuitHasBoard } from '../../../../applets/eda/src/model/files.ts';
import { sheetView } from '../../../../applets/eda/src/ui/lib/sheet-view.ts';
import { SchDocument } from '../../../../applets/eda/src/lib/model/sch-doc.ts';
import { renderSchSvg, SCH_COLORS } from '../../../../applets/eda/src/lib/render/sch-scene.ts';
import { sheetInTheme, sheetPalette } from '../../../../applets/eda/src/lib/render/sch-theme.ts';
import { sheetBBox } from '../../../../applets/eda/src/ui/render/sch-bbox.ts';
import { projectBoard } from '../../../../applets/eda/src/lib/model/board-view.ts';
import { fillZones } from '../../../../applets/eda/src/lib/engine/zone-fill.ts';
import { plotPcb } from '../../../../applets/eda/src/lib/export/plot-pcb.ts';
import { svgDocumentPicture } from '../../picture.js';

/** A schematic's SVG in the theme (the editor's one mapping, sch-theme.ts). */
const inTheme = (svg, ctx) => svg && sheetInTheme(svg, sheetPalette(ctx.theme === 'light' ? 'light' : 'dark', ctx.rgb));
/** A KiCad schematic's sheet, fitted to what it draws (the editor's read-only preview, SchPreview). */
function kicadSheet(text) {
    const doc = SchDocument.parse(text);
    // A sheet with nothing on it has nothing to draw: its tile shows the glyph, not a blank page.
    if (![doc.symbols(), doc.wires(), doc.labels(), doc.texts()].some(list => list.length))
        return null;
    const b = sheetBBox(doc);
    const w = Math.max(b.maxX - b.minX, 50), h = Math.max(b.maxY - b.minY, 50), pad = Math.max(w, h) * .04;
    return renderSchSvg(doc, { background: SCH_COLORS.background, bounds: { x: b.minX - pad, y: b.minY - pad, width: w + pad * 2, height: h + pad * 2 } }).svg;
}
/** A circuit's schematic: its native sheet, else the KiCad schematic it carries, else null. */
function schematicSvg(graph) {
    const native = sheetView(graph, { background: SCH_COLORS.background });
    if (native)
        return native.svg;
    const attached = exportKicadSch(graph);
    return attached ? kicadSheet(attached) : null;
}
/** A board's plot: copper, silkscreen and outline, zones filled, on the theme's background. */
function boardSvg(graph, theme) {
    const board = projectBoard(graph);
    if (![board.footprints(), board.tracks(), board.arcs(), board.zones(), board.graphics()].some(list => list.length))
        return null;
    fillZones(board);
    return plotPcb(board, { dark: theme !== 'light' }).svg;
}

/** The first top-level `(symbol "…" …)` of a KiCad symbol library, and its name, or null (paren matching on the text). */
function firstLibrarySymbol(text) {
    const at = text.search(/\(symbol\s+"/);
    if (at < 0)
        return null;
    let depth = 0, inString = false;
    for (let i = at; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            if (c === '\\')
                i++;
            else if (c === '"')
                inString = false;
        }
        else if (c === '"')
            inString = true;
        else if (c === '(')
            depth++;
        else if (c === ')' && --depth === 0) {
            const block = text.slice(at, i + 1), name = /^\(symbol\s+"((?:[^"\\]|\\.)*)"/.exec(block)?.[1];
            return name ? { name, block } : null;
        }
    }
    return null;
}
/** A KiCad symbol library's first symbol, placed alone on a sheet (`.kicad_sym`: a library holds no sheet of its own). */
export function kicadSymbolSheet(text) {
    const first = firstLibrarySymbol(text);
    if (!first)
        return null;
    const id = `lib:${first.name}`, block = first.block.replace(/^\(symbol\s+"(?:[^"\\]|\\.)*"/, `(symbol ${JSON.stringify(id)}`);
    return kicadSheet(`(kicad_sch (version 20231120) (generator "commandagi") (lib_symbols ${block}) (symbol (lib_id ${JSON.stringify(id)}) (at 100 100 0) (unit 1) (property "Reference" "U1" (at 100 95 0)) (property "Value" ${JSON.stringify(first.name)} (at 100 105 0))))`);
}

/** A footprint (`.kicad_mod`) on a board that holds it alone. */
export function kicadFootprintBoard(text, theme) {
    const placed = text.trim().replace(/^\(footprint\s+("(?:[^"\\]|\\.)*")/, '(footprint $1 (at 100 100)');
    return boardSvg(importKicad({ pcbText: `(kicad_pcb (version 20240108) (generator "commandagi") ${placed})` }, { id: 'preview' }).graph, theme);
}

export async function preview(file, ctx) {
    const name = file.name, text = new TextDecoder().decode(file.bytes);
    let svg = null;
    const kicadBoard = pcbText => boardSvg(importKicad({ pcbText }, { id: 'preview' }).graph, ctx.theme);
    if (/\.kicad_sch$/i.test(name))
        svg = inTheme(kicadSheet(text), ctx);
    else if (/\.kicad_pcb$/i.test(name))
        svg = kicadBoard(text);
    else if (/\.kicad_sym$/i.test(name))
        svg = inTheme(kicadSymbolSheet(text), ctx);
    // A footprint is a board that holds it alone.
    else if (/\.kicad_mod$/i.test(name))
        svg = kicadFootprintBoard(text, ctx.theme);
    else if (/\.kicad_pro$/i.test(name)) {
        // A project file holds settings only. KiCad names its root schematic and its board after the project.
        const stem = name.replace(/\.kicad_pro$/i, ''), member = async ext => { const f = await ctx.read(`${stem}.${ext}`); return f ? new TextDecoder().decode(f.bytes) : null; };
        const sch = await member('kicad_sch'), sheet = sch ? kicadSheet(sch) : null, pcb = sheet ? null : await member('kicad_pcb');
        svg = sheet ? inTheme(sheet, ctx) : pcb ? kicadBoard(pcb) : null;
    }
    else {
        const kind = codeKindOf(name);
        if (!kind)
            return null;
        const read = async path => { const f = await ctx.read(path); return f ? new TextDecoder().decode(f.bytes) : null; };
        const run = async (path, source, inputs) => (await runInWorker({ path, source, inputs: inputs ?? {} })).graph;
        const { graph } = await openCodeDocument(name, text, { read, run });
        // A board file opens on the board, a schematic on its sheet (apps.json `mode`); each falls back to the other.
        svg = kind === 'pcb' && circuitHasBoard(graph) ? boardSvg(graph, ctx.theme) : inTheme(schematicSvg(graph), ctx) ?? (circuitHasBoard(graph) ? boardSvg(graph, ctx.theme) : null);
    }
    return svg ? svgDocumentPicture(svg, { width: ctx.width, height: ctx.height, ground: ctx.color('bg-1') }) : null;
}
