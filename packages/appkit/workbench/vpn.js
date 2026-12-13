/**
 * settings → network: the VPN (docs/vpn.md). Which exit this computer's agent threads (or the whole computer) use,
 * the account's nodes and exits, and what each platform's path has been verified to. On a local host it reads the
 * host's /vpn; on the hosted site it reads the account through the platform door. The choices are settings
 * (vpn.exit, vpn.scope, vpn.failClosed, vpn.allowLan) at this computer's user level, never a folder's.
 */
import { h, button } from './dom.js';
import { l10n } from './i18n.js';
import { setting, updateSetting, personalLevel } from './prefs.js';
import { cloudTransport } from './grants.js';
import { attachTopUp } from './top-up.js';

const token = () => (typeof document !== 'undefined' ? document.querySelector('meta[name="commandagi-window"]')?.content : null) ?? '';

async function getJson(url, headers = {}) {
    const r = await fetch(url, { cache: 'no-store', headers });
    const b = await r.json().catch(() => ({}));
    // i18n-ignore: the host's own error, or the HTTP status when it said none
    if (!r.ok) throw attachTopUp(Object.assign(Error(b.error ?? `HTTP ${r.status}`), { status: r.status }), b);
    return b;
}

/** Bytes as a person reads them (1.2 GB). */
export function bytesText(n) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = Number(n) || 0, i = 0;
    while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
    return `${i ? v.toFixed(1) : v} ${units[i]}`;
}

/** One GB on CommandAGI's exit in micros, from its pass-through price (charged per MB used). */
const gbMicros = price => price?.usage?.find(u => u.unit === 'gb')?.micros ?? null;
const pricePerGb = price => {
    const m = gbMicros(price);
    return m === null ? '—' : `$${(m / 1e6).toFixed(4)}`;
};

const KIND = () => ({ host: l10n('workbench.ui.vpn-kind-host', 'Computer'), vm: l10n('workbench.ui.vpn-kind-vm', 'Cloud VM'), exit: l10n('workbench.ui.vpn-kind-exit', 'Exit'), thread: l10n('workbench.ui.vpn-kind-thread', 'Agent thread') });

