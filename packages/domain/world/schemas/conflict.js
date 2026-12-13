/**
 * The conflict family (docs/records.md § 2): events of organized violence and political disorder as UCDP and ACLED
 * code them from reports, and ACLED's forecasts. A coded event is a statement, not a measurement: its default
 * `quality.assertion` is `reported`. Three kinds of claim stay apart (docs/sources.md § ucdp, § acled):
 *
 * - `reported`: a coder recorded the event from its sources (the default);
 * - `alleged`: the coder says its source is vague or biased (UCDP's code status "Check vague or biased source");
 * - `verified`: never given by a source; only a `consolidate` of two independent holders makes it (§ 3.3);
 * - a forecast (`acled.forecast`) is its own class with `status: forecast`, never an event.
 */

/**
 * The location uncertainty of a UCDP event, by `where_prec`, as one standard uncertainty in metres per horizontal axis.
 * For an area taken as a disk of radius R, a uniform position in it has sd R/2 per axis (as GDELT_GEO_U):
 *
 * | where_prec | UCDP's words | R taken | sd (m) |
 * |---|---|---|---|
 * | 1 | the exact location (a village or a town) | 2 km | 1 000 |
 * | 2 | within about 25 km of a known point | 25 km | 12 500 |
 * | 3 | only the second-order administrative division (its centroid) | 30 km | 15 000 |
 * | 4 | only the first-order administrative division (its centroid) | 150 km | 75 000 |
 * | 5 | a linear feature or a fuzzy region further than 25 km | 100 km | 50 000 |
 * | 6 | only the country (its centroid) | 500 km | 250 000 |
 * | 7 | international waters or airspace | — | unknown |
 */
export const UCDP_GEO_U = Object.freeze({
    1: { sd: 1000 },
    2: { sd: 12500 },
    3: { sd: 15000 },
    4: { sd: 75000 },
    5: { sd: 50000 },
    6: { sd: 250000 },
    7: 'unknown',
});

/**
 * The location uncertainty of an ACLED event, by `geo_precision` (the codebook: 1 a town or its coordinates, 2 near a
 * town or a part of a region, 3 a larger region, coded at its provincial capital or centroid).
 */
export const ACLED_GEO_U = Object.freeze({
    1: { sd: 2500 },
    2: { sd: 12500 },
    3: { sd: 75000 },
});

/** The clock of an ACLED event, by `time_precision`: 1 the day, 2 within a week, 3 within a month (half the span). */
export const ACLED_CLOCK = Object.freeze({
    1: { sd: 43200000 },
    2: { sd: 302400000 },
    3: { sd: 1296000000 },
});

const text = (describe) => ({ type: 'string?', u: 'exact', semantic: 'text', ...(describe ? { describe } : {}) });
const count = (describe) => ({ type: 'integer?', unit: '1', semantic: 'count', u: 'exact', describe });

const location = (describe) => ({
    type: 'object',
    semantic: 'position',
    // The adapter gives quality.u.location from the source's precision code; a record without one says nothing more.
    u: 'none-given',
    describe,
});

