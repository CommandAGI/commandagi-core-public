/**
 * Worldview (`/app/worldview`): the live geospatial surface (earthquakes, fires, aircraft, weather; refused
 * providers with their reasons). Old commandagi's page, unchanged. It reads the platform's public `/geo/worldview`
 * tails through this host.
 */
import { pageApp } from '../pages.jsx';
export default pageApp({
    home: '/app/worldview',
    routes: [{ pattern: '/app/worldview', page: () => import('@/routes/app/worldview/page') }]
});
