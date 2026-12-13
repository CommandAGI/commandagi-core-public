/**
 * Classes of people and offices (docs/records.md § 2, docs/scripts.md): who holds a public office, from when to when,
 * and what a member of Congress sponsors. A person and an office are separate things; `office.holds-office` is the one
 * record that links them, bounded in time. Each is a statement its publisher makes (`assertion: "reported"`): Wikidata
 * and the congress-legislators files are kept by volunteers, so a reader that needs a tenure confirmed names a second
 * source.
 */
const reported = { assertion: 'reported' };
const text = (describe) => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const textOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });

export default {
    'office.holds-office': {
        describe: 'A person holds (or held) a public office, from a day to a day: the link between a person and an office',
        subject: 'the office (`wikidata:<position>`, `committee:<THOMAS id>:chair`), or the person when a monitor reads one person\'s offices (`wikidata:<person>`)',
        at: 'the tenure\'s start; when the source gives none, the time the source\'s file was last changed',
        key: 'wikidata: <statement id>:<from>:<to>; congress-legislators: <office>:<bioguide id>. An end added later is a new key',
        fields: {
            person: text('the person\'s name, as the source labels it'),
            personIds: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'the person\'s ids in subject schemes (wikidata:Q…, bioguide:…, cik:…, fec:…): the source\'s own statement, kept as `sameAs` evidence' },
            office: id('the office in a subject scheme (wikidata:Q2666591, committee:SSBK:chair; wikidata:<organisation>:P169 for the chief executive of an organisation)'),
            officeName: text('the office\'s name, as the source labels it'),
            title: textOrNull('the title the source writes (Chairman, Chair), when it writes one'),
            from: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the first day; null when the source does not say' },
            to: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the last day; null while the source says the tenure goes on' },
            source: { type: 'string', u: 'exact', semantic: 'url', describe: 'where the statement is: the Wikidata item, or the file' },
            country: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the office\'s jurisdiction, ISO 3166-1 alpha-3 (Wikidata P1001 → P298), when it is one country; null otherwise or when the source does not say' },
            previous: { type: 'object?', u: 'exact', describe: 'the holder before this one in the same read: { person, personIds, from, to } of the tenure that started last before this one, of another person; null for the first, a person\'s own offices, or a source that does not order tenures' },
        },
        quality: reported,
    },
    'congress.member.sponsored': {
        describe: 'A bill or resolution a member of Congress sponsored, as of its latest action (Congress.gov /member/{id}/sponsored-legislation)',
        subject: 'the member (`bioguide:<id>`)',
        at: 'the latest action\'s date',
        key: '<bioguide id>:<congress>-<type>-<number>:<action date>:<FNV-1a of the action\'s words>: a new action is a new record',
        fields: {
            member: id('the sponsor\'s bioguide id'),
            bill: id('<congress>-<type>-<number>'),
            congress: { type: 'integer', u: 'exact', describe: 'the Congress (119 …)' },
            type: id('S, HR, SRES …'),
            number: { type: 'integer', u: 'exact', semantic: 'id', describe: 'the bill number' },
            title: text('the bill\'s title'),
            introduced: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the day it was introduced' },
            policyArea: textOrNull('the policy area Congress.gov gives it'),
            actionDate: { type: 'date', u: 'exact', semantic: 'time', describe: 'the latest action\'s date' },
            action: text('the latest action\'s words'),
        },
        quality: reported,
    },
};
