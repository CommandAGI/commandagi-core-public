// email: old commandagi's /app/email, /app/email/compose (deployments/platform/cloudflare/web-app-worker), unchanged.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/email/page.tsx';
import M2 from '@web/routes/app/email/compose/page.tsx';
export default pages({
    "/app/email": { page: M0 },
    "/app/email/compose": { page: M2 }
}, { home: "/app/email" });
