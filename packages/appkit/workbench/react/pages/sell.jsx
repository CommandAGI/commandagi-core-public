/**
 * The seller portal (`/app/sell`): shopfront, listings, provider onboarding and earnings. Old commandagi's page,
 * unchanged, as the account this host is linked to.
 */
import { pageApp } from '../pages.jsx';
export default pageApp({
    home: '/app/sell',
    routes: [
        { pattern: '/app/sell', needsAccount: true, page: () => import('@/routes/app/sell/page') },
        // A shipped good: its variants and its shipping policy (`POST /goods`).
        { pattern: '/app/sell/goods', needsAccount: true, page: () => import('@/routes/app/sell/goods/page') }
    ]
});
