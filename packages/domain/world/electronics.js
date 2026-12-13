/**
 * THE ELECTRONICS ENGINEER'S GATES (docs/eda-engineer.md). A model agent designs a board's circuit in code from a
 * product's proposal; these deterministic checks decide whether the circuit is done, and their findings go back to the
 * agent to repair. Pure: no DOM, no network, no file. The host gathers what they read (the circuit's parts and nets,
 * the catalogue's answers, the board's outline) and writes what they answer into the result record.
 *
 * What a circuit says for these gates, each a KiCad property of the part (the SDK's `attrs`, or its own field):
 *   For         the name of the proposal's part this part is (exactly as the proposal names it)
 *   Role        what the part does in the product, in a person's words ("head pan servo"); the pin map shows it
 *   Rail        the net a load draws from;  Draw (the SDK's `draw`): its typical draw while active ("240 mA")
 *   Peak        its worst draw ("500 mA"; default its Draw);  Sleep: its draw while the product sleeps (default 0)
 *   Duty        the share of the time it is active, 0 to 1 (default 1)
 *   Supplies    the net a source drives;  Volts: its voltage ("3.3 V");  Rating (the SDK's `rating`): what it may give
 *   From        the net a regulator draws from;  Quiescent: its own draw from it;  Efficiency: a switcher's (0 to 1;
 *               none: linear, its input current is its output current)
 *   Capacity    a battery's charge ("2600 mAh"); a battery is a source with no From
 *   Cells       a battery's cells in series ("6");  Chemistry: theirs (a name of `CELL_VOLTS`); its holder's must match
 *   Charges     the net a charger fills (a charger is a load on its From at its Draw, never a source of that net)
 * A quantity is a number, a space and a unit (`mA`, `uA`, `µA`, `A`, `mW`, `W`, `V`, `mV`, `mAh`, `Ah`), the
 * grammar of the SDK's `draw`; anything else is refused by name, never guessed.
 */

/** A number, a space, and a unit with its SI prefix. */
const QUANTITY = /^(-?\d+(?:\.\d+)?)\s?(m|u|µ|k)?(A|W|V|Ah)$/;
const EXPONENT = { m: -3, u: -6, 'µ': -6, k: 3 };

/** `"240 mA"` → `{ value: 0.24, unit: "A" }` (SI), or null when the text is not a quantity. */
export function quantity(text) {
    const m = QUANTITY.exec(String(text ?? '').trim());
    if (!m)
        return null;
    // By the exponent, not a product: 10 uA is 1e-5 exactly, not 9.999999999999999e-6.
    return { value: Number(`${m[1]}e${m[2] ? EXPONENT[m[2]] : 0}`), unit: m[3] };
}

/**
 * A cell's nominal voltage by its chemistry: alkaline (IEC 60086-1, LR), lithium iron disulfide (IEC 60086-1, FR),
 * nickel-metal hydride (IEC 61951-2), lithium-ion and lithium-polymer (IEC 61960-3), lithium iron phosphate (IEC 62620).
 * The names are the SDK's `CellChemistry` (a bought part's `engineering.cells`).
 */
export const CELL_VOLTS = Object.freeze({ alkaline: 1.5, lithium: 1.5, nimh: 1.2, 'li-ion': 3.7, 'li-polymer': 3.7, lifepo4: 3.2 });

const round = (v, digits = 4) => Math.round(v * 10 ** digits) / 10 ** digits;
const mA = a => round(a * 1000, 3);

/**
 * THE POWER BUDGET. `parts`: [{ ref, value, fields }] (fields: the KiCad properties above). Each rail's loads and
 * sources; its typical, peak and sleep current; each source held to its rating at the rail's peak (a source must carry
 * the rail alone: two sources of one rail are a battery and a supply that take turns, never a share). A regulator's
 * input is a load on its From rail (linear: its output current plus its quiescent; a switcher: the output power over
 * its efficiency at the From rail's voltage). With a battery: the product's average current from it and its life,
 * on 80 % of its capacity (a cell is not run to empty; the brief's derating, docs/eda-engineer.md § the power budget).
 * → { rails: [...], battery: {...} | null, findings: [{ severity, rule, message, refs }] }
 */
