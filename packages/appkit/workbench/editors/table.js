/** Spreadsheet editor (.csv .tsv .xlsx). The grid is in table-editor.js, which loads on first use, or on hover to warm it. */
import { palette, surface, drawGrid } from '../picture.js';
const load = () => import('./table-editor.js');
/** The cells a tile has room for. */
const ROWS = 12, COLUMNS = 10;
const NUMERIC = /^[-+]?[$€£¥]?\s?\d[\d,]*(\.\d+)?%?$/;
export default {
    load,
    id: 'table', name: 'Table editor', extensions: ['.csv', '.tsv', '.xlsx'], defaults: true, capabilities: { edit: true },
    async mount(container, file, ctx) {
        // A BOM sheet is quoted at the storefronts through the platform door (docs/formats.md § a BOM sheet).
        const quote = body => import('./plan-shared.js').then(m => m.hostPost('/platform/v1/catalogs/quote', body));
        return (await load()).openTable(container, file, { source: ctx.source, path: ctx.path, onOpenPath: ctx.onOpenPath, focused: ctx.focused, surface: ctx.surface, quote });
    },
    /**
     * The first cells as the grid shows them (docs/suggestions.md § previews): column letters, row numbers, the first
     * sheet of a workbook (its cells' own text) or the rows of a delimited file, its first row a header as the editor
     * pins it. Numbers align right.
     */
    async preview(file, ctx) {
        const xlsx = /\.xlsx$/i.test(file.name);
        const [{ parseDelimited, delimiterFor }, { readXlsx, sheetToTable }] = await Promise.all([import('../../../domain/world/table.js'), import('../../../domain/world/xlsx.js')]);
        const rows = xlsx ? sheetToTable((await readXlsx(file.bytes)).sheets[0] ?? { name: '', rows: [] }).rows : parseDelimited(new TextDecoder().decode(file.bytes.slice(0, 64 * 1024)), delimiterFor(file.name)).rows;
        const cells = rows.slice(0, ROWS).map(r => r.slice(0, COLUMNS).map(v => ({ text: String(v ?? ''), align: NUMERIC.test(String(v ?? '').trim()) ? 'right' : 'left' })));
        return drawGrid(surface(ctx.width, ctx.height), cells, { colors: palette(ctx.theme), header: !xlsx }).canvas;
    }
};
