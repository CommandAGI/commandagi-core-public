/**
 * One skill, opened from its file: a `SKILL.md` (instructions, docs/capabilities.md) or a `skill.tsx` (structured steps
 * a computer-use harness replays, docs/computer-use.md § skills and frozen chains). The surface shows it as one
 * capability of the capabilities model (packages/domain/world/capabilities.js): its name, its category, what it gives,
 * the hosts and integrations it requires or suggests, the skills it `equips` when it is a role pack, and the agents near
 * it that equip it (directly, or through a pack).
 *
 * Every edit is written back at once. A SKILL.md's edit is one line of its front matter (`setFront`), or its
 * instructions; the file is saved through the pane (`ctx.save`). A skill.tsx's edit is the smallest edit of its code
 * (surface-kit.js codeSurface). A skill.tsx has no category or requirements of its own: a SKILL.md beside it gives them,
 * and the surface shows that file's, with a link to it.
 */
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { l10n } from '../i18n.js';
import { CATEGORY_IDS, HOSTS, readSkill, setFront, setBody } from '../../../domain/world/capabilities.js';
import { categoryLabel, hostNeeds } from '../react/capabilities.js';
import { put, dirOf } from './plan-shared.js';
import { codeSurface, surfaceHead, chip, card, field, table, removeTool, addRow, fileLink, none, foldersUp, agentsNear, agentList, refFrom, runFile } from './surface-kit.js';

const SKILL_MD = /(^|\/)SKILL\.md$/, SKILL_CODE = /(^|\/)skill\.(tsx|jsx|py|rs)$/i;
const HOST_GLYPH = { desktop: 'laptop', 'this-computer': 'monitor', phone: 'phone' };
const dec = new TextDecoder(), enc = new TextEncoder();

/** A requirement or suggestion as a chip: a host with its glyph, an integration by its id. */
const needChip = id => HOSTS[id] ? chip(HOSTS[id].label, { glyph: HOST_GLYPH[id], title: hostNeeds(id), data: { 'data-needs': id } }) : chip(id, { glyph: 'link', data: { 'data-needs': id } });

/** The skill's name when its file does not say one: its folder's. */
const folderName = path => dirOf(path).split('/').pop() || path;

/**
 * The agents near a skill that equip it (`skills` names its SKILL.md), or equip a pack that equips it (`via`).
 * `packs`: the Drive paths of the packs that equip it.
 */
const equipping = (s, target, packs) => agentsNear(s, (a, p) => {
    const refs = (Array.isArray(a.skills) ? a.skills : []).map(r => refFrom(p, r));
    return refs.includes(target) || refs.some(r => packs.includes(r));
}).then(found => found.map(a => {
    const refs = (Array.isArray(a.doc.skills) ? a.doc.skills : []).map(r => refFrom(a.path, r));
    return { ...a, via: refs.includes(target) ? null : packs.find(p => refs.includes(p)) ?? null };
}));

/** The packs above a SKILL.md that equip it: each SKILL.md in a folder above whose `equips` names this one. */
async function packsOf(source, path) {
    const out = [];
    for (const d of foldersUp(path, 4).slice(1)) {
        const at = d ? `${d}/SKILL.md` : 'SKILL.md';
        const f = await source?.read?.(at).catch(() => null);
        if (f && readSkill(dec.decode(f.bytes)).equips.some(r => refFrom(at, r) === path))
            out.push(at);
    }
    return out;
}

