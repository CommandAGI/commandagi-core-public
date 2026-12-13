// admin messaging: old commandagi's /app/admin/messaging (deployments/platform/cloudflare/web-app-worker), unchanged.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/admin/messaging/page.tsx';
import M1 from '@web/routes/app/admin/layout.tsx';
export default pages({
    "/app/admin/messaging": { page: M0, layouts: [M1] }
}, { home: "/app/admin/messaging" });
