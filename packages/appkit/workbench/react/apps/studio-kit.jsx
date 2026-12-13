/**
 * The creative studio kit's living reference (docs/creative-apps.md § the shared studio kit), at /app/studio-kit:
 * `?open=/app/studio-kit`. Hidden from the Apps tab and the palette: it is a reference for the
 * people and agents who build the creative apps, not an app.
 */
import { createElement as h } from 'react';
import { pages } from '../pages.jsx';
import { StudioKitReference } from './studio-kit-client.jsx';

export default pages({
    '/app/studio-kit': { page: () => h(StudioKitReference) }
}, { home: '/app/studio-kit' });
