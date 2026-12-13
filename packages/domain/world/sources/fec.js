import { clocked, daysBefore, json, keyedRequest, secret } from './text.js';

const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * OpenFEC filings (docs/sources.md § fec): one committee's or one candidate's, or every new filing when neither is
 * named, newest receipt first. Key: the FEC file number (an amendment has its own). Class `fec.filing.<form>`
 * (`fec.filing.f3p`, `fec.filing.f3x`, `fec.filing.f24` …).
 */
export default {
    id: 'fec',
    describe: 'FEC filings (OpenFEC) by committee or candidate: reports, amendments, 24/48-hour notices; needs an FEC key',
    classes: ['fec.filing.*'],
    terms: 'fec',
    needs: ['fec.API_KEY'],
    optional: [],
    minEvery: '15m',
    rate: { by: 'fec', limits: [{ per: '1h', max: 1000 }] },
    params: { committee: 'string?', candidate: 'string?', forms: 'string[]?' },
    requests({ committee, candidate, forms = [] }, { secrets, since } = {}) {
        const key = secret(secrets, 'fec.API_KEY', 'fec');
        const query = [['api_key', key], ['committee_id', committee], ['candidate_id', candidate]];
        for (const form of forms) query.push(['form_type', form]);
        query.push(['min_receipt_date', since ? daysBefore(since, 7) : null], ['sort', '-receipt_date'], ['per_page', 100]);
        return [keyedRequest('https://api.open.fec.gov/v1/filings/', query, ['api_key'], { accept: 'application/json' })];
    },
    parse(params, responses) {
        const records = [];
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body.results)) throw new Error('fec: no results in the answer');
            for (const f of body.results) {
                if (f.file_number == null || !f.receipt_date) continue;
                const date = String(f.receipt_date).slice(0, 10);
                const who = f.committee_name ?? f.candidate_name ?? f.committee_id;
                records.push({
                    key: `FEC-${f.file_number}`,
                    class: `fec.filing.${slug(f.form_type ?? 'unknown')}`,
                    at: date,
                    title: `${who} ${f.form_type}${f.document_description ? ` ${f.document_description}` : ''}${f.amendment_indicator === 'A' ? ' (amendment)' : ''} received ${date}`,
                    about: `fec:${f.committee_id ?? f.candidate_id}`,
                    data: {
                        fileNumber: f.file_number, form: f.form_type, report: f.report_type_full ?? f.report_type ?? null, description: f.document_description ?? null,
                        committee: f.committee_id ?? null, committeeName: f.committee_name ?? null, candidate: f.candidate_id ?? null, cycle: f.cycle ?? null,
                        amendment: f.amendment_indicator === 'A', amends: f.previous_file_number ?? null, receivedOn: date,
                        coverage: f.coverage_start_date || f.coverage_end_date ? { start: f.coverage_start_date ?? null, end: f.coverage_end_date ?? null } : null,
                        receipts: f.total_receipts ?? null, disbursements: f.total_disbursements ?? null, cashOnHand: f.cash_on_hand_end_period ?? null, debts: f.debts_owed_by_committee ?? null,
                        document: f.pdf_url ?? f.html_url ?? null, fec: f.fec_url ?? null,
                    },
                });
            }
        }
        return clocked(records);
    },
};
