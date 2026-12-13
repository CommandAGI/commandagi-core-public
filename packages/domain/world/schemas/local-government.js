/**
 * Classes of local government's records (docs/records.md § 2; adapter `legistar`): a city council's matter at its
 * passed date. The city's own record (`assertion: "reported"`).
 */
export default {
    'local.matter': {
        describe: 'A matter of a city\'s legislature (an ordinance, a resolution) at the day it passed or failed, as the city publishes it through Legistar',
        subject: 'the city (`ocd-division:country:us/state:<st>/place:<city>`)',
        at: 'the matter\'s passed date (Legistar\'s MatterPassedDate: the day of the vote)',
        key: '<client>:<matter id>:<passed date>:<status>: a new status or date is a new record',
        fields: {
            client: { type: 'string', u: 'exact', semantic: 'id', describe: 'the Legistar client (seattle)' },
            division: { type: 'string', u: 'exact', semantic: 'id', describe: 'the city\'s Open Civic Data id' },
            city: { type: 'string', u: 'exact', semantic: 'text', describe: 'the city\'s name, as the script names it' },
            council: { type: 'string', u: 'exact', semantic: 'text', describe: 'the council\'s name, as the script names it' },
            matter: { type: 'integer', u: 'exact', semantic: 'id', describe: 'Legistar\'s matter id' },
            file: { type: 'string', u: 'exact', semantic: 'id', describe: 'the city\'s file number (CB 121034, Res 32221)' },
            type: { type: 'string', u: 'exact', semantic: 'code', describe: 'the city\'s matter type, in its own words' },
            status: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the city\'s matter status, in its own words' },
            outcome: { type: ['passed', 'failed', null], u: 'exact', semantic: 'code', describe: 'the status read against the script\'s own lists of the city\'s words for passed and failed; null for any other status' },
            body: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the body the matter sits with' },
            passed: { type: 'date', u: 'exact', semantic: 'time' },
            enacted: { type: 'date?', u: 'exact', semantic: 'time' },
            enactment: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the enactment number (an ordinance\'s number once signed)' },
            matterTitle: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the matter\'s title, as the city writes it (it may name private persons: never an event\'s title)' },
            url: { type: 'string', u: 'exact', semantic: 'url', describe: 'the matter\'s page on the city\'s Legistar site' },
        },
        quality: { assertion: 'reported' },
    },
};
