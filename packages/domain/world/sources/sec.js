/**
 * What the two EDGAR adapters share. The SEC requires every request to declare who sends it (a name and a contact), and
 * allows at most 10 requests a second (https://www.sec.gov/os/accessing-edgar-data). The declaration is the platform's
 * sec.USER_AGENT, held as the seed scripts hold it (scripts/drive/real-world/update-lib.mjs), never a literal here.
 */
export function cik10(cik) {
    const digits = String(cik ?? '').trim().replace(/^CIK/i, '');
    if (!/^\d{1,10}$/.test(digits)) throw new Error(`sec: a CIK is up to 10 digits, not ${JSON.stringify(cik)}`);
    return digits.padStart(10, '0');
}

export function secHeaders(secrets = {}) {
    const ua = secrets['sec.USER_AGENT'];
    if (!ua) throw new Error('sec: needs sec.USER_AGENT (a name and a contact, as the SEC requires)');
    return { 'user-agent': ua, accept: 'application/json' };
}
