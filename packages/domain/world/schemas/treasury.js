/**
 * US Treasury records (docs/records.md § 2): auctions (Fiscal Data `auctions_query`), Debt to the Penny and the daily
 * par yield curve. Auction records keep Fiscal Data's own field names and leave a field out when Fiscal Data has no
 * value for it ("null"), as docs/sources.md § treasury-auctions says: an optional field here may be absent.
 */
const text = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const day = (describe) => ({ type: 'date?', u: 'exact', semantic: 'time', describe });
const dollars = (describe) => ({ type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe });
const percent = (describe) => ({ type: 'number?', unit: '%', semantic: 'rate', u: 'published', describe });

const announced = {
    cusip: { type: 'string', u: 'exact', semantic: 'id', describe: 'the CUSIP of the security' },
    security_type: { type: 'string', u: 'exact', semantic: 'code', describe: 'Bill, Note, Bond, TIPS, FRN, CMB' },
    security_term: { type: 'string', u: 'exact', semantic: 'text', describe: 'the term as Treasury writes it (6-Week, 3-Year …)' },
    auction_date: { type: 'date', u: 'exact', semantic: 'time' },
    issue_date: day('the settlement date'),
    maturity_date: day('the maturity date'),
    announcemt_date: { type: 'date', u: 'exact', semantic: 'time', describe: 'the announcement date' },
    offering_amt: dollars('the offering amount, in dollars'),
    reopening: text('Yes or No: a reopening of an issued security'),
    auction_format: text('Single-Price …'),
    closing_time_comp: text('the closing time of competitive bids, Eastern time as Treasury writes it (01:00 PM)'),
    closing_time_noncomp: text('the closing time of noncompetitive bids'),
    cash_management_bill_cmb: text('Yes or No: a cash management bill'),
    floating_rate: text('Yes or No: a floating rate note'),
    inflation_index_security: text('Yes or No: an inflation-indexed security (TIPS)'),
    int_rate: percent('the coupon rate; bills have none'),
    pdf_filenm_announcemt: text('the file name of the announcement PDF'),
};

const result = {
    ...announced,
    high_yield: percent('notes and bonds: the high yield'),
    high_discnt_rate: percent('bills: the high discount rate'),
    high_investment_rate: percent('bills: the high investment rate (bond-equivalent)'),
    high_price: { type: 'number?', unit: 'price', semantic: 'price', u: 'published', describe: 'the price at the high yield or rate, per 100 of par' },
    bid_to_cover_ratio: { type: 'number?', unit: '1', semantic: 'ratio', u: 'published', describe: 'tendered over accepted' },
    total_tendered: dollars('total bids tendered'),
    total_accepted: { type: 'number', unit: 'money', semantic: 'money', u: 'exact', describe: 'total accepted: the result is published once this is' },
    comp_accepted: dollars('competitive bids accepted'),
    primary_dealer_accepted: dollars('accepted from primary dealers'),
    direct_bidder_accepted: dollars('accepted from direct bidders'),
    indirect_bidder_accepted: dollars('accepted from indirect bidders (foreign and international monetary authorities through the New York Fed, and others)'),
    soma_accepted: dollars("accepted for the Federal Reserve's System Open Market Account"),
    pdf_filenm_comp_results: text('the file name of the competitive results PDF'),
};

export default {
    'treasury.auction.announced': {
        describe: 'A Treasury marketable securities auction as announced',
        subject: 'security (`cusip:<CUSIP>`)',
        at: 'the announcement date',
        key: '<CUSIP>:<auction date>:announced',
        currency: 'USD',
        fields: announced,
        quality: { assertion: 'reported' },
    },
    'treasury.auction.result': {
        describe: 'A held Treasury auction and its result: the announcement fields and what the auction gave',
        subject: 'security (`cusip:<CUSIP>`)',
        at: 'the auction date',
        key: '<CUSIP>:<auction date>:result',
        currency: 'USD',
        fields: result,
        quality: { assertion: 'reported' },
    },
    'treasury.debt': {
        describe: 'Total public debt outstanding at the end of one day, and its two parts (Debt to the Penny)',
        subject: 'treasury:debt',
        at: 'the record date',
        key: 'the record date',
        currency: 'USD',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time', describe: 'record_date' },
            total: { type: 'number', unit: 'money', semantic: 'money', u: 'exact', describe: 'tot_pub_debt_out_amt, to the cent' },
            heldByPublic: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'debt_held_public_amt' },
            intragovernmental: { type: 'number?', unit: 'money', semantic: 'money', u: 'exact', describe: 'intragov_hold_amt' },
        },
    },
    'treasury.yield-curve': {
        describe: 'The daily Treasury par yield curve: the yield at each tenor',
        subject: 'treasury:par-yield-curve',
        at: 'the business day',
        key: 'the date',
        fields: {
            date: { type: 'date', u: 'exact', semantic: 'time' },
            curve: { type: 'object', unit: '%', semantic: 'rate', u: 'published', describe: '{ <tenor>: percent a year } for 1M, 1.5M, 2M, 3M, 4M, 6M, 1Y, 2Y, 3Y, 5Y, 7Y, 10Y, 20Y, 30Y; a tenor with no value is left out' },
        },
    },
};