export function vpnView(ctx, redraw, { section, row, tier, segmented, mono }) {
    const level = personalLevel();
    const write = (key, value) => updateSetting(level, key, value).then(redraw, e => ctx.toast(e, true));
    const exit = setting('vpn.exit') ?? 'auto', scope = setting('vpn.scope') ?? 'threads';
    const body = h('div', { class: 'st-rows', 'data-vpn': 'state' }, h('div', { class: 'st-wait' }, l10n('workbench.ui.asking-the-host', 'Asking the host…')));
    const exitSelect = h('select', { class: 'st-select', 'aria-label': l10n('workbench.ui.vpn-exit', 'Exit'), 'data-vpn': 'exit', onChange: () => write('vpn.exit', exitSelect.value) },
        h('option', { value: 'off' }, l10n('workbench.ui.vpn-exit-off', 'Off')),
        h('option', { value: 'auto' }, l10n('workbench.ui.vpn-exit-auto', 'Auto: your own exits first, then the nearest CommandAGI exit')));
    if (exit !== 'off' && exit !== 'auto') exitSelect.append(h('option', { value: exit }, exit));
    exitSelect.value = exit;

    const load = ctx.host ? getJson('/vpn', { 'x-commandagi-window': token() }) : (async () => {
        const t = cloudTransport({ host: false });
        const o = await getJson(t.url('/vpn/nodes'), t.headers());
        return { signedIn: true, nodes: o.nodes, exits: o.exits, grants: o.grants, threads: null, hostWide: null, verified: null };
    })();
    load.then(s => {
        for (const e of s.exits ?? []) if (![...exitSelect.options].some(o => o.value === e.name)) exitSelect.append(h('option', { value: e.name }, e.operator === 'commandagi' ? l10n('workbench.ui.vpn-exit-ours', '{name} · CommandAGI · {country}', { name: e.name, country: e.country ?? '?' }) : l10n('workbench.ui.vpn-exit-yours', '{name} · yours', { name: e.name })));
        exitSelect.value = exit;
        const parts = [];
        if (!s.signedIn) parts.push(row(l10n('workbench.ui.vpn-not-signed-in', 'Not signed in'), l10n('workbench.ui.vpn-the-coordinator-needs-your-account', 'The VPN\'s coordinator is your account on the platform: sign this host in, then your nodes and exits show here.'), h('span', { class: 'st-status-text' }, l10n('workbench.ui.not-signed-in', 'Not signed in'))));
        if (s.threads) parts.push(row(l10n('workbench.ui.vpn-agent-threads-here', 'Agent threads here'), s.threads.ok ? l10n('workbench.ui.vpn-threads-ok', 'Each agent CLI turn can run in its own network namespace whose only route is the exit; the rest of this computer keeps its own route.') : l10n('workbench.ui.vpn-threads-not-here', 'Not on this computer: {reason}', { reason: s.threads.reason }), h('span', { class: 'st-status-text' }, s.threads.ok ? l10n('workbench.ui.ready', 'Ready') : s.threads.reason)));
        if (s.hostWide) parts.push(row(l10n('workbench.ui.vpn-whole-computer', 'Whole computer'), s.hostWide.needsRoot ? l10n('workbench.ui.vpn-host-wide-needs-root', 'Off. It changes the routes of the whole computer, so it needs root: sudo commandagi vpn up') : null, h('span', { class: 'st-status-text' }, s.hostWide.applied ? l10n('workbench.ui.vpn-host-wide-on', 'On, through {exit}', { exit: s.hostWide.exit ?? '—' }) : l10n('workbench.ui.off', 'Off'))));
        if (s.error) parts.push(row(l10n('workbench.ui.vpn-coordinator', 'Coordinator'), s.error, h('span', { class: 'st-status-text st-bad' }, s.error)));
        const nodes = (s.nodes ?? []).filter(n => n.kind !== 'thread');
        const nodesEl = nodes.length
            ? h('table', { class: 'st-table selectable', 'data-vpn': 'nodes' }, h('tbody', {}, nodes.map(n => h('tr', {}, h('td', {}, n.name), h('td', {}, KIND()[n.kind] ?? n.kind), h('td', {}, mono(n.address)), h('td', {}, n.lastSeen ? new Date(n.lastSeen).toLocaleString() : '—')))))
            : row(l10n('workbench.ui.vpn-nodes-label', 'Nodes'), l10n('workbench.ui.vpn-no-nodes', 'No nodes yet: a host joins when it first uses the VPN (commandagi vpn status).'), h('span', { class: 'st-status-text' }, l10n('workbench.ui.none', 'None')));
        const exitsEl = (s.exits ?? []).length
            ? h('table', { class: 'st-table selectable', 'data-vpn': 'exits' }, h('tbody', {}, s.exits.map(e => h('tr', {}, h('td', {}, e.name), h('td', {}, e.operator === 'commandagi' ? l10n('workbench.ui.vpn-operator-commandagi', 'CommandAGI') : l10n('workbench.ui.vpn-operator-yours', 'Yours')), h('td', {}, e.country ?? '—'), h('td', {}, e.operator === 'commandagi' && gbMicros(e.price) !== 0 ? l10n('workbench.ui.vpn-price-per-gb', '{price} per GB', { price: pricePerGb(e.price) }) : l10n('workbench.ui.vpn-free', 'Free'))))))
            : row(l10n('workbench.ui.vpn-exits-label', 'Exits'), l10n('workbench.ui.vpn-no-exits', 'No exit is offered to you yet: offer one of your machines (commandagi vpn offer-exit), or wait for CommandAGI\'s.'), h('span', { class: 'st-status-text' }, l10n('workbench.ui.none', 'None')));
        const verifiedEl = s.verified ? row(l10n('workbench.ui.vpn-verified', 'Verified'), l10n('workbench.ui.vpn-verified-text', 'Linux: {linux}. macOS: {macos}. Windows: {windows}.', { linux: s.verified.linux, macos: s.verified.macos, windows: s.verified.windows }), h('span', { class: 'st-status-text' }, `${s.verified.linux} / ${s.verified.macos} / ${s.verified.windows}`)) : null;
        if (tier) {
            parts.push(tier('vpn-exits', l10n('workbench.ui.vpn-exits-you-may-use', 'Exits you may use'), String((s.exits ?? []).length), exitsEl, { open: true }));
            parts.push(tier('vpn-nodes', l10n('workbench.ui.vpn-nodes-of-your-account', 'Nodes of your account'), String(nodes.length), [nodesEl, verifiedEl], { open: nodes.length > 0 }));
        } else {
            parts.push(exitsEl, nodesEl, ...(verifiedEl ? [verifiedEl] : []));
        }
        body.replaceChildren(...parts.filter(Boolean));
    }, e => body.replaceChildren(h('p', { class: 'st-hint st-bad' }, e.status === 401 ? l10n('workbench.ui.vpn-not-signed-in-hint', 'Sign in to your CommandAGI account to see your nodes and exits.') : e.message)));

    const vpnControls = [
        row(l10n('workbench.ui.vpn-exit', 'Exit'), `${l10n('workbench.ui.vpn-what-it-is', 'A WireGuard overlay of your machines, with exits: an agent\'s internet traffic can leave from an exit instead of your own address or a Cloudflare one. Choosing an exit is your act; agents use exits only under your grants.')} ${l10n('workbench.ui.vpn-exit-hint', 'Where traffic leaves (vpn.exit). CommandAGI\'s exits cost credits per GB; your own are free. Now: {exit}.', { exit })}`, exitSelect),
        row(l10n('workbench.ui.vpn-uses-the-exit', 'Uses the exit'), l10n('workbench.ui.vpn-scope-hint', 'Agent threads only (each in its own sandbox; no root), or the whole computer (vpn.scope).'), segmented(l10n('workbench.ui.vpn-uses-the-exit', 'Uses the exit'), [['threads', l10n('workbench.ui.vpn-scope-threads', 'Agent threads')], ['host', l10n('workbench.ui.vpn-scope-host', 'Whole computer')]], scope, v => write('vpn.scope', v))),
        row(l10n('workbench.ui.vpn-fail-closed', 'Fail closed'), l10n('workbench.ui.vpn-fail-closed-hint', 'With the exit on, nothing leaves outside the tunnel; a thread that cannot get its exit does not run (vpn.failClosed).'), segmented(l10n('workbench.ui.vpn-fail-closed', 'Fail closed'), [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], setting('vpn.failClosed') !== false, v => write('vpn.failClosed', v))),
        row(l10n('workbench.ui.vpn-local-network', 'Local network'), l10n('workbench.ui.vpn-allow-lan-hint', 'Keep the local network reachable while the exit is on (vpn.allowLan).'), segmented(l10n('workbench.ui.vpn-local-network', 'Local network'), [[true, l10n('workbench.ui.on', 'On')], [false, l10n('workbench.ui.off', 'Off')]], setting('vpn.allowLan') === true, v => write('vpn.allowLan', v))),
        row(l10n('workbench.ui.vpn-refresh', 'Refresh'), null, button(l10n('workbench.ui.vpn-refresh', 'Refresh'), () => redraw())),
        body,
    ];
    return section(l10n('workbench.ui.vpn-network', 'Network'), ...vpnControls);
}
