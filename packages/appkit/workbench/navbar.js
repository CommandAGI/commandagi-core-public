/**
 * The navigation sidebar, the left dock's first tab (docs/regions.md § the navigation sidebar), headed "CommandAGI"
 * with Search beside it (the shell's panel header). A pinboard of three sections, top to bottom:
 *   Pinned items                 what the person pinned (pins.js; per project, per browser; × removes, the menu moves
 *                                it). Hidden while nothing is pinned
 *   Organizations                the first three organisations the person manages (the platform's order) and "more";
 *                                each switches the account worked in. Hidden if none
 *   Recent                       recently opened: the first three, "more" opens twenty, then a page more each time the
 *                                end scrolls into view. No "New thread" row: + New starts anything (docs/wave-j.md §22)
 * Each section folds from its head, a row with a chevron at its end (shown on hover, on keyboard focus, on touch and
 * while folded); the folds are the person's, kept with the shell's UI state (ctx.folds). The focused pane's row is
 * marked. Apps, Files and Connections are tabs of their own and Search is on the rail (app.js renderShell), so no row
 * here opens them. + New and the account are the rail's foot. All data comes from the shell through `ctx`; this module
 * owns no project state.
 */
import { h, button, remoteImage } from './dom.js';
import { icon } from './icons.js';
import { slotRows, recentRows, navRow } from './nav.js';
import { l10n } from './i18n.js';

const FIRST = 3, RECENTS_PAGE = 20, RECENTS_MAX = 100;
/** "more" under Organizations and Recent: kept per browser session. Recent grows a page at a time as the sentinel scrolls into view. */
let orgsAll = false, recentShown = 0;

/**
 * Draw the sidebar into `el`. `ctx`:
 *   shown                         { selected(ref) } for pinned and recent rows
 *   organizations() → Promise<[{ id, name, current }]> | null;  workIn(id) (null: the person's own account)
 *   currentOrganization() → { id, name } | null   the organisation this browser works in
 *   ownAccount() → { name }                       the signed-in person's own account: its row leads the section while
 *                                                 an organisation is worked in, the one way back to it
 *   folds                         { get(section) → folded?, set(section, folded) } for 'pinned', 'orgs' and 'recent'
 * Returns `select()`, which re-marks the focused pane's row; a focus change draws nothing else.
 */
