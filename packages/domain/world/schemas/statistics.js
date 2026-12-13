/**
 * A row of a statistics values file as a record (docs/statistics.md § a followed series): what a follow or a derive of
 * a series takes when the keeper appends it. The fields are the values file's columns (statistics.js VALUE_COLUMNS) less
 * who read it and when, which the record's provenance says.
 */
export default {
    'statistics.observation': {
        describe: 'One row of a statistics values file: a value of one series about one subject for one period',
        subject: 'series (`<scheme>:<the publisher\'s id>`, `fred:DGS10`); the row\'s subject is data.subject',
        at: 'valid_from at 00:00 UTC: the start of the period the value is for',
        key: '<subject>:<valid_from>:<vintage>:<value as the file writes it>',
        fields: {
            series: { type: 'string', u: 'exact', semantic: 'id', describe: 'the series id' },
            subject: { type: 'string', u: 'exact', semantic: 'id', describe: 'the entity the value is about (iso3:USA, geo:euro-area)' },
            period: { type: 'string', u: 'exact', semantic: 'time', describe: 'the period as the publisher labels it (2026, 2026-M09, 2026-07-01)' },
            valid_from: { type: 'date', u: 'exact', semantic: 'time', describe: 'the first day of the half-open period' },
            valid_to: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the day after its last; null when the frequency is unknown' },
            value: { type: 'number', semantic: 'quantity', u: 'published', describe: 'the value, in data.unit; its u is half the last digit the file writes', unit: 'as-data' },
            unit: { type: 'string', u: 'exact', semantic: 'text', describe: "the series' unit as declared (percent, index 1982-84=100)" },
            vintage: { type: 'string?', u: 'exact', semantic: 'time', describe: "the real-time vintage (ALFRED's realtime_start) when the source has one" },
            published_at: { type: 'string?', u: 'exact', semantic: 'time', describe: 'when the publisher released it; null is unknown' },
            dimensions: { type: 'object?', u: 'exact', describe: 'the other dimensions (an SDMX key\'s parts, unit_mult, a filing)' },
            source: { type: 'string?', u: 'exact', semantic: 'url', describe: 'the URL the keeper read (a key never in it)' },
            evidence: { type: 'string', u: 'exact', semantic: 'id', describe: 'sha256 of the answer, or the import it came from' },
        },
        quality: { status: ['revised'], statusRule: 'none from the file: a later row of the same series, subject and period is a revision' },
    },
};
