/**
 * An opportunity and an experiment, opened from their files (`<name>.opportunity.tsx`, `<name>.experiment.tsx`, or
 * `.py`, `.rs`; docs/market-manager.md). The opportunity's surface shows its stage in its kind's workflow, its next
 * actions, its contacts, its drafts and their approval, its evidence and its moves; the experiment's shows its arms, its
 * objectives by kind (quality, distribution, impact: a kind it does not measure is said) and its decision.
 *
 * Every edit is written into the file's code at once (surface-kit.js codeSurface); its code is "View code" in the
 * pane's ⋯. A stage change writes the stage and its `<move from to at by>` together. "Approve" writes who approved a
 * draft and when: the principal's act, recorded in the file. Approving publishes nothing (docs/market-manager.md §
 * channels: a publish is its own act, under an outreach grant).
 */
import { h, tool } from '../dom.js';
import { l10n } from '../i18n.js';
import { codeFile } from '../../../domain/world/catalogs.js';
import { OPPORTUNITY_STAGES as STAGES } from '../../../domain/world/opportunities.js';
import { codeSurface, surfaceHead, chip, card, field, flag, choice, table, addRow, removeTool, fileLink, none, unknown } from './surface-kit.js';

const OPPORTUNITY = codeFile('\\.opportunity', 'i');
const EXPERIMENT = codeFile('\\.experiment', 'i');
const KINDS = () => ({ collaborator: l10n('workbench.ui.opportunity-kind-collaborator', 'Collaborator'), partnership: l10n('workbench.ui.opportunity-kind-partnership', 'Partnership'), listing: l10n('workbench.ui.opportunity-kind-listing', 'Listing') });
const STATUSES = () => [['open', l10n('workbench.ui.opportunity-status-open', 'Open')], ['waiting', l10n('workbench.ui.opportunity-status-waiting', 'Waiting on them')], ['blocked', l10n('workbench.ui.opportunity-status-blocked', 'Blocked')], ['closed', l10n('workbench.ui.opportunity-status-closed', 'Closed')]];
const OBJECTIVE_KINDS = () => [['quality', l10n('workbench.ui.experiment-quality', 'Quality')], ['distribution', l10n('workbench.ui.experiment-distribution', 'Distribution')], ['impact', l10n('workbench.ui.experiment-impact', 'Business impact')]];
const today = () => new Date().toISOString().slice(0, 10);
const me = ctx => ctx.services?.me?.() ?? 'person:local';

