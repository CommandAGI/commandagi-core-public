/**
 * The terms of the retail promotion sources (docs/records.md § 5, docs/providers/retailers.md): Flipp, which publishes
 * most weekly ads, and each retailer's own site. Read 2026-10-12, each clause quoted as written. Every one keeps its
 * content to personal, non-commercial use, so each is `redistribute: "no"` and every promotions script is private.
 * `automated` says what the terms say about an automated read: `forbidden` (a source that reads it is written and
 * commented out in its <name>.script.tsx, owner's rule), or `not stated`.
 */
const retail = (holder, url, automated, clause, extra = {}) => ({
    holder,
    attribution: `Source: ${holder}`,
    redistribute: 'no',
    commercial: 'no',
    automated,
    url,
    source: `read 2026-10-12: ${clause}`,
    ...extra,
});

export default {
    flipp: retail('Flipp Corporation (Wishabi)', 'https://corp.flipp.com/terms-of-use/', 'forbidden',
        '§ 2.2 Usage Rules: you may not "Incorporate, merge, combine or otherwise include the Application Content in any database, compilation or other storage means", "Use the Licensed Application in any commercial product or services" or "Download, copy, capture, scrape or otherwise obtain the Application Content not otherwise expressly permitted"; § 2.1: "personal and non-commercial use" (Last Updated June 13, 2023)',
        {
            thirdParty: "the ads are the retailers'; each retailer's own terms apply to its content (retail-<retailer>)",
            reads: 'held',
            hold: 'the letter to Flipp (consent-requests/flipp.md, sent 2026-10-15) says "Until you answer, we do not read Flipp by automated means."',
        }),
    'retail-walmart': retail('Walmart Inc.', 'https://www.walmart.com/help/article/walmart-com-terms-of-use/3b75080af40340d6bbd596f116fae5a0', 'forbidden',
        '§ 2: you may not "Use any robot, spider, site search/retrieval application or other manual or automatic device to retrieve, index, "scrape," "data mine" or otherwise gather any Materials … without Walmart\'s express prior written consent"; § 11: "Any collection and use of any product listings, descriptions, or prices … is strictly prohibited" (Last Updated September 9, 2026)'),
    'retail-target': retail('Target Brands, Inc.', 'https://www.target.com/c/terms-conditions/-/N-4sr7l', 'forbidden',
        'Unlawful or Prohibited Uses: you may not "Make any use of data extraction, scraping, mining or other data gathering tools, or create a database by systematically downloading or storing Site content", nor "Make any commercial use of the Site or its Content, including making any collection or use of any product listings, descriptions, prices or images" (LAST UPDATED September 10, 2026)'),
    'retail-costco': retail('Costco Wholesale Corporation', 'https://www.costco.com/f/-/terms-and-conditions-of-use', 'forbidden',
        '§ 9 Your Conduct: you may not "Use any data mining, robots, agents or similar data gathering or extraction methods designed to scrape or extract data from our Services" (Last Updated October 7, 2026)'),
    'retail-kroger': retail('The Kroger Co.', 'https://www.kroger.com/i/terms/website-and-app', 'forbidden',
        '§ 5.3: you may not "Use any automated means, including bots, crawlers, scrapers, or data-mining tools, to access, collect, extract, or monitor information from the Kroger Sites"; § 5.2: "personal, non-commercial use" (Last Updated September 9, 2026; read from the Wayback copy of 2026-09-24, the live site timed out). The developer API (developer.kroger.com/terms § 5e) forbids building databases of its content and § 4a comparative analysis'),
    'retail-albertsons': retail('Albertsons Companies, Inc. (Safeway, Albertsons and their banners)', 'https://www.safeway.com/terms-of-use.html', 'forbidden',
        'Policies and Enforcement: "You agree not to use or launch any automated system, including without limitation, "robots," "spiders," "crawlers," or "offline readers …," that accesses the Site", search engines\' public indices excepted (Last updated March 12, 2015; albertsons.com has the same text)'),
    'retail-whole-foods': retail('Whole Foods Market (an Amazon service)', 'https://www.wholefoodsmarket.com/legal/conditions-of-use', 'forbidden',
        'the Conditions of Use incorporate Amazon\'s (amazon.com/conditions-of-use, License and Access): "This license does not include … any collection and use of any product listings, descriptions, or prices; … or any use of data mining, robots, or similar data gathering and extraction tools" (Last Updated January 1, 2026; Amazon\'s August 14, 2026)'),
    'retail-trader-joes': retail("Trader Joe's Company", 'https://www.traderjoes.com/home/terms-of-use', 'not stated',
        'no clause on robots or automated reading; "The Material Included On Trader Joe\'s Online Communities Can Be Used For Personal, Informational And Shopping Purposes Only … you will not distribute, publish, transmit, modify, display or create copied works from or exploit the contents" (undated; read from the Wayback copy of 2026-07-15, the live page answers 403)'),
    'retail-walgreens': retail('Walgreen Co.', 'https://www.walgreens.com/topic/help/generalhelp/termsofuse.jsp', 'forbidden',
        'IV. Your Actions (viii): you may not "deploy or utilize any automated method of collecting content from our site, such as robots, crawlers, and scraping mechanisms" (last updated May 21, 2024)'),
    'retail-cvs': retail('CVS Pharmacy, Inc.', 'https://www.cvs.com/retail/help/terms_of_use', 'not stated',
        'no clause on robots or automated reading; § 6: "personal, non-commercial use", and "Copying, … downloading, storing, reproducing … any content … for unauthorized publication or commercial use without the prior written consent of CVS is strictly prohibited" (Last updated September 04, 2026)'),
    'retail-home-depot': retail('Home Depot Product Authority, LLC', 'https://www.homedepot.com/c/Terms_of_Use', 'not stated',
        'no general clause on automated reading; § 2 bars "extracting, scraping, mining … information from this Site in connection with your sale or another party\'s sale of products" (resellers) and "an unreasonable or disproportionately large load"; § 1: "personal, noncommercial use" (undated; read from the Wayback copy of 2026-07-12, the live page answers 403)'),
    'retail-lowes': retail("Lowe's Companies, Inc.", 'https://www.lowes.com/l/about/terms-and-conditions-of-use', 'forbidden',
        'Code of Conduct: you may not "Use any robot, spider, site search/retrieval application or other manual or automatic device or process to retrieve, index, data mine or in any way reproduce or circumvent the navigational structure or presentation of the Site or its contents" (Effective July 15, 2026; read from the Wayback copy of 2026-09-15, the live page answers 403)'),
    'retail-best-buy': retail('Best Buy Co., Inc.', 'https://www.bestbuy.com/site/help-topics/terms-and-conditions/pcmcat204400050067.c', 'forbidden',
        'Security: you may not "use or attempt to use any engine, software, tool, agent, data or other device or mechanism (including without limitation browsers, spiders, robots, avatars or intelligent agents) to navigate or search any Best Buy Property other than the search engine and search agents we provide and generally publicly available browsers"; Proprietary rights: "You may not copy, scrape … any of the Content" (Last Updated September 25, 2026). The developer API (developer.bestbuy.com/legal) forbids analysing Best Buy pricing for a third party and caching beyond 72 hours'),
    'retail-aldi': retail('ALDI Inc. (storefront run by Instacart)', 'https://www.aldi.us/store/aldi/pages/terms-of-use', 'forbidden',
        '§ 8: you may not "use or attempt to use any engine, software, tool, agent or other device or mechanism (including without limitation any type of spider, web crawler or robot) to navigate, search, and/or extract information from the Services" (Effective October 24, 2023)'),
};
