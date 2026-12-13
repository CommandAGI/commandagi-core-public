/**
 * Classes of patent records (docs/records.md § 2): a US patent application's status as the USPTO's Open Data Portal
 * (Patent File Wrapper search) gives it. A status is the USPTO's statement (`assertion: "reported"`); a grant is the
 * status "Patented Case" with its patent number.
 */
const text = (describe) => ({ type: 'string', u: 'exact', semantic: 'text', describe });
const textOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', describe });
const idOrNull = (describe) => ({ type: 'string?', u: 'exact', semantic: 'id', describe });
const dayOrNull = (describe) => ({ type: 'date?', u: 'exact', semantic: 'time', describe });

export default {
    'uspto.application': {
        describe: "A US patent application at one status (USPTO Open Data Portal, /api/v1/patent/applications/search)",
        subject: 'the application (`uspto:<application number>`)',
        at: 'the status day (applicationStatusDate), else the filing day',
        key: '<application number>:<status code>:<status day>: each status change is a new record',
        fields: {
            application: { type: 'string', u: 'exact', semantic: 'id', describe: 'the application number' },
            title: text('the invention title'),
            applicants: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'the applicants as filed (the assignee is often the first)' },
            inventors: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'the first inventor, as the search gives it' },
            filed: dayOrNull('the filing day'),
            status: text('the status, spelled out (Patented Case, Non Final Action Mailed …)'),
            statusCode: idOrNull('the status code'),
            statusDate: dayOrNull('the day of the status'),
            type: textOrNull('the application type (Utility, Design …)'),
            patent: idOrNull('the patent number, once granted'),
            granted: dayOrNull('the grant day, once granted'),
            publication: idOrNull('the earliest publication number'),
            published: dayOrNull('the earliest publication day'),
            cpc: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'the CPC symbols (B25J 9/16 …)' },
        },
        quality: { assertion: 'reported' },
    },
};
