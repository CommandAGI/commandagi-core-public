/**
 * A company's deals in code: the `<Pipeline>` with its `<DealStage>`s and the `<Deal>` elements of `<Name>.company.tsx`,
 * each with its `<DealMove>`s (the SDK's `company-deals.ts`; docs/formats.md § companies, "deals"), as the parts of the
 * company's tree that `./company-code.js` writes back. Attributes are written in this order; deals and stages are
 * matched by their ids, so a stage moved in the pipeline rewrites one attribute and adds one `<DealMove>`, and a deal
 * removed loses its lines. PURE: documents in, tree parts out.
 */
import { attrsOf, restOf } from '../../../../domain/document/code/write-back.ts';
import { l10n } from '../../i18n.js';

/** The vocabulary: the tags' attributes in the order they are written, and those written even when they say nothing. */
export const DEAL_TAGS = Object.freeze({
    Pipeline: { props: ['staleDays'], always: [] },
    DealStage: { props: ['id', 'label', 'probability'], always: ['id', 'probability'] },
    Deal: { props: ['id', 'title', 'counterparty', 'stage', 'value', 'currency', 'expected', 'closed', 'owner', 'since', 'probability', 'probabilityReason', 'source', 'note'], always: ['id', 'title', 'stage'] },
    DealMove: { props: ['from', 'to', 'at', 'by', 'note'], always: ['to', 'at'] },
});
const DEAL_KEYS = [...DEAL_TAGS.Deal.props, 'moves'];

const leaf = (tag, label, o, source, id) => {
    const rest = restOf(o, DEAL_TAGS[tag].props);
    return { tag, label, ...(id ? { id } : {}), attrs: attrsOf(DEAL_TAGS[tag], o), children: [], source, ...(rest ? { rest } : {}) };
};

/** The company's pipeline and deals as tree parts; `sources` (from the run) say where each was written. */
export function dealsTree(c, sources = {}) {
    const p = c.pipeline;
    const pipe = p ? [{
        tag: 'Pipeline', label: l10n('workbench.ui.the-pipeline', 'The pipeline'), attrs: attrsOf(DEAL_TAGS.Pipeline, p), source: sources.pipeline,
        children: (p.stages ?? []).map((s, i) => leaf('DealStage', l10n('workbench.ui.the-stage-id', 'The stage {id}', { id: s.id }), s, sources[`pipeline/stages/${i}`], s.id)),
        ...(restOf(p, ['staleDays', 'stages']) ? { rest: restOf(p, ['staleDays', 'stages']) } : {}),
    }] : [];
    const deals = (c.deals ?? []).map((d, i) => {
        const rest = restOf(d, DEAL_KEYS);
        return {
            tag: 'Deal', label: l10n('workbench.ui.the-deal-title', 'The deal {title}', { title: d.title ?? d.id }), id: d.id, attrs: attrsOf(DEAL_TAGS.Deal, d), source: sources[`deals/${i}`],
            children: (d.moves ?? []).map((m, j) => leaf('DealMove', l10n('workbench.ui.move-n-of-the-deal-title', 'Move {n} of the deal {title}', { n: j + 1, title: d.title ?? d.id }), m, sources[`deals/${i}/moves/${j}`])),
            ...(rest ? { rest } : {}),
        };
    });
    return [...pipe, ...deals];
}
