/**
 * The terms of the compute sources (docs/records.md § 5, docs/providers/compute.md), read 2026-10-13, each clause
 * quoted as written. `automated` says what the terms say about an automated read: `forbidden` (a source that reads it
 * is written and commented out in its <name>.script.tsx, owner's rule), `allowed` (an interface published for programs), or
 * `not stated`. None of these owners licenses passing its content on, so each is `redistribute: "no"` and every
 * compute script is private.
 */
const term = (holder, url, automated, clause, extra = {}) => ({
    holder,
    attribution: `Source: ${holder}`,
    redistribute: 'no',
    commercial: 'ask',
    automated,
    url,
    source: `read 2026-10-13: ${clause}`,
    ...extra,
});

export default {
    'azure-retail-prices': term('Microsoft Corporation (Azure Retail Prices API)', 'https://www.microsoft.com/en-us/legal/terms-of-use', 'allowed',
        'the Retail Prices API is published for programs, with no key (learn.microsoft.com/rest/api/cost-management/retail-prices/azure-retail-prices). Microsoft\'s Terms of Use: "use of such Documents from the Services is for informational and non-commercial or personal use only and will not be copied or posted on any network computer or broadcast in any media" (Last Updated: February 7, 2022); no separate licence of the price data was found'),
    'vast-ai': term('Vast.ai (Vast Data Inc.)', 'https://vast.ai/terms', 'forbidden',
        'Terms of Use: you may not "Using any robot, spider, crawler, scraper, script, browser automation, web scraping, web harvesting, web data extraction, data-mining tool or any other automated method to access, query, copy, download, monitor, collect, cache, store or extract data from the Website or Services, except as expressly authorized in a separate written agreement with Company", nor "Engaging in any bulk, systematic, or automated retrieval … to create, develop, populate, maintain, or compile … a collection, compilation, database, dataset, index, benchmark, or directory without written permission from Company"'),
    'aws-status': term('Amazon Web Services, Inc. (AWS Health Dashboard)', 'https://aws.amazon.com/terms/', 'not stated',
        'the dashboard publishes its RSS feed for readers ("Receive the most recent update for events affecting the overall availability of Amazon Web Services"). AWS Site Terms, License and Site Access: "This license does not include any resale or commercial use of the AWS Site or its contents; … or any use of data mining, robots, or similar data gathering and extraction tools" (Last Updated: June 2, 2025). Whether a feed reader of status.aws.amazon.com is such a robot is the owner\'s call (docs/next.md § waiting on the owner)'),
    'gcp-status': term('Google LLC (Google Cloud Service Health)', 'https://policies.google.com/terms', 'allowed',
        'Google Terms of Service forbid "using automated means to access content from any of our services in violation of the machine-readable instructions on our web pages (for example, robots.txt files that disallow crawling …)"; status.cloud.google.com/robots.txt disallows nothing (Effective July 30, 2026). The content is Google\'s; no licence to pass it on'),
    'azure-status': term('Microsoft Corporation (Azure status)', 'https://www.microsoft.com/en-us/legal/terms-of-use', 'not stated',
        'the status page links an RSS feed; Microsoft\'s Terms of Use say nothing of robots: "use of such Documents from the Services is for informational and non-commercial or personal use only and will not be copied or posted on any network computer or broadcast in any media" (Last Updated: February 7, 2022)'),
    'cloudflare-status': term('Cloudflare, Inc. (Cloudflare Status, an Atlassian Statuspage)', 'https://www.cloudflare.com/website-terms/', 'allowed',
        'the status page\'s public Statuspage API (/api/v2/incidents.json); robots.txt allows everything. Website Terms § 8 forbid automated bots only for training or improving an AI system, and "obtain[ing] … any materials or information through any means not intentionally made available" (Effective August 1, 2025). No licence to pass the content on'),
};
