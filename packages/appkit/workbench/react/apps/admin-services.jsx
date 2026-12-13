// admin services: old commandagi's /app/admin/services (deployments/platform/cloudflare/web-app-worker), unchanged:
// CommandAGI's own service accounts, read-only, in the plugin page's layout (docs/services.md § the staff page).
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/admin/services/page.tsx';
import M1 from '@web/routes/app/admin/layout.tsx';
export default pages({
    "/app/admin/services": { page: M0, layouts: [M1] }
}, { home: "/app/admin/services" });
