/* An agent's capabilities (docs/capabilities.md): three kinds, shown together, and no fourth.

     skill        a SKILL.md folder: instructions, and the scripts and files it names. It needs no account. A role pack
                  is a skill whose front matter `equips` other skills: still one file, equipped as one skill.
     integration  a connection to a third party (OAuth, a key, Composio consent), any number of accounts each
                  (docs/services.md § connected accounts). Its catalog row is core's integrations.ts.
     device       what a host gives an agent: the desktop host (computer use, local files, serial, Bluetooth, the
                  agent CLIs), the phone app (camera, location, texts, health) and the Chrome extension (the person's
                  browser tabs, seen and driven in their own signed-in sessions). A standing grant reaches it.

   Every capability has one `category` of CATEGORIES and may require hosts of HOSTS. This module reads a SKILL.md's
   front matter, refuses an unknown category or host, and decides each capability's state for one agent
   (`capabilityState`). Pure: the caller brings the agent, its account's connections and the hosts it can reach. */

/** The categories, in the order a list shows them. A fixed vocabulary: a new one is a change of this list and its doc. */
export const CATEGORIES = Object.freeze({
    sales: { label: 'Sales', covers: 'prospects, deals, customers and their support' },
    research: { label: 'Research', covers: 'finding, reading and judging sources' },
    finance: { label: 'Finance', covers: 'books, invoices, payments, runway and trading' },
    engineering: { label: 'Engineering', covers: 'code, CAD, circuits, manufacturing and infrastructure' },
    science: { label: 'Science', covers: 'experiments, measurements and their analysis' },
    design: { label: 'Design', covers: 'visual, product and interface design' },
    operations: { label: 'Operations', covers: 'tasks, projects, deadlines, vendors and documents' },
    security: { label: 'Security', covers: 'access, keys, secrets and audits' },
    legal: { label: 'Legal', covers: 'contracts, filings and compliance' },
    personal: { label: 'Personal', covers: 'a person\'s own mail, calendar, contacts, health and places' },
    data: { label: 'Data', covers: 'files, storage, spreadsheets, databases and datasets' },
    media: { label: 'Media', covers: 'posts, pictures, video and publishing' },
    communication: { label: 'Communication', covers: 'chat, messages and calls' },
});
export const CATEGORY_IDS = Object.freeze(Object.keys(CATEGORIES));

/**
 * The hosts a capability can require. `desktop`: a desktop host of the account, signed in (any computer).
 * `this-computer`: the desktop host on the computer the person is at (a skill that works on their open folder).
 * `phone`: the phone app, paired with the account. `chrome`: the Chrome extension, paired with the account (a browser
 * whose reach stops at its tabs, docs/devices.md § a browser as a device).
 */
export const HOSTS = Object.freeze({
    desktop: { label: 'the desktop host', state: 'needs-desktop' },
    'this-computer': { label: 'the desktop host on this computer', state: 'needs-desktop' },
    phone: { label: 'the phone app', state: 'needs-phone' },
    chrome: { label: 'the Chrome extension', state: 'needs-chrome' },
});
export const HOST_IDS = Object.freeze(Object.keys(HOSTS));

/** A capability's states, for one agent. */
export const STATES = Object.freeze(['equipped', 'connected', 'available', 'needs-connection', 'needs-desktop', 'needs-phone', 'needs-chrome']);

/** The kind of host row (hostsOf's `kind`) that a capability's `requires` names: `this-computer` is a desktop. */
export const hostKind = requires => (requires === 'phone' || requires === 'chrome' ? requires : 'desktop');

/**
 * What the hosts give (the device kind). `grant`: the standing grant that reaches it, in words (docs/devices.md §
 * autonomy, packages/runtime/local-host/grants.mjs); `reach`: the same, as `grantsReach` reads it:
 *
 *   { channel }   a unit grant on the host's own unit (the host placed as a unit of a world) that covers this channel
 *   { files }     a files grant on a folder of the host's own drive (`local://<host id>/…`)
 *   { code }      a code grant on a folder of the host's own drive
 *   { here }      a unit grant that the host itself holds (its grants.json): the units it drives over its ports
 */
