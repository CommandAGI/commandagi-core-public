/**
 * A share class's symbol in one spelling: publishers write Berkshire's B shares `BRK.B` (SEC), `BRK/B` (FINRA) or
 * `BRK-B` (our blueprints). Matching compares this form; a record keeps the publisher's own spelling in its data and
 * the script's spelling in its `about`.
 */
export function symbolKey(symbol) {
    return String(symbol ?? '').trim().toUpperCase().replace(/[./-]/g, '/');
}

/** The params' symbols by their `symbolKey`, each to the spelling the script gave. */
export function symbolIndex(symbols) {
    return new Map((symbols ?? []).map(s => [symbolKey(s), String(s).trim().toUpperCase()]));
}
