/**
 * The terms of the scholarly graph, the conference venues and the benchmark boards (docs/records.md § 5; adapters
 * `openalex`, `crossref`, `openreview`, `lmarena`), read 2026-10-13.
 */
export default {
    openalex: {
        holder: 'OurResearch (OpenAlex)',
        attribution: 'Source: OpenAlex (CC0)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: "an abstract is its authors' or publisher's text as OpenAlex holds it; OpenAlex releases it with the rest under CC0",
        url: 'https://help.openalex.org/access/pricing/',
        source: 'read 2026-10-13: "released under a CC0 public-domain license with no “personal use only” carve-out and no permission to ask."; "Without a key you get $0.10/day" (a list $0.10 and a search $1 per 1 000 calls; mailto no longer named)',
    },
    crossref: {
        holder: 'Crossref',
        attribution: 'Source: Crossref metadata',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: "abstracts are their publishers' or authors': the adapter leaves them out",
        url: 'https://www.crossref.org/documentation/retrieve-metadata/rest-api/',
        source: 'read 2026-10-13: "almost none of the metadata is subject to copyright, and you may use it for any purpose. Some abstracts contained in the metadata may be subject to copyright by publishers or authors."; pools "Public 5 1 Polite 10 3" (requests a second, concurrency)',
    },
    openreview: {
        holder: 'OpenReview',
        attribution: 'Source: OpenReview (metadata CC0)',
        redistribute: 'yes',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://openreview.net/legal/terms',
        source: 'read 2026-10-13 (last updated September 24, 2024): "To the extent that the Submitter or OpenReview has a copyright interest in metadata associated with a Work, a Creative Commons Public Domain Dedication (CC0 1.0) will apply."; the terms name the OpenReview API as offered to its users and forbid no automated read; the notes endpoint answers anonymous reads with a challenge (HTTP 403 ChallengeRequiredError), so only venue groups are read',
    },
    lmarena: {
        holder: 'LMArena (lmarena-ai on the Hugging Face Hub)',
        attribution: 'Source: LMArena leaderboard dataset (lmarena-ai/leaderboard-dataset), CC BY 4.0',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://huggingface.co/datasets/lmarena-ai/leaderboard-dataset',
        source: 'read 2026-10-13: the dataset card says license: cc-by-4.0; the site\'s terms (https://help.arena.ai/articles/5629909088-terms-of-use) forbid "access the Services through programmatic or automated means": the adapter reads the dataset on the Hub, never the site',
    },
};