export function powerBudget(parts, { usable = 0.8 } = {}) {
    const findings = [];
    const bad = (rule, message, refs, severity = 'error') => findings.push({ severity, rule, message, refs });
    const num = (part, key, unit, fallback) => {
        const text = part.fields?.[key];
        if (text === undefined || text === '')
            return fallback;
        if (unit === 'ratio') {
            const v = Number(text);
            if (!Number.isFinite(v) || v < 0 || v > 1) {
                bad('quantity', `${part.ref}: ${key} is a share from 0 to 1, not ${JSON.stringify(text)}`, [part.ref]);
                return fallback;
            }
            return v;
        }
        const q = quantity(text);
        if (!q || q.unit !== unit) {
            bad('quantity', `${part.ref}: ${key} is a quantity in ${unit} ("240 m${unit}"), not ${JSON.stringify(text)}`, [part.ref]);
            return fallback;
        }
        return q.value;
    };
    const rails = new Map();
    const rail = name => {
        if (!rails.has(name))
            rails.set(name, { rail: name, volts: null, sources: [], loads: [], regulators: [] });
        return rails.get(name);
    };
    for (const p of parts) {
        const f = p.fields ?? {};
        if (f.Supplies) {
            const r = rail(f.Supplies);
            const volts = num(p, 'Volts', 'V', null);
            if (volts === null)
                bad('source-volts', `${p.ref} supplies ${f.Supplies} and states no Volts`, [p.ref]);
            else if (r.volts !== null && Math.abs(r.volts - volts) > 1e-6)
                bad('source-volts', `${f.Supplies} has two voltages: ${r.volts} V and ${volts} V (${p.ref})`, [p.ref]);
            else
                r.volts = volts;
            const capacity = num(p, 'Capacity', 'Ah', null);
            const source = { ref: p.ref, value: p.value ?? '', rating: num(p, 'Rating', 'A', null), from: f.From || null, quiescent: num(p, 'Quiescent', 'A', 0), efficiency: num(p, 'Efficiency', 'ratio', null), capacity, volts, cells: null, chemistry: null };
            // A battery's cells: a count and a chemistry, both or neither, their nominal voltage its Volts (5 %).
            if (f.Cells !== undefined || f.Chemistry !== undefined) {
                const count = Number(f.Cells);
                if (capacity === null)
                    bad('cells', `${p.ref} states Cells or Chemistry and no Capacity: only a battery has cells`, [p.ref]);
                else if (!Number.isInteger(count) || count < 1)
                    bad('cells', `${p.ref}: Cells is a count of cells in series ("6"), not ${JSON.stringify(f.Cells)}`, [p.ref]);
                else if (!Object.hasOwn(CELL_VOLTS, f.Chemistry ?? ''))
                    bad('cells', `${p.ref}: Chemistry is one of ${Object.keys(CELL_VOLTS).join(', ')}, not ${JSON.stringify(f.Chemistry)}`, [p.ref]);
                else if (volts !== null && Math.abs(count * CELL_VOLTS[f.Chemistry] - volts) > 0.05 * volts)
                    bad('cells', `${p.ref}: ${count} ${f.Chemistry} cells make ${round(count * CELL_VOLTS[f.Chemistry], 2)} V, not its ${volts} V`, [p.ref]);
                else
                    Object.assign(source, { cells: count, chemistry: f.Chemistry });
            }
            if (source.rating === null && capacity === null)
                bad('source-rating', `${p.ref} supplies ${f.Supplies} and states no Rating: what it may give is not known`, [p.ref]);
            r.sources.push(source);
            if (source.from)
                rail(source.from).regulators.push({ ...source, output: f.Supplies });
        }
        if (f.Rail || f.Charges) {
            const on = f.Rail || f.From;
            if (!on) {
                bad('load-rail', `${p.ref} charges ${f.Charges} and names no From: the rail its charge current comes from`, [p.ref]);
                continue;
            }
            const draw = num(p, 'Draw', 'A', null);
            if (draw === null) {
                bad('load-draw', `${p.ref} draws from ${on} and states no Draw`, [p.ref]);
                continue;
            }
            rail(on).loads.push({ ref: p.ref, value: p.value ?? '', role: f.Role ?? '', draw, peak: num(p, 'Peak', 'A', draw), sleep: num(p, 'Sleep', 'A', 0), duty: num(p, 'Duty', 'ratio', 1), charges: f.Charges || null });
        }
    }
    // Each rail's current, its regulators' inputs included: from the leaves up, a loop named.
    const total = new Map(), visiting = new Set();
    const current = name => {
        if (total.has(name))
            return total.get(name);
        if (visiting.has(name)) {
            bad('loop', `the rails feed each other in a loop through ${name}`, []);
            return { typical: 0, peak: 0, sleep: 0, average: 0 };
        }
        visiting.add(name);
        const r = rail(name), t = { typical: 0, peak: 0, sleep: 0, average: 0 };
        for (const l of r.loads) {
            // A charger is not drawing while the product runs on its battery: its draw counts while plugged in only.
            t.typical += l.draw;
            t.peak += l.peak;
            if (!l.charges) {
                t.sleep += l.sleep;
                t.average += l.duty * l.draw + (1 - l.duty) * l.sleep;
            }
        }
        for (const g of r.regulators) {
            const out = current(g.output), vin = r.volts, vout = rail(g.output).volts;
            const input = i => (g.efficiency && vin && vout ? (vout * i) / (g.efficiency * vin) : i);
            t.typical += input(out.typical) + g.quiescent;
            t.peak += input(out.peak) + g.quiescent;
            t.sleep += input(out.sleep) + g.quiescent;
            t.average += input(out.average) + g.quiescent;
        }
        visiting.delete(name);
        total.set(name, t);
        return t;
    };
    const out = [];
    for (const r of rails.values()) {
        const t = current(r.rail);
        if (!r.sources.length)
            bad('no-source', `${r.rail} has loads (${[...r.loads.map(l => l.ref), ...r.regulators.map(g => g.ref)].join(', ')}) and no source: nothing states Supplies ${r.rail}`, r.loads.map(l => l.ref));
        for (const s of r.sources) {
            if (s.rating === null)
                continue;
            if (t.peak > s.rating + 1e-12)
                bad('rating', `${s.ref} (${s.value}) is rated ${mA(s.rating)} mA on ${r.rail}; the rail's peak is ${mA(t.peak)} mA`, [s.ref]);
            else if (t.peak > 0.8 * s.rating)
                bad('margin', `${s.ref} (${s.value}) carries ${r.rail}'s peak of ${mA(t.peak)} mA at ${Math.round((100 * t.peak) / s.rating)} % of its ${mA(s.rating)} mA rating: less than 20 % margin`, [s.ref], 'warning');
        }
        out.push({
            rail: r.rail, volts: r.volts,
            sources: r.sources.map(s => ({ ref: s.ref, value: s.value, ratingMa: s.rating === null ? null : mA(s.rating), ...(s.capacity !== null ? { capacityMah: mA(s.capacity) } : {}), ...(s.cells ? { cells: s.cells, chemistry: s.chemistry } : {}), ...(s.from ? { from: s.from, quiescentUa: round(s.quiescent * 1e6, 3), ...(s.efficiency !== null ? { efficiency: s.efficiency } : { linear: true }) } : {}) })),
            loads: r.loads.map(l => ({ ref: l.ref, value: l.value, ...(l.role ? { role: l.role } : {}), drawMa: mA(l.draw), peakMa: mA(l.peak), sleepUa: round(l.sleep * 1e6, 3), duty: l.duty, ...(l.charges ? { charges: l.charges } : {}) })),
            regulators: r.regulators.map(g => ({ ref: g.ref, supplies: g.output })),
            typicalMa: mA(t.typical), peakMa: mA(t.peak), sleepUa: round(t.sleep * 1e6, 3), averageMa: mA(t.average),
        });
    }
    // The battery: the source with a capacity; the product's average from its rail.
    const cells = [...rails.values()].flatMap(r => r.sources.filter(s => s.capacity !== null).map(s => ({ ...s, rail: r.rail })));
    if (cells.length > 1)
        bad('battery', `more than one battery (${cells.map(c => c.ref).join(', ')}): the budget takes one`, cells.map(c => c.ref));
    let battery = null;
    if (cells.length === 1) {
        const c = cells[0], t = current(c.rail);
        const hours = t.average > 0 ? (usable * c.capacity) / t.average : null;
        battery = {
            ref: c.ref, value: c.value, rail: c.rail, capacityMah: mA(c.capacity), ...(c.cells ? { cells: c.cells, chemistry: c.chemistry } : {}), volts: c.volts, usable,
            averageMa: mA(t.average), sleepUa: round(t.sleep * 1e6, 3), peakMa: mA(t.peak),
            hours: hours === null ? null : round(hours, 1), days: hours === null ? null : round(hours / 24, 1),
            ...(t.sleep > 0 ? { sleepDays: round((usable * c.capacity) / t.sleep / 24, 1) } : {}),
        };
    }
    return { rails: out.sort((a, b) => (b.volts ?? 0) - (a.volts ?? 0) || a.rail.localeCompare(b.rail)), battery, findings };
}

