/**
 * The bench plan of a physical world (docs/commissioning.md § the fleet at the bench): for every unit and channel that a
 * commissioning family names, the driver that binds it, the level its reports earn, what the bench runner can do with it
 * on this computer, and the runner's command. Pure: the world, the definitions, the reports and the list of drivers the
 * runner opens in Node are inputs. Nothing here opens a device, scans a port or writes a file.
 *
 *   benchPlan({ world, devices, reports, nodeDrivers, worldRef, folder }) → rows
 *   attachedFits(rows, attached) → for each attached device, the rows it can be (unearned first)
 *   unitSheet(rows, uid) → the unit's checklist as Markdown
 *
 * A unit's level is the best level a report earns for that unit, channel and driver (validateReport). A report that
 * does not validate earns nothing; its problems are shown so the person knows what to run again.
 */
import { bindingFor } from './drivers.js';
import { channelsOf } from './streams.js';
import { realWorld } from './catalogs.js';
import { familyOf, stepsFor, validateReport } from './commissioning.js';

const RANK = { none: 0, bench: 1, hardware: 2 };
const GLOBAL_DEVICES = /^cloud:\/\/home\/user-commandagi\/global\/devices\/([^/]+)\/definition\.tsx$/;

/**
 * What the runner needs to bind a channel, per transport: the `--config` it takes, where the value comes from, and the
 * placeholder shown until the person (or a detected device they confirm) gives it. A secret is read from the
 * environment and never written into a command line.
 */
const CONNECT = {
    serial: { config: 'path', placeholder: '<serial port>', attached: 'serial' },
    adb: { config: 'serial', placeholder: '<adb serial>', attached: 'adb' },
    // The attached iPhone is named by its UDID; WDA is reached at the port go-ios forwards for it (`ios forward --udid
    // <udid> 8100 8100`; 8101 for a second phone), so the address is not filled from the listing.
    wda: { config: 'address', placeholder: 'http://127.0.0.1:8100', attached: 'ios', fill: false },
    'usb-tether': { config: 'iface', placeholder: '<tether interface>', attached: 'net' },
    websocket: { config: 'host', placeholder: '<printer address>' },
    // An instrument or a printer on the LAN: the person gives its address, the plan never guesses one.
    tcp: { config: 'host', placeholder: '<address>' },
    'host-wire': { config: 'port', placeholder: '<listener port>', secret: 'key' }
};

// A report earns a unit's level only once it is in the repository's records; one that validates but is still in the
// bench folder is shown as waiting to be copied (docs/commissioning.md § after the run).
const levelOf = (reports, driver, uid, channelId) => {
    let level = 'none', failed = null;
    const waiting = [];
    for (const { report, file, where } of reports) {
        if (report?.driver !== driver || typeof report.unit !== 'string' || !report.unit.endsWith(`#${uid}/${channelId}`))
            continue;
        const v = validateReport(report);
        if (v.ok && where !== 'records')
            waiting.push(file);
        else if (v.ok && RANK[v.level] > RANK[level])
            level = v.level;
        else if (!v.ok && (!failed || String(report.started) > String(failed.started)))
            failed = { file, where, started: report.started, problems: v.problems };
    }
    return { level, failed, waiting };
};

/** The definition's name under global/devices/ (what `--device` takes), or its address when it is elsewhere. */
export const definitionName = address => GLOBAL_DEVICES.exec(address)?.[1] ?? address;

/**
 * Every commissionable channel of the world's units.
 * - `devices`: Map definition address → the definition (readDevice).
 * - `reports`: [{ file, where: 'records' | 'folder', report }].
 * - `nodeDrivers`: the driver ids the bench runner opens in Node (runtime/local-host/machine.mjs NODE_DRIVERS); the
 *   others run in a page and cannot be walked by the runner on this computer.
 */
