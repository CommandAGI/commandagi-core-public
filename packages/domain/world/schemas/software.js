/**
 * Classes of software and model releases (docs/records.md § 2): GitHub releases and repositories, Hugging Face models
 * and datasets, package releases of npm, PyPI and crates.io, and Docker Hub image tags. Each is the host's report of
 * what an owner published: `reported`. Release notes and model cards are the owner's words.
 */
const reported = { assertion: 'reported' };

const hubFields = {
    id: { type: 'string', u: 'exact', semantic: 'id', describe: '<author>/<name>' },
    author: { type: 'string', u: 'exact', semantic: 'id' },
    created: { type: 'time?', u: 'exact', semantic: 'time' },
    modified: { type: 'time?', u: 'exact', semantic: 'time', describe: 'the time of the newest commit of the default branch' },
    sha: { type: 'string?', u: 'exact', semantic: 'id', describe: 'that commit' },
    gated: { type: [false, 'auto', 'manual'], u: 'exact', describe: 'whether a reader must ask for access' },
    task: { type: 'string?', u: 'exact', semantic: 'code', describe: "a model's pipeline tag (text-generation …)" },
    library: { type: 'string?', u: 'exact', semantic: 'code', describe: "a model's library (transformers, diffusers …)" },
    license: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the license tag' },
    baseModels: { type: 'string[]', u: 'exact', semantic: 'id', describe: "a model's base models, at most 5" },
    description: { type: 'string?', u: 'exact', semantic: 'text', describe: "a dataset's card summary, clipped to 500 characters" },
    url: { type: 'string', u: 'exact', semantic: 'url' },
};
const pkg = {
    ecosystem: { type: ['npm', 'pypi', 'cargo', 'docker'], u: 'exact', describe: 'the registry, as Package URL names its type' },
    name: { type: 'string', u: 'exact', semantic: 'id', describe: 'the package as the registry writes it (@solana/web3.js, torch, tokio)' },
    version: { type: 'string', u: 'exact', semantic: 'id' },
};
const hub = (kind, what, at, key) => ({ describe: `A Hugging Face ${kind}: ${what}`, subject: '`hf:<author>/<name>`', at, key, fields: hubFields, quality: reported });

