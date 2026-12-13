import { clip, clocked, daysBefore, fnv32, json, keyedRequest, secret } from './text.js';

const BASE = 'https://api.congress.gov/v3';
/** A session's House roll calls, 250 to a page: three pages hold a session (about 360 votes in 2025). */
const VOTE_PAGES = [0, 250, 500];

const iso = text => new Date(text).toISOString();
const billId = (congress, type, number) => `${congress}-${String(type).toLowerCase()}-${number}`;

function need(params, names) {
    for (const name of names) if (params[name] == null) throw new Error(`congress: kind "${params.kind}" needs ${name}`);
}

/**
 * Congress.gov API v3 (docs/sources.md § congress). `kind`:
 * - `bills`: bills updated (newest first), one record per bill's latest action; the key holds the action's date and a
 *   hash of its words, so each new action is a new record;
 * - `actions`: every action of one bill (`type`, `number`);
 * - `house-votes`: the House roll calls of one session, one record each, key `<congress>-<session>-<roll call>`;
 * - `sponsored`: the bills one `member` (a bioguide id) sponsored, newest first, 100 a read, one record per bill's
 *   latest action (a person's trace in Congress: entities/people/). `congress` keeps that Congress's bills.
 */
export default {
    id: 'congress',
    describe: 'Congress.gov: bills and their actions, House roll-call votes, the bills a member sponsored; needs a Congress.gov (api.data.gov) key',
    classes: ['congress.bill.latest-action', 'congress.bill.action', 'congress.house-vote', 'congress.member.sponsored'],
    terms: 'congress',
    needs: ['congress.API_KEY'],
    optional: [],
    minEvery: '15m',
    rate: { by: 'congress', limits: [{ per: '1h', max: 5000 }] },
    params: { kind: ['bills', 'actions', 'house-votes', 'sponsored'], congress: 'number', type: 'string?', number: 'number?', session: 'number?', member: 'string?' },
    requests(params, { secrets, since } = {}) {
        const key = secret(secrets, 'congress.API_KEY', 'congress');
        const { kind, congress, type, number, session } = params;
        const headers = { accept: 'application/json' };
        if (kind === 'bills') {
            const path = type ? `${BASE}/bill/${congress}/${encodeURIComponent(type.toLowerCase())}` : `${BASE}/bill/${congress}`;
            const query = [['api_key', key], ['format', 'json'], ['sort', 'updateDate desc'], ['limit', 250]];
            if (since) query.push(['fromDateTime', `${daysBefore(since, 2)}T00:00:00Z`]);
            return [keyedRequest(path, query, ['api_key'], headers)];
        }
        if (kind === 'actions') {
            need(params, ['type', 'number']);
            return [keyedRequest(`${BASE}/bill/${congress}/${encodeURIComponent(type.toLowerCase())}/${number}/actions`, [['api_key', key], ['format', 'json'], ['limit', 250]], ['api_key'], headers)];
        }
        if (kind === 'house-votes') {
            need(params, ['session']);
            return VOTE_PAGES.map(offset => keyedRequest(`${BASE}/house-vote/${congress}/${session}`, [['api_key', key], ['format', 'json'], ['limit', 250], ['offset', offset]], ['api_key'], headers));
        }
        if (kind === 'sponsored') {
            need(params, ['member']);
            if (!/^[A-Z]\d{6}$/.test(params.member)) throw new Error(`congress: a member is a bioguide id (S001184), not ${JSON.stringify(params.member)}`);
            return [keyedRequest(`${BASE}/member/${params.member}/sponsored-legislation`, [['api_key', key], ['format', 'json'], ['limit', 100]], ['api_key'], headers)];
        }
        throw new Error(`congress: kind is "bills", "actions", "house-votes" or "sponsored", not ${JSON.stringify(kind)}`);
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (body.error) throw new Error(`congress: ${typeof body.error === 'string' ? body.error : body.error.message ?? 'error'}`);
            if (params.kind === 'bills') {
                if (!Array.isArray(body.bills)) throw new Error('congress: no bills in the answer');
                for (const b of body.bills) {
                    const action = b.latestAction;
                    if (!action?.actionDate) continue;
                    const id = billId(b.congress, b.type, b.number);
                    records.push({
                        key: `${id}:${action.actionDate}:${fnv32(action.text ?? '')}`,
                        class: 'congress.bill.latest-action',
                        at: action.actionDate,
                        title: clip(`${b.type} ${b.number} ${b.title}: ${action.text}`, 300),
                        about: `congress:${id}`,
                        data: { bill: id, congress: b.congress, type: b.type, number: Number(b.number), title: b.title, chamber: b.originChamber, actionDate: action.actionDate, action: action.text, updated: b.updateDate },
                    });
                }
            }
            else if (params.kind === 'actions') {
                if (!Array.isArray(body.actions)) throw new Error('congress: no actions in the answer');
                const id = billId(params.congress, params.type, params.number);
                for (const a of body.actions) {
                    if (!a.actionDate) continue;
                    records.push({
                        key: `${id}:${a.actionDate}${a.actionTime ? `T${a.actionTime}` : ''}:${a.actionCode ?? ''}:${fnv32(a.text ?? '')}`,
                        class: 'congress.bill.action',
                        at: a.actionDate,
                        title: clip(`${params.type.toUpperCase()} ${params.number}: ${a.text}`, 300),
                        about: `congress:${id}`,
                        data: { bill: id, date: a.actionDate, time: a.actionTime ?? null, code: a.actionCode ?? null, type: a.type ?? null, text: a.text, source: a.sourceSystem?.name ?? null, committees: (a.committees ?? []).map(c => c.name) },
                    });
                }
            }
            else if (params.kind === 'sponsored') {
                if (!Array.isArray(body.sponsoredLegislation)) throw new Error('congress: no sponsoredLegislation in the answer');
                for (const b of body.sponsoredLegislation) {
                    const action = b.latestAction;
                    // Amendments are listed too, with no type or title: they are not bills.
                    if (!action?.actionDate || !b.type || !b.number || b.congress !== params.congress) continue;
                    const id = billId(b.congress, b.type, b.number);
                    records.push({
                        key: `${params.member}:${id}:${action.actionDate}:${fnv32(action.text ?? '')}`,
                        class: 'congress.member.sponsored',
                        at: action.actionDate,
                        title: clip(`${params.member} sponsored ${b.type} ${b.number} ${b.title}: ${action.text}`, 300),
                        about: `bioguide:${params.member}`,
                        data: { member: params.member, bill: id, congress: b.congress, type: b.type, number: Number(b.number), title: b.title ?? '', introduced: b.introducedDate ?? null, policyArea: b.policyArea?.name ?? null, actionDate: action.actionDate, action: action.text ?? '' },
                    });
                }
            }
            else {
                if (!Array.isArray(body.houseRollCallVotes)) throw new Error('congress: no houseRollCallVotes in the answer');
                for (const v of body.houseRollCallVotes) {
                    if (!v.startDate) continue;
                    const bill = v.legislationType && v.legislationNumber ? `${v.legislationType} ${v.legislationNumber}` : null;
                    records.push({
                        key: `${v.congress}-${v.sessionNumber}-${v.rollCallNumber}`,
                        class: 'congress.house-vote',
                        at: iso(v.startDate),
                        title: `House roll call ${v.rollCallNumber} (${v.congress}th Congress, session ${v.sessionNumber})${bill ? ` on ${bill}` : ''}: ${v.result}`,
                        about: bill ? `congress:${billId(v.congress, v.legislationType, v.legislationNumber)}` : `congress:house-vote`,
                        data: { congress: v.congress, session: v.sessionNumber, rollCall: v.rollCallNumber, voteType: v.voteType, result: v.result, bill, startDate: v.startDate, source: v.sourceDataURL ?? null },
                    });
                }
            }
        }
        return clocked(records);
    },
};
