import { clip, clocked, daysBefore, json, keyedRequest } from './text.js';

const BASE = 'https://api.fda.gov';
/** openFDA writes days as YYYYMMDD. */
const iso = d => (/^\d{8}$/.test(String(d ?? '')) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : null);
const compact = day => day.replaceAll('-', '');
/** A phrase for openFDA's search: quotes are its own syntax, so a name with one is refused. */
function phrase(name, value) {
    if (/["\\]/.test(value)) throw new Error(`openfda: ${name} holds no quote`);
    return `"${value.replace(/\s+/g, '+')}"`;
}
/** An approval worth a record: an original application, or a supplement that adds an indication (class EFFICACY). */
const counts = s => s.submission_status === 'AP' && (s.submission_type === 'ORIG' || s.submission_class_code === 'EFFICACY');

/**
 * openFDA (docs/sources.md § openfda), one `kind` a script:
 * - `approvals`: Drugs@FDA applications with an approval, one sponsor's (`sponsor`, as the FDA writes it) or every
 *   sponsor's; a record per approved original or efficacy supplement;
 * - `enforcement`: the weekly Enforcement Report's recalls of a `category` (drug, device, food), one firm's or all;
 * - `adverse-events`: FAERS reports that name a `drug` (its generic name), counted by the day they were received.
 * Keyless (1 000 requests a day per address); with the api.data.gov key, 120 000 a day.
 */
export default {
    id: 'openfda',
    describe: 'openFDA: drug approvals (Drugs@FDA), recalls (Enforcement Report), FAERS adverse-event report counts; keyless, api.data.gov key optional',
    classes: ['fda.drug.approval', 'fda.enforcement', 'fda.adverse-event.count'],
    terms: 'openfda',
    needs: [],
    optional: ['data-gov.API_KEY'],
    minEvery: '1h',
    start: '1d',
    params: { kind: ['approvals', 'enforcement', 'adverse-events'], category: 'string?', sponsor: 'string?', drug: 'string?' },
    requests({ kind, category = 'drug', sponsor, drug }, { secrets, since } = {}) {
        const key = secrets?.['data-gov.API_KEY'] ?? null;
        const headers = { accept: 'application/json' };
        // Each query is written as openFDA reads it: `+` for a space and `:[a TO b]` for a range, not form-encoded.
        const request = (path, search, rest) => {
            const r = keyedRequest(`${BASE}/${path}`, [['api_key', key], ...rest], ['api_key'], headers);
            const at = q => q.replace('?', `?search=${search}&`).replace(/&$/, '');
            return { ...r, url: at(r.url), ...(r.shownUrl ? { shownUrl: at(r.shownUrl) } : {}) };
        };
        if (kind === 'approvals') {
            const terms = ['submissions.submission_status:"AP"'];
            if (sponsor) terms.push(`sponsor_name:${phrase('sponsor', sponsor)}`);
            if (since) terms.push(`submissions.submission_status_date:[${compact(daysBefore(since, 30))}+TO+29991231]`);
            return [request('drug/drugsfda.json', terms.join('+AND+'), [['limit', 100]])];
        }
        if (kind === 'enforcement') {
            if (!['drug', 'device', 'food'].includes(category)) throw new Error(`openfda: category is drug, device or food, not ${JSON.stringify(category)}`);
            const terms = [];
            if (sponsor) terms.push(`recalling_firm:${phrase('sponsor', sponsor)}`);
            terms.push(`report_date:[${since ? compact(daysBefore(since, 30)) : '20000101'}+TO+29991231]`);
            return [request(`${category}/enforcement.json`, terms.join('+AND+'), [['sort', 'report_date:desc'], ['limit', 100]])];
        }
        if (kind === 'adverse-events') {
            if (!drug) throw new Error('openfda: kind "adverse-events" needs drug');
            const from = since ? compact(daysBefore(since, 400)) : '20040101';
            return [request('drug/event.json', `patient.drug.openfda.generic_name:${phrase('drug', drug)}+AND+receivedate:[${from}+TO+29991231]`, [['count', 'receivedate'], ['limit', 1000]])];
        }
        throw new Error(`openfda: kind is "approvals", "enforcement" or "adverse-events", not ${JSON.stringify(kind)}`);
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            // openFDA answers 404 with NOT_FOUND when nothing matches: that is no records, not a failed read.
            if (response.status === 404 && /"NOT_FOUND"/.test(response.text ?? '')) continue;
            const body = json(response);
            if (body.error) throw new Error(`openfda: ${body.error.code}: ${body.error.message}`);
            if (!Array.isArray(body.results)) throw new Error('openfda: no results in the answer');
            if (params.kind === 'approvals') {
                for (const app of body.results) {
                    const products = app.products ?? [];
                    for (const s of (app.submissions ?? []).filter(counts)) {
                        const approved = iso(s.submission_status_date);
                        if (!approved) continue;
                        const brands = [...new Set(products.map(p => p.brand_name).filter(Boolean))];
                        const generics = app.openfda?.generic_name ?? [];
                        records.push({
                            key: `${app.application_number}:${s.submission_type}-${s.submission_number}`,
                            class: 'fda.drug.approval',
                            at: approved,
                            title: clip(`FDA approved ${app.application_number} ${s.submission_type === 'ORIG' ? 'original' : `supplement ${s.submission_number} (efficacy)`}: ${brands.join(', ') || generics.join(', ') || 'no name'} (${app.sponsor_name})`, 300),
                            about: `fda:${app.application_number}`,
                            data: {
                                application: app.application_number, sponsor: app.sponsor_name, brandNames: brands, genericNames: generics,
                                submissionType: s.submission_type, submissionNumber: String(s.submission_number),
                                submissionClass: s.submission_class_code ? [s.submission_class_code, s.submission_class_code_description].filter(Boolean).join(': ') : null,
                                priority: s.review_priority ?? null, approved,
                                documents: (s.application_docs ?? []).map(d => d.url).filter(Boolean),
                            },
                        });
                    }
                }
            }
            else if (params.kind === 'enforcement') {
                const category = params.category ?? 'drug';
                for (const e of body.results) {
                    const reported = iso(e.report_date);
                    if (!e.recall_number || !reported) continue;
                    records.push({
                        key: e.recall_number,
                        class: 'fda.enforcement',
                        at: reported,
                        title: clip(`${e.classification ?? 'Recall'} ${e.recall_number}: ${e.recalling_firm}: ${e.product_description}`, 300),
                        about: `fda:${category}:enforcement`,
                        data: {
                            recall: e.recall_number, event: e.event_id || null, category, firm: e.recalling_firm,
                            classification: ['Class I', 'Class II', 'Class III', 'Not Yet Classified'].includes(e.classification) ? e.classification : null,
                            status: e.status || null, product: clip(e.product_description, 500) ?? '', reason: clip(e.reason_for_recall, 500),
                            quantity: clip(e.product_quantity, 200), distribution: clip(e.distribution_pattern, 300), voluntary: e.voluntary_mandated || null,
                            initiated: iso(e.recall_initiation_date), reported, country: e.country || null, state: e.state || null,
                        },
                    });
                }
            }
            else {
                const lastUpdated = /^\d{4}-\d{2}-\d{2}$/.test(body.meta?.last_updated ?? '') ? body.meta.last_updated : null;
                const drug = params.drug.toLowerCase();
                for (const c of body.results) {
                    const day = iso(c.time);
                    if (!day || !Number.isInteger(c.count)) continue;
                    records.push({
                        key: `${drug}:${day}:${c.count}`,
                        class: 'fda.adverse-event.count',
                        at: day,
                        title: `FAERS ${drug} ${day}: ${c.count} reports received`,
                        about: `fda:drug:event:${drug}`,
                        data: { drug, day, reports: c.count, lastUpdated },
                    });
                }
            }
        }
        return clocked(records);
    },
};
