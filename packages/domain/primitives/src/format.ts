/**
 * THE ONE PLACE A DATE, A NUMBER, OR A PRICE BECOMES TEXT.
 *
 * See [.old/docs/product/I18N.md §4](../../../../.old/docs/product/I18N.md). This module exists because the
 * alternative — `value.toLocaleString()` — is not a formatting call at all. It is a call that silently
 * reads a locale and a timezone out of the *ambient environment*, and on a Cloudflare Worker that
 * environment is UTC with an ICU default of `en-US`. So `toLocaleString()` in a server component
 * renders US month/day order in Berlin and yesterday's date in Tokyo, for English users, today. That
 * is why §4 calls this "the part that is already broken" and why it ships before a single string is
 * translated: it is a bug fix that happens to be i18n groundwork, not the other way round.
 *
 * ## The rule this module enforces by its own signature
 *
 * **Every function requires an explicit {@link FormatContext}. There is no default.** Not `"en-US"`,
 * not `undefined` (which means "ambient", the bug), not a module-level "current locale" someone sets
 * at startup. A caller that does not have a locale in scope must thread one in, and the type error is
 * the whole point — it names, at compile time, every place in the tree where we do not yet know who
 * we are rendering for. A default here would convert all of those into silent wrong answers, which is
 * exactly the state we are leaving. `eslint.config.mjs` bans the bare `toLocale*` methods outside
 * this file so the escape hatch closes behind us.
 *
 * ## Why one context object rather than two parameters
 *
 * `formatNumber` has no use for a timezone. Taking one anyway is deliberate: the locale and the
 * timezone are resolved together, from the same user row and the same request (`lib/locale.ts`), and
 * they travel together through props, context, and function arguments. Two parameters means every
 * intermediate component in a five-deep chain grows two props instead of one, and it means a call site
 * can thread the locale and forget the timezone — which is the harder half to notice, because a wrong
 * timezone is only wrong for part of the day.
 *
 * ## Why this lives in `@commandagi/core` and not in `deployments/platform/cloudflare/web-app-worker/src/lib`
 *
 * It shipped in `deployments/platform/cloudflare/web-app-worker/src/lib/format.ts` (I18N §4) because every one of the ~196 sweep call sites
 * was in `deployments/platform/cloudflare/web-app-worker`. Phase 8 is the editor packages, and each of those is a separate repo that depends
 * on `@commandagi/appkit-ui` (or, for `shell-core`, on this package) and **not** on `deployments/platform/cloudflare/web-app-worker` — so a
 * submodule cannot import `@/lib/format` at all. There were two ways out of that:
 *
 *   1. **Move the pure core down to a package everybody already depends on** (this file), and make
 *      `deployments/platform/cloudflare/web-app-worker/src/lib/format.ts` a re-export so its ~196 call sites and its 37 tests are untouched.
 *   2. Expose only *formatted strings* through the UI kit's host registry, leaving the implementation
 *      in `deployments/platform/cloudflare/web-app-worker`.
 *
 * (1), because (2) grows the injected host surface by one method per formatter and by one more every
 * time this file gains a preset — and `shell-core` has no UI kit to inject into, so (2) would have
 * needed a second mechanism for it. The cost of (1) is that `deployments/platform/cloudflare/web-app-worker/src/lib/format.ts` is now a file
 * that only re-exports, which reads like indirection until you know why; that comment is on it.
 *
 * The *resolved viewer* still cannot come from here — it comes from a request, and this package has no
 * request. Editors get it from `@commandagi/appkit-ui/host`'s injectable registry
 * (`formatContext()`), which deployments/platform/cloudflare/web-app-worker's `EditorHost` publishes. This file keeps its no-default
 * signature on both sides of that seam.
 */

/**
 * A resolved viewer. Produced by `lib/locale.ts` on the server and carried to client components by
 * `FormattingProvider`; never constructed ad hoc at a call site.
 *
 * `locale` is a BCP-47 tag and `timeZone` an IANA zone name. Both are already resolved — this type
 * has no notion of "unset", because the resolution chain (I18N §3) is responsible for turning a NULL
 * `users.locale` into an actual tag before anything gets here.
 */
