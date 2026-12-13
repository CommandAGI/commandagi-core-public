/**
 * Settings › feature flags (docs/feature-flags.md § changing a flag): for the person who runs the platform. Lists every
 * flag, sets its global state, sets a cohort's or an account's override, and edits cohort members. The section is listed
 * for an admin only; the routes decide, and their refusal is shown as it was said.
 */
import { h, tool, notice, markLoading } from './dom.js';
import { l10n } from './i18n.js';
import { confirmDialog } from './dialogs.js';
import { flagClient, flagRows } from './flags-client.js';

const STATES = () => [['', l10n('workbench.ui.flags-state-default', 'Shipped')], ['on', l10n('workbench.ui.on', 'On')], ['off', l10n('workbench.ui.off', 'Off')]];
const select = (label, options, value, onChange) => {
    const el = h('select', { class: 'st-select', 'aria-label': label, onChange: () => onChange(el.value) }, ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
    return el;
};
const field = (label, placeholder) => h('input', { class: 'st-select', 'aria-label': label, placeholder, spellcheck: false });

/** `{ section, row, toast }`: the settings page's own parts. Returns the view's element. */
export function flagsView({ section, row, tier, toast }) {
    const client = flagClient(), body = h('div', { class: 'st-flags' });
    const act = run => Promise.resolve().then(run).then(load).catch(e => toast(e.message, true));

    const setGlobal = async (f, picked) => {
        const state = picked || null;
        const yes = await confirmDialog({
            title: l10n('workbench.ui.flags-confirm-title', 'Change {flag} for every account?', { flag: f.name }),
            body: l10n('workbench.ui.flags-confirm-body', 'Cohort and account overrides still win.'),
            confirmLabel: l10n('workbench.ui.flags-confirm-change', 'Change')
        });
        if (yes)
            await client.setFlag(f.name, 'global', '', state);
    };
    const flagRow = f => {
        const hint = [f.description, l10n('workbench.ui.flags-shipped', 'Ships {state}', { state: f.shipped }), f.on ? l10n('workbench.ui.flags-on-for-others', 'On for an account with no override') : l10n('workbench.ui.flags-off-for-others', 'Off for an account with no override')].join(' · ');
        const overrides = f.overrides.map(o => h('div', { class: 'st-inline' },
            h('code', { class: 'st-mono selectable' }, `${o.scope} ${o.subject}: ${o.state}`),
            tool('trash', l10n('workbench.ui.flags-clear-override', 'Clear this override'), () => void act(() => client.setFlag(f.name, o.scope, o.subject, null)))));
        return row(f.name, hint, h('div', { class: 'st-flag-controls', 'data-flag': f.name },
            select(l10n('workbench.ui.flags-global-state', '{flag}: state for every account', { flag: f.name }), STATES(), f.global ?? '', v => void act(() => setGlobal(f, v))),
            ...overrides));
    };
    const overrideForm = rows => {
        const pick = { flag: rows[0]?.name ?? '', scope: 'cohort', state: 'on' }, subject = field(l10n('workbench.ui.flags-subject', 'Cohort or account'), l10n('workbench.ui.flags-subject-hint', 'Cohort name or user id'));
        return row(l10n('workbench.ui.flags-add-override', 'Add an override'), l10n('workbench.ui.flags-add-override-hint', 'An account\'s override wins over its cohorts; between cohorts, off wins'), h('div', { class: 'st-inline', role: 'toolbar', 'aria-label': l10n('workbench.ui.flags-add-override', 'Add an override') },
            select(l10n('workbench.ui.flag', 'Flag'), rows.map(f => [f.name, f.name]), pick.flag, v => { pick.flag = v; }),
            select(l10n('workbench.ui.flags-scope', 'Scope'), [['cohort', l10n('workbench.ui.cohort', 'Cohort')], ['account', l10n('workbench.ui.account', 'Account')]], pick.scope, v => { pick.scope = v; }),
            subject,
            select(l10n('workbench.ui.flags-state', 'State'), STATES().slice(1), pick.state, v => { pick.state = v; }),
            tool('plus', l10n('workbench.ui.flags-add-override', 'Add an override'), () => void act(() => subject.value.trim() ? client.setFlag(pick.flag, pick.scope, subject.value.trim(), pick.state) : null))));
    };
    const cohortRows = cohorts => Object.keys(cohorts).sort().map(name => row(name, l10n('workbench.ui.flags-members', '{count} members', { count: cohorts[name].length }), h('div', { class: 'st-flag-controls', 'data-cohort': name }, ...cohorts[name].map(user => h('div', { class: 'st-inline' },
        h('code', { class: 'st-mono selectable' }, user),
        tool('trash', l10n('workbench.ui.flags-remove-member', 'Take {user} out of {cohort}', { user, cohort: name }), () => void act(() => client.setMember(name, user, false))))))));
    const memberForm = () => {
        const cohort = field(l10n('workbench.ui.cohort', 'Cohort'), l10n('workbench.ui.flags-cohort-hint', 'Cohort name')), user = field(l10n('workbench.ui.flags-user', 'User id'), l10n('workbench.ui.flags-user', 'User id'));
        return row(l10n('workbench.ui.flags-add-member', 'Add a member'), l10n('workbench.ui.flags-add-member-hint', 'A cohort exists while it has members'), h('div', { class: 'st-inline', role: 'toolbar', 'aria-label': l10n('workbench.ui.flags-add-member', 'Add a member') },
            cohort, user,
            tool('plus', l10n('workbench.ui.flags-add-member', 'Add a member'), () => void act(() => cohort.value.trim() && user.value.trim() ? client.setMember(cohort.value.trim(), user.value.trim(), true) : null))));
    };
    async function load() {
        const state = await client.list(), rows = flagRows(state), cohortList = cohortRows(state.cohorts);
        body.replaceChildren(
            section(l10n('workbench.ui.flags', 'Feature flags'),
                h('div', { class: 'st-inline', role: 'toolbar', 'aria-label': l10n('workbench.ui.flags', 'Feature flags') }, tool('refresh', l10n('workbench.ui.refresh', 'Refresh'), () => void act(() => null))),
                ...rows.map(flagRow),
                tier ? tier('flags-overrides', l10n('workbench.ui.flags-add-override', 'Add an override'), null, overrideForm(rows), { open: false }) : overrideForm(rows)),
            section(l10n('workbench.ui.cohorts', 'Cohorts'), ...cohortList, tier ? tier('flags-cohorts-add', l10n('workbench.ui.flags-add-member', 'Add a member'), null, memberForm(), { open: cohortList.length === 0 }) : memberForm()));
    }
    body.append(markLoading(null, { ariaLabel: l10n('workbench.ui.loading', 'Loading…') }));
    void load().catch(e => body.replaceChildren(section(l10n('workbench.ui.flags', 'Feature flags'), notice(e.message, 'error'))));
    return body;
}
