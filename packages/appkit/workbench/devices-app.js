/**
 * The devices app, the one general devices app (docs/wave-g.md, owner decisions at the wave-G finish): every device,
 * in any world, on any of your hosts, filtered by device definition. It replaced old commandagi's per-family fleet
 * pages (`/app/{computers,robots,cameras,phones,simulations,cnc,lasers,printers}`, deleted) and the shell's earlier
 * devices list. A CNC, a camera and a computer are all just devices with channels. What carries over, and why:
 *
 * - **The machines are chrome, their work is the content.** A rail of tiles (every unit of every world across your
 *   hosts), then the work band: the runs that each unit produced. A tap selects; a double tap shows it in its world.
 * - **The device definition is the filter** (owner decision 2026-10-07): a chip per definition that a unit places, by
 *   its own name. Channel formats did not narrow (a computer has seven) and are wire words. A definition is a file, not
 *   a kind of machine. Chips appear only when there is a choice, sorted by name. World kind and host are the others.
 * - **Live tiles** show an open video stream; the others, their definition's picture (previews.js). A tile says whether
 *   a channel is live, offline, or not reachable from here.
 * - **The details are the unit** (owner decision 2026-10-07: no theater): where it is, its channels, its last runs and
 *   the standing grants that cover it. A channel opens in a tab of the right dock (`pane.channel`): its console while
 *   it is bound (media, terminal, computer, program, drive, simulate: devices.js renderChannel). A channel of a physical
 *   world whose driver the page opens without settings also carries **commission…**: the checklist a page-only driver
 *   (a BLE relay, a camera, a microphone) cannot otherwise walk (commission-page.js, docs/commissioning.md § the page
 *   walks it).
 * - **Connect is a menu, then one op panel** (docs/operations-and-tools.md § steppers): the menu says how the thing
 *   attaches (USB or serial, Bluetooth, camera, this computer, phone, network); the panel is the connect operation:
 *   which channel of your units, the settings its driver asks for, what connecting means, and Apply (the explicit
 *   click). Its console opens after.
 * - **Pairing by link or QR** (the menu's last rows): "offer this host" makes a one-time link (the local host mints
 *   a code; the link is the shell's address with the code in the fragment, `/#h=…&n=…&k=…`); "accept a link" is the
 *   network's `acceptPairing` operation in its op panel. Reach is the relay (local-host relay.mjs): a reachable host
 *   dials its thread on the platform.
 * - **Your hosts** (behind the rail's toggle): this host and the relay, the paired hosts, and, on request, the
 *   account's hosts as the platform lists them. Every state is as reported, never assumed.
 * - **A paired host's channel** opens ON that host and is recorded there, acting as this page's principal, so only
 *   where that host's owner granted it. A shell there is a terminal here.
 */
import { h, button, notice, markLoading, checkbox } from './dom.js';
import { icon } from './icons.js';
import { preview, failureOf } from './previews.js';
import { deviceUnits, parseUnitKey } from '../../domain/world/streams.js';
import { address } from '../../domain/world/addresses.js';
import { deviceRows, chipsOf, filterRows, unitRunIndex, reachable, channelAddress, parsePairingLink, grantsOnUnit } from '../../domain/world/network.js';
import { grantSummary, cloudTransport } from './grants.js';
import { bindingFor, DRIVERS } from '../../domain/world/drivers.js';
import { runLabel } from '../../domain/world/runs.js';
import { qrMatrix, qrSvg } from '../../domain/world/qr.js';
import { unitStreams, unitStatus, renderChannel, connectChannel, commissionChannel, commissionableHere, channelLive, channelStateLine, openRun, openRunById, realitiesOf, closeRun, anyBusy } from './devices.js';
/** How a reality reads beside a channel the person picks to connect. */
const realityName = reality => reality === 'physical' ? l10n('workbench.ui.real-hardware', 'Real hardware') : l10n('workbench.ui.its-simulation', 'Its simulation');
import { ensureEditorStyles } from './editors/save.js';
import { listRuns } from './runs.js';
import { currentTree, networkState, networkAction, refreshNetwork, onNetwork, callPeer, followPeer, reachPeer, peerAnswer, accountListing, setAccountListing } from './network.js';
import { remoteMediaView } from './remote-media.js';
import { openNewTerminal, connectTerminal } from './terminals.js';
import { sessionOffers } from '../../domain/world/device-sessions.js';
import { realWorld } from '../../domain/world/catalogs.js';
import { l10n } from './i18n.js';
import { openOperation, openParams, paneOf } from './op-panel.js';
import { acceptPairingOperation, NETWORK_MESSAGES, connectParams } from '../../domain/world/network-operations.js';

let ctx = null;
/**
 * Services from the shell: token(), worldSet() (the worlds of the pane drawn: its place's), defs(), current(), render(), toast, act, header,
 * empty, source() (the project: its runs), openFile(path), openWorld(id), onRun(fn), follow(world, uid, channels) (the
 * unit's follow section, follow-ui.js, or null).
 */
export function configureDevicesApp(services) {
    ctx = services;
    onNetwork(() => { if (ctx.current()?.kind === 'devices')
        ctx.render(); });
    ctx.onRun?.(() => { index = null; });
    // A pairing link opened here (…#h=…&n=…&k=…) fills the accept field. The accept is still the person's click.
    try {
        parsePairingLink(location.hash);
        const link = location.href;
        history.replaceState(history.state, '', location.pathname + location.search);
        setTimeout(() => openPairing(link), 0);
    }
    catch { /* not a pairing link */ }
}
/** The run roots of the worlds the pane shows (each world's folder, and the pane's), one of each. */
const runRoots = () => [...new Map(ctx.worldSet().worlds.flatMap(w => ctx.runRoots?.(w) ?? []).map(s => [s.id, s])).values()];
/** The unit → runs index of those run roots, read once per set of them (and again after a run starts or closes). */
let index = null;
function runIndex() {
    const roots = runRoots(), key = roots.map(s => s.id).sort().join('|');
    if (index?.key === key)
        return index;
    const entry = { key, value: null, error: null };
    entry.promise = (async () => {
        const runs = (await Promise.all(roots.map(s => listRuns(s, { fresh: true })))).flatMap(x => x.runs);
        const withStreams = await Promise.all(runs.map(async run => ({ run, streams: (await run.root.list(`runs/${run.id}/streams`, { missing: 'empty' }).catch(() => [])).filter(e => e.kind === 'directory').map(e => e.name) })));
        return unitRunIndex(withStreams);
    })().then(v => { entry.value = v; }, e => { entry.error = e.message; }).finally(() => { if (index === entry && ctx.current()?.kind === 'devices')
        ctx.render(); });
    index = entry;
    return entry;
}

