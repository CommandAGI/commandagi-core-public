/**
 * THE PLACES NO SHIPMENT GOES (docs/shipping.md § sanctioned and embargoed places): data, read by
 * `destinationRefusal` in ../shipping.js. A quote, a label and a pickup that start or end at one of these places are
 * refused by default, for every provider and the offline estimate. It is a platform rule: no setting, account or
 * grant turns it off. A change of a list is a change of this file, with the date it was read and its source.
 *
 * This list is not legal advice. It holds only what the layer refuses by itself; the owner's export classification of
 * each item (its ECCN or EAR99, its HS code), the parties' screening (docs/legal/sanctions-screening.md) and any licence
 * still apply to every shipment that is not refused here.
 *
 * `places`: a country (ISO 3166 alpha-2) refused as a whole, or, with `postal`, only where the postal code says the
 * address is in a covered region. Postal codes are read by the country's own grammar (Ukrposhta's five digits: the
 * first two name the oblast); an address in such a country with no postal code that reads is refused, because its
 * region cannot be told.
 */
export default Object.freeze({
    read: '2026-11-04',
    notice: 'CommandAGI refuses shipments to and from places under comprehensive US sanctions or embargoes (OFAC) and the EAR\'s Country Group E:1 and E:2, and to and from Russia and Belarus (EAR § 746.8). This list is not legal advice: your own export classification of the items, the screening of the parties and any licence still apply.',
    sources: Object.freeze({
        'ofac-programs': { name: 'OFAC, Sanctions Programs and Country Information (the list of active programs)', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information', read: '2026-11-04' },
        'ofac-cuba': { name: 'OFAC, Cuba Sanctions (31 CFR part 515)', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information/cuba-sanctions', read: '2026-11-04' },
        'ofac-iran': { name: 'OFAC, Iran Sanctions (31 CFR part 560)', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information/iran-sanctions', read: '2026-11-04' },
        'ofac-north-korea': { name: 'OFAC, North Korea Sanctions (31 CFR part 510)', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information/north-korea-sanctions', read: '2026-11-04' },
        'ofac-ukraine': { name: 'OFAC, Ukraine-/Russia-related Sanctions: Crimea (E.O. 13685) and the so-called DNR and LNR (E.O. 14065)', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information/ukraine-russia-related-sanctions', read: '2026-11-04' },
        'ofac-russia': { name: 'OFAC, Russian Harmful Foreign Activities Sanctions', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information/russian-harmful-foreign-activities-sanctions', read: '2026-11-04' },
        'ofac-belarus': { name: 'OFAC, Belarus Sanctions', url: 'https://ofac.treasury.gov/sanctions-programs-and-country-information/belarus-sanctions', read: '2026-11-04' },
        'ear-country-groups': { name: 'EAR, 15 CFR part 740 supplement no. 1, Country Group E (E:1 terrorist supporting countries, E:2 unilateral embargo), eCFR up to date as of 2026-11-02', url: 'https://www.ecfr.gov/current/title-15/subtitle-B/chapter-VII/subchapter-C/part-740/appendix-Supplement%20No.%201%20to%20Part%20740', read: '2026-11-04' },
        'ear-746.6': { name: 'EAR, 15 CFR 746.6, the temporarily occupied Crimea region of Ukraine and the covered regions of Ukraine (the so-called DNR and LNR), eCFR up to date as of 2026-11-02', url: 'https://www.ecfr.gov/current/title-15/subtitle-B/chapter-VII/subchapter-C/part-746/section-746.6', read: '2026-11-04' },
        'ear-746.8': { name: 'EAR, 15 CFR 746.8, sanctions against Russia and Belarus, eCFR up to date as of 2026-11-02', url: 'https://www.ecfr.gov/current/title-15/subtitle-B/chapter-VII/subchapter-C/part-746/section-746.8', read: '2026-11-04' },
        'ear-syria-2025': { name: 'BIS, Relaxing Export Controls for Syria, 90 FR 42315 (2025-09-02)', url: 'https://www.federalregister.gov/documents/2025/09/02/2025-16724/relaxing-export-controls-for-syria', read: '2026-11-04' },
        'ukrposhta-index': { name: 'Postal codes in Ukraine (Ukrposhta\'s index: the first two digits name the region)', url: 'https://en.wikipedia.org/wiki/Postal_codes_in_Ukraine', read: '2026-11-04' },
    }),
    places: Object.freeze([
        { country: 'CU', name: 'Cuba', lists: ['OFAC comprehensive embargo', 'EAR Country Group E:2'], sources: ['ofac-cuba', 'ear-country-groups'] },
        { country: 'IR', name: 'Iran', lists: ['OFAC comprehensive sanctions', 'EAR Country Group E:1'], sources: ['ofac-iran', 'ear-country-groups'] },
        { country: 'KP', name: 'North Korea', lists: ['OFAC comprehensive sanctions', 'EAR Country Group E:1'], sources: ['ofac-north-korea', 'ear-country-groups'] },
        // OFAC removed the Syrian Sanctions Regulations (2025-08-26; Syria is no longer among its active programs) and the
        // State Department rescinded Syria's designation as a state sponsor of terrorism (2026-08-24). The EAR, read
        // 2026-11-02, still lists Syria in Country Group E:1, and § 746.9 still requires a licence for most items on the
        // Commerce Control List. It is refused until BIS amends the supplement; then this row goes.
        { country: 'SY', name: 'Syria', lists: ['EAR Country Group E:1'], sources: ['ear-country-groups', 'ear-syria-2025', 'ofac-programs'] },
        // Not comprehensively sanctioned by OFAC, but § 746.8 requires a licence for every item on the Commerce Control
        // List and for the EAR99 items named by HTS-6 code in supplements 4 to 6 of part 746 (hundreds of codes in
        // chapters 84, 85 and 90, electrocardiographs and other measuring instruments among them: what CommandAGI's
        // accounts make), mostly with a policy of denial. The layer cannot classify an item, so a quote would say a
        // shipment can go when the law most likely says it cannot. Refused, not flagged.
        { country: 'RU', name: 'Russia', lists: ['EAR § 746.8 (Russia and Belarus)'], sources: ['ear-746.8', 'ofac-russia'] },
        { country: 'BY', name: 'Belarus', lists: ['EAR § 746.8 (Russia and Belarus)'], sources: ['ear-746.8', 'ofac-belarus'] },
        // The covered regions are not the oblasts' borders, and a postal code names an oblast: the whole of Donetsk and
        // Luhansk oblasts is refused, which refuses more than the sanction (never less).
        {
            country: 'UA', name: 'Ukraine', sources: ['ofac-ukraine', 'ear-746.6', 'ukrposhta-index'],
            postal: {
                digits: 5, prefixLength: 2,
                regions: [
                    { name: 'the Crimea region of Ukraine', prefixes: ['95', '96', '97', '98'], lists: ['OFAC comprehensive sanctions (E.O. 13685)', 'EAR § 746.6'] },
                    { name: 'Sevastopol (the Crimea region of Ukraine)', prefixes: ['99'], lists: ['OFAC comprehensive sanctions (E.O. 13685)', 'EAR § 746.6'] },
                    { name: 'Donetsk oblast (the so-called DNR)', prefixes: ['83', '84', '85', '86', '87'], lists: ['OFAC comprehensive sanctions (E.O. 14065)', 'EAR § 746.6'] },
                    { name: 'Luhansk oblast (the so-called LNR)', prefixes: ['91', '92', '93', '94'], lists: ['OFAC comprehensive sanctions (E.O. 14065)', 'EAR § 746.6'] },
                ],
            },
        },
    ]),
});
