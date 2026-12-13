// connections: old commandagi's /app/connections (deployments/platform/cloudflare/web-app-worker), unchanged;
// react/pages.jsx runs it in a pane. `?i=<id>` opens one connection's sheet; `/app/connections/<id>` is that
// integration's own page (its accounts, their level, its skills).
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/connections/page.tsx';
import M1 from '@web/routes/app/connections/[id]/page.tsx';
export default pages({
    "/app/connections": { page: M0 },
    "/app/connections/[id]": { page: M1 }
}, { home: "/app/connections" });
