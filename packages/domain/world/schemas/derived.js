/**
 * The classes operators make from other records (docs/records.md § 6.1). Pure data. A derived record always carries
 * its `u` per number field (the operator computed it, `docs/records.md` § 3.3), so a field's default here is
 * `none-given`: a derived number without its `u` is unknown, never exact.
 */
/** A derived record's status is its inputs' (docs/records.md § 3.3): any of them. */
const inherited = { status: ['preliminary', 'revised', 'final', 'estimate', 'forecast'], statusRule: "the inputs' (docs/records.md § 3.3: preliminary or forecast when any input is, else the weakest); revised when an input is revised or arrives late" };
const value = (describe, extra = {}) => ({ type: 'number', unit: 'as-input', semantic: 'quantity', u: 'none-given', describe, ...extra });

export default {
    'derived.spread': {
        describe: 'The difference a − b of two numeric series at one time',
        subject: 'the pair (the `about` param, else a\'s subject)',
        at: 'the time both inputs are for',
        key: 'spread:<at>:<hash of the input keys>',
        fields: {
            a: value('the first series\' value'),
            b: value('the second series\' value'),
            value: value('a − b'),
            field: { type: 'string', u: 'exact', semantic: 'text', describe: 'the field read from each input' },
        },
        quality: inherited,
    },
    'derived.value': {
        describe: 'One number an operator makes from one or two series: a ratio, a difference, a change, a log return',
        subject: 'the series (a\'s subject, or the `about` param)',
        at: 'the time of the newer input',
        key: '<op>:<at>:<hash of the input keys>',
        fields: {
            op: { type: ['ratio', 'diff', 'pct-change', 'log-return'], u: 'exact', describe: 'the operator' },
            value: value('the result: a / b, a − b, (a / b − 1) · 100, ln(a / b); b is the other series, or the previous value of a'),
            a: value('the newer value'),
            b: value('the other value: the second series, or the previous value of the first'),
            bAt: { type: 'time', u: 'exact', semantic: 'time', describe: 'the `at` of b' },
            field: { type: 'string', u: 'exact', semantic: 'text', describe: 'the field read from each input' },
        },
        quality: inherited,
    },
    'derived.rolling': {
        describe: 'A statistic of the last n values of a series (mean, sd, min, max, z-score, realized volatility)',
        subject: 'the series',
        at: 'the time of the newest value in the window',
        key: 'rolling:<stat>:<at>:<hash of the input keys>',
        fields: {
            stat: { type: ['mean', 'sd', 'min', 'max', 'z-score', 'realized-vol'], u: 'exact' },
            window: { type: 'string', u: 'exact', semantic: 'text', describe: 'the window: a count (20) or a duration (5d)' },
            value: value('the statistic'),
            n: { type: 'integer', unit: '1', semantic: 'count', u: 'exact', describe: 'the values in the window' },
        },
        quality: inherited,
    },
    'derived.aligned': {
        describe: 'Two inputs joined as of one time: a\'s value and b\'s latest value no newer than it',
        subject: 'the pair',
        at: 'a\'s time',
        key: 'align:<at>:<hash of the input keys>',
        fields: {
            a: value('a\'s value'),
            b: value('b\'s value, its uncertainty grown by its drift over ageB'),
            ageA: { type: 'number', unit: 's', semantic: 'duration', u: 'exact', describe: 'always 0: a is the clock' },
            ageB: { type: 'number', unit: 's', semantic: 'duration', u: 'exact', describe: 'how much older b is than a' },
            field: { type: 'string', u: 'exact', semantic: 'text' },
        },
        quality: inherited,
    },
    'derived.surprise': {
        describe: 'An actual value against what was expected (a consensus, a prior): the difference and its z',
        subject: 'the series',
        at: 'the period of the actual value',
        key: 'surprise:<at>:<hash of the input keys>',
        fields: {
            actual: value('the actual value'),
            expected: value('the consensus, or the previous value when no consensus is given'),
            value: value('actual − expected'),
            z: { type: 'number?', unit: '1', semantic: 'ratio', u: 'none-given', describe: '(actual − expected) / its combined uncertainty; null when that is unknown or 0' },
            field: { type: 'string', u: 'exact', semantic: 'text' },
        },
        quality: inherited,
    },
    'derived.revision': {
        describe: 'A published value of one period that changed',
        subject: 'the series',
        at: 'the period',
        key: 'revision:<at>:<hash of the two keys>',
        fields: {
            from: value('the value before'),
            to: value('the value after'),
            delta: value('to − from'),
            fromKey: { type: 'string', u: 'exact', semantic: 'id', describe: 'the key of the record revised' },
            field: { type: 'string', u: 'exact', semantic: 'text' },
        },
        quality: inherited,
    },
    'derived.event': {
        describe: 'A series on the far side of a level (threshold), or crossing it (cross)',
        subject: 'the series',
        at: 'the time of the value',
        key: '<op>:<level>:<at>:<hash of the input key>',
        fields: {
            kind: { type: ['above', 'below', 'cross-up', 'cross-down'], u: 'exact' },
            value: value('the value'),
            level: { type: 'number', unit: 'as-input', semantic: 'quantity', u: 'exact', describe: 'the declared level' },
            p: { type: 'number?', unit: '1', semantic: 'ratio', u: 'exact', describe: 'the probability that the true value is on the far side, from u; null when u is unknown' },
            field: { type: 'string', u: 'exact', semantic: 'text' },
        },
        quality: inherited,
    },
    'derived.agreement': {
        describe: 'The same quantity from two sources: their difference, and how many standard uncertainties it is',
        subject: 'the quantity',
        at: 'the time both are for',
        key: 'compare:<at>:<hash of the input keys>',
        fields: {
            a: value('a\'s value'),
            b: value('b\'s value'),
            delta: value('a − b'),
            z: { type: 'number?', unit: '1', semantic: 'ratio', u: 'none-given', describe: 'delta / u(delta); large is disagreement. Null when u(delta) is unknown or 0' },
            agree: { type: 'boolean', u: 'exact', describe: '|z| ≤ the `agree` param (2), or delta 0 when z is null' },
            field: { type: 'string', u: 'exact', semantic: 'text' },
        },
        // That two sources agree is a statement: verified only when two holders agree (docs/records.md § 3.3).
        quality: { ...inherited, assertion: "verified when two holders agree; else the inputs' weakest" },
    },
    'derived.stage': {
        describe: 'A stage a thing reached in its lifecycle (an exploit disclosed, patched, exploited, listed in KEV, used in campaigns), consolidated from the records that show it',
        subject: 'the thing (the `subject` param, else the records\' subject)',
        at: 'when it reached the stage: the earliest time an observation gives (KEV\'s day added, the NVD\'s publication)',
        key: 'event:<subject>|<stage>, and :o<n> as each new observer shows it',
        identity: [['subject', 'stage']],
        fields: {
            subject: { type: 'string', u: 'exact', semantic: 'id', describe: 'the thing (cve:CVE-2021-44228)' },
            stage: { type: 'string', u: 'exact', semantic: 'code', describe: 'the stage, a word of the derive\'s list' },
            step: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the stage\'s place in the list, from 0: the stages read in order' },
            evidence: { type: 'string', u: 'exact', semantic: 'id', describe: 'the class of the first record that showed it (security.kev)' },
        },
        // A stage is what the records report: CISA's report that it is exploited stays a report.
        quality: { assertion: 'reported' },
    },
};