export default {
    'ucdp.event': {
        describe: 'One event of organized violence (at least one death) in the UCDP Candidate Events Dataset, as coded from its sources',
        subject: '`country:<ISO>` of the event, else `ucdp:gw:<Gleditsch–Ward number>`',
        at: 'date_start: the earliest probable day of the event',
        key: 'ucdp:<id>:<FNV-1a of the CSV row without active_year>',
        fields: {
            id: { type: 'integer', u: 'exact', semantic: 'id', describe: 'UCDP\'s event id, kept across versions' },
            version: text('the Candidate release the row came from (26.0.8)'),
            violence: { type: ['state-based', 'non-state', 'one-sided', null], u: 'exact', semantic: 'code', describe: 'type_of_violence' },
            conflict: { type: 'object', u: 'exact', semantic: 'id', describe: '{ id: conflict_new_id, name }' },
            dyad: { type: 'object', u: 'exact', semantic: 'id', describe: '{ id: dyad_new_id, name }' },
            sideA: text('side_a'),
            sideB: text('side_b'),
            codeStatus: text('Clear, or what UCDP still checks (Check dyad, Check deaths, Check vague or biased source …)'),
            clarity: { type: [1, 2, null], u: 'exact', semantic: 'code', describe: 'event_clarity: 1 an individual incident, 2 an aggregate the source reported' },
            sources: count('number_of_sources'),
            sourceOffice: text('who the information came from (source_office), clipped to 300 characters'),
            headlines: text('the sources\' headlines, clipped to 500 characters'),
            location: location('{ name: where_coordinates, description, adm1, adm2, lat, lon, precision: where_prec 1–7 }'),
            country: { type: 'string', u: 'exact', semantic: 'text', describe: 'the country as UCDP names it' },
            iso: { type: 'string?', u: 'exact', semantic: 'code', codes: 'iso-3166-1', describe: 'ISO 3166-1 alpha-2 of the country; null when the name is not known' },
            gw: { type: 'integer?', u: 'exact', semantic: 'code', describe: 'country_id: the Gleditsch–Ward number' },
            region: text('Africa, Americas, Asia, Europe, Middle East'),
            dateStart: { type: 'date', u: 'exact', semantic: 'time' },
            dateEnd: { type: 'date', u: 'exact', semantic: 'time' },
            datePrecision: { type: [1, 2, 3, 4, 5, null], u: 'exact', semantic: 'code', describe: 'date_prec: 1 the day, 2 within 2–6 days, 3 the week, 4 within 8–30 days or the month, 5 longer' },
            deaths: { type: 'object', semantic: 'count', u: 'exact', describe: 'best estimates by side: { a, b, civilians, unknown }' },
            best: { type: 'integer', unit: '1', semantic: 'count', u: 'none-given', describe: 'the best estimate of deaths; quality.u.best is UCDP\'s low–high interval' },
            low: { type: 'integer', unit: '1', semantic: 'count', u: 'exact', describe: 'the lowest reliable estimate' },
            high: { type: 'integer', unit: '1', semantic: 'count', u: 'exact', describe: 'the highest reliable estimate' },
        },
        quality: {
            assertion: 'reported',
            status: ['preliminary'],
            statusRule: 'every UCDP Candidate event is preliminary: UCDP GED, the yearly release, is the final one',
        },
    },
    'acled.event': {
        describe: 'One ACLED event of political violence, demonstration or strategic development, as ACLED codes it from its sources',
        subject: '`country:<ISO>` of the event, else `acled:<country>`',
        at: 'event_date',
        key: 'acled:<event_id_cnty>:<timestamp of the upload>',
        fields: {
            eventId: { type: 'string', u: 'exact', semantic: 'id', describe: 'event_id_cnty: constant when ACLED updates the event' },
            date: { type: 'date', u: 'exact', semantic: 'time' },
            timePrecision: { type: [1, 2, 3, null], u: 'exact', semantic: 'code', describe: '1 the day, 2 within a week, 3 within a month' },
            disorderType: text('Political violence, Demonstrations, Strategic developments …'),
            eventType: text('Battles, Explosions/Remote violence, Violence against civilians, Protests, Riots, Strategic developments'),
            subEventType: text('Armed clash, Air/drone strike, Attack, Peaceful protest …'),
            actor1: text(null),
            assocActor1: text(null),
            inter1: text('the actor type (State forces, Rebel group …)'),
            actor2: text(null),
            assocActor2: text(null),
            inter2: text(null),
            interaction: text(null),
            civilianTargeting: text(null),
            country: { type: 'string', u: 'exact', semantic: 'text' },
            region: text(null),
            location: location('{ name, admin1, admin2, admin3, lat, lon, precision: geo_precision 1–3 }'),
            sources: { type: 'string[]', u: 'exact', semantic: 'text', describe: 'the sources ACLED names' },
            sourceScale: text(null),
            notes: text('the event\'s description, clipped to 1000 characters'),
            fatalities: { type: 'integer', unit: '1', semantic: 'count', u: 'none-given', describe: 'reported fatalities; ACLED records the most conservative of conflicting reports' },
            tags: { type: 'string[]', u: 'exact', semantic: 'text' },
            uploaded: { type: 'time?', u: 'exact', semantic: 'time', describe: 'timestamp: when ACLED last uploaded the event' },
        },
        quality: { assertion: 'reported' },
    },
    'acled.forecast': {
        describe: 'ACLED CAST: the number of political violence events forecast for a first-level region and a month',
        subject: '`country:<ISO>`, else `acled:<country>`',
        at: 'the first day of the forecast month',
        key: 'acled-cast:<country>:<admin1>:<YYYY-MM>:<timestamp>',
        fields: {
            country: { type: 'string', u: 'exact', semantic: 'text' },
            admin1: text(null),
            month: { type: 'string', u: 'exact', semantic: 'time', describe: 'YYYY-MM' },
            total: { type: 'integer', unit: '1', semantic: 'count', u: 'none-given', describe: 'total_forecast' },
            battles: { type: 'integer?', unit: '1', semantic: 'count', u: 'none-given', describe: 'battles_forecast' },
            explosions: { type: 'integer?', unit: '1', semantic: 'count', u: 'none-given', describe: 'erv_forecast: explosions and remote violence' },
            civilians: { type: 'integer?', unit: '1', semantic: 'count', u: 'none-given', describe: 'vac_forecast: violence against civilians' },
            updated: { type: 'time?', u: 'exact', semantic: 'time' },
        },
        quality: {
            assertion: 'reported',
            status: ['forecast'],
            statusRule: 'every CAST row is a forecast; the observed counts ACLED adds later are not kept here (the events are)',
        },
    },
};