/** What this computer can reach without an install (prompt-free: capability checks and an unlabelled camera count). */
let probe = null;
function probes() {
    probe ??= (async () => {
        const media = typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';
        const cameras = media && navigator.mediaDevices.enumerateDevices ? (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter(d => d.kind === 'videoinput').length : 0;
        return { serial: typeof navigator !== 'undefined' && 'serial' in navigator, bluetooth: typeof navigator !== 'undefined' && 'bluetooth' in navigator, media, display: typeof navigator.mediaDevices?.getDisplayMedia === 'function', cameras, localHost: !!ctx.token(), desktop: !!globalThis.commandagi?.isDesktop };
    })().then(v => { probe = Promise.resolve(v); probe.value = v; if (ctx.current()?.kind === 'devices')
        ctx.render(); return v; });
    return probe.value ?? null;
}

/** A definition's own name; its address only when it is not read (yet). A chip shows the name up to its first gloss. */
const defName = ref => ctx.defs()[ref]?.name ?? ref;
const shortName = ref => defName(ref).split(/ \(|, /)[0];
const tileState = r => !r.reachable ? (r.online === true ? l10n('workbench.ui.online-not-reachable-here', 'Online · not reachable here') : r.online === false ? l10n('workbench.ui.offline', 'Offline') : l10n('workbench.ui.not-reachable-here', 'Not reachable here')) : r.live ? l10n('workbench.ui.live', 'Live') : r.hostKind === 'peer' ? l10n('workbench.ui.on-host', 'On {host}', { host: r.hostName }) : l10n('workbench.ui.offline', 'Offline');
function tile(r, pane, units, multiHost) {
    const streams = r.reachable && r.world ? unitStreams(r.world, r.uid) : [];
    const video = streams.find(s => s.media && s.media.getVideoTracks?.().length);
    const face = h('div', { class: 'devices-face' });
    if (video) {
        const el = h('video', { autoplay: true, muted: true, playsInline: true, 'data-stream': video.writer?.paths.dir });
        el.srcObject = video.media;
        face.append(el);
    }
    else {
        // No live picture: the definition's picture (its definition.tsx preview: its model, or its layout proxy); the
        // glyph until it is drawn, or when there is none.
        const def = ctx.defs()[r.device], glyph = [icon(r.hostKind === 'account' ? 'laptop' : 'box', 40), h('span', { class: 'devices-cat' }, def?.name ?? r.device ?? r.name)];
        const shot = def?.address ? preview(def.address, { width: 320, height: 180 }) : null, img = url => h('img', { class: 'devices-thumb', src: url, alt: '', draggable: false });
        if (shot?.url)
            face.append(img(shot.url));
        else {
            face.append(...glyph);
            // A definition that cannot be drawn keeps its glyph, and the glyph says why.
            const why = () => { const reason = failureOf(def.address, { width: 320, height: 180 }); if (reason) {
                face.title = l10n('workbench.ui.no-picture-reason', 'No picture: {reason}', { reason });
                face.dataset.noPicture = '';
            } };
            if (typeof shot?.then === 'function')
                void shot.then(v => { if (v?.url && face.isConnected) face.replaceChildren(img(v.url), ...[...face.children].filter(c => c.classList.contains('devices-state')));
                else if (!v?.url) why(); });
        }
    }
    if (r.live || !r.reachable)
        face.append(h('span', { class: 'devices-state badge ' + (r.live ? 'ok' : 'neutral') }, tileState(r)));
    // A unit of a world this page shows opens there, selected, with its card open: drive it, tell it, or open its
    // channels (docs/devices.md § what you do with a device). Its channels, runs and grants are in that view's right
    // dock. A unit this page cannot show in its world (another host's, an account's machine) selects here instead.
    const select = () => { pane.selected = r.key; ctx.reveal?.('right'); ctx.render(); };
    const open = () => { if (!(r.world && r.hostKind === 'local' && ctx.showUnit?.(r.key)))
        select(); };
    return button([face, h('span', { class: 'devices-name' }, r.name), h('small', {}, r.world ? (multiHost ? `${r.worldName} · ${r.hostName}` : r.worldName) : l10n('workbench.ui.hostname-account', '{hostName} · account', { hostName: r.hostName }))],
        open,
        { class: 'devices-tile' + (pane.selected === r.key ? ' selected' : ''), title: l10n('workbench.ui.key-status-open-in-its-world', '{key}{status, select, none {} other { · {status}}} · opens it in its world: tell it what to do, or drive it', { key: r.key, status: units.has(r.key) ? unitStatus(r.key) : 'none' }) });
}
function chips(label, values, chosen, set, name = v => v) {
    if (values.length < 2)
        return null;
    return h('div', { class: 'devices-chips', role: 'group', 'aria-label': label }, button(l10n('workbench.ui.all', 'All'), () => set(null), { class: 'chip' + (chosen === null ? ' selected' : ''), 'aria-pressed': String(chosen === null) }),
        values.map(v => button(name(v), () => set(v), { class: 'chip' + (chosen === v ? ' selected' : ''), 'aria-pressed': String(chosen === v) })));
}

/**
 * The app's render (a shell view): the selected unit's details (right); and the rail + work band, or one
 * channel of the selected unit (`pane.channel` = { unit, id }: a tab of the right dock, opened from the details).
 */
export function renderDevicesApp({ detail, right, paneId }) {
    const pane = ctx.current(), ws = ctx.worldSet(), defs = ctx.defs();
    // A page's link (`/devices`, `/devices/machine/<id>`: page-links.js) arrives as the pane's page and selects.
    if (pane.route) {
        const machine = /^\/devices\/machine\/([^/?#]+)/.exec(pane.route);
        if (machine) {
            pane.selected = `account-${decodeURIComponent(machine[1])}`;
            ctx.reveal?.('right');
        }
        delete pane.route;
        delete pane.history;
    }
    // A definition opened as a file (`pane.definitionFile`): its own view, where it is declared and its channels added.
    if (pane.definitionFile)
        return ctx.renderDefinition({ detail, right }, pane);
    const tree = currentTree(), rows = deviceRows(tree), units = new Map(deviceUnits(ws, defs).map(d => [d.key, d]));
    const selected = rows.find(r => r.key === pane.selected) ?? null;
    if (right && selected)
        right.append(details(selected, units));
    // The selected unit's channel is a tab of the right dock (docs/regions.md § a unit's channel tab), not a pane.
    const chan = pane.channel && pane.channel.unit === pane.selected ? pane.channel : null;
    ctx.panel?.(paneId, chan ? { id: 'channel', region: 'right', label: () => l10n('workbench.ui.channel-tab', 'Channel · {id}', { id: chan.id }), icon: 'cpu', order: 5, title: l10n('workbench.ui.channel-tab-title', '{unit} · {id}: its state now, driving it, its log', { unit: selected?.name ?? chan.unit, id: chan.id }), close: () => { pane.channel = null; ctx.render(); }, render: el => channelView(el, rows.find(r => r.key === chan.unit) ?? null, units, chan) } : null);
    const missing = pane.selected?.startsWith('account-') && !selected ? notice(accountListing() ? l10n('workbench.ui.machine-not-listed', 'Machine {id} is not among the hosts your account lists (yet): it may be another account\'s, or the listing is still being read.', { id: pane.selected.slice('account-'.length) }) : l10n('workbench.ui.machine-listed-by-account', 'Machine {id} is listed by your account: turn on "list my account\'s hosts" (hosts, below) to open it.', { id: pane.selected.slice('account-'.length) }), 'muted') : null;
    home(detail, rows, units, tree, pane, missing);
}

function home(detail, rows, units, tree, pane, missing = null) {
    const hosts = tree.length, filters = { device: pane.definition ?? null, worldKind: pane.worldKind ?? null, host: pane.host ?? null };
    detail.append(ctx.header(l10n('workbench.ui.devices', 'Devices'), null),
        button([icon('plus', 18), l10n('workbench.ui.connect-2', 'Connect')], e => connectMenu(e.currentTarget), { class: 'fab floating', 'aria-haspopup': 'menu' }));
    const body = h('div', { class: 'detail-body stack devices' });
    detail.append(body);
    // A link to a machine that the account lists (`/devices/machine/<id>`) but that is not among the rows: say so here.
    if (missing)
        body.append(missing);
    const set = key => v => { pane[key] = v; ctx.onUrlChange?.(); ctx.render(); };
    const controls = h('div', { class: 'devices-controls' },
        chips(l10n('workbench.ui.device', 'Device'), chipsOf(rows, 'device').sort((a, b) => defName(a).localeCompare(defName(b))), filters.device, set('definition'), v => h('span', {}, shortName(v))), // a definition's name is data, not chrome
        chips(l10n('workbench.ui.world-kind', 'World kind'), chipsOf(rows, 'worldKind'), filters.worldKind, set('worldKind'), v => v === 'physical' ? l10n('workbench.ui.physical', 'Physical') : l10n('workbench.ui.design', 'Design')),
        chips(l10n('workbench.ui.hosts', 'Hosts'), chipsOf(rows, 'host'), filters.host, set('host'), v => tree.find(h => h.id === v)?.name ?? v));
    const shown = filterRows(rows, filters), LIMIT = 12, visible = pane.more ? shown : shown.slice(0, LIMIT);
    // What to try first: a robot of a world the settings lead with (`suggestions.lead`), opened with its card.
    const lead = (ctx.lead?.() ?? []).flatMap(a => rows.filter(r => r.world === a && r.hostKind === 'local'))[0] ?? null;
    if (lead)
        body.append(h('div', { class: 'devices-try', 'data-devices-try': lead.key }, icon('bot', 18), h('p', {}, l10n('workbench.ui.devices-try-agent', 'New here? Open {name} in {world} and type "pick up the red cube": a model agent of this computer plans the pick and moves the arm in the simulation while you watch. Nothing reaches hardware.', { name: lead.name, world: lead.worldName })),
            button(l10n('workbench.ui.devices-try-open', 'Open it'), () => ctx.showUnit?.(lead.key), { class: 'primary', title: l10n('workbench.ui.devices-try-open-title', 'Its world, with the unit selected and its card open') })));
    const rail = h('section', { class: 'devices-rail' }, h('div', { class: 'toolbar' }, h('h3', {}, l10n('workbench.ui.your-devices', 'Your devices '), h('span', { class: 'muted' }, String(rows.length))), button(l10n('workbench.ui.hosts', 'Hosts'), () => { pane.hosts = !pane.hosts; ctx.onUrlChange?.(); ctx.render(); }, { class: 'quiet' + (pane.hosts ? ' selected' : ''), 'aria-pressed': String(!!pane.hosts) }),
        // A definition starts here, as code in this folder's devices/ (domain/world/device-operations.js newDefinition).
        button(l10n('workbench.ui.new-device-definition', 'New device definition…'), e => ctx.newDefinition(e.currentTarget), { class: 'quiet', title: l10n('workbench.ui.start-a-device-definition-in-this-folder', 'Start a device definition in this folder (devices/<name>/definition.tsx), then add its channels'), 'data-operation-open': 'newDefinition' })), controls);
    if (!rows.length)
        rail.append(h('div', { class: 'empty' }, h('p', {}, l10n('workbench.ui.no-units-yet-a-unit-is', 'No units yet. A unit is a device placed in a world; place one in a world, then connect its channels here.')), h('div', { class: 'toolbar' }, button(l10n('workbench.ui.open-a-world', 'Open a world'), () => ctx.openWorld(ctx.worldSet().worlds[0]?.id), { class: 'primary' }), button(l10n('workbench.ui.connect', 'Connect…'), e => connectMenu(e.currentTarget)))));
    else if (!shown.length)
        rail.append(h('p', { class: 'muted' }, l10n('workbench.ui.nothing-matches-these-filters', 'Nothing matches these filters.')));
    else
        rail.append(...[h('div', { class: 'devices-grid' }, visible.map(r => tile(r, pane, units, hosts > 1))), shown.length > LIMIT ? button(pane.more ? l10n('workbench.ui.fewer', 'Fewer') : l10n('workbench.ui.more-value', 'More ({value})', { value: shown.length - LIMIT }), () => { pane.more = !pane.more; ctx.render(); }, { class: 'quiet' }) : null].filter(Boolean));
    body.append(rail);
    if (!ctx.token())
        body.append(notice(l10n('workbench.ui.no-local-host-only-this-page', 'No local host: only this page\'s own worlds are listed, and only channels a browser can open (WebSerial, Web Bluetooth, cameras) connect here.'), 'muted'));
    if (pane.hosts)
        body.append(hostsCard());
    const work = workBand(shown.filter(r => r.reachable && r.hostKind === 'local').map(r => r.key));
    if (work)
        body.append(work);
}
const since = iso => iso ? `${iso.slice(0, 16).replace('T', ' ')} UTC` : '—';
/**
 * Whether this machine is offered for rent, in words, as its platform link reports it (server.mjs passes the daemon's
 * `rentalState`): `online` is listed and waiting for a renter, `renting` has one now, `error` is listed but its rent
 * poll failed, `off` and `ended` are not offered. Null when the link says nothing about rent: a machine nobody has
 * described must not read as "not for rent".
 */
function rentWords(rental) {
    if (!rental?.state)
        return null;
    if (!['online', 'renting', 'error'].includes(rental.state))
        return l10n('workbench.ui.not-offered-for-rent', 'Not offered for rent');
    const listed = rental.active > 0 ? l10n('workbench.ui.available-to-rent-count-renting', 'Available to rent · {count} renting', { count: rental.active }) : l10n('workbench.ui.available-to-rent', 'Available to rent');
    return listed + (rental.state === 'error' ? l10n('workbench.ui.its-rent-poll-failed', ' · its rent poll failed') : '');
}
/**
 * Your hosts: this one (on the relay or not, and offered for rent or not), the paired ones (reached or not), and the
 * account's as the platform lists them. Every state is as reported, never assumed (a host that stopped reporting is
 * "unknown", not "offline").
 */
const TELEMETRY_FRESH_MS = 60_000;
let hostTelemetry = null, hostTelemetryAt = 0, hostTelemetryInflight = null;
function ensureHostTelemetry() {
    const token = ctx?.token?.();
    if (!token || hostTelemetryInflight || (hostTelemetry && Date.now() - hostTelemetryAt < TELEMETRY_FRESH_MS))
        return;
    hostTelemetryInflight = fetch('/host/telemetry', { headers: { 'x-commandagi-window': token } })
        .then(r => r.ok ? r.json() : null)
        .then(t => { if (t && typeof t === 'object')
        hostTelemetry = t; }, () => { /* unavailable: host row stays without telemetry */ })
        .finally(() => {
        hostTelemetryAt = Date.now();
        hostTelemetryInflight = null;
        if (ctx?.current?.()?.kind === 'devices')
            ctx.render();
    });
}
function formatHostTelemetry(t) {
    if (!t || typeof t !== 'object')
        return '';
    const parts = [];
    const gpus = Array.isArray(t.gpus) ? t.gpus : [];
    if (gpus.length) {
        const utils = gpus.map(g => g.utilPercent).filter(v => Number.isFinite(v));
        if (utils.length)
            parts.push(`GPU ${Math.round(utils.reduce((a, b) => a + b, 0) / utils.length)}%`);
        const used = gpus.reduce((s, g) => s + (Number.isFinite(g.memoryUsedMiB) ? g.memoryUsedMiB : 0), 0);
        const total = gpus.reduce((s, g) => s + (Number.isFinite(g.memoryTotalMiB) ? g.memoryTotalMiB : 0), 0);
        if (total > 0) {
            const digits = total >= 10240 ? 0 : 1;
            parts.push(l10n('workbench.ui.used-total-gib-vram', '{used}/{total} GiB VRAM', { used: (used / 1024).toFixed(digits), total: (total / 1024).toFixed(digits) }));
        }
    }
    const gpuPids = Array.isArray(t.gpuPids) ? t.gpuPids.length : 0;
    const topPids = Array.isArray(t.topPids) ? t.topPids.length : 0;
    if (gpuPids > 0)
        parts.push(l10n('workbench.ui.count-gpu-pids', '{count, plural, one {# GPU PID} other {# GPU PIDs}}', { count: gpuPids }));
    else if (topPids > 0)
        parts.push(l10n('workbench.ui.count-pids', '{count, plural, one {# PID} other {# PIDs}}', { count: topPids }));
    return parts.join(' · ');
}
function telemetryExtras(t) {
    if (!t || typeof t !== 'object')
        return null;
    const leases = Array.isArray(t.gpuLeases) ? t.gpuLeases : [];
    const stuck = Array.isArray(t.stuckGpuJobs) ? t.stuckGpuJobs : [];
    if (!leases.length && !stuck.length)
        return null;
    const nodes = [];
    if (leases.length)
        nodes.push(h('div', { class: 'devices-telemetry muted bignumber' }, leases.map(l => {
            const idx = Number.isFinite(l?.gpuIndex) ? `GPU ${l.gpuIndex}` : 'GPU ?';
            const who = l?.owner || 'unknown';
            const purpose = l?.purpose ? ` · ${l.purpose}` : '';
            // i18n-ignore: GPU index, owner and purpose data
            return h('div', { class: 'devices-gpu-lease' }, `${idx}: ${who}${purpose}`);
        })));
    if (stuck.length)
        nodes.push(h('div', { class: 'devices-gpu-alerts' }, stuck.map(s => {
            const idx = Number.isFinite(s?.gpuIndex) ? `GPU ${s.gpuIndex}` : 'GPU ?';
            const util = Number.isFinite(s?.utilPercent) ? `${Math.round(s.utilPercent)}% util` : 'idle';
            const who = s?.owner ? ` · ${s.owner}` : (Number.isFinite(s?.pid) ? ` · PID ${s.pid}` : '');
            const title = s?.reason === 'zero_util_stuck_lease'
                ? l10n('workbench.ui.gpu-lease-held-by-owner-at-util', 'GPU lease held by {owner} at {util}', { owner: s.owner ?? l10n('workbench.ui.unknown', 'Unknown'), util })
                : l10n('workbench.ui.unleased-process-holding-vram-at-util', 'Unleased process holding VRAM at {util}', { util });
            return h('span', { class: 'badge warn devices-gpu-stuck', title }, l10n('workbench.ui.idx-util-stuck-who', '{idx} · {util} stuck{who}', { idx, util, who }));
        })));
    return nodes;
}
let hostWorkloads = null, hostWorkloadsAt = 0, hostWorkloadsInflight = null;
function ensureHostWorkloads() {
    const token = ctx?.token?.();
    if (!token || hostWorkloadsInflight || (hostWorkloadsAt && Date.now() - hostWorkloadsAt < TELEMETRY_FRESH_MS))
        return;
    const had = Boolean(hostWorkloads?.length);
    hostWorkloadsInflight = fetch('/host/workloads', { headers: { 'x-commandagi-window': token } })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
        if (d && Array.isArray(d.workloads))
            hostWorkloads = d.workloads;
    }, () => { /* unavailable: hosts card stays without workloads */ })
        .finally(() => {
        hostWorkloadsAt = Date.now();
        hostWorkloadsInflight = null;
        if ((had || hostWorkloads?.length) && ctx?.current?.()?.kind === 'devices')
            ctx.render();
    });
}
function workloadsStrip(list) {
    if (!Array.isArray(list) || !list.length)
        return null;
    return h('div', { class: 'devices-telemetry-wrap' },
        h('div', { class: 'devices-telemetry muted' }, l10n('workbench.ui.inference-workloads', 'Inference workloads')),
        list.map(w => {
            const cap = w?.capacityClass === 'perishable' ? 'perishable' : 'marginal';
            const label = [w?.id, w?.backend, w?.model].filter(Boolean).join(' · ');
            const title = [w?.baseUrl || w?.endpoint, w?.engine, w?.gpuCount > 0 ? `${w.gpuCount} GPU` : ''].filter(Boolean).join(' · ');
            return h('div', { class: 'devices-telemetry devices-gpu-lease muted bignumber', ...(title ? { title } : {}) },
                `${label} `,
                h('span', { class: cap === 'perishable' ? 'badge ok' : 'badge neutral' }, cap));
        }));
}
let hostWorkloadRuntimes = null, hostWorkloadRuntimesAt = 0, hostWorkloadRuntimesInflight = null;
function ensureHostWorkloadRuntimes() {
    const token = ctx?.token?.();
    if (!token || hostWorkloadRuntimesInflight || (hostWorkloadRuntimesAt && Date.now() - hostWorkloadRuntimesAt < TELEMETRY_FRESH_MS))
        return;
    const had = Boolean(hostWorkloadRuntimes?.length);
    hostWorkloadRuntimesInflight = fetch('/host/workloads/runtimes', { headers: { 'x-commandagi-window': token } })
        .then(r => r.ok ? r.json() : null)
        .then(d => {
        if (d && Array.isArray(d.runtimes))
            hostWorkloadRuntimes = d.runtimes;
    }, () => { /* unavailable: hosts card stays without runtime capabilities */ })
        .finally(() => {
        hostWorkloadRuntimesAt = Date.now();
        hostWorkloadRuntimesInflight = null;
        if ((had || hostWorkloadRuntimes?.length) && ctx?.current?.()?.kind === 'devices')
            ctx.render();
    });
}
function runtimesStrip(runtimes) {
    if (!Array.isArray(runtimes))
        return null;
    const entries = runtimes.filter(r => r && typeof r.runtime === 'string' && r.runtime.trim());
    if (!entries.length)
        return null;
    const stateLabel = state => state === 'ready'
        ? l10n('workbench.ui.runtime-ready', 'Ready')
        : state === 'installable'
            ? l10n('workbench.ui.runtime-installable', 'Installable')
            : l10n('workbench.ui.runtime-unsupported', 'Unsupported');
    const stateClass = state => state === 'ready' ? 'ok' : state === 'installable' ? 'warn' : 'neutral';
    return h('div', { class: 'devices-telemetry-wrap devices-runtimes' },
        h('div', { class: 'devices-telemetry muted' }, l10n('workbench.ui.inference-runtimes', 'Inference runtimes')),
        h('div', { class: 'devices-gpu-alerts' }, entries.map(r => {
            const name = r.runtime.trim();
            const title = [r.binary, r.reason].filter(Boolean).join(' · ');
            return h('span', { class: `badge ${stateClass(r.state)}`, ...(title ? { title } : {}), 'data-runtime': name, 'data-runtime-state': r.state || 'unsupported' },
                l10n('workbench.ui.runtime-badge', '{runtime} · {state}', { runtime: name, state: stateLabel(r.state) }));
        })));
}
function hostsCard() {
    const state = networkState(), card = h('section', { class: 'card devices-hosts' }, h('h3', {}, l10n('workbench.ui.hosts', 'Hosts')));
    if (!ctx.token()) {
        card.append(h('p', { class: 'muted' }, l10n('workbench.ui.no-local-host-this-page-is', 'No local host: this page is the only host it knows.')));
        return card;
    }
    if (!state) {
        void refreshNetwork();
        card.append(h('p', { class: 'muted' }, l10n('workbench.ui.asking-the-local-host', 'Asking the local host…')));
        return card;
    }
    ensureHostTelemetry();
    ensureHostWorkloads();
    ensureHostWorkloadRuntimes();
    const relay = state.self.relay ?? { on: false, state: 'off' }, rent = rentWords(state.self.platform?.rental);
    const telLine = t => {
        const s = formatHostTelemetry(t);
        const extras = telemetryExtras(t);
        if (!s && !extras)
            return null;
        if (!extras)
            return h('div', { class: 'devices-telemetry muted bignumber' }, s);
        return h('div', { class: 'devices-telemetry-wrap' }, s ? h('div', { class: 'devices-telemetry muted bignumber' }, s) : null, ...extras);
    };
    const peerState = p => { const a = peerAnswer(p.id); return a?.at ? `answered ${a.at.slice(11, 19)} UTC` : a?.error ? a.error : !p.credential ? l10n('workbench.ui.paired-not-yet-presented', 'Paired · not yet presented') : p.route === null ? l10n('workbench.ui.not-on-the-relay', 'Not on the relay') : l10n('workbench.ui.paired-state-unknown', 'Paired · state unknown'); };
    const rows = [h('tr', {}, h('td', {}, h('span', { class: 'dot online' }), state.self.name), h('td', { class: 'muted' }, state.self.id), h('td', {}, l10n('workbench.ui.this-host', 'This host')), h('td', { class: 'muted' }, relay.state === 'live' ? l10n('workbench.ui.on-the-relay-since-since', 'On the relay since {since}', { since: since(relay.since) }) : relay.on ? l10n('workbench.ui.relay-state-reason', 'Relay: {state}{reason, select, none {} other { · {reason}}}', { state: relay.state, reason: relay.reason || 'none' }) : l10n('workbench.ui.not-on-the-relay', 'Not on the relay'), telLine(state.self.telemetry ?? hostTelemetry), rent ? h('div', { class: 'devices-rent' }, rent) : null), h('td', {}))];
    for (const p of state.peers ?? [])
        rows.push(h('tr', {}, h('td', {}, h('span', { class: 'dot' + (peerAnswer(p.id)?.at ? ' online' : '') }), p.name), h('td', { class: 'muted' }, p.id), h('td', {}, l10n('workbench.ui.paired', 'Paired')), h('td', { class: 'muted' }, peerState(p), telLine(p.telemetry)), h('td', {}, button(l10n('workbench.ui.reach', 'Reach'), ctx.act(async () => { await reachPeer(p.id); forgetPeerSessions(p.id); ctx.toast(l10n('workbench.ui.name-answered-through-the-relay', '{name} answered through the relay', { name: p.name })); ctx.render(); }), { class: 'quiet', title: l10n('workbench.ui.ask-it-for-its-worlds-units', 'Ask it for its worlds, units and channels through the relay') }), button(l10n('workbench.ui.forget', 'Forget'), ctx.act(async () => { const r = await networkAction('forget', { id: p.id }); ctx.toast(r.told ? l10n('workbench.ui.name-forgotten-here-and-told-it', '{name} forgotten here, and told: it forgot this host too', { name: p.name }) : l10n('workbench.ui.name-forgotten-here-it-could-not', '{name} forgotten here (it could not be told through the relay: it forgets this host when its person forgets it)', { name: p.name })); ctx.render(); }), { class: 'quiet', title: l10n('workbench.ui.forget-this-host-it-is-told', 'Forget this host; it is told through the relay so it forgets this one too') }), peerAnswer(p.id)?.at && ctx.openPeerFiles ? button(l10n('workbench.ui.files', 'Files'), () => ctx.openPeerFiles(p.id), { class: 'quiet', title: l10n('workbench.ui.its-project-s-files-read-through', 'Its project\'s files, read through the relay (each opens in its editor; a save goes to that host under a grant there)') }) : null)));
    const account = state.account ?? { state: l10n('workbench.ui.not-asked', 'Not asked'), hosts: [] }, paired = new Set([state.self.id, ...(state.peers ?? []).map(p => p.id)]);
    for (const m of (account.hosts ?? []).filter(m => !m.hostId || !paired.has(m.hostId)))
        rows.push(h('tr', {}, h('td', {}, h('span', { class: 'dot' + (m.link === 'live' ? ' online' : '') }), m.name), h('td', { class: 'muted' }, m.hostId ?? m.id), h('td', {}, l10n('workbench.ui.account-kind', 'Account · {kind}', { kind: m.kind })), h('td', { class: 'muted' }, l10n('workbench.ui.link-last-seen-platform', '{link} · last seen {seen}{platform, select, none {} other { · {platform}}}', { link: m.link === 'live' ? l10n('workbench.ui.live', 'Live') : m.link === 'offline' ? l10n('workbench.ui.offline', 'Offline') : m.link === 'never-connected' ? l10n('workbench.ui.never-connected', 'Never connected') : l10n('workbench.ui.state-unknown', 'State unknown'), seen: since(m.lastSeenAt), platform: m.platform || 'none' }), telLine(m.telemetry)), h('td', {}, m.hostId ? h('span', { class: 'muted', title: l10n('workbench.ui.a-commandagi-host-pair-it-a', 'A commandagi host: pair it (a link from it) to reach it') }, l10n('workbench.ui.pair-to-reach', 'Pair to reach')) : null)));
    const workloads = workloadsStrip(hostWorkloads);
    const runtimes = runtimesStrip(hostWorkloadRuntimes);
    card.append(h('table', {}, h('tbody', {}, rows)),
        ...(workloads ? [workloads] : []),
        ...(runtimes ? [runtimes] : []),
        h('div', { class: 'toolbar' }, h('label', { title: l10n('workbench.ui.the-machines-your-account-lists-read', 'The machines your account lists (read with the account key this host holds)') }, checkbox({ checked: accountListing(), onChange: e => setAccountListing(e.target.checked) }), l10n('workbench.ui.list-my-account-s-hosts', ' list my account\'s hosts')), button(relay.on ? l10n('workbench.ui.turn-off', 'Turn off') : l10n('workbench.ui.make-this-host-reachable', 'Make this host reachable'), ctx.act(async () => { await networkAction('relay', { on: !relay.on }); ctx.render(); }), { class: 'quiet', title: l10n('workbench.ui.a-paired-host-may-list-this-folder', 'A paired host may list this folder, read its files and see its units and channels; opening a channel here also needs a standing grant on this host naming that host\'s person (commandagi grant add --principal person:<name>@<their host id> …). It uses the account key this host holds, and dials out only.') }), button(l10n('workbench.ui.offer-this-host', 'Offer this host'), () => void offerHost(), { class: 'quiet', title: l10n('workbench.ui.pair-offer-hint', 'Make a link that the other host opens') }), button(l10n('workbench.ui.accept-a-link-from-another-host-ask', 'Accept a link from another host…'), e => openPairing('', e.currentTarget), { class: 'quiet', title: l10n('workbench.ui.pair-accept-hint', 'Paste the link that the other host made'), 'data-operation-open': 'acceptPairing' }),
        // The other half of "available to rent": the machines you can borrow are the marketplace's own directory (one
        // surface, owner decision 2026-09-18), so this opens it rather than drawing a second grid of the same offers here.
        ctx.openApp ? button(l10n('workbench.ui.machines-to-rent', 'Machines to rent…'), () => ctx.openApp('marketplace'), { class: 'quiet', title: l10n('workbench.ui.the-marketplace-lists-the-machines', 'The marketplace lists the machines offered for rent, with their prices') }) : null),
        ...(accountListing() && account.state !== 'listed' && account.state !== 'not asked' ? [notice(l10n('workbench.ui.account-value', 'Account: {value}', { value: account.reason ?? account.state }), 'muted')] : []));
    return card;
}
/** The work band: the runs that the shown units produced, newest first. A run opens as its run.json. */
function workBand(keys, { title = l10n('workbench.ui.work', 'Work'), limit = 40 } = {}) {
    const card = h('section', { class: 'card devices-work' }, h('h3', {}, title));
    if (!runRoots().length)
        return null;
    const idx = runIndex();
    if (idx.error)
        return card.append(notice(l10n('workbench.ui.runs-could-not-be-read-error', 'Runs could not be read: {error}', { error: idx.error }), 'error')), card;
    if (!idx.value)
        return null;
    const byRun = new Map();
    for (const key of keys)
        for (const { run, channels } of idx.value.get(key) ?? []) {
            const e = byRun.get(run.id) ?? { run, units: [] };
            e.units.push(`${parseUnitKey(key).uid} (${channels.join(', ')})`);
            byRun.set(run.id, e);
        }
    const list = [...byRun.values()].sort((a, b) => Date.parse(b.run.started) - Date.parse(a.run.started));
    if (!list.length)
        return null;
    card.append(h('table', { class: 'devices-runs' }, h('thead', {}, h('tr', {}, [l10n('workbench.ui.run', 'Run'), l10n('workbench.ui.world', 'World'), l10n('workbench.ui.units', 'Units'), ''].map(s => h('th', {}, s)))),
        h('tbody', {}, list.slice(0, limit).map(({ run, units }) => h('tr', {}, h('td', {}, runLabel(run, { live: !!openRunById(run.id) })), h('td', { title: run.ofAddress ?? run.of ?? '' }, ctx.worldSet().worlds.find(w => w.id === run.ofAddress)?.name ?? run.of ?? ''), h('td', { class: 'muted' }, units.join(' · ')), h('td', {}, button(l10n('workbench.ui.open', 'Open'), () => ctx.openFile(address(run.root.id, `runs/${run.id}/run.json`)), { class: 'quiet', title: address(run.root.id, `runs/${run.id}`) })))))));
    if (list.length > limit)
        card.append(h('p', { class: 'muted' }, l10n('workbench.ui.value-older-run-s-are-in', '{value} older run(s) are in runs/.', { value: list.length - limit })));
    return card;
}
const dir = { in: '→', out: '←', duplex: '⇄' };
/** The channels of a row: a unit of this page's worlds (its definition's), or of a paired host (as it reported them). */
function channelsOf(r, units) {
    if (r.hostKind === 'peer')
        return peerAnswer(r.host)?.tree?.worlds?.find(w => w.id === r.world)?.units?.find(u => u.uid === r.uid)?.channels ?? [];
    return units.get(r.key)?.channels ?? [];
}
/**
 * The selected unit (the right region): its name and state, where it is, its channels (each opens in a devices pane of
 * its own; one a driver here can open has its connect), its last runs and the grants that cover it.
 */
function details(r, units) {
    const d = units.get(r.key), world = r.world ? ctx.worldSet().worlds.find(w => w.id === r.world) : null, at = (label, value) => value ? [h('dt', {}, label), h('dd', {}, value)] : null;
    const channels = channelsOf(r, units);
    const liveOf = c => r.hostKind === 'peer' ? !!c.live : channelLive(r.world, r.uid, c.id);
    const canOf = c => d && world && r.hostKind === 'local' ? realitiesOf(world).map(x => bindingFor(c, x, d)).find(x => x.adapter) ?? null : null;
    // Connecting is what a person comes here to do, so it leads the dock as one plain button (a sign-in's weight), not a
    // quiet word at the end of a channel row.
    // A computer offers its sessions under one connect (a terminal, its desktop, a browser, a kernel: sessionOffers);
    // a machine's other channels connect one by one.
    const offers = d && world && r.hostKind === 'local' ? sessionOffers(channels).filter(o => o.kind.id === 'terminal' ? realWorld(world) : !liveOf(o.channel) && canOf(o.channel)?.adapter) : [];
    const offered = new Set(offers.map(o => o.channel.id));
    const connectable = channels.filter(c => !offered.has(c.id) && !liveOf(c) && canOf(c)?.adapter);
    const sessionsButton = offers.length ? button([icon('link', 16), l10n('workbench.ui.connect-2', 'Connect')], e => { e.stopPropagation(); sessionMenu(e.currentTarget, r, offers); }, { class: 'primary devices-connect-cta', 'data-connect-sessions': '', title: l10n('workbench.ui.connect-sessions-title', 'Open a session on this computer: a terminal, its desktop, a browser') }) : null;
    const connectButtons = [sessionsButton].filter(Boolean).concat(connectable.map(c => button([icon('link', 16), connectable.length > 1 ? l10n('workbench.ui.connect-channel', 'Connect {channel}', { channel: c.id }) : l10n('workbench.ui.connect-2', 'Connect')], e => { e.stopPropagation(); connectPanel({ kind: kindOf(c.transport).id, channel: `${r.key}/${c.id}`, anchor: e.currentTarget }); }, { class: 'primary devices-connect-cta', title: canOf(c).reason })));
    const row = c => {
        const live = liveOf(c);
        // The checklist a driver's family names, walked here: the only way a page driver (Web Bluetooth, a camera, a
        // microphone) earns a level, and the same steps the bench runner walks over a serial port.
        const commission = !live && d && c && world && commissionableHere(d, c) ? button(l10n('workbench.ui.commission', 'Commission…'), e => { e.stopPropagation(); void commissionChannel(d, c, world).catch(err => ctx.toast(err, true)); }, { class: 'quiet', title: l10n('workbench.ui.walk-its-commissioning-checklist', 'Walk its commissioning checklist at the machine: every step is recorded in a run of this world, and the report is written beside it') }) : null;
        const stateLine = live && r.hostKind === 'local' ? channelStateLine(r.world, r.uid, c.id) : null;
        return h('li', { role: 'button', tabindex: 0, title: channelAddress(networkState()?.self?.id, r.world, r.uid, c.id), onClick: () => ctx.openChannel?.(r.key, c.id), onKeydown: e => { if (e.key === 'Enter')
                ctx.openChannel?.(r.key, c.id); } },
            h('span', { class: 'dot' + (live ? ' online' : '') }), h('span', { class: 'devices-channel-id' }, c.id), h('span', { class: 'devices-channel-format' }, c.format), ...(commission ? [commission] : []), h('span', { class: 'devices-channel-dir', title: c.dir }, dir[c.dir] ?? c.dir),
            stateLine ? h('small', { class: 'muted devices-channel-state' }, stateLine) : null);
    };
    return h('div', { class: 'details devices-details' },
        h('header', {}, h('h3', {}, r.name), h('span', { class: 'badge ' + (r.live ? 'ok' : 'neutral') }, tileState(r))),
        connectButtons.length ? h('div', { class: 'devices-connect-ctas' }, connectButtons) : null,
        // A guided calibration of the unit's connected servo bus (calibrate-modal.js), when this page holds it.
        ...(r.hostKind === 'local' ? [ctx.calibrate?.(r.key)].filter(Boolean).map(open => h('div', { class: 'devices-details-actions' }, button(icon('crosshair'), open, { class: 'icon-act', title: l10n('workbench.ui.unit-calibrate-title', 'Measure each joint end to end with torque off, and write the unit\'s calibration'), 'aria-label': l10n('workbench.ui.unit-calibrate', 'Calibrate'), 'data-unit-calibrate': '' }))) : []),
        h('dl', { class: 'props' }, at(l10n('workbench.ui.device', 'Device'), r.device ? defName(r.device) : null), at(l10n('workbench.ui.world', 'World'), r.world ? `${r.worldName} · ${r.worldKind === 'physical' ? l10n('workbench.ui.physical', 'Physical') : l10n('workbench.ui.design', 'Design')}` : null), at('host', r.hostName)),
        channels.length ? h('section', {}, h('h4', { class: 'panel-head' }, l10n('workbench.ui.channels', 'Channels'), h('span', { class: 'muted' }, String(channels.length))), h('ul', { class: 'devices-channels' }, channels.map(row)))
            : r.hostKind === 'peer' && r.reachable ? h('div', {}, button(l10n('workbench.ui.reach', 'Reach'), ctx.act(async () => { await reachPeer(r.host); forgetPeerSessions(r.host); ctx.render(); }), { class: 'quiet', title: l10n('workbench.ui.reach-the-host-again-to-list', 'Reach the host again to list this unit\'s channels.') }))
                : r.note ? h('p', { class: 'muted' }, r.note) : null,
        // Sim control or digital twin on a physical unit with a servo bus (follow-ui.js; docs/follow.md § UI).
        r.hostKind === 'local' && r.world ? ctx.follow?.(r.world, r.uid, channels) ?? null : null,
        r.hostKind === 'local' && r.world ? runsSection(r) : null,
        r.world ? grantsSection(r) : null,
        r.world && r.hostKind === 'local' ? h('div', { class: 'devices-details-actions' }, button(icon('globe'), () => ctx.showUnit?.(r.key), { class: 'icon-act', title: l10n('workbench.ui.show-in-its-world', 'Show in its world'), 'aria-label': l10n('workbench.ui.show-in-its-world', 'Show in its world') }), openRun(r.world) ? button(icon('stop-square'), ctx.act(async () => { await closeRun(r.world); ctx.render(); }), { class: 'icon-act', title: l10n('workbench.ui.unbind-every-channel-of-this-world', 'Unbind every channel of this world, then end the run (run.json ended)'), 'aria-label': l10n('workbench.ui.close-run', 'Close run'), disabled: anyBusy() }) : null) : null);
}
/**
 * The selected unit's details where its world shows it (the world view's right dock): the same channels, runs and
 * grants as here, so a unit opened from its tile keeps them one glance away. Null when no row is this unit.
 */
export function unitDetails(key) {
    const rows = deviceRows(currentTree()), r = rows.find(x => x.key === key);
    return r ? details(r, new Map(deviceUnits(ctx.worldSet(), ctx.defs()).map(d => [d.key, d]))) : null;
}
/**
 * Whether a standing grant covers a unit of a physical world on this host, in words (the in-scene card says it):
 * { covered: true | false | null (not known here), words }. A grant is made only in settings → grants.
 */
export function unitGrant(worldId, uid, onRead) {
    const read = readGrants(onRead);
    if (read.error)
        return { covered: null, words: read.error };
    if (!read.list)
        return { covered: null, reading: true, words: l10n('workbench.ui.reading-grants', 'Reading grants…') };
    const list = grantsOnUnit(read.list, worldId, uid).filter(g => !g.revoked && !(g.expires && Date.parse(g.expires) < Date.now()));
    return list.length ? { covered: true, words: l10n('workbench.ui.unit-granted', 'A standing grant covers it: {who}', { who: [...new Set(list.map(g => g.principal))].join(', ') }) } : { covered: false, words: l10n('workbench.ui.unit-no-grant', 'No standing grant covers it: an agent may only stop it. A grant is your own act.') };
}
/** The unit's last runs (the work band's, for this unit), newest first; each opens as its run.json. */
function runsSection(r) {
    const idx = runRoots().length ? runIndex() : null, list = (idx?.value?.get(r.key) ?? []).slice().sort((a, b) => Date.parse(b.run.started) - Date.parse(a.run.started));
    if (!list.length)
        return null;
    return h('section', {}, h('h4', { class: 'panel-head' }, l10n('workbench.ui.runs', 'Runs'), h('span', { class: 'muted' }, String(list.length))),
        h('ul', { class: 'devices-list' }, list.slice(0, 5).map(({ run, channels }) => h('li', {}, button([runLabel(run, { live: !!openRunById(run.id) }), h('span', { class: 'muted' }, channels.join(', '))], () => ctx.openFile(address(run.root.id, `runs/${run.id}/run.json`)), { class: 'quiet', title: address(run.root.id, `runs/${run.id}`) })))));
}
/** One channel of the selected unit, in its right-dock tab: now, drive, log (devices.js renderChannelTab). */
function channelView(el, r, units, chan) {
    const body = h('div', { class: 'stack devices devices-channel', 'data-channel-tab': chan.id });
    el.append(body);
    if (!r)
        return void body.append(notice(l10n('workbench.ui.this-unit-is-not-in-a', 'This unit is not in a world this page can read.'), 'muted'));
    if (r.hostKind === 'peer')
        return remoteChannel(body, r, chan.id);
    const d = units.get(r.key), world = r.world ? ctx.worldSet().worlds.find(w => w.id === r.world) : null, c = d?.channels.find(x => x.id === chan.id);
    if (!d || !world || !c)
        return void body.append(notice(r.note ?? l10n('workbench.ui.its-channels-open-on-its-host', 'Its channels open on its host; this page does not reach it.'), 'muted'));
    renderChannel(body, d, c, world, { connect: () => connectPanel({ kind: kindOf(c.transport).id, channel: `${r.key}/${c.id}`, anchor: body }) });
}
/**
 * A grant read never hangs a view: past this the read ends with words that say the grants are unavailable (a unit's
 * card measured 2026-10-31: the host answers in ~10 ms, so a slow read is a stalled host, not a big file).
 */
const GRANTS_TIMEOUT_MS = 4000;
const grantsFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(GRANTS_TIMEOUT_MS) });
const timedOut = e => e?.name === 'TimeoutError' || e?.name === 'AbortError';
/**
 * The standing grants of this host, read at most every 30 s while a unit's details or card show them (null: not read
 * yet). `onRead` is called once when a read in flight ends, so a view outside the devices app (the card) fills too.
 */