export default {
    'github.release': {
        describe: 'A published release of a GitHub repository (drafts are never listed)',
        subject: '`github:<owner>/<repo>`',
        at: 'the publication time',
        key: "GitHub's release id",
        fields: {
            repo: { type: 'string', u: 'exact', semantic: 'id', describe: '<owner>/<repo>' },
            id: { type: 'integer', u: 'exact', semantic: 'id' },
            tag: { type: 'string', u: 'exact', semantic: 'id' },
            name: { type: 'string?', u: 'exact', semantic: 'text' },
            prerelease: { type: 'boolean', u: 'exact' },
            published: { type: 'time?', u: 'exact', semantic: 'time' },
            author: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the login that published it' },
            notes: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the release notes, clipped to 2000 characters' },
            assets: { type: 'integer', semantic: 'count', u: 'exact' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'github.repository': {
        describe: 'A public repository of a GitHub organization, when first seen',
        subject: '`github:<org>`',
        at: 'the creation time',
        key: "GitHub's repository id",
        fields: {
            repo: { type: 'string', u: 'exact', semantic: 'id', describe: '<owner>/<repo>' },
            id: { type: 'integer', u: 'exact', semantic: 'id' },
            description: { type: 'string?', u: 'exact', semantic: 'text' },
            fork: { type: 'boolean', u: 'exact' },
            language: { type: 'string?', u: 'exact', semantic: 'code' },
            license: { type: 'string?', u: 'exact', semantic: 'code', describe: 'SPDX id' },
            created: { type: 'time', u: 'exact', semantic: 'time' },
            stars: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'when first seen; not updated' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'github.presence': {
        describe: 'How a public repository of a GitHub organization stands at a read: its stars, forks, watchers and open issues',
        subject: '`github:<org>`',
        at: 'the time the repository was last pushed to',
        key: "GitHub's repository id and its four counts: a changed count is a new record",
        fields: {
            repo: { type: 'string', u: 'exact', semantic: 'id', describe: '<owner>/<repo>' },
            id: { type: 'integer', u: 'exact', semantic: 'id' },
            stars: { type: 'integer?', u: 'exact', semantic: 'count' },
            forks: { type: 'integer?', u: 'exact', semantic: 'count' },
            watchers: { type: 'integer?', u: 'exact', semantic: 'count' },
            openIssues: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'open issues and pull requests, as GitHub counts them' },
            fork: { type: 'boolean', u: 'exact' },
            archived: { type: 'boolean', u: 'exact' },
            pushed: { type: 'time?', u: 'exact', semantic: 'time' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'github.traffic': {
        describe: "A repository's views on one day, as GitHub counts them for a token with push access",
        subject: '`github:<owner>/<repo>`',
        at: 'the day (UTC)',
        key: 'the repository, the day and its two counts',
        fields: {
            repo: { type: 'string', u: 'exact', semantic: 'id', describe: '<owner>/<repo>' },
            day: { type: 'date', u: 'exact', semantic: 'time' },
            views: { type: 'integer', u: 'exact', semantic: 'count' },
            visitors: { type: 'integer', u: 'exact', semantic: 'count', describe: 'unique visitors' },
        },
        quality: reported,
    },
    'package.release': {
        describe: 'A version a registry published (npm, PyPI, crates.io)',
        subject: 'the package by its Package URL without a version (`pkg:npm/hono`, `pkg:pypi/torch`, `pkg:cargo/tokio`)',
        at: 'the publication time the registry gives',
        key: '<ecosystem>:<name>@<version>',
        identity: [['ecosystem', 'name', 'version']],
        fields: {
            ...pkg,
            published: { type: 'time', u: 'exact', semantic: 'time' },
            prerelease: { type: 'boolean', u: 'exact', describe: 'a semver pre-release (a hyphen) or a PEP 440 a, b, rc or dev release' },
            license: { type: 'string?', u: 'exact', semantic: 'code', describe: 'the licence the registry lists (SPDX where it gives one)' },
            description: { type: 'string?', u: 'exact', semantic: 'text', describe: "the package's one-line summary, clipped to 300 characters" },
            publisher: { type: 'string?', u: 'exact', semantic: 'id', describe: 'the account that published it, where the registry says (npm, crates.io)' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'package.yank': {
        describe: 'A version its owner yanked from crates.io: it stays downloadable for lock files, and no new resolution picks it',
        subject: 'the package (`pkg:cargo/<name>`)',
        at: "the version's last update on crates.io, which a yank makes",
        key: 'cargo:<name>@<version>:yanked',
        fields: { ...pkg, message: { type: 'string?', u: 'exact', semantic: 'text', describe: "the owner's yank message" }, url: { type: 'string', u: 'exact', semantic: 'url' } },
        quality: reported,
    },
    'container.tag': {
        describe: 'A tag of a Docker Hub repository and the image it points at: a new push of a tag is a new digest',
        subject: 'the repository by its Package URL (`pkg:docker/library/node`)',
        at: 'when the tag was last pushed',
        key: '<namespace>/<repository>:<tag>@<digest>',
        fields: {
            repo: { type: 'string', u: 'exact', semantic: 'id', describe: '<namespace>/<repository> (library/node)' },
            tag: { type: 'string', u: 'exact', semantic: 'id' },
            digest: { type: 'string', u: 'exact', semantic: 'id', describe: 'the digest of the image index or manifest' },
            pushed: { type: 'time', u: 'exact', semantic: 'time' },
            size: { type: 'integer?', u: 'exact', semantic: 'quantity', unit: 'By', describe: 'compressed size in bytes as Docker Hub gives it' },
            platforms: { type: 'string[]', u: 'exact', semantic: 'code', describe: '<os>/<architecture>[/<variant>] of its images' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'hf.model.created': hub('model', 'its creation', 'the creation time', 'the repository id'),
    'hf.model.revision': hub('model', 'a new commit of its default branch', 'the commit time', '<id>@<commit sha>'),
    'hf.dataset.created': hub('dataset', 'its creation', 'the creation time', 'the repository id'),
    'hf.dataset.revision': hub('dataset', 'a new commit of its default branch', 'the commit time', '<id>@<commit sha>'),
};
