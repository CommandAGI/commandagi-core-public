/**
 * Settings, VS Code style: plain `settings.json` files (comments and trailing commas allowed) at every level, merged
 * broad → specific in the settings order (scopes.js): defaults → global → the account chain → user → every folder from
 * the focused pane's drive root down to its folder (its `.commandagi/settings.json`), the nearest winning. `"[.ext]": { ... }` blocks override settings for one
 * file extension, like VS Code's language overrides. The merge reports and skips a bad value or unknown key; it is
 * never fatal, because one broken file must not stop the app. Nothing here is secret. No setting grants authority to
 * reach hardware by itself: `threads.agentControl` only says whether an account's own act of starting a thread also
 * grants its agent.
 */
import { settingsOrder, levelOf } from './scopes.js';
import { parseAddress, SCHEMES } from './addresses.js';
import { checkKeybindings } from './keybindings.js';
import { TIMELINE_FILTERS } from './task-timeline.js';
import { CLI_IDS, SANDBOXES, SIGN_IN_NAME, SIGN_IN_BROWSER, usagePolicyOk } from './agent-clis.js';
import { PLAN_IDS, planEntryOk } from './agent-cost.js';
import { ACCOUNT_ID } from './services.js';
import { programmesOk, PROGRAMMES_DESCRIBE } from './programmes.js';
import { grantsOk, GRANTS_DESCRIBE, GRANTS_DEFAULT, budgetOk, BUDGET_DESCRIBE, BUDGET_DEFAULT, surgeOk, SURGE_DESCRIBE, SURGE_DEFAULT, watchOk, WATCH_DESCRIBE, boundsOk, BOUNDS_DESCRIBE } from './signup-promo.js';
/** An agent's id as the platform names it (an `agents` row id), and an integration's catalog id. */
const AGENT_KEY = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,99}$/;
const INTEGRATION_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
import { PROVIDERS } from './web-search/providers.js';
import { MODELS as SYSTEM_ONE_MODELS } from './system-one.js';
import { traceJudgeOk, TRACE_JUDGE_DEFAULTS } from './trace-judge.js';
import { POSTAL_PROVIDERS, POSTAL_ADDRESS, addressIssues } from './postal-operations.js';
import { assemblyHouseOk, ASSEMBLY_HOUSES } from './assembly-house.js';
import { searchExcludeOk, SEARCH_EXCLUDE_DESCRIBE, SEARCH_EXCLUDE_DEFAULT } from './search-exclude.js';
import { modelFloorOk, MODEL_FLOOR_DESCRIBE } from './model-floor.js';
import { KERNEL_NAMES, KERNEL_PLACES, kernelPlaces, validPlaces } from './kernels.js';
import { validateAddress } from './shipping.js';
import { RAIL_PINS_DEFAULT, APP_SORTS, APP_SCOPES } from './sidebar.js';
import { salesSettingOk, SALES_SETTING_DESCRIBE } from './company-sales.js';
import { policyTableOk, PRICE_PROTECTION_DEFAULTS, PRICE_PROTECTION_DESCRIBE } from './price-protection.js';
const plain = o => !!o && typeof o === 'object' && !Array.isArray(o);
const oneOf = values => ({ check: v => values.includes(v), describe: values.map(v => JSON.stringify(v)).join(' | '), choices: values });
/** The workbench every client opens and compares versions with: production. A development host names another in `host.workbenchUrl`. */
export const PRODUCTION_WORKBENCH_URL = 'https://commandagi.com';
const bool = { check: v => typeof v === 'boolean', describe: 'true | false' };
const editorId = { check: v => v === null || (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(v)), describe: 'an editor id, or null for the built-in default' };
/** What a new tab shows: an app id (a built-in view or a bundled app), or "editor:<editor id>" — a new, unnamed
 * document in that editor. The workbench checks the ids against its apps when it opens a tab, not here. */
const newTab = { check: v => typeof v === 'string' && /^([a-z0-9][a-z0-9-]{0,47}|editor:[a-z0-9][a-z0-9-]{0,47}(:(\.[a-z0-9]{1,16}){1,2})?)$/.test(v), describe: 'an app id (files: the file viewer with no file chosen, world, devices, simulator, or a bundled app such as sheets), "editor:<editor id>" for a new document, or "editor:<editor id>:<ext>" for a new document of another kind it starts (editor:3d:.cam.tsx)' };
function shipFromOk(v) {
    try {
        const a = validateAddress(v, 'shipping.from');
        return Object.keys(v).every(k => k in a) && ['name', 'line1', 'city', 'postal'].every(k => a[k]);
    } catch { return false; }
}
const ALL = ['global', 'user', 'folder'], NOT_FOLDER = ['global', 'user'];
const str = max => ({ check: v => typeof v === 'string' && v.length > 0 && v.length <= max, describe: `a text of at most ${max} characters` });
const optStr = max => ({ check: v => v === null || (typeof v === 'string' && v.length > 0 && v.length <= max), describe: `null or a text of at most ${max} characters` });
const seconds = { check: v => Number.isInteger(v) && v >= 30 && v <= 7 * 86400, describe: 'whole seconds from 30 to 604800' };
const strings = { check: v => Array.isArray(v) && v.length <= 200 && v.every(x => typeof x === 'string' && x.length <= 200), describe: 'a list of texts' };
const map = check => ({ check: v => plain(v) && Object.keys(v).length <= 500 && Object.values(v).every(check), describe: 'an object' });
/** The host's supervisor over its threads' task loops (agent-supervisor.mjs): every field optional, and nothing else. */
const supervisorOk = v => plain(v) && Object.keys(v).every(k => ['refill', 'plan', 'everyMin', 'tasksPerRound', 'maxItems', 'reap'].includes(k))
    && (v.refill === undefined || typeof v.refill === 'boolean')
    && (v.plan === undefined || (typeof v.plan === 'string' && v.plan.length > 0 && v.plan.length <= 300))
    && (v.everyMin === undefined || (Number.isInteger(v.everyMin) && v.everyMin >= 1 && v.everyMin <= 1440))
    && (v.tasksPerRound === undefined || (Number.isInteger(v.tasksPerRound) && v.tasksPerRound >= 1 && v.tasksPerRound <= 16))
    && (v.maxItems === undefined || (Number.isInteger(v.maxItems) && v.maxItems >= 1 && v.maxItems <= 8))
    && (v.reap === undefined || typeof v.reap === 'boolean');