/**
 * The pins a microcontroller's firmware may not use as it likes, by its datasheet. Each entry: the chip's names (a
 * part's value or MPN names one), the pins by GPIO with what holds them and how bad it is to wire them.
 *   reserved: wired inside the package (flash, PSRAM): a net on one is an error
 *   strap:    read at reset to choose the boot mode: a net on one is a warning, and the circuit says why it is safe
 *   usb:      the chip's own USB D-/D+: the row says so (`held`), for the firmware
 */
export const MCU_PINS = Object.freeze([
    {
        // Espressif, ESP32-S3 datasheet v2.2 § 2.3 (strapping pins GPIO0, 3, 45, 46), § 2.4 (USB D-/D+ on GPIO19/20);
        // ESP32-S3-WROOM-1 datasheet v1.8 § 3 (GPIO35-37 serve octal PSRAM on the R8 and R16V variants).
        chip: 'ESP32-S3', names: ['ESP32-S3'],
        pins: { 0: 'strap', 3: 'strap', 45: 'strap', 46: 'strap', 19: 'usb', 20: 'usb' },
        octalPsram: { variants: ['R8', 'R16V', 'R8V'], pins: [35, 36, 37] },
    },
    {
        // Espressif, ESP32-C3 datasheet v2.0 § 2.4 (strapping pins GPIO2, 8, 9), § 2.3 (USB D-/D+ on GPIO18/19); the
        // ESP32-C3FH4 / C3-MINI-1 in-package flash on GPIO12-17 (ESP32-C3-MINI-1 datasheet v1.4 § 3, not on its pads).
        chip: 'ESP32-C3', names: ['ESP32-C3'],
        pins: { 2: 'strap', 8: 'strap', 9: 'strap', 18: 'usb', 19: 'usb', 12: 'reserved', 13: 'reserved', 14: 'reserved', 15: 'reserved', 16: 'reserved', 17: 'reserved' },
    },
]);

/** The chip a part is, by its value or MPN naming one of the table's chips; null when none. */
export function mcuOf(part) {
    const text = `${part.value ?? ''} ${part.fields?.MPN ?? ''}`.toUpperCase();
    return MCU_PINS.find(c => c.names.some(n => text.includes(n))) ?? null;
}

/**
 * THE PIN MAP THE FIRMWARE NEEDS. `pins`: the microcontroller's pins with their nets and GPIO (`pinMap` of the EDA
 * applet); `nets`: net → [{ ref, pin, name }] (every pin on it); `parts`: ref → { value, fields }. Each GPIO on a net:
 * the parts at the net's other end and their Role, so the firmware knows what it drives. → { mcu, pins, findings }.
 */
export function firmwarePins({ mcu, pins, nets, parts }) {
    const part = parts[mcu] ?? { value: '' };
    const chip = mcuOf({ value: part.value, fields: part.fields });
    const findings = [];
    const octal = chip?.octalPsram && chip.octalPsram.variants.some(v => `${part.value} ${part.fields?.MPN ?? ''}`.toUpperCase().includes(v)) ? chip.octalPsram.pins : [];
    const rows = [];
    for (const p of pins) {
        if (p.gpio === null || p.gpio === undefined || !p.net)
            continue;
        const far = (nets[p.net] ?? []).filter(q => q.ref !== mcu).map(q => ({ ref: q.ref, pin: q.pin, ...(q.name && q.name !== q.pin ? { name: q.name } : {}), ...(parts[q.ref]?.fields?.Role ? { role: parts[q.ref].fields.Role } : {}) }));
        const roles = [...new Set(far.filter(q => q.role).map(q => `${q.role}${q.name ? ` ${q.name}` : ''}`))];
        const held = octal.includes(p.gpio) ? 'reserved' : chip?.pins[p.gpio];
        rows.push({ gpio: p.gpio, pin: p.number, name: p.name, net: p.net, functions: p.functions ?? [], parts: far, role: roles.join('; ') || null, ...(held ? { held } : {}) });
        if (held === 'reserved')
            findings.push({ severity: 'error', rule: 'reserved-pin', message: `${mcu} GPIO${p.gpio} (pin ${p.number}) is wired inside the ${chip.chip} package (flash or PSRAM): ${p.net} may not use it`, refs: [mcu] });
        else if (held === 'strap')
            findings.push({ severity: 'warning', rule: 'strap-pin', message: `${mcu} GPIO${p.gpio} (pin ${p.number}) is a strapping pin of the ${chip.chip}, read at reset: ${p.net} must leave it at its boot level`, refs: [mcu] });
        if (!far.length)
            findings.push({ severity: 'warning', rule: 'lone-pin', message: `${mcu} GPIO${p.gpio} is on ${p.net}, which reaches no other part`, refs: [mcu] });
    }
    if (!chip)
        findings.push({ severity: 'warning', rule: 'unknown-mcu', message: `${mcu} (${part.value}) is no chip of the pin table (${MCU_PINS.map(c => c.chip).join(', ')}): its reserved and strapping pins are not checked`, refs: [mcu] });
    return { mcu, chip: chip?.chip ?? null, value: part.value ?? '', pins: rows.sort((a, b) => a.gpio - b.gpio), findings };
}

/**
 * EVERY PART OF THE PROPOSAL IS BUILT, LEFT TO ANOTHER ENGINEER, OR REFUSED: never dropped, never swapped for another.
 * `proposal.parts`: [{ name, kind, quantity }]; `parts`: the circuit's [{ ref, fields }] (`For` names a proposal part);
 * `decisions`: { offBoard: [{ part, why }], refusals: [{ part?, intent, why }] }. A proposal part named nowhere, a
 * reason left empty, and a `For` that names no proposal part are errors.
 */
