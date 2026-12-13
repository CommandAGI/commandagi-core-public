/**
 * An agent's capabilities as ONE list (owner decision 2026-11-06, after ChatGPT's Plugins page; docs/capabilities.md,
 * docs/agents.md § the shell): its skills (a SKILL.md, no account needed), its integrations (OAuth, a key or Composio,
 * any number of accounts each) and its device capabilities (the desktop host gives computer use, local files, serial,
 * Bluetooth and the agent CLIs; the phone app gives camera, location, texts and health), grouped by the one category
 * vocabulary, each row with its state and the reason it is not available, so a person understands what is connected
 * to their agent. The Connections sheet and the Skills Home use the same categories and the same three host glyphs
 * (`HostIcon`, the kit), so the three read as one system.
 *
 * The rows of the list, from the platform's rows: pure, no DOM, no fetch (agent-capabilities.jsx draws them). The
 * format is the domain's (packages/domain/world/capabilities.js): CATEGORIES, HOSTS, DEVICE_CAPABILITIES and
 * capabilityState, which decides each row's state and reason. This module only shapes rows for a list, groups them
 * and words their state.
 */
import { l10n } from '../i18n.js';
import { CATEGORIES, CATEGORY_IDS, DEVICE_CAPABILITIES, HOSTS, capabilityState, equipPath, grantsReach, hostKind, nextStep } from '../../../domain/world/capabilities.js';

export const isHost = id => !!HOSTS[id];
/** A host glyph's tooltip: why a row needs that host. */
export const hostNeeds = host => l10n('workbench.ui.needs-host', 'Needs {host}', { host: HOSTS[host]?.label ?? host });
// The vocabulary's labels, each its own key (the resolver's catalogs hold static keys): the domain's words, word for word.
const CATEGORY_WORDS = () => ({
    sales: l10n('workbench.ui.category-sales', 'Sales'),
    research: l10n('workbench.ui.category-research', 'Research'),
    finance: l10n('workbench.ui.category-finance', 'Finance'),
    engineering: l10n('workbench.ui.category-engineering', 'Engineering'),
    science: l10n('workbench.ui.category-science', 'Science'),
    design: l10n('workbench.ui.category-design', 'Design'),
    operations: l10n('workbench.ui.category-operations', 'Operations'),
    security: l10n('workbench.ui.category-security', 'Security'),
    legal: l10n('workbench.ui.category-legal', 'Legal'),
    personal: l10n('workbench.ui.category-personal', 'Personal'),
    data: l10n('workbench.ui.category-data', 'Data'),
    media: l10n('workbench.ui.category-media', 'Media'),
    communication: l10n('workbench.ui.category-communication', 'Communication'),
});
/**
 * The group of every role pack, first in the list, above the categories (decision 2026-11-06, docs/capabilities.md §
 * the list): a pack's own category still holds the skills it equips, each marked "via" the pack.
 */
export const ROLES = 'roles';
/** A category's heading: the vocabulary's label; the packs' group is "Roles"; a row with none is "Other", last. */
export const categoryLabel = id => id === ROLES ? l10n('workbench.ui.category-roles', 'Roles') : CATEGORY_WORDS()[id] ?? (CATEGORIES[id]?.label || l10n('workbench.ui.category-other', 'Other'));
const OTHER = 'other';
const categoryRank = id => { if (id === ROLES) return -1; const i = CATEGORY_IDS.indexOf(id); return i < 0 ? CATEGORY_IDS.length : i; };

/**
 * The platform's own integrations of an agent, rows of the same list: its mailbox (every account agent has one) and the
 * account's phone lines (read-only: no line is bound to one agent). `email`: its threads, or null while unread;
 * `lines`: the account's lines, or null.
 */
export function platformCapabilities({ email = null, lines = null } = {}) {
    const threads = email?.length ?? 0;
    return [
        { id: 'email', name: l10n('workbench.ui.email-capability', 'Email'), blurb: l10n('workbench.ui.email-capability-blurb', 'Its own mailbox: mail to and from the agent'), category: 'communication', icon: 'mail', connected: true,
            words: email === null ? l10n('workbench.ui.reading-ellipsis', 'Reading…') : threads ? l10n('workbench.ui.n-threads', '{count, plural, one {# thread} other {# threads}}', { count: threads }) : l10n('workbench.ui.no-email-yet', 'No email yet.') },
        { id: 'phone', name: l10n('workbench.ui.phone-capability', 'Phone'), blurb: lines?.length ? lines.map(l => l.e164).join(', ') : l10n('workbench.ui.phone-capability-blurb', 'The account\'s lines: calls and texts'), category: 'communication', icon: 'phone', connected: !!lines?.length,
            words: lines === null ? l10n('workbench.ui.reading-ellipsis', 'Reading…') : lines.length ? l10n('workbench.ui.n-lines', '{count, plural, one {# line} other {# lines}}', { count: lines.length }) : l10n('workbench.ui.the-account-has-no-phone-line', 'The account has no phone line.') },
    ];
}