let grantsRead = null;
function readGrants(onRead) {
    const token = ctx.token?.();
    if (!token)
        return { error: l10n('workbench.ui.no-local-host-grants', 'No local host: grants on this computer\'s units are kept by its host.') };
    if (grantsRead && Date.now() - grantsRead.at < 30000) {
        if (onRead && !grantsRead.list && !grantsRead.error)
            grantsRead.waiting.add(onRead);
        return grantsRead;
    }
    const entry = grantsRead = { at: Date.now(), list: null, error: null, waiting: new Set(onRead ? [onRead] : []) };
    void grantsFetch('/devices/grants?all=1', { headers: { 'x-commandagi-window': token } }).then(async res => {
        if (!res.ok)
            throw Error(await res.text() || res.statusText);
        entry.list = (await res.json()).grants ?? [];
    }).catch(e => { entry.error = timedOut(e) ? l10n('workbench.ui.grants-unavailable', 'Grants unavailable: this computer\'s host did not answer') : e.message; }).finally(() => {
        // A card waiting on this read is told even when a later read replaced it: else its line says "reading" forever.
        if (grantsRead === entry && ctx.current()?.kind === 'devices')
            ctx.render();
        for (const f of entry.waiting)
            f();
        entry.waiting.clear();
    });
    return entry;
}
/**
 * The standing grants that cover this unit (docs/devices.md § standing grants): who may act on it without asking, with
 * which verbs, until when. Revoked and expired grants show too, marked as such. A person makes and revokes them in
 * settings → grants.
 */
