/**
 * International macro and central banks (docs/records.md § 2; adapters `ecb-data`, `boe-iadb`, `boj`, `imf-sdmx`,
 * `worldbank`, `oecd-sdmx`, `eurostat`, `bis-stats`, `nbs`, `pboc`). One observation shape for every publisher: a
 * series, a period and its value in the publisher's unit; each publisher is its own class, so a follow or a derive
 * picks one by its class.
 */

const observation = (publisher, subject, extra = {}) => ({
    describe: `One observation of a ${publisher} series`,
    subject,
    at: 'the day the period starts (an ISO week: its Monday)',
    key: '<series>:<period>:<value as printed>',
    fields: {
        series: { type: 'string', u: 'exact', semantic: 'id', describe: "the publisher's series id (an SDMX series is <dataflow>.<key>)" },
        name: { type: 'string?', u: 'exact', semantic: 'text', describe: "the series' title, when the answer gives it" },
        area: { type: 'string?', u: 'exact', semantic: 'code', describe: "the reference area as the publisher codes it (U2, EA21, CHN, CN)" },
        frequency: { type: ['D', 'W', 'M', 'Q', 'S', 'A', null], u: 'exact', semantic: 'code' },
        period: { type: 'string', u: 'exact', semantic: 'time', describe: 'the period as published: 2026-10-09, 2026-W40, 2026-09, 2026-Q2, 2026' },
        date: { type: 'date', u: 'exact', semantic: 'time' },
        value: { type: 'number', unit: 'as-data', u: 'published', describe: 'in data.unit, times 10^unitMult when it is given' },
        unit: { type: 'string', u: 'exact', semantic: 'text', describe: "the publisher's unit code or name (PCPA, percent per annum, 368); `not stated` when the answer gives none" },
        unitMult: { type: 'integer?', u: 'exact', unit: '1', semantic: 'count', describe: 'the power of ten of the value (UNIT_MULT, SCALE)' },
        decimals: { type: 'integer?', u: 'exact', unit: '1', semantic: 'count', describe: 'the decimals the publisher declares; quality.u is half their last (else half the last printed digit)' },
        obsStatus: { type: 'string?', u: 'exact', semantic: 'code', describe: "the publisher's own status code (SDMX OBS_STATUS, Eurostat's flag)" },
    },
    quality: { status: ['preliminary', 'estimate', 'forecast', 'revised'], statusRule: 'from the observation status: P provisional → preliminary, E or I estimated → estimate, F forecast → forecast; a later value of the same period is a revision (a new record)', ...extra },
});

export default {
    'ecb.observation': observation('ECB Data Portal', 'ecb:<dataflow>.<key>'),
    'boe.observation': observation('Bank of England database', 'boe:<series code>'),
    'boj.observation': observation('Bank of Japan Time-Series Data Search', "boj:<db>'<series code>"),
    'imf.observation': observation('IMF (SDMX)', 'imf:<dataflow>.<key>', { statusRule: 'P → preliminary, E → estimate; a WEO year after LATEST_ACTUAL_ANNUAL_DATA → forecast' }),
    'worldbank.observation': (o => ({ ...o, fields: { ...o.fields, iso3: { type: 'string?', u: 'exact', semantic: 'code', describe: "the country's or aggregate's ISO alpha-3 code as the answer gives it (countryiso3code)" } } }))(observation('World Bank (WDI)', 'worldbank:<indicator>/<country>')),
    'oecd.observation': observation('OECD Data Explorer', 'oecd:<dataflow>.<key>'),
    'eurostat.observation': observation('Eurostat', 'eurostat:<dataset>.<key>', { statusRule: "Eurostat's flag: p provisional → preliminary, e or s estimated → estimate, f → forecast" }),
    // `previous`: a policy rate's decision is the first observation with a new value (world-event-mappers.js `bisPolicyRate`).
    'bis.observation': (o => ({ ...o, fields: { ...o.fields, previous: { type: 'number?', unit: 'as-data', u: 'published', describe: "the series' observation before this one in the same read (null for a read's first): a change of a policy rate is its decision" } } }))(observation('BIS Data Portal', 'bis:<dataflow>.<key>')),
    'nbs.observation': observation('China NBS data portal', 'nbs:<db>/<indicator>'),
    'pboc.release': {
        describe: "One press release of the People's Bank of China's English site",
        subject: 'central-bank:pboc',
        at: 'the day the list prints',
        key: 'the release address',
        fields: {
            url: { type: 'string', u: 'exact', semantic: 'url' },
            headline: { type: 'string', u: 'exact', semantic: 'text' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            kind: { type: ['press'], u: 'exact', semantic: 'code' },
        },
        quality: { assertion: 'reported' },
    },
};