export function coverage(proposal, parts, decisions = {}) {
    const findings = [];
    const names = new Set((proposal?.parts ?? []).map(p => p.name));
    const built = new Map();
    for (const p of parts) {
        const f = p.fields?.For;
        if (!f)
            continue;
        if (!names.has(f))
            findings.push({ severity: 'error', rule: 'unknown-part', message: `${p.ref} is For ${JSON.stringify(f)}, which the proposal does not name (its parts: ${[...names].map(n => JSON.stringify(n)).join(', ')})`, refs: [p.ref] });
        else
            built.set(f, [...(built.get(f) ?? []), p.ref]);
    }
    const off = new Map((decisions.offBoard ?? []).map(d => [d.part, d.why]));
    const refused = new Map((decisions.refusals ?? []).filter(r => r.part).map(r => [r.part, r.why]));
    for (const r of decisions.refusals ?? [])
        if (!String(r.why ?? '').trim())
            findings.push({ severity: 'error', rule: 'refusal-why', message: `the refusal of ${JSON.stringify(r.part ?? r.intent)} says no why`, refs: [] });
    for (const [part, why] of off)
        if (!String(why ?? '').trim())
            findings.push({ severity: 'error', rule: 'off-board-why', message: `${JSON.stringify(part)} is left off the board with no why`, refs: [] });
    const rows = [];
    for (const p of proposal?.parts ?? []) {
        const refs = built.get(p.name) ?? [];
        const state = refs.length ? 'built' : refused.has(p.name) ? 'refused' : off.has(p.name) ? 'off-board' : 'missing';
        if (state === 'missing')
            findings.push({ severity: 'error', rule: 'missing', message: `the proposal's ${JSON.stringify(p.name)} (${p.kind}) is not on the board, not left to another engineer and not refused: build it, or say why not`, refs: [] });
        if (refs.length && refused.has(p.name))
            findings.push({ severity: 'error', rule: 'built-and-refused', message: `${JSON.stringify(p.name)} is both built (${refs.join(', ')}) and refused`, refs });
        rows.push({ part: p.name, kind: p.kind, state, ...(refs.length ? { refs } : {}), ...(state === 'refused' ? { why: refused.get(p.name) } : state === 'off-board' ? { why: off.get(p.name) } : {}) });
    }
    return { parts: rows, refusals: decisions.refusals ?? [], findings };
}

/**
 * THE BOARD IN ITS MECHANICAL ENVELOPE. `board`: { width, height, holes: [{ ref, x, y, drill }], parts: [{ ref, x, y,
 * edge? }] } in the board's frame (x right, y down, the origin at its top-left corner); `envelope`: { maxWidth,
 * maxDepth, holes: [{ x, y, drill }], edges: { [ref or the proposal part it is]: "top" | "bottom" | "left" | "right" } }, `edgeReach`: how far a
 * part's edge mark may sit from its edge (mm). Each miss is an error.
 */
export function envelopeCheck(board, envelope = {}, { edgeReach = 1.5, holeReach = 0.1 } = {}) {
    const findings = [];
    if (envelope.maxWidth !== undefined && board.width > envelope.maxWidth + 1e-6)
        findings.push({ severity: 'error', rule: 'width', message: `the board is ${board.width} mm wide; the envelope allows ${envelope.maxWidth} mm`, refs: [] });
    if (envelope.maxDepth !== undefined && board.height > envelope.maxDepth + 1e-6)
        findings.push({ severity: 'error', rule: 'depth', message: `the board is ${board.height} mm deep; the envelope allows ${envelope.maxDepth} mm`, refs: [] });
    for (const h of envelope.holes ?? []) {
        const hit = (board.holes ?? []).find(b => Math.hypot(b.x - h.x, b.y - h.y) <= holeReach && Math.abs(b.drill - h.drill) <= 0.05);
        if (!hit)
            findings.push({ severity: 'error', rule: 'hole', message: `the envelope's Ø${h.drill} mm hole at (${h.x}, ${h.y}) is not on the board`, refs: [] });
    }
    for (const [ref, edge] of Object.entries(envelope.edges ?? {})) {
        // The envelope names a part by its ref, or by the proposal's part it is (its For): the mechanical engineer knows the second.
        const p = (board.parts ?? []).find(q => q.ref === ref) ?? (board.parts ?? []).find(q => q.for === ref);
        if (!p) {
            findings.push({ severity: 'error', rule: 'edge-part', message: `the envelope puts ${ref} on the ${edge} edge, and the board has no ${ref}`, refs: [] });
            continue;
        }
        const at = p.edge ?? p;
        const gap = { top: at.y, bottom: board.height - at.y, left: at.x, right: board.width - at.x }[edge];
        if (gap === undefined)
            findings.push({ severity: 'error', rule: 'edge-name', message: `${ref}: ${JSON.stringify(edge)} is no edge (top, bottom, left, right)`, refs: [ref] });
        else if (gap > edgeReach)
            findings.push({ severity: 'error', rule: 'edge', message: `${ref} is ${round(gap, 2)} mm from the ${edge} edge; the envelope puts it on that edge (within ${edgeReach} mm)`, refs: [ref] });
    }
    return { findings };
}

/** The MPN as catalogues write it, for comparing two: upper case, no spaces. */
const mpnKey = s => String(s ?? '').toUpperCase().replace(/\s+/g, '');

/**
 * ONE PART AGAINST JLCPCB'S PARTS LIBRARY. `part`: { ref, value, lcsc, mpn, quantity }; `found`: the library's
 * answer for the LCSC number ({ lcsc, model, library: "basic" | "extended" | …, stock, prices: [{ quantity, unitPrice
 * }] }) or null. A number the library does not have, an MPN that is not the number's, and stock short of `batch`
 * products are errors: a part that the house cannot place or that is not the part the circuit means.
 */
export function sourcingVerdict(part, found, { batch = 100 } = {}) {
    const need = part.quantity * batch;
    if (!found)
        return { ...part, verdict: 'error', message: `${part.ref}: JLCPCB's parts library has no ${part.lcsc}` };
    const row = { ...part, library: found.library, stock: found.stock, model: found.model, prices: found.prices };
    if (part.mpn && mpnKey(found.model) !== mpnKey(part.mpn) && !mpnKey(found.model).startsWith(mpnKey(part.mpn)))
        return { ...row, verdict: 'error', message: `${part.ref}: ${part.lcsc} is ${found.model}, not the ${part.mpn} the circuit names` };
    if (!(found.stock >= need))
        return { ...row, verdict: 'error', message: `${part.ref}: ${part.lcsc} (${found.model}) has ${found.stock} in stock; ${batch} boards need ${need}` };
    return { ...row, verdict: 'ok' };
}

