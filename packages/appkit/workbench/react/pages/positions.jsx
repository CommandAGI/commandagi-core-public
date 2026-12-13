/**
 * Positions (`/app/positions`, `/app/positions/:id`): each holding in a signed bargain, and one position's terms.
 * Old commandagi's pages, unchanged, as the account this host is linked to.
 */
import { pageApp } from '../pages.jsx';
export default pageApp({
    home: '/app/positions',
    routes: [
        { pattern: '/app/positions', needsAccount: true, page: () => import('@/routes/app/positions/page') },
        { pattern: '/app/positions/:id', needsAccount: true, page: () => import('@/routes/app/positions/[id]/page') }
    ]
});
