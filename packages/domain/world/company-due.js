/**
 * WHAT FALLS DUE FOR A COMPANY, FROM EVERY SOURCE IT NAMES (docs/formats.md § companies, "what falls due"): the
 * jurisdiction catalog's obligations, its papers' dates, its own obligations, its IP's and its policies' dates, and
 * the events of its calendar folder (`.ics`), from `on` to the end of its horizon (`<Compliance horizon>`, else one
 * year). One list for the deadlines pane, the overview's next four, and `commandagi check`. Pure.
 *
 * An own obligation needs no entity: a company that names none still has what it binds itself to.
 */
import { deadlines, horizonEnd, calendarDeadlines, deadlineEventName } from './company.js';
import { paperDeadlines } from './company-papers.js';
import { governanceDeadlines } from './company-governance.js';
import { known } from './facts.js';

const byDate = (a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key);

/**
 * → { from, to, due, unknown, problems }. `company` as declared (its unknown facts are taken out here), `catalog` the
 * jurisdiction files by code, `people` what `readPeople` gave (or null), `calendar` the calendar folder's `.ics`
 * files ([{ path, text }], paths as the caller names them).
 */
export function companyDeadlines({ company, catalog = {}, people = null, on, companyPath = '', calendar = [] }) {
    const c = known(company), from = on, to = horizonEnd(c, on);
    const d = deadlines(c, catalog, { from, to, people });
    const listed = [...d.due, ...paperDeadlines(c, { from, to }), ...governanceDeadlines(c, catalog, { from, to, companyPath })];
    // A file the app wrote for a deadline it lists is that deadline, not a second one.
    const written = new Set(listed.map(x => deadlineEventName(x).file));
    const due = [...listed, ...calendarDeadlines(calendar, { from, to, written })].sort(byDate);
    return { from, to, due, unknown: d.unknown, problems: d.problems };
}
