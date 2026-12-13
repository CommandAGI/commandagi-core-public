/**
 * The pages family (docs/records.md § 2): what the `perceive` source reads out of a page with no feed or API
 * (docs/sources.md § perceive). A script declares the JSON Schema of one record; ComputaCo's page perception reads the
 * page into records of it. `page.<schema id>` is one schema for every declared one: the record's values are
 * `data.values`, checked by the adapter against the script's own schema, and its lineage stands beside them.
 * `page.perception` is one read of one page: what it cost and what it gave.
 */
const page = { type: 'string', u: 'exact', semantic: 'url', describe: 'the address of the page that was read' };
const outlineHash = { type: 'string', u: 'exact', semantic: 'id', describe: 'ComputaCo\'s SHA-256 of the page\'s outline (hex): the same for two fetches whose readable content is the same' };
const harness = { type: ['rules', 'model'], u: 'exact', semantic: 'code', describe: 'rules: the rules read the page alone; model: a chat model chose which repeated regions hold the records (it never writes a value)' };

export default {
    'page.perception': {
        describe: 'One perception of one page by ComputaCo: what it cost, which harness read it, and how many records it gave',
        subject: '`page:<the page\'s address>`',
        at: 'when the page was served: its answer\'s Date header',
        currency: 'USD',
        key: 'page.perception:<page>:<at>:<16 hex of the page\'s SHA-256>',
        fields: {
            page,
            schema: { type: 'string', u: 'exact', semantic: 'code', describe: 'the class of the records it read (page.<schema id>)' },
            pageHash: { type: 'string', u: 'exact', semantic: 'id', describe: 'sha-256:<hex> of the page\'s bytes as fetched' },
            outlineHash,
            harness,
            cost: { type: 'number', u: 'exact', unit: 'money', semantic: 'money', describe: 'what ComputaCo charged for this perception, in US dollars (the model call at its list price and the Worker\'s time); also the record\'s provenance.cost' },
            modelCalls: { type: 'integer?', u: 'exact', semantic: 'count', describe: 'chat model calls the perception made (0 when the rules answered alone)' },
            cpuMs: { type: 'number?', u: 'exact', semantic: 'duration', describe: 'the Worker CPU milliseconds it took' },
            records: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the records that fit the declared schema' },
            refused: { type: 'integer', u: 'exact', semantic: 'count', describe: 'the records ComputaCo gave that the declared schema refused: never stored' },
            firstRefused: { type: 'string?', u: 'exact', semantic: 'text', describe: 'why the first refused record did not fit' },
            note: { type: 'string?', u: 'exact', semantic: 'text', describe: 'ComputaCo\'s note when it found no repeated region that fits the schema (a page drawn by script)' },
        },
    },
    'page.*': {
        describe: 'One record a page holds, as a script\'s JSON Schema declares it (a notice, a headline, a table\'s row); the rest of the class is the schema\'s $id',
        subject: '`page:<the page\'s address>`',
        at: 'when the page was served: its answer\'s Date header',
        currency: 'USD',
        key: '<class>:<page>:<24 hex of the SHA-256 of the values>',
        quality: { assertion: 'reported' },
        fields: {
            values: { type: 'object', u: 'exact', describe: 'the record\'s values by the declared schema\'s field names, checked against that schema' },
            page,
            outlineHash,
            harness,
            cost: { type: 'number', u: 'exact', unit: 'money', semantic: 'money', describe: 'what the perception that read it cost (lineage; the spend is counted once, on its page.perception record)' },
        },
    },
};