/** The unit price at `quantity` from price breaks (the break of the largest quantity at or under it; else the first). */
export function priceAt(prices, quantity) {
    const sorted = [...(prices ?? [])].sort((a, b) => a.quantity - b.quantity);
    let p = sorted[0]?.unitPrice ?? null;
    for (const b of sorted)
        if (b.quantity <= quantity)
            p = b.unitPrice;
    return p;
}

/**
 * THE PARTS' COST PER BOARD at each batch: each part's quantity times its unit price at the batch's quantity of it.
 * `lines`: [{ ref, quantity, prices }]. A part with no price makes the sum a floor, and says so.
 */
export function partsCost(lines, batches = [1, 10, 100]) {
    return batches.map(n => {
        let sum = 0;
        const unpriced = [];
        for (const l of lines) {
            const p = priceAt(l.prices, l.quantity * n);
            if (p === null)
                unpriced.push(l.ref);
            else
                sum += p * l.quantity;
        }
        return { boards: n, perBoardUsd: round(sum, 4), ...(unpriced.length ? { unpriced } : {}) };
    });
}

/** The box round a list of points: [{ x, y }, { x, y }], or null for none. */
function box(points) {
    if (!points.length)
        return null;
    const xs = points.map(p => p.x), ys = points.map(p => p.y);
    return [{ x: Math.min(...xs), y: Math.min(...ys) }, { x: Math.max(...xs), y: Math.max(...ys) }];
}

/**
 * A KiCad footprint (`.kicad_mod` text) as the SDK's `Footprint`: its name, every pad as KiCad has it (its number,
 * type, shape, place, size, layers, drill, corner ratio), its attributes and its courtyard (the box round its
 * F.CrtYd). `names`: the pin names by pad number (the symbol's), written on the pads. A pad of a custom shape is
 * refused by name: its copper is a drawing the SDK's pad cannot hold. Also the body (the box round F.Fab) and each
 * 3D model it names, so a courtyard far larger than the body (a module's antenna keep-out) is seen as one.
 */
export function kicadFootprint(text, { names = {} } = {}, parse) {
    const root = parse(text);
    if (!Array.isArray(root) || (root[0] !== 'footprint' && root[0] !== 'module'))
        throw Error('not a KiCad footprint (its form is not (footprint …))');
    const name = String(root[1]);
    const kids = tag => root.filter(c => Array.isArray(c) && c[0] === tag);
    const kid = (list, tag) => list.find(c => Array.isArray(c) && c[0] === tag);
    const num = v => Number(String(v));
    const pads = [];
    for (const p of kids('pad')) {
        const number = String(p[1]), type = String(p[2]), shape = String(p[3]);
        if (shape === 'custom' || shape === 'trapezoid')
            throw Error(`${name}: pad ${JSON.stringify(number)} is a ${shape} pad, which the SDK's pad cannot hold: draw this land pattern from its datasheet`);
        const at = kid(p, 'at'), size = kid(p, 'size'), layers = (kid(p, 'layers') ?? []).slice(1).map(String);
        const pad = { type, shape, at: { x: num(at[1]), y: num(at[2]), ...(at[3] !== undefined && num(at[3]) ? { rot: num(at[3]) } : {}) }, size: { w: num(size[1]), h: num(size[2]) }, layers };
        const drill = kid(p, 'drill');
        if (drill) {
            const oval = String(drill[1]) === 'oval';
            const dims = drill.slice(oval ? 2 : 1).filter(v => !Array.isArray(v)).map(num);
            pad.drill = { w: dims[0], h: dims[1] ?? dims[0], oval };
        }
        const ratio = kid(p, 'roundrect_rratio');
        if (shape === 'roundrect')
            pad.roundrectRatio = ratio ? num(ratio[1]) : 0.25;
        pads.push({ number, ...(names[number] ? { name: names[number] } : {}), pad });
    }
    const pointsOn = layer => root.filter(c => Array.isArray(c) && /^fp_(line|rect|poly|circle|arc)$/.test(c[0]) && String(kid(c, 'layer')?.[1]) === layer).flatMap(c => {
        if (c[0] === 'fp_poly')
            return (kid(c, 'pts') ?? []).slice(1).filter(xy => Array.isArray(xy) && xy[0] === 'xy').map(xy => ({ x: num(xy[1]), y: num(xy[2]) }));
        if (c[0] === 'fp_circle') {
            const ctr = kid(c, 'center'), end = kid(c, 'end'), r = Math.hypot(num(end[1]) - num(ctr[1]), num(end[2]) - num(ctr[2]));
            return [{ x: num(ctr[1]) - r, y: num(ctr[2]) - r }, { x: num(ctr[1]) + r, y: num(ctr[2]) + r }];
        }
        return ['start', 'mid', 'end'].map(t => kid(c, t)).filter(Boolean).map(xy => ({ x: num(xy[1]), y: num(xy[2]) }));
    });
    const courtyardPoints = pointsOn('F.CrtYd'), courtyard = box(courtyardPoints), body = box(pointsOn('F.Fab'));
    const attr = (kid(root, 'attr') ?? []).slice(1).map(String);
    const models = kids('model').map(m => String(m[1]));
    return { footprint: { name, pads, attr: attr.length ? attr : ['smd'], ...(courtyard ? { courtyard } : {}) }, body, models, courtyardPoints };
}

/** A footprint as TypeScript the agent pastes into its circuit: `const <id>: Footprint = { … };`, one pad a line. */
export function footprintCode(id, footprint) {
    const pads = footprint.pads.map(p => `    ${JSON.stringify(p)},`).join('\n');
    return `const ${id}: Footprint = {\n  name: ${JSON.stringify(footprint.name)},\n  pads: [\n${pads}\n  ],\n  attr: ${JSON.stringify(footprint.attr)},${footprint.courtyard ? `\n  courtyard: ${JSON.stringify(footprint.courtyard)},` : ''}\n};\n`;
}


