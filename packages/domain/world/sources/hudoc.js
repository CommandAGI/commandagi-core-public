import { clip, clocked, json } from './text.js';

const SITE = 'https://hudoc.echr.coe.int';
const FIELDS = 'itemid,docname,appno,ecli,kpdate,judgementdate,doctype,importance,conclusion,respondent,documentcollectionid2,languageisocode';
/** The collections a read takes: the Grand Chamber's and the Chambers' judgments (a Committee's follow settled case-law). */
const COLLECTIONS = Object.freeze(['GRANDCHAMBER', 'CHAMBER']);

/**
 * The European Court of Human Rights' judgments from HUDOC (docs/sources.md § hudoc), the query service its search
 * page calls (`/app/query/results`), keyless: the newest 50 English judgments of the Grand Chamber and the Chambers,
 * by the day the court delivered them. One `court.judgment` record per HUDOC item (`001-253891`), with its ECLI, its
 * formation (GRANDCHAMBER or CHAMBER), HUDOC's importance level (1, a key case, to 4), the respondent states (ISO
 * 3166 alpha-3, as HUDOC writes them) and the court's conclusions as HUDOC codes them (one string). The court's terms allow reproduction for
 * information, free of charge, with the source.
 */
export default {
    id: 'hudoc',
    describe: 'HUDOC: the European Court of Human Rights\' newest Grand Chamber and Chamber judgments, keyless',
    classes: ['court.judgment'],
    terms: 'hudoc',
    needs: [],
    optional: [],
    minEvery: '1h',
    params: {},
    requests() {
        const query = `contentsitename:ECHR AND (NOT (doctype=PR OR doctype=HFCOMOLD OR doctype=HECOMOLD)) AND ((languageisocode="ENG")) AND (${COLLECTIONS.map(c => `(documentcollectionid="${c}")`).join(' OR ')})`;
        const q = new URLSearchParams({ query, select: FIELDS, sort: 'kpdate Descending', start: '0', length: '50' });
        return [{ url: `${SITE}/app/query/results?${q}`, headers: { accept: 'application/json' } }];
    },
    parse(_params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results)) throw new Error('hudoc: no results in the answer');
            for (const { columns: c } of body.results) {
                const item = c?.itemid, day = String(c?.kpdate ?? '').slice(0, 10);
                if (!/^\d{3}-\d+$/.test(item ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
                const collections = String(c.documentcollectionid2 ?? '').split(';');
                const formation = COLLECTIONS.find(f => collections.includes(f)) ?? null;
                const countries = String(c.respondent ?? '').split(';').map(s => s.trim()).filter(s => /^[A-Z]{3}$/.test(s));
                const caseName = String(c.docname ?? item).trim();
                records.push({
                    key: `echr:${item}`,
                    class: 'court.judgment',
                    at: day,
                    title: clip(`${c.ecli ?? item}: ${caseName}, delivered ${day}`, 300),
                    about: 'court:echr',
                    data: {
                        court: 'echr', courtName: 'European Court of Human Rights', citation: c.ecli || null, ecli: c.ecli || null, caseName: clip(caseName, 500), delivered: day,
                        formation, importance: /^[1-4]$/.test(String(c.importance ?? '')) ? String(c.importance) : null, countries,
                        applications: String(c.appno ?? '').split(';').map(s => s.trim()).filter(Boolean).slice(0, 20),
                        conclusion: c.conclusion ? clip(String(c.conclusion), 2000) : null,
                        url: `${SITE}/eng?i=${item}`, document: null,
                    },
                });
            }
        }
        return clocked(records);
    },
};
