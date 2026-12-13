/**
 * Feature flags (docs/feature-flags.md): the one place a feature is declared, with what it covers and its shipped state.
 *
 * A flag names a feature that is not on for everyone: it is in beta (`cohort`: on for the members of the `beta` cohort)
 * or kept off (`off`: hidden and refused for everyone a cohort or an account override does not turn it on for). The
 * core of the product (robot simulation, 3D design, worlds and devices, threads and agents, EDA, settings, the
 * marketplace, connections) has no flag: it is always on.
 *
 * A flag's surfaces:
 *   apps    the shell's app ids (and the bundled editors of the same name) that it hides and refuses to open;
 *   routes  the api worker's user-facing paths (regular expressions over the path after /v1) it refuses with 404
 *           `feature_off`. Provider webhooks and `/internal/*` are never listed: they carry no person's request;
 *   tools   the MCP tools (regular expressions over the tool's name) that tools/list leaves out and tools/call refuses.
 *
 * The state of a flag for an account, first that answers (evaluateFlags):
 *   1. the account's own override (feature_flag_states, scope `account`);
 *   2. the cohorts the account is in (scope `cohort`): an `off` in any of them wins over an `on`;
 *      the shipped `cohort` state is a row `on` for the `beta` cohort, and every flag is `on` for the `staff` cohort,
 *      unless a stored row for that cohort says otherwise;
 *   3. the global row (scope `global`);
 *   4. the deployment's base (`FEATURE_FLAGS` on the api worker, `COMMANDAGI_FLAGS` on the local host: `all`, `none`,
 *      or `name=on,name=off`), else the shipped state (`on` is on; `cohort` and `off` are off).
 * Pure: no DOM, network or storage.
 */

/** The cohort a `cohort` flag ships on for. */
export const BETA_COHORT = 'beta';
/** The cohort every flag ships on for: the people who run the product. */
export const STAFF_COHORT = 'staff';
export const FLAG_STATES = Object.freeze(['on', 'cohort', 'off']);
const NAME = /^[a-z][a-z0-9-]{0,47}$/;
const COHORT = /^[a-z][a-z0-9-]{0,47}$/;

const flag = (name, state, description, { apps = [], routes = [], tools = [], owner = 'product' } = {}) => Object.freeze({ name, state, description, owner, apps: Object.freeze(apps), routes: Object.freeze(routes), tools: Object.freeze(tools) });