// ── a module's antenna (Espressif, ESP32-S3 Hardware Design Guidelines § General Principles of PCB Layout for Modules,
// docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/pcb-layout-design.html, read 2026-11-08:
// "place the module's on-board PCB antenna outside the base board, and the feed point of the antenna close to the edge
// of the base board … If the antenna cannot extend beyond the board edge … cut off the base board on both sides of the
// antenna and below it … A clearance of at least 15 mm is recommended in all directions"). KiCad's RF_Module footprints
// draw that keep-out as their courtyard: 15 mm round the antenna end, the notch where the antenna ends.

const SIDES = ['top', 'right', 'bottom', 'left'];
/** A point turned so that `side` of the footprint is its top (y up the page is -y). */
const toTop = (side, p) => (side === 'top' ? p : side === 'bottom' ? { x: -p.x, y: -p.y } : side === 'left' ? { x: p.y, y: -p.x } : { x: -p.y, y: p.x });
const fromTop = (side, p) => (side === 'top' ? p : side === 'bottom' ? { x: -p.x, y: -p.y } : side === 'left' ? { x: -p.y, y: p.x } : { x: p.y, y: -p.x });
const boxOf = pts => ({ x0: Math.min(...pts.map(p => p.x)), y0: Math.min(...pts.map(p => p.y)), x1: Math.max(...pts.map(p => p.x)), y1: Math.max(...pts.map(p => p.y)) });

/**
 * A PART'S OWN COURTYARD, from its KiCad footprint (`kicadFootprint`'s answer): the box round its body (F.Fab) and its
 * copper, `COURTYARD_MARGIN` out, in the footprint's frame. It is the courtyard the code declares when KiCad draws a
 * keep-out as the courtyard (`partCode`), and the room a module's antenna keep-out must leave free (`antennaZone`):
 * KiCad flags a footprint whose courtyard enters a keep-out that forbids footprints (`items_not_allowed`), the
 * module's own too. Null for a footprint with no body and no copper.
 */
export const COURTYARD_MARGIN = 0.25;
export function ownCourtyard(read) {
    const copper = read.footprint.pads.filter(p => p.pad.layers.some(l => /Cu$/.test(l))).flatMap(p => { const r = Math.max(p.pad.size.w, p.pad.size.h) / 2; return [{ x: p.pad.at.x - r, y: p.pad.at.y - r }, { x: p.pad.at.x + r, y: p.pad.at.y + r }]; });
    const own = [...(read.body ?? []), ...copper];
    if (!own.length)
        return null;
    const b = boxOf(own), r = v => Math.round(v * 1000) / 1000;
    return [{ x: r(b.x0 - COURTYARD_MARGIN), y: r(b.y0 - COURTYARD_MARGIN) }, { x: r(b.x1 + COURTYARD_MARGIN), y: r(b.y1 + COURTYARD_MARGIN) }];
}

/**
 * THE ANTENNA OF A MODULE, from its KiCad footprint (`kicadFootprint`'s answer): null for a footprint whose courtyard
 * is no keep-out (it reaches no more than 2 mm past its body and copper). Else the side its antenna is on (the side the
 * courtyard reaches past with the most room between the body's edge and the first pad), the body, the module's own
 * courtyard (`ownCourtyard`), and the rectangles that must hold no copper, in the footprint's frame: past the antenna
 * end, and beside the antenna on both sides out to the keep-out's notch. They stop `margin` outside the module's own
 * courtyard: a keep-out that forbids parts and reaches the module fails KiCad's DRC on the module itself.
 */
export function antennaZone(read, { margin = 0.1 } = {}) {
    const copper = read.footprint.pads.filter(p => p.pad.layers.some(l => /Cu$/.test(l))).flatMap(p => { const r = Math.max(p.pad.size.w, p.pad.size.h) / 2; return [{ x: p.pad.at.x - r, y: p.pad.at.y - r }, { x: p.pad.at.x + r, y: p.pad.at.y + r }]; });
    if (!read.body || !read.courtyardPoints?.length || !copper.length)
        return null;
    const courtyard = ownCourtyard(read);
    let best = null;
    for (const side of SIDES) {
        const body = boxOf(read.body.map(p => toTop(side, p))), cu = boxOf(copper.map(p => toTop(side, p))), cy = boxOf(read.courtyardPoints.map(p => toTop(side, p)));
        const reach = body.y0 - cy.y0, room = cu.y0 - body.y0;
        if (reach > 2 && room > 2 && (!best || room > best.room))
            best = { side, body, cu, cy, room, pts: read.courtyardPoints.map(p => toTop(side, p)) };
    }
    if (!best)
        return null;
    const { side, body, cu, cy } = best;
    const own = boxOf(courtyard.map(p => toTop(side, p)));
    // The notch: where the keep-out beside the antenna ends, between the body's antenna edge and the first pad.
    const between = best.pts.map(p => p.y).filter(y => y > body.y0 + 1e-6 && y < cu.y0 - 1e-6);
    const notch = between.length ? Math.max(...between) : cu.y0;
    const rects = [
        { x0: cy.x0, y0: cy.y0, x1: cy.x1, y1: own.y0 - margin },
        { x0: cy.x0, y0: own.y0 - margin, x1: own.x0 - margin, y1: notch },
        { x0: own.x1 + margin, y0: own.y0 - margin, x1: cy.x1, y1: notch },
    ].filter(r => r.x1 - r.x0 > 1e-6 && r.y1 - r.y0 > 1e-6).map(r => boxOf([fromTop(side, { x: r.x0, y: r.y0 }), fromTop(side, { x: r.x1, y: r.y1 })]));
    return { side, body: read.body, courtyard, rects, notch: Math.round((body.y0 - notch) * -1000) / 1000 };
}

/** Whether point `p` is inside polygon `poly` ([[x, y], …]), or on its edge. */
function inPoly(p, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        const onEdge = Math.abs((xj - xi) * (p.y - yi) - (yj - yi) * (p.x - xi)) < 1e-6 && p.x >= Math.min(xi, xj) - 1e-6 && p.x <= Math.max(xi, xj) + 1e-6 && p.y >= Math.min(yi, yj) - 1e-6 && p.y <= Math.max(yi, yj) + 1e-6;
        if (onEdge)
            return true;
        if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi)
            inside = !inside;
    }
    return inside;
}

