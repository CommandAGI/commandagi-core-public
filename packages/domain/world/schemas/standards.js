/**
 * Classes of standards records (docs/records.md § 2): IETF Internet-Drafts and RFCs (the Datatracker API) and W3C
 * publications (the W3C API). Each is what the body publishes (`assertion: "reported"`): a draft is a proposal, not a
 * standard, and a W3C status says how far a document has gone.
 */
const reported = { assertion: 'reported' };
const text = (describe) => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const textOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const id = (describe) => ({ type: 'string', u: 'exact', semantic: 'id', describe });
const codeOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'code', describe });

export default {
    'ietf.draft': {
        describe: 'One revision of an Internet-Draft of an IETF group (Datatracker /api/v1/doc/document)',
        subject: 'the group (`ietf:<acronym>`)',
        at: "the document's last change in the Datatracker (a revision, a state change); the revision's own day is not in this answer",
        key: '<draft name>-<revision>',
        fields: {
            name: id('the draft name (draft-ietf-httpbis-connect-tcp)'),
            rev: id('the revision (00, 01 …)'),
            group: id('the group acronym'),
            title: text('the title'),
            abstract: textOrNull('the abstract, clipped to 1000 characters'),
            pages: { type: 'integer?', u: 'exact', semantic: 'count' },
            intendedLevel: codeOrNull('the intended standard level (ps, inf, bcp …)'),
            expires: { type: 'time?', u: 'exact', semantic: 'time', describe: 'when the revision expires' },
            changed: { type: 'time', u: 'exact', semantic: 'time', describe: 'the Datatracker\'s time of the last change' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'ietf.rfc': {
        describe: 'An RFC of an IETF group (Datatracker /api/v1/doc/document, type rfc)',
        subject: 'the group (`ietf:<acronym>`)',
        at: "the document's last change in the Datatracker; for an RFC that is not its publication day (the Datatracker rewrote every RFC on 2026-05-20)",
        key: 'rfc<number>',
        fields: {
            number: { type: 'integer', u: 'exact', semantic: 'id', describe: 'the RFC number' },
            group: id('the group acronym'),
            title: text('the title'),
            abstract: textOrNull('the abstract, clipped to 1000 characters'),
            pages: { type: 'integer?', u: 'exact', semantic: 'count' },
            level: codeOrNull('the standard level (ps Proposed Standard, inf Informational, bcp …)'),
            changed: { type: 'time', u: 'exact', semantic: 'time', describe: 'the Datatracker\'s time of the last change' },
            url: { type: 'string', u: 'exact', semantic: 'url' },
        },
        quality: reported,
    },
    'w3c.publication': {
        describe: "A specification's newest publication on w3.org/TR as a W3C group's list gives it (W3C API /groups/{type}/{shortname}/specifications)",
        subject: 'the group (`w3c:<type>/<shortname>`)',
        at: 'the publication day',
        key: '<spec shortname>:<publication day>',
        fields: {
            spec: id('the specification\'s shortname (webgpu, WGSL …)'),
            title: text('the specification\'s title'),
            status: text('the publication\'s status (Working Draft, Candidate Recommendation Draft, Recommendation …)'),
            published: { type: 'date', u: 'exact', semantic: 'time', describe: 'the publication day' },
            group: id('the group (wg/gpu)'),
            url: { type: 'string', u: 'exact', semantic: 'url', describe: 'the specification\'s latest-version address on w3.org/TR' },
            editorsDraft: { type: 'string?', u: 'exact', semantic: 'url', describe: "the editors' draft" },
        },
        quality: reported,
    },
};
