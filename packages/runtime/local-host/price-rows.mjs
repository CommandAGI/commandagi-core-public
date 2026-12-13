/**
 * THE ROWS AN ENGINEERING JOB ADDS TO THE STUDIO'S PRICE BOOK (docs/maker.md § the price book an engineering job
 * writes). A freshly engineered product has bought parts the studio's book does not list: its own board, and any part
 * the mechanical engineer chose that the library does not hold. The job writes those rows itself, in the price book's
 * own columns (`infra/maker-price-book/parts.csv`), each with its price, its source, the day it was read and who read
 * it; the maker API files them in the studio's Drive under `infra/maker-price-book/engineered/<creation>/parts.csv`
 * and prices that creation's builds with them. A price that cannot be found is no row: the build stays blocked and
 * names the part. Nothing here invents a number.
 *
 * - the board: the electronics step's own record (`result.json`): its parts at LCSC's listed breaks and JLCPCB's
 *   published assembly rules, each a line of the row's source; the bare board, which JLCPCB does not publish, at the
 *   book's floor rule (JLCPCB's least order where the record states it, else its last published rate a square metre),
 *   so the row is an `estimate` until JLCPCB's quote at order time. Its mass: the outline x 1.6 mm x FR-4.
 * - a part a supplier sells: asked through the procurement layer (`procurement/run.js` `quoteNeeds`, DigiKey and
 *   Mouser with the host's service accounts) by its maker and part number at 1 and 100; `listed`, the supplier's answer
 *   as the source. Its mass is what the part's own file states with its source; without one the row has none, and the
 *   instant price's parcel says so.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { csvCells } from '../../domain/world/materials.js';

/** parts.csv's columns, in the studio book's order. */
export const PART_COLUMNS = ['part_number', 'mpn', 'manufacturer', 'name', 'supplier', 'currency', 'price_breaks', 'lead_time_days', 'confidence', 'source', 'observed_at', 'read_by', 'mass_g', 'mass_source', 'checked_at', 'check'];
/** JLCPCB's last published 4-layer rate, USD a square metre (JLCPCB blog 2024-03-06): the book's floor for a bare board. */
export const BARE_BOARD_USD_PER_M2 = 70.6;
/** FR-4's density, g/cm3, and a board's thickness, mm: the bare board's mass. */
const FR4 = 1.85, THICKNESS_MM = 1.6;
const round2 = x => Math.round(x * 100) / 100;
const cell = v => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));

/** A board's part number in the book: one per creation, so a later job of it replaces its row. */
export const boardPartNumber = creation => `ENG-${String(creation ?? 'BOARD').replace(/^cr_/, '').toUpperCase()}-PCBA`;

/**
 * The board's row from its record. `board`: its `.pcb.tsx` path as the row names it; `at`: the day. → a row, or why
 * there is none (a record with no parts' cost or no assembly rules priced).
 */
export function boardRow({ result, partNumber, name, board, by, at = new Date().toISOString().slice(0, 10) }) {
    const parts = result?.cost?.parts ?? [], fab = result?.cost?.fabrication ?? [];
    const o = result?.outline;
    if (!parts.length || !fab.length || !o?.widthMm || !o?.depthMm)
        return { refused: 'the electronics record states no parts cost, no assembly price or no outline: the board has no price' };
    const areaM2 = (o.widthMm * o.depthMm) / 1e6;
    const breaks = [], lines = [];
    for (const p of parts) {
        const f = fab.find(x => x.boards === p.boards);
        if (!f?.assembly?.usd)
            continue;
        const made = f.pcb?.boardsMade ?? p.boards;
        // The bare board: the record's own floor for the order where it states one (JLCPCB's least order), else the
        // published rate over the boards made; never more precise than that, so the row is an estimate.
        const bareOrder = typeof f.pcb?.usd === 'number' ? f.pcb.usd : typeof f.pcb?.atLeast === 'number' ? f.pcb.atLeast : areaM2 * BARE_BOARD_USD_PER_M2 * made;
        const bare = bareOrder / p.boards;
        const unit = p.perBoardUsd + f.assembly.usd / p.boards + bare;
        breaks.push(`${p.boards}: ${round2(unit)}`);
        lines.push(`at ${p.boards}: parts $${round2(p.perBoardUsd)} a board at LCSC's listed breaks; ${(f.assembly.lines ?? []).map(l => `${l.item} $${round2(l.usd)} (${l.per})`).join(', ')}, $${round2(f.assembly.usd)} for the order at JLCPCB (${f.assembly.source?.url ?? 'its assembly price page'}, read ${f.assembly.source?.read ?? at}); the bare board $${round2(bareOrder)} for ${made} made (${typeof f.pcb?.usd === 'number' ? 'JLCPCB\'s price' : typeof f.pcb?.atLeast === 'number' ? `JLCPCB's least order, a floor: ${f.pcb.why ?? ''}` : `the floor of JLCPCB's last published rate, $${BARE_BOARD_USD_PER_M2} a square metre (JLCPCB blog 2024-03-06), over ${o.widthMm} x ${o.depthMm} mm`})`);
    }
    if (!breaks.length)
        return { refused: 'no batch of the record has both its parts and its assembly priced' };
    const massG = round2((o.widthMm * o.depthMm * THICKNESS_MM / 1000) * FR4);
    return {
        part_number: partNumber, mpn: board, manufacturer: 'JLCPCB (fabrication and assembly)', name, supplier: 'JLCPCB', currency: 'USD',
        price_breaks: breaks.join('; '), lead_time_days: '', confidence: 'estimate',
        source: `the electronics step's record (result.json, ${String(result.at ?? at).slice(0, 10)}): ${lines.join('; ')}; shipping from JLCPCB not in it; a JLCPCB quote at order time replaces the bare board's floor`,
        observed_at: at, read_by: by, mass_g: String(massG),
        mass_source: `estimate: the bare board, outline ${o.widthMm} x ${o.depthMm} mm x ${THICKNESS_MM} mm x FR-4 ${FR4} g/cm3; its parts' masses are not stated in JLCPCB's library and are not in it`,
        checked_at: '', check: '',
    };
}

