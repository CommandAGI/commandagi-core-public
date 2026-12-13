/**
 * The contact address a polite reader names: crates.io's crawler policy and PyPI ask for one in the User-Agent,
 * Crossref's polite pool as `mailto` (docs/sources.md § software, security and the scholarly graph). The platform holds
 * one already: the address in its SEC user agent (`sec.USER_AGENT`, "<name> <address>", which the SEC asks for). An
 * adapter takes that secret as optional and passes only the address; without it, the reader names our site and no
 * address. The address goes in a header or a query the runtime does not show (`shownUrl`), never in a record.
 */
export function contactOf(userAgent) {
    const m = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.exec(String(userAgent ?? ''));
    return m ? m[0] : null;
}