/** Every flag, in the order docs/feature-flags.md lists them. */
export const FLAGS = Object.freeze([
    // on (owner 2026-10-29): draw, sites, pim, trading, video-editor, projects ship on for everyone and stay flags so a cohort or an account can be switched off
    // cohort: tested by a journey on the gate roster, and not the core of the product
    flag('decks', 'cohort', 'Slide decks (the decks app).', { apps: ['decks'] }),
    flag('draw', 'on', 'Vector drawing (the draw app) and its agent tools.', { apps: ['draw'], tools: [/^draw_/] }),
    flag('paint', 'cohort', 'Raster painting and photo editing (the paint app) and its agent tools.', { apps: ['paint'], tools: [/^(paint|photo)_/] }),
    flag('pdf', 'cohort', 'The PDF viewer (datasheets). Only the apps sweep opens it.', { apps: ['pdf'] }),
    flag('notebook', 'cohort', 'Code notebooks (the notebook app).', { apps: ['notebook'] }),
    flag('studio-kit', 'cohort', 'The studio kit app.', { apps: ['studio-kit'] }),
    flag('company', 'on', 'A company\'s operating home (the company app). On for everyone (owner 2026-11-05).', { apps: ['company'] }),
    flag('sites', 'on', 'Hosted sites: an account builds and publishes a website. Public serving of a published site is not gated.', { apps: ['sites'], routes: [/^\/sites(\/|$)/], tools: [/^(create_site|deploy_site|list_site_templates|list_sites|get_site|delete_site|list_site_env|set_site_env|delete_site_env|add_site_resource|add_site_domain|list_dns_zones|connect_site_domains|undo_site_domain_dns|rollback_site|site_deploy_log|site_analytics|site_schedules|site_imports)$/] }),
    flag('vpn-exits', 'cohort', 'Paid VPN exits: fetch through an exit, egress tokens, the exit list. The mesh between hosts is not gated.', { routes: [/^\/vpn\/(fetch|egress-token|exits)(\/|$)/], tools: [/^vpn_fetch$/] }),
    // off: untested by the gate roster, or not what a robot-simulation reliability product is
    flag('fumbl', 'off', 'Fumbl, the dating app: members, matching, messages.', { routes: [/^\/fumbl(\/|$)/] }),
    flag('phone', 'off', 'Phone lines, calls, texts and SMS registration (outbound messages, a paid provider).', { routes: [/^\/(phone-lines|sms-registration)(\/|$)/], tools: [/^(list_phone_lines|list_phone_conversations|read_phone_conversation|quote_phone_number|send_contact_card|place_call|send_text)$/, /_sms_|^get_sms_registration$/] }),
    flag('postal', 'off', 'Postal mail: letters and mailboxes (paid, outbound).', { apps: ['postal'], routes: [/^\/postal\/(quote|verify-address|pieces|mailboxes)(\/|$)/], tools: [/^postal_/] }),
    flag('pim', 'on', 'Email, calendar and contacts (outbound messages).', { apps: ['email', 'calendar', 'contacts'], routes: [/^\/(email|contacts|calendar|caldav|email-addresses)(\/|$)/, /^\/bridge\/email(\/|$)/, /^\/\.well-known\/caldav$/, /^\/me\/(contacts|email-addresses|email-accounts)(\/|$)/], tools: [/^(calendar|contacts)_/] }),
    flag('trading', 'on', 'Trading and positions: venue orders, positions, venues, backings, bounties (real money).', { apps: ['positions'], routes: [/^\/(trading|positions|venues|backings|bounties|truth-claims)(\/|$)/], tools: [/^(trade|position)_/, /^market_(place_order|cancel_order|venue)$/] }),
    flag('civic-funds', 'off', 'The opportunity fund and proof-of-humanity venture pools (real money).', { routes: [/^\/(opportunity|venture)(\/|$)/] }),
    flag('foresight', 'off', 'The foresight response-prediction engine.', { routes: [/^\/foresight(\/|$)/] }),
    flag('geoeconomics', 'off', 'Geoeconomics: the app and its data ingestion.', { apps: ['geoeconomics'], routes: [/^\/geo\/(ingest|worldview)(\/|$)/], tools: [/^geo_list_entities$/] }),
    flag('chemistry', 'off', 'The chemistry workbench: predictions and conformers.', { routes: [/^\/chemistry(\/|$)/] }),
    flag('contract', 'off', 'The coordination contract\'s person-facing apps and routes (RFCs, cases). Its public record is not gated, and nor is the viewer of a market contract record (contract-record: read-only, a marketplace contract is not the coordination contract).', { apps: ['contract'], routes: [/^\/contract(\/|$)/] }),
    flag('providers', 'off', 'Real-world service providers: rides, deliveries, bookings (third parties, real money).', { routes: [/^\/(providers|bookings)(\/|$)/, /^\/me\/(bookings|provider-credentials)(\/|$)/], tools: [/^(list_providers|get_service_quote|book_service|track_booking|cancel_booking|list_bookings)$/] }),
    flag('worker-mode', 'off', 'Worker mode: an account works for others in the physical world.', { apps: ['worker'], routes: [/^\/(worker|workforces)(\/|$)/, /^\/me\/worker(\/|$)/] }),
    flag('interop', 'off', 'Agent-economy interop: x402 arbitration and AP2 cart mandates.', { routes: [/^\/(arbitrate|ap2)(\/|$)/] }),
    flag('street-ingest', 'off', 'Street-imagery ingest into worlds.', { routes: [/^\/ingest(\/|$)/] }),
    flag('store', 'off', 'The headless store: catalog, cart, checkout, orders.', { routes: [/^\/commerce(\/|$)/] }),
    flag('rentals', 'off', 'Renting out seller hardware as embodiments.', { routes: [/^\/rental-embodiments(\/|$)/, /^\/me\/rental-embodiments(\/|$)/] }),
    flag('music', 'off', 'The music app.', { apps: ['music'] }),
    flag('video-editor', 'on', 'The video editor app.', { apps: ['video-editor'] }),
    flag('richdoc', 'off', 'Word documents (the richdoc app).', { apps: ['richdoc'] }),
    flag('cloud-architect', 'off', 'The cloud architect app.', { apps: ['cloud-architect'] }),
    flag('projects', 'on', 'The projects app.', { apps: ['projects'] }),
    flag('companies', 'off', 'The companies directory app.', { apps: ['companies'] })
]);

