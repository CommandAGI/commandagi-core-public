/**
 * The terms of a page that the `perceive` source reads (docs/sources.md § perceive). A script names the page's own
 * entry (`terms` param) when its terms were read; else its records are under `page-unread`, which passes nothing on.
 */
export default {
    'page-unread': {
        holder: 'the page\'s publisher',
        attribution: 'Source: the page that was read (each record names it)',
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: null,
        url: null,
        source: 'not read: a page whose terms a script did not name',
    },
    'page-us-government': {
        holder: 'the United States federal government (the agency whose page was read)',
        attribution: 'Source: the agency\'s page (each record names it)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: 'a page may quote or link others\' works (a filing, a photograph): those keep their own terms',
        url: 'https://www.usa.gov/government-copyright',
        source: 'a work of the US federal government has no US copyright (17 U.S.C. § 105); for a federal agency\'s own page only, not a state\'s or a contractor\'s',
    },
};