const SUMMARIZE_MODELS = SYSTEM_ONE_MODELS.filter(m => m.tasks.includes('summarize')).map(m => m.id);
/** The computer-use agents an account can pick (packages/runtime/local-host/cua/harnesses/<name>.mjs; docs/computer-use.md § the product agent). */
export const COMPUTER_AGENTS = ['computer', 'jev-table', 'jev-table-vision', 'jev-table-guarded', 'speculative', 'skills', 'frozen', 'grounding', 'router', 'router-jev', 'router-llm', 'system-one', 'baseline'];
/** The chains a contract's pin is anchored on, and the assurance classes (`AnchorRail`, `AnchorAssuranceClass` in @commandagi/core). */
const ANCHOR_RAILS = ['solana', 'evm', 'bitcoin'], ANCHOR_ASSURANCE = ['optional', 'required'];
const SHELLS = ['serverless', 'bash', 'zsh', 'fish', 'sh', 'powershell'];
const addressIn = (v, schemes) => { try {
    return schemes.includes(parseAddress(v).scheme);
}
catch {
    return false;
} };
const cleanRelative = p => typeof p === 'string' && p.length > 0 && p.length <= 512 && !p.startsWith('/') && !p.split('/').some(s => !s || s === '.' || s === '..');
/** A drive's public name: a mount's own `name`, else the folder's own (docs/addresses.md § drives a device offers). */
export const mountName = m => typeof m?.name === 'string' && m.name ? m.name : typeof m?.dir === 'string' ? m.dir.replace(/\/+$/, '').split('/').pop() : typeof m?.connector === 'string' ? m.connector.split('/').pop().replace(/\.connector\.(?:[jt]sx|py|rs)$/i, '') : '';
/** A connector a host mount names: an address (`cloud://home/user-commandagi/global/connectors/x.connector.tsx`, `local://…`) or an absolute path of a `.connector.tsx` (docs/namespace.md § connectors). */
const CONNECTOR_REF = v => typeof v === 'string' && v.length <= 2048 && /\.connector\.(?:[jt]sx|py|rs)$/i.test(v) && (/^(?:cloud|local):\/\//.test(v) || v.startsWith('/'));
const MOUNT_NAME = /^[A-Za-z0-9._-]{1,64}$/;
const inHome = v => addressIn(v, ['cloud']) && /^cloud:\/\/home\//.test(v);
/**
 * One pair of `host.sync` or `browser.sync`: a folder of this computer (of this browser's storage) and the copy it
 * syncs with (docs/sync.md § the runner).
 */
const patternOk = p => typeof p === 'string' && p.length > 0 && p.length <= 256 && !p.split('/').some(s => s === '..');
const patternsOk = v => v === undefined || (Array.isArray(v) && v.length <= 200 && v.every(patternOk));
/** A host pair may be a working tree (docs/sync.md § a working tree): `tree`, with its `secret` patterns. What it leaves out is the folder's ignore files (§ the ignore file), never a setting. */
const TREE_KEYS = ['tree', 'secret'];
/**
 * Why one pair is refused, or null: a refused pair is that pair alone, named with its reason, and the list keeps the
 * others (`items`: on 2026-11-13 two pairs that kept a removed key refused the whole list, and every pair of the host
 * stopped, saying nothing).
 */
const syncPairOf = (folder, copies, extra = []) => p => {
    if (!plain(p))
        return 'a pair is an object { "folder", "with", … }';
    const unknown = Object.keys(p).filter(k => !['folder', 'with', 'scope', 'media', ...extra].includes(k));
    if (unknown.length)
        return `${unknown.map(k => JSON.stringify(k)).join(', ')} is not a key of a pair${unknown.includes('exclude') ? ' (what a copy leaves out is the folder\'s .commandagiignore, docs/sync.md § the ignore file)' : ''}`;
    if (!addressIn(p.folder, [folder]))
        return `"folder" must be a ${folder}:// address`;
    if (!copies(p.with))
        return `"with" must be ${folder === 'local' ? 'a cloud://home/<account>/… or local:// address' : 'a cloud://home/<account>/… address'}`;
    if (!(p.scope === undefined || (Array.isArray(p.scope) && p.scope.length <= 200 && p.scope.every(cleanRelative))))
        return '"scope" must be a list of at most 200 paths in the folder';
    if (!(p.media === undefined || typeof p.media === 'boolean'))
        return '"media" must be true or false';
    if (!(p.tree === undefined || typeof p.tree === 'boolean'))
        return '"tree" must be true or false';
    if (!patternsOk(p.secret))
        return '"secret" must be a list of names or paths';
    if (p.secret !== undefined && p.tree !== true)
        return '"secret" needs "tree": true';
    return null;
};
const syncPairProblem = syncPairOf('local', w => addressIn(w, ['local']) || inHome(w), TREE_KEYS), browserPairProblem = syncPairOf('browser', inHome);
/** A list setting whose entries are refused one by one (`items`): the list's shape, and why one entry is refused. */
const pairList = (max, problem) => ({ check: v => Array.isArray(v) && v.length <= max && v.every(p => !problem(p)), items: { list: v => Array.isArray(v) && v.length <= max, problem } });
const providerList = { check: v => Array.isArray(v) && v.length <= 64 && new Set(v).size === v.length && v.every(x => PROVIDERS.some(p => p.id === x)), describe: 'a list of web search provider ids (web_providers lists them), each once' };
/**
 * How the levels of one setting combine (old commandagi's org_settings rules, now declared per setting):
 *   default  the most specific level that sets it wins (every workbench setting);
 *   cap      a number bounded by every other level: the own value is the most specific level that is not a folder
 *            (or the default when it sets none), lowered by any value another level sets — an organisation caps its
 *            members, and a folder, which anyone may hand you, can lower the value and never raise it;
 *   floor    a privacy floor: true when any level sets true (the most private wins); a narrower level cannot undo it;
 *   entries  an object merged key by key, broad → specific (per-kind editor choices, library pins, view configs).
 */
export const MERGE_RULES = ['default', 'cap', 'floor', 'entries'];
/** Value checks for settings an app contributes (defineSettings). */
export const settingTypes = Object.freeze({ oneOf, bool });
/** An IPv4 or IPv6 address, or a range of them (`192.168.1.40`, `192.168.1.0/24`, `fd00::/8`): what `ip rule` takes. */
export function cidrOk(v) {
    if (typeof v !== 'string') return false;
    const [a, bits, ...rest] = v.split('/');
    if (rest.length || (bits !== undefined && !/^\d{1,3}$/.test(bits))) return false;
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
    if (v4) return v4.slice(1).every(x => Number(x) <= 255) && (bits === undefined || Number(bits) <= 32);
    const halves = a.toLowerCase().split('::');
    if (halves.length > 2 || !/^[0-9a-f:]+$/i.test(a)) return false;
    const groups = halves.flatMap(h => h ? h.split(':') : []);
    if (!groups.every(g => /^[0-9a-f]{1,4}$/.test(g)) || (halves.length === 2 ? groups.length > 7 : groups.length !== 8)) return false;
    return bits === undefined || Number(bits) <= 128;
}
/** A host name (`printer.local`, `moonraker.lan`): its last label is not all digits, so a mistyped address is not one. */
export function hostNameOk(v) {
    if (typeof v !== 'string' || v.length > 253) return false;
    const labels = v.replace(/\.$/, '').split('.');
    return labels.every(l => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(l)) && !/^\d+$/.test(labels.at(-1));
}
/**
 * The settings commandagi knows. levels: which realization levels may set it. perExtension: allowed inside "[.ext]".
 * Apps add theirs with defineSettings, keyed "<app id>.<name>". It has no prototype: a key read from a file is looked
 * up here, and `constructor` or `__proto__` must find nothing.
 */
export const SETTINGS = {
    __proto__: null,
    'workbench.theme': { ...oneOf(['dark', 'light', 'system']), default: 'dark', levels: ALL, title: 'Colour theme' },
    'workbench.scale': { ...oneOf([0.9, 1, 1.1, 1.25]), default: 1, levels: ALL, title: 'Interface size (desktop app)' },
    'workbench.newTab': { ...newTab, default: 'files', levels: ALL, title: 'What a new tab shows' },
    'workbench.newTab.model': { check: v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/.test(v), describe: 'a catalog model id that phrases the new tab\'s suggestions', default: 'claude-haiku-4-5', levels: ALL, title: 'The model that phrases the new tab\'s suggestions' },
    // One sort for every Home's list (docs/home.md § the sort): a person who reads by date reads every app so; a folder
    // that wants another order says so at its level.
    'workbench.home.sort': { ...oneOf(['name', 'created', 'updated']), default: 'name', levels: ALL, title: 'How an app\'s Home sorts its list (name: A–Z, created, updated)' },
    // The left dock's lists (sidebar.js, docs/regions.md § rail pins, § the Apps tab, § the Connections tab): a person's
    // own layout, so no folder sets them. Ids the workbench does not know are dropped when it reads them.
    'workbench.rail.pins': { ...strings, default: [...RAIL_PINS_DEFAULT], levels: NOT_FOLDER, title: 'The apps pinned on the rail as circles, in order (app ids)' },
    'workbench.apps.order': { ...strings, default: [], levels: NOT_FOLDER, title: 'The order of the Apps tab (app ids first, the rest after them)' },
    'workbench.apps.hidden': { ...strings, default: [], levels: NOT_FOLDER, title: 'The apps the Apps tab hides outside its edit mode (app ids)' },
    'workbench.apps.filters': { check: v => plain(v) && Object.keys(v).length <= 500 && Object.values(v).every(f => plain(f) && Object.keys(f).every(k => k === 'sort' || k === 'scope') && (f.sort === undefined || APP_SORTS.includes(f.sort)) && (f.scope === undefined || APP_SCOPES.includes(f.scope))), describe: `an object of app id → { sort: ${APP_SORTS.map(v => JSON.stringify(v)).join(' | ')}, scope: ${APP_SCOPES.map(v => JSON.stringify(v)).join(' | ')} }`, default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'How the Apps tab sorts and filters each app\'s recent files (app id → sort, scope)' },
    'workbench.connections.order': { ...strings, default: [], levels: NOT_FOLDER, title: 'The order of the Connections tab (integration ids first, the rest after them)' },
    'workbench.connections.hidden': { ...strings, default: [], levels: NOT_FOLDER, title: 'The connection types the Connections tab hides outside its edit mode (integration ids)' },
    // Key remapping (core/keybindings.js): { command id: "Mod+K" | ["Mod+K", "F6"] | null }, merged key by key. Like every
    // setting it follows the levels, a project's included: a project may remap keys for itself (the most specific wins).
    'workbench.keybindings': { check: checkKeybindings, describe: 'an object of command id → a key combination ("Mod+Shift+K"), a list of them, or null for none', default: {}, levels: ALL, merge: 'entries', title: 'Keyboard shortcuts (command → keys)' },
    // Dashboards (core/dashboards.js): a new tab opens this dashboard (a template id from dashboards/<id>.dashboard.tsx, or a
    // project path) instead of what workbench.newTab names; its parameters start from dashboards.parameters, per dashboard id.
    'dashboards.default': { check: v => v === null || (typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(v) && !v.includes('..')), describe: 'null, or a dashboard id (dashboards/<id>.dashboard.tsx) or a project path ending .dashboard.tsx', default: null, levels: ALL, title: 'The dashboard a new tab opens (null: what workbench.newTab shows)' },
    'dashboards.parameters': { ...map(v => plain(v) && Object.keys(v).length <= 24 && Object.values(v).every(x => typeof x === 'string' || typeof x === 'number')), default: {}, levels: ALL, merge: 'entries', title: 'Starting values for dashboard parameters (dashboard id, then parameter, then value)' },
    'explorer.openFiles': { ...oneOf(['tab', 'split', 'here']), default: 'tab', levels: ALL, title: 'Opening a file opens it in a new tab, beside the focused pane, or in it' },
    'editor.default': { ...editorId, default: null, levels: ALL, perExtension: true, title: 'The editor files open in' },
    // An assembly house's rules for a board's parts (assembly-house.js, docs/eda-board-rules.md § assembly-house rules): the EDA part picker and placer refuse a part outside them.
    'eda.assemblyHouse': { check: assemblyHouseOk, describe: `null (no rules), or { house: ${Object.keys(ASSEMBLY_HOUSES).map(h => JSON.stringify(h)).join(' | ')}, basicOnly: true | false, minPackage: the smallest chip size ("0603"), handSolder: true | false }; a field left out comes from the house's set`, default: null, levels: ALL, title: 'Assembly-house rules for a board\'s parts (basic library, smallest package, hand-solder)' },
    'world.quality': { ...oneOf(['realistic', 'fast']), default: 'realistic', levels: ALL, title: '3D rendering quality' },
    'world.walls': { ...bool, default: true, levels: ALL, title: 'Draw the walls of a world\'s space' },
    // What an account (or a folder) is about: the worlds its suggestions lead with — the new tab's first tiles and the
    // devices app's first hint (docs/suggestions.md § the new tab). CommandAGI's global settings lead with robot simulation.
    'suggestions.lead': { check: v => Array.isArray(v) && v.length <= 8 && v.every(x => typeof x === 'string' && addressIn(x, SCHEMES)), describe: 'a list of world addresses (cloud://…/world.tsx, local://…/world.tsx)', default: [], levels: ALL, title: 'The worlds suggestions lead with' },
    'updates.check': { ...bool, default: true, levels: NOT_FOLDER, title: 'Check for updates' },
    // The run replay's speed review and its code and log panes (editors/run.js, docs/testing.md § test review): one
    // person's own choice, never a folder's.
    'review.rate': { ...oneOf([1, 2, 4, 8]), default: 4, levels: NOT_FOLDER, title: 'The speed review\'s rate (times real time)' },
    'review.dwell': { ...oneOf([0, 2, 5, 10]), default: 0, levels: NOT_FOLDER, title: 'The seconds the speed review holds at each remark and pin (0: it passes them as captions)' },
    'review.wrap': { ...bool, default: false, levels: NOT_FOLDER, title: 'Wrap long lines in the run replay\'s code and log panes' },
    // First-run guides (workbench guides.js, docs/regions.md § guides): one person's own choice, never a folder's.
    'guides.enabled': { ...bool, default: true, levels: NOT_FOLDER, title: 'Show a short guide the first time you open a surface' },
    'guides.seen': { ...map(v => Number.isInteger(v) && v >= 0 && v <= 1000), default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'The guides you have seen (guide id → its version; 0 shows it again)' },
    // Account settings. On the cloud an account's chain is cloud/global → cloud/<owner accounts, root first> →
    // cloud/<account>, one file per level. Local levels may set them too.
    'workbench.locale': { ...optStr(35), default: null, levels: NOT_FOLDER, title: 'Interface language (BCP-47); null follows the browser' },
    'workbench.timezone': { ...optStr(64), default: null, levels: NOT_FOLDER, title: 'Time zone (IANA); null follows the device' },
    'workbench.highContrast': { ...bool, default: false, levels: ALL, title: 'High-contrast colours' },
    // How a measured quantity is written (owner, 2026-11-21): 77497050000 mm³ is unreadable; engineering notation
    // (77.497E9, the exponent a multiple of 3) is the default. A folder may choose its own (a lab's convention).
    'workbench.numberNotation': { ...oneOf(['engineering', 'scientific', 'plain']), default: 'engineering', levels: ALL, title: 'How measured quantities are written: engineering (77.5E9), scientific (7.75E10) or plain (77,497,050,000)' },
    // A consumer sees what a file is, not its code (owner, 2026-11-06): file names without their extensions, no "open as
    // code" and no </> toggle. Developer mode shows full names and the code affordances (docs/regions.md § file names).
    // One person's choice, never a folder's.
    'workbench.developerMode': { ...bool, default: false, levels: NOT_FOLDER, title: 'Developer mode: full file names (Blake.brand.tsx) and the code of each document' },
    'files.openInNewTab': { ...bool, default: false, levels: NOT_FOLDER, title: 'Open a file in a new tab instead of the current view' },
    'terminal.defaultShell': { ...map(v => SHELLS.includes(v)), default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'Shell per platform (linux, macos, windows) on a connected computer' },
    'terminal.pinnedComputers': { ...strings, default: [], levels: NOT_FOLDER, title: 'Computers pinned to the terminal launcher' },
    'agent.voice': { ...str(64), default: 'marin', levels: NOT_FOLDER, title: 'The voice new agents speak with' },
    'agent.replyLanguage': { ...str(35), default: 'auto', levels: NOT_FOLDER, title: 'The language agents reply in ("auto" follows the interface)' },
    'agent.model': { ...optStr(200), default: null, levels: NOT_FOLDER, title: 'Default model for new agents (a model id or route:<family>)' },
    'agent.effort': { ...optStr(32), default: null, levels: NOT_FOLDER, title: 'Default reasoning effort for that model' },
    'agent.routePriorities': { check: v => v === null || plain(v), describe: 'null or an object of routing priorities', default: null, levels: NOT_FOLDER, title: 'Routing priorities when the model is a route' },
    // Threads, as old commandagi started them: recording on (threads.recording defaulted true), and the thread's agent
    // made its operator by the account that started it (a standing grant here, docs/devices.md § threads). The host
    // never reads authority settings from a project folder, which anyone may hand you.
    'threads.recordMedia': { ...bool, default: true, levels: ALL, title: 'Record the video and audio of a thread\'s devices into its run (commands, replies and states are always recorded)' },
    'threads.agentControl': { ...bool, default: true, levels: NOT_FOLDER, title: 'Starting a thread in a physical world grants its agent standing control of that world\'s units until the thread closes' },
    'threads.agent': { check: v => typeof v === 'string' && /^agent:[A-Za-z0-9._@-]{1,64}$/.test(v), describe: 'agent:<name>', default: 'agent:mcp', levels: NOT_FOLDER, title: 'The agent a new thread\'s grant names on a local host (the MCP relay speaks as agent:mcp unless told otherwise); on the hosted site it is the account\'s default agent' },
    // Agent CLIs on this computer (docs/agent-clis.md): which of the person's own subscriptions take a thread's turns. The
    // route is a preference any level may state; an instance's model is its agent.tsx's. Which sign-in of this computer
    // an instance runs on is the person's own binding (user level only: a sign-in is this computer's, never a folder's
    // or the platform's). What a CLI's own tools may do is authority (a files grant names its principal), and turning
    // the sandbox of its scripts off is the account's choice, never a project's.
    'agents.route': { check: v => Array.isArray(v) && v.length > 0 && v.length <= CLI_IDS.length && v.every(x => CLI_IDS.includes(x)) && new Set(v).size === v.length, describe: `a list of ${CLI_IDS.map(x => JSON.stringify(x)).join(', ')} in the order to prefer`, default: [...CLI_IDS], levels: ALL, title: 'The agent CLIs a thread with an automatic agent uses, in the order to prefer' },
    'agents.routing': { ...oneOf(['order', 'headroom']), default: 'order', levels: ALL, title: 'How an automatic agent is picked: the first in the route with room left on its plan, or the one with the most left' },
    'agents.signIns': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => /^[a-z0-9][a-z0-9-]{0,79}$/.test(k)) && Object.values(v).every(x => typeof x === 'string' && SIGN_IN_NAME.test(x)), describe: 'an object of agent instance id → the name of a sign-in on this computer (commandagi agents signin <name> --cli <harness>)', default: {}, levels: ['user'], merge: 'entries', title: 'The sign-in of this computer each agent instance runs its CLI on (an instance with none uses the CLI\'s own default sign-in)' },
    // An agent on an API route bills one of this computer's service accounts (docs/agent-clis.md § the key). Which one is
    // the person's own binding too, and user level only for the same reason: the key is this computer's, so agent.tsx
    // stays shareable. A turn never moves to another account (a turn cannot be repeated).
    'agents.routeAccounts': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => /^[a-z0-9][a-z0-9-]{0,79}$/.test(k)) && Object.values(v).every(x => typeof x === 'string' && ACCOUNT_ID.test(x)), describe: 'an object of agent instance id → a service account ("openrouter/work")', default: {}, levels: ['user'], merge: 'entries', title: 'The service account each agent on an API route bills (an instance with none uses the first enabled account of the route\'s service that holds its key)' },
    // Which connected account of an integration each agent acts as (docs/services.md § an agent's account): the person's
    // binding, user level like the route accounts. A call that names an account still acts as that one; a bound agent's
    // unnamed call acts as its binding, never the provider's default; a binding to an account that is gone refuses.
    // The least an agent must run to use a connected account (docs/services.md § an account's model floor;
    // model-floor.js): set by the account that holds the connection and the accounts above it, never a folder.
    'connections.modelFloor': { check: modelFloorOk, describe: MODEL_FLOOR_DESCRIBE, default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'The least an agent must run to use a connected account, per account (its connection id), per integration (gmail, slack) or for every one (*): a model and an effort it must match or exceed; the most specific key wins; a person runs no model and is not held' },
    'agents.integrationAccounts': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => AGENT_KEY.test(k)) && Object.values(v).every(m => plain(m) && Object.keys(m).length <= 100 && Object.keys(m).every(k => INTEGRATION_KEY.test(k)) && Object.values(m).every(x => typeof x === 'string' && x.length > 0 && x.length <= 100)), describe: 'an object of agent id → an object of integration id → a connection id ({ "<agent>": { "slack": "<connection id>" } })', default: {}, levels: ['user'], merge: 'entries', title: 'The connected account each agent acts as, per integration (an agent with none acts as the integration\'s default account)' },
    'agents.routeBudgets': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => /^[a-z0-9][a-z0-9-]{0,79}$/.test(k)) && Object.values(v).every(x => typeof x === 'number' && Number.isFinite(x) && x > 0), describe: 'an object of agent instance id → USD a day', default: {}, levels: ['user'], merge: 'entries', title: 'The most each agent on an API route may spend in a day (from local midnight; a turn at or over it is refused; an instance with none is bounded only by its route\'s key)' },
    // What a sign-in costs (docs/agents.md § an agent's cost and work): its plan, declared once with the sign-in, since
    // the CLI's own word (max, pro) can name more than one price; and whether work CommandAGI never sees shares it.
    'agents.plans': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => SIGN_IN_NAME.test(k)) && Object.values(v).every(planEntryOk), describe: `an object of sign-in name (or <cli>-default for a CLI's default sign-in) → { "plan": ${PLAN_IDS.map(x => JSON.stringify(x)).join(' | ')}, "shared"?: who or what else uses the sign-in }`, default: {}, levels: ['user'], merge: 'entries', title: 'The plan each sign-in of this computer is on, and whether your own use shares it (an agent on a shared sign-in is charged only for what its own turns used)' },
    // The bounds of a thread's agent members (docs/agent-clis.md § a thread's agent members): parallel turns on one
    // sign-in share its plan, so how many run at once is this computer's person's choice per sign-in, as the binding is.
    // The tasks app's timeline view (docs/formats.md § the timeline view): the filters a folder of tasks keeps, and the thread whose tasks stream it draws.
    'tasks.timeline': { check: v => plain(v) && Object.keys(v).every(k => k === 'thread' || k === 'you' || TIMELINE_FILTERS.includes(k)) && TIMELINE_FILTERS.every(k => v[k] === undefined || (Array.isArray(v[k]) && v[k].length <= 100 && v[k].every(x => typeof x === 'string' && x.length > 0 && x.length <= 200))) && (v.thread === undefined || (typeof v.thread === 'string' && v.thread.length > 0 && v.thread.length <= 500)) && (v.you === undefined || typeof v.you === 'boolean'), describe: 'an object: status, label, member and host (lists of words the timeline view keeps), thread (the path of the thread\'s run.json whose tasks stream it draws) and you (true: the waiting lane shows only what waits on the signed-in person)', default: {}, levels: ALL, title: 'The tasks timeline view\'s filters and thread' },
    'agents.signInBrowser': { check: v => v === null || (typeof v === 'string' && SIGN_IN_BROWSER.test(v)), describe: 'null (the system\'s default browser), or a browser: chrome, firefox, edge, brave, chromium, safari, or a program\'s name or path', default: null, levels: ['user'], title: 'The browser an agent CLI\'s login opens when you run `commandagi agents signin` on this computer (`--browser <name>` for one sign-in)' },
    'agents.concurrency': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.keys(v).every(k => SIGN_IN_NAME.test(k)) && Object.values(v).every(x => Number.isInteger(x) && x >= 1 && x <= 16), describe: 'an object of sign-in name (or a CLI\'s word, claude | codex | gemini, for its default sign-in) → the most turns at once on it (1 to 16)', default: {}, levels: ['user'], merge: 'entries', title: 'How many turns of agent members run at once on each sign-in of this computer, over all its threads (1 when not named)' },
    'agents.routedReview': { check: v => plain(v) && (v.sample === undefined || (typeof v.sample === 'number' && v.sample >= 0 && v.sample <= 1)) && (v.paths === undefined || (Array.isArray(v.paths) && v.paths.length <= 100 && v.paths.every(x => typeof x === 'string' && x.length > 0 && x.length <= 200))), describe: 'an object: sample (0 to 1, the share of routed members\' done tasks a login member reviews beside the sensitive ones) and paths (more path parts whose change is always reviewed)', default: { sample: 0.2 }, levels: NOT_FOLDER, title: 'Which routed members\' done tasks a login member reviews' },
    'agents.hostConcurrency': { check: v => Number.isInteger(v) && v >= 1 && v <= 64, describe: 'a whole number from 1 to 64', default: 4, levels: NOT_FOLDER, title: 'The most turns of agent members this computer runs at once, over all its threads' },
    // The supervisor this host runs over its threads' task loops (docs/agent-clis.md § the supervisor a host runs):
    // it revives a loop that stopped without a person's stop, refills a thread's empty queue from a docs/next.md, and
    // reaps a loop with no member of this host. Refill writes task files, so it is off until a person turns it on.
    'agents.supervisor': { check: supervisorOk, describe: 'an object: refill (true to write tasks from a docs/next.md), plan (the docs/next.md, a path in the mounted folder or an address; default docs/next.md there), everyMin (1 to 1440), tasksPerRound (1 to 16), maxItems (1 to 8), reap (false turns reaping off)', default: {}, levels: NOT_FOLDER, title: 'The supervisor this computer runs over its threads\' task loops: revive a loop nobody stopped, refill an empty queue from docs/next.md (off unless refill is true), reap an orphan loop' },
    // A sign-in kept in the account (docs/agent-clis.md § a sign-in kept in the account): written by
    // `commandagi agents signin <name> --save-to-account | --from-account`; a turn on one takes its lease first.
    'agents.accountSignIns': { check: v => Array.isArray(v) && v.length <= 200 && v.every(x => typeof x === 'string' && /^(claude-code|codex|gemini-cli|qwen-code)\//.test(x) && SIGN_IN_NAME.test(x.slice(x.indexOf('/') + 1))), describe: 'a list of "<harness>/<sign-in name>" (claude-code/jacob@example.com, claude-code/claude-max-personal)', default: [], levels: ['user'], title: 'The sign-ins of this computer kept in the account: each turn on one takes its lease, restores its credential files and writes back what the CLI refreshed' },
    // How much of each sign-in's plan the account lets its agents use (docs/agent-clis.md § the usage policy): set at the
    // account level so cloud turns obey it too; a folder anyone may hand you cannot lift a cap. Entries merge key by
    // key, so the user level adds a sign-in's own cap to the account's globs.
    'agents.usagePolicy': { check: usagePolicyOk, describe: 'an object of sign-in name or glob (claude-*, codex-*; `<cli>-default` is a CLI\'s default home) → { "weekly"?: 0…1, "fiveHour"?: 0…1 }, each the fraction of that window\'s usage at or over which the sign-in gets no turn', default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'How much of each agent CLI sign-in\'s plan its agents may use: a sign-in at or over its cap (weekly, fiveHour) gets no turn; the most specific name or glob wins' },
    // The outbound guard of outreach by email (docs/outreach.md § compliance; outreach-compliance.js says what each field
    // is): the sender, its postal address, the opt-out page and the sending domains' warm-up. The user level only: a
    // folder anyone may hand you never names a sender or lifts a cap.
    'outreach.compliance': { check: v => v === null || plain(v), describe: 'null, or { sender, postalAddress, contact, unsubscribeUrl, secretEnv, suppressionsUrl?, domains: { <domain>: { dkimSelector, warmupStart, perDay, minIntervalSeconds? } } }', default: null, levels: ['user'], title: 'Who sends outreach by email, from which postal address and domains, with which opt-out page' },
    // Sending a conversation to a model's publisher is the account's choice, never a project's (docs/system-one.md).
    'agents.handoverDigest': { check: v => v === null || SUMMARIZE_MODELS.includes(v), describe: `null, or one of ${SUMMARIZE_MODELS.map(x => JSON.stringify(x)).join(', ')}`, default: null, levels: NOT_FOLDER, title: 'The summarize model that writes a digest of a long thread\'s older messages for an agent CLI that joins it (your own key pays; the messages go to the model\'s publisher); null: the older messages are cut' },
    // The trace judge sends a thread's events to a model's publisher and bills an account: the account's choice, and a
    // cap a folder anyone may hand you cannot lift (docs/scripts.md § a run's trace judge).
    'agents.traceJudge': { check: traceJudgeOk, describe: 'an object: model (an OpenRouter model id), profile and fallback (how a call is made, and the one that asks again when it gave no message; schema or plain), maxCostUsdPerThread (USD, above 0, at most 10), focus (events judged per call, 2 to 64), context (earlier events shown, 0 to 64)', default: { ...TRACE_JUDGE_DEFAULTS }, levels: NOT_FOLDER, merge: 'entries', title: 'The trace judge (commandagi judge): the small model that reads a thread\'s events for errors, and the most it may spend on one thread (your own key pays; the events go to the model\'s publisher)' },
    'agents.traceJudge.follow': { ...bool, default: false, levels: NOT_FOLDER, title: 'Whether this computer\'s host runs the trace judge over each thread it holds as the thread runs, within agents.traceJudge\'s spend cap, and posts each verdict as a note to the agent that made the error (your own key pays; the events go to the model\'s publisher)' },
    'agents.sandbox': { ...oneOf(SANDBOXES), default: 'os', levels: NOT_FOLDER, title: 'The sandbox of an agent CLI\'s own scripts and edits where a files grant names it: the CLI\'s own sandbox and approvals (os), or none (off); `commandagi agents start --no-sandbox` turns it off for one thread' },
    // The machines of this computer's local network an agent's own network reaches (docs/agent-clis.md § an agent's
    // process has its own network): this computer's person's choice, so the user level only, never a folder's.
    'agents.network.allow': { check: v => Array.isArray(v) && v.length <= 200 && v.every(x => cidrOk(x) || hostNameOk(x)), describe: 'a list of names, addresses or ranges (printer.local, 192.168.1.40, 192.168.1.0/24, fd00::/8)', default: [], levels: ['user'], title: 'The names, addresses and ranges of the local network (a printer, a camera) an agent\'s process may reach; the rest of the local network is unreachable to it' },
    // The VPN (docs/vpn.md): where this computer's agent threads (or the whole computer) send internet traffic. A folder
    // that anyone may hand you cannot move your traffic, so only this computer's own levels set these.
    'vpn.exit': { check: v => typeof v === 'string' && /^(off|auto|[a-z0-9][a-z0-9-]{0,47})$/.test(v), describe: 'off, auto, or an exit\'s name', default: 'auto', levels: NOT_FOLDER, title: 'The VPN exit: off, auto (your own exits first, then the nearest CommandAGI exit; none when no exit is offered or this computer cannot sandbox a thread), or an exit by name' },
    'vpn.scope': { ...oneOf(['threads', 'host']), default: 'threads', levels: NOT_FOLDER, title: 'What uses the exit: agent thread sandboxes only, or the whole computer (needs root)' },
    'vpn.failClosed': { ...bool, default: true, levels: NOT_FOLDER, title: 'With the exit on, no traffic leaves outside the tunnel (a thread whose chosen exit refuses it, for example for want of credits, does not run)' },
    'vpn.allowLan': { ...bool, default: false, levels: NOT_FOLDER, title: 'The local network stays reachable while the exit is on' },
    'vpn.relay': { ...oneOf(['auto', 'off']), default: 'auto', levels: NOT_FOLDER, title: 'A peer of this computer whose endpoint does not answer is carried through CommandAGI\'s relay (auto), or never is (off)' },
    // Sync (docs/sync.md § rule 3): the replica that opens the thread of a trigger's firing in this folder (a host's id, or
    // `cloud`), and so is its home. null: the replica where the trigger fires. It moves no authority: every replica of a
    // folder is the account's own.
    // Anchoring the pins of an account's contracts on a public chain (docs/integrity.md § anchoring a contract's pin): a
    // permanent public record, so a person's act. Every level's settings.json, a folder's too, is sealed against an agent
    // key (api-worker http/authority-files.ts), and the route that writes it requires a human principal.
    'contracts.anchor': { check: v => v === null || (plain(v) && Object.keys(v).every(k => k === 'rails' || k === 'assurance') && Array.isArray(v.rails) && v.rails.length > 0 && new Set(v.rails).size === v.rails.length && v.rails.every(r => ANCHOR_RAILS.includes(r)) && (v.assurance === undefined || ANCHOR_ASSURANCE.includes(v.assurance))), describe: `null (no anchoring), or { "rails": a list of ${ANCHOR_RAILS.map(x => JSON.stringify(x)).join(' | ')}, "assurance"?: ${ANCHOR_ASSURANCE.map(x => JSON.stringify(x)).join(' | ')} }`, default: null, levels: ALL, title: 'Publish the pin of each contract in this folder on these public chains when it is signed (a permanent public record; the terms stay private)' },
    'sync.home': { check: v => v === null || (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(v)), describe: 'null, or a replica id (a host\'s id, or cloud)', default: null, levels: ALL, title: 'The replica that opens the thread of each trigger firing in this folder, and runs its effects' },
    // The drives this computer's host offers (docs/addresses.md § drives a device offers): a public name and a folder on
    // this computer each; `dir` never leaves the host. `home` (the person's home folder) is always offered. Only this
    // computer's own levels may set it, never a folder's.
    'host.mounts': { check: v => Array.isArray(v) && v.length <= 32 && v.every(m => plain(m) && ((typeof m.dir === 'string' && m.dir.startsWith('/') && m.dir.length <= 1024 && m.connector === undefined) || (m.dir === undefined && CONNECTOR_REF(m.connector))) && MOUNT_NAME.test(mountName(m)) && mountName(m) !== 'home') && new Set(v.map(mountName)).size === v.length, describe: 'a list of { "dir": <an absolute folder on this computer>, "name"?: <the public name; the folder\'s own name by default> } or { "connector": <the address or absolute path of a .connector.tsx>, "name"?: <the public name; the connector\'s by default> } (names unique, not home)', default: [], levels: NOT_FOLDER, title: 'Folders this computer offers as drives (local://<host>/<name>), besides home: a folder, or a connector\'s tree (read-only)' },
    // The phones this host drives for monitors' `via: "phone"` reads (docs/scripts.md § approaches): the unit's address
    // (`<world.tsx address>#<uid>`) → its adb serial (a page read in its Chrome) and its USB tether's interface (a fetch).
    'sources.phones': { ...map(v => plain(v) && Object.keys(v).every(k => k === 'serial' || k === 'iface') && Object.values(v).every(x => typeof x === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(x))), describe: 'an object of unit address (<world.tsx address>#<uid>) → { "serial"?: <adb serial>, "iface"?: <the tether\'s network interface> }', default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'The phones this computer drives for monitor reads, by unit: adb serial and USB tether interface' },
    // The person's own browsers this host reads signed-in pages in (docs/scripts.md § approaches, `x-bookmarks`): a saved
    // profile's name → the unit it is (`<world.tsx address>#<uid>`, the unit a script's grant names), and `cdp`, the
    // DevTools address of the Chrome the person started (127.0.0.1 only), else this host starts Chrome in the profile.
    'sources.browsers': { ...map(v => plain(v) && typeof v.unit === 'string' && /^[^\s#]{1,512}#[A-Za-z0-9._-]{1,64}$/.test(v.unit) && (v.cdp === undefined || (typeof v.cdp === 'string' && /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(v.cdp))) && (v.headless === undefined || typeof v.headless === 'boolean') && Object.keys(v).every(k => ['unit', 'cdp', 'headless'].includes(k))), describe: 'an object of browser profile name → { "unit": <world.tsx address>#<uid>, "cdp"?: "http://127.0.0.1:<port>", "headless"?: true | false }', default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'The browsers of the person on this computer that monitors read signed-in pages in, by profile: the unit each is and its DevTools address' },
    'devices.lanListener': { ...bool, default: false, levels: NOT_FOLDER, title: 'Let devices on this network dial in to this host (the host-relay and host-wire drivers listen on the LAN)' },
    'browser.sync': { ...pairList(16, browserPairProblem), describe: 'a list of { "folder": <browser:// address>, "with": <cloud://home/<account>/…>, "scope"?: [<paths in the folder>], "media"?: true | false }', default: [], levels: NOT_FOLDER, title: 'The folders of this browser\'s storage that a page of the site keeps in sync with the account, each with one copy (docs/sync.md § the runner)' },
    'host.workbenchUrl': { check: v => typeof v === 'string' && /^https?:\/\/[^\s/]+(\/\S*)?$/.test(v) && v.length <= 256, describe: 'an http(s) address of a workbench, without a trailing slash', default: PRODUCTION_WORKBENCH_URL, levels: NOT_FOLDER, title: 'The workbench this computer links to and compares its version with (production by default; set another for development)' },
    'host.sync': { ...pairList(64, syncPairProblem), describe: 'a list of { "folder": <local:// address on this computer>, "with": <cloud://home/<account>/… or local:// address>, "scope"?: [<paths in the folder>], "media"?: true | false, "tree"?: true | false (a working tree: dot files and ignored files too, never .git; docs/sync.md § a working tree; what it leaves out is the .commandagiignore files in the folder, § the ignore file), "secret"?: [<names or paths of more secret files>] }', default: [], levels: NOT_FOLDER, title: 'The folders this computer keeps in sync, each with one other copy (docs/sync.md § the runner)' },
    'questions.folders': { check: v => Array.isArray(v) && v.length <= 64 && v.every(x => addressIn(x, ['local'])), describe: 'a list of local:// addresses of folders on this computer', default: [], levels: NOT_FOLDER, title: 'The folders whose runs hold questions for you, besides those of host.mounts and host.sync: a folder of recorded demos (docs/questions.md)' },
    // Where each kernel runs (docs/local-platform.md § kernels): the places to try, in order. A cloud run may be billed,
    // so a folder that anyone may hand you cannot choose it.
    ...Object.fromEntries(KERNEL_NAMES.map(name => [`kernels.${name}.place`, { check: validPlaces, describe: `a list of ${KERNEL_PLACES.map(p => JSON.stringify(p)).join(' and ')} in the order to try, each once`, default: kernelPlaces(name, null), levels: NOT_FOLDER, title: `Where the ${name} kernel runs: the places to try, in order (a place where it is not installed is passed over)` }])),
    // A private document is built only on this computer: no kernel in the cloud takes it, and the scheduler places none
    // of its steps there (docs/local-platform.md § kernels, the scheduler). A folder marks its documents; the most private wins.
    'kernels.private': { ...bool, default: false, levels: ALL, merge: 'floor', title: 'Build the documents here on this computer only: no kernel in the cloud takes them' },
    // The most a kernel build may cost on executors that charge for their time (the cloud's), in micro-USD; null is no
    // cap. An executor whose price is not stated takes no work under a cap (docs/local-platform.md § the scheduler). A
    // cloud run may be billed, so only this computer's levels set it; a lower value anywhere wins.
    'kernels.spendCapMicros': { check: v => v === null || (Number.isInteger(v) && v >= 0 && v <= 10_000_000_000), describe: 'null (no cap) or a whole number of micro-USD from 0 to 10000000000', default: null, levels: NOT_FOLDER, merge: 'cap', title: 'The most one kernel build may spend on executors that charge for their time (the cloud), in micro-USD; empty is no cap' },
    // A guess spends the kernel's idle time: off unless asked (docs/local-platform.md § kernels, the document session).
    'kernels.3d.predict': { ...bool, default: false, levels: NOT_FOLDER, title: 'Build the likely next version of the 3D document being edited while the kernel is idle' },
    // The scouts' comparisons this computer runs on its timer (docs/scouts.md § on a timer); each run spends up to its file's budget.
    'scouts.schedule': { check: v => Array.isArray(v) && v.length <= 32 && v.every(e => plain(e) && Object.keys(e).every(k => k === 'file' || k === 'everyHours' || k === 'only') && (e.only === undefined || (Array.isArray(e.only) && e.only.length >= 2 && e.only.length <= 32 && e.only.every(id => typeof id === 'string' && /^[\w.-]{1,64}$/.test(id)))) && typeof e.file === 'string' && e.file.startsWith('/') && /\.scout\.(?:[jt]sx|py|rs)$/.test(e.file) && e.file.length <= 1024 && Number.isInteger(e.everyHours) && e.everyHours >= 1 && e.everyHours <= 24 * 90) && new Set(v.map(e => e.file)).size === v.length, describe: 'a list of { "file": <an absolute path of a .scout.tsx on this computer>, "everyHours": <1 to 2160>, "only"?: [<two or more configuration ids>] } (each file once)', default: [], levels: NOT_FOLDER, title: 'The scouts\' comparisons this computer runs on a timer, and how many hours apart' },
    'platform.local': { ...bool, default: false, levels: NOT_FOLDER, title: 'Run the platform\'s services on this computer when the host starts (docs/local-platform.md; `commandagi platform install` first)' },
    'computer.screens.max': { check: v => Number.isInteger(v) && v >= 0 && v <= 64, describe: 'an integer from 0 to 64', default: 4, levels: NOT_FOLDER, title: 'Maximum declared sandbox screens on this host; zero disables additions' },
    'computer.agent': { check: v => COMPUTER_AGENTS.includes(v), describe: COMPUTER_AGENTS.join(' | '), default: 'computer', levels: NOT_FOLDER, title: 'The computer-use agent: `computer` composes the winners (a known flow replays, a new goal is planned as a checked script, the table with escalation when that stops); the others are options' },
    'computer.overlay': { ...bool, default: false, levels: NOT_FOLDER, title: 'Let agents draw on this computer\'s screen (the computer driver\'s overlay: highlights, labels, arrows; click-through; a run can still turn it off)' },
    'computer.reducedMotion': { ...bool, default: false, levels: NOT_FOLDER, title: 'The overlay cursor jumps to its target and fades instead of travelling (for people who want no motion on the screen; a run can still choose)' },
    // The chain the contract runs on (docs/integrity.md): where this host reads blocks for its seals and checks an
    // intent's authority itself. Authority: which contract a grant's `contract:` principal means is this computer's own
    // choice, never a folder's.
    'chain.rpc': { check: v => v === null || (typeof v === 'string' && /^https?:\/\/[^\s]{1,300}$/.test(v)), describe: 'null, or a Solana JSON-RPC URL', default: 'https://api.devnet.solana.com', levels: NOT_FOLDER, title: 'The Solana RPC this host reads blocks and command authorities from' },
    'chain.network': { check: v => typeof v === 'string' && /^solana:(devnet|testnet|mainnet-beta)$/.test(v), describe: 'solana:devnet, solana:testnet or solana:mainnet-beta', default: 'solana:devnet', levels: NOT_FOLDER, title: 'The chain that RPC is on (what a seal names)' },
    'chain.registry': { check: v => v === null || (typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)), describe: 'null (the built-in id), or a program id', default: null, levels: NOT_FOLDER, title: 'The coordination contract\'s registry program (a grant to contract:<this id> lets the contract act)' },
    'chain.command': { check: v => v === null || (typeof v === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)), describe: 'null (the built-in id), or a program id', default: null, levels: NOT_FOLDER, title: 'The command notary program whose authorities this host checks' },
    'computers.idleTimeoutSec':{ ...seconds, default: 600, levels: NOT_FOLDER, merge: 'cap', title: "Idle time before a connected computer's session ends (an owner caps it)" },
    // Old commandagi's per-account market order-confirmation threshold (platform_settings `market.order.confirm:<account>`
    // and `:default`): the credits at or above which an order from the account needs a person's yes. null is no gate. An
    // owning account (cloud/global for the deployment's default) caps its members: the lowest value on the chain applies.
    // Pass-through billing (docs/billing.md): how long a monthly item (a phone number, a mailbox) stays suspended for an
    // unpaid month before its owner releases it. An owning account caps it for the accounts it owns.
    // The most one resold provider call may cost (a shipping label, a tracker, a prediction): a call quoted above it is
    // refused before anything is held or sent. An owning account caps the accounts it owns.
    'billing.maxCallMicros': { check: v => Number.isInteger(v) && v >= 0 && v <= 10_000_000_000, describe: 'a whole number of micro-USD from 0 to 10000000000', default: 100_000_000, levels: NOT_FOLDER, merge: 'cap', title: 'The most one resold provider call (a shipping label, a prediction) may cost, in micro-USD (an owner caps it)' },
    // Read at the selling account's own level only: the journal is a file of that account's Drive, so an org never posts
    // into a path its owner set (docs/formats.md § companies, sales into the books).
    'books.sales': { check: salesSettingOk, describe: SALES_SETTING_DESCRIBE, default: null, levels: ['user'], title: 'The journal of your books that your paid orders (market goods, your sites\' sales) post to, with their refunds and disputes' },
    // The address a seller's shipping labels ship from (docs/shipping.md § a seller's own ship-from). Read at the selling
    // account's own level only: another level's address is never someone else's goods' origin.
    'shipping.from': { check: v => v === null || shipFromOk(v), describe: 'null, or an address { name, line1, line2?, city, region?, postal, country, phone? } (country: two capitals)', default: null, levels: ['user'], title: 'The address your shipping labels ship from (a label for your goods is not bought without it)' },
    'billing.passthroughGraceDays': { check: v => Number.isInteger(v) && v >= 0 && v <= 90, describe: 'whole days from 0 to 90', default: 14, levels: NOT_FOLDER, merge: 'cap', title: 'Days a resold monthly item (a phone number, a mailbox) stays suspended for an unpaid month before it is released' },
    // Phone lines (docs/phone.md § providers): which provider buys a new number when the request names none. A line
    // keeps the provider it was bought from.
    // Decision 2026-10-06 (owner): Twilio is the default; Telnyx is second until its 10DLC registration is built.
    'phone.provider': { check: v => v === 'twilio' || v === 'telnyx', describe: '"twilio" or "telnyx"', default: 'twilio', levels: NOT_FOLDER, title: 'The phone provider a new number is bought from when none is named' },
    // An agent that answers a line's calls (docs/phone.md § calls): the line's number → the realtime agent. Who answers
    // the account's phone is the account's choice, never a folder's.
    'phone.answer': { ...map(v => typeof v === 'string' && /^agent:[A-Za-z0-9._:-]{1,128}$/.test(v)), describe: 'an object of line number (E.164) → "agent:<id>"', default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'The realtime agent that answers each line\'s calls (it says it is an AI agent first); a line not named is answered as before' },
    // Postal mail (docs/postal.md § providers): the outbound providers to prefer, in order, among those that print in the
    // destination country. A piece that names a provider takes it.
    // Decision 2026-10-06 (owner): Click2Mail stays a provider; Lob is the default; the caller chooses per piece.
    'postal.providers': { check: v => Array.isArray(v) && v.length <= 8 && new Set(v).size === v.length && v.every(x => POSTAL_PROVIDERS.includes(x)), describe: `a list of ${POSTAL_PROVIDERS.map(x => JSON.stringify(x)).join(', ')} in the order to prefer, each once`, default: [...POSTAL_PROVIDERS], levels: NOT_FOLDER, title: 'The postal providers that print a piece, in the order to prefer (a provider that prints in the destination country always comes first)', hint: 'Default: Lob, then Click2Mail (US only). This is what "automatic" means; the postal pane, the API, MCP and the SDK can name one provider for a piece' },
    // What a new letter or postcard starts with (docs/postal.md § the postal pane). The pane's "use as my return
    // address" writes it at the person's own level; a folder that anyone may hand you cannot change where replies go.
    'postal.returnAddress': { check: v => v === null || (plain(v) && Object.entries(v).every(([k, x]) => POSTAL_ADDRESS.includes(k) && typeof x === 'string') && Object.keys(addressIssues(v)).length === 0), describe: 'null, or an address { name, company?, line1, line2?, city, region?, postalCode?, country } (country: two capitals)', default: null, levels: NOT_FOLDER, title: 'The return address a new letter or postcard starts with' },
    'postal.doubleSided': { ...bool, default: false, levels: NOT_FOLDER, title: 'A new letter prints on both sides of the paper' },
    'market.orderConfirmAbove': { check: v => v === null || (Number.isInteger(v) && v >= 0 && v <= 1e12), describe: 'null (no gate) or a whole number of credits ≥ 0', default: null, levels: NOT_FOLDER, merge: 'cap', title: 'Credits at or above which an order from this account needs a person\'s confirmation (an owner caps it); empty is no gate' },
    // The Interactive Brokers Client Portal Gateway (docs/formats.md § venues): this computer's host reaches the ibkr and
    // ibkr-paper venues through it, never through the platform. A project folder cannot point orders elsewhere.
    'market.ibkrGateway': { check: v => v === null || typeof v === 'string' && /^https?:\/\/[A-Za-z0-9.[\]:-]+(:\d{1,5})?(\/[A-Za-z0-9._~/-]*)?$/.test(v) && v.length <= 200, describe: 'null, or the gateway\'s address http(s)://host[:port]', default: null, levels: NOT_FOLDER, title: 'The IBKR Client Portal Gateway this computer\'s host sends ibkr and ibkr-paper orders through (it listens at https://localhost:5000 unless told otherwise; logged in there to a paper or a live account); empty is no gateway' },
    // Web search (docs/search.md): which providers answer, in what order, and at what cost. Keys are never settings: a
    // provider's key is in the host's environment or the account's encrypted env files.
    'web.providers': { ...providerList, default: [], levels: ALL, title: 'Web search providers to ask first, in order (the rest follow, cheapest first)' },
    'web.exclude': { ...providerList, default: [], levels: ALL, title: 'Web search providers never to ask' },
    'web.fanOut': { check: v => Number.isInteger(v) && v >= 1 && v <= 5, describe: 'a whole number from 1 to 5', default: 1, levels: ALL, title: 'How many providers one web search asks at once (their results are merged)' },
    'web.maxCostMicros': { check: v => Number.isInteger(v) && v >= 0 && v <= 10_000_000, describe: 'a whole number of micro-USD from 0 to 10000000', default: 50_000, levels: ALL, merge: 'cap', title: 'The most one provider call may cost, in micro-USD (an owner caps it)' },
    'web.cacheSeconds': { check: v => v === null || (Number.isInteger(v) && v >= 0 && v <= 7 * 86400), describe: 'null (each kind of call\'s own lifetime) or whole seconds from 0 (no cache) to 604800', default: null, levels: ALL, title: 'How long a web search answer is reused' },
    // A self-hosted SearXNG is a provider at an address the person chose; a project folder cannot send queries elsewhere.
    'web.searxng': { check: v => v === null || (typeof v === 'string' && /^https?:\/\/[^\s]{1,300}$/.test(v)), describe: 'null, or the http(s) address of a SearXNG instance with the JSON format on', default: null, levels: NOT_FOLDER, title: 'A SearXNG instance web search may ask (no key; it is yours)' },
    'privacy.modelTrainingOptOut': { ...bool, default: false, levels: NOT_FOLDER, merge: 'floor', title: 'Keep my data out of model training (an owner opting out applies to the accounts it owns)' },
    // Report and block (docs/moderation.md): the accounts this person blocked. The API hides their listings and invites
    // from this person and refuses their invitations, shares and service contracts to this person.
    'people.blocked': { check: v => Array.isArray(v) && v.length <= 1000 && new Set(v).size === v.length && v.every(x => typeof x === 'string' && /^acct:(user|org):[A-Za-z0-9_.:-]{1,120}$/.test(x)), describe: 'a list of account ids (acct:user:<id> or acct:org:<id>), each once', default: [], levels: NOT_FOLDER, title: 'Accounts you blocked: their content is hidden from you and they cannot contact you' },
    'editor.byKind': { ...map(v => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(v)), default: {}, levels: ALL, merge: 'entries', title: 'The editor per file kind' },
    // The library (docs/regions.md § the library): the folders whose files an editor takes by a dragged tile. Folders
    // merge by address across the levels: global names CommandAGI's asset folders, a person adds theirs and hides one
    // with false, a folder's own settings add the folders its documents use.
    'library.folders': { check: v => plain(v) && Object.keys(v).length <= 200 && Object.entries(v).every(([k, x]) => typeof x === 'boolean' && addressIn(k, SCHEMES)), describe: 'an object of folder address (cloud://…, local://…) → true (shown) or false (hidden)', default: {}, levels: ALL, merge: 'entries', title: 'The folders the library shows' },
    // What a Drive's content index leaves out (search-exclude.js; docs/statistics.md § the content index's D1 size):
    // VS Code's setting, merged key by key, so a folder keeps one default folder with false.
    'search.exclude': { check: searchExcludeOk, describe: SEARCH_EXCLUDE_DESCRIBE, default: SEARCH_EXCLUDE_DEFAULT, levels: ALL, merge: 'entries', title: 'The folders and files a Drive\'s search leaves out' },
    'libraries.pins': { check: plain, describe: 'an object of pin sets by library id', default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'The sources each platform picker shows (snapshots, robots …; not the library, which is library.folders)' },
    'views.defaults': { check: plain, describe: 'an object of view configs by surface id', default: {}, levels: NOT_FOLDER, merge: 'entries', title: 'How each surface opens by default' },
    // The deployed CommandAGI's sign-up and free-credit knobs (docs/billing.md § free credits, docs/launch-readiness.md
    // § abuse). The API reads them from cloud/global's settings.json and then, for the runtime keys (the cap, the
    // grants, the watch), from the platform account's own (`cloud://home/user-commandagi/.commandagi/settings.json`),
    // which the growth agent edits within `signup.agentBounds`; another account's value is read by nothing. `null` is
    // "the deployment's own default".
    'signup.dailyCap': { check: v => v === null || (Number.isInteger(v) && v >= 0), describe: 'null (the deployment default) or a whole number ≥ 0', default: null, levels: NOT_FOLDER, title: 'New accounts a day before sign-up closes for the day (the abuse gate; read from cloud/global and the platform account only)' },
    'signup.waitlist': { check: v => typeof v === 'boolean', describe: 'true (new sign-ups wait on the waitlist for staff approval) or false (open main sign-up flow)', default: true, levels: NOT_FOLDER, title: 'Place new sign-ups on the waitlist until staff approves them (read from cloud/global and the platform account only)' },
    // The free-credit budget is the owner's: cloud/global only, so it changes by a site deploy.
    // The designs a person may have engineered at the platform's cost (docs/maker.md § free designs). The owner's:
    // cloud/global only, so a change is a site deploy. A job is paid in money by the platform, not in credits.
    'maker.freeDesigns': { check: v => Number.isInteger(v) && v >= 0 && v <= 1000, describe: 'a whole number from 0 to 1000', default: 3, levels: ['global'], title: 'Engineering jobs (designs) a person may start at the platform\'s cost; operators are not limited' },
    // The most the platform pays a UTC month for free designs' model calls; past it a free start is refused (docs/maker.md § free designs).
    // Model calls before this instant are not counted against the month's ceiling (owner, 2026-11-13: "ignore the costs we spent so far during dev").
    'maker.freeDesignsCountFrom': { check: v => v === null || (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v))), describe: 'an ISO 8601 instant, or null for the 1st of each month', default: null, levels: ['global'], title: 'When free designs\' spend starts to count against the month\'s ceiling; before it, nothing counts' },
    'maker.freeDesignsUsdPerMonth': { check: v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100000, describe: 'a number of US dollars from 0 to 100000', default: 50, levels: ['global'], title: 'The US dollars of model calls the platform pays a month for free designs; past it free designs pause until the next month; operators are not limited' },
    // What an account gets when it matches a declared circumstance: a discount and a bounded pool of free places
    // (programmes.js, docs/billing.md § programmes). The owner's: cloud/global only, so a change is a site deploy.
    'billing.programmes': { check: programmesOk, describe: PROGRAMMES_DESCRIBE, default: {}, levels: ['global'], title: 'Programmes: who is eligible (a proved mail domain and a statement), the discount, and the pool of free places with its usage limit' },
    'promo.budget': { check: budgetOk, describe: BUDGET_DESCRIBE, default: { ...BUDGET_DEFAULT }, levels: ['global'], title: 'The free-credit budget a month from trailing-30-day net revenue: its share, floor and ceiling, and the revenue where the sign-up grant tapers and stops' },
    'promo.grants': { check: grantsOk, describe: GRANTS_DESCRIBE, default: { ...GRANTS_DEFAULT, parts: { ...GRANTS_DEFAULT.parts } }, levels: NOT_FOLDER, title: 'How an account\'s free credits split between sign-up and milestones, their bounds, expiry and daily spend (read from cloud/global and the platform account only)' },
    'signup.watch': { check: watchOk, describe: WATCH_DESCRIBE, default: { capShares: [0.25, 0.5, 0.75, 0.9], conversionShift: 0.25, conversionDays: 7 }, levels: NOT_FOLDER, title: 'When the owner is told and the growth agent woken: shares of the cap, a conversion move (read from cloud/global and the platform account only)' },
    'signup.surge': { check: surgeOk, describe: SURGE_DESCRIBE, default: { ...SURGE_DEFAULT }, levels: ['global'], title: 'When an hour of sign-ups, or a slice of it (an address block, a network, a mail domain, a browser), is a surge' },
    // The growth agent's limits: cloud/global only, so a change of the bounds is a site deploy, never the agent's own edit.
    'signup.agentBounds': { check: boundsOk, describe: BOUNDS_DESCRIBE, default: { minDailyCap: 1000, maxDailyCap: 20000, maxFreeUsdPerDay: 15, maxCreditsPerAccount: 50 }, levels: ['global'], title: 'The bounds the growth agent sets the cap and the grants within' },
    // Which sign-up doors refuse a request with no Turnstile token (docs/launch-readiness.md § abuse). A door left out takes its default.
    'signup.turnstile.require': { check: v => plain(v) && Object.entries(v).every(([k, b]) => ['users', 'oauth', 'maker'].includes(k) && typeof b === 'boolean'), describe: 'an object of door (users | oauth | maker) to true (a missing token is refused) or false (it passes and is recorded)', default: { users: true, oauth: false, maker: false }, levels: ['global'], merge: 'entries', title: 'Which sign-up doors require a Turnstile token' },
    // How a seller's goods are charged on Connect (docs/research/marketplace-tax.md). Both are destination charges and the
    // platform collects and remits sales tax as the marketplace facilitator; `destination_on_behalf_of` names the seller
    // as the settlement merchant on the buyer's statement.
    // What CommandAGI charges to hold an `agent` offer's price (price-protection.js, docs/api-worker.md § price protection): its business decision, read at org-commandagi's level.
    'relisting.priceProtection': { check: policyTableOk, describe: PRICE_PROTECTION_DESCRIBE, default: PRICE_PROTECTION_DEFAULTS, levels: NOT_FOLDER, merge: 'entries', title: 'The spread on a relisted price CommandAGI holds, per venue or offer kind' },
    'marketplace.goods.charge': { check: v => v === 'destination' || v === 'destination_on_behalf_of', describe: '"destination" or "destination_on_behalf_of"', default: 'destination', levels: ['global'], title: 'Whose name settles a seller\'s goods payment: the platform (destination) or the seller (destination_on_behalf_of)' }
};
for (const d of Object.values(SETTINGS))
    Object.freeze(d);