const BY_NAME = new Map(FLAGS.map(f => [f.name, f]));
const BY_APP = new Map(FLAGS.flatMap(f => f.apps.map(a => [a, f.name])));

/** The flag of this name, or null. */
export const flagNamed = name => BY_NAME.get(name) ?? null;
/** The flag that covers an app (or a bundled editor of that name), or null: an app with no flag is always on. */
export const appFlag = id => BY_APP.get(String(id ?? '').replace(/^(editor|home):/, '').split(':')[0]) ?? null;
/** The flag that covers an api path (after /v1), or null. */
export const routeFlag = path => FLAGS.find(f => f.routes.some(r => r.test(path)))?.name ?? null;
/** The flag that covers an MCP tool, or null. */
export const toolFlag = name => FLAGS.find(f => f.tools.some(r => r.test(name)))?.name ?? null;
/** Whether a flag name is valid in a stored row (a declared flag) and a cohort name is well formed. */
export const isFlagName = name => typeof name === 'string' && NAME.test(name) && BY_NAME.has(name);
export const isCohortName = name => typeof name === 'string' && COHORT.test(name);

/**
 * A deployment's base: `all` (every flag on: tests and journeys), `none` (every flag off), or `name=on,name=off`
 * over the shipped states. Unknown names are refused, so a typo is not a silent no-op.
 */
export function parseFlagBase(value) {
    const base = Object.fromEntries(FLAGS.map(f => [f.name, f.state === 'on']));
    const text = String(value ?? '').trim();
    if (!text)
        return base;
    if (text === 'all' || text === 'none')
        return Object.fromEntries(FLAGS.map(f => [f.name, text === 'all']));
    for (const part of text.split(',').map(s => s.trim()).filter(Boolean)) {
        const m = /^([a-z][a-z0-9-]*)=(on|off)$/.exec(part);
        if (!m || !BY_NAME.has(m[1]))
            throw Error(`feature flags: "${part}" is not <flag>=on|off over a declared flag`);
        base[m[1]] = m[2] === 'on';
    }
    return base;
}

/**
 * Every flag's state for one account (pure). `rows` are the stored rows { flag, scope: global | cohort | account,
 * subject, state: on | off }; `cohorts` the cohorts the account is in; `account` its id, or null (a visitor: only the
 * global rows and the base apply). Returns { [flag]: boolean }.
 */
export function evaluateFlags({ base = parseFlagBase(''), rows = [], cohorts = [], account = null } = {}) {
    const member = new Set(account ? cohorts : []);
    const out = {};
    for (const f of FLAGS) {
        const mine = rows.filter(r => r.flag === f.name);
        const own = account ? mine.find(r => r.scope === 'account' && r.subject === account) : null;
        if (own) {
            out[f.name] = own.state === 'on';
            continue;
        }
        const stored = new Map(mine.filter(r => r.scope === 'cohort').map(r => [r.subject, r.state]));
        if (f.state === 'cohort' && !stored.has(BETA_COHORT))
            stored.set(BETA_COHORT, 'on');
        if (!stored.has(STAFF_COHORT))
            stored.set(STAFF_COHORT, 'on');
        const said = [...stored].filter(([c]) => member.has(c)).map(([, s]) => s);
        if (said.length) {
            out[f.name] = !said.includes('off');
            continue;
        }
        const global = mine.find(r => r.scope === 'global');
        out[f.name] = global ? global.state === 'on' : !!base[f.name];
    }
    return out;
}

/** Whether a feature is on in an evaluated map: a name with no flag (the core) is always on. */
export const flagOn = (flags, name) => !name || !BY_NAME.has(name) || flags?.[name] !== false;