export function renderNavbar(el, ctx) {
    /**
     * A section: its head is a button that folds it, with aria-expanded, and its rows. The chevron at the head's end
     * points down while open and right while folded.
     */
    const group = (id, title) => {
        const body = h('div', { class: 'nav-group-body', id: `nav-group-${id}` }), chevron = h('span', { class: 'nav-group-chevron' });
        const folded = () => !!ctx.folds?.get(id);
        const head = h('button', { type: 'button', class: 'nav-group-head', 'data-group': id, 'aria-controls': body.id, onClick: () => { ctx.folds?.set(id, !folded()); paint(); } }, h('span', { class: 'nav-group-title' }, title), chevron);
        const paint = () => {
            const f = folded();
            head.setAttribute('aria-expanded', String(!f));
            head.title = f ? l10n('workbench.ui.nav-group-show', 'Show {group}', { group: title }) : l10n('workbench.ui.nav-group-hide', 'Hide {group}', { group: title });
            chevron.replaceChildren(icon(f ? 'chevron-right' : 'chevron-down', 14));
            body.hidden = f;
        };
        paint();
        return { section: h('div', { class: 'nav-group', 'data-id': id }, head, body), body };
    };
    const pinned = group('pinned', l10n('workbench.ui.nav-pinned-items', 'Pinned items'));
    const pins = slotRows(() => null, { selected: ctx.shown.selected });
    pinned.body.append(...pins);
    pinned.section.hidden = !pins.length;
    // Ask for organizations after drawing; the section shows only when the person manages one.
    const orgsGroup = group('orgs', l10n('workbench.ui.organizations', 'Organizations')), orgs = orgsGroup.section;
    orgs.hidden = true;
    // One page at a time: the first after drawing, the next when the person asks for "more" (never the whole list).
    const asked = ctx.organizations?.(null);
    // An organisation's picture (`POST /orgs/:id/icon`) once it has loaded, else the first letter of its name.
    const orgMark = o => remoteImage(o.icon, h('span', { class: 'org-mark' }, (o.name ?? o.id).slice(0, 1).toUpperCase()), { class: 'org-mark' });
    let orgList = [], orgsNext = null, orgsLoading = false;
    const paintOrgs = () => {
        // The organisation worked in stays visible even when it is not among the first three.
        const worked = ctx.currentOrganization?.();
        const shown = orgsAll ? orgList : [...orgList.slice(0, FIRST), ...orgList.slice(FIRST).filter(o => o.current)];
        if (worked && !shown.some(o => o.id === worked.id))
            shown.push(worked);
        // Choosing an organisation is kept by this browser (cloud-levels.js workingAccount); without this row the
        // sidebar had no way back, and the owner's browser stayed in a probe organisation one click had chosen (2026-11-13).
        const own = worked ? ctx.ownAccount?.() : null;
        const ownRow = own ? navRow(h('span', { class: 'org-mark' }, String(own.name ?? '').slice(0, 1).toUpperCase()), l10n('workbench.ui.name-your-account', '{name} (your account)', { name: own.name }), () => ctx.workIn(null), { trail: icon('chevron-right', 14), 'data-own-account': '', title: l10n('workbench.ui.work-in-your-own-account', 'Work in your own account') }) : null;
        orgsGroup.body.replaceChildren(...[ownRow, ...shown.map(o => navRow(orgMark(o), o.name ?? o.id, () => ctx.workIn(o.id), { trail: icon('chevron-right', 14), class: o.current ? 'selected' : '', title: o.name ?? o.id })),
            orgList.length > FIRST || orgsNext ? button([orgsAll ? l10n('workbench.ui.less', 'Less') : l10n('workbench.ui.more', 'More'), icon(orgsAll ? 'chevron-up' : 'chevron-down', 12)], () => { orgsAll = !orgsAll; paintOrgs(); }, { class: 'nav-item nav-more', 'data-more': 'orgs', 'aria-expanded': String(orgsAll) }) : null].filter(Boolean));
    };
    // The organisation worked in shows at once, with the way back, before (or without) the listing's first page.
    if (ctx.currentOrganization?.()) {
        paintOrgs();
        orgs.hidden = false;
    }
    asked?.then(page => {
        if (!page.orgs.length || !orgs.isConnected)
            return;
        orgList = page.orgs;
        orgsNext = page.next;
        paintOrgs();
        orgs.hidden = false;
    }, () => { });
    const recentGroup = group('recent', l10n('workbench.ui.nav-recent', 'Recent')), activity = recentGroup.section;
    let watch = null;
    const paintActivity = () => {
        watch?.disconnect();
        const recent = recentRows(RECENTS_MAX, { selected: ctx.shown.selected }), count = recentShown ? Math.min(recentShown, recent.length) : FIRST, shown = recent.slice(0, count);
        const end = recentShown && count >= recent.length;
        const sentinel = recentShown && !end ? h('div', { class: 'nav-item nav-more nav-loading', 'data-sentinel': 'activity', 'aria-busy': 'true' }, l10n('workbench.ui.loading', 'Loading…')) : null;
        // The subtitle shows once there is something under it.
        activity.hidden = !recent.length;
        recentGroup.body.replaceChildren(...[...shown,
            sentinel,
            recent.length > FIRST ? button([recentShown ? l10n('workbench.ui.less', 'Less') : l10n('workbench.ui.more', 'More'), icon(recentShown ? 'chevron-up' : 'chevron-down', 12)], () => { recentShown = recentShown ? 0 : RECENTS_PAGE; paintActivity(); }, { class: 'nav-item nav-more', 'data-more': 'activity', 'aria-expanded': String(!!recentShown) }) : null].filter(Boolean));
        if (sentinel && typeof IntersectionObserver === 'function') {
            watch = new IntersectionObserver(seen => { if (seen.some(x => x.isIntersecting)) { recentShown += RECENTS_PAGE; paintActivity(); } });
            watch.observe(sentinel);
        }
    };
    paintActivity();
    // With nothing pinned, opened or managed yet, one quiet line says what the sidebar will hold.
    const empty = h('div', { class: 'nav-empty' }, l10n('workbench.ui.nav-empty', 'What you pin and open shows here.'));
    const paintEmpty = () => { empty.hidden = !pinned.section.hidden || !orgs.hidden || !activity.hidden; };
    paintEmpty();
    asked?.then(paintEmpty, () => { });
    el.append(h('div', { class: 'nav-sections' }, pinned.section, orgs, activity, empty));
    return function select() {
        for (const b of el.querySelectorAll('[data-ref]')) {
            const key = b.dataset.ref, at = key.indexOf(':');
            b.classList.toggle('selected', !!ctx.shown.selected({ kind: key.slice(0, at), path: key.slice(at + 1) }));
        }
    };
}
