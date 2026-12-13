import { bodyOf, clip, csvRows, fnv32 } from './text.js';

const PAGE = 'https://data.sba.gov/dataset/7a-504-foia';
/** The CSV file of each program that holds the loans of the recent years, by the name SBA gives it (`FOIA_7a_FY2020_Present_asof_260930.csv`). */
const FILES = {
    '7a': /https:\/\/data\.sba\.gov\/sites\/default\/files\/uploaded_resources\/FOIA_7a_FY\d{4}_Present_asof_(\d{6})\.csv/,
    '504': /https:\/\/data\.sba\.gov\/sites\/default\/files\/uploaded_resources\/FOIA_504_FY\d{4}_Present_asof_(\d{6})\.csv/,
};
/** The header is read from the first bytes; the newest loans are the last rows (the files are in approval order), read as a range from the end. */
const HEAD_BYTES = 4096;
const DEFAULT_BYTES = 2_000_000;

const day = text => (/^\d{4}-\d{2}-\d{2}$/.test(text ?? '') ? text : null);
const word = text => (text && text.trim() ? text.trim() : null);
const num = text => {
    if (text == null || text.trim() === '') return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
};
const PROGRAM_NAME = { '7a': '7(a)', '504': '504' };
const link = (html, program) => FILES[program].exec(html)?.[0] ?? null;

/** The row's fields by the file's own column names. */
const rowOf = (header, cells) => Object.fromEntries(header.map((name, i) => [name, cells[i] ?? '']));

/**
 * SBA's 7(a) and 504 loan data (docs/sources.md § sba-loans): the quarterly FOIA files of the open data portal
 * (data.sba.gov/dataset/7a-504-foia), one row for each loan SBA approved, with the lender, the amount, the rate, the
 * term, the industry (NAICS) and the loan's status. The portal is a Drupal site now; its CKAN API (`/api/3/action/…`)
 * answers 404 (read 2026-11-04). The dataset page lists the current files, whose names carry the as-of date
 * (`…_asof_260930.csv`) and change every quarter, so the read starts from the page. The files are 60 to 190 MB: a
 * read takes the header from the first bytes and the newest loans from the last `bytes` of the file (HTTP Range;
 * the server answers 206), and drops the row the range cut. The borrower's street and ZIP are not kept.
 *
 * Class `sba.loan`. Key `<program>:<FNV-1a of the loan's fields that do not change>:<n>`, where `n` counts earlier
 * identical rows of the read (SBA gives no loan number: `LocationID` is the lender's office). A loan whose status changes
 * in a later quarter keeps its key: the read is of its approval.
 */
