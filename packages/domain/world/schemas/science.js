/**
 * Classes of research records (docs/records.md § 2): arXiv submissions and works of the scholarly graph (OpenAlex,
 * Crossref). A listing is the index's report of what authors published, so it is `reported`, as a press release's
 * claim is (docs/records.md § 3.1). A preprint is not reviewed: a reader that needs a result `verified` names the
 * records that confirm it. Citation counts and leaderboard ratings are measurements (`metrics.js`).
 */
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const idOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'id', describe });

export default {
    'arxiv.paper': {
        describe: 'One version of an arXiv submission',
        subject: '`arxiv:<id>` (2610.13945)',
        at: "the version's time (Atom `updated`; for v1 it equals `published`)",
        key: '<id>v<version>',
        fields: {
            id: { type: 'string', u: 'exact', semantic: 'id', describe: 'the arXiv id without version' },
            version: { type: 'integer', u: 'exact' },
            title: { type: 'string', u: 'exact', semantic: 'text' },
            authors: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'at most 30' },
            authorCount: { type: 'integer', semantic: 'count', u: 'exact' },
            abstract: { type: 'string?', u: 'exact', semantic: 'text', describe: 'clipped to 2000 characters' },
            primary: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the primary category (cs.RO …)' },
            categories: { type: 'string[]', u: 'exact', semantic: 'code' },
            published: { type: 'time?', u: 'exact', semantic: 'time', describe: 'the first version\'s time' },
            updated: { type: 'time?', u: 'exact', semantic: 'time' },
            comment: { type: 'string?', u: 'exact', semantic: 'text', describe: "the authors' comment (pages, venue, project page)" },
            doi: { type: 'string?', u: 'exact', semantic: 'id' },
            journal: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the journal reference' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: { assertion: 'reported' },
    },
    'scholarly.work': {
        describe: 'A work of the scholarly graph as an index first lists it: OpenAlex (a search, a topic, an institution, an author) or Crossref (a journal, a funder, a member)',
        subject: 'the work: `openalex:<W id>` from OpenAlex, `doi:<doi>` from Crossref',
        at: 'when the index added it (OpenAlex `created_date`, a day; Crossref `created`, when the DOI was registered), not its publication day',
        key: 'openalex:<W id>, or doi:<doi in lower case>',
        identity: [['doi']],
        fields: {
            id: id('the OpenAlex id (W7221310635) or the DOI'),
            index: { type: ['openalex', 'crossref'], u: 'exact', describe: 'where it was read' },
            doi: idOrNull('the DOI in lower case, without https://doi.org/'),
            title: { type: 'string', u: 'exact', semantic: 'text' },
            type: { type: 'string?', u: 'exact', semantic: 'code', describe: 'article, preprint, journal-article, proceedings-article, dataset …, as the index names it' },
            published: { type: 'date?', u: 'exact', semantic: 'time', describe: "the publication day the index gives (it may be a later issue's day)" },
            venue: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the journal, proceedings or repository' },
            publisher: { type: 'string?', u: 'exact', semantic: 'text' },
            authors: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'at most 30' },
            authorCount: { type: 'integer', semantic: 'count', u: 'exact' },
            institutions: { type: 'string[]', u: 'exact', semantic: 'text', describe: "the authors' institutions, at most 20 (OpenAlex)" },
            topic: { type: 'string?', u: 'exact', semantic: 'text', describe: "OpenAlex's primary topic" },
            openAccess: { type: 'boolean?', u: 'exact' },
            citedBy: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'citations when first seen; not updated (scholarly.citations follows a count)' },
            abstract: { type: 'string?', u: 'exact', semantic: 'text', describe: "OpenAlex's abstract, clipped to 1000 characters; Crossref's are left out (each publisher's)" },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: { assertion: 'reported' },
    },
    'venue.edition': {
        describe: "A conference edition's facts as its OpenReview venue group states them: name, site, place, first day, submission deadlines",
        subject: 'the venue group (`openreview:<group id>`)',
        at: "the group's last change",
        key: 'openreview:<group id>:<FNV-1a hash of the facts>: a change of a fact is a new record',
        fields: {
            venue: id('the group id (NeurIPS.cc/2026/Conference)'),
            name: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the short name (NeurIPS 2026)' },
            title: { type: 'string?', u: 'exact', semantic: 'text' },
            website: { type: 'string?', u: 'exact', semantic: 'url' },
            location: { type: 'string?', u: 'exact', semantic: 'text' },
            starts: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the first day' },
            deadlines: { type: 'object[]', u: 'exact', describe: '{ name, at }: submission start, abstract registration, submission deadline (UTC)' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: { assertion: 'reported' },
    },
};
