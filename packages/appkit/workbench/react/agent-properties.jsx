/**
 * An agent's cost and work as first-class properties (docs/agents.md § an agent's cost and work): its plan or price,
 * what it spent in the period, the work it did, dollars per task and tasks per $100, and its sign-in's windows. One row
 * of the host's `GET /agents/cost` (packages/domain/world/agent-cost.js memberCosts). A shared sign-in says so, and shows
 * the agent's share beside the account's total; the usage policy's caps hold for the whole sign-in.
 */
import { createElement as h } from 'react';
import { l10n } from '../i18n.js';
import { limitWords } from '../agents.js';

const usd = v => (v === null || v === undefined ? '—' : `$${v < 10 ? v.toFixed(2) : v.toFixed(0)}`);
const pct = v => `${Math.round(v * 100)}%`;
const day = iso => (iso ? iso.slice(0, 16).replace('T', ' ') : '');

/** A property row (docs/regions.md § property rows): the label column, the value and its notes in the value column. */
function Row({ label, children, id }) {
    return h('div', { className: 'grid grid-cols-[var(--rdock-cols,minmax(0,1fr)_minmax(0,48%))] items-baseline gap-2 py-1', 'data-agent-property': id },
        h('div', { className: 'text-text-soft truncate text-[11.5px]' }, label),
        h('div', { className: 'flex min-w-0 flex-col items-end gap-0.5 text-right text-[11.5px]' }, children));
}

const basisWords = c => c.basis === 'own turns' ? l10n('workbench.ui.cost-basis-own-turns', 'Its own turns only: {weekly} of the weekly window, at the plan\'s price of one week', { weekly: pct(c.agentWeekly) })
    : c.basis === 'split' ? l10n('workbench.ui.cost-basis-split-share', 'Its share ({share}) of the plan\'s days (days run: {days}), split by the agents\' use of it', { share: pct(c.share), days: c.period.days })
        : c.basis === 'whole plan' ? l10n('workbench.ui.cost-basis-day-of-plan', 'A day of the plan ({daily}) for each day it ran (days run: {days}): no other agent or person uses the sign-in', { days: c.period.days, daily: usd(c.plan.usdPerMonth / (365.25 / 12)) })
            : c.basis === 'api' ? l10n('workbench.ui.cost-basis-api-priced', 'Each turn at the cost the CLI reported, or its tokens at its model\'s catalog price') : '';
/** How the turns were priced; a turn with no price makes the total unknown, and says why. */
const pricingWords = c => c.pricing.unknown
    ? l10n('workbench.ui.agent-cost-unknown-turns', 'Turns with no price: {unknown} of {turns} ({why}); the priced turns: {usd}', { unknown: c.pricing.unknown, turns: c.turns, why: c.pricing.why, usd: usd(c.pricing.pricedUsd) })
    : l10n('workbench.ui.agent-cost-priced-turns', 'Turns at the cost the CLI reported: {reported}; at the catalog\'s prices: {catalog}', { reported: c.pricing.reported, catalog: c.pricing.catalog });

