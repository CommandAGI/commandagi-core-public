/**
 * A CONNECTED ACCOUNT'S MODEL FLOOR (docs/services.md § an account's model floor): the least an agent must run to
 * use a connected account. "Only an agent on anthropic/claude-opus-5-5 at medium effort or higher may touch Gmail."
 *
 * The floor is the setting `connections.modelFloor` of the account that holds the connection (a person's user
 * level for their own accounts, an organisation's level for its), merged broad → specific like every setting
 * (global, the owner accounts, the account itself; never a folder, which anyone may hand you). It is an object of
 * what the floor covers → the floor:
 *
 *   "*"                 every connected account of the scope
 *   "<integration id>"  every account of one integration (gmail, slack)
 *   "<connection id>"   one account
 *
 * The most specific key present wins (the account, then its integration, then "*"); its value is one floor, a list
 * of floors (any one met is enough: "opus 5.5 at medium, or gpt-6-luna at high"), or `false` (no floor from this
 * key: one account of a scope whose "*" names a floor is exempt). A floor is `{ model, effort? }`.
 *
 * "OR HIGHER" IS DEFINED ONLY WHERE THE PROVIDER ITSELF PUBLISHES AN ORDER. Anthropic names its tiers (haiku,
 * sonnet, opus, fable), so a floor on one tier is met by that tier at the floor's version or later, and by every
 * higher tier at any version: the tier is the class the provider sells, the version its generation within the class
 * (MODEL_TIERS; Fable sits above Opus as the lineup's own order and prices list it, migrations 0047 and 0569).
 * Nothing orders one provider's models against another's, or OpenAI's luna, sol and astra against each other, so
 * elsewhere "or higher" is the same model at the same or a later version, and a floor that admits another model
 * lists it. Effort has one order, the CLIs' own: low < medium < high < xhigh < max < ultra.
 *
 * WHAT AN AGENT RUNS IS NEVER ITS OWN CLAIM. The door reads the agent's record (the platform's `agents` row: an API
 * harness runs `model_id` at `model_effort`, a CLI harness runs `cli_model` at `model_effort`) or the harness's own
 * note of the turn (a local host records the model and effort it launched, and the model the CLI then reported),
 * never a header or a tool argument. An agent whose model cannot be placed (none, a program, a per-turn route, a name
 * no provider rule reads) has no verifiable model and is refused by every floor; a floor that names an effort refuses
 * an agent whose effort is unknown. A person runs no model, so a floor does not describe a person: a person's own
 * call through a scope they manage passes, exactly as it is not held to the account's level. This is not a privilege
 * of people over agents (AGENTS.md § autonomy): the floor measures the one thing it can, the model, and a person has
 * none.
 */
export const MODEL_FLOOR_KEY = 'connections.modelFloor';
/** The reasoning efforts in one order (Claude Code's low … max; Codex adds ultra above max). */
export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
/** Each provider's own tier order, lowest first. A provider not here orders nothing: same model, later version. */
export const MODEL_TIERS = Object.freeze({
    anthropic: Object.freeze(['haiku', 'sonnet', 'opus', 'fable']),
});
const PROVIDER_LABEL = Object.freeze({ anthropic: 'Anthropic', openai: 'OpenAI' });
/** A floor's key: `*`, an integration's catalog id, or a connection's id (the platform's row id). */
const FLOOR_KEY = /^[A-Za-z0-9][A-Za-z0-9_:.-]{0,99}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9_./:[\]=-]{0,199}$/;
const MAX_KEYS = 200, MAX_FLOORS = 8;
const plain = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The provider a bare model id belongs to, by its name alone: the forms the shipped CLIs write (claude-opus-5-5,
 * gpt-6-luna, gemini-3-pro, grok-5). These are model ids, a machine vocabulary, not a person's words.
 */
function bareProvider(name) {
    if (/^claude(-|$)/.test(name)) return 'anthropic';
    if (/^(gpt|o\d|chatgpt)(-|$)/.test(name)) return 'openai';
    if (/^gemini(-|$)/.test(name)) return 'google';
    if (/^grok(-|$)/.test(name)) return 'xai';
    return null;
}

