/**
 * FRED's terms (docs/records.md § 5; adapter `fred`; docs/providers/fred.md). An app that shows FRED data must show the
 * notice below and link to the terms. Series owned by third parties (S&P, ICE BofA, Moody's …) may be copyrighted;
 * FRED cannot grant their use beyond personal use. Checked 2026-10-12; the notice and the third-party rule read again 2026-11-07.
 */
const url = 'https://fred.stlouisfed.org/docs/api/terms_of_use.html';
const notice = 'This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.';

export default {
    fred: {
        holder: 'Federal Reserve Bank of St. Louis',
        notice,
        attribution: `Source: FRED, Federal Reserve Bank of St. Louis. ${notice}`,
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: "some series are owned by third parties (their copyright note in the series metadata); their owners' terms apply, and those series take the term fred-third-party",
        url,
    },
    // A series with a third party's copyright note: held to "no" until its owner's terms are recorded.
    'fred-third-party': {
        holder: "the series' copyright owner (through FRED, Federal Reserve Bank of St. Louis)",
        notice,
        attribution: `Source: FRED, Federal Reserve Bank of St. Louis, and the series' owner. ${notice}`,
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: "the owner's permission is needed beyond personal use; FRED cannot grant it",
        url,
    },
};