export const DEVICE_CAPABILITIES = Object.freeze([
    { id: 'computer-use', label: 'Computer use', category: 'operations', requires: 'desktop', reach: { channel: 'computer' }, grant: 'a world grant on the computer unit\'s screen and input channels', about: 'sees the screen and moves the mouse and keyboard of a computer the host drives' },
    { id: 'local-files', label: 'Local files', category: 'data', requires: 'desktop', reach: { files: true }, grant: 'a files grant on a folder of the host', about: 'reads and writes the files of a folder on the computer' },
    { id: 'serial', label: 'Serial devices', category: 'engineering', requires: 'desktop', reach: { here: true }, grant: 'a world grant on the units whose channels are serial', about: 'talks to machines on a USB or serial port: printers, CNCs, arms, boards' },
    { id: 'bluetooth', label: 'Bluetooth devices', category: 'engineering', requires: 'desktop', reach: { here: true }, grant: 'a world grant on the units whose channels are Bluetooth', about: 'talks to Bluetooth devices near the computer' },
    { id: 'agent-clis', label: 'Agent CLIs', category: 'engineering', requires: 'desktop', reach: { code: true }, grant: 'a code grant on the folder the agent works in', about: 'runs your Claude Code, Codex or Gemini CLI sign-in as an agent on the computer (docs/agent-clis.md)' },
    { id: 'camera', label: 'Camera', category: 'media', requires: 'phone', reach: { channel: 'camera' }, grant: 'a world grant on the phone unit\'s camera channel', about: 'takes pictures and video with the phone' },
    { id: 'location', label: 'Location', category: 'personal', requires: 'phone', reach: { channel: 'location' }, grant: 'a world grant on the phone unit\'s location channel', about: 'reads where the phone is' },
    { id: 'texts', label: 'Texts', category: 'communication', requires: 'phone', reach: { channel: 'messages' }, grant: 'a world grant on the phone unit\'s messages channel', about: 'reads and sends the phone\'s text messages' },
    { id: 'health', label: 'Health', category: 'personal', requires: 'phone', reach: { channel: 'health' }, grant: 'a world grant on the phone unit\'s health channel', about: 'reads the phone\'s health records (steps, sleep, heart rate)' },
    { id: 'browser-tabs', label: 'Browser tabs', category: 'personal', requires: 'chrome', reach: { channel: 'tabs' }, grant: 'a world grant on the browser unit\'s tabs channel', about: 'lists the tabs open in your Chrome and watches or reads any of them: what you are looking at' },
    { id: 'browser-control', label: 'Browser control', category: 'operations', requires: 'chrome', reach: { channel: 'screen' }, grant: 'a world grant on the browser unit\'s screen channel', about: 'clicks, types and opens pages in your Chrome, signed in as you, with trusted input sites cannot tell from yours' },
]);

/**
 * Where a person gets each host (decision 2026-11-06, docs/capabilities.md § a muted row's next step). A phone
 * store's `url` is null while the app is not live there, and `status` says where it is instead
 * (deployments/clients/expo-mobile-app/store/SUBMIT.md): the list says so plainly and links nothing.
 */
export const HOST_APPS = Object.freeze({
    desktop: Object.freeze({ download: 'https://commandagi.com/download' }),
    // Public since 2026-11-23; scripts/release/publish-chrome.mjs ships each version.
    chrome: Object.freeze({ store: 'Chrome Web Store', url: 'https://chromewebstore.google.com/detail/nhhldapenlloiooabmhiigbogcjjapoa', status: 'listed' }),
    phone: Object.freeze({
        ios: Object.freeze({ store: 'App Store', url: null, status: 'in Apple\'s review' }),
        android: Object.freeze({ store: 'Google Play', url: null, status: 'in internal testing' }),
    }),
});

/**
 * A muted row's next step (decision 2026-11-06): what a person does so that the row can do its work. `missing` is
 * capabilityState's; `platform` is the person's (`ios`, `android` or another). → null when nothing is missing, else
 *   { step: 'phone-app', stores }        the phone's stores: the person's platform's one, or both on a computer
 *   { step: 'desktop-app', href }        the download page
 *   { step: 'chrome-extension', store }  the extension's store entry (its `url` null while it is not listed)
 *   { step: 'this-computer' }            the account's devices and hosts
 *   { step: 'connect', integration }     the integration's sheet
 * A host comes first: an integration cannot help a skill whose host is missing.
 */