/** The properties of one agent: `cost` is one member row of GET /agents/cost. */
export function AgentProperties({ cost: c }) {
    if (!c) return h('p', { className: 'text-muted text-xs' }, l10n('workbench.ui.no-cost-records', 'No turn of this agent is recorded in the period.'));
    const caps = c.caps ? [c.caps.weekly !== undefined ? l10n('workbench.ui.cap-weekly', 'Weekly {cap}', { cap: pct(c.caps.weekly) }) : null, c.caps.fiveHour !== undefined ? l10n('workbench.ui.cap-five-hour', 'Five-hour {cap}', { cap: pct(c.caps.fiveHour) }) : null].filter(Boolean).join(' · ') : null;
    return h('div', { className: 'flex flex-col', 'data-agent-properties': c.member },
        h(Row, { id: 'plan', label: l10n('workbench.ui.agent-plan', 'Plan') },
            c.plan ? h('span', null, l10n('workbench.ui.agent-plan-price', '{plan} · {price} a month', { plan: c.plan.name, price: usd(c.plan.usdPerMonth) }), ' ',
                h('a', { className: 'text-accent text-xs hover:underline', href: c.plan.source, target: '_blank', rel: 'noreferrer' }, c.plan.evidence === 'checked' ? l10n('workbench.ui.price-checked', 'Price checked') : l10n('workbench.ui.price-reported', 'Price reported')),
                h('div', { className: 'text-muted text-xs' }, c.plan.declared ? l10n('workbench.ui.plan-declared', 'Declared in agents.plans for sign-in {signIn}', { signIn: c.signIn ?? c.cli }) : l10n('workbench.ui.plan-read', 'As the CLI says of sign-in {signIn}', { signIn: c.signIn ?? c.cli })),
                c.plan.mismatch ? h('div', { className: 'text-warn text-xs' }, c.plan.mismatch) : null)
                : c.apiKey ? l10n('workbench.ui.agent-plan-api-key', 'An API key: each turn costs what the provider charges')
                    : h('span', { className: 'text-warn' }, c.planWhy)),
        c.shared ? h(Row, { id: 'shared', label: l10n('workbench.ui.agent-shared', 'Shared') },
            h('div', { className: 'text-warn' }, l10n('workbench.ui.shared-with-your-own-use', 'Shared with your own use: {who}', { who: c.shared })),
            h('div', { className: 'text-muted text-xs' }, l10n('workbench.ui.shared-split-account', 'This agent {agent} · the whole account {account} (days its agents ran: {days})', { agent: usd(c.spendUsd), account: usd(c.accountUsd), days: c.period.days }))) : null,
        h(Row, { id: 'spend', label: l10n('workbench.ui.agent-spend', 'Spend this period') },
            h('span', { 'data-agent-spend': c.spendUsd ?? '' }, usd(c.spendUsd)),
            h('div', { className: 'text-muted text-xs' }, basisWords(c)),
            c.apiKey ? h('div', { className: c.pricing.unknown ? 'text-warn text-xs' : 'text-muted text-xs', 'data-agent-pricing': '' }, pricingWords(c)) : null,
            h('div', { className: 'text-muted text-xs' }, l10n('workbench.ui.agent-period', '{from} to {to} UTC', { from: day(c.period.from), to: day(c.period.to) }))),
        h(Row, { id: 'work', label: l10n('workbench.ui.agent-work', 'Work done') },
            l10n('workbench.ui.agent-work-counts', '{done} done · {blocked} blocked · {released} let go · {work} work units', { done: c.done, blocked: c.blocked, released: c.released + c.interrupted, work: c.work.toFixed(1) }),
            c.suspect ? h('div', { className: 'text-warn text-xs', 'data-agent-suspect': c.suspect }, l10n('workbench.ui.agent-work-suspects', '{suspect} of them merged where a gate then failed: each counts half', { suspect: c.suspect })) : null,
            h('div', { className: 'text-muted text-xs' }, l10n('workbench.ui.agent-work-unit', 'A work unit is a task done, weighted by the lines it changed; a merge whose gate failed counts half'))),
        h(Row, { id: 'per-dollar', label: l10n('workbench.ui.agent-per-dollar', 'Per dollar') },
            h('span', { 'data-agent-per-task': c.usdPerTask ?? '' }, l10n('workbench.ui.agent-usd-per-task', '{usd} a task · {tasks} tasks per $100 · {work} work units per $100', { usd: usd(c.usdPerTask), tasks: c.tasksPer100Usd === null ? '—' : c.tasksPer100Usd.toFixed(1), work: c.workPer100Usd === null ? '—' : c.workPer100Usd.toFixed(1) }))),
        !c.apiKey && c.pricing.reported + c.pricing.catalog ? h(Row, { id: 'api-equivalent', label: l10n('workbench.ui.agent-api-equivalent', 'At API prices') },
            l10n('workbench.ui.agent-api-equivalent-of-tokens', '{usd}: what its tokens would cost on the API', { usd: usd(c.apiEquivalentUsd) }),
            h('div', { className: c.pricing.unknown ? 'text-warn text-xs' : 'text-muted text-xs' }, pricingWords(c))) : null,
        h(Row, { id: 'windows', label: l10n('workbench.ui.agent-windows', 'Usage of its windows') },
            // i18n-ignore: the windows as the CLI reports them
            limitWords(c.limit) || (c.accountWeekly !== null ? `seven day ${pct(c.accountWeekly)}` : '—'),
            h('div', { className: 'text-muted text-xs' }, c.shared ? l10n('workbench.ui.windows-of-the-account', 'The account\'s use, your own included; this agent\'s turns raised the weekly window by {weekly}', { weekly: pct(c.agentWeekly) }) : l10n('workbench.ui.windows-of-the-sign-in', 'The sign-in\'s use; this agent\'s turns raised the weekly window by {weekly}', { weekly: pct(c.agentWeekly) })),
            caps ? h('div', { className: 'text-muted text-xs', 'data-agent-caps': '' }, l10n('workbench.ui.caps-hold-for-the-sign-in', 'The usage policy gives no turn at {caps} of the whole sign-in{own}', { caps, own: c.shared ? l10n('workbench.ui.caps-protect-your-own-use', ', so your own use keeps its room') : '' })) : null));
}
