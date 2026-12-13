/**
 * A company's rounds in code: the `<Round>` and `<Investment>` elements of `<Name>.company.tsx` (the SDK's
 * `business-equity.ts`; docs/formats.md § companies, "a round, pro forma"), as the parts of the company's tree that
 * `./company-code.js` writes back. A round's attributes are written in this order; its investments are its children.
 * PURE: documents in, tree parts out.
 */
import { attrsOf, restOf } from '../../../../domain/document/code/write-back.ts';
import { l10n } from '../../i18n.js';

/** The vocabulary: each tag's attributes in the order they are written, and those written even when they say nothing. */
export const ROUND_TAGS = Object.freeze({
    Round: { props: ['name', 'date', 'preMoney', 'raise', 'currency', 'poolTarget', 'poolTopUp', 'pricePlaces', 'stockClass'], always: ['name', 'preMoney'] },
    Investment: { props: ['stakeholder', 'amount', 'instrument'], always: ['stakeholder', 'amount'] },
});

/** The company's rounds as tree parts, each with its investments; `sources` (from the run) say where each was written. */
export function roundsTree(c, sources = {}) {
    return (c.rounds ?? []).map((r, i) => {
        const rest = restOf(r, [...ROUND_TAGS.Round.props, 'investments']);
        return {
            tag: 'Round', label: l10n('workbench.ui.the-round-name', 'The round {name}', { name: r.name }), attrs: attrsOf(ROUND_TAGS.Round, r), source: sources[`rounds/${i}`], ...(rest ? { rest } : {}),
            children: (r.investments ?? []).map((x, j) => {
                const more = restOf(x, ROUND_TAGS.Investment.props);
                return { tag: 'Investment', label: l10n('workbench.ui.investment-n-in-name', 'Investment {n} in {name}', { n: j + 1, name: r.name }), attrs: attrsOf(ROUND_TAGS.Investment, x), children: [], source: sources[`rounds/${i}/investments/${j}`], ...(more ? { rest: more } : {}) };
            }),
        };
    });
}
