// admin commerce: old commandagi's /app/admin/commerce (deployments/platform/cloudflare/web-app-worker), unchanged.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/admin/commerce/page.tsx';
import M1 from '@web/routes/app/admin/layout.tsx';
export default pages({
    "/app/admin/commerce": { page: M0, layouts: [M1] }
}, { home: "/app/admin/commerce" });
