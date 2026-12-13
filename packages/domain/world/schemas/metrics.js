/**
 * Classes of counts and ratings of software, research and models (docs/records.md § 2): a package's downloads, a
 * work's citations, a model's leaderboard rating. Each is a measurement of its index (npm, OpenAlex, an arena), not a
 * statement, and not a measurement of the thing's worth: its coverage says whose population it counts.
 */
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const idOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'id', describe });

export default {
    'site.views': {
        describe: "Page views of one of CommandAGI's own sites on one day, as its site analytics counted them",
        subject: '`site:<site slug or id>`',
        at: 'the day (UTC)',
        key: 'the site, the day and the count: a day still counting is read again, and the newest read wins',
        fields: {
            site: id("the site's slug or id, as the read named it"),
            day: { type: 'date', u: 'exact', semantic: 'time' },
            views: { type: 'integer', u: 'exact', semantic: 'count', describe: 'page views; a browser that blocks the script or a bot is not counted' },
            visitors: { type: 'integer', u: 'exact', semantic: 'count', describe: "the day's visitors (a visitor without consent is one address and browser that day)" },
            sessions: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the sessions that started that day' },
        },
        quality: { assertion: 'measured' },
    },
    'package.downloads': {
        describe: "npm's download counts and dependents of a package, as its search index gave them",
        subject: 'the package (`pkg:npm/<name>`)',
        at: "when npm's search index last updated the package's figures",
        key: 'npm:<name>:downloads:<that day>',
        fields: {
            ecosystem: { type: ['npm'], u: 'exact' },
            name: { type: 'string', u: 'exact', semantic: 'id' },
            weekly: { type: 'integer', u: 'exact', semantic: 'count', unit: '{downloads}', describe: 'downloads of the last 7 days' },
            monthly: { type: 'integer', u: 'exact', semantic: 'count', unit: '{downloads}', describe: 'downloads of the last 30 days' },
            dependents: { type: 'integer?', u: 'exact', semantic: 'count', unit: '{packages}', describe: 'packages that depend on it' },
            latest: { type: 'string', u: 'exact', semantic: 'id', describe: 'its latest version then' },
        },
        // npm counts registry downloads: mirrors, caches and CI runs are in it.
        quality: { coverage: 'downloads from the npm registry, machines included' },
    },
    'package.downloads.daily': {
        describe: "One day's downloads of one package from a registry's statistics (npm's downloads API, pypistats.org)",
        subject: 'the package (`pkg:npm/<name>`, `pkg:pypi/<name>`)',
        at: 'the day (UTC)',
        key: '<npm|pypi>:<name>:<day>:<downloads>: a recount is a new record',
        fields: {
            ecosystem: { type: ['npm', 'pypi'], u: 'exact' },
            name: { type: 'string', u: 'exact', semantic: 'id' },
            subject: { type: 'string', u: 'exact', semantic: 'id', describe: 'the Package URL the statistics name it by' },
            frequency: { type: ['D'], u: 'exact', semantic: 'code' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            period: { type: 'string', u: 'exact', semantic: 'time', describe: 'the day' },
            value: { type: 'integer', u: 'exact', semantic: 'count', unit: '{downloads}', describe: 'downloads of the day' },
            unit: { type: ['downloads'], u: 'exact', semantic: 'text' },
        },
        // Registry downloads: caches and CI runs are in it; PyPI's known mirrors are left out. pypistats lists a day only when it counted a download.
        quality: { coverage: 'downloads from the registry, machines and CI included; PyPI known mirrors left out' },
    },
    'unhcr.population': {
        describe: "The year-end number of forcibly displaced people of one kind (refugees, asylum-seekers, IDPs, stateless, returnees), totalled by a country of origin or of asylum, in UNHCR's Refugee Data Finder",
        subject: 'the total (`unhcr:<origin|asylum>/<ISO alpha-3 code>`)',
        at: "the year's first day",
        key: 'unhcr:<measure>:<by>:<ISO code>:<year>:<value as written>: a revised figure is a new record',
        fields: {
            measure: { type: ['refugees', 'asylum-seekers', 'internally-displaced', 'stateless', 'returned-refugees', 'returned-idps'], u: 'exact', semantic: 'code' },
            by: { type: ['origin', 'asylum'], u: 'exact', semantic: 'code', describe: 'whether the total is by country of origin or by country of asylum' },
            subject: { type: 'string', u: 'exact', semantic: 'id', describe: 'iso3:<code>, or unhcr-land:<unknown|tibetan|stateless> for the three codes that are no country' },
            area: { type: 'string', u: 'exact', semantic: 'code', describe: "UNHCR's ISO code (coo_iso, coa_iso)" },
            country: { type: 'string', u: 'exact', semantic: 'text', describe: 'the name UNHCR writes' },
            frequency: { type: ['A'], u: 'exact', semantic: 'code' },
            period: { type: 'string', u: 'exact', semantic: 'time', describe: 'the year' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            value: { type: 'integer', u: 'none-given', semantic: 'count', unit: '{people}', describe: 'people; UNHCR states no uncertainty' },
            unit: { type: ['people'], u: 'exact', semantic: 'text' },
        },
        quality: { coverage: "UNHCR's counts of the populations it reports, with the gaps of each country's registration; a zero is not a record" },
    },
    'bts.passengers.monthly': {
        describe: "A month's passengers on U.S. airlines (domestic, international or total), not seasonally adjusted, from the BTS monthly air traffic release",
        subject: 'the series (`bts:t100/<domestic|international|total>`)',
        at: "the month's first day",
        key: 'bts-t100:<measure>:<day>:<value as written>: a replaced estimate is a new record',
        fields: {
            measure: { type: ['domestic', 'international', 'total'], u: 'exact', semantic: 'code' },
            subject: { type: ['iso3:USA'], u: 'exact', semantic: 'id' },
            frequency: { type: ['M'], u: 'exact', semantic: 'code' },
            period: { type: 'string', u: 'exact', semantic: 'time', describe: 'the month, 2026-M06' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            value: { type: 'number', u: 'none-given', semantic: 'count', unit: '{passengers}', describe: "passengers; the newest months are BTS estimates that the carriers' reports replace" },
            unit: { type: ['passengers'], u: 'exact', semantic: 'text' },
        },
        quality: { coverage: 'passengers on U.S. air carriers, scheduled and non-scheduled' },
    },
    'scholarly.citations': {
        describe: "A work's citation count as OpenAlex counts it: the works in OpenAlex that cite it",
        subject: 'the work (`openalex:<W id>`)',
        at: "OpenAlex's last update of the work",
        key: 'openalex:<W id>:<count>: a new count is a new record',
        fields: {
            id: id('the OpenAlex id'),
            doi: idOrNull('the DOI in lower case'),
            title: { type: 'string', u: 'exact', semantic: 'text' },
            year: { type: 'integer?', u: 'exact', semantic: 'time', describe: 'the publication year' },
            citedBy: { type: 'integer', u: 'exact', semantic: 'count', unit: '{citations}' },
            byYear: { type: 'object[]', u: 'exact', describe: '{ year, count } of the newest three years OpenAlex counts' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        // OpenAlex sees the works it indexes; a citation from a work it lacks is not counted.
        quality: { coverage: 'the works OpenAlex indexes' },
    },
    'scholarly.topic-count': {
        describe: "How many works of one OpenAlex subfield were published in one week, by primary topic, as OpenAlex counted them when read",
        subject: 'the topic (`openalex:<T id>`)',
        at: 'the day after the week (the next week starts there)',
        key: 'openalex:<subfield>:<T id>:<first day of the week>',
        fields: {
            topicId: id('the OpenAlex topic (T10028)'),
            topic: { type: 'string', u: 'exact', semantic: 'text', describe: "OpenAlex's name of the topic" },
            subfieldId: id('the OpenAlex subfield number (1702)'),
            count: { type: 'integer', u: 'exact', semantic: 'count', unit: '{works}' },
            from: { type: 'date', u: 'exact', semantic: 'time', describe: 'the first publication day counted' },
            to: { type: 'date', u: 'exact', semantic: 'time', describe: 'the last publication day counted' },
        },
        // A count read in the week after is not revised: works OpenAlex indexes later are not in it.
        quality: { coverage: 'the works OpenAlex had indexed when read' },
    },
    'scholarly.emerging': {
        describe: "A topic whose weekly count of works rose past a level and a multiple of its own recent weeks (the operator `emerging`)",
        subject: 'the topic (`openalex:<T id>`)',
        at: 'the at of the week that made it',
        key: 'emerging:<T id>: once per topic and derive',
        fields: {
            topicId: id('the OpenAlex topic (T10028)'),
            topic: { type: 'string', u: 'exact', semantic: 'text' },
            subfield: { type: 'string?', u: 'exact', semantic: 'id', describe: "the subfield's folder word, from the derive's params" },
            count: { type: 'integer', u: 'exact', semantic: 'count', unit: '{works}', describe: 'the newest week' },
            baseline: { type: 'number', u: 'exact', semantic: 'count', unit: '{works}', describe: 'the mean of the weeks before the rise' },
            rise: { type: 'number', u: 'exact', describe: 'count ÷ baseline' },
            from: { type: 'date', u: 'exact', semantic: 'time', describe: 'the newest week\'s first day' },
            weeks: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the weeks in the baseline' },
        },
        quality: { coverage: 'the works OpenAlex had indexed when read' },
    },
    'benchmark.rating': {
        describe: "A model's rating on a public leaderboard of pairwise human votes (LMArena), on the day the board published it",
        subject: 'the board (`benchmark:lmarena:<arena>`)',
        at: "the board's publication day",
        key: 'lmarena:<arena>:<category>:<model>:<publication day>',
        fields: {
            board: id('the board (lmarena)'),
            arena: id('the arena (text, webdev, vision, text_to_image, search …)'),
            category: id('the category (overall …)'),
            model: id('the model as the board names it'),
            organization: { type: 'string?', u: 'exact', semantic: 'text' },
            license: { type: 'string?', u: 'exact', semantic: 'code', describe: "Proprietary, or an open licence's name" },
            rating: { type: 'number', unit: '1', semantic: 'index', u: 'none-given', describe: "a Bradley–Terry (Elo-scale) rating; its u is the board's own (quality.u)" },
            ratingLower: { type: 'number', unit: '1', semantic: 'index', u: 'exact', describe: "the lower end of the board's 95 % interval" },
            ratingUpper: { type: 'number', unit: '1', semantic: 'index', u: 'exact', describe: "the upper end of the board's 95 % interval" },
            votes: { type: 'integer', u: 'exact', semantic: 'count', unit: '{votes}' },
            rank: { type: 'integer', u: 'exact', semantic: 'count', describe: "the board's rank (ties share a rank)" },
            published: { type: 'date', u: 'exact', semantic: 'time' },
        },
        quality: { coverage: "the board's voters and prompts" },
    },
};
