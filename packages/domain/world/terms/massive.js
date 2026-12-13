/** Massive's terms (docs/records.md § 5; adapter `massive`). Read 2026-10-24 (docs/providers/massive.md). */
export default {
    massive: {
        holder: 'Massive (formerly Polygon.io), and the exchanges whose data it carries',
        attribution: 'Market data: Massive',
        // An individual plan covers private use only; the moment a value reaches someone else it is redistribution, and
        // that needs a commercial licence this account does not hold. So the monitors stay private.
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: "Exchange data carries the exchanges' own display and redistribution rules; exchanges audit redistribution.",
        url: 'https://massive.com/knowledge-base/article/how-can-i-redistribute-massives-market-data',
        source: 'read 2026-10-24: "Redistribution needs a commercial license, not an individual subscription."; showing prices to users of an app or site, publishing charts built from the data and passing data to a partner are "Almost certainly redistribution"; "That description is what sizes the license" (sales@massive.com)',
    },
};
