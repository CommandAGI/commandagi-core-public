/**
 * The marketplace (`/app/marketplace/**`): every page, unchanged (Files namespace, markets, services and
 * hiring, the relisted providers, service requests (post one; the open board), contracts, proposals and negotiation, purchases, orders, a resource class's terminal, the cart), through this
 * host's platform link. Browsing is public: with no account linked the host asks as a signed-out visitor; a page that
 * needs an account says so.
 */
import { pageApp } from '../pages.jsx';
import { ListingReportBlock } from '../report-block.jsx';
export default pageApp({
    home: '/app/marketplace',
    routes: [
        { pattern: '/app/marketplace', page: () => import('@/routes/app/marketplace/page') },
        { pattern: '/app/marketplace/markets', page: () => import('@/routes/app/marketplace/markets/page') },
        { pattern: '/app/marketplace/markets/:marketId', page: () => import('@/routes/app/marketplace/markets/[marketId]/page') },
        { pattern: '/app/marketplace/services', page: () => import('@/routes/app/marketplace/services/page') },
        { pattern: '/app/marketplace/services/:listingId', page: () => import('@/routes/app/marketplace/services/[listingId]/page'), after: ListingReportBlock },
        { pattern: '/app/marketplace/providers', page: () => import('@/routes/app/marketplace/providers/page') },
        { pattern: '/app/marketplace/providers/:providerId', page: () => import('@/routes/app/marketplace/providers/[providerId]/page') },
        { pattern: '/app/marketplace/requests', needsAccount: true, page: () => import('@/routes/app/marketplace/requests/page') },
        { pattern: '/app/marketplace/contracts', needsAccount: true, page: () => import('@/routes/app/marketplace/contracts/page') },
        { pattern: '/app/marketplace/contracts/:id', needsAccount: true, page: () => import('@/routes/app/marketplace/contracts/[id]/page') },
        { pattern: '/app/marketplace/proposals', needsAccount: true, page: () => import('@/routes/app/marketplace/proposals/page') },
        { pattern: '/app/marketplace/proposals/:id', needsAccount: true, page: () => import('@/routes/app/marketplace/proposals/[id]/page') },
        { pattern: '/app/marketplace/purchases', needsAccount: true, page: () => import('@/routes/app/marketplace/purchases/page') },
        { pattern: '/app/marketplace/orders', needsAccount: true, page: () => import('@/routes/app/marketplace/orders/page') },
        { pattern: '/app/marketplace/orders/:id', needsAccount: true, page: () => import('@/routes/app/marketplace/orders/[id]/page') },
        { pattern: '/app/marketplace/class/:rc', page: () => import('@/routes/app/marketplace/class/[rc]/page') },
        // The order a guest buyer was emailed a link to (`?token=`), read with no account.
        { pattern: '/app/marketplace/order-lookup', page: () => import('@/routes/app/marketplace/order-lookup/page') },
        // The cart (`/cart`): open to guests, keyed by this browser's cart token. An outside link lands here
        // (`shellHref('/cart')` → `/?open=/cart`).
        { pattern: '/cart', page: () => import('@/routes/cart/page') }
    ]
});
