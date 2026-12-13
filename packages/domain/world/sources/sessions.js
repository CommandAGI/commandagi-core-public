/**
 * US equity market sessions (NYSE and Nasdaq), computed without a clock: a source that publishes one file per session
 * (FINRA's short sale volume) is read one session at a time, and a file that is never published (a holiday) must not
 * be asked for, because a refused request fails the whole read (docs/sources.md § finra-short-volume).
 *
 * The rules are NYSE Rule 7.2's holidays with its weekend rules: a Sunday holiday moves to Monday; a Saturday holiday
 * moves to Friday, except New Year's Day (the exchange does not close on the last trading day of a year). Closings
 * the rules cannot know (a national day of mourning) are listed in UNSCHEDULED; a closing that is missing from that
 * list stops a session-by-session script at that day until it is added.
 */
const UNSCHEDULED = new Set(['2025-01-09']);

const pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));

/** The `n`th `weekday` (0 Sunday … 6 Saturday) of a month; n = -1 is the last. */
function nth(y, m, weekday, n) {
    if (n > 0) {
        const first = utc(y, m, 1).getUTCDay();
        return utc(y, m, 1 + ((weekday - first + 7) % 7) + 7 * (n - 1));
    }
    const last = utc(y, m + 1, 0);
    return utc(y, m, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
}

/** Easter Sunday (Gregorian; the anonymous algorithm). */
function easter(y) {
    const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return utc(y, month, day);
}

function observed(date, { saturdayToFriday = true } = {}) {
    const wd = date.getUTCDay();
    if (wd === 0) return new Date(date.getTime() + 86400000);
    if (wd === 6) return saturdayToFriday ? new Date(date.getTime() - 86400000) : null;
    return date;
}

const cache = new Map();
/** The full-day closings of year `y`, as YYYY-MM-DD. */
export function holidays(y) {
    if (cache.has(y)) return cache.get(y);
    const days = [
        observed(utc(y, 1, 1), { saturdayToFriday: false }),
        nth(y, 1, 1, 3), // Martin Luther King Jr. Day
        nth(y, 2, 1, 3), // Washington's Birthday
        new Date(easter(y).getTime() - 2 * 86400000), // Good Friday
        nth(y, 5, 1, -1), // Memorial Day
        y >= 2022 ? observed(utc(y, 6, 19)) : null, // Juneteenth
        observed(utc(y, 7, 4)),
        nth(y, 9, 1, 1), // Labor Day
        nth(y, 11, 4, 4), // Thanksgiving
        observed(utc(y, 12, 25)),
    ].filter(Boolean).map(iso);
    const set = new Set(days);
    cache.set(y, set);
    return set;
}

/** Whether a YYYY-MM-DD day is a session: a weekday that is neither a holiday nor an unscheduled closing. */
export function isSession(day) {
    const d = new Date(`${day}T00:00:00Z`);
    const wd = d.getUTCDay();
    return wd !== 0 && wd !== 6 && !holidays(d.getUTCFullYear()).has(day) && !UNSCHEDULED.has(day);
}

/** The first session after the day of `isoTime` (strictly after it). */
export function nextSession(isoTime) {
    const t = Date.parse(isoTime);
    if (!Number.isFinite(t)) throw new Error(`sessions: not an ISO time: ${isoTime}`);
    let d = new Date(Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth(), new Date(t).getUTCDate()));
    for (let i = 0; i < 15; i++) {
        d = new Date(d.getTime() + 86400000);
        if (isSession(iso(d))) return iso(d);
    }
    throw new Error(`sessions: no session within 15 days after ${isoTime}`);
}

/** The session on the day of `isoTime`, or the first one after it. */
export function sessionOnOrAfter(isoTime) {
    const day = String(isoTime).slice(0, 10);
    return isSession(day) ? day : nextSession(`${day}T00:00:00Z`);
}
