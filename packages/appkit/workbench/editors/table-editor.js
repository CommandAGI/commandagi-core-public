/* Spreadsheet editor for .csv / .tsv / .xlsx. It renders only the visible row window. */
import { h, button, tool, notice } from '../dom.js';
import { parseDelimited, serializeDelimited, delimiterFor, columnName, cellRef, width, setCell, insertRow, deleteRow, insertColumn, deleteColumn, applyEdit, filterRows } from '../../../domain/world/table.js';
import { readXlsx, sheetToTable, writeXlsx, tablesToSheets } from '../../../domain/world/xlsx.js';
import { bomColumns, bomSheetLines, quoteCells } from '../../../domain/world/bom-sheet.js';
import { canWrite, editedName, ensureEditorStyles, draftKey, getDraft, setDraft, choose, writeInPlace, writeSibling, downloadBytes, resumeOf } from './save.js';
import { l10n } from '../i18n.js';
import { headerActions } from './chrome.js';
import { showKey } from '../keybindings.js';

const ROW_H = 22, OVERSCAN = 12, DEFAULT_W = 120, MIN_W = 36, UNDO_LIMIT = 200;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const show = v => String(v ?? '').replace(/\r?\n/g, '⏎');

function fxGrid(rows, formulas) {
    const fx = rows.map(() => []);
    for (const [key, f] of formulas ?? []) {
        const [r, c] = key.split(',').map(Number);
        setCell(fx, r, c, f);
    }
    return fx;
}

/**
 * The bar holds the grid's tools; save, overwrite and download lead the pane's ⋯ menu and the unsaved dot sits beside the file's name (`surface`, chrome.js headerActions).
 * `quote(body)` → { ok, status, json }: the api's `POST /catalogs/quote`. With it, a sheet whose header names a part has a quote tool (domain/world/bom-sheet.js).
 */
