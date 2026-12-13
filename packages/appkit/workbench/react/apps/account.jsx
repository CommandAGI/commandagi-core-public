// account settings: old commandagi's /app/settings (deployments/platform/cloudflare/web-app-worker), unchanged.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/settings/page.tsx';
import M1 from '@web/routes/app/settings/layout.tsx';
export default pages({
    "/app/settings": { page: M0, layouts: [M1] }
}, { home: "/app/settings" });
