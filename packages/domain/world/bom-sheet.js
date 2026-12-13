/**
 * A bill of materials in a spreadsheet, quoted against the storefronts (docs/wave-j.md §14, docs/formats.md § a BOM
 * sheet). The table editor reads a sheet whose header names a part (an MPN, an item, a value, a footprint or an IPN)
 * into the purchase list the api's `POST /catalogs/quote` takes, and writes the quote's lock back as `quote_*`
 * columns of the same rows. Pure: the editor owns the request and the undo step.
 */

/** The purchase list's fields, and the header words that name each (compared without case, spaces or punctuation). */
const FIELDS = {
    id: ['id', 'line', 'lineid'],
    quantity: ['quantity', 'qty', 'count'],
    refs: ['refs', 'references', 'reference', 'designator', 'designators', 'refdes'],
    manufacturer: ['manufacturer', 'mfr', 'mfg', 'maker'],
    mpn: ['mpn', 'partnumber', 'manufacturerpartnumber', 'mfrpartnumber', 'mfrpn'],
    value: ['value', 'item', 'description', 'name'],
    footprint: ['footprint', 'package'],
    engineeringPartId: ['ipn', 'engineeringpartid', 'internalpartnumber'],
};
const IDENTITY = ['mpn', 'value', 'footprint', 'engineeringPartId'];

/** What the editor writes for each quoted line, in this order, after the sheet's own columns. */
export const QUOTE_COLUMNS = ['quote_supplier', 'quote_sku', 'quote_ordered', 'quote_unit', 'quote_extended', 'quote_currency', 'quote_stock', 'quote_lead_days', 'quote_status'];

const word = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/** The column of each purchase-list field in a header row, or null when the header names no part. */
export function bomColumns(header = []) {
    const words = header.map(word), at = {};
    for (const [field, names] of Object.entries(FIELDS)) {
        const c = words.findIndex(w => names.includes(w));
        if (c >= 0)
            at[field] = c;
    }
    return IDENTITY.some(f => at[f] !== undefined) ? at : null;
}

/**
 * The purchase list of a sheet's rows (row 0 is the header). → { list: { id, name, lines }, rowOf: Map(lineId → row),
 * skipped: [{ row, reason }] } (rows are 0-based), or null when the header names no part. A row is skipped, and said,
 * when its quantity is not a whole number above zero or it names no part; an empty row is passed over.
 */
export function bomSheetLines(rows, { id = 'sheet', name = 'BOM' } = {}) {
    const at = bomColumns(rows[0]);
    if (!at)
        return null;
    const cell = (row, f) => (at[f] === undefined ? '' : String(row[at[f]] ?? '').trim());
    const lines = [], rowOf = new Map(), skipped = [];
    for (let r = 1; r < rows.length; r++) {
        const row = rows[r] ?? [];
        if (!row.some(v => String(v ?? '').trim()))
            continue;
        const refs = cell(row, 'refs').split(/[\s,;]+/).filter(Boolean);
        const qty = cell(row, 'quantity');
        const quantity = qty ? Number(qty) : Math.max(1, refs.length);
        if (!Number.isInteger(quantity) || quantity <= 0) {
            skipped.push({ row: r, reason: 'bad_quantity' });
            continue;
        }
        const manufacturer = cell(row, 'manufacturer'), mpn = cell(row, 'mpn'), footprint = cell(row, 'footprint'), engineeringPartId = cell(row, 'engineeringPartId');
        // An MPN with no manufacturer is still a search: the api takes manufacturer + mpn as one identity, so it goes as the value.
        const value = cell(row, 'value') || (mpn && !manufacturer ? mpn : '');
        if (!engineeringPartId && !(manufacturer && mpn) && !value && !footprint) {
            skipped.push({ row: r, reason: 'no_part_identity' });
            continue;
        }
        let lineId = cell(row, 'id') || `row-${r + 1}`;
        if (rowOf.has(lineId))
            lineId = `${lineId}@row-${r + 1}`;
        rowOf.set(lineId, r);
        lines.push({
            id: lineId, quantity, refs,
            ...(engineeringPartId ? { engineeringPartId } : {}),
            ...(manufacturer ? { manufacturer } : {}),
            ...(mpn ? { mpn } : {}),
            ...(value ? { value } : {}),
            ...(footprint ? { footprint } : {}),
        });
    }
    return { list: { id, name, lines }, rowOf, skipped };
}

/**
 * The cells that write a quote's lock into the sheet: `quote_*` columns, reused where the header has them and added
 * after its last column where not. A selected line gets its offer and its binding (`option`: somebody is bound by it;
 * `record`: a price seen, nobody bound); an unresolved line gets only its reason; a skipped row its reason. → [{ r, c, value }].
 */
export function quoteCells(rows, lock, rowOf, skipped = []) {
    const header = rows[0] ?? [];
    const col = {};
    let next = header.length;
    for (const name of QUOTE_COLUMNS) {
        const c = header.findIndex(v => word(v) === word(name));
        col[name] = c >= 0 ? c : next++;
    }
    const cells = QUOTE_COLUMNS.filter(name => word(header[col[name]]) !== word(name)).map(name => ({ r: 0, c: col[name], value: name }));
    const put = (r, values) => {
        for (const name of QUOTE_COLUMNS)
            cells.push({ r, c: col[name], value: values[name] ?? '' });
    };
    for (const s of lock.selections ?? []) {
        const r = rowOf.get(s.lineId);
        if (r === undefined)
            continue;
        put(r, {
            quote_supplier: s.supplier, quote_sku: s.sku, quote_ordered: String(s.orderedQuantity),
            quote_unit: String(s.unitPrice), quote_extended: String(s.extendedPrice), quote_currency: s.currency,
            quote_stock: s.stock === undefined ? '' : String(s.stock), quote_lead_days: s.leadTimeDays === undefined ? '' : String(s.leadTimeDays),
            quote_status: s.binding,
        });
    }
    for (const u of lock.unresolved ?? []) {
        const r = rowOf.get(u.lineId);
        if (r !== undefined)
            put(r, { quote_status: u.reason });
    }
    for (const s of skipped)
        put(s.row, { quote_status: s.reason });
    return cells;
}
