/**
 * The Capabilities list of an account agent's view (agents.jsx; owner decision 2026-11-06, after ChatGPT's Plugins
 * page; docs/capabilities.md): ONE list of what is connected to the agent, so a person understands it at a glance.
 * Its rows are its skills (a SKILL.md, no account needed), its integrations (OAuth, a key or Composio, any number of
 * accounts each) and its device capabilities (the desktop host gives computer use, local files, serial, Bluetooth and
 * the agent CLIs; the phone app gives camera, location, texts and health), from the pure rows of react/capabilities.js
 * over the domain's format (domain/world/capabilities.js: the vocabulary, the hosts, capabilityState):
 *
 *   search at the top; grouped by category, with headings;
 *   each row: its mark, its name, one line of what it does, and its state;
 *   an icon button with a tooltip: + equips a skill or connects an integration; ⋯ manages, removes or reconnects;
 *   the host glyphs with tooltips (the kit's HostIcon): a laptop for "needs the desktop host", a phone for "needs the
 *   phone app", a computer for "needs the desktop host on this computer"; a row that needs a host or a connection
 *   stays listed, muted, with its reason, and its ⋯ offers its next step: "Get the phone app", "Get the desktop app",
 *   devices and hosts for this computer; a reachable device that no grant gives the agent offers "grant it";
 *   a role pack (a skill that `equips` others) is a rich row in the Roles group, first: what it equips, and the
 *   integrations it suggests, each connectable from there (decisions 2026-11-06).
 *
 * Equipping writes the agent's `agent.tsx` (the route `POST|DELETE /agents/:id/skills/:skillId` writes its `skills`;
 * docs/agents.md § files); a pack is equipped as one skill. Connecting opens the integration's existing sheet
 * (IntegrationSheet: the OAuth round trip, the key form, Composio's consent) at the agent's own scope, so the
 * accounts are the agent's. The ⋯ is the shell's one menu (menu.js), each item an icon with its words. Style: the
 * shell's tokens; icons with tooltips, never words on a button; a remove is a bin; nothing red but a refusal's words.
 */
import { createElement as h, useEffect, useMemo, useState } from 'react';
import { HostIcon, Icons, ProviderIcon } from '@commandagi/ui';
import { agentEmail, agentsApi, integrationsApi, skillsApi } from '@/lib/api';
import { IntegrationSheet } from '@/components/integrations/IntegrationSheet';
import { IconAction } from '../../../appkit-ui/studio/creative/index.ts';
import { openMenu } from '../../menu.js';
import { l10n } from '../../i18n.js';
import { pageToken } from '../platform.js';
import { capabilityRows, connectionsOf, groupCapabilities, hostsOf, nextItem, orgsOf, phoneStores, platformCapabilities, reasonShown, stateWords, unavailable } from '../capabilities.js';
import { AgentEmail, bad, door, listFrame, muted, refusedWords, section, toolbar, useRead } from './agent-sections.jsx';
import { field } from '../fields.js';

const icon = (I, extra = '') => h(I, { className: `h-4 w-4 ${extra}` });
/** A row's mark: a provider's brand, or a house glyph by the row's icon word (a skill's sparkles, a pack's layers, a device's). */
const MARK = { sparkles: Icons.Sparkles, layers: Icons.Layers, 'computer-use': Icons.Laptop, 'local-files': Icons.Folder, serial: Icons.Usb, bluetooth: Icons.Bluetooth, 'agent-clis': Icons.Terminal, 'browser-tabs': Icons.Globe, 'browser-control': Icons.Globe, camera: Icons.Camera, location: Icons.Compass, texts: Icons.Message, health: Icons.Heart, mail: Icons.Mail, phone: Icons.Phone };
function Mark({ row }) {
    // No plate under a mark (owner, 2026-11-18): the box only keeps the rows' words on one edge.
    const glyph = row.provider ? h(ProviderIcon, { name: row.icon, className: 'h-7 w-7' }) : h(MARK[row.icon] ?? Icons.Sparkles, { className: 'h-5 w-5' });
    return h('span', { className: 'text-text-soft grid h-8 w-8 shrink-0 place-items-center', 'data-mark': row.icon, 'aria-hidden': 'true' }, glyph);
}