/**
 * THE ANTENNA'S PLACE ON THE BOARD (a gate). `module`: { ref, zone (antennaZone), at: { x, y, rot, side } } in the
 * board's frame (origin `board.origin`, y down); `board`: { width, height, origin, copper: [layer names] };
 * `keepouts`: the circuit's keep-out constraints (`{ name, points, layers?, no }`, board coordinates); `edge`: the edge
 * the envelope gives the antenna, if any. Errors: the module not placed; its antenna end more than `reach` inside the
 * board's edge (outside it is the datasheet's best place); on another edge than the envelope's; and each part of the
 * keep-out on the board that no keep-out of the circuit covers on every copper layer against track, via, pour and
 * component, with the constraint that would; and a keep-out that forbids parts over the module's own courtyard
 * (`module.courtyard`, its box on the board; else the zone's), which KiCad fails on the module itself.
 */
export function antennaCheck({ module, board, keepouts = [], edge = null }, { reach = 0.5 } = {}) {
    const findings = [];
    const bad = (rule, message) => findings.push({ severity: 'error', rule, message, refs: [module.ref] });
    if (!module.at)
        return { findings: [{ severity: 'error', rule: 'antenna-place', message: `${module.ref}'s antenna needs a place at the board's edge: fix the module with at: { x, y, rot }, its antenna end on ${edge ? `the ${edge}` : 'an'} edge (Espressif: the antenna outside the board, or its feed point at the edge with no board beside it)`, refs: [module.ref] }] };
    const { x, y, rot = 0, side: face = 'top' } = module.at;
    const r = (rot * Math.PI) / 180, flip = face === 'bottom' ? -1 : 1;
    // As the board places a footprint (KiCad's turn, y down): x' = x cos + y sin, y' = -x sin + y cos.
    const place = p => ({ x: x + p.x * flip * Math.cos(r) + p.y * Math.sin(r) - board.origin.x, y: y - p.x * flip * Math.sin(r) + p.y * Math.cos(r) - board.origin.y });
    const placed = q => boxOf([place({ x: q.x0, y: q.y0 }), place({ x: q.x1, y: q.y0 }), place({ x: q.x0, y: q.y1 }), place({ x: q.x1, y: q.y1 })]);
    const body = placed(boxOf(module.zone.body));
    // The antenna end's direction on the board: the footprint's side, turned and flipped as the part is.
    const dir = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } }[module.zone.side];
    const d = { x: dir.x * flip * Math.cos(r) + dir.y * Math.sin(r), y: -dir.x * flip * Math.sin(r) + dir.y * Math.cos(r) };
    const boardSide = Math.abs(d.x) > Math.abs(d.y) ? (d.x > 0 ? 'right' : 'left') : d.y > 0 ? 'bottom' : 'top';
    const gap = { top: body.y0, bottom: board.height - body.y1, left: body.x0, right: board.width - body.x1 }[boardSide];
    if (edge && boardSide !== edge)
        bad('antenna-edge', `${module.ref}'s antenna faces the ${boardSide} edge; the envelope puts it on the ${edge} edge`);
    if (gap > reach + 1e-6)
        bad('antenna-edge', `${module.ref}'s antenna end is ${Math.round(gap * 100) / 100} mm inside the ${boardSide} edge: put it at the edge (within ${reach} mm) or past it (Espressif: the feed point at the board's edge, the antenna outside the board)`);
    const clip = q => ({ x0: Math.max(0, q.x0), y0: Math.max(0, q.y0), x1: Math.min(board.width, q.x1), y1: Math.min(board.height, q.y1) });
    const need = ['track', 'via', 'pour', 'component'];
    const rects = module.zone.rects.map(placed).map(clip).filter(q => q.x1 - q.x0 > 0.05 && q.y1 - q.y0 > 0.05);
    const round = v => Math.round(v * 100) / 100;
    for (const [i, q] of rects.entries()) {
        const corners = [{ x: q.x0, y: q.y0 }, { x: q.x1, y: q.y0 }, { x: q.x1, y: q.y1 }, { x: q.x0, y: q.y1 }];
        // Each kind of copper and the parts kept out, by one keep-out or by several that each cover the rectangle.
        const holds = k => (!k.layers || board.copper.every(l => k.layers.includes(l))) && corners.every(c => inPoly({ x: c.x + board.origin.x, y: c.y + board.origin.y }, k.points));
        const covered = need.every(n => keepouts.some(k => (k.no ?? []).includes(n) && holds(k)));
        if (!covered) {
            const pts = corners.map(c => `[${round(c.x + board.origin.x)}, ${round(c.y + board.origin.y)}]`).join(', ');
            bad('antenna-keepout', `the keep-out beside ${module.ref}'s antenna (${round(q.x1 - q.x0)} x ${round(q.y1 - q.y0)} mm on the board) is not kept clear on every copper layer: constraint("keepout", { name: "${module.ref} antenna${rects.length > 1 ? ` ${i + 1}` : ''}", layers: ${JSON.stringify(board.copper)}, no: ["track", "via", "pour", "component"], points: [${pts}] })`);
        }
    }
    // A keep-out that forbids parts and reaches the module's own courtyard: KiCad's DRC names the module in it.
    const own = module.courtyard ? { x0: module.courtyard.x0 - board.origin.x, y0: module.courtyard.y0 - board.origin.y, x1: module.courtyard.x1 - board.origin.x, y1: module.courtyard.y1 - board.origin.y } : placed(boxOf(module.zone.courtyard));
    for (const k of keepouts) {
        if (k.no && !k.no.includes('component'))
            continue;
        const poly = k.points.map(([px, py]) => [px - board.origin.x, py - board.origin.y]);
        if (polyMeetsBox(poly, own))
            bad('antenna-keepout-own', `the keep-out ${k.name ? `"${k.name}" ` : ''}forbids parts and reaches ${module.ref}'s own courtyard (${round(own.x0 + board.origin.x)}, ${round(own.y0 + board.origin.y)} to ${round(own.x1 + board.origin.x)}, ${round(own.y1 + board.origin.y)}): KiCad's DRC fails ${module.ref} in it (items_not_allowed). Keep "component" out of its no, or end it outside that box`);
    }
    return { findings, side: boardSide, gap: round(gap), rects };
}