function grantsSection(r) {
    const section = h('section', { class: 'devices-grants' }, h('h4', { class: 'panel-head' }, l10n('workbench.ui.grants', 'Grants')));
    if (r.hostKind !== 'local' || !r.world)
        section.append(h('p', { class: 'muted' }, l10n('workbench.ui.grants-on-its-host', 'Grants on this unit are kept by its host ({host}).', { host: r.hostName })));
    else {
        const read = readGrants();
        if (read.error)
            section.append(h('p', { class: 'muted' }, read.error));
        else if (!read.list)
            section.append(markLoading(null, { compact: true, ariaLabel: l10n('workbench.ui.reading-grants', 'Reading grants…') }));
        else {
            const list = grantsOnUnit(read.list, r.world, r.uid);
            section.append(list.length ? h('ul', { class: 'devices-list' }, list.map(g => h('li', { class: 'selectable' }, grantSummary(g))))
                : h('p', { class: 'muted' }, l10n('workbench.ui.no-grant-covers-this-unit', 'No standing grant covers this unit: only safing verbs (stop, pause, feed hold, torque off) act on it without one.')));
        }
    }
    const account = accountGrantsOn(r);
    if (account)
        section.append(account);
    section.append(h('div', { class: 'devices-details-actions' }, button(icon('key'), () => ctx.openGrants?.(), { class: 'icon-act', 'aria-label': l10n('workbench.ui.manage-grants', 'Manage grants…'), title: l10n('workbench.ui.settings-grants', 'Settings → grants: make or revoke one (your explicit act)') })));
    return section;
}
/** The account's standing grants (`GET /accounts/me/standing-grants`), read at most every 30 s (null: not read yet). */
let accountGrantsRead = null;
function readAccountGrants() {
    const token = ctx.token?.();
    if (accountGrantsRead && Date.now() - accountGrantsRead.at < 30000)
        return accountGrantsRead;
    const entry = accountGrantsRead = { at: Date.now(), list: null, error: null }, t = cloudTransport({ host: !!token, token: token ?? '' });
    // Signed out, there is no account to ask: no request, so no 401.
    if (!ctx.platformSignedIn?.()) {
        entry.error = '';
        return entry;
    }
    void grantsFetch(t.url('/accounts/me/standing-grants'), { cache: 'no-store', headers: t.headers() }).then(async res => {
        if (!res.ok)
            throw Error(res.status === 401 ? '' : await res.text() || res.statusText);
        entry.list = (await res.json()).grants ?? [];
    }).catch(e => { entry.error = timedOut(e) ? l10n('workbench.ui.account-grants-unavailable', 'Account grants unavailable: the platform did not answer') : e.message; }).finally(() => { if (accountGrantsRead === entry && ctx.current()?.kind === 'devices')
        ctx.render(); });
    return entry;
}
/**
 * The account's standing grants that cover this unit: the principal, the scope (world, units, channels), the verbs and
 * how long (grantSummary). Nothing when the account cannot be asked (signed out): the local grants above stand alone.
 */