export function nextStep(missing = [], { platform = null } = {}) {
    const host = missing.find(m => m.kind === 'host');
    if (host?.id === 'phone') {
        const one = HOST_APPS.phone[platform];
        return { step: 'phone-app', stores: one ? [one] : [HOST_APPS.phone.ios, HOST_APPS.phone.android] };
    }
    if (host?.id === 'chrome')
        return { step: 'chrome-extension', store: HOST_APPS.chrome };
    if (host?.id === 'this-computer')
        return { step: 'this-computer' };
    if (host)
        return { step: 'desktop-app', href: HOST_APPS.desktop.download };
    const integration = missing.find(m => m.kind === 'integration');
    return integration ? { step: 'connect', integration: integration.id } : null;
}

/** Whether a grant is in force at `now` (ms): not revoked, not expired, inside its hours (the platform's `inForce`). */
const inForce = (g, now) => !g.revokedAt && g.inForce !== false && !(typeof g.expiresAt === 'number' && g.expiresAt <= now) && !(g.expires && Date.parse(g.expires) <= now);
const onDrive = (folder, hostId) => typeof folder === 'string' && !!hostId && folder.startsWith(`local://${hostId}/`);

/**
 * The device capabilities that the standing grants of one principal reach (docs/capabilities.md § a device's
 * grant), each with the grant that reaches it. Pure.
 *
 *   grants     the grants it holds, each with `from`: 'platform' (GET /standing-grants/held) or the id of the host
 *              whose grants.json holds it (the host's GET /devices/grants)
 *   principal  `agent:<id>`
 *   hosts      { kind: 'desktop' | 'phone' | 'chrome', hostId?, unit?: { world, uid } }
 *
 * → Map device id → grant. A grant that is revoked, expired or outside its hours reaches nothing.
 */
export function grantsReach(grants = [], { principal, hosts = [], now = Date.now() } = {}) {
    const out = new Map();
    const held = grants.filter(g => g.principal === principal && inForce(g, now));
    const reaches = (d, host, g) => {
        if (d.reach.channel)
            return !!host.unit && typeof g.world === 'string' && g.world === host.unit.world && (!g.units?.length || g.units.includes(host.unit.uid)) && (!g.channels?.length || g.channels.includes(d.reach.channel));
        if (d.reach.files)
            return Array.isArray(g.files) && onDrive(g.folder, host.hostId);
        if (d.reach.code)
            return Array.isArray(g.code) && onDrive(g.folder, host.hostId);
        return !!host.hostId && g.from === host.hostId && typeof g.world === 'string' && !!g.world;
    };
    for (const d of DEVICE_CAPABILITIES)
        for (const host of hosts.filter(h => h.kind === hostKind(d.requires))) {
            const by = held.find(g => reaches(d, host, g));
            if (by) {
                out.set(d.id, by);
                break;
            }
        }
    return out;
}

/**
 * The Drive path that a pack's `equips` ref names: `ref` read against the folder of the pack's own `SKILL.md`
 * (`path`, its Drive path). null when it climbs above the drive's root. The platform composes by the same rule
 * (`withEquipped`, api-worker data/skills.ts).
 */
export function equipPath(path, ref) {
    const segs = String(path ?? '').split('/').filter(Boolean);
    segs.pop();
    for (const s of String(ref).split('/')) {
        if (!s || s === '.')
            continue;
        if (s === '..') {
            if (!segs.length)
                return null;
            segs.pop();
        }
        else
            segs.push(s);
    }
    return segs.length ? segs.join('/') : null;
}