/** Whether polygon `poly` ([[x, y], …]) and box `b` share any area (touching edges do not). */
export function polyMeetsBox(poly, b, eps = 1e-6) {
    const inside = (x, y) => x > b.x0 + eps && x < b.x1 - eps && y > b.y0 + eps && y < b.y1 - eps;
    if (poly.some(([x, y]) => inside(x, y)))
        return true;
    // The box's centre or a corner pulled in a hair, inside the polygon.
    const pull = Math.min(eps * 10, (b.x1 - b.x0) / 4, (b.y1 - b.y0) / 4);
    if ([[b.x0 + pull, b.y0 + pull], [b.x1 - pull, b.y0 + pull], [b.x1 - pull, b.y1 - pull], [b.x0 + pull, b.y1 - pull], [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]].some(([x, y]) => inPolyStrict(x, y, poly)))
        return true;
    // An edge of the polygon across the box's interior (Liang–Barsky against the box shrunk by eps).
    for (let i = 0; i < poly.length; i++) {
        const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
        let t0 = 0, t1 = 1;
        const dx = bx - ax, dy = by - ay;
        const clip = (p, q) => { if (Math.abs(p) < 1e-12) return q > 0; const t = q / p; if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; } return true; };
        if (clip(-dx, ax - (b.x0 + eps)) && clip(dx, (b.x1 - eps) - ax) && clip(-dy, ay - (b.y0 + eps)) && clip(dy, (b.y1 - eps) - ay) && t1 - t0 > 1e-9)
            return true;
    }
    return false;
}

/** Whether (x, y) is strictly inside polygon `poly` (even-odd). */
function inPolyStrict(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
            inside = !inside;
    }
    return inside;
}

// ── JLCPCB's fees ────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * JLCPCB's published prices (USD). Assembly: "PCB Assembly Cost: What Does the Price Include?",
 * jlcpcb.com/help/article/pcb-assembly-price, last updated 2026-10-22, read 2026-11-08, the Economic PCBA column.
 * The bare board: jlcpcb.com's FR-4 PCB service, "1 - 32 layers … From $2.00 / 5 pcs", read 2026-11-08: the least price
 * of the least order; a board's own price (its size, layers, quantity) is JLCPCB's quote, which publishes no table and
 * no public API (docs/procurement.md § the survey), so it is a floor here, never a price.
 */
export const JLCPCB_FEES = Object.freeze({
    assembly: {
        source: { url: 'https://jlcpcb.com/help/article/pcb-assembly-price', updated: '2026-10-22', read: '2026-11-08', service: 'Economic PCBA' },
        setup: 8.18, stencil: 1.53, smtJoint: 0.0016, smtJointsMax: 100000,
        manualJoint: [[10000, 0.0164], [30000, 0.015], [100000, 0.012]], handSolderLabor: 3.58,
        extendedLoading: 3.07,
        xray: [[10, 1.64], [50, 0.82], [200, 0.49], [500, 0.33], [1000, 0.25], [3000, 0.16], [99999, 0.082]],
    },
    pcb: { source: { url: 'https://jlcpcb.com/', read: '2026-11-08', says: 'FR-4 PCBs, 1 - 32 layers, From $2.00 / 5 pcs' }, from: 2.0, least: 5 },
});
/** Packages whose joints lie under the body: JLCPCB X-rays them (the price page: "BGA, QFN, and other leadless packages"). */
const LEADLESS = /(^|[^A-Za-z])(BGA|LGA|QFN|DFN|SON|WSON|VSON|TQFN|VQFN|MLF|CSP)([^A-Za-z]|\d|$)/i;
const tier = (tiers, n) => (tiers.find(([upTo]) => n <= upTo) ?? tiers.at(-1))[1];

/**
 * THE FABRICATION LINES of an order of `boards` boards at JLCPCB, apart from the parts: `parts`: the assembled parts,
 * [{ ref, lcsc, library, footprint, smdJoints, thtJoints }]. Each fee is its own line with its arithmetic; the bare
 * board's line is a floor (`atLeast`) where JLCPCB publishes one and unpriced otherwise, and says why.
 */
export function jlcpcbFees({ boards, layers, widthMm, heightMm, parts }, fees = JLCPCB_FEES) {
    const a = fees.assembly, lines = [];
    const round = v => Math.round(v * 10000) / 10000;
    const smd = parts.reduce((s, p) => s + p.smdJoints, 0) * boards, tht = parts.reduce((s, p) => s + p.thtJoints, 0) * boards;
    const extended = new Set(parts.filter(p => p.library !== 'basic').map(p => p.lcsc));
    const leadless = parts.filter(p => LEADLESS.test(String(p.footprint ?? ''))).length * boards;
    lines.push({ item: 'assembly setup', usd: a.setup, per: 'order' });
    lines.push({ item: 'stencil', usd: a.stencil, per: 'order' });
    lines.push({ item: 'SMT joints', usd: round(smd * a.smtJoint), per: `${smd} joints at $${a.smtJoint}` });
    if (tht) {
        lines.push({ item: 'manual joints', usd: round(tht * tier(a.manualJoint, tht)), per: `${tht} joints at $${tier(a.manualJoint, tht)}` });
        lines.push({ item: 'hand-soldering labor', usd: a.handSolderLabor, per: 'order' });
    }
    if (extended.size)
        lines.push({ item: 'extended parts loading', usd: round(extended.size * a.extendedLoading), per: `${extended.size} extended parts (JLCPCB's preferred ones counted too: the page states no exemption) at $${a.extendedLoading}` });
    if (leadless)
        lines.push({ item: 'X-ray inspection', usd: round(leadless * tier(a.xray, leadless)), per: `${leadless} leadless components at $${tier(a.xray, leadless)}` });
    const assembly = round(lines.reduce((s, l) => s + l.usd, 0));
    const ordered = Math.max(boards, fees.pcb.least);
    const small = layers <= 2 && widthMm <= 100 && heightMm <= 100 && ordered <= fees.pcb.least;
    const pcb = small
        ? { item: 'bare boards', atLeast: fees.pcb.from, boardsMade: ordered, why: `JLCPCB's least order, "${fees.pcb.source.says}" (${fees.pcb.source.url}, read ${fees.pcb.source.read}): a floor; the quote at order time is the price` }
        : { item: 'bare boards', usd: null, boardsMade: ordered, why: `JLCPCB publishes no price for ${ordered} boards of ${layers} layers, ${widthMm} x ${heightMm} mm: its quote (jlcpcb.com/quote) prices it at order time, and it has no public API` };
    return { boards, assembly: { lines, usd: assembly, perBoardUsd: round(assembly / boards), source: a.source }, pcb };
}