export interface FormatContext {
  readonly locale: string;
  readonly timeZone: string;
}

/**
 * The invariant currency. We bill in dollars and a credit is a dollar-denominated internal unit
 * (I18N §4, [BILLING](../../../docs/product/BILLING.md)), so only the *rendering* of an amount is
 * localized — `$1,234.00` in `en`, `1234,00 US$` in `es`. Nobody reading this module should be able to
 * pass a different currency code, because doing so would be a pricing decision with tax and Stripe
 * consequences wearing the costume of a formatting argument.
 */
const CURRENCY = "USD";

/**
 * `Intl.*Format` construction is the expensive part (ICU pattern compilation); formatting through an
 * existing instance is cheap. With ~220 converted call sites, many of them inside list rows that
 * render per item, the same three or four (locale, zone, options) combinations recur constantly — so
 * they are memoized on a plain module-level Map.
 *
 * Unbounded is correct rather than lazy: the key space is the product of the *supported* locale set
 * (three, per §2a), the viewer's zone, and the option shapes literally written in this file. It is
 * bounded by the source, not by user input, so there is nothing for a request to grow without limit.
 * The one thing that would break that is accepting caller-supplied option objects with arbitrary
 * fields — which is why the public API takes named presets instead (see {@link DateStyle}).
 *
 * The keys join their parts with `\u0000` because NUL cannot occur in a BCP-47 tag, an IANA zone name,
 * or `JSON.stringify` output, so no two distinct (locale, zone, options) triples can collide — which a
 * space separator cannot promise as cheaply. Written as the ESCAPE, never as a raw byte: a raw NUL makes
 * git and grep treat the whole file as binary, so `git diff` shows nothing and a search for anything in
 * it silently returns no results. This file shipped with four raw ones and `make check-nul-bytes`
 * caught it (docs/operations/ENGINEERING_LESSONS.md — "an empty search is not evidence of absence").
 */
const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const numberFormatters = new Map<string, Intl.NumberFormat>();
const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>();

function dateFormatter(
  ctx: FormatContext,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${ctx.locale}\u0000${ctx.timeZone}\u0000${JSON.stringify(options)}`;
  let f = dateFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(ctx.locale, { timeZone: ctx.timeZone, ...options });
    dateFormatters.set(key, f);
  }
  return f;
}

function numberFormatter(ctx: FormatContext, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${ctx.locale}\u0000${JSON.stringify(options)}`;
  let f = numberFormatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(ctx.locale, options);
    numberFormatters.set(key, f);
  }
  return f;
}

function relativeFormatter(
  ctx: FormatContext,
  numeric: "auto" | "always",
): Intl.RelativeTimeFormat {
  const key = `${ctx.locale}\u0000${numeric}`;
  let f = relativeFormatters.get(key);
  if (!f) {
    f = new Intl.RelativeTimeFormat(ctx.locale, { numeric });
    relativeFormatters.set(key, f);
  }
  return f;
}

// ── Dates ───────────────────────────────────────────────────────────────────────────────────────