/**
 * An app's own settings: { "<app>.<name>": { check(v) → bool, describe, default, title, levels?, perExtension? } }.
 * The owning app's id namespaces each key, and a key never replaces a setting that exists. Returns the keys added.
 */
export function defineSettings(app, defs) {
    const added = [];
    for (const [key, d] of Object.entries(defs ?? {})) {
        if (!key.startsWith(`${app}.`) || !/^[a-z0-9-]+\.[a-zA-Z0-9.-]+$/.test(key))
            throw Error(`${app}: setting ${key} must be named "${app}.<name>"`);
        if (SETTINGS[key])
            throw Error(`setting ${key} already exists`);
        if (typeof d?.check !== 'function' || typeof d.describe !== 'string' || !d.check(d.default) || typeof d.title !== 'string')
            throw Error(`${key}: a setting needs check(value), describe, a valid default and a title`);
        if (d.levels !== undefined && (!Array.isArray(d.levels) || d.levels.some(l => !ALL.includes(l))))
            throw Error(`${key}: levels are some of ${ALL.join(', ')}`);
        if (d.merge !== undefined && !MERGE_RULES.includes(d.merge))
            throw Error(`${key}: merge is one of ${MERGE_RULES.join(', ')}`);
        SETTINGS[key] = Object.freeze({ levels: ALL, ...d, app });
        added.push(key);
    }
    return added;
}
const OVERRIDE = /^\[(\.[a-z0-9._-]{1,24})\]$/;
/** Parse a settings file: JSON plus // and /* comments and trailing commas. An empty file is {}. */
export function parseJsonc(text) {
    let out = '', i = 0;
    while (i < text.length) {
        const c = text[i];
        if (c === '"') {
            let j = i + 1;
            while (j < text.length && text[j] !== '"')
                j += text[j] === '\\' ? 2 : 1;
            out += text.slice(i, j + 1);
            i = j + 1;
        }
        else if (c === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n')
                i++;
        }
        else if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 2;
        }
        else {
            out += c;
            i++;
        }
    }
    out = out.replace(/,(\s*[}\]])/g, '$1');
    if (!out.trim())
        return {};
    let value;
    try {
        value = JSON.parse(out);
    }
    catch (e) {
        throw Error(`settings: not valid JSON (${e.message})`);
    }
    if (!plain(value))
        throw Error('settings: a settings file is one JSON object');
    return value;
}
function checkValue(key, value) {
    const def = SETTINGS[key];
    if (!def)
        return `unknown setting ${key}`;
    if (!def.check(value))
        return `${key} must be ${def.describe}`;
    return null;
}
/**
 * `layers` { realization: parsed settings object } in the order of `settingsOrder(order)` (scopes.js: global, the
 * account chain, user, the folders root first). A layer of a level not in that order is refused.
 * -> { get(key, {ext}), origin(key, {ext}), shadowed(key, {ext}), all(), problems: [{ realization, key, message }] }
 */
