// developer portal — API keys, docs, the SDK and MCP: old commandagi's /app/api-keys grown into /app/developer
// (deployments/platform/cloudflare/web-app-worker); react/pages.jsx runs it in a pane.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/developer/page.tsx';
export default pages({
    "/app/developer": { page: M0 }
}, { home: "/app/developer" });