function mountOpportunity(container, file, ctx) {
    function render(s) {
        const d = s.doc, kind = STAGES[d.kind] ? d.kind : 'collaborator', stages = STAGES[kind];
        const late = d.deadline && String(d.deadline).slice(0, 10) < today();
        const setStage = stage => {
            if (!stage || stage === d.stage) return s.draw();
            const closes = stages.closed.includes(stage);
            const status = closes ? 'closed' : d.status === 'closed' ? undefined : d.status;
            const move = { from: d.stage, to: stage, at: new Date().toISOString(), by: me(ctx) };
            const next = { ...d, stage, moves: [...s.list('moves'), move] };
            if (status === undefined) delete next.status; else next.status = status;
            s.write(next);
        };
        const head = surfaceHead({
            glyph: 'crosshair', title: d.title ?? s.path.split('/').pop().replace(OPPORTUNITY, ''), data: { 'data-opportunity-title': '' },
            sub: d.about ?? null,
            chips: [chip(KINDS()[kind] ?? kind, { glyph: kind === 'listing' ? 'store' : 'person', data: { 'data-kind': kind } }),
                d.stage ? chip(d.stage, { glyph: 'step', tone: stages.closed.includes(d.stage) ? 'muted' : '', data: { 'data-stage': d.stage } }) : null,
                d.deadline ? chip(l10n('workbench.ui.opportunity-due', 'Due {day}', { day: String(d.deadline).slice(0, 10) }), { glyph: 'history', tone: late ? 'bad' : '', data: { 'data-deadline': d.deadline } }) : null,
                d.channel ? chip(d.channel, { glyph: 'globe', data: { 'data-channel': d.channel } }) : null],
        });
        const about = card('about', 'crosshair', l10n('workbench.ui.opportunity-about', 'The opportunity'),
            field(l10n('workbench.ui.opportunity-title', 'Title'), d.title, v => v && s.set('title', v), { data: 'title' }),
            h('div', { class: 'tp-row' },
                choice(l10n('workbench.ui.opportunity-stage', 'Stage'), d.stage, [...stages.open, ...stages.closed].map(x => [x, x]), setStage, { data: 'stage' }),
                choice(l10n('workbench.ui.opportunity-status', 'Status'), d.status ?? (stages.closed.includes(d.stage) ? 'closed' : 'open'), STATUSES(), v => s.set('status', v === 'open' && d.status === undefined ? undefined : v), { data: 'status' })),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.opportunity-deadline', 'Deadline'), d.deadline, v => s.set('deadline', v || undefined), { data: 'deadline', placeholder: l10n('workbench.ui.yyyy-mm-dd', 'YYYY-MM-DD') }),
                field(l10n('workbench.ui.opportunity-owner', 'Owner'), d.owner, v => s.set('owner', v || undefined), { data: 'owner', placeholder: 'agent:market-manager' })),
            h('div', { class: 'tp-row' },
                field(l10n('workbench.ui.opportunity-value', 'Expected value'), d.value, v => s.set('value', v === '' ? undefined : String(v)), { data: 'value' }),
                field(l10n('workbench.ui.opportunity-currency', 'Currency'), d.currency, v => s.set('currency', v || undefined), { data: 'currency', placeholder: l10n('workbench.ui.usd', 'USD') })),
            field(l10n('workbench.ui.opportunity-source', 'Where it was found'), d.source, v => s.set('source', v || undefined), { data: 'source' }),
            d.value === undefined ? h('p', { class: 'muted' }, l10n('workbench.ui.opportunity-value-is', 'Expected value: '), unknown(l10n('workbench.ui.opportunity-value-unknown', 'The file states no value'))) : null);

        const actions = s.list('actions');
        const actionRows = actions.map((a, i) => ({
            data: { 'data-action': a.id, ...(a.decision ? { 'data-decision': '' } : {}) },
            cells: [a.title, a.due ? String(a.due).slice(0, 10) : '', a.owner ?? '',
                a.decision ? chip(l10n('workbench.ui.opportunity-needs-owner', 'Needs its owner'), { tone: 'warn', glyph: 'person' }) : '',
                flag(l10n('workbench.ui.opportunity-done', 'Done'), !!a.done, v => s.write({ ...d, actions: actions.map((x, j) => (j === i ? (v ? { ...x, done: today() } : (({ done, ...rest }) => rest)(x)) : x)) }), { data: `actions.${i}.done` }),
                removeTool(a.title, () => s.write({ ...d, actions: actions.filter((_, j) => j !== i) }))],
        }));
        const next = card('actions', 'checks', l10n('workbench.ui.opportunity-next-actions', 'Next actions'),
            actions.length ? table([l10n('workbench.ui.opportunity-action', 'Action'), l10n('workbench.ui.opportunity-due-day', 'Due'), l10n('workbench.ui.opportunity-owner-col', 'Owner'), '', '', ''], actionRows, { 'data-actions': '' }) : none(l10n('workbench.ui.opportunity-no-actions', 'No next action.')),
            addRow(l10n('workbench.ui.opportunity-add-action', 'Add an action'), [[l10n('workbench.ui.opportunity-action', 'Action'), l10n('workbench.ui.opportunity-action-placeholder', 'What to do next')], [l10n('workbench.ui.opportunity-due-day', 'Due'), 'YYYY-MM-DD']], ([title, due]) => {
                const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'action';
                let id = base, n = 2;
                while (actions.some(a => a.id === id)) id = `${base}-${n++}`;
                s.write({ ...d, actions: [...actions, { id, title, ...(due ? { due } : {}), owner: me(ctx) }] });
            }));

        const contacts = card('contacts', 'person', l10n('workbench.ui.opportunity-contacts', 'Contacts'),
            s.list('contacts').length
                ? table([l10n('workbench.ui.opportunity-contact', 'Contact'), l10n('workbench.ui.opportunity-role', 'Role'), ''], s.list('contacts').map((c, i) => ({
                    data: { 'data-contact': c.ref },
                    cells: [/\.vcf$/i.test(c.ref) ? fileLink(s, c.ref) : c.ref, c.role ?? '', removeTool(c.ref, () => s.write({ ...d, contacts: s.list('contacts').filter((_, j) => j !== i) }))],
                })))
                : none(l10n('workbench.ui.opportunity-no-contacts', 'No contact yet: a contact is a card (.vcf) or a relationship, by ref.')),
            addRow(l10n('workbench.ui.opportunity-add-contact', 'Add a contact'), [[l10n('workbench.ui.opportunity-contact', 'Contact'), 'people/ada.vcf'], [l10n('workbench.ui.opportunity-role', 'Role'), '']], ([ref, role]) => {
                if (!s.list('contacts').some(c => c.ref === ref)) s.write({ ...d, contacts: [...s.list('contacts'), { ref, ...(role ? { role } : {}) }] });
            }));

        const drafts = s.list('drafts');
        const draftCards = drafts.map((x, i) => h('div', { class: 'ds-draft', 'data-draft': x.id, 'data-approved': x.approvedBy ? 'yes' : 'no' },
            h('div', { class: 'tp-row' }, x.channel ? chip(x.channel, { glyph: 'globe' }) : null, x.to ? chip(x.to, { glyph: 'person' }) : null,
                x.approvedBy
                    ? chip(l10n('workbench.ui.opportunity-approved-by', 'Approved by {who}, {when}', { who: x.approvedBy, when: String(x.approvedAt).slice(0, 10) }), { tone: 'good', glyph: 'checks', data: { 'data-approval': x.approvedBy } })
                    : chip(l10n('workbench.ui.opportunity-awaiting-approval', 'A draft: nothing is sent until a principal approves it'), { tone: 'warn', glyph: 'pencil' }),
                h('div', { class: 'toolbar' },
                    x.approvedBy ? null : tool('checks', l10n('workbench.ui.opportunity-approve', 'Approve this draft'), () => s.write({ ...d, drafts: drafts.map((y, j) => (j === i ? { ...y, approvedBy: me(ctx), approvedAt: new Date().toISOString() } : y)) }), { 'data-approve': x.id }),
                    removeTool(x.id, () => s.write({ ...d, drafts: drafts.filter((_, j) => j !== i) })))),
            field(l10n('workbench.ui.opportunity-subject', 'Subject'), x.subject, v => s.write({ ...d, drafts: drafts.map((y, j) => (j === i ? ((v ? { ...y, subject: v } : (({ subject, ...rest }) => rest)(y))) : y)) }), { data: `drafts.${i}.subject` }),
            // An approval is of the words it saw: an edit of the body takes the approval away.
            field(l10n('workbench.ui.opportunity-body', 'Text'), x.body, v => v && s.write({ ...d, drafts: drafts.map((y, j) => (j === i ? (({ approvedBy, approvedAt, ...rest }) => ({ ...rest, body: v }))(y) : y)) }), { kind: 'long', data: `drafts.${i}.body` })));
        const draftCard = card('drafts', 'pencil', l10n('workbench.ui.opportunity-drafts', 'Drafts'),
            draftCards.length ? draftCards : none(l10n('workbench.ui.opportunity-no-drafts', 'No draft.')),
            addRow(l10n('workbench.ui.opportunity-add-draft', 'Add a draft'), [[l10n('workbench.ui.opportunity-body', 'Text'), l10n('workbench.ui.opportunity-draft-placeholder', 'The message, post or listing')]], ([body]) => {
                let n = drafts.length + 1;
                while (drafts.some(x => x.id === `draft-${n}`)) n++;
                s.write({ ...d, drafts: [...drafts, { id: `draft-${n}`, ...(d.channel ? { channel: d.channel } : {}), body }] });
            }));

        const evidence = card('evidence', 'paperclip', l10n('workbench.ui.opportunity-evidence', 'Evidence'),
            s.list('evidence').length
                ? table([l10n('workbench.ui.opportunity-fact', 'Fact'), l10n('workbench.ui.opportunity-read-at', 'Read at'), l10n('workbench.ui.opportunity-read-how', 'How'), l10n('workbench.ui.opportunity-read-by', 'By'), l10n('workbench.ui.opportunity-read-when', 'When')],
                    s.list('evidence').map(e => ({ data: { 'data-evidence': e.id }, cells: [e.fact, e.source ? h('a', { href: e.source, target: '_blank', rel: 'noopener' }, e.source) : e.ref ? fileLink(s, e.ref) : '', e.way ?? '', e.by ?? '', e.at ? String(e.at).slice(0, 10) : ''] })))
                : none(l10n('workbench.ui.opportunity-no-evidence', 'No evidence: every fact names where it was read.')));
        const moves = card('moves', 'history', l10n('workbench.ui.opportunity-moves', 'Stage changes'),
            s.list('moves').length
                ? table([l10n('workbench.ui.opportunity-when', 'When'), l10n('workbench.ui.opportunity-from', 'From'), l10n('workbench.ui.opportunity-to', 'To'), l10n('workbench.ui.opportunity-by', 'By')],
                    [...s.list('moves')].sort((a, b) => String(a.at).localeCompare(String(b.at))).map(m => ({ data: { 'data-move': m.at }, cells: [String(m.at).replace('T', ' ').slice(0, 16), m.from ?? '', m.to, m.by] })))
                : none(l10n('workbench.ui.opportunity-no-moves', 'No stage change recorded.')));
        return [head, about, next, contacts, draftCard, evidence, moves];
    }
    return codeSurface(container, file, ctx, { id: 'opportunity', render });
}