/**
 * The hosts the agent can reach, as capabilityState and grantsReach take them, from the account's hosts
 * (`GET /accounts/me/hosts`: each with `kind`, `link`, `hostId` and `unit`) and the id of the host this page runs on
 * (`hostId`, its `/host.json`; null on the hosted site). The account's row of that id is "the desktop host on this
 * computer", signed in: the page runs on it. A page host that the account does not list is here, and not signed in to
 * this account.
 */
export function hostsOf(rows = [], { hostId = null } = {}) {
    const hosts = rows.filter(h => h.kind === 'desktop' || h.kind === 'phone').map(h => {
        const at = { hostId: h.hostId ?? null, unit: h.unit ?? null };
        if (h.kind === 'phone')
            return { kind: 'phone', paired: true, ...at };
        // A browser with the Chrome extension is a desktop machine whose `client` says so (docs/devices.md § a browser as
        // a device). It serves an agent only while it is online.
        if (h.client === 'chrome')
            return { kind: 'chrome', paired: h.link === 'live', ...at };
        const here = !!hostId && h.hostId === hostId;
        return { kind: 'desktop', signedIn: here || h.link === 'live', here, ...at };
    });
    return hostId && !hosts.some(h => h.here) ? [...hosts, { kind: 'desktop', signedIn: false, here: true, hostId, unit: null }] : hosts;
}

/** The connections of catalog entries (any scope), as capabilityState takes them. */
export const connectionsOf = entries => entries.flatMap(e => (e.connections ?? []).map(c => ({ integration: e.id, owner: { type: c.ownerType, id: c.ownerId }, status: c.status })));

/**
 * The organisations an agent belongs to (the connections of their scope serve it, docs/capabilities.md § a
 * capability's state): the org that holds it (`ownerScope`, `GET /agents/lineage`) and every org above it, of the
 * caller's orgs (`GET /me/orgs`: each with `id` and `parentId`).
 */
export function orgsOf(agent, orgs = []) {
    const out = [];
    for (let id = agent?.ownerScope ?? null; id && !out.includes(id); id = orgs.find(o => o.id === id)?.parentId ?? null)
        if (orgs.some(o => o.id === id))
            out.push(id);
        else
            break;
    return out;
}

/**
 * The skill that a pack's `equips` ref names (`prospect-research/SKILL.md`, relative to the pack's own file): the one
 * whose `SKILL.md` is at that Drive path of the pack's drive (`GET /skills`: each skill's `path` and `drive`), as the
 * platform composes it (`withEquipped`). A ref no indexed skill is at names none.
 */
function equippedSkill(skills, pack, ref) {
    const at = pack.path ? equipPath(pack.path, ref) : null;
    return at ? skills.find(s => s.path === at && s.drive === pack.drive) ?? null : null;
}

const live = row => row.accounts.filter(c => c.status === 'connected');
/**
 * The list's rows from the platform's: the account's skills (each with its `capability`) with the agent's `enabled`
 * ids, the integration catalog (the agent's own scope, its accounts), the account's `connections` of every scope that
 * serves the agent (connectionsOf), the `hosts` it reaches (hostsOf), the device rows (DEVICE_CAPABILITIES) and the
 * platform rows (platformCapabilities); `grants`: the standing grants the agent holds, each with `from` (grantsReach);
 * `agent` is { id, account, orgs? } for capabilityState; `platform`: the person's (`ios`, `android`, other), for a
 * muted row's next step. Each row:
 * key (`<kind>:<id>`), kind (skill | pack | integration | device), id, name, blurb, category, tags, icon,
 * state (docs/capabilities.md § a capability's state), reason, equipped, via, connected, accounts, needs (the hosts
 * it requires: { host, met, words }), requires (the integrations it requires: { id, name, met, entry }), suggests
 * ({ id, name, connected, entry }), equips (a pack's: { id, name, equipped, skill }), next (a muted row's next step,
 * nextStep; a device that a grant would give: { step: 'grant', host }), grant (the grant that reaches a device),
 * source (the platform's row).
 */