/**
 * The host glyphs of a row: each host it needs, met or not, with its tooltip. A glyph stands in the box of an icon
 * action (24px, a 16px glyph), so in the row's toolbar the gap from a glyph to ⋯ is the gap from + to ⋯.
 */
function Needs({ needs }) {
    return needs.map(n => h('span', { key: n.host, className: `grid h-6 w-6 shrink-0 place-items-center ${n.met ? 'text-text-soft' : 'text-muted'}`, title: n.words, 'aria-label': n.words, role: 'img', 'data-needs': n.host, 'data-met': n.met ? '' : undefined }, h(HostIcon, { host: n.host, className: 'h-4 w-4' })));
}

/** A suggested or required integration beside a row: its name, and connect, or its state when it is connected. */
function Connectable({ item, onConnect }) {
    return h('span', { className: 'inline-flex items-center gap-1', 'data-connectable': item.id },
        h('span', { className: 'text-text' }, item.name),
        item.met && item.connected ? h('span', { className: 'text-muted' }, l10n('workbench.ui.connected', 'Connected'))
            : item.entry ? h('button', { type: 'button', className: 'text-accent hover:underline', 'data-connect-suggested': item.id, onClick: () => onConnect(item.entry) }, l10n('workbench.ui.connect-integration', 'Connect')) : null);
}

/**
 * One row. `on`: { equip, remove, connect, addAccount, disconnect, reconnect, open, manage, mail }, each taking the
 * row (and an account for disconnect and reconnect), and `menu(anchor, items, options)`: the shell's one menu.
 */
function Row({ row, manager, busy, on, mailOpen }) {
    const state = stateWords(row);
    const plus = (row.kind === 'skill' || row.kind === 'pack') && manager && !row.equipped ? { label: l10n('workbench.ui.equip-name', 'Equip {name}', { name: row.name }), run: () => on.equip(row) }
        : row.kind === 'integration' && row.provider && row.configured ? (row.accounts.length ? { label: l10n('workbench.ui.add-an-account-to-name', 'Add an account to {name}', { name: row.name }), run: () => on.addAccount(row) } : { label: l10n('workbench.ui.connect-name', 'Connect {name}', { name: row.name }), run: () => on.connect(row) })
            : null;
    const items = () => {
        const list = [];
        if ((row.kind === 'skill' || row.kind === 'pack') && row.fileId)
            list.push({ icon: 'doc', label: l10n('workbench.ui.open-its-skill-md', 'Open its SKILL.md'), run: () => on.open(row) });
        if ((row.kind === 'skill' || row.kind === 'pack') && manager && row.equipped && !row.via)
            list.push({ icon: 'trash', label: l10n('workbench.ui.remove-name', 'Remove {name}', { name: row.name }), run: () => on.remove(row) });
        if (row.kind === 'integration' && row.provider) {
            list.push({ icon: 'link', label: l10n('workbench.ui.manage-name', 'Manage {name}', { name: row.name }), run: () => on.manage(row) });
            for (const c of row.accounts) {
                const who = c.nickname || c.label || c.providerAccountId || c.id;
                if (row.authKind === 'oauth2' && (c.status !== 'connected' || c.meta?.composio === true))
                    list.push({ icon: 'refresh', label: l10n('workbench.ui.reconnect-who', 'Reconnect {who}', { who }), run: () => on.reconnect(row, c) });
                list.push({ icon: 'trash', label: l10n('workbench.ui.disconnect-who', 'Disconnect {who}', { who }), run: () => on.disconnect(row, c) });
            }
        }
        if (row.id === 'email' && row.platform)
            list.push({ icon: 'mailbox', label: mailOpen ? l10n('workbench.ui.hide-its-mail', 'Hide its mail') : l10n('workbench.ui.show-its-mail', 'Show its mail'), run: () => on.mail(row) });
        // A muted row always offers its next step; a reachable device offers its grant (decision 2026-11-06).
        const step = nextItem(row);
        if (step)
            list.unshift({ icon: step.icon, label: step.label, run: () => on.next(row, step.step) });
        return list;
    };
    const menu = items();
    const beside = [...row.requires.filter(r => !r.met), ...row.suggests];
    return h('li', { className: `flex flex-col gap-1 px-3 py-2 ${unavailable(row) ? 'opacity-60' : ''}`, 'data-capability': row.key, 'data-kind': row.kind, 'data-state': row.state, 'data-equipped': row.equipped ? '' : undefined, 'data-via': row.via ?? undefined, 'data-connected': row.connected ? '' : undefined, 'data-unavailable': unavailable(row) ? '' : undefined },
        h('div', { className: 'flex items-center gap-3' },
            h(Mark, { row }),
            h('span', { className: 'min-w-0 flex-1' },
                h('span', { className: 'flex items-baseline gap-2' }, h('span', { className: 'text-text-strong truncate text-sm' }, row.name), state ? h('span', { className: 'text-muted shrink-0 truncate text-xs', 'data-state-words': '' }, state) : null),
                row.blurb ? h('span', { className: 'text-muted block truncate text-xs' }, row.blurb) : null),
            row.needs.length || plus || menu.length ? h('span', { className: toolbar, 'data-row-tools': '' },
                h(Needs, { needs: row.needs }),
                plus ? h(IconAction, { label: plus.label, disabled: busy === row.key, 'data-plus': row.key, onClick: plus.run }, icon(Icons.Plus)) : null,
                menu.length ? h(IconAction, { label: l10n('workbench.ui.more-of-name', 'More: {name}', { name: row.name }), 'data-more': row.key, onClick: e => on.menu(e.currentTarget, menu.map(it => ({ ...it, title: it.label })), { align: 'end' }) }, icon(Icons.More)) : null) : null),
        reasonShown(row) ? h('p', { className: 'text-muted pl-11 text-xs', 'data-reason': '' }, row.reason) : null,
        row.kind === 'pack' ? h('p', { className: 'text-muted flex flex-wrap items-baseline gap-x-2 pl-11 text-xs', 'data-pack-equips': '' }, l10n('workbench.ui.equips-colon', 'Equips:'), row.equips.map(e => h('span', { key: e.id, className: e.equipped ? 'text-text' : 'text-text-soft', 'data-pack-skill': e.id, 'data-equipped': e.equipped ? '' : undefined }, e.name))) : null,
        beside.length ? h('p', { className: 'text-muted flex flex-wrap items-baseline gap-x-3 pl-11 text-xs', 'data-suggests': '' }, row.suggests.length ? l10n('workbench.ui.suggests-colon', 'Suggests:') : l10n('workbench.ui.needs-colon', 'Needs:'), beside.map(s => h(Connectable, { key: s.id, item: s, onConnect: on.connect }))) : null);
}

