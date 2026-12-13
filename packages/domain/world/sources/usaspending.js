import { clip, json } from './text.js';

const API = 'https://api.usaspending.gov/api/v2/search/spending_by_award/';
/** Contracts: definitive contracts, purchase orders, delivery orders, BPA calls (USAspending's group A–D). */
const CONTRACTS = ['A', 'B', 'C', 'D'];
const FIELDS = ['Award ID', 'Recipient Name', 'Recipient UEI', 'Award Amount', 'Total Outlays', 'Description', 'Start Date', 'End Date',
    'Awarding Agency', 'Awarding Sub Agency', 'Contract Award Type', 'NAICS', 'PSC', 'Last Modified Date', 'Base Obligation Date', 'generated_internal_id'];
const LIMIT = 100;
/*
 * Every request says `socket`: the Worker's fetch() never completes a TLS handshake with api.usaspending.gov (HTTP
 * 525 after 30 s, or the read's timeout, on every read from 2026-11-20), and a TLS socket of the Worker reads it in
 * under a second (docs/sources.md § the socket path).
 */
/**
 * Assistance: USAspending takes one group of award types in a search, so a read asks once for each group. Grants (02-05),
 * direct payments (06, 10), loans (07, 08) and the rest (09, 11, -1: contingent and indirect financial assistance). A
 * loan has no award amount, only a loan value and a subsidy cost, and no period of performance, only an issue date.
 */
const GROUPS = [
    { name: 'grants', codes: ['02', '03', '04', '05'] },
    { name: 'direct payments', codes: ['06', '10'] },
    { name: 'loans', codes: ['07', '08'] },
    { name: 'other assistance', codes: ['09', '11', '-1'] },
];
const ASSISTANCE_FIELDS = ['Award ID', 'Recipient Name', 'Recipient UEI', 'Description', 'Awarding Agency', 'Awarding Sub Agency', 'Funding Agency',
    'Assistance Listings', 'primary_assistance_listing', 'Last Modified Date', 'Base Obligation Date', 'generated_internal_id', 'Place of Performance State Code'];
const fieldsOf = group => [...ASSISTANCE_FIELDS, ...(group === 'loans' ? ['Loan Value', 'Subsidy Cost', 'Issued Date', 'Award Type'] : ['Award Amount', 'Total Outlays', 'Start Date', 'End Date', 'Award Type'])];
const listingOf = v => (v && v.cfda_number ? { code: String(v.cfda_number), description: v.cfda_program_title ?? null } : null);
const number = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const timePeriod = since => {
    const from = new Date(Date.parse(since) - 2 * 86400000);
    const to = new Date(Date.parse(since) + 365 * 86400000);
    return [{ start_date: from.toISOString().slice(0, 10), end_date: to.toISOString().slice(0, 10), date_type: 'last_modified_date' }];
};

function assistanceRequests({ agency, subAgency, recipient, minAmount, programs }, since) {
    return GROUPS.map(({ codes, name }) => {
        const filters = { award_type_codes: codes, program_numbers: programs };
        if (agency) filters.agencies = [subAgency ? { type: 'awarding', tier: 'subtier', name: subAgency, toptier_name: agency } : { type: 'awarding', tier: 'toptier', name: agency }];
        if (recipient) filters.recipient_search_text = [recipient];
        if (minAmount !== undefined && minAmount !== null) filters.award_amounts = [{ lower_bound: minAmount }];
        if (since) filters.time_period = timePeriod(since);
        const body = { filters, fields: fieldsOf(name), sort: 'Last Modified Date', order: 'desc', limit: LIMIT, page: 1 };
        return { url: API, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), socket: true };
    });
}