export function capabilityRows({ skills = [], enabled = [], integrations = [], connections = [], hosts = [], grants = [], agent = {}, devices = DEVICE_CAPABILITIES, platformRows = [], platform = null } = {}) {
    const byId = new Map(integrations.map(e => [e.id, e]));
    const nameOf = id => byId.get(id)?.label ?? id;
    const library = new Map(skills.map(s => [s.id, (s.capability?.equips ?? []).map(ref => equippedSkill(skills, s, ref)?.id).filter(Boolean)]));
    const reach = grantsReach(grants, { principal: `agent:${agent.id}`, hosts });
    const ctx = { agent: { ...agent, skills: enabled, grants: [...reach.keys()] }, connections, hosts, library };
    const next = result => nextStep(result.missing, { platform });
    const needsOf = (requires, missing) => requires.filter(isHost).map(host => ({ host, met: !missing.some(m => m.kind === 'host' && m.id === host), words: hostNeeds(host) }));
    const link = (id, result) => ({ id, name: nameOf(id), entry: byId.get(id) ?? null, met: !result.missing.some(m => m.kind === 'integration' && m.id === id), connected: !result.suggested.includes(id) });
    const rows = [];
    for (const s of skills) {
        const c = s.capability ?? {};
        const result = capabilityState({ kind: 'skill', id: s.id, requires: c.requires ?? [], suggests: c.suggests ?? [] }, ctx);
        // A pack's skill is equipped on its own, or by the pack when the pack is.
        const equips = (c.equips ?? []).map(ref => { const skill = equippedSkill(skills, s, ref); return { id: skill?.id ?? ref, name: skill?.name ?? ref, equipped: !!skill && (enabled.includes(skill.id) || enabled.includes(s.id)), skill }; });
        // A pack is in the Roles group; the skills it equips stay in their own categories.
        rows.push({
            key: `skill:${s.id}`, kind: equips.length ? 'pack' : 'skill', id: s.id, name: s.name, blurb: s.description ?? '', category: equips.length ? ROLES : c.category || OTHER, packCategory: equips.length ? c.category || null : null, tags: s.tags ?? [], icon: equips.length ? 'layers' : 'sparkles', fileId: s.fileId ?? null,
            state: result.state, reason: result.reason, equipped: !!result.equipped, via: result.via ?? null, viaName: result.via ? skills.find(x => x.id === result.via)?.name ?? result.via : null, connected: false, accounts: [], next: next(result),
            needs: needsOf(c.requires ?? [], result.missing), requires: (c.requires ?? []).filter(id => !isHost(id)).map(id => link(id, result)), suggests: (c.suggests ?? []).map(id => link(id, result)), equips, source: s,
        });
    }
    for (const e of integrations) {
        const requires = Array.isArray(e.requires) ? e.requires : e.requires ? [e.requires] : [];
        const result = capabilityState({ kind: 'integration', id: e.id, requires }, ctx);
        rows.push({
            key: `integration:${e.id}`, kind: 'integration', id: e.id, name: e.label, blurb: e.blurb ?? '', category: e.category || OTHER, tags: [], icon: e.icon, provider: true,
            state: result.state, reason: result.reason, equipped: false, via: null, connected: result.state === 'connected', accounts: e.connections ?? [], configured: e.configured !== false, authKind: e.authKind, composio: !!e.composio,
            needs: needsOf(requires, result.missing), requires: [], suggests: [], equips: [], next: result.missing.some(m => m.kind === 'host') ? next(result) : null, source: e,
        });
    }
    for (const p of platformRows)
        rows.push({ key: `integration:${p.id}`, kind: 'integration', id: p.id, name: p.name, blurb: p.blurb, category: p.category, tags: [], icon: p.icon, platform: true, state: p.connected ? 'connected' : 'available', reason: '', words: p.words, equipped: false, via: null, connected: !!p.connected, accounts: [], configured: true, needs: [], requires: [], suggests: [], equips: [], next: null, source: p });
    for (const d of devices) {
        const result = capabilityState({ kind: 'device', id: d.id, requires: d.requires }, ctx);
        // A reachable host's device that no grant gives the agent: its next step is the grant, on the host that gives it.
        const host = result.state === 'available' ? hosts.find(h => h.kind === hostKind(d.requires) && (h.kind === 'desktop' ? h.signedIn : h.paired)) ?? null : null;
        rows.push({ key: `device:${d.id}`, kind: 'device', id: d.id, name: d.label, blurb: d.about, category: d.category || OTHER, tags: [], icon: d.id, state: result.state, reason: result.reason, equipped: false, via: null, connected: result.state === 'connected', accounts: [], needs: needsOf([d.requires], result.missing), requires: [], suggests: [], equips: [], next: host ? { step: 'grant', host } : next(result), grant: reach.get(d.id) ?? null, source: d });
    }
    return rows;
}

/**
 * Whether a row cannot do its work now: it needs a host, or a skill needs a connection (drawn muted, with its reason).
 * An integration with no account is not muted: "not connected" is its resting state, and its + connects it.
 */
export const unavailable = row => row.state === 'needs-desktop' || row.state === 'needs-phone' || row.state === 'needs-chrome' || (row.state === 'needs-connection' && row.kind !== 'integration');