/**
 * The date/time shapes this app actually renders, named rather than spelled.
 *
 * A named set instead of pass-through `Intl.DateTimeFormatOptions` for two reasons. It keeps the
 * formatter cache's key space bounded by this file (see above). And more importantly it is the thing
 * that makes the sweep of §4 an *improvement* rather than a translation: the 45 `toLocaleDateString`
 * sites in the tree spell at least a dozen near-identical option bags, and reading them side by side
 * they are all trying to be one of these six. Presets mean a design change to "how a timestamp looks
 * in a list row" is one edit here, not a grep.
 *
 * - `date` — 11 Aug 2026. The default for anything older than today.
 * - `dateShort` — 11 Aug. Dense lists where the year is implied by context.
 * - `dateLong` — 11 August 2026. Prose, legal text, invoices.
 * - `time` — 1:07 PM. Same-day timestamps.
 * - `dateTime` — 11 Aug 2026, 1:07 PM. Audit rows, event logs.
 * - `monthYear` — August 2026. Billing periods, chart axes.
 * - `dateTimeZoned` — 11 Aug, 1:07 PM UTC. See {@link inUtc}: for a timestamp shown in a fixed zone
 *   rather than the viewer's, the zone has to be *on the page* or the reader cannot tell which it is.
 *
 * The last five were added AFTER the sweep, and the reason is worth recording because it is the only
 * honest way to choose a preset set. The first seven were picked by reading the option bags already in
 * the tree. Then four independent passes over ~196 call sites each reported the *same* four gaps —
 * a short month, a bare day-of-month, a weekday-bearing date, and (below) more than three fraction
 * digits — and each had built its own local `Intl` to work around them. Four people reaching for the
 * same missing thing is evidence; one person's guess about what a preset set should contain is not.
 *
 * - `monthShort` / `monthYearShort` — Aug / Aug 2026. A chart or timeline axis, where `monthYear`
 *   spells the month in full and the labels collide at tick width.
 * - `dayOfMonth` — 14. Same axis, day granularity.
 * - `weekdayDate` — Mon, 11 Aug 2026. A calendar entry or an expanded message header, where the
 *   weekday is the part a human actually navigates by. Two call sites *dropped* the weekday during the
 *   sweep rather than invent a preset, which was the right call at the time and is now unnecessary.
 * - `weekdayShort` — Mon. A calendar grid's column heading.
 * - `weekdayLong` — Monday. A section heading in a day or week view, where there is room for it and the
 *   abbreviation reads as clipped. Added after the sweep downgraded one such heading to `weekdayShort`
 *   for want of this preset — a small regression, but the kind that is never noticed and never undone.
 */
export type DateStyle =
  | "date"
  | "dateShort"
  | "dateLong"
  | "time"
  | "dateTime"
  | "monthYear"
  | "dateTimeZoned"
  | "monthShort"
  | "monthYearShort"
  | "dayOfMonth"
  | "weekdayDate"
  | "weekdayShort"
  | "weekdayLong";

const DATE_STYLES: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  date: { year: "numeric", month: "short", day: "numeric" },
  dateShort: { month: "short", day: "numeric" },
  dateLong: { year: "numeric", month: "long", day: "numeric" },
  time: { hour: "numeric", minute: "2-digit" },
  dateTime: { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  monthYear: { year: "numeric", month: "long" },
  dateTimeZoned: {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  },
  // ── The four the sweep proved were missing (see the note below) ──
  monthShort: { month: "short" },
  monthYearShort: { year: "numeric", month: "short" },
  dayOfMonth: { day: "numeric" },
  weekdayDate: { weekday: "short", year: "numeric", month: "short", day: "numeric" },
  weekdayShort: { weekday: "short" },
  weekdayLong: { weekday: "long" },
};

/**
 * THE SAME LOCALE, PINNED TO UTC — for a timestamp that is a property of the RECORD rather than of
 * the viewer.
 *
 * The distinction is real and this repo has both kinds. A thread's "started 3 minutes ago" belongs in
 * the reader's zone; a reserve attestation, a status-page incident, and a blog post's publication date
 * do not — those are auditable facts, and rendering one in the reader's zone means two readers
 * comparing notes disagree about when it happened. So the LOCALE follows the viewer (a Spanish reader
 * should read "11 de agosto") while the ZONE stays fixed.
 *
 * Existing as a named function rather than as an inline `{ locale: ctx.locale, timeZone: "UTC" }` is
 * the whole point: the inline version is indistinguishable from someone forgetting to thread the
 * viewer's zone, and reviewers cannot tell a deliberate pin from a bug. Pair it with the
 * `dateTimeZoned` style so the reader sees which zone they are being shown.
 */
export function inUtc(ctx: FormatContext): FormatContext {
  return { locale: ctx.locale, timeZone: "UTC" };
}

/**
 * Anything we are willing to call a moment in time: a `Date`, an ISO-8601 string, or epoch
 * milliseconds. The tree stores timestamps as all three (D1 integers, JSON ISO strings, JS Dates),
 * and making every call site normalize first is how a `new Date(undefined)` ends up rendered as
 * "Invalid Date" in production.
 */
export type DateInput = Date | string | number;

