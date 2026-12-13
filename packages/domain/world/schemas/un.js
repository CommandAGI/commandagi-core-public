/**
 * The UN press family (docs/records.md § 2): releases of UN Meetings Coverage, one class per body
 * (`un.press.security-council`, `un.press.general-assembly`, `un.press.secretary-general` …). A release is the UN
 * Secretariat's account of a meeting or a statement: `reported`. Its `vote` is what the lead paragraph states, not
 * the official voting record.
 */
export default {
    'un.press.*': {
        describe: 'A UN Meetings Coverage or press release, classed by the body its document symbol names',
        subject: '`un:<body>` (un:security-council)',
        at: 'the feed item\'s pubDate',
        key: 'un-press:<document> (sc16473)',
        fields: {
            document: { type: 'string', u: 'exact', semantic: 'id', describe: 'the release\'s symbol as its address writes it (sc16473 is SC/16473)' },
            body: { type: ['security-council', 'general-assembly', 'secretary-general', 'ecosoc', 'noon-briefing', 'human-rights', 'other'], u: 'exact', semantic: 'code' },
            headline: { type: 'string', u: 'exact', semantic: 'text' },
            lead: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the feed\'s description (the lead paragraph), clipped to 1000 characters' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
            resolutions: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'resolutions the headline or lead names ("2800 (2026)")' },
            vote: { type: 'object?', u: 'exact', describe: 'a Security Council vote the lead states: { for, against, abstentions, unanimous }' },
        },
        quality: { assertion: 'reported' },
    },
};
