/**
 * Expectations (docs/statistics.md § expectations): what a prediction market's price says the probability of one
 * contract's outcome is, as of a time, under the market's own resolution rule. An expectation is never an observation:
 * the keeper files it under `statistics/expected/<venue>/`, apart from every values file, and its row names the
 * market and the contract. A market that settled gives one more record, its result, which ends the expectation.
 */
export default {
    'market.expectation': {
        describe: "A prediction market's probability of one contract's outcome as of a time (a price of a binary contract that pays 1 if the outcome happens), or the market's settlement",
        subject: 'the market (`kalshi:<market ticker>`, `polymarket:<market slug>`)',
        at: 'as_of: the time the price is for (a point of the price history, or the venue\'s last update of the market); a settlement: when the venue settled it',
        key: '<venue>:<market>:<as_of>:<value> | <venue>:<market>:settled:<result>',
        fields: {
            expected: { type: [true], u: 'exact', describe: 'always true: an expected value, never an observation' },
            venue: { type: ['kalshi', 'polymarket'], u: 'exact', semantic: 'code' },
            market: { type: 'string', u: 'exact', semantic: 'id', describe: "the venue's id of the market (a Kalshi ticker, a Polymarket slug)" },
            subject: { type: 'string', u: 'exact', semantic: 'id', describe: 'the market as a statistics subject (kalshi-market:<ticker>, polymarket-market:<id>)' },
            contract: { type: 'string', u: 'exact', semantic: 'id', describe: "the contract priced: the market's Yes side (a Kalshi ticker's yes, a Polymarket outcome token id)" },
            outcome: { type: 'string', u: 'exact', semantic: 'text', describe: 'the outcome the contract pays on, as the venue names it (Yes, Above 4.9%)' },
            question: { type: 'string', u: 'exact', semantic: 'text', describe: "the market's question as the venue writes it" },
            frequency: { type: ['D'], u: 'exact', semantic: 'code' },
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'the UTC day of as_of: the period of the row' },
            as_of: { type: 'time', u: 'exact', semantic: 'time', describe: 'the time the price is for' },
            value: { type: 'number?', unit: '1', semantic: 'ratio', u: 'published', describe: 'the probability of the outcome, 0 to 1; null on a settlement' },
            unit: { type: ['probability'], u: 'exact', semantic: 'text' },
            price: { type: ['history', 'last', 'displayed', null], u: 'exact', semantic: 'code', describe: "which price: a daily point of the venue's price history, the last trade, or the price the venue displays (Polymarket: the midpoint, or the last trade when the spread is over 0.10)" },
            bid: { type: 'number?', unit: '1', semantic: 'ratio', u: 'exact', describe: 'the best bid for Yes then, when the venue gave it' },
            ask: { type: 'number?', unit: '1', semantic: 'ratio', u: 'exact', describe: 'the best ask for Yes then, when the venue gave it' },
            closes: { type: 'time?', u: 'exact', semantic: 'time', describe: 'when the market stops trading, as scheduled' },
            rule: { type: 'string', u: 'exact', semantic: 'text', describe: "the market's resolution rule, the venue's words" },
            settlement_source: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the source the venue names for its resolution, when it names one apart from the rule' },
            rests_on: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the statistics series the market is settled from (fred:UNRATE), set by its demand row, never read from the rule' },
            settled: { type: 'boolean', u: 'exact', describe: 'true: the venue settled the market, and the record gives its result' },
            result: { type: ['yes', 'no', null], u: 'exact', semantic: 'code', describe: "the settlement: whether the contract's outcome happened" },
            settled_at: { type: 'time?', u: 'exact', semantic: 'time', describe: 'when the venue settled or closed it' },
        },
        quality: { coverage: "one venue's traders: the price of a contract, not a survey; a thin market's price can sit far from any consensus" },
    },
};