function accountGrantsOn(r) {
    if (!r.world)
        return null;
    const read = readAccountGrants();
    if (read.error !== null)
        return read.error ? h('p', { class: 'muted' }, l10n('workbench.ui.account-grants-unread', 'Your account\'s grants were not read: {why}', { why: read.error })) : null;
    if (!read.list)
        return markLoading(null, { compact: true, ariaLabel: l10n('workbench.ui.reading-account-grants', 'Reading your account\'s grants…') });
    const list = grantsOnUnit(read.list, r.world, r.uid);
    return h('div', {}, h('small', { class: 'muted' }, l10n('workbench.ui.account-grants', 'Your account\'s standing grants')), list.length ? h('ul', { class: 'devices-list' }, list.map(g => h('li', { class: 'selectable' }, grantSummary(g))))
        : h('p', { class: 'muted' }, l10n('workbench.ui.no-account-grant-covers-this-unit', 'None of your account\'s standing grants covers this unit.')));
}
/** The channel sessions (not shells: those are terminal panes) that this page shows on paired hosts, by `<host>:<world>/<uid>/<channel>`. */
const remoteSessions = new Map();
const remoteLine = r => r.kind === 'command' ? `> ${r.verb ?? r.line ?? r.method ?? ''}${r.data !== undefined ? ' ' + JSON.stringify(r.data) : ''}${r.by ? `   (${r.by})` : ''}` : r.kind === 'state' ? `= ${r.status}` : r.kind === 'reply' ? (r.text !== undefined ? `< ${r.text}` : `< ${r.n ?? ''} bytes`) : `· ${r.text ?? r.kind}`;
/** The session key of a paired host's channel (`<host>:<world>/<uid>/<channel>`): its parts. */
function parseRemoteKey(key) {
    const cut = String(key ?? '').indexOf(':');
    if (cut < 1)
        return null;
    const parts = String(key).slice(cut + 1).split('/'), channel = parts.pop(), uid = parts.pop();
    if (!channel || !uid || !parts.length)
        return null;
    return { host: String(key).slice(0, cut), world: parts.join('/'), uid, channel };
}
/** The surfaces showing one session (a channel pane's card): each repaints when it changes. */
const sessionPainters = new WeakMap();
const repaint = s => { for (const fn of [...(sessionPainters.get(s) ?? [])])
    try {
        fn();
    }
    catch { /* a surface's own failure */ } };
