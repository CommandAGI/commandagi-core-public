/** A Socrata column or dataset id: letters, digits and `_`; a dataset is two groups of four (seuz-s2cv). */
export const COLUMN = /^[a-z_][a-z0-9_]*$/;
export const DATASET = /^[a-z0-9]{4}-[a-z0-9]{4}$/;

/** A SODA query on `host`'s `dataset` (the shared reading of data.cdc.gov and data.bts.gov): `$select`, `$where`, `$order` newest first, `$limit`. */
export function sodaUrl(host, dataset, { select, where = [], order, limit = 1000 }) {
    const q = new URLSearchParams();
    q.set('$select', select.join(','));
    if (where.length) q.set('$where', where.join(' AND '));
    q.set('$order', order);
    q.set('$limit', String(limit));
    return `https://${host}/resource/${dataset}.json?${q}`;
}
