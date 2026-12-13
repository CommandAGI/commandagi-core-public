/**
 * Federal Reserve Board records (docs/records.md § 2): press releases from its RSS feeds, classed by title, and the FOMC
 * meeting calendar. Each is a statement the Board publishes, so its quality is `assertion: "reported"`. A meeting
 * record leaves out a link or a date the calendar page does not give (docs/sources.md § fed-calendar): an optional
 * field of `fomc.meeting` may be absent.
 */
const reported = { assertion: 'reported' };

const press = (describe, subject) => ({
    describe,
    subject,
    at: "the item's publication time (pubDate)",
    key: "the item's link",
    fields: {
        title: { type: 'string', u: 'exact', semantic: 'text', describe: "the item's title" },
        link: { type: 'string', u: 'exact', semantic: 'url', describe: 'the release on federalreserve.gov' },
        category: { type: 'string?', u: 'exact', semantic: 'text', describe: "the feed's category (Monetary Policy, Enforcement Actions …)" },
        published: { type: 'string', u: 'exact', semantic: 'time', describe: 'pubDate as the feed writes it (RFC 822: Wed, 16 Sep 2026 18:00:00 GMT); `at` is the same time in ISO' },
    },
    quality: reported,
});

const link = (describe) => ({ type: 'string?', u: 'exact', semantic: 'url', describe });

export default {
    'fomc.statement': press('An FOMC statement (a release whose title says "FOMC statement")', 'fomc:'),
    'fomc.minutes': press('The minutes of an FOMC meeting (a release whose title starts "Minutes of the Federal Open Market Committee")', 'fomc:'),
    'fomc.projections': press('The FOMC\'s Summary of Economic Projections (a release whose title names economic projections and the FOMC)', 'fomc:'),
    'fed.press': press('Any other Federal Reserve Board press release', 'fed:board'),
    'fomc.meeting': {
        describe: 'One FOMC meeting as the calendar page lists it, with the links the page gives',
        subject: 'fomc:',
        at: 'the first day of the meeting',
        key: '<start>/<end>, or one date for a one-day meeting (a notation vote); a moved meeting is a new key',
        fields: {
            start: { type: 'date', u: 'exact', semantic: 'time' },
            end: { type: 'date', u: 'exact', semantic: 'time' },
            sep: { type: 'boolean', u: 'exact', describe: "the page's *: the meeting has a Summary of Economic Projections" },
            note: { type: 'string?', u: 'exact', semantic: 'text', describe: 'the note in brackets after the date (notation vote …)' },
            statement: link('the statement press release'),
            pressConference: link("the chair's press conference page"),
            projections: link('the projection tables'),
            minutes: link('the minutes'),
            minutesReleased: { type: 'date?', u: 'exact', semantic: 'time', describe: 'the release date of the minutes, as the page gives it' },
            // fomc-decisions only (docs/sources.md § fomc-decisions): what was known ahead, and what was decided.
            scheduled: { type: 'boolean?', u: 'exact', describe: 'false for an unscheduled meeting or a notation vote (a note in brackets), which was not on the calendar ahead' },
            change: { type: 'number?', unit: '{bp}', u: 'exact', describe: "the move of the target decided, in basis points (up positive); 0 when it held; absent before the decision" },
            targetLow: { type: 'number?', unit: '%', u: 'exact', describe: 'the target range\'s lower limit after the decision (the one target rate before December 2008); null when the table does not reach back to it' },
            targetHigh: { type: 'number?', unit: '%', u: 'exact', describe: 'the target range\'s upper limit after the decision' },
        },
        quality: reported,
    },
};
