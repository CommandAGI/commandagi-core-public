/**
 * Classes of culture's structured facts (docs/records.md § 2; adapter `wikidata-culture`): a notable person's death, an
 * award given, a work released. Each is Wikidata's statement, kept by volunteers (`assertion: "reported"`). A person is
 * kept only with their English Wikipedia article, what a public figure rests on (docs/compliance.md WE-1).
 */
const reported = { assertion: 'reported' };
const id = describe => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const name = describe => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const day = { type: 'date', u: 'exact', semantic: 'time' };
const sitelinks = describe => ({ type: 'integer', u: 'exact', semantic: 'count', describe });
const article = { type: 'string?', u: 'exact', semantic: 'url', describe: 'the English Wikipedia article (a person always has one)' };
const countries = describe => ({ type: 'string[]', u: 'exact', semantic: 'code', describe });
const source = { type: 'string', u: 'exact', semantic: 'url', describe: 'the Wikidata statement' };

export default {
    'culture.death': {
        describe: 'A notable person died: Wikidata\'s date of death (P570, day precision) of a human with many sitelinks',
        subject: 'the person (`wikidata:Q…`)',
        at: 'the day of death',
        key: '<Q id>:died:<day>',
        fields: {
            item: id('the person, wikidata:Q…'), name: name('the person\'s name, as Wikidata labels it (else the article\'s title)'), day,
            sitelinks: sitelinks('the Wikimedia articles about the person: how widely they are known'), article,
            countries: countries('their citizenships (P27), ISO 3166-1 alpha-3, as Wikidata states them'), source,
        },
        quality: reported,
    },
    'culture.award': {
        describe: 'An award given: an award received (P166) with its point in time (P585, day precision)',
        subject: 'the award (`wikidata:Q…`)',
        at: 'the day it was given',
        key: '<statement id>:<day>',
        fields: {
            award: id('the award, wikidata:Q…'), awardName: name('the award\'s name'), awardSitelinks: sitelinks('the Wikimedia articles about the award'),
            winner: id('who or what received it, wikidata:Q…'), winnerName: name('its name, as Wikidata labels it'),
            human: { type: 'boolean', u: 'exact', describe: 'whether the winner is a human (P31 Q5): then it has its article' },
            sitelinks: sitelinks('the Wikimedia articles about the winner'), article, day, source,
        },
        quality: reported,
    },
    'culture.release': {
        describe: 'A work released: a film, an album, a video game or a television series at its first publication date (P577, day precision)',
        subject: 'the work (`wikidata:Q…`)',
        at: 'the first publication day',
        key: '<Q id>:released:<day>',
        fields: {
            item: id('the work, wikidata:Q…'), name: name('its title, as Wikidata labels it'),
            work: { type: ['film', 'album', 'video game', 'television series'], u: 'exact', semantic: 'code' }, day,
            sitelinks: sitelinks('the Wikimedia articles about it'), article,
            countries: countries('its countries of origin (P495), ISO 3166-1 alpha-3'), source,
        },
        quality: reported,
    },
};
