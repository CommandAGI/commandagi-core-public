/**
 * How markets run, beside their prices (docs/records.md § 2; adapters `trading-halts`, `etf-holdings`): trading halts
 * and pauses, and what an exchange-traded fund holds.
 */
const time = (describe) => ({ type: 'time?', u: 'exact', semantic: 'time', describe });

export default {
    'market.halt': {
        describe: 'A trading halt or pause of one US-listed security, with its reason and, once known, its resumption',
        subject: 'instrument (`ticker:<symbol>`, `-` for a class)',
        at: 'the halt time (Eastern in the source; UTC here)',
        key: '<feed>:<symbol>:<halt time>:<resumption trade time or "halted">',
        fields: {
            symbol: { type: 'string', u: 'exact', semantic: 'id', describe: 'the symbol as the feed writes it (BKKT.W, BKKT WS)' },
            name: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the issue name' },
            market: { type: 'string?', u: 'exact', semantic: 'venue', describe: 'the listing market as the feed writes it (NASDAQ, NYSE, NYSE Arca)' },
            reason: { type: 'string?', u: 'exact', semantic: 'code', codes: 'market.halt-reason', describe: "Nasdaq's halt code (T1, LUDP, H11 …); null for the NYSE, which writes text" },
            reasonText: { type: 'string?', u: 'exact', semantic: 'text', describe: "the reason in words: Nasdaq's list for its code, or the NYSE's text" },
            haltAt: { type: 'time', u: 'exact', semantic: 'time', describe: 'when trading halted' },
            resumeQuoteAt: time('when quoting resumes (Nasdaq)'),
            resumeTradeAt: time('when trading resumes'),
            pauseThreshold: { type: 'number?', unit: 'price', semantic: 'price', u: 'exact', describe: 'the pause threshold price of a single stock pause (Nasdaq)' },
            feed: { type: ['nasdaq', 'nyse'], u: 'exact', semantic: 'feed' },
        },
        quality: { assertion: 'reported' },
    },
    'market.etf-holding': {
        describe: "One holding of an exchange-traded fund on one day, from the issuer's daily holdings file",
        subject: 'the fund (`ticker:<ETF>`)',
        at: 'the day the holdings are as of',
        key: '<ETF>:<as of>:<identifier, else ticker, else name>:<shares>',
        fields: {
            etf: { type: 'string', u: 'exact', semantic: 'id', describe: "the fund's ticker" },
            asOf: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day the holdings are as of' },
            name: { type: 'string', u: 'exact', semantic: 'text', describe: 'the holding as the issuer names it' },
            ticker: { type: 'string?', u: 'exact', semantic: 'id', describe: "the holding's ticker as the issuer writes it (BF.B)" },
            identifier: { type: 'string?', u: 'exact', semantic: 'id', describe: 'its CUSIP, where the issuer gives one' },
            sedol: { type: 'string?', u: 'exact', semantic: 'id', describe: 'its SEDOL, where the issuer gives one' },
            weight: { type: 'number', unit: '%', semantic: 'ratio', u: 'published', describe: "percent of the fund's net assets" },
            shares: { type: 'number?', unit: '{shares}', semantic: 'quantity', u: 'exact', describe: 'shares or units held' },
            sector: { type: 'string?', u: 'exact', semantic: 'text', describe: "the issuer's sector, where it gives one" },
            currency: { type: 'string?', u: 'exact', semantic: 'currency', describe: 'the local currency (ISO 4217)' },
        },
    },
};