/**
 * Returns `null` — not `NaN`, not the epoch, not a throw — for an input that is not a real instant.
 *
 * The choice matters because the most common bad input here is a legitimately absent one: a
 * `completedAt` on a thread that has not completed, arriving as `null` through an API type that says
 * `number | null`. Throwing would take down a page over a missing optional field; returning the epoch
 * would render "1 Jan 1970" and look like data. `null` forces the caller to write the empty state,
 * and `formatDate` turns it into an em dash by default so a forgotten one is visibly blank rather
 * than visibly wrong.
 */
function toDate(value: DateInput): Date | null {
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Format an instant in the viewer's locale and timezone.
 *
 * @param value  A `Date`, ISO string, or epoch ms. `null`/`undefined`/unparseable → `fallback`.
 * @param ctx    The resolved viewer. Required; there is no ambient default (see the module note).
 * @param style  One of {@link DateStyle}. Defaults to `"date"`.
 * @param fallback What to render when `value` is not an instant. Defaults to an em dash.
 */
export function formatDate(
  value: DateInput | null | undefined,
  ctx: FormatContext,
  style: DateStyle = "date",
  fallback = "—",
): string {
  if (value === null || value === undefined) return fallback;
  const d = toDate(value);
  if (!d) return fallback;
  return dateFormatter(ctx, DATE_STYLES[style]).format(d);
}

// ── Numbers ─────────────────────────────────────────────────────────────────────────────────────

/**
 * How many fraction digits, named the two ways this codebase actually wants them.
 *
 * `integer` is not "0 decimals" — it is "this quantity has no fractional part at all" (a credit
 * count, a request count, a byte count), and the distinction shows up the day a rounding change is
 * needed. `decimal` pins exactly two, for rates and percentages where a value that lands on a whole
 * number must still read as `4.00` so a column of them stays aligned. `auto` is Intl's own default
 * (up to three fraction digits, trailing zeros dropped) and is right for a value whose precision is
 * genuinely variable.
 */
export type NumberStyle = "integer" | "decimal" | "auto";

const NUMBER_STYLES: Record<NumberStyle, Intl.NumberFormatOptions> = {
  integer: { maximumFractionDigits: 0 },
  decimal: { minimumFractionDigits: 2, maximumFractionDigits: 2 },
  auto: {},
};

/**
 * Format a number in the viewer's locale — the grouping separator and the decimal mark are the whole
 * point (`1,234.5` in `en`, `1.234,5` in `es`).
 *
 * Non-finite input (`NaN`, `Infinity`, `null`) renders `fallback` rather than the string "NaN". Same
 * reasoning as {@link formatDate}: the usual cause is an absent value or a division by a zero
 * denominator on an empty dataset, and "NaN" in a UI is a bug report from a user rather than from us.
 */
export function formatNumber(
  value: number | null | undefined,
  ctx: FormatContext,
  style: NumberStyle = "auto",
  fallback = "—",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  return numberFormatter(ctx, NUMBER_STYLES[style]).format(value);
}

/**
 * A large plain count abbreviated to fit a small space (`1.2K` in `en`) — a like/view count beside a
 * name, not a byte size. Uses `Intl.NumberFormat`'s `notation:"compact"` directly: unlike
 * {@link formatBytes}, there is no competing binary-unit convention here for a plain count to disagree
 * with, so the locale's own compact grouping (`1.2万` in `zh`, not an English "k"/"m" suffix) is exactly
 * right rather than a hazard.
 */
export function formatCompactCount(
  value: number | null | undefined,
  ctx: FormatContext,
  fallback = "—",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  return numberFormatter(ctx, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

/**
 * A number at an EXACT fraction-digit count, for the cases the three {@link NumberStyle}s cannot reach.
 *
 * The sweep found two, from opposite ends, and both were silently wrong under `formatNumber`:
 *
 * - **A crypto quantity needs 8 digits.** `auto` caps at three, so `0.00000001` BTC renders as `"0"` —
 *   a holding displayed as nothing. That is not a rounding difference, it is a balance the user cannot
 *   see.
 * - **A rate needs exactly one.** `decimal` pins two and `auto` drops a trailing zero, so `4.0`
 *   credits/min becomes `"4"` and a column of rates stops aligning.
 *
 * Kept separate from `formatNumber` rather than added as a fourth style, because a *number* of digits is
 * an argument and not a name — enumerating `oneDecimal`/`fourDecimal`/`eightDecimal` as presets would
 * grow the set forever and still miss the next one. `digits` is clamped to Intl's legal 0–20 so a
 * caller's arithmetic cannot turn a display bug into a thrown `RangeError` in a leaf component.
 */
export function formatDecimal(
  value: number | null | undefined,
  ctx: FormatContext,
  digits: number,
  fallback = "—",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  const d = Math.min(20, Math.max(0, Math.trunc(digits)));
  return numberFormatter(ctx, {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  }).format(value);
}

/**
 * A number with *at most* `digits` fraction digits — trailing zeros dropped.
 *
 * The other half of the pair, and the distinction matters: `formatDecimal(1.5, ctx, 4)` is `"1.5000"`
 * (a ledger column) while `formatMaxDecimal(1.5, ctx, 4)` is `"1.5"` (a readout where the precision is
 * a ceiling, not a promise). Several sweep sites wanted the second and had to hand-roll it because
 * `auto`'s ceiling of 3 was too low.
 */
export function formatMaxDecimal(
  value: number | null | undefined,
  ctx: FormatContext,
  digits: number,
  fallback = "—",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return fallback;
  return numberFormatter(ctx, {
    maximumFractionDigits: Math.min(20, Math.max(0, Math.trunc(digits))),
  }).format(value);
}

/**
 * Format a byte count with a binary-ish unit, localizing the number but not the unit.
 *
 * Present because 20-odd call sites hand-rolled this next to a `toLocaleString()`, each with its own
 * threshold and its own unit list. `Intl.NumberFormat`'s `notation: "compact"` is deliberately NOT
 * used: it produces "1.2K" for 1200 *bytes*, which is decimal-K and disagrees with every other size
 * readout a developer sees.
 */
export function formatBytes(
  value: number | null | undefined,
  ctx: FormatContext,
  fallback = "—",
): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0)
    return fallback;
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let n = value;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u += 1;
  }
  // Whole bytes read as "512 B", never "512.0 B"; everything scaled gets one decimal.
  const digits = u === 0 ? 0 : n >= 100 ? 0 : 1;
  const text = numberFormatter(ctx, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
  return `${text} ${units[u]}`;
}

/**
 * Format a 0–1 ratio as a percentage in the viewer's locale (`87%`, `87 %` in `fr`).
 *
 * Takes a RATIO, not an already-multiplied number, because that is what `Intl`'s `style: "percent"`
 * takes and because half the hand-rolled sites in the tree multiplied by 100 and half did not.
 */
export function formatPercent(
  ratio: number | null | undefined,
  ctx: FormatContext,
  fractionDigits = 0,
  fallback = "—",
): string {
  if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return fallback;
  return numberFormatter(ctx, {
    style: "percent",
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(ratio);
}

// ── Currency ────────────────────────────────────────────────────────────────────────────────────

/**
 * Format a USD amount in the viewer's locale. **The currency is always USD** ({@link CURRENCY}) —
 * this function localizes the rendering of a dollar amount and never converts one.
 *
 * @param usd    The amount **in dollars**, not cents. Cents are a Stripe representation; converting
 *               at the boundary rather than here means a call site cannot get the factor wrong
 *               invisibly (it would be off by 100, which is loud).
 * @param cents  Precision. `false` (the default) shows a whole dollar amount as `$40` and a fractional
 *               one as `$39.99` — what every price on the marketing pages already does by hand, and
 *               right for prices. `true` always shows two digits, for a ledger amount or a column that
 *               must stay aligned. `"whole"` ROUNDS to whole dollars, for a headline figure where cents
 *               are noise (a reserve balance, a total spend) — that one is a different operation, not
 *               just a different display, which is why it is named rather than implied.
 *
 *               The `boolean | "whole"` union is admittedly not the prettiest signature. It is this way
 *               because the boolean shipped first and ~190 call sites were converted against it; a
 *               three-value enum would have been marginally cleaner to read and not worth re-touching
 *               every one of them to get.
 */
/** ISO currency scale, without rendering a price. An unknown/malformed currency is not a quote. */
export function currencyMinorDigits(currency: string): number | null {
  const code = currency.toUpperCase();
  if (!/^[A-Z]{3}$/.test(code) || !Intl.supportedValuesOf("currency").includes(code)) return null;
  return (
    numberFormatter(
      { locale: "en", timeZone: "UTC" },
      { style: "currency", currency: code },
    ).resolvedOptions().maximumFractionDigits ?? null
  );
}

/**
 * Format an amount IN A STATED CURRENCY, in the viewer's locale.
 *
 * {@link formatCurrency} is the platform's own money — always USD, because credits are — and it is
 * right for every price this platform sets. This one is for a price SOMEBODY ELSE set: a distributor's
 * unit price, denominated in whatever they published it in.
 *
 * It exists because the alternative was printing the bare number. A federated marketplace merges a
 * platform listing rendered `$12.00` with an observed distributor price rendered `0.0234 each`, and
 * two tiles side by side like that identify their sources at a glance — the implementation leaking
 * into the product, which is the one thing the federation's shape exists to prevent. A bare number is
 * also a quantity of unknown denomination presented as a price, and it is the ambient-locale bug
 * (.old/docs/product/I18N.md §4) in the one place a reader cannot detect it.
 *
 * `maxFractionDigits` defaults to FOUR, not two, and that is the reason this is not a one-line wrapper:
 * a passive component costs $0.0234 each, and rounding that to `$0.02` is a 15% error printed as a
 * price. Two digits is the MINIMUM, so a whole-dollar amount still reads `$12.00` beside its neighbours.
 *
 * ## THE TWO ABSENCES ARE `fallback`; A STATED-BUT-UNRENDERABLE DENOMINATION THROWS
 *
 * "There is no amount" and "the source stated no denomination" are real, expected states of a
 * federated offer, and a display renders them as {@link fallback}. A CODE THAT IS PRESENT AND CANNOT
 * BE RENDERED is neither: it is a source stating a denomination this runtime does not accept, and it
 * used to come back as the same em-dash — so a price we FAILED to render was indistinguishable on the
 * tile from a price nobody denominated, which is exactly the distinction the `currency` field was
 * added to make. A refusal names what failed; a silent nearest fit is this repo's alarm word.
 *
 * The throw is not a stack trace on a marketplace tile in practice: ICU accepts any well-formed
 * three-letter code and formats an unknown one with the code as its own symbol, so the only inputs
 * that reach it are malformed data (`"US$"`, `"dollars"`, `"usd "` with an inner space) — a defect in
 * whatever wrote the row, which is a thing to fix rather than to draw.
 */
export function formatMoney(
  amount: number | null | undefined,
  currency: string | null | undefined,
  ctx: FormatContext,
  maxFractionDigits = 4,
  fallback = "—",
): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return fallback;
  const code = currency?.trim().toUpperCase();
  // NO DENOMINATION STATED. An expected state of an offer, and the caller renders it as such.
  if (code === undefined || code === "") return fallback;
  if (!/^[A-Z]{3}$/.test(code))
    throw new Error(
      `formatMoney: ${JSON.stringify(currency)} is not an ISO 4217 code, and an amount of unknown ` +
        `denomination is not a price. Fix the source that stated it; do not print a dash, which reads ` +
        `as "nobody denominated this".`,
    );
  return numberFormatter(ctx, {
    style: "currency",
    currency: code,
    minimumFractionDigits: 2,
    maximumFractionDigits: Math.max(2, maxFractionDigits),
  }).format(amount);
}

export function formatCurrency(
  usd: number | null | undefined,
  ctx: FormatContext,
  cents: boolean | "whole" = false,
  fallback = "—",
): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd)) return fallback;
  const digits = cents === "whole" ? 0 : cents || usd % 1 !== 0 ? 2 : 0;
  return numberFormatter(ctx, {
    style: "currency",
    currency: CURRENCY,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(usd);
}

// ── Relative time ───────────────────────────────────────────────────────────────────────────────

/**
 * Thresholds for choosing the unit in {@link formatRelative}, largest-first.
 *
 * Months and years are approximated (30.44 and 365.25 days) on purpose. `Intl.RelativeTimeFormat`
 * formats a *count* of a unit and has no calendar knowledge, so "2 months ago" is inherently a
 * rounding of a duration — the alternative is calendar arithmetic that produces "1 month ago" for
 * both 29 and 59 days depending on which month you are standing in, which is worse.
 */
const RELATIVE_UNITS: readonly (readonly [Intl.RelativeTimeFormatUnit, number])[] = [
  ["year", 1000 * 60 * 60 * 24 * 365.25],
  ["month", 1000 * 60 * 60 * 24 * 30.44],
  ["week", 1000 * 60 * 60 * 24 * 7],
  ["day", 1000 * 60 * 60 * 24],
  ["hour", 1000 * 60 * 60],
  ["minute", 1000 * 60],
  ["second", 1000],
];

/**
 * "3 minutes ago" / "in 2 days", in the viewer's locale.
 *
 * @param value The instant being described.
 * @param ctx   The resolved viewer.
 * @param now   The instant to describe it relative to. **Explicit, and defaulted to `Date.now()`
 *              only for convenience at render time.** Pass it in any code path that is tested, or in
 *              any server render whose output is cached — a cached "2 minutes ago" is a lie that gets
 *              staler every minute it is served, and it is the one failure mode of this function.
 * @param numeric `"auto"` (the default) lets the locale say "yesterday" instead of "1 day ago", which
 *              is what a human writes. Pass `"always"` for a column where every row must read the
 *              same way.
 */
export function formatRelative(
  value: DateInput | null | undefined,
  ctx: FormatContext,
  now: DateInput = Date.now(),
  numeric: "auto" | "always" = "auto",
  fallback = "—",
): string {
  if (value === null || value === undefined) return fallback;
  const then = toDate(value);
  const base = toDate(now);
  if (!then || !base) return fallback;

  const deltaMs = then.getTime() - base.getTime();
  const abs = Math.abs(deltaMs);

  // Under a second is "now", not "in 0 seconds" — the sub-second case is otherwise the only one that
  // reads as a bug, because it appears the instant after a user's own action.
  if (abs < 1000) return relativeFormatter(ctx, numeric).format(0, "second");

  for (const [unit, ms] of RELATIVE_UNITS) {
    if (abs >= ms) {
      // Truncate rather than round: 89 minutes is "1 hour ago", not "2 hours ago". Rounding up reads
      // as the app knowing less than it does, and it can put a future-facing value in the past.
      const count = Math.trunc(deltaMs / ms);
      return relativeFormatter(ctx, numeric).format(count, unit);
    }
  }
  return relativeFormatter(ctx, numeric).format(0, "second");
}

/**
 * A duration in seconds as a compact `1h 5m` / `5m 30s` / `45s`.
 *
 * Not `Intl`-backed and deliberately not localized beyond its digits: `Intl.DurationFormat` is not
 * available in workerd, and the alternative (`RelativeTimeFormat` per component) produces "1 hour
 * 5 minutes" which does not fit the places this is used — capacity meters, session lengths, and table
 * cells. The unit letters are the one piece of English here; §1a covers them when the app shell is
 * translated (Phase 6) and they become message keys then, not now.
 */
export function formatDuration(
  seconds: number | null | undefined,
  ctx: FormatContext,
  fallback = "—",
): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return fallback;
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const n = (v: number) => numberFormatter(ctx, NUMBER_STYLES.integer).format(v);
  if (h > 0) return m > 0 ? `${n(h)}h ${n(m)}m` : `${n(h)}h`;
  if (m > 0) return s > 0 ? `${n(m)}m ${n(s)}s` : `${n(m)}m`;
  return `${n(s)}s`;
}