/**
 * Follow a session as the other host pushes it (once per session): records after the last seq, a terminal's bytes from
 * the last offset, its status. Every surface showing it repaints. A follow that ends says so; the session itself stays
 * on that host.
 */
function followRemoteSession(s) {
    if (s.follow)
        return;
    s.follow = followPeer(s.host, { session: s.session, after: s.after }, {
        onData: d => {
            if (d.kind === 'records') {
                s.records.push(...d.records);
                s.after = s.records.at(-1)?.seq ?? s.after;
            }
            else if (d.kind === 'status')
                Object.assign(s, { status: d.status, armed: d.armed });
            repaint(s);
        },
        onEnd: ({ reason }) => { s.follow = null; s.status = reason === 'let go' ? s.status : `ended: ${reason}`; repaint(s); }
    }).then(f => { if (!remoteSessions.has(s.key))
        f.close(); return f; }, e => { s.follow = null; s.status = l10n('workbench.ui.not-answering-message', 'Not answering: {message}', { message: e.message }); repaint(s); return null; });
}
/**
 * The session a paired host still holds on this unit·channel (asked once per page), or null. Asked once whatever the
 * answer: a failed question is not asked again on every draw (a reach asks again, `forgetPeerSessions`).
 */
const peerSessions = new Map();
function peerSessionOn(key) {
    const at = parseRemoteKey(key);
    if (!at)
        return Promise.resolve(null);
    if (peerSessions.has(key))
        return Promise.resolve(peerSessions.get(key));
    return reachPeer(at.host).then(tree => {
        const found = tree?.sessions?.find(s => s.session && s.world === at.world && s.unit === at.uid && s.channel === at.channel) ?? null;
        peerSessions.set(key, found);
        return found;
    }, () => {
        peerSessions.set(key, null);
        return null;
    });
}
/** Ask a paired host again what sessions it holds (after a reach: it may hold one it did not a moment ago). */
function forgetPeerSessions(host) { for (const key of [...peerSessions.keys()])
    if (key.startsWith(`${host}:`))
        peerSessions.delete(key); }
/** Show a session that this page did not open (it holds it on the other host: another page there, or before a reload). */
function attachRemoteSession(key, found, format) {
    const at = parseRemoteKey(key), s = { ...found, key, host: at.host, channel: { id: at.channel, format }, records: [], after: 0 };
    remoteSessions.set(key, s);
    return s;
}
/** The live media of paired hosts' channels that this page shows, by `<host>:<stream dir>`: { view }. */
const remoteMedia = new Map();
/**
 * A paired host's channel: as that host reported it (reach). Each opens ON that host through the relay and
 * is recorded there, under that host's grants for this page's person as it names them (`person:you@<this host>`). A shell
 * is a terminal here (the host's output drawn as it comes, keystrokes sent as recorded input); any other channel takes
 * command records. A channel that the other host's page holds (serial, Bluetooth) opens through that page, as an agent
 * there would open it. The other host pushes each session's output as it happens (the relay's follow); this page never
 * asks for it again. A person can watch live a channel that records media there.
 */
