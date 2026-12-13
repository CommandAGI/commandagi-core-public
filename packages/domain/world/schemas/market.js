/**
 * The `market` family of the schema catalog (docs/records.md § 2): instruments, their trading and their positions.
 * Pure data. A field's `u` is its default uncertainty when a record gives none: `exact` for a count or a print,
 * `published` for a figure rounded to its last printed digit. `currency` names the currency of every `money` field
 * when the record has no `currency` field of its own.
 */
/**
 * What an IEX record covers (docs/records.md § 3.1): IEX's own prints and book, about 2–3 % of consolidated volume
 * (Cboe's U.S. equities market volume summary puts IEX near 2.5 % in 2025–2026). A SIP record covers every venue and
 * has no coverage.
 */
export const IEX_COVERAGE = Object.freeze({ share: 0.025, of: 'consolidated volume' });
/** What DTCC's ticker covers: the last 100 events of an asset class; a busy class loses the events between two reads. */
export const SDR_TICKER = Object.freeze({ share: null, of: "the asset class's disseminated events" });
/** What FINRA's short sale volume covers: the trades its facilities took off exchange, a part of unknown size. */
export const OFF_EXCHANGE = Object.freeze({ share: null, of: 'consolidated volume' });

const bar = {
    describe: 'One period of trading of one instrument: open, high, low, close, volume',
    subject: 'instrument',
    at: 'the day of the session (a daily bar) or the start of the window',
    key: '<symbol>:<date>:<close> (massive, consolidated) or <symbol>:<date>:<feed>:<close>:<volume> (alpaca, IEX)',
    currency: 'USD',
    fields: {
        symbol: { type: 'string', u: 'exact', semantic: 'id', describe: 'the ticker as the provider writes it' },
        window: { type: 'duration', u: 'exact', describe: 'the bar length: 1d for a session' },
        date: { type: 'date', u: 'exact', semantic: 'time' },
        open: { type: 'number', unit: 'price', semantic: 'price', u: 'exact' },
        high: { type: 'number', unit: 'price', semantic: 'price', u: 'exact' },
        low: { type: 'number', unit: 'price', semantic: 'price', u: 'exact' },
        close: { type: 'number', unit: 'price', semantic: 'price', u: 'exact' },
        volume: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact' },
        vwap: { type: 'number?', unit: 'price', semantic: 'price', u: 'published', describe: "the provider's volume-weighted average price" },
        trades: { type: 'integer?', unit: '{trades}', semantic: 'count', u: 'exact' },
        feed: { type: ['sip', 'iex'], u: 'exact', semantic: 'feed', describe: 'sip: the consolidated tape (every venue); iex: IEX\'s own trades' },
        adjusted: { type: 'boolean', u: 'exact', describe: 'prices and volume adjusted for splits' },
    },
    // An IEX bar covers IEX's share of consolidated volume only (about 2–3 %).
    quality: { coverage: 'iex: IEX_COVERAGE; sip: complete', clock: "a stream's 1m bar: the feed's timestamp precision", status: ['revised'], statusRule: 'revised when a late trade changes a bar the bars operator already gave' },
};