function mountExperiment(container, file, ctx) {
    function render(s) {
        const d = s.doc, arms = s.list('arms'), objectives = s.list('objectives');
        const head = surfaceHead({
            glyph: 'flask', title: d.title ?? s.path.split('/').pop().replace(EXPERIMENT, ''), data: { 'data-experiment-title': '' }, sub: d.hypothesis ?? null,
            chips: [d.status ? chip(d.status, { glyph: 'step', data: { 'data-status': d.status } }) : null, d.channel ? chip(d.channel, { glyph: 'globe' }) : null],
        });
        const about = card('about', 'flask', l10n('workbench.ui.experiment-about', 'The experiment'),
            field(l10n('workbench.ui.experiment-title', 'Title'), d.title, v => v && s.set('title', v), { data: 'title' }),
            field(l10n('workbench.ui.experiment-hypothesis', 'Hypothesis'), d.hypothesis, v => s.set('hypothesis', v || undefined), { kind: 'long', data: 'hypothesis' }),
            d.opportunity ? h('p', {}, l10n('workbench.ui.experiment-for', 'For: '), fileLink(s, d.opportunity)) : null);
        const armCard = card('arms', 'columns', l10n('workbench.ui.experiment-arms', 'Arms'),
            arms.length ? table([l10n('workbench.ui.experiment-arm', 'Arm'), l10n('workbench.ui.experiment-file', 'What it shows'), ''], arms.map((a, i) => ({
                data: { 'data-arm': a.id, ...(d.decision?.arm === a.id ? { 'data-chosen': '' } : {}) },
                cells: [a.id, a.file ? fileLink(s, a.file) : a.note ?? '', d.decision ? '' : removeTool(a.id, () => s.write({ ...d, arms: arms.filter((_, j) => j !== i) }))],
            }))) : none(l10n('workbench.ui.experiment-no-arms', 'No arm yet.')),
            addRow(l10n('workbench.ui.experiment-add-arm', 'Add an arm'), [[l10n('workbench.ui.experiment-arm', 'Arm'), 'number'], [l10n('workbench.ui.experiment-file', 'What it shows'), 'hooks/number.txt']], ([id, f]) => {
                const key = id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
                if (key && !arms.some(a => a.id === key)) s.write({ ...d, arms: [...arms, { id: key, ...(f ? { file: f } : {}) }] });
            }));
        // The three kinds are kept apart: one that is not measured is said, never filled by another.
        const objectiveCard = card('objectives', 'crosshair', l10n('workbench.ui.experiment-objectives', 'Objectives'),
            OBJECTIVE_KINDS().map(([k, words]) => {
                const mine = objectives.filter(o => o.kind === k);
                return h('div', { class: 'ds-objectives', 'data-objective-kind': k }, h('strong', {}, words), ' ',
                    mine.length ? mine.map(o => chip(`${o.metric} ${o.direction === 'up' ? '↑' : '↓'}`, { data: { 'data-objective': o.id } })) : unknown(l10n('workbench.ui.experiment-not-measured', 'Not measured')));
            }));
        const decision = card('decision', 'checks', l10n('workbench.ui.experiment-decision', 'Decision'),
            d.decision
                ? h('p', { 'data-decision': d.decision.arm }, l10n('workbench.ui.experiment-decided', '{arm}, decided by {who} on {when}: {why}', { arm: d.decision.arm, who: d.decision.by, when: String(d.decision.at).slice(0, 10), why: d.decision.reason }))
                : none(l10n('workbench.ui.experiment-undecided', 'Not decided: the decision names its arm, who decided, when and why.')));
        return [head, about, armCard, objectiveCard, decision];
    }
    return codeSurface(container, file, ctx, { id: 'experiment', render });
}

export const opportunity = {
    id: 'opportunity', name: 'Opportunity', icon: 'crosshair', extensions: [], match: path => OPPORTUNITY.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountOpportunity(container, file, ctx),
};
export const experiment = {
    id: 'experiment', name: 'Experiment', icon: 'flask', extensions: [], match: path => EXPERIMENT.test(String(path ?? '')), defaults: true, capabilities: { edit: true },
    mount: (container, file, ctx) => mountExperiment(container, file, ctx),
};