function remoteChannel(body, r, id) {
    const tree = peerAnswer(r.host)?.tree, w = tree?.worlds?.find(x => x.id === r.world), u = w?.units?.find(x => x.uid === r.uid);
    body.append(notice(l10n('workbench.ui.hostname-holds-this-unit-what-you', '{hostName} holds this unit. What you do here happens there, is recorded in its project\'s run, and needs a standing grant made on {hostName} for you as it names you (your principal @ {value}). Nothing is retried.', { hostName: r.hostName, value: networkState()?.self?.id ?? 'this host' }), 'warn'));
    const c = u?.channels.find(x => x.id === id);
    if (!c) {
        body.append(notice(l10n('workbench.ui.reach-the-host-again-to-list', 'Reach the host again to list this unit\'s channels.'), 'muted'), h('div', { class: 'toolbar' }, button(l10n('workbench.ui.reach', 'Reach'), ctx.act(async () => { await reachPeer(r.host); forgetPeerSessions(r.host); ctx.render(); }), { class: 'primary' })));
        return;
    }
    const key = `${r.host}:${r.world}/${r.uid}/${c.id}`, s = remoteSessions.get(key), held = s ? null : peerSessions.get(key);
    const media = c.stream?.file && /^(video|audio)\./.test(c.stream.file) ? `${r.host}:${c.stream.dir}` : null;
    // A session the other host still holds on this channel (another page opened it, or this page was reloaded) is
    // attached from here: the host keeps the session and the terminal shows the screen it still keeps.
    if (!s && !peerSessions.has(key))
        void peerSessionOn(key).then(found => { if (found && !remoteSessions.has(key))
            ctx.render(); });
    // A call on a world says which reality it is (docs/devices.md: never inferred): that host's real hardware, or
    // its twin in that host's simulator. A design has one. The person picks here, as the connect panel does.
    const realities = realitiesOf(w);
    const reality = realities.length > 1 ? h('select', { 'aria-label': l10n('workbench.ui.reality', 'Reality') }, realities.map(x => h('option', { value: x }, realityName(x)))) : null;
    // A shell there is a terminal here: a session of that host's, in a terminal pane connected to it (terminals.js).
    const shell = c.format === 'shell';
    const open = async () => {
        if (shell)
            return openNewTerminal({ host: r.host, world: r.world, unit: r.uid, name: u.name ?? r.uid, channel: c.id });
        const opened = await callPeer(r.host, 'open', { world: r.world, reality: reality?.value ?? realities[0], unit: r.uid, channel: c.id });
        remoteSessions.set(key, { ...opened, key, host: r.host, channel: c, records: [], after: 0 });
        ctx.render();
    };
    const action = s ? button(l10n('workbench.ui.close', 'Close'), ctx.act(async () => { remoteSessions.delete(key); void s.follow?.then(f => f?.close()); await callPeer(r.host, 'close', { session: s.session }); ctx.render(); }), { title: l10n('workbench.ui.end-this-channel-session-on-that', 'End this channel session on that host') })
        : held ? button(l10n('workbench.ui.attach', 'Attach'), ctx.act(async () => { if (shell)
            return connectTerminal(held.session, r.host); attachRemoteSession(key, held, c.format); ctx.render(); }), { class: 'primary', title: l10n('workbench.ui.attach-to-the-session-this-channel-is', 'Attach to this channel\'s session, which {hostName} still holds (opened by another page, or before a reload)', { hostName: r.hostName }) })
        : media ? button(remoteMedia.has(media) ? l10n('workbench.ui.stop-watching', 'Stop watching') : l10n('workbench.ui.watch', 'Watch'), () => { const m = remoteMedia.get(media); if (m) {
            m.view.close();
            remoteMedia.delete(media);
        }
        else
            remoteMedia.set(media, { view: remoteMediaView({ host: r.host, path: `${c.stream.dir}/${c.stream.file}`, follow: followPeer, audio: c.medium === 'audio' }), label: l10n('workbench.ui.id-on-hostname', '{id} on {hostName}', { id: c.id, hostName: r.hostName }) }); ctx.render(); }, { class: 'primary', title: l10n('workbench.ui.dir-file-on-hostname-as-it', '{dir}/{file} on {hostName}, as it records', { dir: c.stream.dir, file: c.stream.file, hostName: r.hostName }) })
            : c.driver && c.runs === 'host' ? button(l10n('workbench.ui.open-on-hostname', 'Open on {hostName}', { hostName: r.hostName }), ctx.act(open), { class: 'primary', title: c.reason })
                : c.driver && c.runs === 'page' ? button(l10n('workbench.ui.open-through-hostname-s-page', 'Open through {hostName}\'s page', { hostName: r.hostName }), ctx.act(open), { class: 'primary', title: l10n('workbench.ui.value-hostname-s-workbench-page-must', '{value} — {hostName}\'s workbench page must hold the port (its person connected it there)', { value: c.reason ?? '', hostName: r.hostName }) })
                    : h('span', { class: 'muted' }, c.reason ?? l10n('workbench.ui.no-driver', 'No driver'));
    const opening = !s && !media && !!c.driver;
    body.append(h('div', { class: 'card devices-channel-head' }, h('div', { class: 'toolbar' }, h('strong', {}, c.id), h('span', { class: 'muted' }, `${dir[c.dir] ?? ''} ${c.dir} · ${c.medium} · ${c.format}`), h('span', { class: 'badge ' + (s || c.live ? 'ok' : 'neutral') }, s ? s.status ?? l10n('workbench.ui.open', 'Open') : c.live ? l10n('workbench.ui.live-there', 'Live there') : l10n('workbench.ui.not-connected', 'Not connected')), ...(opening && reality ? [reality] : []), action)));
    if (media && remoteMedia.has(media))
        body.append(h('div', { class: 'card' }, remoteMedia.get(media).view.el));
    if (s)
        body.append(remoteCard(s));
}
/** A paired host's channel session that this page shows (not a shell: that is a terminal pane). */
function remoteCard(s) {
    const log = h('pre', { class: 'source-code selectable', style: { maxHeight: '200px', overflow: 'auto' } });
    const badge = h('span', { class: 'badge ' + (s.armed ? 'warn' : 'neutral') }, s.armed ? l10n('workbench.ui.armed-there', 'ARMED there') : s.status ?? l10n('workbench.ui.open', 'Open'));
    const paint = () => { log.textContent = s.records.slice(-200).map(remoteLine).join('\n') || l10n('workbench.ui.nothing-said-yet', 'Nothing said yet'); log.scrollTop = log.scrollHeight; badge.textContent = s.armed ? l10n('workbench.ui.armed-there', 'ARMED there') : s.status ?? 'open'; badge.className = 'badge ' + (s.armed ? 'warn' : 'neutral'); };
    const send = async record => callPeer(s.host, 'send', { session: s.session, record });
    // What the host recorded, pushed as it happens (one follow per session).
    followRemoteSession(s);
    // This card repaints when the session changes; a re-render swaps the painter it registered (never grows a list).
    s.cardPainter ??= { paint };
    s.cardPainter.paint = paint;
    if (!s.cardUnpaint)
        s.cardUnpaint = (() => { const set = sessionPainters.get(s) ?? sessionPainters.set(s, new Set()).get(s); const fn = () => s.cardPainter.paint(); set.add(fn); return () => set.delete(fn); })();
    paint();
    const record = h('input', { type: 'text', placeholder: '{"verb":"…"}', spellcheck: false, 'aria-label': l10n('workbench.ui.id-command-json', '{id} command (JSON)', { id: s.channel.id }), style: { fontFamily: 'monospace', flex: '1' } });
    return h('div', { class: 'card' }, h('h3', {}, l10n('workbench.ui.id-on-host', '{id} on {host} ', { id: s.channel.id, host: s.host }), badge),
        h('div', { class: 'toolbar' },
            s.armed ? null : button(l10n('workbench.ui.verb-arm', 'Arm'), ctx.act(async () => { const a = await callPeer(s.host, 'arm', { session: s.session }); s.armed = !!a?.armed; repaint(s); ctx.render(); }), { class: 'primary', title: l10n('workbench.ui.arms-on-that-host-under-its', 'Arms on that host under its grant for you') }),
            button(l10n('workbench.ui.stop', 'Stop'), ctx.act(async () => { await callPeer(s.host, 'stop', { session: s.session }); s.armed = false; repaint(s); }), { title: l10n('workbench.ui.the-safing-action-on-that-host', 'The safing action, on that host (always allowed)') }),
            record, button(l10n('workbench.ui.send', 'Send'), ctx.act(async () => { await send(JSON.parse(record.value)); record.value = ''; repaint(s); }))),
        log, h('small', { class: 'muted selectable' }, s.stream ? `${s.host}: ${s.stream}` : ''));
}
/**
 * What there is to connect, by how it attaches (the connect pill's menu). Each picks the channels of your units that
 * travel that way; a channel of a transport not named here is a machine on the network.
 */
const KINDS = [
    { id: 'serial', icon: 'zap', label: () => l10n('workbench.ui.connect-kind-serial', 'USB or serial device'), transports: ['serial'] },
    { id: 'bluetooth', icon: 'network', label: () => l10n('workbench.ui.connect-kind-bluetooth', 'Bluetooth device'), transports: ['ble'] },
    { id: 'camera', icon: 'camera', label: () => l10n('workbench.ui.connect-kind-camera', 'Camera or microphone'), transports: ['usb-video', 'microphone', 'audio-out', 'audio-push'] },
    { id: 'computer', icon: 'monitor', label: () => l10n('workbench.ui.connect-kind-computer', 'This computer'), transports: ['computer', 'display-capture', 'process', 'cdp', 'host-fs'] },
    { id: 'phone', icon: 'cpu', label: () => l10n('workbench.ui.connect-kind-phone', 'Phone or tablet'), transports: ['adb', 'wda'] },
    { id: 'network', icon: 'globe', label: () => l10n('workbench.ui.connect-kind-network', 'Machine on the network'), transports: null }
];
const kindOf = transport => KINDS.find(k => k.transports?.includes(transport)) ?? KINDS.at(-1);
/** The words of each kind of session a computer offers (device-sessions.js SESSION_KINDS). */
const SESSION_WORDS = {
    terminal: () => l10n('workbench.ui.session-kind-terminal', 'Terminal'),
    desktop: () => l10n('workbench.ui.session-kind-desktop', 'Desktop'),
    browser: () => l10n('workbench.ui.session-kind-browser', 'Browser'),
    kernel: () => l10n('workbench.ui.session-kind-kernel', 'Python kernel')
};
/**
 * Connect on a computer: one row per session it offers. A terminal is a new session the host holds, in a pane of its
 * own; the desktop, a browser and a kernel connect their channel here (the connect panel).
 */
function sessionMenu(anchor, r, offers) {
    ctx.openMenu(anchor, offers.map(o => ({ label: SESSION_WORDS[o.kind.id](), detail: o.channel.id, glyph: icon(o.kind.icon, 16),
        run: () => o.kind.id === 'terminal'
            ? void openNewTerminal({ world: r.world, unit: r.uid, name: r.name, channel: o.channel.id }).catch(e => ctx.toast(e, true))
            : connectPanel({ kind: kindOf(o.channel.transport).id, channel: `${r.key}/${o.channel.id}`, anchor }) })), { align: 'end' });
}
/**
 * The connect pill's menu: one row per way a thing attaches, each opening the connect panel for that way; and the
 * two verbs of pairing another host (docs/operations-and-tools.md § steppers).
 */
export function connectMenu(anchor) {
    ctx.openMenu(anchor, [...KINDS.map(k => ({ label: k.label(), glyph: icon(k.icon, 16), run: () => connectPanel({ kind: k.id, anchor }) })), { sep: true },
        { head: l10n('workbench.ui.connect-kind-host', 'Another commandagi host') },
        { label: l10n('workbench.ui.offer-this-host', 'Offer this host'), glyph: icon('link', 16), run: () => void offerHost() },
        { label: l10n('workbench.ui.accept-a-link-from-another-host-ask', 'Accept a link from another host…'), glyph: icon('link', 16), run: () => openPairing('', anchor) }], { align: 'end', grow: anchor.classList.contains('fab') });
}
/**
 * The channels of your units that connect the way `k` names, once per reality they may connect in (a physical world's:
 * its real hardware and its simulation; the person picks one, there is no default), each with what can bind it here
 * and whether it is live. A value is `<reality> <unit key>/<channel>`.
 */
function connectCandidates(k) {
    const list = [], units = deviceUnits(ctx.worldSet(), ctx.defs());
    for (const r of deviceRows(currentTree()).filter(r => r.reachable && r.hostKind === 'local')) {
        const d = units.find(u => u.key === r.key), world = ctx.worldSet().worlds.find(w => w.id === r.world);
        for (const c of d && world ? d.channels : [])
            if (kindOf(c.transport) === k)
                for (const reality of realitiesOf(world))
                    list.push({ value: `${reality} ${r.key}/${c.id}`, channel: `${r.key}/${c.id}`, reality, r, d, c, world, can: bindingFor(c, reality, d), live: channelLive(r.world, r.uid, c.id) });
    }
    return list;
}
/**
 * Connect a channel: one operation in an op panel (network-operations.js `connectParams`). The channel is picked from
 * the channels of your units that travel this way and can connect here; the picked channel's driver gives the
 * settings fields under it (drivers.js `config`); the panel says what connecting means (a physical world reaches
 * hardware) and what cannot connect from here, with why. Apply is the explicit click: a browser asks for the port, the
 * camera or the screen at it. A channel chosen already (its own connect button) is picked when the panel opens.
 */
