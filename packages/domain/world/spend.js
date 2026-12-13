/**
 * Spend against limits (docs/spend.md). Every paid account has a month so far and a forecast, read from the provider
 * where it has an API, and zero or more limits declared in the account's `infra/spend/limits.csv`. A limit is one of:
 *
 *   alarm    the provider warns and work goes on (an AWS Budget, a Google Cloud budget). The owner's posture: a limit
 *            says when someone must log in and raise it; work is never held back to stay under one.
 *   cutoff   the provider stops work when it is reached (AWS Settings' project spend limit). It is told earlier,
 *            because reaching it pauses everything that runs in the account.
 *
 * A prepaid account also stops when its balance runs out, so a balance is judged like a cutoff: by the days it lasts at
 * this month's rate. Pure: no network, no files.
 */

export const LIMIT_KINDS = Object.freeze(['alarm', 'cutoff']);

/** The share of a limit at which the owner is told, by kind: a cutoff stops work, so it is told sooner. */
export const TELL_AT = Object.freeze({ alarm: Object.freeze({ near: 0.8, over: 1 }), cutoff: Object.freeze({ watch: 0.5, near: 0.7, over: 0.9 }) });

/** Order of the levels, lowest first; a level is told once a month, and a higher one is told again. */
export const LEVELS = Object.freeze(['ok', 'watch', 'near', 'over']);

/** A prepaid balance is told when it lasts fewer days than this, or runs out before the month ends. */
export const RUNWAY_DAYS = 7;

const DAY = 86_400_000;

/** `YYYY-MM` of `now` (UTC). */
export const monthOf = now => new Date(now).toISOString().slice(0, 7);

/** The first moment of the UTC month of `now`, and of the next one (ms). */
export function monthBounds(now) {
    const d = new Date(now);
    return { start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), end: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) };
}

/** The month's spend at this rate: `mtd` over the share of the month gone by. null when nothing is known. */
export function linearForecast(mtd, now) {
    if (typeof mtd !== 'number' || !Number.isFinite(mtd)) return null;
    const { start, end } = monthBounds(now);
    const gone = Math.max(now - start, DAY / 4);
    return round(mtd * (end - start) / gone);
}

const round = x => Math.round(x * 100) / 100;

/** Parse `limits.csv` (header `service,account,limit_usd,kind,where,reader,key,note`). Every bad row is a problem. */
export function parseLimits(text) {
    const lines = String(text).split('\n').filter(l => l.trim() && !l.startsWith('#'));
    const head = csvRow(lines.shift() ?? '');
    const want = ['service', 'account', 'limit_usd', 'kind', 'where', 'reader', 'key', 'note'];
    if (want.some((w, i) => head[i] !== w)) return { limits: [], problems: [`limits.csv header must be ${want.join(',')}`] };
    const limits = [], problems = [];
    lines.forEach((line, i) => {
        const c = csvRow(line), row = Object.fromEntries(want.map((w, j) => [w, c[j] ?? '']));
        const at = `limits.csv row ${i + 2}`;
        if (!/^[a-z0-9][a-z0-9-]*$/.test(row.service) || !/^[a-z0-9][a-z0-9-]*$/.test(row.account)) return problems.push(`${at}: service and account are lowercase names`);
        if (!/^[a-z0-9][a-z0-9-]*$/.test(row.reader)) return problems.push(`${at}: reader names a reader`);
        const limit = row.limit_usd === '' ? null : Number(row.limit_usd);
        if (limit !== null && !(limit > 0)) return problems.push(`${at}: limit_usd is a positive number, or empty for an account with no limit`);
        if (limit !== null && !LIMIT_KINDS.includes(row.kind)) return problems.push(`${at}: kind is ${LIMIT_KINDS.join(' or ')}`);
        limits.push({ ...row, limit_usd: limit, kind: limit === null ? null : row.kind });
    });
    return { limits, problems };
}

/** One CSV line (quotes with doubled quotes inside). */
export function csvRow(line) {
    const out = [];
    let cell = '', quoted = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quoted) {
            if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
            else if (ch === '"') quoted = false;
            else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { out.push(cell); cell = ''; }
        else cell += ch;
    }
    out.push(cell);
    return out;
}

/** The id of a limit: what a notice names, so it is told once a month per level. */
export const limitId = l => `${l.service}/${l.account}/${l.reader}/${l.limit_usd ?? 'balance'}`;

/**
 * Judge one limit against the reading of its reader. → { id, level, share, basis } where share is the larger of the
 * month so far and the forecast over the limit. An unknown reading is level 'unknown', never 'ok'.
 */
export function judgeLimit(limit, reading) {
    const id = limitId(limit);
    if (!reading || reading.status !== 'read') return { id, level: 'unknown', share: null, basis: null };
    const mtd = reading.values?.mtd_usd, forecast = reading.values?.forecast_usd;
    const basis = typeof forecast === 'number' && (typeof mtd !== 'number' || forecast >= mtd) ? 'forecast' : typeof mtd === 'number' ? 'mtd' : null;
    if (!basis || limit.limit_usd === null) return { id, level: basis ? 'ok' : 'unknown', share: null, basis };
    const share = round(((basis === 'forecast' ? forecast : mtd) / limit.limit_usd) * 1000) / 1000;
    const at = TELL_AT[limit.kind];
    const level = [...LEVELS].reverse().find(l => at[l] !== undefined && share >= at[l]) ?? 'ok';
    return { id, level, share, basis };
}