// ── Lists ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Join items the way the locale joins them — `a, b and c` in `en-GB`, `a, b y c` in `es`, `a、b、c`
 * in `zh-Hans` (no spaces, an ideographic comma, and no conjunction at all).
 *
 * Here because `.join(", ")` is the single most common way a translated UI still reads as machine
 * output: the strings are all in Chinese and the punctuation between them is still American.
 */
export function formatList(
  items: readonly string[],
  ctx: FormatContext,
  type: "conjunction" | "disjunction" = "conjunction",
): string {
  return new Intl.ListFormat(ctx.locale, { style: "long", type }).format(items);
}

// ── Resolving a viewer from a row ────────────────────────────────────────────────────────────────

/**
 * The zone to fall back to when we genuinely do not know the viewer's.
 *
 * UTC, **not the host's zone**. On workerd those are the same; on the Electron desktop build's embedded
 * Node server they are not, so a default of "whatever the process thinks" is a bug that reproduces on
 * exactly one deploy target — the worst kind to be handed.
 */
const FALLBACK_TIME_ZONE = "UTC";

/**
 * Is this a zone `Intl` will accept?
 *
 * Asked of `Intl` rather than checked against a table, because the zones the runtime knows are exactly
 * the zones that will not throw at format time and nothing else is the right oracle. A value that passes
 * here cannot produce a `RangeError` later — which matters because that error would be thrown at render
 * time, inside a leaf component, on every page the user opens.
 */
