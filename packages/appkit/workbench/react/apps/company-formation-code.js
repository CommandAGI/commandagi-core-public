/**
 * The company's registered agents in its code (`<RegisteredAgent>`, the SDK's `company-formation.ts`) and what a
 * `<Paper kind="filing">` says about its filing: their attributes in the order they are written, and the agents'
 * elements in the company's tree, which `./company-code.js` writes back. Parts have no ids, so they are matched by
 * meaning, as registrations are (docs/company-substrate.md § formation and filings).
 */
import { attrsOf, restOf } from '../../../../domain/document/code/write-back.ts';
import { l10n } from '../../i18n.js';

export const FORMATION_CODE_TAGS = Object.freeze({
    RegisteredAgent: { props: ['jurisdiction', 'name', 'address', 'since'], always: ['jurisdiction', 'name'] },
});
/** A filing paper's own attributes, after every paper's. */
export const FILING_PAPER_PROPS = Object.freeze(['rule', 'period', 'due', 'submitted', 'accepted', 'confirmation']);
/** The company document's keys this part adds. */
export const FORMATION_KEYS = ['registeredAgents'];

/** The `<RegisteredAgent>` children of a company, in the order the file writes them. */
export function formationChildren(c, sources = {}) {
    const tag = FORMATION_CODE_TAGS.RegisteredAgent;
    return (c.registeredAgents ?? []).map((a, i) => ({
        tag: 'RegisteredAgent', label: l10n('workbench.ui.registered-agent-n-jurisdiction', 'Registered agent {n} ({jurisdiction})', { n: i + 1, jurisdiction: a.jurisdiction }),
        attrs: attrsOf(tag, a), children: [], source: sources[`registeredAgents/${i}`], ...(restOf(a, tag.props) ? { rest: restOf(a, tag.props) } : {}),
    }));
}