/**
 * A model id read into what a floor compares: `{ provider, family, tier, version, variant, id }`, or null when the
 * id names no provider. `anthropic/claude-opus-5-5`, `claude-opus-5-5-20261001`, `anthropic/opus-5.5`,
 * `claude-opus-5-5[1m]`, `openrouter/deepseek/deepseek-v4-pro`, `gpt-6.1-sol`. A route's id names the route first
 * and the maker next (`openrouter/deepseek/…`): the maker is the provider. Pure.
 */
export function parseModel(id) {
    if (typeof id !== 'string') return null;
    let text = id.trim().toLowerCase().replace(/\[[^\]]*\]$/, '');
    const parts = text.split('/').filter(Boolean);
    if (!parts.length) return null;
    const name = parts.at(-1);
    const provider = parts.length >= 2 ? parts.at(-2) : bareProvider(name);
    if (!provider || !name) return null;
    // A trailing date (claude-opus-5-5-20261001) is a snapshot of the same model. The name is words (the family),
    // then numbers (the version), then words again (the variant: luna, flash, pro); a word with a number glued on
    // (qwen3, v4) starts the version; a number of 4 or more digits after the variant is a build (flash-1017).
    const tokens = name.replace(/-(\d{8})$/, '').split(/[-._]/).filter(Boolean);
    const family = [], version = [], variant = [];
    let state = 'family';
    for (const token of tokens) {
        const m = /^([a-z]*)(\d*)$/.exec(token);
        const letters = m?.[1] ?? '', digits = m?.[2] ?? '';
        const shaped = m && (letters || digits);
        if (state === 'family') {
            if (!shaped) { family.push(token); continue; }
            if (letters) family.push(letters);
            if (digits) { version.push(Number(digits)); state = 'version'; }
            continue;
        }
        if (state === 'version' && shaped && !letters) { version.push(Number(digits)); continue; }
        state = 'variant';
        if (shaped && !letters && digits.length >= 4) continue;
        variant.push(token);
    }
    // Anthropic's tier is the family word after `claude` (claude-opus-5-5), the family itself (opus-5.5), or the
    // first word of the variant (claude-3-5-sonnet).
    const tiers = MODEL_TIERS[provider];
    const tierWord = family.filter(w => w !== 'claude').at(-1) ?? variant[0] ?? null;
    const tier = tiers && tierWord && tiers.includes(tierWord) ? tierWord : null;
    return { provider, family: family.join('-'), tier, version, variant: variant.join('-'), id: `${provider}/${name}` };
}

const cmpVersion = (a, b) => {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i++) {
        const d = (a[i] ?? 0) - (b[i] ?? 0);
        if (d) return d;
    }
    return 0;
};
const describeModel = m => `${PROVIDER_LABEL[m.provider] ?? m.provider}'s`;

/** One floor's check of one model id: `{ ok }`, or `{ ok: false, why }` in words. Pure. */
export function modelMeets(floorModel, ranModel) {
    const floor = parseModel(floorModel), ran = parseModel(ranModel);
    if (!floor) return { ok: false, why: `the floor's model ${JSON.stringify(floorModel)} names no provider` };
    if (!ran) return { ok: false, why: 'no verifiable model' };
    if (ran.provider !== floor.provider) return { ok: false, why: `${ran.id} is not ${describeModel(floor)}` };
    const tiers = MODEL_TIERS[floor.provider];
    if (tiers && floor.tier) {
        if (!ran.tier) return { ok: false, why: `${ran.id} is in no tier of ${describeModel(floor)} lineup (${tiers.join(' < ')})` };
        const d = tiers.indexOf(ran.tier) - tiers.indexOf(floor.tier);
        if (d < 0) return { ok: false, why: `${ran.tier} is below ${floor.tier} in ${describeModel(floor)} lineup` };
        if (d > 0) return { ok: true };
        if (cmpVersion(ran.version, floor.version) < 0) return { ok: false, why: `${ran.id} is an earlier ${floor.tier} than ${floor.id}` };
        return { ok: true };
    }
    if (ran.family !== floor.family || ran.variant !== floor.variant)
        return { ok: false, why: `${ran.id} is not ${floor.id}, and ${describeModel(floor)} models have no declared order` };
    if (cmpVersion(ran.version, floor.version) < 0) return { ok: false, why: `${ran.id} is an earlier version than ${floor.id}` };
    return { ok: true };
}

