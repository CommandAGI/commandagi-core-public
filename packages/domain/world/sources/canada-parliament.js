import { json, bodyOf, blocks, tagText, clockOf } from './text.js';
import { zonedTime, outcome } from './legislatures.js';

/** The reading dates LEGISinfo gives a bill; the newest is when its latest stage was completed. */
const DATES = ['PassedHouseFirstReadingDateTime', 'PassedHouseSecondReadingDateTime', 'PassedHouseThirdReadingDateTime', 'PassedSenateFirstReadingDateTime', 'PassedSenateSecondReadingDateTime', 'PassedSenateThirdReadingDateTime', 'ReceivedRoyalAssentDateTime', 'LatestBillEventDateTime'];

/**
 * The Parliament of Canada, keyless, for one session (`45-1`: the 45th Parliament, first session). `bills`: every bill
 * of the session through LEGISinfo's JSON, one record per bill and its latest completed stage, so a bill that completes
 * a stage is a new record (LEGISinfo writes times with their offset). `votes`: the House of Commons' recorded
 * divisions (ourcommons.ca XML, Ottawa time without a zone). Records hold UTC.
 */
export default {
    id: 'canada-parliament',
    describe: "Parliament of Canada: a session's bills by their latest completed stage (LEGISinfo), and the House of Commons' divisions; keyless",
    classes: ['legislature.bill', 'legislature.division'],
    terms: 'canada-parliament',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: { kind: ['bills', 'votes'], session: 'string' },
    requests({ kind, session }) {
        const s = encodeURIComponent(session);
        return kind === 'votes'
            ? [{ url: `https://www.ourcommons.ca/Members/en/votes/xml?parlSession=${s}`, headers: { accept: 'application/xml' } }]
            : [{ url: `https://www.parl.ca/legisinfo/en/bills/json?parlsession=${s}`, headers: { accept: 'application/json' } }];
    },
    parse({ kind, session }, responses) {
        const out = [];
        for (const response of responses) out.push(...(kind === 'votes' ? votes(bodyOf(response)) : bills(json(response) ?? [], session)));
        return out;
    },
};

function bills(list, session) {
    const out = [];
    for (const b of list) {
        const printed = DATES.map(k => b[k]).filter(t => typeof t === 'string' && !t.startsWith('0001') && Number.isFinite(Date.parse(t)))
            .sort((x, y) => Date.parse(y) - Date.parse(x))[0];
        if (!b.Id || !b.NumberCode || !printed) continue;
        const at = new Date(Date.parse(printed)).toISOString().replace('.000Z', 'Z');
        const stage = b.LatestCompletedMajorStageNameWithChamberSuffix || b.LatestCompletedMajorStageNameEn || null;
        const title = b.ShortTitleEn || b.LongTitleEn;
        const chamber = b.LatestCompletedMajorStageChamberOrganizationId;
        out.push({
            key: `${b.Id}:${b.LatestCompletedMajorStageId}:${chamber}:${b.ReceivedRoyalAssent ? 'assent' : 'open'}`,
            class: 'legislature.bill',
            at,
            title: `${b.NumberCode}: ${title} (${b.ReceivedRoyalAssent ? 'royal assent' : b.StatusNameEn ?? stage})`.slice(0, 400),
            about: 'legislature:CA',
            data: {
                legislature: 'CA',
                id: String(b.Id),
                number: b.NumberCode,
                title,
                house: chamber === 1 ? 'House of Commons' : chamber === 2 ? 'Senate' : null,
                stage,
                status: b.ReceivedRoyalAssent ? 'act' : b.StatusNameEn ?? null,
                session,
                updated: null,
                url: `https://www.parl.ca/legisinfo/en/bill/${encodeURIComponent(session)}/${encodeURIComponent(b.NumberCode.toLowerCase())}`,
            },
            quality: { clock: clockOf(printed) },
        });
    }
    return out;
}

const RESULTS = { 'Agreed To': 'passed', Negatived: 'rejected' };

function votes(xml) {
    const out = [];
    for (const v of blocks(xml, 'Vote')) {
        const get = tag => tagText(v, tag) || null;
        const printed = get('DecisionEventDateTime');
        const at = zonedTime(printed, 'America/Toronto');
        const number = Number(get('DecisionDivisionNumber'));
        const parliament = get('ParliamentNumber'), sessionNumber = get('SessionNumber');
        if (!at || !Number.isInteger(number) || !parliament || !sessionNumber) continue;
        const ayes = Number(get('DecisionDivisionNumberOfYeas')), noes = Number(get('DecisionDivisionNumberOfNays')), paired = Number(get('DecisionDivisionNumberOfPaired'));
        const result = RESULTS[get('DecisionResultName')] ?? outcome(ayes, noes);
        const id = `${parliament}-${sessionNumber}-${number}`;
        out.push({
            key: `commons:${id}`,
            class: 'legislature.division',
            at,
            title: `House of Commons division ${number}: ${get('DecisionDivisionSubject')} (${get('DecisionResultName')}, yeas ${ayes}, nays ${noes})`.slice(0, 400),
            about: 'legislature:CA:commons',
            data: {
                legislature: 'CA', house: 'House of Commons', id, number, title: get('DecisionDivisionSubject') ?? '',
                ayes, noes, abstentions: Number.isInteger(paired) ? paired : null, result, governmentWin: null,
                url: `https://www.ourcommons.ca/Members/en/votes/${parliament}/${sessionNumber}/${number}`,
            },
            quality: { clock: clockOf(printed) },
        });
    }
    return out;
}
