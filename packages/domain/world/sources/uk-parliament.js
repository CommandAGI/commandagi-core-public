import { json, clip, plain, clockOf } from './text.js';
import { zonedTime, outcome } from './legislatures.js';

const LONDON = 'Europe/London';

/**
 * The UK Parliament's open APIs, keyless (Open Parliament Licence). `bills`: the 20 bills updated last (Bills API),
 * one record per bill and stage, so a bill that moves to a new stage is a new record. `commons-divisions` and
 * `lords-divisions`: the newest divisions of each House with their counts (the Lords' answer names every member, so a
 * read takes 10). The APIs write London time without a zone; records hold UTC.
 */
export default {
    id: 'uk-parliament',
    describe: "UK Parliament: bills by their current stage (Bills API), and Commons and Lords divisions (Votes APIs), keyless",
    classes: ['legislature.bill', 'legislature.division'],
    terms: 'uk-parliament',
    needs: [],
    optional: [],
    minEvery: '15m',
    params: { kind: ['bills', 'commons-divisions', 'lords-divisions'] },
    requests({ kind }) {
        const url = {
            bills: 'https://bills-api.parliament.uk/api/v1/Bills?SortOrder=DateUpdatedDescending&take=20',
            'commons-divisions': 'https://commonsvotes-api.parliament.uk/data/divisions.json/search?queryParameters.take=20',
            'lords-divisions': 'https://lordsvotes-api.parliament.uk/data/Divisions/search?take=10',
        }[kind];
        return [{ url, headers: { accept: 'application/json' } }];
    },
    parse({ kind }, responses) {
        const out = [];
        for (const response of responses) {
            const body = json(response);
            if (kind === 'bills') for (const b of body.items ?? []) out.push(...bill(b));
            else if (kind === 'commons-divisions') for (const d of Array.isArray(body) ? body : []) out.push(...commons(d));
            else for (const d of Array.isArray(body) ? body : []) out.push(...lords(d));
        }
        return out;
    },
};

function bill(b) {
    const at = zonedTime(b.lastUpdate, LONDON);
    if (!b.billId || !at) return [];
    const stage = b.currentStage ?? null;
    const status = b.isAct ? 'act' : b.billWithdrawn ? 'withdrawn' : b.isDefeated ? 'defeated' : 'in progress';
    const stageText = stage?.description ? `${stage.description}${stage.house ? ` (${stage.house})` : ''}` : status;
    return [{
        key: `${b.billId}:${stage?.id ?? status}`,
        class: 'legislature.bill',
        at,
        title: `${b.shortTitle}: ${stageText}`,
        about: 'legislature:GB',
        data: {
            legislature: 'GB',
            id: String(b.billId),
            number: null,
            title: b.shortTitle,
            house: b.currentHouse ?? null,
            stage: stage?.description ?? null,
            status,
            session: stage?.sessionId != null ? String(stage.sessionId) : null,
            updated: at,
            url: `https://bills.parliament.uk/bills/${b.billId}`,
        },
        quality: { clock: clockOf(b.lastUpdate) },
    }];
}

function commons(d) {
    const at = zonedTime(d.Date, LONDON);
    if (!d.DivisionId || !at) return [];
    const ayes = d.AyeCount, noes = d.NoCount;
    return [{
        key: `commons:${d.DivisionId}`,
        class: 'legislature.division',
        at,
        title: `Commons division ${d.Number}: ${d.Title} (ayes ${ayes}, noes ${noes})`,
        about: 'legislature:GB:commons',
        data: {
            legislature: 'GB', house: 'Commons', id: String(d.DivisionId), number: d.Number ?? null, title: d.Title,
            ayes, noes, abstentions: null, result: outcome(ayes, noes), governmentWin: null,
            url: `https://votes.parliament.uk/votes/commons/division/${d.DivisionId}`,
        },
        quality: { clock: clockOf(d.Date) },
    }];
}

function lords(d) {
    // The Lords API writes a division's day at midnight: the day is all it says.
    const at = /^\d{4}-\d{2}-\d{2}/.exec(d.date ?? '')?.[0];
    if (!d.divisionId || !at) return [];
    const ayes = d.authoritativeContentCount, noes = d.authoritativeNotContentCount;
    const notes = clip(plain(d.amendmentMotionNotes ?? ''), 300);
    return [{
        key: `lords:${d.divisionId}`,
        class: 'legislature.division',
        at,
        title: `Lords division ${d.number}: ${d.title} (contents ${ayes}, not contents ${noes})`,
        about: 'legislature:GB:lords',
        data: {
            legislature: 'GB', house: 'Lords', id: String(d.divisionId), number: d.number ?? null, title: notes ? `${d.title}: ${notes}` : d.title,
            ayes, noes, abstentions: null, result: outcome(ayes, noes), governmentWin: typeof d.isGovernmentWin === 'boolean' ? d.isGovernmentWin : null,
            url: `https://votes.parliament.uk/votes/lords/division/${d.divisionId}`,
        },
        quality: { clock: clockOf(at) },
    }];
}