function connectPanel({ kind = null, channel = null, anchor = null } = {}) {
    const k = KINDS.find(x => x.id === kind), all = connectCandidates(k);
    const ready = all.filter(x => !x.live && x.can.adapter), rest = all.filter(x => x.live || !x.can.adapter);
    const env = probes(), here = env ? reachable(DRIVERS, env).filter(t => kindOf(t.transport) === k) : [];
    const { schema, labels, read } = connectParams(ready.map(x => ({ value: x.value, driver: x.can.driver })));
    const of = value => ready.find(x => x.value === value);
    const pick = {
        channel: { options: () => ready.map(x => ({ value: x.value, label: `${x.r.name} · ${x.c.id} · ${x.r.worldName} · ${x.c.format} · ${realityName(x.reality)}` })) },
        // A field whose driver lists its choices (a browser's tabs): asked of the local host with the settings typed so far.
        choices: { choose: (multiple, value, { values, anchor: button, field }) => new Promise((resolve, reject) => {
                const x = of(values.channel), key = field.slice(field.indexOf('.') + 1);
                fetch('/devices/choices', { method: 'POST', headers: { 'content-type': 'application/json', 'x-commandagi-window': ctx.token?.() ?? '' }, body: JSON.stringify({ driver: x.can.driver.id, key, config: read(values).config }) })
                    .then(async r => { if (!r.ok)
                    throw Error(await r.text()); return r.json(); })
                    .then(options => { if (!options.length) {
                    ctx.toast(l10n('workbench.ui.nothing-to-choose-from', 'Nothing to choose from'));
                    return resolve(undefined);
                } ctx.openMenu(button, options.map(o => ({ label: o.label, glyph: '', run: () => resolve(o.value) }))); })
                    .catch(e => { ctx.toast(e, true); reject(e); });
            }) },
    };
    const aside = params => {
        const x = of(params.channel), driver = x?.can.driver;
        return h('div', { class: 'devices-connect-notes' },
            here.length ? h('ul', { class: 'devices-flow-reach' }, here.map(t => h('li', { class: t.available ? '' : 'muted' }, h('span', { class: 'dot' + (t.available ? ' online' : '') }), t.why))) : null,
            !all.length ? h('p', { class: 'cagi-op-note' }, l10n('workbench.ui.connect-none-of-kind', 'None of your units has a channel that connects this way. A unit is a device placed in a world: place one, then connect it here.')) : !ready.length ? h('p', { class: 'cagi-op-note' }, l10n('workbench.ui.connect-none-ready', 'None of these can connect from here now.')) : null,
            !all.length ? button(l10n('workbench.ui.open-a-world', 'Open a world'), () => ctx.openWorld(ctx.worldSet().worlds[0]?.id)) : null,
            x ? notice(x.reality === 'physical' ? l10n('workbench.ui.real-hardware-commands-move-it', 'Real hardware: what you send moves it.') : x.d.physical ? l10n('workbench.ui.simulated-run-of-a-physical-world', 'A simulated run of a physical world: this channel runs in the simulator only. Nothing reaches hardware, and simulated results never count as physical evidence.') : l10n('workbench.ui.design-channels-run-in-the-simulator', 'Design: channels run in the simulator only. Nothing here reaches hardware, and simulated results never count as physical evidence.'), x.reality === 'physical' ? 'warn' : 'muted') : null,
            x ? h('p', { class: 'cagi-op-note' }, [driver?.label, x.can.reason].filter(Boolean).join(' · ')) : null,
            driver?.config?.length ? h('p', { class: 'cagi-op-note' }, l10n('workbench.ui.these-settings-go-to-the-local', 'These settings go to the local commandagi host for this connection only; they are not saved.')) : null,
            rest.length ? h('details', { class: 'devices-flow-rest' }, h('summary', {}, l10n('workbench.ui.connect-not-here', '{count, plural, one {# more that cannot connect here} other {# more that cannot connect here}}', { count: rest.length })),
                h('ul', { class: 'devices-flow-reach' }, rest.map(x => h('li', { class: 'muted' }, h('span', { class: 'dot' + (x.live ? ' online' : '') }), `${x.r.name} · ${x.c.id} · ${realityName(x.reality)}: ${x.live ? l10n('workbench.ui.live', 'Live') : x.can.reason}`)))) : null);
    };
    openParams(paneOf(anchor ?? document.querySelector('.detail.focused')), {
        id: `workbench.devices.connect.${k.id}`, title: l10n('workbench.ui.connect-kind-title', 'Connect · {kind}', { kind: k.label() }),
        description: l10n('workbench.ui.connect-description', 'Connect one channel of one of your units through a driver on this computer. Everything it says and everything sent to it is recorded in its world\'s run.'),
        schema, labelOf: field => field === 'channel' ? l10n('workbench.ui.channel', 'Channel') : labels[field], valueLabel: (field, raw, v) => String(v),
        // A channel named (its own connect button) is picked only when it has one reality to connect in: a physical
        // world's channel waits for the person to pick real hardware or its simulation.
        initial: (named => named.length === 1 ? { channel: named[0].value } : ready.length === 1 ? { channel: ready[0].value } : {})(channel ? ready.filter(x => x.channel === channel) : []), pick, anchor, aside,
        async apply(params) {
            const { channel: value, config } = read(params), x = of(value);
            await connectChannel(x.d, x.c, x.world, x.reality, config);
            return x;
        },
        onDone(x) {
            ctx.toast(l10n('workbench.ui.connected-unit-channel-recorded', '{unit} · {channel} is connected. Everything it says and everything sent to it is recorded in its world\'s run.', { unit: x.r.name, channel: x.c.id }));
            ctx.render();
            // Its console: the channel in a devices pane of its own (the one it has, if open).
            ctx.openChannel?.(x.r.key, x.c.id);
        },
    }).catch(e => ctx.toast(e, true));
}
let lastOffer = null;
/**
 * Offer this host to another one: the local host makes a one-time link (10 minutes), shown with its QR code. It takes
 * no parameter, so it is a command with a result, not an operation.
 */
function offerHost() {
    if (!ctx.token())
        return void ctx.toast(l10n('workbench.ui.pairing-needs-the-local-host-the', 'Pairing needs the local host: the desktop app, or `commandagi daemon` (or `pnpm workbench:dev`) on this computer.'), true);
    void ensureEditorStyles();
    const dlg = h('dialog', { class: 'ed-dialog devices-offer', 'aria-label': l10n('workbench.ui.offer-this-host', 'Offer this host') });
    const done = () => { if (dlg.open) {
        dlg.close();
        dlg.remove();
    } };
    const actions = (...list) => h('div', { class: 'ed-dialog-actions' }, list.filter(Boolean));
    const draw = () => {
        dlg.replaceChildren(h('div', { class: 'ed-dialog-title' }, l10n('workbench.ui.offer-this-host', 'Offer this host')));
        if (!lastOffer || Date.parse(lastOffer.expires) <= Date.now()) {
            const error = h('p', { class: 'ed-dialog-error', role: 'alert' });
            dlg.append(h('p', { class: 'muted' }, l10n('workbench.ui.checking', 'Checking…')), error, actions(button(l10n('workbench.ui.close', 'Close'), done)));
            networkAction('offer').then(o => { lastOffer = o; if (dlg.open)
                draw(); }, e => { error.textContent = e.message; });
            return;
        }
        const svg = qrSvg(qrMatrix(lastOffer.link), { scale: 4 });
        const input = h('input', { value: lastOffer.link, readOnly: true, 'aria-label': l10n('workbench.ui.pairing-link', 'Pairing link'), style: { flex: '1', fontFamily: 'var(--font-mono)' }, onFocus: e => e.target.select() });
        dlg.append(h('p', {}, l10n('workbench.ui.open-this-link-on-the-other-host', 'Open this link on the other host (or scan it), then accept it in that host\'s devices · pair a host. It works once and expires at {slice} UTC.', { slice: lastOffer.expires.slice(11, 16) })),
            h('img', { class: 'devices-qr', src: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`, alt: l10n('workbench.ui.qr-code-of-the-pairing-link', 'QR code of the pairing link'), width: 200, height: 200 }),
            h('div', { class: 'toolbar' }, input, button(l10n('workbench.ui.copy', 'Copy'), ctx.act(async () => { await navigator.clipboard.writeText(lastOffer.link); ctx.toast(l10n('workbench.ui.pairing-link-copied', 'Pairing link copied')); }))),
            notice(l10n('workbench.ui.the-link-is-a-credential-it', 'The link is a credential: it pairs whoever opens it with this host. Send it only to your own machine.'), 'warn'),
            actions(button(l10n('workbench.ui.done', 'Done'), done, { class: 'primary' }), button(l10n('workbench.ui.make-a-new-link', 'Make a new link'), () => { lastOffer = null; draw(); })));
    };
    dlg.addEventListener('cancel', e => { e.preventDefault(); done(); });
    document.body.append(dlg);
    draw();
    dlg.showModal();
}
/**
 * Accept another host's pairing link (the palette, the connect menu, a pairing link opened here): the network's
 * `acceptPairing` operation in its op panel. Pairing moves authority, so it is a person's own act: the panel is the
 * only way in this page, and the operation's agent tool refuses an agent (network-operations.js).
 */
export function openPairing(link = '', anchor = null) {
    if (!ctx.token())
        return void ctx.toast(l10n('workbench.ui.pairing-needs-the-local-host-the', 'Pairing needs the local host: the desktop app, or `commandagi daemon` (or `pnpm workbench:dev`) on this computer.'), true);
    if (!networkState())
        void refreshNetwork();
    openOperation(paneOf(anchor ?? document.querySelector('.detail.focused')), acceptPairingOperation, { accept: given => networkAction('accept', { link: given }) }, {
        messages: NETWORK_MESSAGES, initial: link ? { link } : {}, anchor,
        aside: () => h('p', { class: 'cagi-op-note' }, l10n('workbench.ui.hosts-you-pair-form-your-network', 'Hosts you pair form your network; they reach each other through the relay')),
        onDone: peer => { ctx.toast(l10n('workbench.ui.paired-with-name', 'Paired with {name}', { name: peer.name })); ctx.render(); },
    }).catch(e => ctx.toast(e, true));
}
/** This host offered to another one (the palette's "devices: offer this host…"). */
export const offerThisHost = () => offerHost();