/** USAspending's `YYYY-MM-DD HH:MM:SS` (UTC) as an ISO time. */
const timeOf = text => (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text ?? '') ? `${text.replace(' ', 'T')}Z` : null);
const dateOf = text => (/^\d{4}-\d{2}-\d{2}$/.test(text ?? '') ? text : null);
const codeOf = v => (v && typeof v === 'object' && v.code ? { code: String(v.code), description: v.description ?? null } : null);
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * USAspending's award search (keyless; docs/sources.md § usaspending): the contracts of one awarding `agency`
 * (USAspending's toptier name, `Department of Defense`) or one of its sub-agencies (`subAgency`, `Department of the
 * Navy`), newest modified first, 100 a read; `minAmount` keeps awards at or above it (the Department's own
 * announcements start at $7.5 million), `naics` and `recipient` narrow further. With `since` the awards modified from
 * two days before it.
 *
 * Key `<generated_internal_id>:<last modified>:<award amount>`: a modification that changes the award is a new record
 * beside the one it changes. `at` is the award's last modification. DoD's contract data reaches USAspending (FPDS) 90
 * days after the action: a DoD record is late by design, and the Department's daily announcements
 * (`defense-contracts`) are the early path.
 */
export default {
    id: 'usaspending',
    describe: 'USAspending award search: an agency\'s contracts, or the assistance awards (grants, cooperative agreements, loans) of assistance listings, newest modified first, keyless',
    classes: ['usaspending.contract', 'usaspending.assistance'],
    terms: 'usaspending',
    needs: [],
    optional: [],
    minEvery: '1h',
    // The API states no limit (its documentation and answers name none, read 2026-11-04). An assistance read asks four times.
    rate: { by: 'usaspending', limits: [{ per: '1m', max: 30 }] },
    params: { agency: 'string?', subAgency: 'string?', naics: 'string[]?', recipient: 'string?', minAmount: 'number?', programs: 'string[]?' },
    requests({ agency, subAgency, naics, recipient, minAmount, programs }, { since } = {}) {
        if (programs?.length) return assistanceRequests({ agency, subAgency, recipient, minAmount, programs }, since);
        if (!agency) throw new Error('usaspending: agency (contracts) or programs (assistance listings such as "11.037") is required');
        const filters = {
            award_type_codes: CONTRACTS,
            agencies: [subAgency ? { type: 'awarding', tier: 'subtier', name: subAgency, toptier_name: agency } : { type: 'awarding', tier: 'toptier', name: agency }],
        };
        if (naics?.length) filters.naics_codes = { require: naics };
        if (recipient) filters.recipient_search_text = [recipient];
        if (minAmount !== undefined && minAmount !== null) filters.award_amounts = [{ lower_bound: minAmount }];
        if (since) filters.time_period = timePeriod(since);
        const body = { filters, fields: FIELDS, sort: 'Last Modified Date', order: 'desc', limit: LIMIT, page: 1 };
        return [{ url: API, method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body), socket: true }];
    },
    parse(params, responses) {
        const records = [];
        let more = 0;
        for (const response of responses) {
            const body = json(response);
            if (!Array.isArray(body?.results)) throw new Error(`usaspending: ${body?.detail ?? 'not an award search answer'}`);
            if (params.programs?.length) {
                assistance(body, records);
                if (body.page_metadata?.hasNext) more++;
                continue;
            }
            for (const r of body.results) {
                const modified = timeOf(r['Last Modified Date']);
                const id = r.generated_internal_id;
                if (!modified || !id || typeof r['Award Amount'] !== 'number') continue;
                const uei = r['Recipient UEI'] || null;
                records.push({
                    key: `${id}:${r['Last Modified Date']}:${r['Award Amount']}`,
                    class: 'usaspending.contract',
                    at: modified,
                    title: clip(`${r['Awarding Sub Agency'] ?? r['Awarding Agency']}: ${r['Recipient Name']}, ${r['Contract Award Type'] ?? 'contract'} ${r['Award ID']}, $${r['Award Amount'].toLocaleString('en-US')}`, 300),
                    about: uei ? `uei:${uei}` : `agency:${slug(r['Awarding Agency'] ?? params.agency)}`,
                    data: {
                        award: String(r['Award ID']),
                        internalId: id,
                        recipient: r['Recipient Name'] ?? null,
                        uei,
                        amount: r['Award Amount'],
                        outlays: typeof r['Total Outlays'] === 'number' ? r['Total Outlays'] : null,
                        currency: 'USD',
                        description: clip(r.Description, 500),
                        start: dateOf(r['Start Date']),
                        end: dateOf(r['End Date']),
                        baseObligation: dateOf(r['Base Obligation Date']),
                        agency: r['Awarding Agency'] ?? null,
                        subAgency: r['Awarding Sub Agency'] ?? null,
                        type: r['Contract Award Type'] ?? null,
                        naics: codeOf(r.NAICS),
                        psc: codeOf(r.PSC),
                        modified,
                        url: `https://www.usaspending.gov/award/${id}`,
                    },
                    quality: { clock: { sd: 500 } },
                });
            }
        }
        return more ? { records, gap: { state: 'not_observed', reason: `${more} award group${more > 1 ? 's' : ''} held more than ${LIMIT} awards and only the newest ${LIMIT} of each were read` } } : records;
    },
};

/**
 * Assistance awards. `amount` is the money the award commits: the obligation to date (`Award Amount`) or, for a loan,
 * its loan value (`amountKind: "loan"`); a loan's subsidy cost, the government's expected cost of it, is kept apart.
 */
function assistance(body, records) {
    for (const r of body.results) {
        const modified = timeOf(r['Last Modified Date']);
        const id = r.generated_internal_id;
        const loan = number(r['Loan Value']);
        const amount = loan ?? number(r['Award Amount']);
        if (!modified || !id || amount === null) continue;
        const listing = listingOf(r.primary_assistance_listing);
        const uei = r['Recipient UEI'] || null;
        const type = r['Award Type'] ?? (loan !== null ? 'LOAN' : null);
        records.push({
            key: `${id}:${r['Last Modified Date']}:${amount}`,
            class: 'usaspending.assistance',
            at: modified,
            title: clip(`${r['Awarding Sub Agency'] ?? r['Awarding Agency']}: ${r['Recipient Name']}, ${(type ?? 'assistance').toLowerCase()} ${r['Award ID']}${listing ? ` (${listing.code} ${listing.description})` : ''}, ${loan !== null ? 'loan ' : ''}$${amount.toLocaleString('en-US')}`, 300),
            about: uei ? `uei:${uei}` : `agency:${slug(r['Awarding Agency'] ?? 'unknown')}`,
            data: {
                award: String(r['Award ID']),
                internalId: id,
                recipient: r['Recipient Name'] ?? null,
                uei,
                amount,
                amountKind: loan !== null ? 'loan' : 'obligated',
                subsidyCost: number(r['Subsidy Cost']),
                outlays: number(r['Total Outlays']),
                currency: 'USD',
                description: clip(r.Description, 500),
                start: dateOf(r['Start Date'] ?? r['Issued Date']),
                end: dateOf(r['End Date']),
                baseObligation: dateOf(r['Base Obligation Date']),
                agency: r['Awarding Agency'] ?? null,
                subAgency: r['Awarding Sub Agency'] ?? null,
                fundingAgency: r['Funding Agency'] ?? null,
                type,
                program: listing,
                programs: (r['Assistance Listings'] ?? []).map(listingOf).filter(Boolean),
                state: r['Place of Performance State Code'] ?? null,
                modified,
                url: `https://www.usaspending.gov/award/${id}`,
            },
            quality: { clock: { sd: 500 } },
        });
    }
}