export default {
    id: 'sba-loans',
    describe: 'SBA 7(a) and 504 loan approvals: the newest rows of the data.sba.gov FOIA file of one program, with lender, amount, rate, term, industry and status; keyless',
    classes: ['sba.loan'],
    terms: 'sba-open-data',
    needs: [],
    optional: [],
    minEvery: '1d',
    // The portal states no limit (its robots.txt and answers name none, read 2026-11-04). A read makes three requests.
    rate: { by: 'sba-open-data', limits: [{ per: '1m', max: 30 }] },
    params: { program: ['7a', '504'], bytes: 'number?' },
    requests() {
        return [{ url: PAGE, headers: { accept: 'text/html' } }];
    },
    more({ program, bytes }, responses) {
        const file = link(bodyOf(responses[0]), program);
        if (!file) throw new Error(`sba-loans: the dataset page lists no current ${PROGRAM_NAME[program]} file`);
        const tail = Math.max(Math.floor(bytes ?? DEFAULT_BYTES), 50_000);
        return [
            { url: file, headers: { range: `bytes=0-${HEAD_BYTES - 1}`, accept: 'text/csv' } },
            { url: file, headers: { range: `bytes=-${tail}`, accept: 'text/csv' } },
        ];
    },
    parse({ program }, responses) {
        const page = bodyOf(responses[0]);
        const file = link(page, program);
        if (!file) throw new Error(`sba-loans: the dataset page lists no current ${PROGRAM_NAME[program]} file`);
        if (responses.length < 3) throw new Error('sba-loans: the file was not read');
        const headText = bodyOf(responses[1]);
        const header = csvRows(headText.slice(0, headText.indexOf('\n')))[0];
        if (!header?.includes('ApprovalDate') || !header.includes('GrossApproval')) throw new Error('sba-loans: the file\'s first row is not the loan header');
        const tailResponse = responses[2];
        let text = bodyOf(tailResponse);
        // A range from the end starts inside a row: drop it. Content-Range `bytes <from>-<to>/<size>`; a whole file starts at 0.
        const from = Number(/^bytes (\d+)-/.exec(tailResponse.headers?.['content-range'] ?? '')?.[1] ?? 0);
        if (from > 0) text = text.slice(text.indexOf('\n') + 1);
        const dataset = `${PAGE}`;
        const seen = new Map();
        const records = [];
        for (const cells of csvRows(text)) {
            if (cells.length !== header.length) continue;
            const r = rowOf(header, cells);
            const approved = day(r.ApprovalDate), amount = num(r.GrossApproval);
            if (!approved || amount === null) continue;
            const lender = program === '7a' ? word(r.BankName) : word(r.CDC_Name);
            const fixed = [program, r.BorrName, r.BorrCity, r.BorrState, lender, r.LocationID, r.GrossApproval, r.ApprovalDate, r.TermInMonths, r.NaicsCode].join('\u001f');
            const id = fnv32(fixed);
            const n = seen.get(id) ?? 0;
            seen.set(id, n + 1);
            const sba = program === '7a' ? num(r.SBAGuaranteedApproval) : null;
            records.push({
                key: `${program}:${id}:${n}`,
                class: 'sba.loan',
                at: approved,
                title: clip(`SBA ${PROGRAM_NAME[program]}: ${r.BorrName}, ${r.BorrCity} ${r.BorrState}, $${amount.toLocaleString('en-US')} (${lender ?? 'lender unknown'}), approved ${approved}`, 300),
                about: `sba-loan:${program}:${id}${n ? `-${n}` : ''}`,
                data: {
                    program,
                    borrower: word(r.BorrName),
                    borrowerCity: word(r.BorrCity),
                    borrowerState: word(r.BorrState),
                    lender,
                    lenderState: word(program === '7a' ? r.BankState : r.CDC_State),
                    thirdPartyLender: program === '504' ? word(r.ThirdPartyLender_Name) : null,
                    amount,
                    currency: 'USD',
                    guaranteed: sba,
                    thirdPartyAmount: program === '504' ? num(r.ThirdPartyDollars) : null,
                    approved,
                    fiscalYear: word(r.ApprovalFY),
                    firstDisbursement: day(r.FirstDisbursementDate),
                    processingMethod: word(r.ProcessingMethod),
                    interestRate: program === '7a' ? num(r.InitialInterestRate) : null,
                    rateType: program === '7a' ? word(r.FixedorVariableInterestInd) : null,
                    termMonths: num(r.TermInMonths),
                    naics: word(r.NaicsCode) ? { code: r.NaicsCode.trim(), description: word(r.NaicsDescription) } : null,
                    franchise: word(r.FranchiseName),
                    projectCounty: word(r.ProjectCounty),
                    projectState: word(r.ProjectState),
                    districtOffice: word(r.SBADistrictOffice),
                    congressionalDistrict: word(r.CongressionalDistrict),
                    businessType: word(r.BusinessType),
                    businessAge: word(r.BusinessAge),
                    status: word(r.LoanStatus),
                    paidInFull: day(r.PaidInFullDate),
                    chargedOff: day(r.ChargeOffDate),
                    chargeOffAmount: num(r.GrossChargeOffAmount),
                    jobs: num(r.JobsSupported),
                    asOf: day(r.AsOfDate),
                    url: dataset,
                    file,
                },
            });
        }
        if (!records.length) throw new Error('sba-loans: the range held no loan row');
        return records;
    },
};
