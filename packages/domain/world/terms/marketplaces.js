/**
 * The terms of the marketplaces and social networks the page adapters read (docs/records.md § 5; docs/sources.md §
 * aliexpress-store, alibaba-supplier, facebook-marketplace, x-profile, x-api). Each was read on 2026-10-12. Every one
 * forbids automated reading of its pages without written permission, so each script that names a page adapter of these
 * sites keeps that source written in full and commented out with the clause (owner, 2026-10-12). X's API is its
 * published interface: `x-api` is allowed by X's terms and waits only on a bearer token.
 */
export default {
    aliexpress: {
        holder: 'Alibaba.com Singapore E-Commerce Private Limited (AliExpress.com)',
        attribution: 'Source: AliExpress.com',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: "listings are their sellers'; AliExpress's terms (§ 3.2(a)) forbid systematic retrieval of site content into a collection or database by robots, spiders, automatic devices or manual processes without written permission",
        url: 'https://terms.alicdn.com/legal-agreement/terms/suit_bu1_aliexpress/suit_bu1_aliexpress202204182115_66077.html',
        source: 'read 2026-10-12 (version updated 2026-08-26, effective 2026-09-26), § 3.2: "Systematic retrieval of Site Content from the Sites to create or compile, directly or indirectly, a collection, compilation, database or directory (whether through robots, spiders, automatic devices or manual processes) without written permission from AliExpress.com is prohibited." robots.txt (User-agent: *) does not disallow /store/<id>/pages/ or /item/.',
    
        reads: 'held',
        hold: 'the letter to AliExpress (consent-requests/aliexpress.md, drafted 2026-10-12) says "Until you answer, we do not read these pages by automated means."',
    },
    alibaba: {
        holder: 'Alibaba.com Singapore E-Commerce Private Limited (Alibaba.com)',
        attribution: 'Source: Alibaba.com',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: "listings are their suppliers'; Alibaba.com's terms (§ 3.2) forbid systematic retrieval of site content by robots, spiders, automatic devices or manual processes without written permission",
        url: 'https://rule.alibaba.com/rule/detail/2041.htm',
        source: 'read 2026-10-12 (Terms of Use effective 17 March 2026), § 3.2: "Systematic retrieval of Site Content from the Sites to create or compile, directly or indirectly, a collection, compilation, database or directory (whether through robots, spiders, automatic devices or manual processes) without written permission from Alibaba.com is prohibited." robots.txt (User-agent: *) disallows /member/*/productlist.html, not <supplier>.en.alibaba.com/productlist-<n>.html.',
    
        reads: 'held',
        hold: 'the letter to Alibaba (consent-requests/alibaba.md, drafted 2026-10-12) says "Until you answer, we do not read these pages by automated means."',
    },
    meta: {
        holder: 'Meta Platforms, Inc. (Facebook)',
        attribution: 'Source: Facebook Marketplace',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: "listings are their sellers'; Meta's terms (§ 3.2.3) forbid accessing or collecting data from its Products by automated means without prior permission, logged in or not",
        url: 'https://www.facebook.com/terms.php',
        source: 'read 2026-10-12, § 3.2.3: "You may not access or collect data from our Products using automated means (without our prior permission) or attempt to access data you do not have permission to access, regardless of whether such automated access or collection is undertaken while logged-in to a Facebook account." robots.txt: "Collection of data on Facebook through automated means is prohibited unless you have express written permission from Facebook"; User-agent: * Disallow: /.',
    
        reads: 'held',
        hold: 'the letter to Meta (consent-requests/meta.md, drafted 2026-10-12) says "Until you answer, we do not collect Marketplace data by automated means."',
    },
    agentverse: {
        holder: 'Fetch.ai (Agentverse)',
        attribution: 'Source: Agentverse (fetch.ai)',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: "agents' names, descriptions and readmes are their owners'; fetch.ai's terms forbid automated access to the Service for any purpose, including monitoring",
        url: 'https://fetch.ai/terms',
        source: 'read 2026-11-08 (effective 2026-09-28): a user may not "employ any robot, spider, or other automatic device, process, or means to access the Service for any purpose, including monitoring or duplicating any material on the Service", "nor is the User permitted to employ our Services in an automated manner (i.e., by machine or computer program)". robots.txt: User-Agent: * Allow: / Disallow: /api/ (the search is /v1/search/agents). One answer was read by hand on 2026-11-08 for the adapter\'s fixture.',
        reads: 'held',
        hold: 'the letter to fetch.ai (drafted 2026-11-08 in docs/next/market-manager.md, to be filed as consent-requests/agentverse.md) asks for written permission to read the search API for our own listing and for discovery, and says "Until you answer, we do not read Agentverse by automated means."',
    },
    x: {
        holder: 'X Corp.',
        attribution: 'Source: X',
        redistribute: 'no',
        commercial: 'no',
        thirdParty: "posts are their authors'; X's terms forbid access other than through its published interfaces and forbid crawling or scraping without written consent; the API is read under the Developer Agreement",
        url: 'https://x.com/en/tos',
        source: 'read 2026-10-12 (terms effective 2026-10-09): you may not "(iii) access or search or attempt to access or search the Services by any means (automated or otherwise) other than through our currently available, published interfaces that are provided by us … (NOTE: crawling or scraping the Services in any form, for any purpose without our prior written consent is expressly prohibited)". robots.txt: User-agent: * Disallow: /.',
    },
};
