// organization settings: old commandagi's /app/organization/<id>/settings (deployments/platform/cloudflare/web-app-worker), unchanged.
// The account settings' rail lists each organisation under its scope list, and that list navigates here by PATH; this app is what shows that page.
import { pages } from '../pages.jsx';
import M0 from '@web/routes/app/organization/[id]/settings/page.tsx';
import M1 from '@web/routes/app/organization/[id]/settings/layout.tsx';
export default pages({
    "/app/organization/[id]/settings": { page: M0, layouts: [M1] }
}, { home: "/app/organization/[id]/settings" });
