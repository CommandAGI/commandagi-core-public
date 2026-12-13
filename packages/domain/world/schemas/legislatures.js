/**
 * Legislatures other than the US Congress, and official journals (docs/records.md § 2; adapters `uk-parliament`,
 * `europarl`, `eur-lex`, `canada-parliament`, `kokkai`, `openstates`). One shape for every legislature, so a follow
 * or a derive reads a bill or a division the same way in each. Each is a statement its publisher makes:
 * `assertion: "reported"` (a division's count is the count as the House recorded it).
 */
const reported = { assertion: 'reported' };
const text = (describe) => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const textOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const idOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'id', describe });
const url = (describe) => ({ type: 'string?', u: 'exact', semantic: 'url', describe });
const legislature = { type: 'string', u: 'exact', semantic: 'code', describe: 'the legislature: ISO 3166-1 alpha-2 (GB, CA, JP), EU, or an ISO 3166-2 subdivision for a state (US-CA)' };

export default {
    'legislature.bill': {
        describe: 'A bill of a legislature at its current stage: a bill that reaches a new stage or a new action is a new record',
        subject: 'the legislature (`legislature:<code>`)',
        at: 'when the publisher last updated the bill, or the date of its latest action',
        key: '<the publisher\'s bill id>:<its stage or action>',
        fields: {
            legislature,
            id: id("the publisher's bill id"),
            number: idOrNull('the bill number as the legislature writes it (C-2, S-209, AB 12), when it has one'),
            title: text('the short title, else the long title'),
            house: textOrNull('the house the bill is in now (Commons, Lords, Senate, lower, upper)'),
            stage: textOrNull('the current stage or the latest action, as the publisher writes it'),
            status: textOrNull('in progress, act (royal assent or enacted), withdrawn, defeated, or the publisher\'s own word'),
            session: textOrNull('the session or parliament, as the publisher names it (45-1, 2025-2026)'),
            updated: { type: 'time?', u: 'exact', semantic: 'time', describe: 'when the publisher last updated the bill' },
            url: url("the bill's page"),
            state: textOrNull('the US state\'s name, for a state legislature (Open States)'),
            kinds: { type: 'string[]?', u: 'exact', semantic: 'code', describe: 'what the bill is, as Open States classifies it (bill, resolution, constitutional amendment …)' },
            actions: { type: 'object[]?', u: 'exact', describe: 'the actions Open States classifies, in order: { date, chamber (upper, lower, legislature, executive), body (the chamber\'s name), classification (Open States\' list: passage, failure, executive-signature, executive-veto, became-law …) }' },
        },
        quality: reported,
    },
    'legislature.division': {
        describe: 'A recorded vote (a division) of one house of a legislature, with its counts',
        subject: 'the house (`legislature:<code>:<house>`)',
        at: 'when the division was held (the day, when the publisher gives no time)',
        key: '<house>:<the publisher\'s division id>',
        fields: {
            legislature,
            house: text('the house (Commons, Lords, Plenary, House of Commons)'),
            id: id("the publisher's division id"),
            number: { type: 'integer?', u: 'exact', semantic: 'id', describe: "the division's number in its session" },
            title: text('what was voted on'),
            ayes: { type: 'integer', unit: '{votes}', semantic: 'count', u: 'exact', describe: 'ayes, contents, yeas, in favour' },
            noes: { type: 'integer', unit: '{votes}', semantic: 'count', u: 'exact', describe: 'noes, not contents, nays, against' },
            abstentions: { type: 'integer?', unit: '{votes}', semantic: 'count', u: 'exact', describe: 'abstentions or paired, where the house records them' },
            result: { type: ['passed', 'rejected', null], u: 'exact', describe: 'as the house recorded it, else from the counts; absent on a tie' },
            governmentWin: { type: 'boolean?', u: 'exact', describe: 'whether the government won, where the publisher says' },
            url: url("the division's page"),
        },
        quality: reported,
    },
    'legislature.text': {
        describe: 'A text a legislature adopted in plenary: a legislative resolution, a position, a resolution (the European Parliament\'s adopted texts)',
        subject: 'the legislature (`legislature:<code>`)',
        at: 'the day it was adopted',
        key: "the publisher's id of the text (TA-10-2026-0320)",
        fields: {
            legislature,
            id: id("the publisher's id of the text"),
            reference: idOrNull('its reference in the public register (P10_TA(2026)0320)'),
            title: text('the short title in English'),
            longTitle: textOrNull('the full title in English (the resolution and the procedure it concludes)'),
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day it was adopted' },
            procedure: idOrNull('the procedure it belongs to (2026/0078), when the publisher links one'),
            url: url("the text's page"),
        },
        quality: reported,
    },
    'legislature.meeting': {
        describe: "A meeting of a legislature or one of its committees, from its published minutes: who spoke, not what was said",
        subject: 'the house (`legislature:<code>:<house>`)',
        at: 'the day of the meeting',
        key: "the publisher's id of the minutes (the NDL's issueID)",
        fields: {
            legislature,
            house: text('the house as the publisher names it (衆議院, 参議院, 両院)'),
            id: id("the publisher's id of the minutes"),
            name: text('the plenary or the committee (本会議, 予算委員会 …)'),
            session: { type: 'integer?', u: 'exact', semantic: 'id', describe: 'the Diet session number (第222回国会: 222)' },
            issue: textOrNull('the number of the minutes in the session (第1号)'),
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day of the meeting' },
            speakers: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'who spoke, in order of first speech, as the minutes name them' },
            speeches: { type: 'integer', unit: '{speeches}', semantic: 'count', u: 'exact', describe: 'the number of speeches' },
            url: url('the minutes'),
        },
        quality: reported,
    },
    'official-journal.act': {
        describe: 'An act published in an official journal (the EU Official Journal, L series)',
        subject: 'the journal (`official-journal:EU`)',
        at: 'the day it was published',
        key: 'the CELEX number',
        fields: {
            celex: id('the CELEX number (32026R2292); a corrigendum has its own (32025R2643R(01))'),
            published: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day the Official Journal published it' },
            date: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the date of the act' },
            type: { type: 'string?', u: 'exact', semantic: 'code', codes: 'eu.resource-type', describe: "the Publications Office's resource type (REG, REG_IMPL, DEC, DIR …)" },
            eli: url('its European Legislation Identifier'),
            title: textOrNull('the English title'),
            url: url('the act on EUR-Lex'),
        },
        quality: reported,
    },
};