/** The rows of a parts.csv file (its own header), or none. */
export async function readRows(file) {
    if (!existsSync(file))
        return [];
    const lines = (await readFile(file, 'utf8')).split(/\r?\n/).filter(l => l.trim());
    const head = csvCells(lines[0]).map(h => h.trim());
    return lines.slice(1).map(l => { const cs = csvCells(l); return Object.fromEntries(head.map((h, i) => [h, String(cs[i] ?? '').trim()])); });
}

/** Write rows as parts.csv; a row of the same part number replaces the earlier one. */
export async function writeRows(file, rows) {
    const by = new Map();
    for (const r of rows)
        by.set(r.part_number || `${r.manufacturer}|${r.mpn}`, r);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, [PART_COLUMNS.join(','), ...[...by.values()].map(r => PART_COLUMNS.map(c => cell(r[c])).join(','))].join('\n') + '\n');
}

/** Add one row to a parts.csv file. */
export async function addRow(file, row) {
    // A part's row is its newest: a board made again (a later step sent a fault back) replaces its row, never adds one.
    await writeRows(file, [...(await readRows(file)).filter(r => r.part_number !== row.part_number), row]);
}

/** The studio book's parts and these rows together, as the instant price reads one parts.csv. */
export function joinedPartsText(bookText, rows) {
    if (!rows.length)
        return bookText;
    const head = csvCells(bookText.split(/\r?\n/)[0]).map(h => h.trim());
    return `${bookText.replace(/\s*$/, '')}\n${rows.map(r => head.map(c => cell(r[c])).join(',')).join('\n')}\n`;
}

/**
 * A part a supplier sells, asked by its maker and part number at 1 and 100 through the procurement layer
 * (`accountsOf(service)`: the host's service accounts). `massG` and `massSource`: what the part's file states.
 * → a row, or `{ refused }` naming what each supplier said.
 */
export async function supplierRow({ partNumber, manufacturer, mpn, name, massG = null, massSource = '', by, accountsOf, fetchImpl = fetch, quote = null, at = new Date().toISOString() }) {
    if (!mpn || /\s/.test(mpn) || !manufacturer)
        return { refused: `${name || partNumber}: a supplier is asked by its maker and its part number (one word), and the part names ${manufacturer ? 'no part number' : 'no maker'}` };
    const { validateNeed } = await import('../../domain/world/procurement.js');
    const needs = [1, 100].map(qty => validateNeed({ id: `q${qty}`, kind: 'part', qty, mpn, manufacturer, name: name || mpn }));
    // The suppliers are asked here with the accounts given, or through `quote` (an engineering job's door, where the
    // platform's accounts ask them): the same procurement code answers either way.
    const { quotes, refusals } = quote ? await quote(needs) : await (async () => {
        const { quoteNeeds } = await import('../../domain/world/procurement/run.js');
        const { memoryMarks } = await import('../../domain/world/services.js');
        return quoteNeeds(needs, { accountsOf, marks: memoryMarks(), fetch: fetchImpl });
    })();
    const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const same = q => !!norm(q.detail?.mpn) && norm(q.detail.mpn).startsWith(norm(mpn));
    const best = qty => quotes.filter(q => q.need === `q${qty}` && same(q)).sort((a, b) => (b.stock >= qty) - (a.stock >= qty) || a.unitCents - b.unitCents)[0];
    const q1 = best(1), q100raw = best(100), q100 = q100raw && q1 && q100raw.service === q1.service ? q100raw : null;
    if (!q1)
        return { refused: `${name || mpn} (${manufacturer} ${mpn}): no supplier quoted it (${[...new Set(refusals.map(f => `${f.service}: ${f.reason}`))].join('; ') || 'no supplier answered'})` };
    const supplier = { digikey: 'Digi-Key', mouser: 'Mouser' }[q1.service] ?? q1.service;
    const day = at.slice(0, 10);
    return {
        part_number: partNumber, mpn, manufacturer, name: name || mpn, supplier: `${supplier} (${q1.sku})`, currency: 'USD',
        price_breaks: [`1: ${round2(q1.unitCents / 100)}`, ...(q100 ? [`100: ${round2(q100.unitCents / 100)}`] : [])].join('; '),
        lead_time_days: '', confidence: 'listed',
        source: `${q1.source}${q100 ? `; at 100: ${q100.source}` : ''}; ${q1.stock ?? 0} in stock, read ${q1.readAt}`,
        observed_at: day, read_by: by,
        mass_g: massG === null || massG === undefined ? '' : String(massG), mass_source: massG === null || massG === undefined ? '' : massSource,
        checked_at: day, check: `quoted by ${supplier} (${q1.sku})`,
    };
}

/** The studio book's parts.csv text in a checkout (`root/infra/maker-price-book/parts.csv`). */
export const bookPartsText = root => readFileSync(path.join(root, 'working/home+user-commandagi+infra/maker-price-book/parts.csv'), 'utf8');