/**
 * The list itself, over rows already grouped (react/capabilities.js groupCapabilities), so a test mounts it on rows
 * of its own. `groups`: [{ category, label, rows }]; `query` and `setQuery`: the search; `on`: the handlers (Row).
 */
export function CapabilityList({ groups, query, setQuery, manager, busy, on, mailOpen = false, mail = null, total = 0 }) {
    return h('div', { className: 'flex flex-col gap-3', 'data-capability-list': '' },
        h('input', { type: 'search', className: `${field} w-full`, value: query, placeholder: l10n('workbench.ui.search-capabilities', 'Search capabilities'), 'aria-label': l10n('workbench.ui.search-capabilities', 'Search capabilities'), 'data-capability-search': '', onChange: e => setQuery(e.target.value) }),
        !groups.length ? muted(total ? l10n('workbench.ui.no-capability-matches', 'No capability matches “{query}”.', { query: String(query).trim() }) : l10n('workbench.ui.no-capabilities-yet', 'Nothing is connected to this agent yet.')) : null,
        groups.map(g => h('section', { key: g.category, className: 'flex flex-col gap-1', 'aria-label': g.label, 'data-category': g.category },
            h('h3', { className: 'text-muted text-xs font-medium uppercase tracking-wide' }, g.label),
            h('ul', { className: listFrame }, g.rows.flatMap(row => [
                h(Row, { key: row.key, row, manager, busy, on, mailOpen }),
                row.id === 'email' && mailOpen && mail ? h('li', { key: `${row.key}:mail`, className: 'px-3 py-2', 'data-agent-mail': '' }, mail) : null,
            ])))));
}