/** The capability card shared by both forms: category, requires, suggests, with a SKILL.md's controls when editable. */
function capabilityCard(skill, { onCategory = null, onNeeds = null, from = null, s = null } = {}) {
    const pick = onCategory ? h('select', { 'aria-label': l10n('workbench.ui.skill-category', 'Category'), 'data-field': 'category' },
        h('option', { value: '' }, l10n('workbench.ui.skill-no-category', 'No category')),
        CATEGORY_IDS.map(id => h('option', { value: id, selected: skill.category === id }, categoryLabel(id)))) : null;
    pick?.addEventListener('change', () => onCategory(pick.value));
    const needs = (k, ids) => h('div', { class: 'ds-chips', [`data-${k}`]: '' }, ids.map(id => h('span', { class: 'ds-chip-row' }, needChip(id), onNeeds ? removeTool(id, () => onNeeds(k, ids.filter(x => x !== id))) : null)));
    return card('capability', 'sparkles', l10n('workbench.ui.skill-section-capability', 'What it needs'),
        from ? h('p', { class: 'muted' }, l10n('workbench.ui.skill-capability-from', 'As its SKILL.md says:'), ' ', fileLink(s, from)) : null,
        pick ? h('label', { class: 'tp-field ds-field' }, l10n('workbench.ui.skill-category', 'Category'), pick)
            : h('p', {}, l10n('workbench.ui.skill-category', 'Category'), ': ', skill.category ? chip(categoryLabel(skill.category)) : h('span', { class: 'muted' }, l10n('workbench.ui.skill-no-category', 'No category'))),
        h('p', { class: 'ds-label' }, l10n('workbench.ui.skill-requires', 'Requires')),
        skill.requires.length ? needs('requires', skill.requires) : none(l10n('workbench.ui.skill-requires-nothing', 'Nothing: it works with no account and no host.')),
        skill.suggests.length ? [h('p', { class: 'ds-label' }, l10n('workbench.ui.skill-suggests', 'Works better with')), needs('suggests', skill.suggests)] : null,
        onNeeds ? addRow(l10n('workbench.ui.skill-add-requirement', 'Add a requirement: a host (desktop, this-computer, phone) or an integration'), [[l10n('workbench.ui.skill-requirement', 'Requirement'), 'github']], ([id]) => onNeeds('requires', [...skill.requires, id.toLowerCase()])) : null,
        skill.errors?.length ? h('p', { class: 'notice warn' }, skill.errors.join(' ')) : null);
}