export function benchPlan({ world, devices, reports = [], nodeDrivers = [], worldRef = 'worlds/fleet/world.tsx', folder = '<folder>' }) {
    if (!realWorld(world))
        throw Error('a bench plan is for a physical world');
    const rows = [];
    for (const unit of world.units ?? []) {
        const def = devices.get(unit.deviceAddress);
        if (!def)
            throw Error(`${unit.uid}: no definition ${unit.deviceAddress}`);
        const channels = channelsOf(def, unit);
        for (const channel of channels) {
            const binding = bindingFor(channel, 'physical', unit), driver = binding.adapter, family = driver ? familyOf(driver) : null;
            const base = { uid: unit.uid, name: unit.name ?? unit.uid, device: definitionName(unit.deviceAddress), channel: channel.id, format: channel.format, transport: channel.transport ?? null };
            if (!driver || !family) {
                rows.push({ ...base, driver: driver ?? null, family: null, runs: 'none', level: 'none', why: driver ? `${driver} has no commissioning checklist` : binding.reason });
                continue;
            }
            const sameShape = channels.filter(c => c.format === channel.format && c.transport === channel.transport && c.dialect === channel.dialect).length;
            const connect = CONNECT[channel.transport] ?? null;
            const args = [driver, '--device', base.device, ...(sameShape > 1 ? ['--channel', channel.id] : []), '--folder', folder, '--world', worldRef, '--unit', unit.uid];
            if (connect)
                args.push('--config', `${connect.config}=${connect.placeholder}`);
            const env = connect?.secret ? `COMMANDAGI_COMMISSION_${connect.secret.toUpperCase()}=<the device's ${connect.secret}> ` : '';
            const { level, failed, waiting } = levelOf(reports, driver, unit.uid, channel.id);
            rows.push({
                ...base, driver, family: family.id, familyLabel: family.label, verified: binding.driver?.verified ?? 'none',
                runs: nodeDrivers.includes(driver) ? 'runner' : 'page',
                level, ...(failed ? { failed } : {}), ...(waiting.length ? { waiting } : {}),
                connect: connect ? { ...connect } : null, args, env
            });
        }
    }
    return rows;
}

/** The runner's arguments of a row, with the attached device's id as the connection value where it is one. */
export function argsOf(row, value) {
    const slot = row.connect ? `${row.connect.config}=${row.connect.placeholder}` : null;
    return row.args.map(a => value !== undefined && slot && a === slot && row.connect.fill !== false ? `${row.connect.config}=${value}` : a);
}

/** The command line of a row, as a person would type it. */
export function commandOf(row, value) {
    return `${row.env}pnpm workbench:commission ${argsOf(row, value).map(a => /[\s<>]/.test(a) ? JSON.stringify(a) : a).join(' ')}`;
}

/**
 * For each attached device ({ kind: 'serial' | 'adb' | 'ios' | 'net', id, label? }), the rows it can be: the runner's
 * rows whose transport takes that kind, those that earned nothing first. A listing is a suggestion; the person names
 * the unit (docs/devices.md: the person's configuration binds a machine, nothing guesses one).
 */
export function attachedFits(rows, attached) {
    return attached.map(a => {
        const fits = rows.filter(r => r.runs === 'runner' && r.connect?.attached === a.kind);
        fits.sort((x, y) => RANK[x.level] - RANK[y.level] || x.uid.localeCompare(y.uid, 'en', { numeric: true }));
        return { ...a, fits };
    });
}

/** The unit's checklist, one section per channel, as Markdown: what to fit first, the steps, who does each, the command. */
export function unitSheet(rows, uid, { plan = null } = {}) {
    const mine = rows.filter(r => r.uid === uid);
    if (!mine.length)
        throw Error(`no unit ${uid} with a channel in this world`);
    const out = [`# ${uid}: bench sheet`, '', `${mine[0].name}. Definition \`${mine[0].device}\`.${plan ? ` Plan: \`${plan}\` (what to fit before the bench, the real job).` : ''}`, ''];
    for (const r of mine) {
        out.push(`## channel \`${r.channel}\` (${r.format}${r.transport ? ` over ${r.transport}` : ''})`, '');
        if (!r.family) {
            out.push(`Not commissionable: ${r.why}.`, '');
            continue;
        }
        const family = familyOf(r.driver);
        out.push(`Driver \`${r.driver}\` (catalog: ${r.verified}). Checklist: ${r.familyLabel}. This unit: **${r.level}**.`, '');
        if (r.failed)
            out.push(`The last report (${r.failed.file}) does not validate: ${r.failed.problems.join('; ')}.`, '');
        if (r.waiting)
            out.push(`Earned, waiting to be copied to commissioning/records/: ${r.waiting.join(', ')}.`, '');
        out.push(`**Danger.** ${family.danger}`, '');
        out.push(r.runs === 'runner'
            ? `Run at the machine:\n\n\`\`\`sh\n${commandOf(r)}\n\`\`\`\n`
            : `The runner cannot open \`${r.driver}\` on this computer: its session is in a page (Web Bluetooth, a camera or a microphone). Walk the checklist in the workbench at the machine (the devices app: the channel's **commission**), which writes the report here; copy it to \`commissioning/records/\` when you have read it (docs/commissioning.md § the page walks it).\n`);
        out.push('| | step | level | who | do | passes when |', '|---|---|---|---|---|---|');
        for (const s of stepsFor(family, 'hardware'))
            out.push(`| [ ] | \`${s.id}\` ${s.title} | ${s.level} | ${s.kind === 'auto' ? 'the runner' : 'you'} | ${s.do} | ${s.pass} |`);
        out.push('');
    }
    return out.join('\n');
}
