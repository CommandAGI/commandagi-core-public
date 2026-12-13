/**
 * How this computer confines an agent's process, shown where a person seats an agent or makes a grant to one
 * (docs/agent-clis.md § where the person sees it). The facts are `confinement` of GET /agents.
 */
import { h } from './dom.js';
import { icon } from './icons.js';
import { l10n } from './i18n.js';

/** The package that fixes a reason the host gave, found in its words. */
// i18n-ignore: package names and shell commands
const FIXES = [[/passt|pasta/, 'install passt (apt install passt, or dnf install passt)'], [/iproute2/, 'install iproute2 (apt install iproute2)'], [/bubblewrap|bwrap/, 'install bubblewrap (apt install bubblewrap)']];

/** What a person reads of `confinement`: { weak, unconfined, shared, held, reasons, fix }. Null when the host said none. */
export function confinementFacts(c) {
    if (!c)
        return null;
    const unconfined = !c.kind, shared = c.network !== 'own';
    const reasons = [unconfined ? c.reason : null, shared ? c.networkReason : null, c.launchReason].filter(Boolean);
    const fix = FIXES.filter(([re]) => reasons.some(r => re.test(r))).map(([, f]) => f);
    return { weak: unconfined || shared || !!c.launchReason, unconfined, shared, held: c.protected ?? 0, reasons, fix, kind: c.kind, notOpened: c.notOpened ?? [] };
}

/** The agents view's line: words, a tooltip with the reasons and the fix, and a glyph. Null when the host said none. */
export function confinementSummary(c) {
    const f = confinementFacts(c);
    if (!f)
        return null;
    const text = l10n('workbench.ui.confinement-summary', 'Confinement: {kind}; network: {network}; {held} authority files held', { kind: f.kind ?? l10n('workbench.ui.confinement-none', 'None'), network: f.shared ? l10n('workbench.ui.confinement-shared', 'Shared with you') : l10n('workbench.ui.confinement-own', 'Its own'), held: f.held });
    const unopened = f.notOpened.map(n => l10n('workbench.ui.confinement-not-opened', 'Not opened: {entry}: {reason}', { entry: n.entry, reason: n.reason }));
    const title = [...unopened, f.weak ? [...f.reasons, ...f.fix.map(x => l10n('workbench.ui.confinement-fix', 'To fix: {fix}', { fix: x }))].join('\n') : l10n('workbench.ui.confinement-held', 'An agent\'s process cannot reach your loopback services or your local network, and cannot change what grants authority')].join('\n');
    return { text, title, glyph: f.weak ? 'info' : 'check-mark', weak: f.weak };
}

/** The summary as an element: icon and words, the reasons in the tooltip. */
export function confinementLine(c) {
    const s = confinementSummary(c);
    if (!s)
        return null;
    return h('span', { class: ['agent-confinement', s.weak ? 'st-bad' : ''].filter(Boolean).join(' '), title: s.title, 'data-confinement': s.weak ? 'weak' : 'held' }, icon(s.glyph, 14), ' ', s.text);
}

/**
 * The warning above a grant to an agent: one line when the confinement is none or the network is shared. A physical
 * safety message, so it stays English (docs/regions.md § labels). Null when the agent is held, or the host said none.
 */
export function confinementWarning(c) {
    const f = confinementFacts(c);
    if (!f?.weak)
        return null;
    // i18n-ignore: a physical-safety message stays English
    const words = `${f.unconfined ? 'This computer runs agents unconfined' : 'An agent here shares your network'}: it can reach your loopback services${f.unconfined ? ' and the user level' : ''} and the machines of your local network.${f.fix.length ? ` To fix: ${f.fix.join('; ')}.` : ''}`;
    return h('p', { class: 'st-hint st-bad agent-confinement-warning', role: 'alert', title: f.reasons.join('\n') }, icon('info', 14), ' ', words);
}