const ID = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const unquote = s => s.replace(/^['"]|['"]$/g, '');

/**
 * The front matter of a SKILL.md (`---` lines at its top) and its body. YAML's subset that skills use: `key: value`,
 * inline lists `[a, b]` and block lists of `- item` lines. A file with none is all body.
 */
export function splitFront(text) {
    const s = String(text ?? '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
    const m = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(s);
    const front = {};
    if (!m)
        return { front, body: s.trim() };
    let last = null;
    for (const line of m[1].split('\n')) {
        const item = /^[ \t]*-[ \t]+(.*)$/.exec(line);
        if (item && last) {
            const v = unquote(item[1].trim());
            if (!Array.isArray(front[last]))
                front[last] = [];
            if (v)
                front[last].push(v);
            continue;
        }
        const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
        if (!kv)
            continue;
        const v = kv[2].trim();
        last = kv[1];
        front[last] = v === '' ? [] : v.startsWith('[') && v.endsWith(']') ? v.slice(1, -1).split(',').map(x => unquote(x.trim())).filter(Boolean) : unquote(v);
    }
    return { front, body: s.slice(m[0].length).trim() };
}

const FRONT = /^(﻿?)---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;

/**
 * A SKILL.md with one field of its front matter set, and every other line as it was written (the skill surface's one
 * edit). `value`: text, a list (written inline, `[a, b]`), or empty to remove the field. A field written as a block
 * list (`- item` lines) is replaced whole. A file with no front matter gets one.
 */
export function setFront(text, key, value) {
    const s = String(text ?? '').replace(/\r\n/g, '\n'), m = FRONT.exec(s);
    const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
    const said = empty ? null : Array.isArray(value) ? `${key}: [${value.join(', ')}]` : `${key}: ${String(value).replace(/\n+/g, ' ')}`;
    const out = [];
    let mine = false, done = false;
    for (const line of m ? m[2].split('\n') : []) {
        const kv = /^([A-Za-z0-9_-]+):/.exec(line);
        if (kv) {
            mine = kv[1] === key;
            if (mine) {
                if (said && !done) out.push(said);
                done = true;
                continue;
            }
        }
        else if (mine && /^[ \t]*-[ \t]+/.test(line))
            continue;
        out.push(line);
    }
    if (said && !done)
        out.push(said);
    const front = `---\n${out.join('\n')}\n---\n`;
    return m ? m[1] + front + s.slice(m[0].length) : `${front}\n${s}`;
}
/** A SKILL.md with its body (the instructions under the front matter) replaced. */
export function setBody(text, body) {
    const s = String(text ?? '').replace(/\r\n/g, '\n'), m = FRONT.exec(s);
    return `${m ? m[0] : ''}\n${String(body ?? '').trim()}\n`;
}

const list = v => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []);

/**
 * Read a SKILL.md: its name, description, tags, auto_apply, body, and its capability fields: `category` (one of
 * CATEGORIES), `requires` (hosts of HOSTS and integrations by id), `suggests` (integrations by id) and `equips` (refs to
 * other SKILL.md files, relative to this one: a role pack). `errors` names each field refused; a refused field reads as
 * absent. `integrations`, when given, is the set of integration ids a `requires` or `suggests` may name.
 */
export function readSkill(text, { integrations } = {}) {
    const { front, body } = splitFront(text);
    const errors = [];
    const one = k => (typeof front[k] === 'string' ? front[k] : '');
    let category = one('category').trim().toLowerCase();
    if (front.category !== undefined && !CATEGORIES[category]) {
        errors.push(`category: ${JSON.stringify(front.category)} is not one of ${CATEGORY_IDS.join(', ')}`);
        category = '';
    }
    const known = id => !integrations || (integrations.has ? integrations.has(id) : integrations.includes(id));
    const ids = (key, hosts) => {
        const out = [];
        for (const raw of list(front[key])) {
            const id = String(raw).trim().toLowerCase();
            if (hosts && HOSTS[id]) out.push(id);
            else if (!ID.test(id)) errors.push(`${key}: ${JSON.stringify(raw)} is not an id`);
            else if (!known(id)) errors.push(`${key}: ${JSON.stringify(raw)} is ${hosts ? `not a host (${HOST_IDS.join(', ')}) or ` : ''}an integration of the catalog`);
            else if (!out.includes(id)) out.push(id);
        }
        return out;
    };
    const requires = ids('requires', true);
    const suggests = ids('suggests', false).filter(id => !requires.includes(id));
    const equips = [];
    for (const ref of list(front.equips)) {
        if (/^[a-z]+:\/\//.test(ref) || ref.startsWith('/') || !/(^|\/)SKILL\.md$/.test(ref)) errors.push(`equips: ${JSON.stringify(ref)} is not a relative ref to a SKILL.md`);
        else if (!equips.includes(ref)) equips.push(ref);
    }
    const auto = one('auto_apply').toLowerCase();
    return {
        name: one('name').trim(),
        description: one('description').trim(),
        tags: list(front.tags).map(String),
        autoApply: auto === 'true' || auto === 'yes' || auto === '1',
        category: category || null,
        requires,
        suggests,
        equips,
        body,
        errors,
    };
}

/**
 * The skills an agent's `skills` list equips, in order, with the pack that brought each one: a pack first, then the
 * skills it equips (packs within packs too), each once. `library` maps a skill's address to its `equips` addresses.
 */
export function equippedSkills(skills, library = new Map()) {
    const out = new Map();
    const visit = (id, via) => {
        if (out.has(id))
            return;
        out.set(id, via);
        for (const inner of library.get(id) ?? [])
            visit(inner, via ?? id);
    };
    for (const id of skills ?? [])
        visit(id, null);
    return out;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Whether a connection serves this agent: its own, its account's, or an org's it belongs to (docs/services.md). */
function serves(conn, agent) {
    const o = conn.owner ?? {};
    return (o.type === 'agent' && o.id === agent.id) || (o.type === 'user' && o.id === agent.account) || (o.type === 'org' && (agent.orgs ?? []).includes(o.id));
}

/** Whether a host requirement is met by the hosts the agent can reach. */
function hostMet(host, hosts) {
    if (host === 'phone' || host === 'chrome')
        return hosts.some(h => h.kind === host && h.paired);
    return hosts.some(h => h.kind === 'desktop' && h.signedIn && (host === 'desktop' || h.here));
}

/**
 * A capability's state for one agent, with a plain reason.
 *
 *   capability  { kind: 'skill', id (its SKILL.md's address), name?, requires?, equips? }
 *               { kind: 'integration', id, label?, requires? }      a catalog row
 *               { kind: 'device', id, label?, requires }             a row of DEVICE_CAPABILITIES
 *   agent       { id, account, orgs?, skills? (the addresses its agent.tsx equips), grants? (device ids a standing
 *               grant of it reaches) }
 *   connections the account's connections: { integration, owner: { type: 'user'|'org'|'agent', id }, status }
 *   hosts       what the agent can reach: { kind: 'desktop', signedIn, here? }, { kind: 'phone', paired } and
 *               { kind: 'chrome', paired }
 *   library     a skill's address → its `equips` addresses (to see a skill a pack equips)
 *
 * Returns { state, reason, missing: [{ kind: 'host'|'integration', id }], suggested: [integration ids not connected],
 * via?: the pack that equips it }. An unmet requirement wins over equipped: an equipped skill whose integration is not
 * connected cannot do its work, and the list says what to connect.
 */
export function capabilityState(capability, { agent, connections = [], hosts = [], library = new Map() } = {}) {
    const mine = connections.filter(c => serves(c, agent));
    const connected = id => mine.some(c => c.integration === id && c.status === 'connected');
    const lapsed = id => !connected(id) && mine.some(c => c.integration === id);
    const missing = [];
    for (const r of list(capability.requires)) {
        if (HOSTS[r]) {
            if (!hostMet(r, hosts)) missing.push({ kind: 'host', id: r });
        }
        else if (capability.kind !== 'integration' && !connected(r)) missing.push({ kind: 'integration', id: r });
    }
    if (capability.kind === 'integration' && !connected(capability.id) && !missing.some(m => m.kind === 'host'))
        missing.push({ kind: 'integration', id: capability.id });
    const suggested = list(capability.suggests).filter(id => !connected(id));
    const done = (state, reason, extra = {}) => ({ state, reason, missing, suggested, ...extra });

    const host = missing.find(m => m.kind === 'host');
    const needs = missing.filter(m => m.kind === 'integration').map(m => m.id);
    const needed = () => {
        const parts = [];
        if (host) parts.push(`${HOSTS[host.id].label} ${host.id === 'phone' ? 'paired' : 'signed in'}`);
        for (const id of needs) parts.push(lapsed(id) ? `${id} connected again (its sign-in ended)` : `${id} connected`);
        return `needs ${parts.join(' and ')}`;
    };
    const equippedBy = capability.kind === 'skill' ? equippedSkills(agent.skills, library) : new Map();
    const equipped = equippedBy.has(capability.id);
    const via = equipped ? equippedBy.get(capability.id) : null;
    const extra = equipped ? { equipped: true, ...(via ? { via } : {}) } : {};

    if (host)
        return done(HOSTS[host.id].state, needed(), extra);
    if (needs.length)
        return done('needs-connection', needed(), extra);
    if (capability.kind === 'integration') {
        const n = mine.filter(c => c.integration === capability.id && c.status === 'connected').length;
        return done('connected', `connected: ${plural(n, 'account', 'accounts')}`);
    }
    if (capability.kind === 'device')
        return (agent.grants ?? []).includes(capability.id)
            ? done('connected', 'a standing grant of this agent reaches it')
            : done('available', `${HOSTS[capability.requires].label} is reachable; a standing grant gives it to this agent`);
    if (equipped)
        return done('equipped', via ? 'equipped by its role pack' : 'equipped', extra);
    return done('available', 'ready to equip');
}
