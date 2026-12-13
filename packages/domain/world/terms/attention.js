/**
 * The terms of the attention sources (docs/mirrors.md § 5, docs/records.md § 5), one entry per data owner, read on
 * 2026-10-12 unless an entry says it was not read. An entry that was not read in full is held to `redistribute: "no"`.
 * Where a site's terms forbid automated reading, the monitors keep the source written in full and commented out with
 * the clause (owner, 2026-10-12); the entry says so in `automated`.
 */

const unread = (holder, url, note) => ({
    holder,
    attribution: `Source: ${holder}`,
    redistribute: 'no',
    commercial: 'ask',
    url,
    source: `not read in full (2026-10-12)${note ? `; ${note}` : ''}`,
});

export default {
    'meta-ad-library': {
        ...unread('Meta Platforms, Inc. (Ad Library)', 'https://www.facebook.com/ads/library/api/', 'the Ad Library API needs an access token of a developer account whose identity Meta has confirmed'),
        thirdParty: 'the creatives are their advertisers\'',
    },
    'google-ads-transparency': {
        ...unread('Google LLC (Ads Transparency Center)', 'https://adstransparency.google.com/', 'read through the BigQuery public dataset bigquery-public-data.google_ads_transparency_center, which needs a Google Cloud project and its credentials; the Transparency Center pages are under Google\'s Terms of Service'),
        thirdParty: 'the creatives are their advertisers\'',
    },
    'tiktok-commercial-library': {
        ...unread('TikTok (Commercial Content Library)', 'https://developers.tiktok.com/products/commercial-content-api', 'the Commercial Content API needs an approved research application and its client token'),
        thirdParty: 'the creatives are their advertisers\'',
    },
    tranco: {
        holder: 'Tranco (KU Leuven, Stony Brook University, TU Delft)',
        attribution: 'Source: Tranco list (tranco-list.eu), Le Pochat et al., NDSS 2019',
        redistribute: 'attribution',
        commercial: 'ask',
        thirdParty: 'the list combines Cisco Umbrella (free of charge), Majestic (CC BY 3.0), Farsight, the Chrome UX Report (CC BY-SA 4.0) and Cloudflare Radar (CC BY-NC 4.0): the Radar part is non-commercial',
        url: 'https://tranco-list.eu/',
        source: 'read 2026-10-12: the site names its providers and their licenses ("Cloudflare Radar ( available under a CC BY-NC 4.0 license)"); the API allows 1 query a second ("429 : Rate limit exceeded (1 query/second)")',
    },
    'apple-charts': {
        holder: 'Apple Inc. (App Store charts, RSS Feed Generator)',
        attribution: 'Source: Apple App Store charts',
        redistribute: 'no',
        commercial: 'no',
        automated: 'the feed is Apple\'s published machine interface (rss.marketingtools.apple.com, JSON and RSS); Apple\'s site terms, linked from it, say: "You may not use any \\"deep-link\\", \\"page-scrape\\", \\"robot\\", \\"spider\\" or other automatic device … to access, acquire, copy or monitor any portion of the Site". We read the clause as the site\'s pages, not its feed generator: an owner decision to confirm (docs/next.md § mirrors)',
        url: 'https://www.apple.com/legal/internet-services/terms/site.html',
        source: 'read 2026-10-12; the information may be used "only for your personal, non-commercial informational purpose": the monitors stay private',
    },
    'google-trends': {
        holder: 'Google LLC (Google Trends)',
        attribution: 'Source: Google Trends',
        redistribute: 'no',
        commercial: 'ask',
        automated: 'Google\'s Terms of Service (effective 2026-07-30) forbid "using automated means to access content from any of our services in violation of the machine-readable instructions on our web pages (for example, robots.txt files that disallow crawling …)"; trends.google.com/robots.txt disallows /explore? and /trends/explore?, not /trending/rss',
        url: 'https://policies.google.com/terms',
        source: 'read 2026-10-12; the license to show Trends data elsewhere was not read',
    },
    bluesky: {
        holder: 'Bluesky Social, PBC (the public AppView)',
        attribution: 'Source: Bluesky trending topics (bsky.app)',
        // The trends' names and descriptions are Bluesky's own work; its terms grant no right to its IP "unless
        // explicitly provided", and nothing provides one for the trends: they stay private.
        redistribute: 'no',
        commercial: 'ask',
        automated: 'the public AppView (public.api.bsky.app) is Bluesky\'s published API for unauthenticated reads; the Developer Guidelines bind apps that post or federate (no spam, a report path), not a reader of public trends',
        thirdParty: 'each trend names accounts that posted on it: private persons, never kept',
        url: 'https://bsky.social/about/support/tos',
        source: 'read 2026-11-21: the Terms of Service (last updated 14 August 2025) and the Developer Guidelines (docs.bsky.app/docs/developer-guidelines)',
    },
    wikimedia: {
        holder: 'Wikimedia Foundation (Analytics: pageviews)',
        attribution: 'Source: Wikimedia pageviews (CC0)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: 'article titles are Wikipedia\'s (CC BY-SA); the counts are CC0',
        url: 'https://dumps.wikimedia.org/other/pageviews/readme.html',
        source: 'read 2026-10-12: "All Analytics datasets are available under the Creative Commons CC0 dedication"; the API asks for a User-Agent that names a contact',
    },
    duckduckgo: {
        holder: 'Duck Duck Go, Inc.',
        attribution: 'Source: DuckDuckGo',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: 'the results and ads are their sites\' and advertisers\' (DuckDuckGo\'s ads come from Microsoft Advertising)',
        automated: 'html.duckduckgo.com/robots.txt: "User-agent: * Allow: /"; the Terms of Service (updated 2025-01-07) and the Acceptable Use Policy forbid hacking, framing, reselling and disrupting the services, not automated queries',
        url: 'https://duckduckgo.com/terms',
        source: 'read 2026-10-12, with https://duckduckgo.com/acceptable-use ("Sell or resell any portion of the services" is forbidden)',
    },
    'google-search': {
        holder: 'Google LLC (Google Search)',
        attribution: 'Source: Google Search',
        redistribute: 'no',
        commercial: 'no',
        automated: 'forbidden: www.google.com/robots.txt disallows /search for User-agent: *, and the Terms of Service forbid automated access against it',
        url: 'https://policies.google.com/terms',
        source: 'read 2026-10-12 (effective 2026-07-30): "using automated means to access content from any of our services in violation of the machine-readable instructions on our web pages (for example, robots.txt files that disallow crawling, training, or other activities)"',
    
        reads: 'held',
        hold: 'the letter to Google (consent-requests/google.md, drafted 2026-10-12) holds Google result pages back: "Until you answer, we do not."',
    },
    bing: {
        holder: 'Microsoft Corporation (Bing)',
        attribution: 'Source: Bing',
        redistribute: 'no',
        commercial: 'no',
        automated: 'forbidden: www.bing.com/robots.txt disallows /search for User-agent: *, and the Services Agreement forbids impermissible scraping',
        url: 'https://www.microsoft.com/en-us/servicesagreement',
        source: 'read 2026-10-12: "Don\'t circumvent any restrictions on access to, usage, or availability of the Services (e.g., attempting to “jailbreak” an AI system or impermissible scraping)"; Microsoft shut the Bing Search APIs down in 2025',
    
        reads: 'held',
        hold: 'the letter to Microsoft (consent-requests/bing.md, drafted 2026-10-12) holds Bing result pages back: "Until you answer, we do not load Bing result pages by automated means."',
    },
    'brave-search': {
        ...unread('Brave Software, Inc. (Brave Search API)', 'https://api-dashboard.search.brave.com/terms-of-service', 'read through the platform\'s Search plan key (docs/providers/brave.md); whether results may be stored is the plan\'s to say'),
        commercial: 'no',
    },
    'google-maps': {
        holder: 'Google LLC (Google Maps Platform: Street View Static API)',
        attribution: 'Google',
        redistribute: 'no',
        commercial: 'no',
        automated: 'forbidden: § 3.2.3(a) No Scraping',
        url: 'https://cloud.google.com/maps-platform/terms',
        source: 'read 2026-10-12, § 3.2.3(a): "Customer will not export, extract, or otherwise scrape Google Maps Content for use outside the Services. For example, Customer will not: (i) pre-fetch, index, store, reshare, or rehost Google Maps Content outside the services; (ii) bulk download Google Maps tiles, Street View images …"',
    },
    'front-tagesschau': unread('ARD-aktuell / Norddeutscher Rundfunk (tagesschau.de)', 'https://www.tagesschau.de/impressum', 'robots.txt (User-agent: *) disallows /ardimport/, players and search, not the front page; no terms of use were found linked from the front page'),
    'front-yle': unread('Yleisradio Oy (yle.fi)', 'https://yle.fi/', 'robots.txt (User-agent: *) disallows /player and error pages, not the front page; the terms of use were not read'),
    'front-spiegel': {
        holder: 'DER SPIEGEL GmbH & Co. KG',
        attribution: 'Source: DER SPIEGEL',
        redistribute: 'no',
        commercial: 'no',
        automated: 'forbidden: the Nutzungsbedingungen forbid reading the content with technical means (crawlers, spiders, text and data mining) and its automated analysis',
        url: 'https://www.spiegel.de/nutzungsbedingungen',
        source: 'read 2026-10-12: "das Auslesen der Inhalte aus den Produkten der SPIEGEL-Gruppe mittels technischer Hilfsmittel (bspw. Crawler, Spider, Text-/Data-Mining), die Indexierung dieser für eine Suche oder die automatisierte Analyse, Auswertung oder Aufbereitung in sonstiger Weise sowie die Nutzung für RSS-Feeds" is not allowed without a license',
        reads: 'held',
        hold: 'the letter to DER SPIEGEL (consent-requests/spiegel.md, sent 2026-10-15) says "Until you answer, we do not read SPIEGEL content by automated means."',
    },
    'front-guardian': {
        holder: 'Guardian News and Media Limited',
        attribution: 'Source: The Guardian',
        redistribute: 'no',
        commercial: 'no',
        automated: 'forbidden: the terms of service forbid any robot, bot, spider, scraper or crawler on the site',
        url: 'https://www.theguardian.com/help/terms-of-service',
        source: 'read 2026-10-12: "you shall also not use … any (i) “robot”, “bot”, “spider”, “scraper”, “crawler” or (ii) other automated device, program, technique, tool, process, algorithm or method (whether for data gathering, mining, collection, reading, scraping, extraction or other purposes), in each case, on or in relation to the Guardian Site"',
        reads: 'held',
        hold: 'the letter to the Guardian (consent-requests/guardian.md, sent 2026-10-15) says "Until you answer, we do not read Guardian pages or feeds by automated means."',
    },
    'front-unread': unread('the site', null),
};
