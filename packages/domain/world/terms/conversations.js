/**
 * The terms of the account's own conversations (docs/mirrors.md § 3). A conversation's messages belong to the account
 * and to its counterparties; a mirror holds them for the account only. They are never passed on, so every mirror
 * thread is private (docs/records.md § 5). The platform's own terms of access are in each mirror's `<name>.script.tsx`.
 */
export default {
    'own-conversations': {
        holder: 'the account and its counterparties in each conversation',
        attribution: 'Private: the account\'s own conversations',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'each message is its sender\'s; the platform\'s terms govern how it is read',
        url: 'https://commandagi.com/docs/mirrors',
    },
    'own-export': {
        holder: 'the person whose data export it is',
        attribution: 'Private: the person\'s own data export',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'what others wrote or sent in it is theirs; the platform\'s terms govern the export',
        url: 'https://commandagi.com/docs/importers',
    },
    'own-objectives': {
        holder: 'the account whose business the objectives are of',
        attribution: 'Private: the account\'s own objectives, approvals and asks',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'a counterparty an ask names is a person or an organisation of the account\'s own relationships; nothing of theirs is passed on',
        url: 'https://commandagi.com/docs/objectives',
    },
    'own-analytics': {
        holder: 'CommandAGI (its own sites\' beacon)',
        attribution: "Private: CommandAGI's own site analytics",
        redistribute: 'no',
        commercial: 'yes',
        thirdParty: 'counts of page views, no person: the beacon keeps a site, a path, a country and timings, never an address or a cookie',
        url: 'https://commandagi.com/docs/site-hosting',
    },
};
