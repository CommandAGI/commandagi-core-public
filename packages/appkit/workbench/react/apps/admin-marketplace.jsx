// admin marketplace: old commandagi's /app/admin/marketplace, /app/admin/marketplace/venues (deployments/platform/cloudflare/web-app-worker), unchanged.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/admin/marketplace/page.tsx';
import M1 from '@web/routes/app/admin/layout.tsx';
import M2 from '@web/routes/app/admin/marketplace/venues/page.tsx';
export default pages({
    "/app/admin/marketplace": { page: M0, layouts: [M1] },
    "/app/admin/marketplace/venues": { page: M2, layouts: [M1] }
}, { home: "/app/admin/marketplace" });