const OAUTH_RESULT = 'cagi-oauth-result';
/** The person's platform, for a phone store's link: the browser's user agent (a machine string, not a person's words). */
const platformOfPage = () => { const ua = globalThis.navigator?.userAgent ?? ''; return /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : null; };
/** The id of the host this page runs on (its `/host.json`), or null on the hosted site. */
const pageHost = () => fetch('/host.json', { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(j => (j?.kind === 'local' && j.hostId ? j.hostId : null), () => null);
/**
 * The standing grants the agent holds: the platform's (`GET /standing-grants/held?agent=`) and, on a local host, the
 * host's own grants.json (`GET /devices/grants?all=1`, its rows of this principal). Each says where it lives (`from`).
 */
async function heldGrants(agentId, hostId) {
    const principal = `agent:${agentId}`;
    const [cloud, local] = await Promise.all([
        door(`/standing-grants/held?agent=${encodeURIComponent(agentId)}`).then(r => r.grants ?? [], () => []),
        hostId ? fetch('/devices/grants?all=1', { cache: 'no-store', headers: { 'x-commandagi-window': pageToken() } }).then(r => (r.ok ? r.json() : { grants: [] })).then(r => r.grants ?? [], () => []) : [],
    ]);
    return [...cloud.map(g => ({ ...g, from: 'platform' })), ...local.filter(g => g.principal === principal && g.on !== 'platform').map(g => ({ ...g, from: hostId }))];
}

/** The agent's capabilities over the platform: the one list, its reads, its writes and the integration sheet. */
export function AgentCapabilities({ agent, manager, platform, workbench }) {
    const uid = platform.account.id;
    // The agent's own accounts (its catalog), the account's and those of the orgs it belongs to: a connection of any of
    // them serves the agent (docs/capabilities.md § a capability's state).
    const [read, error, again] = useRead(() => Promise.all([skillsApi.forAgent(uid, agent.id), integrationsApi.catalog(uid, 'agent', agent.id), integrationsApi.catalog(uid, 'user', uid).catch(() => ({ integrations: [] })), door('/me/orgs').then(r => r.orgs ?? [], () => [])])
        .then(async ([s, own, account, mine]) => {
            const orgs = orgsOf(agent, mine);
            const ofOrgs = await Promise.all(orgs.map(org => integrationsApi.catalog(uid, 'org', org).then(r => r.integrations ?? [], () => [])));
            return { skills: s.skills ?? [], enabled: s.enabled ?? [], integrations: own.integrations ?? [], orgs, connections: connectionsOf([...(own.integrations ?? []), ...(account.integrations ?? []), ...ofOrgs.flat()]) };
        }), agent.id);
    const [lines] = useRead(() => agentsApi.phoneLines(uid, agent.id).then(r => r.lines ?? [], () => []), agent.id);
    const [threads] = useRead(() => agentEmail.threads(uid, agent.id).then(r => r.threads ?? [], () => []), agent.id);
    const [reach] = useRead(() => pageHost().then(hostId => Promise.all([door('/accounts/me/hosts').then(r => r.hosts ?? [], () => []), heldGrants(agent.id, hostId)]).then(([rows, grants]) => ({ hosts: hostsOf(rows, { hostId }), grants }))), agent.id);
    const [query, setQuery] = useState(''), [busy, setBusy] = useState(null), [note, setNote] = useState(null), [said, setSaid] = useState(null), [openId, setOpenId] = useState(null), [mailOpen, setMailOpen] = useState(false);
    const rows = useMemo(() => (read ? capabilityRows({ ...read, hosts: reach?.hosts ?? [], grants: reach?.grants ?? [], agent: { id: agent.id, account: uid, orgs: read.orgs }, platform: platformOfPage(), platformRows: platformCapabilities({ email: threads, lines }) }) : []), [read, threads, lines, reach, agent.id, uid]);
    const groups = useMemo(() => groupCapabilities(rows, query), [rows, query]);
    // An OAuth round trip in its popup window says how it ended (web-app lib/oauthPopup.ts).
    useEffect(() => {
        const heard = e => { if (e.origin === location.origin && e.data?.type === OAUTH_RESULT) { if (e.data.ok) again(); else setNote(l10n('workbench.ui.the-account-was-not-connected', 'The account was not connected.')); } };
        addEventListener('message', heard);
        return () => removeEventListener('message', heard);
    }, [agent.id]);
    const act = async (key, work) => {
        setBusy(key);
        setNote(null);
        try {
            await work();
            again();
        }
        catch (e) {
            setNote(refusedWords(e));
        }
        finally {
            setBusy(null);
        }
    };
    const on = {
        // A pack is equipped as one skill: its agent.tsx names the pack's SKILL.md, and the pack's skills compose after it.
        equip: row => act(row.key, () => skillsApi.attach(uid, agent.id, row.id)),
        remove: row => act(row.key, () => skillsApi.detach(uid, agent.id, row.id)),
        connect: row => setOpenId(row.id),
        addAccount: row => setOpenId(row.id),
        reconnect: (row, c) => { const href = `/api/integrations/${encodeURIComponent(row.id)}/connect?ownerType=agent&ownerId=${encodeURIComponent(agent.id)}&connectionId=${encodeURIComponent(c.id)}&returnTo=${encodeURIComponent('/')}`; if (!open(`${href}&popup=1`, 'cagi-oauth-connect', 'width=640,height=760')) location.href = href; },
        disconnect: (row, c) => act(row.key, () => integrationsApi.disconnect(uid, c.id)),
        open: row => workbench.navigate(`/app/skills/${encodeURIComponent(row.fileId)}`),
        manage: row => workbench.navigate(`/app/connections/${encodeURIComponent(row.id)}`),
        mail: () => setMailOpen(v => !v),
        // A muted row's next step, and a reachable device's grant (decision 2026-11-06, docs/capabilities.md).
        next: (row, step) => {
            setSaid(null);
            if (step.step === 'phone-app') {
                const { links, words } = phoneStores(step);
                if (links.length)
                    open(links[0].url, '_blank', 'noopener');
                setSaid(words || null);
            }
            else if (step.step === 'desktop-app')
                open(step.href, '_blank', 'noopener');
            else if (step.step === 'chrome-extension') {
                if (step.store.url)
                    open(step.store.url, '_blank', 'noopener');
                else
                    setSaid(l10n('workbench.ui.chrome-extension-not-in-store', 'The Chrome extension is not in the {store} yet ({status}).', { store: step.store.store, status: step.store.status }));
            }
            else if (step.step === 'this-computer')
                workbench.navigate('/app/settings?tab=devices');
            else if (step.step === 'grant') {
                // The existing grants page, its forms started with this agent and its host's unit: the grant itself is
                // the explicit act made there, recorded with the principal that makes it (AGENTS.md § autonomy).
                const unit = step.host.unit;
                const q = new URLSearchParams({ section: 'grants', principal: `agent:${agent.id}`, ...(unit ? { world: unit.world, units: unit.uid } : {}), ...(row.source?.reach?.channel ? { channels: row.source.reach.channel } : {}) });
                workbench.navigate(`/app/settings?${q}`);
            }
        },
        // The shell's one menu, through the pane's context when the view runs in the shell; its module otherwise (a DOM test).
        menu: (anchor, items, options) => (workbench.openMenu ?? openMenu)(anchor, items, options),
    };
    const entry = openId ? (read?.integrations ?? []).find(e => e.id === openId) ?? null : null;
    return section(l10n('workbench.ui.capabilities', 'Capabilities'), { 'data-agent-capabilities': agent.id },
        error ? bad(refusedWords(error)) : !read ? muted(l10n('workbench.ui.reading-ellipsis', 'Reading…'))
            : h(CapabilityList, { groups, query, setQuery, manager, busy, on, mailOpen, total: rows.length, mail: mailOpen ? h(AgentEmail, { agent, platform }) : null }),
        said ? h('p', { className: 'text-muted text-xs', 'data-capability-said': '' }, said) : null,
        note ? bad(note) : null,
        entry ? h(IntegrationSheet, { entry, open: true, onClose: () => setOpenId(null), returnTo: '/', scope: { ownerType: 'agent', ownerId: agent.id }, popup: true, onConnectionsChange: connections => { if (connections.length !== entry.connections.length) again(); } }) : null);
}