function isValidTimeZone(tz: string | null | undefined): boolean {
  if (!tz) return false;
  try {
    // The locale is genuinely irrelevant: nothing is formatted, the constructor is called purely for its
    // throw. Passing a viewer's locale would imply this validation depends on who is asking; it does not.
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * A {@link FormatContext} from a USER ROW — for the paths that have no request to read.
 *
 * This is [.old/docs/product/I18N.md](../../../../.old/docs/product/I18N.md) §9's Phase 7 trap made into a function:
 * *"an email sent from a cron trigger or a Durable Object has no `Accept-Language` and no request. The
 * recipient's locale must be read from their user row at send time, which means every send path takes a
 * user id, not just an address."*
 *
 * ## Why it lives in core rather than in the web app
 *
 * It was written in `deployments/platform/cloudflare/web-app-worker/src/lib/locale.ts`, which imports `next/headers`, React's `cache` and the
 * web app's routing module — so a Worker could not reach it, and Phase 7 reimplemented the identical
 * contract in `deployments/platform/cloudflare/api-worker/src/i18n/recipient.ts` because it had to. Two copies of "how do we decide who we
 * are formatting for" is the same defect as the two copies of the locale SET that preceded it
 * (`ui-locale.ts`): they diverge silently and in one direction, and the symptom shows up nowhere near
 * the cause. It needs nothing from Next and both apps need it, exactly as `format.ts` itself did.
 *
 * ## An absent preference is not a preference for English
 *
 * A `null` locale means UNSET, and this function turns it into the source language — a *stated* fallback
 * (§2a), not a guess. What it deliberately does not do is reach for an ambient signal: no
 * `Accept-Language`, no `cf-timezone`, no `Intl` default. For a background send there is no request that
 * belongs to the recipient, and the one in flight belongs to somebody else — the admin who pressed the
 * button, or our own BFF. A guess from the wrong person's headers is worse than English, because English
 * is at least falsifiable: the recipient can tell it was not personalized.
 *
 * @param user A row-shaped object. `locale` is validated against the supported set; `timezone` against
 *             `Intl`. Both are validated INDEPENDENTLY, so a bad zone cannot cost you a good locale.
 * @param isSupportedLocale Predicate for the supported set. Injected rather than imported so this module
 *             stays free of the locale table — `format.ts` is about turning values into text, and a
 *             dependency on which languages the product ships would make it about product scope too.
 *             Callers pass `isUiLocale` from `./ui-locale`.
 * @param defaultLocale The source language to fall back to (`DEFAULT_UI_LOCALE`).
 */
export function formatContextFor(
  user: { locale?: string | null; timezone?: string | null } | null | undefined,
  isSupportedLocale: (value: string | null | undefined) => boolean,
  defaultLocale: string,
): FormatContext {
  const locale = isSupportedLocale(user?.locale) ? (user!.locale as string) : defaultLocale;
  const timeZone = isValidTimeZone(user?.timezone)
    ? (user!.timezone as string)
    : FALLBACK_TIME_ZONE;
  return { locale, timeZone };
}
