import { clip, clocked, daysBefore, json } from './text.js';

const API = 'https://webapi.legistar.com/v1';
const CLIENT = /^[a-z][a-z0-9-]{1,40}$/;
const DIVISION = /^ocd-division\/country:[a-z]{2}(\/[a-z_]+:[a-z0-9_~.-]+)+$/;
const dayOf = t => (/^\d{4}-\d{2}-\d{2}T/.test(t ?? '') ? t.slice(0, 10) : null);

/**
 * A city's council decisions from Legistar's public Web API (docs/sources.md § legistar), Granicus's service that many
 * US cities publish their legislation through; keyless for the clients that do not ask for a token (New York and
 * Philadelphia do). One client a source: the matters (ordinances, resolutions …) whose passed date is from 7 days
 * before `since` (a first read: the newest 200 with one), as `local.matter` records. Each city names its matter types
 * and statuses in its own words, so the script names them (`types`, `passed`, `failed`: the client's own values,
 * compared exactly): a matter of another type is no record, and its outcome is `passed`, `failed`, or null for a
 * status that is neither (filed, referred). `division` is the city's Open Civic Data id, `city` its name, `council` the body's.
 */
export default {
    id: 'legistar',
    describe: 'Legistar Web API (Granicus): a US city\'s ordinances and resolutions passed or failed, keyless for most clients',
    classes: ['local.matter'],
    terms: 'legistar',
    needs: [],
    optional: [],
    minEvery: '1h',
    start: '7d',
    params: { client: 'string', division: 'string', city: 'string', council: 'string', types: 'string[]', passed: 'string[]', failed: 'string[]?' },
    requests({ client, division }, { since } = {}) {
        if (!CLIENT.test(client ?? '')) throw new Error(`legistar: client is a Legistar client name (seattle), not ${JSON.stringify(client)}`);
        if (!DIVISION.test(division ?? '')) throw new Error(`legistar: division is an Open Civic Data id (ocd-division/country:us/state:wa/place:seattle), not ${JSON.stringify(division)}`);
        const from = daysBefore(since, 7);
        const q = new URLSearchParams({
            $filter: from ? `MatterPassedDate ge datetime'${from}'` : 'MatterPassedDate ne null',
            $orderby: 'MatterPassedDate desc',
            $top: from ? '1000' : '200',
        });
        return [{ url: `${API}/${client}/matters?${q}`, headers: { accept: 'application/json' } }];
    },
    parse({ client, division, city, council, types, passed, failed = [] }, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body)) throw new Error(`legistar: ${body?.ExceptionMessage ?? body?.Message ?? 'the answer is not a list of matters'}`);
            for (const m of body) {
                const day = dayOf(m?.MatterPassedDate);
                if (!Number.isInteger(m?.MatterId) || !day || !types.includes(m.MatterTypeName)) continue;
                const status = m.MatterStatusName ?? null;
                const outcome = passed.includes(status) ? 'passed' : failed.includes(status) ? 'failed' : null;
                const file = String(m.MatterFile ?? m.MatterId).trim();
                records.push({
                    key: `${client}:${m.MatterId}:${day}:${status ?? '-'}`,
                    class: 'local.matter',
                    at: day,
                    title: clip(`${council}: ${file} (${m.MatterTypeName}) ${status ?? 'no status'}, ${day}`, 300),
                    about: `ocd-division:${division.slice('ocd-division/'.length)}`,
                    data: {
                        client, division, city, council, matter: m.MatterId, file, type: m.MatterTypeName, status, outcome,
                        body: m.MatterBodyName ?? null, passed: day, enacted: dayOf(m.MatterEnactmentDate), enactment: m.MatterEnactmentNumber ?? null,
                        matterTitle: m.MatterTitle ? clip(String(m.MatterTitle).replace(/\s+/g, ' ').trim(), 1000) : null,
                        url: `https://${client}.legistar.com/LegislationDetail.aspx?ID=${m.MatterId}${m.MatterGuid ? `&GUID=${m.MatterGuid}` : ''}`,
                    },
                });
            }
        }
        return clocked(records);
    },
};
