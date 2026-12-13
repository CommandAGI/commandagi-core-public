/**
 * The notices a statistic carries wherever it is shown or served (docs/records.md § 5; docs/statistics.md § notices).
 * FRED and the Census Bureau make their data free on one condition: the product says it is not endorsed by them.
 * The words live once, in the terms catalog (`terms/fred.js`, `terms/census.js`); every surface asks this file for them.
 * A series owned by a third party also names its owner. FRED cannot grant its use beyond personal use, so that series
 * is private (term `fred-third-party`, `redistribute: "no"`) and a public page leaves it out.
 * Pure: the caller reads the files.
 */
import { TERMS } from './terms.js';
import { csvObjects } from './statistics.js';
import { thirdPartyOwnerOf } from './sources/fred.js';

/** The term of a series (`<scheme>:<id>`), or null for a publisher whose terms ask for no notice. */
export function termOfSeries(series) {
    const s = String(series ?? '');
    const i = s.indexOf(':');
    const scheme = i < 0 ? '' : s.slice(0, i);
    if (scheme === 'fred') return thirdPartyOwnerOf(s.slice(i + 1)) ? 'fred-third-party' : 'fred';
    if (scheme === 'census') return 'census';
    return null;
}

/**
 * The notices for these series, one a term: `{ notices: [{ term, notice, attribution, holder, url }], owners? }`, with
 * `owners` (`[{ series, owner, credit }]`) for a third party's series. Null when no series needs a notice.
 */
export function attributionOfSeries(series) {
    const notices = new Map(), owners = [];
    for (const id of new Set([...series].map(String))) {
        const term = termOfSeries(id);
        if (!term) continue;
        const t = TERMS[term];
        if (!notices.has(term)) notices.set(term, { term, notice: t.notice, attribution: t.attribution, holder: t.holder, url: t.url });
        if (term === 'fred-third-party') {
            const owner = thirdPartyOwnerOf(id.slice(id.indexOf(':') + 1));
            owners.push({ series: id, owner, credit: `Series ${id} is owned by ${owner}; its use beyond personal use needs the owner's permission.` });
        }
    }
    return notices.size ? { notices: [...notices.values()], ...(owners.length ? { owners } : {}) } : null;
}

/** Several answers' attributions as one (each term and each owner once); null when none carries one. */
export function mergeAttributions(list) {
    const notices = new Map(), owners = new Map();
    for (const a of list) {
        for (const n of a?.notices ?? []) notices.set(n.term, n);
        for (const o of a?.owners ?? []) owners.set(o.series, o);
    }
    return notices.size ? { notices: [...notices.values()], ...(owners.size ? { owners: [...owners.values()] } : {}) } : null;
}

/** The series ids of a values file's rows. */
export const seriesOfRows = rows => new Set(rows.map(r => r.series).filter(Boolean));
export const seriesOfText = text => seriesOfRows(csvObjects(text));

/** The notices for a values file's text. */
export const attributionOfText = text => attributionOfSeries(seriesOfText(text));

/**
 * The problems of a brief that cites values files: each notice their series need, word for word, and the owner of each
 * third-party series, must be in the brief's text. `texts` are the cited files' contents.
 */
export function noticeProblems(markdown, texts) {
    const need = attributionOfSeries(texts.flatMap(t => [...seriesOfText(t)]));
    if (!need) return [];
    const text = String(markdown), problems = [];
    for (const n of need.notices) if (n.notice && !text.includes(n.notice)) problems.push(`the brief cites ${n.holder} data and must say: ${n.notice}`);
    for (const o of need.owners ?? []) if (!text.includes(o.owner)) problems.push(`the brief cites ${o.series}: it must credit its owner, ${o.owner}`);
    return problems;
}