export default {
    'market.bar': bar,

    'market.midpoint': {
        describe: 'The midpoint of a top-of-book quote, its spread and the spread in basis points (the midpoint operator)',
        subject: 'instrument',
        at: "the quote's time",
        key: "mid:<the quote's key>",
        fields: {
            mid: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given', describe: '(bid + ask) / 2; its u keeps the bounds [bid, ask] beside its sd' },
            spread: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given', describe: 'ask − bid' },
            spreadBps: { type: 'number', unit: '1', semantic: 'ratio', u: 'none-given', describe: 'spread / mid · 10 000' },
            bid: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given' },
            ask: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given' },
        },
        quality: { coverage: "the quote's" },
    },

    'market.microprice': {
        describe: 'The size-weighted price of a top-of-book quote and its book imbalance (the microprice operator)',
        subject: 'instrument',
        at: "the quote's time",
        key: "micro:<the quote's key>",
        fields: {
            price: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given', describe: '(bid · askSize + ask · bidSize) / (bidSize + askSize)' },
            imbalance: { type: 'number', unit: '1', semantic: 'ratio', u: 'exact', describe: 'bidSize / (bidSize + askSize)' },
        },
        quality: { coverage: "the quote's" },
    },

    'market.vwap': {
        describe: 'The volume-weighted (vwap) or time-weighted (twap) average price of the trades of one window',
        subject: 'instrument',
        at: 'the start of the window',
        key: '<kind>:<about>:<window start>:<window> (a late revision adds :r<n>)',
        fields: {
            kind: { type: ['vwap', 'twap'], u: 'exact' },
            window: { type: 'duration', u: 'exact' },
            vwap: { type: 'number', unit: 'price', semantic: 'price', u: 'none-given', describe: 'the average price of its kind' },
            volume: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact' },
            trades: { type: 'integer', unit: '{trades}', semantic: 'count', u: 'exact' },
        },
        // A VWAP of IEX trades covers IEX's share only: its coverage is its trades'.
        quality: { status: ['revised'], coverage: "its trades'", statusRule: 'revised when a late trade changes a window already given' },
    },

    'market.trade': {
        describe: 'One trade print of one instrument on one feed',
        subject: 'instrument',
        at: "the feed's timestamp of the trade (nanoseconds as the feed writes them)",
        key: '<symbol>:<feed>:t:<at>:<trade id>',
        fields: {
            symbol: { type: 'string', u: 'exact', semantic: 'id', describe: 'the ticker as the provider writes it' },
            price: { type: 'number', unit: 'price', semantic: 'price', u: 'exact' },
            size: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact' },
            currency: { type: 'string', u: 'exact', semantic: 'currency' },
            venue: { type: 'string?', u: 'exact', semantic: 'venue', describe: "the provider's exchange code (Alpaca: V is IEX), not a MIC" },
            feed: { type: ['iex', 'sip'], u: 'exact', semantic: 'feed' },
            id: { type: 'integer?', u: 'exact', semantic: 'id', describe: "the trade id the venue gives" },
            conditions: { type: 'string[]', u: 'exact', semantic: 'code', codes: 'market.trade-condition', describe: 'the condition codes (@ regular, T extended hours …)' },
            tape: { type: ['A', 'B', 'C', null], u: 'exact', describe: 'the SIP tape: A NYSE, B NYSE Arca and regional, C Nasdaq listings' },
        },
        // An IEX trade is one of IEX's own prints: IEX is about 2–3 % of consolidated volume.
        quality: { clock: "the feed's timestamp precision (Alpaca: nanoseconds)", coverage: 'iex: IEX_COVERAGE; sip: complete' },
    },

    'market.quote': {
        describe: 'Top of book: the best bid and offer of one venue, or the consolidated NBBO',
        subject: 'instrument',
        at: "the feed's timestamp of the quote",
        key: '<symbol>:<feed>:q:<at>:<bid>:<bid size>:<ask>:<ask size>',
        fields: {
            symbol: { type: 'string', u: 'exact', semantic: 'id', describe: 'the ticker as the provider writes it' },
            bid: { type: 'number', unit: 'price', semantic: 'price', u: 'tick' },
            bidSize: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact' },
            ask: { type: 'number', unit: 'price', semantic: 'price', u: 'tick' },
            askSize: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact' },
            currency: { type: 'string', u: 'exact', semantic: 'currency' },
            bidVenue: { type: 'string?', u: 'exact', semantic: 'venue', describe: "the provider's exchange code of the bid, not a MIC" },
            askVenue: { type: 'string?', u: 'exact', semantic: 'venue', describe: "the provider's exchange code of the ask" },
            feed: { type: ['iex', 'sip'], u: 'exact', semantic: 'feed' },
            consolidated: { type: 'boolean', u: 'exact', describe: 'the NBBO of every venue; false for one venue\'s book (IEX)' },
            conditions: { type: 'string[]', u: 'exact', semantic: 'code', codes: 'market.quote-condition', describe: 'the quote condition codes (R regular …)' },
            tape: { type: ['A', 'B', 'C', null], u: 'exact', describe: 'the SIP tape of the listing' },
        },
        quality: { clock: "the feed's timestamp precision", coverage: 'iex: IEX_COVERAGE (IEX\'s own book, not the NBBO); sip: complete', flags: 'crossed when bid > ask' },
    },

    'market.split': {
        describe: 'A stock split of one instrument',
        subject: 'instrument',
        at: 'the execution date',
        key: "the provider's id",
        fields: {
            symbol: { type: 'string', u: 'exact', semantic: 'id' },
            executionDate: { type: 'date', u: 'exact', semantic: 'time' },
            from: { type: 'number', unit: '1', semantic: 'ratio', u: 'exact', describe: 'shares before' },
            to: { type: 'number', unit: '1', semantic: 'ratio', u: 'exact', describe: 'shares after' },
        },
    },

    'market.dividend': {
        describe: 'A cash dividend declared by one issuer',
        subject: 'instrument',
        at: 'the declaration date, else the ex-date',
        key: "the provider's id",
        fields: {
            symbol: { type: 'string', u: 'exact', semantic: 'id' },
            amount: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'per share' },
            currency: { type: 'string?', u: 'exact', semantic: 'currency' },
            type: { type: 'string?', u: 'exact', semantic: 'code', describe: "Massive's dividend type (CD regular cash, SC special …)" },
            frequency: { type: 'integer?', u: 'exact', unit: '1/a', semantic: 'count', describe: 'payments a year (0 one-time)' },
            declared: { type: 'date?', u: 'exact', semantic: 'time' },
            exDate: { type: 'date?', u: 'exact', semantic: 'time' },
            recordDate: { type: 'date?', u: 'exact', semantic: 'time' },
            payDate: { type: 'date?', u: 'exact', semantic: 'time' },
        },
    },

    'market.news': {
        describe: "A news article a market data provider tags with tickers (Massive's feed, Alpaca's Benzinga feed)",
        subject: 'instrument (one ticker) or the provider (several)',
        at: 'publication time',
        key: "the provider's id",
        fields: {
            title: { type: 'string', u: 'exact', semantic: 'text' },
            publisher: { type: 'string?', u: 'exact', semantic: 'text' },
            url: { type: 'string?', u: 'exact', semantic: 'url' },
            author: { type: 'string?', u: 'exact', semantic: 'text' },
            published: { type: 'time', u: 'exact', semantic: 'time' },
            updated: { type: 'time?', u: 'exact', semantic: 'time' },
            symbols: { type: 'string[]', u: 'exact', semantic: 'id' },
            summary: { type: 'string?', u: 'exact', semantic: 'text', describe: 'clipped to 500 characters' },
            sentiment: { type: ['positive', 'neutral', 'negative', null], u: 'exact', describe: "Massive's per-ticker sentiment; null for Alpaca" },
            sentimentReasoning: { type: 'string?', u: 'exact', semantic: 'text' },
        },
        quality: { assertion: 'reported' },
    },

    'market.short-volume': {
        describe: 'Short sale volume of one symbol in one session as reported to FINRA facilities (Reg SHO daily files)',
        subject: 'instrument',
        at: 'the session date',
        key: '<facility>:<date>:<symbol>:<short volume>:<total volume>',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time' },
            symbol: { type: 'string', u: 'exact', semantic: 'id', describe: "FINRA's spelling (BRK/B)" },
            shortVolume: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact', describe: 'ShortVolume; fractional shares included' },
            shortExemptVolume: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact', describe: 'ShortExemptVolume' },
            totalVolume: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact', describe: 'TotalVolume reported to the same facilities' },
            facility: { type: ['CNMS', 'FNSQ', 'FNQC', 'FNYX', 'FORF', 'FNRA'], u: 'exact', semantic: 'venue', describe: 'the file: CNMS consolidated, else one facility' },
            facilities: { type: 'string[]', u: 'exact', semantic: 'venue', describe: 'the facilities a row sums (Market column: Q FNSQ, B FNQC, N FNYX)' },
        },
        // Off-exchange (FINRA-reported) trades only: exchange volume is not in it, so it is not a share of all volume.
        quality: { coverage: 'OFF_EXCHANGE: { share: null (unknown), of: "consolidated volume" }; FINRA facilities only' },
    },

    'market.otc-volume': {
        describe: 'Weekly volume of one symbol on all ATSs together, or over the counter outside ATSs (FINRA OTC Transparency)',
        subject: 'instrument',
        at: 'the Monday the week starts',
        key: '<ATS_W_SMBL|OTC_W_SMBL>:<week>:<symbol>:<shares>:<trades>',
        currency: 'USD',
        fields: {
            week: { type: 'date', u: 'exact', semantic: 'time', describe: 'weekStartDate' },
            symbol: { type: 'string', u: 'exact', semantic: 'id', describe: "FINRA's spelling (BRK.B)" },
            name: { type: 'string?', u: 'exact', semantic: 'text', describe: 'issueName' },
            venue: { type: ['ats', 'non-ats'], u: 'exact', semantic: 'venue' },
            tier: { type: 'string?', u: 'exact', semantic: 'code', describe: 'tierIdentifier: T1 NMS Tier 1, T2 NMS Tier 2, OTCE OTC equities' },
            shares: { type: 'number', unit: '{shares}', semantic: 'quantity', u: 'exact', describe: 'totalWeeklyShareQuantity' },
            trades: { type: 'integer?', unit: '{trades}', semantic: 'count', u: 'exact', describe: 'totalWeeklyTradeCount' },
            notional: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'totalNotionalSum' },
            lastReported: { type: 'date?', u: 'exact', semantic: 'time' },
            published: { type: 'date?', u: 'exact', semantic: 'time', describe: 'initialPublishedDate' },
            updated: { type: 'date?', u: 'exact', semantic: 'time', describe: 'lastUpdateDate' },
        },
        quality: { status: ['revised'], statusRule: 'revised when lastUpdateDate is after initialPublishedDate' },
    },

    'market.ftd': {
        describe: 'Fails to deliver outstanding in CNS for one security at the end of one settlement date (SEC)',
        subject: 'instrument',
        at: 'the settlement date',
        key: '<cusip>:<settlement date>:<quantity>',
        currency: 'USD',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time' },
            cusip: { type: 'string', u: 'exact', semantic: 'id' },
            symbol: { type: 'string', u: 'exact', semantic: 'id', describe: "the SEC's spelling" },
            quantity: { type: 'integer', unit: '{shares}', semantic: 'quantity', u: 'exact', describe: 'QUANTITY (FAILS): the balance outstanding, not new fails' },
            description: { type: 'string?', u: 'exact', semantic: 'text' },
            price: { type: 'number?', unit: 'price', semantic: 'price', u: 'published', describe: 'the closing price of the day before' },
        },
    },

    'market.cot': {
        describe: 'Commitments of Traders: open interest and positions by trader category in one contract market, one week (CFTC)',
        subject: 'contract market (cftc:<code>)',
        at: "the report's Tuesday (positions as of the close); published the Friday after",
        key: '<report>:<f|c>:<market>:<date>:<open interest>:<hash of the positions>',
        fields: {
            report: { type: ['legacy', 'disaggregated', 'tff'], u: 'exact' },
            combined: { type: 'boolean', u: 'exact', describe: 'futures and options combined; else futures only' },
            market: { type: 'string', u: 'exact', semantic: 'id', describe: 'cftc_contract_market_code' },
            name: { type: 'string?', u: 'exact', semantic: 'text' },
            exchange: { type: 'string?', u: 'exact', semantic: 'text' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            units: { type: 'string?', u: 'exact', semantic: 'text', describe: 'contract_units: the size of one contract' },
            openInterest: { type: 'integer', unit: '{contracts}', semantic: 'quantity', u: 'exact' },
            openInterestChange: { type: 'integer?', unit: '{contracts}', semantic: 'quantity', u: 'exact' },
            tradersTotal: { type: 'integer?', unit: '{traders}', semantic: 'count', u: 'exact' },
            positions: { type: 'object', unit: '{contracts}', semantic: 'quantity', u: 'exact', describe: '{ <category>: { long, short, spread? } }; categories per report (legacy: noncommercial, commercial, nonreportable; disaggregated: producer, swapDealer, managedMoney, otherReportable, nonreportable; tff: dealer, assetManager, leveragedFunds, otherReportable, nonreportable)' },
            changes: { type: 'object', unit: '{contracts}', semantic: 'quantity', u: 'exact', describe: 'the week\'s change, the same shape as positions' },
            traders: { type: 'object', unit: '{traders}', semantic: 'count', u: 'exact', describe: 'traders per category and side (none for nonreportable)' },
        },
    },

    'market.swap-trade': {
        describe: 'One publicly disseminated swap transaction event (a CFTC swap data repository: DTCC)',
        subject: 'product (upi:<UPI>)',
        at: 'the event time, else the execution time',
        key: 'the dissemination identifier',
        fields: {
            id: { type: 'string', u: 'exact', semantic: 'id' },
            original: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the dissemination a correction, modification or termination changes' },
            action: { type: ['NEWT', 'MODI', 'CORR', 'TERM', 'EROR', 'REVI', 'PRTO', 'VALU', 'POSC'], u: 'exact', semantic: 'code', describe: 'CFTC action type' },
            event: { type: 'string?', u: 'exact', semantic: 'code' },
            assetClass: { type: 'string?', u: 'exact', semantic: 'code' },
            upi: { type: 'string?', u: 'exact', semantic: 'id' },
            product: { type: 'string?', u: 'exact', semantic: 'text' },
            underlier: { type: 'string?', u: 'exact', semantic: 'text' },
            executed: { type: 'time?', u: 'exact', semantic: 'time' },
            effective: { type: 'date?', u: 'exact', semantic: 'time' },
            expiration: { type: 'date?', u: 'exact', semantic: 'time' },
            platform: { type: 'string?', u: 'exact', semantic: 'venue', describe: 'execution venue MIC; XXXX off facility' },
            cleared: { type: 'boolean?', u: 'exact' },
            block: { type: 'boolean?', u: 'exact' },
            largeNotional: { type: 'boolean?', u: 'exact' },
            package: { type: 'boolean?', u: 'exact' },
            notional1: { type: 'object?', unit: 'money', semantic: 'money', u: 'exact', describe: '{ amount, capped, currency }; capped: the true notional is larger than amount (the CFTC cap)' },
            notional2: { type: 'object?', unit: 'money', semantic: 'money', u: 'exact' },
            fixedRate1: { type: 'number?', unit: '1', semantic: 'rate', u: 'exact', describe: 'a decimal (0.0692 is 6.92 %)' },
            fixedRate2: { type: 'number?', unit: '1', semantic: 'rate', u: 'exact' },
            spread1: { type: 'number?', unit: '1', semantic: 'rate', u: 'exact' },
            spread2: { type: 'number?', unit: '1', semantic: 'rate', u: 'exact' },
            price: { type: 'number?', unit: 'price', semantic: 'price', u: 'exact' },
            priceNotation: { type: 'string?', u: 'exact', semantic: 'code' },
            priceCurrency: { type: 'string?', u: 'exact', semantic: 'currency' },
            optionType: { type: 'string?', u: 'exact', semantic: 'code' },
            strike: { type: 'number?', unit: 'price', semantic: 'price', u: 'exact' },
            premium: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact' },
            premiumCurrency: { type: 'string?', u: 'exact', semantic: 'currency', describe: 'optionPremiumCurrency' },
            disseminated: { type: 'time?', u: 'exact', semantic: 'time' },
        },
        // The ticker shows the last 100 events of an asset class: a busy class loses the events between two reads.
        quality: { coverage: 'SDR_TICKER: { share: null (unknown), of: "the asset class\'s disseminated events" }', clock: "the event or execution time as DTCC prints it", u: "notional1, notional2: unknown when capped (the true notional is larger than the cap)" },
    },
};