/**
 * Judge a prepaid balance: the days it lasts at this month's daily rate. → { id, level, days } ('near' when it lasts
 * fewer than RUNWAY_DAYS days or runs out before the month ends, 'over' when it is spent).
 */
export function judgeBalance(limit, reading, now) {
    const id = limitId({ ...limit, limit_usd: null });
    const balance = reading?.values?.balance_usd, mtd = reading?.values?.mtd_usd;
    if (reading?.status !== 'read' || typeof balance !== 'number') return null;
    if (balance <= 0) return { id, level: 'over', days: 0 };
    const { start, end } = monthBounds(now);
    const perDay = typeof mtd === 'number' && mtd > 0 ? mtd / Math.max((now - start) / DAY, 0.25) : 0;
    if (!perDay) return { id, level: 'ok', days: null };
    const days = Math.round((balance / perDay) * 10) / 10;
    const left = (end - now) / DAY;
    return { id, level: days < RUNWAY_DAYS || days < left ? 'near' : 'ok', days };
}

/**
 * The notices to send: every judgement whose level is told and higher than the highest level already told this
 * month for its limit (`told`: { [id]: level }).
 */
export function noticesOf(judgements, told = {}) {
    const rank = l => LEVELS.indexOf(l);
    return judgements.filter(j => j && rank(j.level) > 0 && rank(j.level) > rank(told[j.id] ?? 'ok'));
}

/**
 * The notices for limits the watch cannot read. Reading a limit is the watch's whole job, so a limit with no reading
 * is told once a month, as its own id (`unread/<limit id>`, level 'unread'), apart from the level ranks. Not told: a
 * row whose reader is in `except` (`none`: no reader exists, the row says so; a reader a person fills, which has no
 * note yet: nothing failed, the owner reads the page), and a limit with no amount (a balance).
 */
export function unreadOf(entries, told = {}, except = []) {
    return entries
        .filter(({ row, judgement }) => judgement.level === 'unknown' && row.limit_usd !== null && !except.includes(row.reader) && !told[`unread/${judgement.id}`])
        .map(({ judgement }) => ({ id: `unread/${judgement.id}`, level: 'unread', of: judgement.id }));
}

const usd = x => (typeof x === 'number' ? `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'unknown');

/** The owner's words for one notice: what, how near, and what to do. */
export function noticeText(j, limit, reading) {
    const who = `${limit.service}/${limit.account}`;
    if (j.level === 'unread')
        return {
            title: `${who}: the watch cannot read the ${usd(limit.limit_usd)} ${limit.kind}`,
            body: `Reason: ${reading?.why ?? 'no reading'}. Until it reads, a ${limit.kind === 'cutoff' ? 'hard cutoff could be reached' : 'limit could be passed'} unwatched. Fix the key or the reader (${limit.reader}); the limit is at ${limit.where}.`,
        };
    if (j.days !== undefined)
        return {
            title: j.level === 'over' ? `${who}: the prepaid balance is spent` : `${who}: the balance lasts about ${j.days} days`,
            body: `Balance ${usd(reading.values.balance_usd)}, spent this month ${usd(reading.values.mtd_usd)}. When it is spent the provider refuses calls. Top it up (${limit.where}).`,
        };
    const pct = `${Math.round(j.share * 100)}%`;
    const what = limit.kind === 'cutoff' ? 'a hard cutoff: the provider stops work when it is reached' : 'an alarm: nothing stops';
    return {
        title: `${who}: ${j.basis === 'forecast' ? 'forecast' : 'spend'} at ${pct} of the ${usd(limit.limit_usd)} ${limit.kind}`,
        body: `This month ${usd(reading.values.mtd_usd)}, forecast ${usd(reading.values.forecast_usd)} (${reading.source}). The limit is ${what}. Raise it at ${limit.where} if the spend is expected.`,
    };
}

/** The share of a cutoff the forecast is brought back to by the raise the owner is asked for (its 'near' level). */
const RAISE_TO = TELL_AT.cutoff.near;

/**
 * Whether a judgement blocks work, and the dollars needed to unblock it. A blocking limit is a cutoff at 'over' (the
 * provider stops work at it) or a prepaid balance that is spent (the provider refuses calls). An alarm never blocks:
 * limits are alarms (docs/spend.md), so a `kind: alarm` limit is never phoned. → { needUsd, why } or null.
 * `needUsd` is null when the reading gives no figure to compute it from.
 */
export function blockingOf(j, limit, reading) {
    if (!j || j.level !== 'over') return null;
    const mtd = reading?.values?.mtd_usd, forecast = reading?.values?.forecast_usd;
    if (j.days !== undefined)
        return { needUsd: typeof forecast === 'number' && typeof mtd === 'number' ? Math.max(Math.ceil(forecast - mtd), 1) : null, why: 'the prepaid balance is spent' };
    if (limit.kind !== 'cutoff' || limit.limit_usd === null) return null;
    const peak = Math.max(...[mtd, forecast].filter(x => typeof x === 'number'), -Infinity);
    return { needUsd: Number.isFinite(peak) ? Math.max(Math.ceil(peak / RAISE_TO - limit.limit_usd), 1) : null, why: 'the hard cutoff is reached' };
}

/** The words of the text and of the spoken call (English; the call repeats what the text said). */
export function alarmText(limit, need) {
    const amount = need.needUsd === null ? 'an amount the watch cannot compute' : `about ${usd(need.needUsd)}`;
    return `CommandAGI spend alarm. Account ${limit.account}, provider ${limit.service}: ${need.why}, and work is blocked. Needed: ${amount}. Raise it at ${limit.where}.`;
}