/** A SKILL.md: its front matter as the capability, its instructions as text. */
function mountSkillMd(container, file, ctx) {
    const path = ctx.path ?? file.path ?? file.name;
    let text = dec.decode(file.bytes ?? new Uint8Array()), stopped = false, agents = null, packs = [], equipped = null;
    const notes = h('div', { class: 'ed-notes', 'data-surface-notes': '' });
    const root = h('div', { class: 'ev-flow ds-view skill-view', 'data-surface': 'skill', 'data-state': 'loading' });
    container.append(notes, root);
    const say = (t, tone = 'muted') => put(notes, t ? h('div', { class: `notice ${tone}` }, t) : null);
    // agentsNear runs each agent file as code, in the shared layer's worker, as a code surface does.
    const s = { path, ctx, get stopped() { return stopped; }, open: p => p && ctx.openFile?.(p) };
    s.declared = async at => (await runFile(ctx.source, at))?.document ?? null;

    async function write(next) {
        if (next === text)
            return;
        const before = text;
        text = next;
        draw();
        const r = await ctx.save?.(enc.encode(next), { type: 'text/markdown' }).catch(e => ({ error: e }));
        if (!r || r.error) {
            text = before;
            say(r?.error?.message ?? l10n('workbench.ui.skill-not-saved', 'The change was not saved.'), 'error');
            draw();
        }
        else
            say('');
    }
    const setField = (k, v) => void write(setFront(text, k, v));

    function draw() {
        if (stopped)
            return;
        root.dataset.state = 'ready';
        const skill = readSkill(text);
        const name = skill.name || folderName(path);
        const head = surfaceHead({
            glyph: skill.equips.length ? 'bookmark' : 'sparkles', title: name, data: { 'data-skill-name': '' }, sub: skill.description || null,
            chips: [
                skill.category ? chip(categoryLabel(skill.category), { data: { 'data-category': skill.category } }) : null,
                skill.equips.length ? chip(l10n('workbench.ui.skill-role-pack', 'A role pack of {count, plural, one {# skill} other {# skills}}', { count: skill.equips.length }), { glyph: 'bookmark' }) : null,
                ...skill.requires.filter(id => HOSTS[id]).map(needChip),
            ],
        });
        const about = card('about', 'doc', l10n('workbench.ui.skill-section-about', 'What it gives'),
            h('div', { class: 'tp-row' }, field(l10n('workbench.ui.skill-name', 'Name'), skill.name, v => setField('name', v), { data: 'name' })),
            field(l10n('workbench.ui.skill-description', 'What it gives, in a sentence'), skill.description, v => setField('description', v), { kind: 'long', data: 'description' }),
            field(l10n('workbench.ui.skill-tags', 'Tags (with commas between them)'), skill.tags.join(', '), v => setField('tags', v ? v.split(',').map(x => x.trim()).filter(Boolean) : []), { data: 'tags' }));
        const capability = capabilityCard(skill, { onCategory: v => setField('category', v), onNeeds: (k, ids) => setField(k, ids) });
        const pack = card('equips', 'bookmark', l10n('workbench.ui.skill-section-equips', 'The skills it equips'),
            skill.equips.length ? h('ul', { class: 'ds-list', 'data-equips': '' }, skill.equips.map(ref => {
                const at = refFrom(path, ref), got = equipped?.get(at);
                return h('li', { class: 'ds-row', 'data-equip': ref }, at ? fileLink(s, at, got?.name || folderName(at)) : h('code', {}, ref),
                    h('span', { class: 'muted ds-grow' }, got?.description ?? ''),
                    removeTool(got?.name || ref, () => setField('equips', skill.equips.filter(x => x !== ref))));
            })) : none(l10n('workbench.ui.skill-equips-none', 'It equips no other skill: it is one skill, not a role pack.')),
            packs.length ? h('p', { class: 'muted', 'data-packs': '' }, l10n('workbench.ui.skill-in-packs', 'Equipped by the role pack'), ' ', packs.map(p => fileLink(s, p, folderName(p)))) : null);
        const body = h('textarea', { 'aria-label': l10n('workbench.ui.skill-instructions', 'Its instructions'), rows: 10, class: 'ds-body', 'data-field': 'body' });
        body.value = skill.body;
        body.textContent = skill.body;
        body.addEventListener('change', () => void write(setBody(text, body.value)));
        const instructions = card('body', 'scroll', l10n('workbench.ui.skill-section-instructions', 'Its instructions'), body);
        const used = card('agents', 'bot', l10n('workbench.ui.skill-section-agents', 'Agents that use it'),
            agentList(s, agents, { empty: l10n('workbench.ui.skill-no-agents', 'No agent near this file equips it.'), extra: a => a.via ? chip(l10n('workbench.ui.skill-via-pack', 'Through {pack}', { pack: folderName(a.via) }), { glyph: 'bookmark' }) : null }));
        put(root, head, about, capability, pack, used, instructions);
    }

    draw();
    (async () => {
        const skill = readSkill(text);
        equipped = new Map();
        for (const ref of skill.equips) {
            const at = refFrom(path, ref), f = at ? await ctx.source?.read?.(at).catch(() => null) : null;
            if (f)
                equipped.set(at, readSkill(dec.decode(f.bytes)));
        }
        packs = await packsOf(ctx.source, path).catch(() => []);
        draw();
        agents = await equipping(s, path, packs).catch(() => []);
        draw();
    })();
    return () => { stopped = true; };
}

