/**
 * THE WIRING STEP (docs/mech-engineer.md § the modular body): a design of modules on standard connectors has no board
 * of its own, so its pin map is the dev board's: which GPIO each module's signal lands on, which bus each shares, and
 * the cable between each module and the board. This step decides it, by rule, from the catalogue's facts (each
 * module's interfaces, addresses and extra pins) and the dev board's pin table, and writes:
 *
 *   wiring/result.json        the pin map in the shape the firmware engineer reads (firmware-writer.mjs `boardOf`:
 *                             `mcu.chip`, `pins: [{ gpio, pin, net, parts, role }]`, `power.rails`), plus each
 *                             module's driver from the catalogue
 *   wiring/connections.json   the buses, every pin, every cable with its type and length
 *   wiring/wiring.svg         the drawing the Assembly card shows
 *   wiring/proposal.json      the design, for the firmware agent (it reads proposal.json beside result.json)
 *
 * Nothing here reads the proposal's words. A dev board with no pin table, too few GPIOs, or two modules at one I²C
 * address fails the step and says which.
 */
import path from 'node:path';
import { nodeFolder } from './job-folder.mjs';

import { DEV_BOARDS, pinTableOf } from '../../domain/world/dev-boards.js';
export { DEV_BOARDS, pinTableOf };

/** The extra GPIOs an interface takes beyond its bus, when the catalogue row does not say (`pins`). */
const EXTRA = { spi: 1, pwm: 1, gpio: 1, i2s: 3, uart: 0, i2c: 0 };
const CABLE = { grove: 'grove', qwiic: 'qwiic', stemma_qt: 'qwiic', jst_ph: 'jst_ph', header: 'dupont', usb_c: 'usb_c' };
const netName = s => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24) || 'PART';

/**
 * THE RULE: one I²C bus for every I²C module (the board's Qwiic/STEMMA QT bus for modules on that plug), the SPI pins
 * shared with a chip select each, the UART for a UART module, and the free GPIOs in the table's order for every
 * other signal. → { ok, why?, board, chip, pins, cables, buses } (pure: tested without a host).
 */
export function wire({ modules, lines }) {
    const boardMod = modules.find(m => m.category === 'mcu_board');
    if (!boardMod)
        return { ok: false, why: 'no dev board among the modules' };
    const table = pinTableOf(boardMod);
    if (!table)
        return { ok: false, why: `we have no pin table for ${boardMod.name} yet` };
    const lineOf = id => lines.find(l => l.catalogueId === id) ?? { id };
    const boardLine = lineOf(boardMod.id).id;
    const free = [...table.gpio];
    const pins = [], cables = [], buses = { i2c: [], spi: [], uart: [] };
    const take = (net, parts, role) => {
        const p = free.shift();
        if (!p)
            return false;
        pins.push({ gpio: p.gpio, pin: p.pin, net, parts, role });
        return true;
    };
    const bus = (key, entries, parts, role) => {
        for (const [sig, at] of Object.entries(entries)) {
            const net = `${key}_${sig}`.toUpperCase();
            const had = pins.find(p => p.net === net);
            if (had)
                had.parts.push(...parts.map(x => `${x}.${sig.toUpperCase()}`));
            else
                pins.push({ gpio: at.gpio, pin: at.pin, net, parts: parts.map(x => `${x}.${sig.toUpperCase()}`), role });
        }
    };
    const addrs = new Map();
    let clash = null;
    for (const m of modules.filter(x => x !== boardMod && x.category !== 'connector')) {
        const line = lineOf(m.id);
        const name = netName(m.name);
        for (const i of m.interfaces ?? []) {
            if (i.bus === 'i2c') {
                for (const a of i.addr ?? []) {
                    if (addrs.has(a) && !clash)
                        clash = `${m.name} and ${addrs.get(a)} share the I²C address 0x${a.toString(16)}`;
                    addrs.set(a, m.name);
                }
                const own = (i.connector === 'qwiic' || i.connector === 'stemma_qt') && table.qwiic ? 'qwiic' : 'i2c';
                bus(own === 'qwiic' ? 'I2C1' : 'I2C', table[own], [line.id], 'bus');
                buses.i2c.push(line.id);
            }
            else if (i.bus === 'spi') {
                bus('SPI', table.spi, [line.id], 'bus');
                buses.spi.push(line.id);
            }
            else if (i.bus === 'uart') {
                if (buses.uart.length)
                    return { ok: false, why: `${m.name} needs the UART ${lineOf(buses.uart[0]).name ?? 'another module'} has` };
                bus('UART', table.uart, [line.id], 'bus');
                buses.uart.push(line.id);
            }
            const extra = i.pins ?? EXTRA[i.bus] ?? 0;
            for (let k = 0; k < extra; k++) {
                const sig = i.bus === 'spi' ? (k === 0 ? 'CS' : k === 1 ? 'DC' : `IO${k}`) : i.bus === 'i2s' ? ['BCLK', 'WS', 'DATA'][k] ?? `IO${k}` : i.bus === 'pwm' ? (k ? `PWM${k}` : 'PWM') : `IO${k}`;
                if (!take(`${name}_${sig}`, [`${line.id}.${sig}`], m.category))
                    return { ok: false, why: `${boardMod.name} has no free GPIO left for ${m.name} (${sig})` };
            }
        }
        const plug = (m.interfaces ?? []).find(i => i.bus !== 'power')?.connector ?? 'header';
        const cableLine = lines.find(l => l.role === `cable to ${m.name}`);
        // The length the catalogue's cable names; a module's own lead (no cable bought) is the studio's 100 mm rule, said so.
        const named = Number(/(\d{2,4})\s*mm/i.exec(cableLine?.name ?? '')?.[1]);
        cables.push({ from: line.id, to: boardLine, type: CABLE[plug] ?? 'dupont', lengthMm: named || 100, lengthFrom: named ? 'catalogue' : 'studio rule: 100 mm', ...(cableLine ? { line: cableLine.id } : {}) });
    }
    if (clash)
        return { ok: false, why: clash };
    return { ok: true, board: boardMod.name, boardLine, chip: table.chip, source: table.source, pins: pins.sort((a, b) => a.gpio - b.gpio), cables, buses };
}

