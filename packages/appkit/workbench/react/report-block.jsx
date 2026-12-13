/**
 * Report and block beside a page another account made (moderation.js): a marketplace listing (a cloud thread's run has
 * its own, editors/cloud-thread.js). A page
 * app mounts it as a route's `after` (react/pages.jsx). Signed out it shows nothing: a report and a block need an account.
 */
import { createElement as h, useEffect, useRef, useState } from 'react';
import { toast } from '../../appkit-ui/host.ts';
import { reportBlockControls } from '../moderation.js';
import { usePlatform } from './pages.jsx';

const say = (text, bad) => toast(text, bad ? 'error' : 'success');
const ownerAt = (path, field) => fetch(path, { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(o => o?.[field] ?? null);

/** `ownerOf()`: resolves the content's owner id when the page can ask; the controls hide on the person's own content. */
export function ReportBlock({ contentRef, name = null, ownerOf = null }) {
    const box = useRef(null), platform = usePlatform();
    const [owner, setOwner] = useState(undefined);
    useEffect(() => { let alive = true; if (ownerOf)
        void ownerOf().then(o => alive && setOwner(o ?? null), () => alive && setOwner(null)); return () => { alive = false; }; }, [contentRef]);
    const mine = !!ownerOf && (owner === undefined || owner === platform?.account?.id);
    const linked = platform?.state === 'linked' && !mine;
    useEffect(() => {
        if (!linked || !box.current)
            return;
        const el = reportBlockControls({ ref: contentRef, name, toast: say });
        box.current.append(el);
        return () => el.remove();
    }, [contentRef, name, linked]);
    return linked ? h('div', { ref: box, className: 'cagi-report-row flex justify-end gap-2 px-4 py-2 text-sm' }) : null;
}

/** A route's `after` for `/app/marketplace/services/:listingId`. */
export const ListingReportBlock = ({ listingId }) => h(ReportBlock, { contentRef: `listing:${listingId}`, ownerOf: () => ownerAt(`/platform/v1/listings/${encodeURIComponent(listingId)}`, 'sellerId') });
