// evals: old commandagi's /app/evals/[...node] (deployments/platform/cloudflare/web-app-worker). `/app/evals` itself is the
// shell's Home (docs/home.md: app.js renderAppHome), so no page here answers it.
// react/pages.jsx runs them in a pane. Generated from the route folder; edit freely.
import { pages } from '../pages.jsx';
import M2 from '@web/routes/app/evals/[...node]/page.tsx';
export default pages({
    "/app/evals/[...node]": { page: M2 }
}, { home: "/app/evals" });