/** A plain drawing: the board on the left, each module on the right, a line per cable with its nets. */
export function wiringSvg(w, modules, lines) {
    const rows = w.cables.length || 1, h = Math.max(160, 40 + rows * 56);
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    const nameOf = id => lines.find(l => l.id === id)?.name ?? modules.find(m => m.id === id)?.name ?? id;
    const parts = [`<rect x="20" y="20" width="180" height="${h - 40}" rx="8" fill="#eef2f6" stroke="#334"/>`, `<text x="110" y="44" text-anchor="middle" font-size="13" font-weight="600">${esc(w.board)}</text>`, `<text x="110" y="62" text-anchor="middle" font-size="11">${esc(w.chip)}</text>`];
    w.cables.forEach((c, i) => {
        const y = 40 + i * 56 + 16;
        const nets = w.pins.filter(p => p.parts.some(x => x.startsWith(`${c.from}.`))).map(p => `${p.net} → GPIO${p.gpio}`);
        parts.push(`<line x1="200" y1="${y}" x2="380" y2="${y}" stroke="#556" stroke-width="2"/>`, `<text x="290" y="${y - 6}" text-anchor="middle" font-size="10">${esc(c.type)} · ${c.lengthMm} mm</text>`, `<rect x="380" y="${y - 18}" width="220" height="36" rx="6" fill="#fff" stroke="#334"/>`, `<text x="390" y="${y - 2}" font-size="12">${esc(nameOf(c.from))}</text>`, `<text x="390" y="${y + 12}" font-size="9" fill="#556">${esc(nets.join(', ').slice(0, 60))}</text>`);
    });
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 620 ${h}" width="620" height="${h}" font-family="system-ui, sans-serif">${parts.join('')}</svg>\n`;
}

/** The job's step: the wiring of `modular` into `folder` (a path of `fs`, the job's folder). → { verdict, summary } as engineering.mjs records it. */
export async function wiringStep({ modular, folder, stem = 'Design', proposal = null, say = () => { }, fs = nodeFolder(folder) }) {
    const modules = modular?.modules ?? [], lines = modular?.lines ?? [];
    const w = wire({ modules, lines });
    if (!w.ok) {
        say(`wiring: ${w.why}`);
        return { state: 'done', verdict: 'fail', why: w.why };
    }
    const drivers = modules.filter(m => m.driver?.micropython).map(m => ({ catalogueId: m.id, name: m.name, lib: m.driver.micropython.lib, version: m.driver.micropython.version }));
    const peak = modules.reduce((a, m) => a + (m.category === 'power' ? 0 : m.power?.peakMa ?? 0), 0);
    const result = {
        stem, verdict: 'pass', source: 'wiring', mcu: { ref: 'U1', chip: w.chip, value: w.board },
        pins: w.pins.map(p => ({ gpio: p.gpio, pin: p.pin, net: p.net, parts: p.parts, role: p.role })),
        power: { rails: [{ rail: '+3V3', volts: 3.3, sources: [w.board], loads: modules.filter(m => m.category !== 'mcu_board' && m.category !== 'connector').map(m => m.name), peakMa: peak }] },
        modules: modules.map(m => ({ id: m.id, name: m.name, category: m.category, interfaces: m.interfaces, driver: m.driver ?? null })),
        drivers, pinTable: w.source,
    };
    await fs.write(path.join(folder, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    await fs.write(path.join(folder, 'connections.json'), JSON.stringify({ board: w.board, chip: w.chip, pinTable: w.source, buses: w.buses, pins: w.pins, cables: w.cables, at: new Date().toISOString() }, null, 2) + '\n');
    await fs.write(path.join(folder, 'wiring.svg'), wiringSvg(w, modules, lines));
    if (proposal)
        await fs.write(path.join(folder, 'proposal.json'), JSON.stringify(proposal, null, 2) + '\n');
    say(`wiring: ${w.pins.length} pins on ${w.board}, ${w.cables.length} cables`);
    return { state: 'done', verdict: 'pass', summary: { board: w.board, chip: w.chip, pins: w.pins.map(p => p.gpio), cables: w.cables.map(({ line, ...c }) => c), wiringSvg: 'wiring/wiring.svg' } };
}
