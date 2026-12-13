/**
 * Classes of sanctions list entries (docs/records.md § 2): OFAC's SDN list, the UN Security Council Consolidated List
 * and the EU's consolidated financial sanctions list. A record is one entry as the list stood when it was read; a new
 * or amended entry is a new record (its key holds a hash of the entry). A listing is the authority's own statement:
 * `reported`. A record says nothing about whether a name matches a person; matching is not done here.
 */
const reported = { assertion: 'reported' };
const names = { type: 'string[]', u: 'exact', semantic: 'text', describe: 'names and aliases as listed, at most 20' };

export default {
    'sanctions.ofac.sdn': {
        describe: "An entry of OFAC's Specially Designated Nationals and Blocked Persons list (SDN.CSV)",
        subject: '`ofac:<entry number>`',
        at: "the list file's Last-Modified time: when OFAC published this state of the list",
        key: '<entry number>:<FNV-1a of the entry row>',
        fields: {
            entry: { type: 'integer', u: 'exact', semantic: 'id', describe: "OFAC's entry number (ent_num)" },
            name: { type: 'string', u: 'exact', semantic: 'text', describe: 'the primary name (SDN_Name)' },
            type: { type: ['entity', 'individual', 'vessel', 'aircraft'], u: 'exact', describe: 'SDN_Type; empty in the file means entity' },
            programs: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'sanctions program tags (SDGT, IRAN-EO13902 …)' },
            title: { type: 'string?', u: 'exact', semantic: 'text', describe: "an individual's title" },
            vessel: { type: 'object?', u: 'exact', describe: "a vessel's { callSign, type, tonnage, grossTonnage, flag, owner }" },
            remarks: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the remarks (dates of birth, identifiers, links), clipped to 2000 characters' },
            published: { type: 'time', u: 'exact', semantic: 'time', describe: 'the list file\'s Last-Modified time' },
        },
        quality: reported,
    },
    'sanctions.ofac.sdn.removed': {
        describe: "An entry OFAC removed from the SDN list, from the delta file of the day it published the removal",
        subject: '`ofac:<entry number>`',
        at: "the delta file's datePublished: when OFAC published the removal",
        key: '<entry number>:removed:<date published>',
        fields: {
            entry: { type: 'integer', u: 'exact', semantic: 'id', describe: "OFAC's entry number (the delta file's entity id, SDN.CSV's ent_num)" },
            name: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the primary name as the delta file formats it' },
            type: { type: 'string', u: 'exact', semantic: 'code', describe: 'the entity type, lower case (individual, entity, vessel, aircraft)' },
            programs: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'the programs the entry was under' },
            published: { type: 'time', u: 'exact', semantic: 'time', describe: "the delta file's datePublished" },
        },
        quality: reported,
    },
    ...Object.fromEntries(['individual', 'entity'].map(kind => [`sanctions.un.${kind}`, {
        describe: `An ${kind} on the UN Security Council Consolidated List`,
        subject: '`un-sanctions:<reference number>` (QDi.001, CDe.001 …)',
        at: 'the newest "last day updated", else the listing date',
        key: '<DATAID>:<FNV-1a of the entry XML, white space collapsed>',
        fields: {
            id: { type: 'integer', u: 'exact', semantic: 'id', describe: 'the DATAID' },
            reference: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the permanent reference number' },
            regime: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the sanctions regime (UN_LIST_TYPE: Al-Qaida, DRC, DPRK …)' },
            name: { type: 'string', u: 'exact', semantic: 'text' },
            aliases: names,
            listed: { type: 'date', u: 'exact', semantic: 'time' },
            updated: { type: 'date[]', u: 'exact', semantic: 'time', describe: 'every "last day updated", oldest first' },
            nationality: { type: 'string[]', u: 'exact', semantic: 'text' },
            identifications: { type: 'object[]', u: 'exact', describe: "each { type, type2, number, country, issued, expires }: an INDIVIDUAL_DOCUMENT (a passport or a national identification number, a person's); an entity has none in the schema" },
            comments: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the narrative, clipped to 2000 characters' },
        },
        quality: reported,
    }])),
    ...Object.fromEntries(['person', 'entity'].map(kind => [`sanctions.eu.${kind}`, {
        describe: `A ${kind} on the EU consolidated list of financial sanctions (Financial Sanctions Database, CSV 1.1)`,
        subject: '`eu-sanctions:<EU reference number>`',
        at: 'the newest publication date of a legal act about the entry',
        key: '<logical id>:<FNV-1a of every row of the entry, without the file date>',
        fields: {
            id: { type: 'integer', u: 'exact', semantic: 'id', describe: 'the Entity_LogicalId' },
            reference: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the EU reference number' },
            un: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the UN reference, for a UN listing the EU applies' },
            kind: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the classification code (person, enterprise …)' },
            programmes: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'the regimes (UKR, IRN, TAQA …)' },
            names,
            designated: { type: 'date?', u: 'exact', semantic: 'time' },
            newestAct: { type: 'date?', u: 'exact', semantic: 'time' },
            regulations: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'the legal acts (number and OJ reference), at most 10' },
            citizenship: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'ISO 3166 alpha-2 codes' },
            identifications: { type: 'object[]', u: 'exact', describe: 'each { type, number, country, knownFalse, knownExpired, revoked, lost }: a document or registry number the entry lists (passport, imo, lei, regnumber, taxid …), the number without the cell\'s type group, at most 20' },
            remark: { type: 'string?', u: 'exact', semantic: 'text', describe: 'clipped to 1000 characters' },
            file: { type: 'date?', u: 'exact', semantic: 'time', describe: "the file's generation date" },
        },
        quality: reported,
    }])),
};