/** One floor's check of a run `{ model, effort }`: the model, then the effort when the floor names one. Pure. */
export function floorMeets(floor, ran) {
    const m = modelMeets(floor.model, ran?.model ?? null);
    if (!m.ok) return m;
    if (!floor.effort) return { ok: true };
    const effort = ran?.effort ?? null;
    if (!effort || !EFFORTS.includes(effort)) return { ok: false, why: `its effort is unknown (the floor asks ${floor.effort} or higher)` };
    if (EFFORTS.indexOf(effort) < EFFORTS.indexOf(floor.effort)) return { ok: false, why: `effort ${effort} is below ${floor.effort}` };
    return { ok: true };
}

const asList = v => (Array.isArray(v) ? v : [v]);

/**
 * The floor that covers one account, from the merged setting: `{ key, floors }`, where `key` is the entry that
 * answered (`<connection id>`, `<integration id>`, `*`, or null when none does) and `floors` the list to meet (null:
 * no floor). Pure.
 */
export function floorFor(entries, { connection = null, integration = null } = {}) {
    if (!plain(entries)) return { key: null, floors: null };
    for (const key of [connection, integration, '*']) {
        if (!key || !Object.hasOwn(entries, key)) continue;
        const v = entries[key];
        if (v === false || v === null || v === undefined) return { key, floors: null };
        return { key, floors: asList(v) };
    }
    return { key: null, floors: null };
}

/** A floor in words: "anthropic/claude-opus-5-5 at medium or higher"; a list joined by " or ". Pure. */
export function describeFloor(floors) {
    if (!floors?.length) return 'no floor';
    return floors.map(f => (f.effort ? `${f.model} at ${f.effort} or higher` : `${f.model} or higher`)).join(', or ');
}

/** What an agent runs, in words: "anthropic/claude-sonnet-5-5 at medium", "no verifiable model (…)". Pure. */
export function describeRan(ran) {
    if (!ran?.model) return ran?.why ? `no verifiable model (${ran.why})` : 'no verifiable model';
    return ran.effort ? `${ran.model} at ${ran.effort}` : `${ran.model} at an unknown effort`;
}

/**
 * The verdict of one account's floor on what an agent runs: `{ key, floors, ok: true }` when no floor covers the
 * account or one of its floors is met, else `{ key, floors, ok: false, why }`, `why` the reason of each floor in
 * turn. `ran` is `{ model, effort, why? }` from the agent's record or its harness, never from the agent. Pure.
 */
export function floorVerdict(entries, ids, ran) {
    const { key, floors } = floorFor(entries, ids);
    if (!floors) return { key, floors, ok: true };
    const reasons = [];
    for (const f of floors) {
        const r = floorMeets(f, ran);
        if (r.ok) return { key, floors, ok: true, met: f };
        reasons.push(r.why);
    }
    return { key, floors, ok: false, why: [...new Set(reasons)].join('; ') };
}

/** One floor's check for the settings schema: `{ model, effort? }` and nothing else, the model naming a provider. */
export function floorOk(f) {
    if (!plain(f)) return false;
    if (!Object.keys(f).every(k => k === 'model' || k === 'effort')) return false;
    if (typeof f.model !== 'string' || !MODEL_ID.test(f.model) || !parseModel(f.model)) return false;
    return f.effort === undefined || EFFORTS.includes(f.effort);
}

/** The setting's check: an object of key → false | a floor | a list of at most 8 floors. */
export function modelFloorOk(v) {
    if (!plain(v) || Object.keys(v).length > MAX_KEYS) return false;
    return Object.entries(v).every(([k, x]) => (k === '*' || FLOOR_KEY.test(k)) && (x === false || floorOk(x) || (Array.isArray(x) && x.length >= 1 && x.length <= MAX_FLOORS && x.every(floorOk))));
}
export const MODEL_FLOOR_DESCRIBE = 'an object of "*", an integration id or a connection id → false (no floor), { "model": "<provider>/<model>", "effort"?: low | medium | high | xhigh | max | ultra }, or a list of up to 8 of them (any one met is enough)';
