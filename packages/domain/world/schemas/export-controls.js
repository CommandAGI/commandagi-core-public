/**
 * The export screening family (docs/records.md § 2): entries of the Consolidated Screening List, one class per list
 * (`csl.el` the BIS Entity List, `csl.dpl`, `csl.uvl`, `csl.meu`, `csl.dtc`, `csl.sdn` …). A record is one entry as
 * the file stood when it was read; a new or amended entry is a new record. A listing is the government's statement:
 * `reported`. A record says nothing about whether a name matches a party; screening is not done here.
 */
const strings = (describe) => ({ type: 'string[]', u: 'exact', semantic: 'text', describe });
const text = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });

export default {
    'csl.*': {
        describe: 'An entry of one list of the Consolidated Screening List (trade.gov): the Entity List, Denied Persons, Unverified, Military End User, ITAR debarred, OFAC\'s lists',
        subject: '`csl:<list>:<_id>`',
        at: "the file's Last-Modified time: when ITA published this state of the file",
        key: '<list>:<_id>:<FNV-1a of the row>',
        fields: {
            list: { type: 'string', u: 'exact', semantic: 'code', describe: 'the list\'s abbreviation (EL, DPL, UVL, MEU, DTC, ACN, SDN, SSI, CMIC, NS-MBS, PLC, CAP)' },
            source: { type: 'string', u: 'exact', semantic: 'text', describe: 'the list and its agency as the file names them' },
            id: { type: 'string', u: 'exact', semantic: 'id', describe: 'the file\'s _id (OFAC\'s entry number for OFAC\'s lists)' },
            entityNumber: { type: 'string?', u: 'exact', semantic: 'id' },
            type: text('Entity, Individual, Vessel, Aircraft (OFAC\'s lists)'),
            programs: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'sanctions programs, at most 20' },
            name: { type: 'string', u: 'exact', semantic: 'text' },
            altNames: strings('other names, at most 20'),
            addresses: strings('addresses as printed, at most 10'),
            countries: { type: 'string[]', u: 'exact', semantic: 'code', codes: 'iso-3166-1', describe: 'the two-letter codes that end the addresses' },
            federalRegister: text('the Federal Register citations, clipped to 500 characters'),
            start: { type: 'date?', u: 'exact', semantic: 'time', describe: 'start_date: when the listing took effect' },
            end: { type: 'date?', u: 'exact', semantic: 'time' },
            licenseRequirement: text('the license requirement (the Entity List\'s column), clipped to 500 characters'),
            licensePolicy: text('the license review policy, clipped to 300 characters'),
            remarks: text('clipped to 1000 characters'),
            listUrl: { type: 'string?', u: 'exact', semantic: 'url' },
            published: { type: 'time', u: 'exact', semantic: 'time', describe: "the file's Last-Modified time" },
        },
        quality: { assertion: 'reported' },
    },
};