export async function openTable(container, file, { source, path, onOpenPath, focused = true, surface = null, quote = null } = {}) {
    await ensureEditorStyles();
    const name = file.name, isXlsx = /\.xlsx$/i.test(name), delimiter = delimiterFor(name);
    const key = draftKey(source, path, name);
    let framing = null, sheets;
    if (isXlsx)
        sheets = (await readXlsx(file.bytes)).sheets.map(sheetToTable).map(t => ({ name: t.name, rows: t.rows, fx: fxGrid(t.rows, t.formulas) }));
    else {
        const parsed = parseDelimited(new TextDecoder().decode(file.bytes), delimiter);
        framing = { delimiter, eol: parsed.eol, bom: parsed.bom, trailingNewline: parsed.trailingNewline || !parsed.rows.length };
        sheets = [{ name, rows: parsed.rows, fx: [] }];
    }
    for (const s of sheets)
        s.widths = [];
    // The workbench can remount panes (e.g. on focus change). A session keeps edits, undo history,
    // selection and scroll across remounts while the file on the source does not change.
    const session = getDraft(key), kept = resumeOf(session, file.bytes);
    const resume = !!kept;
    let changed = !!kept?.changed;
    // The edits of a changed file were made on the version read before the change: the save names that one, and merges
    // from its bytes (save.js writeInPlace: nobody is asked).
    let version = changed ? session.version : file.version, base = changed ? session.original : file.bytes;
    if (resume)
        sheets = session.sheets;
    const hasFormulas = sheets.some(s => s.fx.some(r => r.some(Boolean)));
    const writable = canWrite(source) && !!path, owned = new Map();
    let active = resume ? session.active : 0, header = resume ? session.header : !isXlsx, sel = resume ? session.sel : { r: 0, c: 0 }, editing = null;
    let query = resume ? session.query : '', order = [], undo = resume ? session.undo : [], redo = resume ? session.redo : [], cleanDepth = resume ? session.cleanDepth : 0, frame = 0, filterTimer = 0;
    let annotating = false, annotatedCells = new Map();
    const sheet = () => sheets[active];
    const dirty = () => undo.length !== cleanDepth;

    // ---- DOM ----
    const root = h('div', { class: 'ed ed-table' });
    const filter = h('input', { class: 'ed-filter', type: 'search', placeholder: l10n('workbench.ui.filter-rows', 'Filter rows…'), 'aria-label': l10n('workbench.ui.filter-rows-2', 'Filter rows'), onInput: () => { clearTimeout(filterTimer); filterTimer = setTimeout(() => { query = filter.value; refilter(); }, 120); } });
    const headerBtn = tool('header-row', l10n('workbench.ui.header-row', 'Header row'), () => { commit(); header = !header; refilter(); }, { 'aria-pressed': String(header), title: l10n('workbench.ui.pin-row-1-as-a-sticky', 'Pin row 1 as a sticky header') });
    const undoBtn = tool('undo', l10n('workbench.ui.undo', 'Undo'), () => undoLast(), { title: l10n('workbench.ui.undo-ctrl-z', 'Undo (ctrl+z)') });
    const bar = h('div', { class: 'ed-bar' }, filter, h('span', { class: 'ed-sep' }), tool('row-plus', l10n('workbench.ui.insert-row-below-selection', 'Insert row below selection'), () => addRow()), tool('row-minus', l10n('workbench.ui.delete-selected-row', 'Delete selected row'), () => removeRow()), tool('col-plus', l10n('workbench.ui.insert-column-right-of-selection', 'Insert column right of selection'), () => addCol()), tool('col-minus', l10n('workbench.ui.delete-selected-column', 'Delete selected column'), () => removeCol()), h('span', { class: 'ed-sep' }), headerBtn, undoBtn);
    const quoteBtn = quote ? tool('tag', l10n('workbench.ui.quote-bom', 'Quote'), () => quoteSheet(), { title: l10n('workbench.ui.quote-bom-title', 'Price these lines at the storefronts: writes quote_* columns') }) : null;
    if (quoteBtn)
        bar.append(h('span', { class: 'ed-sep' }), quoteBtn);
    const notes = h('div', { class: 'ed-notes' });
    const colgroup = h('colgroup'), thead = h('thead'), tbody = h('tbody');
    const table = h('table', { class: 'ed-sheet' }, colgroup, thead, tbody);
    const grid = h('div', { class: 'ed-grid', tabindex: '0', role: 'grid', 'aria-label': l10n('workbench.ui.name-cells', '{name} cells', { name }) }, table);
    const tabs = h('div', { class: 'ed-sheets', role: 'tablist' });
    const status = h('div', { class: 'ed-status' });
    root.append(bar, notes, grid, tabs, status);
    container.append(root);

    if (isXlsx)
        notes.append(notice(l10n('workbench.ui.values-only-saving-writes-cell-values', 'Values only: saving writes cell values{value}; formatting, formulas, merged cells, charts, comments and defined names are dropped. The original is kept unless you explicitly overwrite it.', { value: hasFormulas ? l10n('workbench.ui.formulas-are-replaced-by-their-cached', ' (formulas are replaced by their cached results)') : '' }), 'warn'));
    if (resume && !changed && undo.length !== cleanDepth)
        notes.append(notice(l10n('workbench.ui.restored-unsaved-edits-from-this-session', 'Restored unsaved edits from this session (held in memory only).'), 'warn'), h('div', { class: 'toolbar' }, button(l10n('workbench.ui.discard-edits', 'Discard edits'), () => { discarding = true; setDraft(key, undefined); rerender(); })));
    let rerender = () => { }, discarding = false, disposed = false;

    // ---- rendering ----
    const cols = () => Math.max(width(sheet().rows), 1);
    const colW = c => sheet().widths[c] ?? DEFAULT_W;
    function refilter() {
        const rows = sheet().rows, start = header ? 1 : 0;
        order = filterRows(rows, query, start).filter(r => r >= start);
        headerBtn.setAttribute('aria-pressed', String(header));
        paintFrame(true);
    }
    function paintHead() {
        const n = cols();
        colgroup.replaceChildren(h('col', { style: { width: '48px' } }), ...Array.from({ length: n }, (_, c) => h('col', { style: { width: colW(c) + 'px' } })));
        table.style.width = 48 + Array.from({ length: n }, (_, c) => colW(c)).reduce((a, b) => a + b, 0) + 'px';
        const letters = h('tr', { class: 'ed-letters' }, h('th', { class: 'ed-corner' }), Array.from({ length: n }, (_, c) => {
            const handle = h('span', { class: 'ed-resize', onPointerdown: e => resizeStart(e, c) });
            return h('th', { class: c === sel.c ? 'on' : '', onClick: () => { commit(); select(sel.r, c); } }, columnName(c), handle);
        }));
        thead.replaceChildren(letters);
        if (header) {
            const r = 0, row = sheet().rows[0] ?? [];
            thead.append(h('tr', { class: 'ed-headrow' }, h('th', { class: 'ed-rn' + (sel.r === 0 ? ' on' : '') }, '1'), Array.from({ length: n }, (_, c) => cellTd(r, c, row[c]))));
        }
    }
    function cellTd(r, c, value) {
        const fx = sheet().fx[r]?.[c];
        const ann = annotatedCells.get(`${sheet().name}:${r},${c}`) ?? annotatedCells.get(`*:${r},${c}`);
        const td = h('td', { class: (r === sel.r && c === sel.c ? 'sel' : '') + (fx ? ' fx' : '') + (ann ? ' ed-cell-ann' : '') + (typeof value === 'string' && /^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(value) ? ' num' : ''), ...(ann ? { title: `#${ann.index}: ${ann.text}` } : {}) });
        td.dataset.r = r;
        td.dataset.c = c;
        if (editing && editing.r === r && editing.c === c)
            td.append(editing.input);
        else
            td.textContent = show(value);
        return td;
    }
    function paintFrame(head = false) {
        cancelAnimationFrame(frame);
        frame = 0;
        if (head)
            paintHead();
        const n = cols(), rows = sheet().rows;
        const top = Math.max(0, Math.floor(grid.scrollTop / ROW_H) - OVERSCAN);
        const count = Math.ceil((grid.clientHeight || 600) / ROW_H) + OVERSCAN * 2;
        const end = Math.min(order.length, top + count);
        const frag = document.createDocumentFragment();
        frag.append(h('tr', { class: 'ed-spacer', style: { height: top * ROW_H + 'px' } }));
        for (let k = top; k < end; k++) {
            const r = order[k], row = rows[r] ?? [];
            const tr = h('tr', {}, h('th', { class: 'ed-rn' + (r === sel.r ? ' on' : '') }, String(r + 1)));
            for (let c = 0; c < n; c++)
                tr.append(cellTd(r, c, row[c]));
            frag.append(tr);
        }
        frag.append(h('tr', { class: 'ed-spacer', style: { height: (order.length - end) * ROW_H + 'px' } }));
        tbody.replaceChildren(frag);
        if (editing && editing.input.isConnected && document.activeElement !== editing.input)
            editing.input.focus({ preventScroll: true });
        if (head)
            paintChrome();
    }
    const schedule = () => { if (!frame)
        frame = requestAnimationFrame(() => paintFrame()); };
    function paintChrome() {
        undoBtn.disabled = !undo.length;
        if (quoteBtn)
            quoteBtn.hidden = !bomColumns(sheet().rows[0]);
        const s = sheet(), value = s.rows[sel.r]?.[sel.c] ?? '', fx = s.fx[sel.r]?.[sel.c];
        status.replaceChildren(h('span', { class: 'ed-ref' }, cellRef(sel.r, sel.c)), fx ? h('span', { class: 'ed-fx', title: l10n('workbench.ui.formula-cached-value-shown-saving-writes', 'Formula (cached value shown; saving writes the value)') }, '=' + fx) : h('span', { class: 'ed-val' }, value.length > 200 ? value.slice(0, 200) + '…' : value), h('span', { class: 'ed-grow' }), h('span', {}, l10n('workbench.ui.length-rows-cols-cols-value', '{length} rows × {cols} cols{value}', { length: s.rows.length, cols: cols(), value: query ? l10n('workbench.ui.length-match-value', ' · {length} match{value}', { length: order.length, value: header ? l10n('workbench.ui.header-pinned', ' (header pinned)') : '' }) : '' })));
        if (sheets.length > 1 || isXlsx)
            tabs.replaceChildren(...sheets.map((t, i) => button(t.name, () => { commit(); active = i; sel = { r: 0, c: 0 }; grid.scrollTop = 0; refilter(); }, { role: 'tab', 'aria-selected': String(i === active), class: i === active ? 'on' : '' })));
        else
            tabs.hidden = true;
        paintDot();
    }

    // ---- selection + navigation ----
    const navOrder = () => header && sheet().rows.length ? [0, ...order] : order;
    function select(r, c, { scroll = true } = {}) {
        sel = { r: Math.max(0, r), c: Math.max(0, Math.min(c, cols() - 1)) };
        if (scroll) {
            const k = order.indexOf(sel.r);
            if (k >= 0) {
                const y = k * ROW_H, headH = ROW_H * (header ? 2 : 1);
                if (y < grid.scrollTop)
                    grid.scrollTop = y;
                else if (y + ROW_H > grid.scrollTop + grid.clientHeight - headH)
                    grid.scrollTop = y + ROW_H - grid.clientHeight + headH;
            }
            const x = 48 + Array.from({ length: sel.c }, (_, i) => colW(i)).reduce((a, b) => a + b, 0);
            if (x < grid.scrollLeft + 48)
                grid.scrollLeft = x - 48;
            else if (x + colW(sel.c) > grid.scrollLeft + grid.clientWidth)
                grid.scrollLeft = x + colW(sel.c) - grid.clientWidth;
        }
        paintFrame(true);
    }
    function move(dr, dc) {
        const nav = navOrder();
        let k = nav.indexOf(sel.r);
        if (k < 0)
            k = 0;
        k = Math.max(0, Math.min(nav.length - 1, k + dr));
        select(nav[k] ?? 0, sel.c + dc);
    }

    // ---- edits (undoable groups) ----
    function record(group) {
        if (undo.length < cleanDepth)
            cleanDepth = -1;
        undo.push({ sheet: active, edits: group });
        if (undo.length > UNDO_LIMIT) {
            undo.shift();
            cleanDepth--;
        }
        redo = [];
        saveDraft();
    }
    function both(fn) {
        const s = sheet();
        return [{ grid: 'rows', edit: fn(s.rows) }, { grid: 'fx', edit: fn(s.fx) }];
    }
    function replay(entry, stackTo) {
        active = entry.sheet;
        const s = sheet(), back = [];
        for (const e of [...entry.edits].reverse())
            back.push({ grid: e.grid, edit: applyEdit(s[e.grid], e.edit) });
        stackTo.push({ sheet: entry.sheet, edits: back });
        refilter();
        saveDraft();
    }
    function undoLast() {
        commit();
        const entry = undo.pop();
        if (entry)
            replay(entry, redo);
    }
    function redoLast() {
        commit();
        const entry = redo.pop();
        if (!entry)
            return;
        const keep = redo;
        replay(entry, undo);
        redo = keep;
    }
    function setValue(r, c, value) {
        const s = sheet();
        if ((s.rows[r]?.[c] ?? '') === value)
            return;
        const group = [{ grid: 'rows', edit: setCell(s.rows, r, c, value) }];
        if (s.fx[r]?.[c])
            group.push({ grid: 'fx', edit: setCell(s.fx, r, c, '') });
        record(group);
    }
    function addRow() {
        commit();
        const at = sheet().rows.length ? sel.r + 1 : 0;
        record(both(g => insertRow(g, at, [])));
        refilter();
        select(at, sel.c);
    }
    function removeRow() {
        commit();
        if (!sheet().rows.length)
            return;
        record(both(g => deleteRow(g, sel.r)));
        refilter();
        select(Math.min(sel.r, sheet().rows.length - 1), sel.c);
    }
    function addCol() {
        commit();
        const at = sel.c + 1;
        record(both(g => insertColumn(g, at)));
        sheet().widths.splice(at, 0, undefined);
        refilter();
        select(sel.r, at);
    }
    function removeCol() {
        commit();
        if (!width(sheet().rows))
            return;
        record(both(g => deleteColumn(g, sel.c)));
        sheet().widths.splice(sel.c, 1);
        refilter();
        select(sel.r, sel.c);
    }

    // The quote is one undo step; its numbers are the storefronts' at that moment and are not refreshed (docs/formats.md § a BOM sheet).
    async function quoteSheet() {
        commit();
        const at = active, read = bomSheetLines(sheet().rows, { id: `sheet:${name}#${sheet().name}`, name: `${name} ${sheet().name}` });
        notes.querySelector('.ed-quote')?.remove();
        const tell = (text, tone) => { const n = notice(text, tone); n.classList.add('ed-quote'); notes.append(n); };
        if (!read?.list.lines.length)
            return tell(l10n('workbench.ui.no-line-names-a-part', 'No line names a part (an mpn, an item, a value, a footprint or an ipn).'), 'warn');
        quoteBtn.disabled = true;
        const r = await quote({ bom: read.list, buildQuantity: 1 }).finally(() => { quoteBtn.disabled = false; });
        if (disposed)
            return;
        if (!r.ok)
            return tell(r.status === 401 ? l10n('workbench.ui.sign-in-to-quote-at-the-storefronts', 'Sign in to quote at the storefronts.') : l10n('workbench.ui.the-quote-failed-reason', 'The quote failed: {reason}', { reason: r.json?.error ?? String(r.status) }), 'error');
        active = at;
        const s = sheet(), group = [];
        for (const { r: row, c, value } of quoteCells(s.rows, r.json.lock, read.rowOf, read.skipped)) {
            if ((s.rows[row]?.[c] ?? '') === value)
                continue;
            group.push({ grid: 'rows', edit: setCell(s.rows, row, c, value) });
            if (s.fx[row]?.[c])
                group.push({ grid: 'fx', edit: setCell(s.fx, row, c, '') });
        }
        if (group.length)
            record(group);
        refilter();
        const totals = Object.entries(r.json.lock.totals ?? {}).map(([currency, amount]) => `${amount} ${currency}`).join(' + ') || '0';
        tell(l10n('workbench.ui.quoted-count-of-lines-total-quote', 'Quoted {count} of {lines} lines · {totals} · quote {hash}', { count: r.json.lock.selections.length, lines: read.list.lines.length, totals, hash: String(r.json.quote?.hash ?? '').slice(0, 12) }), r.json.lock.unresolved.length || read.skipped.length ? 'warn' : 'success');
    }

    // ---- cell editing ----
    function startEdit(initial) {
        if (editing)
            return;
        const { r, c } = sel, value = sheet().rows[r]?.[c] ?? '';
        const input = h('textarea', { class: 'ed-input', rows: 1, spellcheck: false, 'aria-label': l10n('workbench.ui.edit-cellref', 'Edit {cellRef}', { cellRef: cellRef(r, c) }) });
        input.value = initial ?? value;
        editing = { r, c, input, original: value };
        input.addEventListener('keydown', editKey);
        // A re-render of the row window moves the textarea, so only a blur that stays commits.
        input.addEventListener('blur', () => setTimeout(() => { if (editing?.input === input && !editing.closing && document.activeElement !== input)
            commit(); }, 0));
        paintFrame(true);
        input.focus();
        const end = input.value.length;
        input.setSelectionRange(end, end);
    }
    function commit(cancel = false) {
        if (!editing)
            return;
        const e = editing;
        e.closing = true;
        editing = null;
        if (!cancel)
            setValue(e.r, e.c, e.input.value);
        paintFrame(true);
        grid.focus({ preventScroll: true });
    }
    function editKey(e) {
        e.stopPropagation();
        if (e.key === 'Escape') {
            e.preventDefault();
            commit(true);
        }
        else if (e.key === 'Enter' && e.altKey) {
            e.preventDefault();
            e.target.setRangeText('\n', e.target.selectionStart, e.target.selectionEnd, 'end');
        }
        else if (e.key === 'Enter') {
            e.preventDefault();
            commit();
            move(e.shiftKey ? -1 : 1, 0);
        }
        else if (e.key === 'Tab') {
            e.preventDefault();
            commit();
            move(0, e.shiftKey ? -1 : 1);
        }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            commit();
            move(e.key === 'ArrowUp' ? -1 : 1, 0);
        }
        else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
            e.preventDefault();
            commit();
            primarySave();
        }
    }
    grid.addEventListener('keydown', e => {
        const mod = e.ctrlKey || e.metaKey, k = e.key;
        const page = Math.max(1, Math.floor(grid.clientHeight / ROW_H) - 2);
        const keys = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-page, 0], PageDown: [page, 0] };
        if (keys[k]) {
            e.preventDefault();
            move(...keys[k]);
        }
        else if (k === 'Tab') {
            e.preventDefault();
            move(0, e.shiftKey ? -1 : 1);
        }
        else if (k === 'Home' || k === 'End') {
            e.preventDefault();
            if (mod)
                move(k === 'Home' ? -Infinity : Infinity, 0);
            else
                select(sel.r, k === 'Home' ? 0 : cols() - 1);
        }
        else if (k === 'Enter' || k === 'F2') {
            e.preventDefault();
            startEdit();
        }
        else if ((k === 'Delete' || k === 'Backspace') && !mod) {
            e.preventDefault();
            setValue(sel.r, sel.c, '');
            paintFrame(true);
        }
        else if (mod && k.toLowerCase() === 'z') {
            e.preventDefault();
            (e.shiftKey ? redoLast : undoLast)();
        }
        else if (mod && k.toLowerCase() === 'y') {
            e.preventDefault();
            redoLast();
        }
        else if (mod && k.toLowerCase() === 'f') {
            e.preventDefault();
            filter.focus();
        }
        else if (mod && k.toLowerCase() === 's') {
            e.preventDefault();
            primarySave();
        }
        else if (k.length === 1 && !mod && !e.altKey) {
            e.preventDefault();
            startEdit(k);
        }
    });
    grid.addEventListener('pointerdown', e => {
        const td = e.target.closest?.('td[data-r]');
        if (!td || td.contains(editing?.input ?? null))
            return;
        const r = Number(td.dataset.r), c = Number(td.dataset.c), again = r === sel.r && c === sel.c;
        commit();
        if (annotating) {
            e.preventDefault();
            grid.focus({ preventScroll: true });
            select(r, c, { scroll: false });
            const existing = annotatedCells.get(`${sheet().name}:${r},${c}`) ?? annotatedCells.get(`*:${r},${c}`);
            if (existing)
                surface?.annotations?.selectAnnotation(existing.id);
            else {
                const ref = cellRef(r, c);
                surface?.annotations?.requestCreate({
                    anchor: { kind: 'cell', sheet: sheet().name, row: r, col: c, cellRef: ref },
                    element: `${sheet().name}!${ref}`,
                    clientPoint: { x: e.clientX, y: e.clientY },
                });
            }
            return;
        }
        if (again)
            requestAnimationFrame(() => startEdit());
        else {
            e.preventDefault();
            grid.focus({ preventScroll: true });
            select(r, c, { scroll: false });
        }
    });
    surface?.setAnnotator?.({
        id: `table:${path ?? name}`,
        style: 'sheet',
        setAnnotating(on) { annotating = !!on; },
        setAnnotations(items) {
            annotatedCells = new Map();
            for (const item of items) {
                if (item.resolved || item.anchor?.kind !== 'cell')
                    continue;
                const sKey = item.anchor.sheet || '*';
                annotatedCells.set(`${sKey}:${item.anchor.row},${item.anchor.col}`, item);
            }
            paintFrame(true);
        },
        captureSelection() {
            const ref = cellRef(sel.r, sel.c);
            return {
                anchor: { kind: 'cell', sheet: sheet().name, row: sel.r, col: sel.c, cellRef: ref },
                element: `${sheet().name}!${ref}`,
            };
        },
        jumpTo(item) {
            if (item.anchor?.kind !== 'cell')
                return;
            if (item.anchor.sheet) {
                const idx = sheets.findIndex(s => s.name === item.anchor.sheet);
                if (idx >= 0 && idx !== active) {
                    active = idx;
                    refilter();
                }
            }
            select(item.anchor.row, item.anchor.col);
        },
    });
    grid.addEventListener('dblclick', e => { if (e.target.closest?.('td[data-r]') && !editing)
        startEdit(); });
    grid.addEventListener('scroll', schedule, { passive: true });
    const resizeObserver = new ResizeObserver(schedule);
    resizeObserver.observe(grid);

    function resizeStart(e, c) {
        e.preventDefault();
        e.stopPropagation();
        const x0 = e.clientX, w0 = colW(c), col = colgroup.children[c + 1];
        const onMove = ev => { const w = Math.max(MIN_W, Math.round(w0 + ev.clientX - x0)); sheet().widths[c] = w; col.style.width = w + 'px'; table.style.width = 48 + Array.from({ length: cols() }, (_, i) => colW(i)).reduce((a, b) => a + b, 0) + 'px'; };
        const onUp = () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    }

    // ---- saving ----
    const serialize = async () => isXlsx ? writeXlsx(tablesToSheets(sheets)) : new TextEncoder().encode(serializeDelimited(sheets[0].rows, framing));
    const saved = msg => { cleanDepth = undo.length; saveDraft(); notes.querySelector('.ed-saved')?.remove(); notes.append(msg); paintChrome(); };
    const failed = e => { notes.querySelector('.ed-saved')?.remove(); const n = notice(l10n('workbench.ui.save-failed-message', 'Save failed: {message}', { message: e.message }), 'error'); n.classList.add('ed-saved'); notes.append(n); };
    async function saveInPlace() {
        commit();
        try {
            const bytes = await serialize();
            const r = await writeInPlace({ source, path, name, bytes, version, base });
            {
                // A merge with another program's edit of other rows is the file now; the table shows it when it is read again.
                const now = r.bytes ?? bytes;
                file = { ...file, bytes: now.buffer.slice(now.byteOffset, now.byteOffset + now.byteLength), version: r.version };
                version = r.version;
                base = file.bytes;
                changed = false;
                saved(Object.assign(notice(l10n('workbench.ui.saved-path', 'Saved {path}', { path }), 'success'), { className: 'notice success ed-saved' }));
            }
        }
        catch (e) {
            failed(e);
        }
    }
    async function saveEditedCopy() {
        commit();
        try {
            const bytes = await serialize(), target = await writeSibling({ source, path, name: editedName(name), bytes, ownedPaths: owned });
            if (target)
                saved(h('div', { class: 'notice success ed-saved' }, l10n('workbench.ui.saved-values-to-target-original-unchanged', 'Saved values to {target} · original unchanged ', { target }), onOpenPath ? button(l10n('workbench.ui.open', 'Open'), () => onOpenPath(target)) : null));
        }
        catch (e) {
            failed(e);
        }
    }
    async function overwriteXlsx() {
        commit();
        const go = await choose({ title: l10n('workbench.ui.overwrite-name', 'Overwrite {name}?', { name }), message: [l10n('workbench.ui.the-editor-writes-cell-values-only', 'The editor writes cell values only.'), l10n('workbench.ui.formatting-formulas-replaced-by-cached-values', 'Formatting, formulas (replaced by cached values), merged cells, charts, comments and defined names in the original will be lost.')], choices: [{ label: l10n('workbench.ui.save-as-editedname', 'Save as {editedName}', { editedName: editedName(name) }), value: 'copy', tone: 'primary' }, { label: l10n('workbench.ui.overwrite-original', 'Overwrite original'), value: 'overwrite', tone: 'danger' }] });
        if (go === 'copy')
            return saveEditedCopy();
        if (go === 'overwrite')
            return saveInPlace();
    }
    async function downloadCopy() {
        commit();
        const bytes = await serialize();
        downloadBytes(isXlsx ? editedName(name) : name, bytes, isXlsx ? XLSX_MIME : 'text/csv');
        notes.querySelector('.ed-saved')?.remove();
        notes.append(Object.assign(notice(l10n('workbench.ui.downloaded-an-edited-copy-value-the', 'Downloaded an edited copy ({value}). The {value2}source is unchanged.', { value: isXlsx ? editedName(name) : name, value2: writable ? '' : l10n('workbench.ui.read-only-3', 'Read-only ') }), 'success'), { className: 'notice success ed-saved' }));
    }
    // What Ctrl+S and the unsaved dot do: a workbook is written beside itself (its formatting stays), a delimited file in
    // place, and a read-only source downloads (the header's meta says so).
    const primarySave = isXlsx && writable ? saveEditedCopy : writable ? saveInPlace : downloadCopy;
    const paintDot = headerActions(surface, { dirty, save: () => primarySave(), items: () => isXlsx && writable ? [
            { label: l10n('workbench.ui.save-as-editedname', 'Save as {editedName}', { editedName: editedName(name) }), glyph: '', hint: showKey('Mod+S'), run: saveEditedCopy },
            { label: l10n('workbench.ui.overwrite', 'Overwrite…'), glyph: '', run: overwriteXlsx },
            { label: l10n('workbench.ui.download', 'Download'), icon: 'download', run: downloadCopy }
        ] : writable ? [
            { label: l10n('workbench.ui.save', 'Save'), glyph: '', hint: showKey('Mod+S'), run: saveInPlace },
            { label: l10n('workbench.ui.download', 'Download'), icon: 'download', run: downloadCopy }
        ] : [
            { label: l10n('workbench.ui.download-edited-copy', 'Download edited copy'), icon: 'download', hint: showKey('Mod+S'), run: downloadCopy }
        ] });
    function saveDraft() {
        if (discarding)
            return;
        setDraft(key, { original: base, version, dirty: dirty(), changedOnDisk: changed && dirty(), sheets, undo, redo, cleanDepth, active, header, sel, query, scrollTop: grid.scrollTop, scrollLeft: grid.scrollLeft, editing: editing ? { r: editing.r, c: editing.c, value: editing.input.value, caret: editing.input.selectionStart } : null });
    }
    const beforeUnload = e => { if (dirty()) {
        e.preventDefault();
        e.returnValue = '';
    } };
    window.addEventListener('beforeunload', beforeUnload);

    rerender = async () => {
        dispose();
        root.remove();
        disposeInner = await openTable(container, file, { source, path, onOpenPath });
    };
    let disposeInner = null;
    filter.value = query;
    refilter();
    // The grid takes the keyboard on mount only in the focused pane. A pane that takes it from another moves the shell's focus and
    // re-renders, so two tables in one dashboard would pass it back and forth and never settle.
    if (focused)
        grid.focus({ preventScroll: true });
    if (resume) {
        grid.scrollTop = session.scrollTop;
        grid.scrollLeft = session.scrollLeft;
        paintFrame();
        if (session.editing) {
            sel = { r: session.editing.r, c: session.editing.c };
            startEdit(session.editing.value);
            editing?.input.setSelectionRange(session.editing.caret, session.editing.caret);
        }
    }
    function dispose() {
        if (disposed)
            return;
        disposed = true;
        cancelAnimationFrame(frame);
        clearTimeout(filterTimer);
        resizeObserver.disconnect();
        window.removeEventListener('beforeunload', beforeUnload);
        if (root.isConnected)
            saveDraft(); // an open cell edit stays open in the session; a remount does not commit it
    }
    return () => { dispose(); disposeInner?.(); };
}
