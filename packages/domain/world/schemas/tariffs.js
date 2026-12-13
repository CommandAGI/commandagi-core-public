/**
 * Classes of the US tariff schedule (docs/records.md § 2): a line of the USITC's Harmonized Tariff Schedule as a
 * revision states it. A line a revision changes is a new record (its key holds a hash of the line). A line is the
 * schedule's own statement: `reported`.
 */
export default {
    'tariff.hts.line': {
        describe: 'A line of the Harmonized Tariff Schedule of the United States, with its rate columns and footnotes (USITC REST export)',
        subject: '`hts:<number>` (hts:7601.10.30.00, hts:9903.90.09)',
        at: 'the day the current revision starts (the release list\'s releaseStartDate)',
        key: '<number>:<revision>:<FNV-1a of the line as the service wrote it>',
        fields: {
            htsno: { type: 'string', u: 'exact', semantic: 'id', describe: 'the number: 4, 6, 8 or 10 digits with dots' },
            indent: { type: 'integer', u: 'exact', describe: 'the line\'s depth under its heading' },
            description: { type: 'string', u: 'exact', semantic: 'text', describe: 'the line\'s words, clipped to 1000 characters' },
            units: { type: 'string[]', u: 'exact', semantic: 'code', describe: 'the units of quantity (kg, No.)' },
            general: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the general (MFN) rate column as written; chapter 99 headings write "The duty provided in the applicable subheading + 25%"' },
            special: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the special rate column as written, clipped to 500 characters' },
            other: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the column 2 rate as written' },
            footnotes: { type: 'object[]', u: 'exact', describe: 'each { columns, type, value }: type endnote or footnote; an endnote "See 9903.90.09." is the schedule\'s cross-reference to a chapter 99 heading' },
            release: { type: 'string', u: 'exact', semantic: 'id', describe: 'the revision (2026HTSRev22)' },
            releaseStart: { type: 'date', u: 'exact', semantic: 'time', describe: 'the day the revision starts' },
        },
        quality: { assertion: 'reported' },
    },
};
