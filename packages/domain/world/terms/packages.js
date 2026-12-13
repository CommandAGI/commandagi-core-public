/**
 * The terms of the package registries (docs/records.md § 5; adapters `npm-registry`, `pypi`, `crates-io`,
 * `docker-hub`), read 2026-10-13. A registry whose terms grant no right to pass its data on, or say nothing about it,
 * is `no`: what was not granted is not passed on.
 */
export default {
    npm: {
        holder: 'npm, Inc. (GitHub)',
        attribution: 'Source: npm public registry',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: "a package's description is its author's; npm's data about the security of packages (audit) is not read",
        url: 'https://docs.npmjs.com/policies/open-source-terms',
        source: 'read 2026-10-13: "You may replicate data from the Public Registry using the Public APIs per this Agreement."; not read: security data, of which "You may not provide others access to, copies of, or use of npm data about the security of Packages"',
    },
    pypi: {
        holder: 'Python Software Foundation (PyPI)',
        attribution: 'Source: PyPI (pypi.org)',
        redistribute: 'attribution',
        commercial: 'yes',
        thirdParty: "a project's summary is its author's, licensed to the PSF and the service's users",
        url: 'https://policies.python.org/pypi.org/Terms-of-Service/',
        source: 'read 2026-10-13: uploaded content is licensed to the PSF and "all other users of the Service"; the API page: "Due to the heavy caching and CDN use, there is currently no rate limiting of PyPI APIs at the edge" and a User-Agent with a contact is asked (https://docs.pypi.org/api/)',
    },
    pypistats: {
        holder: 'pypistats.org (the numbers are from the PyPI download logs on Google BigQuery)',
        attribution: 'Source: pypistats.org, from the PyPI download logs',
        redistribute: 'no',
        commercial: 'ask',
        thirdParty: "the counts come from PyPI's public download-log dataset (Python Software Foundation)",
        url: 'https://pypistats.org/api/',
        source: 'read 2026-11-04 (the API page): the API serves aggregate daily counts, keeps 180 days, asks that a result be cached and fetched once a day, forbids bulk reads of every package, and limits an address (x-ratelimit-limit 60). The page states no licence for the data: not passed on, so the values are kept in the Drive, private',
    },
    'crates-io': {
        holder: 'Rust Foundation (crates.io)',
        attribution: 'Source: crates.io',
        redistribute: 'attribution',
        commercial: 'ask',
        thirdParty: "a crate's description is its owner's",
        url: 'https://crates.io/data-access',
        source: 'read 2026-10-13: the API is allowed with "A maximum of 1 request per second, and A user-agent header that identifies your application."; neither the data-access page, the policies nor the database dump\'s README states a licence for the metadata. Owner decision 2026-10-24: display is allowed, so the monitors are visible, with the source named; a licence read is still open (commercial use stays "ask")',
    },
    'docker-hub': {
        holder: 'Docker, Inc.',
        attribution: 'Source: Docker Hub',
        redistribute: 'no',
        commercial: 'yes',
        thirdParty: null,
        url: 'https://www.docker.com/legal/docker-terms-service/',
        source: 'read 2026-10-13 (effective 2026-08-26): automated access only "through documented APIs and within published limits" (the tags list is in the Docker Hub API reference); the grant is "to access and use the Services … for internal purposes": nothing grants passing Hub metadata on',
    },
};