/** The state column's words for a row: what is connected, equipped or missing. The reason line says the rest. */
export function stateWords(row) {
    if (row.words)
        return row.words;
    if (row.state === 'equipped')
        return row.via ? l10n('workbench.ui.equipped-via-pack', 'Equipped via {pack}', { pack: row.viaName ?? row.via }) : l10n('workbench.ui.equipped', 'Equipped');
    if (row.kind === 'integration' && row.provider) {
        const on = live(row);
        if (on.length === 1)
            return on[0].nickname || on[0].label || on[0].providerAccountId || l10n('workbench.ui.connected', 'Connected');
        if (on.length > 1)
            return l10n('workbench.ui.n-accounts', '{count} accounts', { count: on.length });
        if (row.accounts.length)
            return l10n('workbench.ui.reconnect-needed', 'Reconnect needed');
        return row.configured ? l10n('workbench.ui.not-connected', 'Not connected') : l10n('workbench.ui.set-up-needed', 'Set up needed');
    }
    if (row.kind === 'device')
        return row.state === 'connected' ? l10n('workbench.ui.connected', 'Connected') : row.state === 'available' ? l10n('workbench.ui.available-grant-it', 'Available: grant it') : '';
    return '';
}

/**
 * The ⋯ item of a row's next step (decision 2026-11-06): "Get the phone app" (its store for the person's platform, or
 * the words that it is in no store yet), "Get the desktop app" (the download page), "open devices and hosts" for a
 * row that needs this computer, "grant it" for a reachable device. → { icon, label, step } | null.
 */
export function nextItem(row) {
    const n = row.next;
    if (!n || (n.step !== 'grant' && !unavailable(row)))
        return null;
    if (n.step === 'phone-app')
        return { icon: 'phone', label: l10n('workbench.ui.get-the-phone-app', 'Get the phone app'), step: n };
    if (n.step === 'chrome-extension')
        return { icon: 'download', label: l10n('workbench.ui.get-the-chrome-extension', 'Get the Chrome extension'), step: n };
    if (n.step === 'desktop-app')
        return { icon: 'download', label: l10n('workbench.ui.get-the-desktop-app', 'Get the desktop app'), step: n };
    if (n.step === 'this-computer')
        return { icon: 'monitor', label: l10n('workbench.ui.open-devices-and-hosts', 'Open devices and hosts'), step: n };
    if (n.step === 'grant')
        return { icon: 'check-mark', label: l10n('workbench.ui.grant-it', 'Grant it'), step: n };
    return null;
}

/**
 * What a phone step says: the store's link for each store the app is live in, else the plain words that it is not
 * (HOST_APPS: neither store lists the app yet). → { links: [{ store, url }], words }.
 */
export function phoneStores(step) {
    const links = step.stores.filter(s => s.url).map(s => ({ store: s.store, url: s.url }));
    const not = step.stores.filter(s => !s.url);
    const words = not.length ? l10n('workbench.ui.phone-app-not-in-store', 'The phone app is not in {stores} yet ({status}).', { stores: not.map(s => s.store).join(l10n('workbench.ui.list-or', ' or ')), status: not.map(s => `${s.store}: ${s.status}`).join('; ') }) : '';
    return { links, words };
}

/** Whether the row's reason is shown under it: when it is muted, or a device says what a grant would give. */
export const reasonShown = row => !!row.reason && (unavailable(row) || (row.kind === 'device' && row.state === 'available'));

/** Whether every word of `query` is in the row's name, words, category, tags or the skills it equips. */
export function matches(row, query) {
    const words = String(query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length)
        return true;
    const text = `${row.name} ${row.blurb} ${categoryLabel(row.category)} ${row.packCategory ? categoryLabel(row.packCategory) : ''} ${(row.tags ?? []).join(' ')} ${row.equips.map(e => e.name).join(' ')}`.toLowerCase();
    return words.every(w => text.includes(w));
}

const order = row => (row.kind === 'pack' ? 0 : row.state === 'equipped' || row.state === 'connected' ? 1 : row.state === 'available' ? 2 : 3);
/**
 * The rows that match `query`, grouped by category in the vocabulary's order (rows with none last, "Other"): within a
 * group the packs, then what is equipped or connected, then what is ready, then what needs something, each A–Z.
 * → [{ category, label, rows }], without empty groups.
 */
export function groupCapabilities(rows, query = '') {
    const groups = new Map();
    for (const row of rows.filter(r => matches(r, query)))
        (groups.get(row.category) ?? groups.set(row.category, []).get(row.category)).push(row);
    return [...groups.entries()]
        .sort(([a], [b]) => categoryRank(a) - categoryRank(b))
        .map(([category, list]) => ({ category, label: categoryLabel(category), rows: list.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)) }));
}
