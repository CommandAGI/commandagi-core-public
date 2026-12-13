// sites: old commandagi's /app/sites/[...node] (deployments/platform/cloudflare/web-app-worker): a site's own page.
// `/app/sites` itself is the shell's Home (docs/home.md: app.js renderAppHome), so no page here answers it.
// react/pages.jsx runs them in a pane.
import { pages } from '../pages.jsx';
import M2 from '@web/routes/app/sites/[...node]/page.tsx';
export default pages({
    "/app/sites/[...node]": { page: M2 }
}, { home: "/app/sites" });