export function mergeSettings(layers, order = {}) {
    const realizations = settingsOrder(order);
    for (const r of Object.keys(layers))
        if (!realizations.includes(r))
            throw Error(`${r} is not one of these settings levels: ${realizations.join(', ')}`);
    return mergeChain(realizations.map(r => ({ realization: r, level: levelOf(r), file: layers[r] })));
}
/**
 * Merge any chain of levels, broad → specific: [{ realization, level: global | user | folder, file }] (mergeSettings
 * builds one; an account level is a `user` level).
 * Each setting combines by its merge rule (MERGE_RULES); without one the most specific level wins.
 */
export function mergeChain(chain) {
    const problems = [], plainVals = Object.create(null), extVals = Object.create(null);
    const take = (store, key, realization, value) => { (store[key] ??= []).push({ realization, value }); };
    const seen = new Set();
    for (const { realization: r, level, file } of chain) {
        if (seen.has(r))
            throw Error(`${r} appears twice in the chain`);
        seen.add(r);
        if (!ALL.includes(level))
            throw Error(`${r}: level must be one of ${ALL.join(', ')}`);
        if (!file)
            continue;
        for (const [key, value] of Object.entries(file)) {
            const ext = OVERRIDE.exec(key)?.[1];
            if (ext) {
                if (!plain(value)) {
                    problems.push({ realization: r, key, message: `${key} must be an object of settings` });
                    continue;
                }
                for (const [k, v] of Object.entries(value)) {
                    const bad = checkValue(k, v) ?? (!SETTINGS[k].perExtension ? `${k} cannot be set per extension` : null) ?? (!SETTINGS[k].levels.includes(level) ? `${k} cannot be set at the ${level} level` : null);
                    if (bad)
                        problems.push({ realization: r, key: `${key}.${k}`, message: bad });
                    else
                        take(extVals[ext] ??= Object.create(null), k, r, v);
                }
                continue;
            }
            const bad = checkValue(key, value) ?? (!SETTINGS[key].levels.includes(level) ? `${key} cannot be set at the ${level} level` : null);
            const items = SETTINGS[key]?.items;
            if (bad && items && SETTINGS[key].levels.includes(level) && items.list(value)) {
                // A list of pairs: each refused entry is one problem, named by its place and its folder; the rest is kept.
                const kept = [];
                value.forEach((x, i) => {
                    const why = items.problem(x);
                    if (why)
                        problems.push({ realization: r, key: `${key}[${i}]`, message: `${key}[${i}]${typeof x?.folder === 'string' ? ` (${x.folder})` : ''} is refused: ${why}`, entry: x });
                    else
                        kept.push(x);
                });
                take(plainVals, key, r, kept);
            }
            else if (bad)
                problems.push({ realization: r, key, message: bad });
            else
                take(plainVals, key, r, value);
        }
    }
    const own = chain.findLast(l => l.level !== 'folder')?.realization;
    const others = (all, w) => all.filter(x => x !== w).map(x => x.realization).reverse();
    const resolve = (key, ext) => {
        const def = SETTINGS[key];
        if (!def)
            throw Error(`unknown setting ${key}`);
        const plainList = plainVals[key] ?? [], extList = ext ? extVals[ext]?.[key] ?? [] : [];
        const all = [...plainList, ...extList];
        if (!all.length)
            return { value: def.default, origin: 'default', shadowed: [] };
        // An extension override at any level beats a plain value; among each kind the most specific realization wins.
        const winner = extList.at(-1) ?? plainList.at(-1);
        const rule = def.merge ?? 'default';
        if (rule === 'cap') {
            // The own value (the default when its level sets none), lowered by any other level's value, a folder's included.
            const mine = all.filter(x => x.realization === own).at(-1);
            let best = mine ?? { realization: 'default', value: def.default };
            // A cap may be null ("no cap", as the default of a setting that has none): any number lowers it, it lowers nothing.
            const lower = (a, b) => a !== null && (b === null || a < b);
            for (const x of all)
                if (x !== mine && lower(x.value, best.value))
                    best = x;
            return { value: best.value, origin: best.realization, shadowed: others(all, best) };
        }
        if (rule === 'floor') {
            const w = all.find(x => x.value === true) ?? winner;
            return { value: w.value, origin: w.realization, shadowed: others(all, w) };
        }
        if (rule === 'entries') {
            // Not Object.assign: a file's own `__proto__` key would set the merged object's prototype.
            const value = Object.fromEntries(all.flatMap(x => Object.entries(x.value)));
            return { value, origin: winner.realization, shadowed: others(all, winner) };
        }
        return { value: winner.value, origin: winner.realization, shadowed: others(all, winner) };
    };
    return {
        problems,
        get(key, { ext } = {}) { return resolve(key, ext).value; },
        origin(key, { ext } = {}) { return SETTINGS[key] ? resolve(key, ext).origin : 'default'; },
        shadowed(key, { ext } = {}) { return SETTINGS[key] ? resolve(key, ext).shadowed : []; },
        /** Every known setting's merged value with where it came from: { key: { value, origin } }. */
        all() { return Object.fromEntries(Object.keys(SETTINGS).map(k => { const r = resolve(k); return [k, { value: r.value, origin: r.origin }]; })); }
    };
}
/** Throws unless every known key in a settings object has a valid value. Keeps unknown keys (newer versions). */
export function validateSettingsFile(file) {
    if (!plain(file))
        throw Error('settings: a settings file is one JSON object');
    for (const [key, value] of Object.entries(file)) {
        if (OVERRIDE.test(key)) {
            if (!plain(value))
                throw Error(`settings: ${key} must be an object`);
            for (const [k, v] of Object.entries(value))
                if (SETTINGS[k] && !SETTINGS[k].check(v))
                    throw Error(`settings: ${k} must be ${SETTINGS[k].describe}`);
        }
        else if (SETTINGS[key] && !SETTINGS[key].check(value))
            throw Error(`settings: ${key} must be ${SETTINGS[key].describe}`);
    }
    return file;
}
/** The settings object for one file after setting (or, with null/undefined, removing) one key. */
export function settingsWithValue(file, key, value, { ext } = {}) {
    if (!SETTINGS[key])
        throw Error(`unknown setting ${key}`);
    const remove = value === null || value === undefined;
    if (!remove) {
        const bad = checkValue(key, value);
        if (bad)
            throw Error(bad);
    }
    if (ext && !SETTINGS[key].perExtension)
        throw Error(`${key} cannot be set per extension`);
    const next = structuredClone(file ?? {});
    if (ext) {
        const block = { ...(next[`[${ext}]`] ?? {}) };
        if (remove)
            delete block[key];
        else
            block[key] = value;
        if (Object.keys(block).length)
            next[`[${ext}]`] = block;
        else
            delete next[`[${ext}]`];
    }
    else if (remove)
        delete next[key];
    else
        next[key] = value;
    return next;
}
