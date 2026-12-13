// skills: old commandagi's /app/skills/[...node] (deployments/platform/cloudflare/web-app-worker). `/app/skills` itself is the
// shell's Home (docs/home.md: app.js renderAppHome), so no page here answers it.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M2 from '@web/routes/app/skills/[...node]/page.tsx';
export default pages({
    "/app/skills/[...node]": { page: M2 }
}, { home: "/app/skills" });
