/** The Office of Financial Research's data (docs/records.md § 2; adapter `ofr`). */
export default {
    'ofr.fsi': {
        describe: 'One day of the OFR Financial Stress Index and its contributions by category and region',
        subject: 'ofr:FSI',
        at: 'the day',
        key: '<date>:<fsi>',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time' },
            fsi: { type: 'number', unit: '1', semantic: 'index', u: 'published', describe: 'OFR FSI: zero is average stress' },
            credit: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
            equityValuation: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
            safeAssets: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
            funding: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
            volatility: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
            unitedStates: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
            otherAdvanced: { type: 'number?', unit: '1', semantic: 'index', u: 'published', describe: 'Other advanced economies' },
            emergingMarkets: { type: 'number?', unit: '1', semantic: 'index', u: 'published' },
        },
        // OFR re-estimates the index; a changed value of a day is a new record, and the latest of a day is current.
        quality: { status: ['revised'], statusRule: 'none from the source: a later value of the same date is a revision' },
    },
    'ofr.observation': {
        describe: 'One observation of an OFR API series (Short-term Funding Monitor: repo, money market funds, primary dealers …)',
        subject: 'ofr:<mnemonic>',
        at: 'the observation date',
        key: '<mnemonic>:<date>:<value>',
        currency: 'USD',
        fields: {
            series: { type: 'string', u: 'exact', semantic: 'id', describe: 'the mnemonic' },
            name: { type: 'string?', u: 'exact', semantic: 'text' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            value: { type: 'number', unit: 'as-data', u: 'published', describe: 'in data.unit, times 10^magnitude' },
            unit: { type: 'string?', u: 'exact', semantic: 'text', describe: "OFR's unit name: Percent, USD …" },
            magnitude: { type: 'integer', u: 'exact', unit: '1', semantic: 'count', describe: 'the power of ten of the value' },
            precision: { type: 'integer?', u: 'exact', unit: '1', semantic: 'count', describe: 'the published decimals; published u is half of 10^-precision' },
        },
        quality: { status: ['preliminary', 'final'], statusRule: "from the series' vintage: a mnemonic ending -P is preliminary, -F final" },
    },
};
