/**
 * Classes of court records (docs/records.md § 2), from CourtListener's search API. An opinion is the court's own
 * statement of a decision, and a docket is the clerk's record that a case exists: both are `reported`.
 */
const reported = { assertion: 'reported' };

export default {
    'court.opinion': {
        describe: 'A decision of a court: one opinion cluster (the majority, concurring and dissenting opinions together)',
        subject: 'the court (`court:<CourtListener court id>`: scotus, ca2, ca9, cadc, cafc, delch …)',
        at: 'the date filed',
        key: 'cluster-<CourtListener cluster id>',
        fields: {
            cluster: { type: 'integer', u: 'exact', semantic: 'id', describe: 'the CourtListener cluster id' },
            docket: { type: 'integer?', u: 'exact', semantic: 'id', describe: 'the CourtListener docket id' },
            court: { type: 'string', u: 'exact', semantic: 'id', describe: 'the CourtListener court id' },
            caseName: { type: 'string', u: 'exact', semantic: 'text' },
            docketNumber: { type: 'string?', u: 'exact', semantic: 'id', describe: "the court's docket number" },
            filed: { type: 'date', u: 'exact', semantic: 'time' },
            status: { type: 'string?', u: 'exact', describe: 'Published, Unpublished, Errata …, as CourtListener has it' },
            judge: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the author or "Per Curiam", as CourtListener has it' },
            citations: { type: 'string[]', u: 'exact', describe: 'the reporter citations, once assigned' },
            opinions: { type: 'object[]', u: 'exact', describe: 'per opinion: { id, type (combined-opinion, majority, dissent …), perCuriam, document (the court\'s PDF) }; at most 10' },
            url: { type: 'string?', u: 'exact', semantic: 'url', describe: 'the CourtListener page' },
        },
        quality: reported,
    },
    'court.docket': {
        describe: 'A new docket of a court (CourtListener, from PACER and RECAP)',
        subject: 'the court (`court:<CourtListener court id>`)',
        at: 'the date filed',
        key: 'docket-<CourtListener docket id>',
        fields: {
            docket: { type: 'integer', u: 'exact', semantic: 'id' },
            court: { type: 'string', u: 'exact', semantic: 'id' },
            caseName: { type: 'string', u: 'exact', semantic: 'text' },
            docketNumber: { type: 'string?', u: 'exact', semantic: 'id' },
            filed: { type: 'date', u: 'exact', semantic: 'time' },
            terminated: { type: 'date?', u: 'exact', semantic: 'time' },
            nature: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the nature of suit' },
            cause: { type: 'string?', u: 'exact', semantic: 'text' },
            url: { type: 'string?', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'court.judgment': {
        describe: 'A judgment of a court outside the United States, as its publisher lists it: the UK\'s courts (Find Case Law), the CJEU and the General Court (CELLAR), the European Court of Human Rights (HUDOC)',
        subject: 'the court (`court:<id>`: uksc, ukpc, ewca-civ, ewca-crim, cjeu, eu-general-court, echr)',
        at: 'the day it was handed down (delivered)',
        key: '<court id>:<the publisher\'s id of the document> (Find Case Law\'s document URI, the CELEX number, the HUDOC item id): a revised text is the same record',
        fields: {
            court: { type: 'string', u: 'exact', semantic: 'id', describe: 'the court id (Find Case Law\'s court code with its slash as a dash; cjeu, eu-general-court, echr)' },
            courtName: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the court\'s name, as the publisher writes it' },
            citation: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the citation the court gives it: the UK\'s neutral citation ([2026] UKSC 36), else the ECLI' },
            ecli: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the European Case Law Identifier, where the publisher gives one' },
            caseName: { type: 'string', u: 'exact', semantic: 'text', describe: 'the case\'s name, as published (it may name private persons: never an event\'s title)' },
            delivered: { type: 'date', u: 'exact', semantic: 'time' },
            formation: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the formation that gave it, as coded: CELLAR\'s (CHAMB_GD_C the Court of Justice\'s Grand Chamber, FULL_COURT_C, CHAMB_05_C …), HUDOC\'s (GRANDCHAMBER, CHAMBER)' },
            importance: { type: 'string?', u: 'exact', semantic: 'code', describe: 'HUDOC\'s importance level: 1 (a key case) to 4' },
            countries: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'ISO 3166 alpha-3: the respondent states (HUDOC), the countries the case comes from (CELLAR), GBR (Find Case Law)' },
            applications: { type: 'string[]', u: 'exact', semantic: 'id', describe: 'the application numbers (HUDOC); at most 20' },
            conclusion: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the court\'s conclusions as HUDOC codes them (Violation of Article 10 …), one string' },
            url: { type: 'string', u: 'exact', semantic: 'url', describe: 'the judgment\'s page at its publisher' },
            document: { type: 'string?', u: 'exact', semantic: 'url', describe: 'the published document (a PDF), where the feed names one' },
        },
        quality: reported,
    },
};