/** A skill.tsx: its steps, its reply, and the capability its SKILL.md beside it gives. */
function mountSkillCode(container, file, ctx) {
    let beside = undefined, agents = null;
    const kindOfStep = st => ['tool', 'script', 'skill', 'expr', 'see'].find(k => st[k] !== undefined) ?? '?';
    const stepWords = k => ({
        tool: l10n('workbench.ui.skill-step-tool', 'Calls a tool'), script: l10n('workbench.ui.skill-step-script', 'Runs a script'), skill: l10n('workbench.ui.skill-step-skill', 'Plays a skill'),
        expr: l10n('workbench.ui.skill-step-expr', 'Works out'), see: l10n('workbench.ui.skill-step-see', 'Looks'),
    })[k] ?? k;

    function render(s) {
        const d = s.doc, steps = s.list('steps'), name = folderName(s.path);
        const tools = [...new Set(steps.filter(st => st.tool).map(st => st.tool))];
        const head = surfaceHead({
            glyph: 'sparkles', title: beside?.skill?.name || name, data: { 'data-skill-name': '' }, sub: d.about ?? null,
            chips: [
                beside?.skill?.category ? chip(categoryLabel(beside.skill.category)) : null,
                chip(l10n('workbench.ui.skill-n-steps', '{count, plural, one {# step} other {# steps}}', { count: steps.length }), { glyph: 'list' }),
                d.origin ? chip(d.origin, { glyph: 'history', title: l10n('workbench.ui.skill-origin', 'Where it came from') }) : null,
            ],
        });
        const about = card('about', 'doc', l10n('workbench.ui.skill-section-about', 'What it gives'),
            field(l10n('workbench.ui.skill-about', 'What it does, in a sentence'), d.about, v => s.set('about', v), { kind: 'long', data: 'about' }),
            field(l10n('workbench.ui.skill-reply', 'What it says when it is done'), d.reply, v => s.set('reply', v), { data: 'reply' }));
        const capability = beside === undefined ? card('capability', 'sparkles', l10n('workbench.ui.skill-section-capability', 'What it needs'), none(l10n('workbench.ui.skill-reading', 'Reading…')))
            : beside ? capabilityCard(beside.skill, { from: beside.path, s })
                : card('capability', 'sparkles', l10n('workbench.ui.skill-section-capability', 'What it needs'),
                    tools.length ? [h('p', { class: 'ds-label' }, l10n('workbench.ui.skill-tools-it-calls', 'The tools it calls')), h('div', { class: 'ds-chips', 'data-tools': '' }, tools.map(t => chip(t, { glyph: 'gear' })))] : null,
                    none(l10n('workbench.ui.skill-no-skill-md', 'No category or requirement: a SKILL.md beside it gives them.')));
        const stepsCard = card('steps', 'list', l10n('workbench.ui.skill-section-steps', 'Its steps'),
            steps.length ? table(['', l10n('workbench.ui.skill-step-does', 'Does'), l10n('workbench.ui.skill-step-what', 'What'), l10n('workbench.ui.skill-step-args', 'With'), l10n('workbench.ui.skill-step-as', 'Keeps as'), ''],
                steps.map((st, i) => {
                    const k = kindOfStep(st), target = k === 'script' || k === 'skill' ? refFrom(s.path, k === 'skill' ? `${st.skill}/skill.tsx` : st.script) : null;
                    return { data: { 'data-step': String(i) }, cells: [String(i + 1), stepWords(k), target ? fileLink(s, target, st[k]) : h('code', {}, String(st[k])),
                        h('code', {}, st.args ? JSON.stringify(st.args) : ''),
                        field(l10n('workbench.ui.skill-step-as-of', 'What step {n} keeps its value as', { n: i + 1 }), st.as, v => s.setIn('steps', i, 'as', v), { data: `steps.${i}.as` }),
                        removeTool(l10n('workbench.ui.skill-step-n', 'Step {n}', { n: i + 1 }), () => s.remove('steps', i))] };
                })) : none(l10n('workbench.ui.skill-no-steps', 'No steps yet.')));
        const used = card('agents', 'bot', l10n('workbench.ui.skill-section-agents', 'Agents that use it'),
            agentList(s, agents, { empty: l10n('workbench.ui.skill-no-agents', 'No agent near this file equips it.') }));
        return [head, about, capability, stepsCard, used];
    }

    return codeSurface(container, file, ctx, {
        id: 'skill', render,
        ready: async s => {
            const md = dirOf(s.path) ? `${dirOf(s.path)}/SKILL.md` : 'SKILL.md';
            const f = await ctx.source?.read?.(md).catch(() => null);
            beside = f ? { path: md, skill: readSkill(dec.decode(f.bytes)) } : null;
            s.draw();
            agents = await equipping(s, md, beside ? await packsOf(ctx.source, md).catch(() => []) : []).catch(() => []);
            s.draw();
        },
    });
}

export default {
    id: 'skill', name: 'Skill', icon: 'sparkles', extensions: [], match: path => SKILL_MD.test(String(path ?? '')) || SKILL_CODE.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => (SKILL_MD.test(ctx.path ?? file.path ?? file.name) ? mountSkillMd(container, file, ctx) : mountSkillCode(container, file, ctx)),
};
