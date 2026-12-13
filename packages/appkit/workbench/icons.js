/**
 * Chrome icons: 24-unit grid drawn at 16px, 1.5px strokes in currentColor, round caps (lucide's shapes, redrawn inline —
 * the client has no runtime dependencies). `icon(name)` returns a new <svg> each time, because a node can be in only one place.
 */
import { PRODUCTIVITY_SHAPES } from './icons-productivity.js';
import { APP_ART } from './icons-art.js';
const shapes = {
    files: '<path d="M20 7h-3a2 2 0 0 1-2-2V2"/><path d="M9 18a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h7l4 4v10a2 2 0 0 1-2 2Z"/><path d="M3 7.6v12.8A1.6 1.6 0 0 0 4.6 22h9.8"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8M16 17H8M10 9H8"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    branch: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
    layers: '<path d="M12 2.5 2.5 7.5l9.5 5 9.5-5Z"/><path d="m2.5 12 9.5 5 9.5-5"/><path d="m2.5 16.5 9.5 5 9.5-5"/>',
    keyboard: '<rect x="2" y="5" width="20" height="14" rx="1.5"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M10 13h4M7 16h10"/>',
    loop: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/><circle cx="12" cy="12" r="3"/>',
    'panel-right': '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 3v18"/>',
    'panel-bottom': '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 15h18"/>',
    plus: '<path d="M5 12h14M12 5v14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/>',
    maximize: '<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>',
    minimize: '<path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"/>',
    // The title bar's own window buttons on Linux and Windows (app.js windowControls).
    'window-minimize': '<path d="M5 12h14"/>',
    'window-maximize': '<rect x="5" y="5" width="14" height="14" rx="1"/>',
    'window-restore': '<rect x="5" y="9" width="10" height="10" rx="1"/><path d="M9 9V5h10v10h-4"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    replace: '<path d="M14 4a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1Z"/><path d="M3 15a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/><path d="M4 10V7a3 3 0 0 1 3-3h3l-2-2M10 4 8 6"/><path d="M20 14v3a3 3 0 0 1-3 3h-3l2 2M14 20l2-2"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'chevron-right': '<path d="m9 6 6 6-6 6"/>',
    'chevron-up': '<path d="m18 15-6-6-6 6"/>',
    'arrow-up': '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
    'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    mic: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
    'stop-square': '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    dot: '<circle cx="12" cy="12" r="2.5"/>',
    // the creative apps' panels (the right dock's icon tabs, docs/creative-apps.md)
    info: '<circle cx="12" cy="12" r="9.5"/><path d="M12 16v-4.5M12 8h.01"/>',
    mixer: '<path d="M6 3v18M12 3v18M18 3v18"/><rect x="4" y="14" width="4" height="3" rx="1"/><rect x="10" y="6" width="4" height="3" rx="1"/><rect x="16" y="11" width="4" height="3" rx="1"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    comment: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>',
    bookmark: '<path d="M19 21 12 16.5 5 21V4.5A1.5 1.5 0 0 1 6.5 3h11A1.5 1.5 0 0 1 19 4.5Z"/>',
    paperclip: '<path d="m21 11-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6L15 6.6"/>',
    palette: '<path d="M12 21.5a9.5 9.5 0 1 1 9.5-9.5c0 2.6-2.1 4-4.2 4H15a2 2 0 0 0-1.5 3.3c.6.7.2 2.2-1.5 2.2Z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10.5" cy="7" r="1"/><circle cx="15.5" cy="7.5" r="1"/>',
    type: '<path d="M4 7V4.5h16V7M9 20h6M12 4.5V20"/>',
    copy: '<rect x="8" y="8" width="13" height="13" rx="1.5"/><path d="M16 8V4.5A1.5 1.5 0 0 0 14.5 3h-10A1.5 1.5 0 0 0 3 4.5v10A1.5 1.5 0 0 0 4.5 16H8"/>',
    adjust: '<circle cx="12" cy="12" r="9.5"/><path d="M12 2.5v19a9.5 9.5 0 0 0 0-19Z" fill="currentColor"/>',
    channels: '<circle cx="9" cy="9" r="5.5"/><circle cx="15" cy="9" r="5.5"/><circle cx="12" cy="15" r="5.5"/>',
    path: '<path d="M4 20c4-1 4-15 8-16s4 13 8 12"/><circle cx="4" cy="20" r="1.5"/><circle cx="20" cy="16" r="1.5"/>',
    library: '<rect x="3" y="3" width="7.5" height="7.5" rx="1"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1"/>',
    form: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M7 9h4M7 14h10M15 9h2"/>',
    crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
    histogram: '<path d="M3 20h18"/><path d="M4 20c2-10 4-14 6-14s3 6 5 6 3-4 5-2v10"/>',
    // the right dock's panels that had no glyph of their own (panels.js PANEL_ICONS)
    question: '<circle cx="12" cy="12" r="9.5"/><path d="M9.2 9.2a2.9 2.9 0 0 1 5.6 1c0 1.9-2.8 2.6-2.8 2.6M12 17h.01"/>',
    checks: '<rect x="4.5" y="4" width="15" height="17.5" rx="2"/><path d="M9 4V2.5h6V4"/><path d="m8.5 13 2.5 2.5 4.5-5"/>',
    drawing: '<rect x="3" y="3.5" width="18" height="17" rx="1"/><path d="M6.5 8h11M6.5 6.5v3M17.5 6.5v3"/><path d="M13 20.5V16h8"/>',
    diff: '<path d="M12 3v8M8 7h8M8 17h8"/><rect x="3.5" y="2.5" width="17" height="19" rx="2"/>',
    studio: '<path d="M8 3h8l2.5 7h-13Z"/><path d="M12 10v6M12 16l-5 5.5M12 16l5 5.5M12 16v5.5"/>',
    pin: '<path d="M12 17v5M9 3h6l-1 6 3 4H7l3-4Z"/>',
    network: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8"/>',
    // threads, agents, marketplace and friends (react/pages/*)
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2Z"/>',
    bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4M8 4h8M9 13v2M15 13v2"/>',
    store: '<path d="M3 9 4.5 4h15L21 9"/><path d="M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0Z"/><path d="M5 13v8h14v-8"/>',
    tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4Z"/><circle cx="7.5" cy="7.5" r="1"/>',
    chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-7"/>',
    camera: '<path d="M14.5 4h-5L7.5 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3.5Z"/><circle cx="12" cy="13" r="3.5"/>',
    wallet: '<path d="M19 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3"/><path d="M21 8h-5a4 4 0 0 0 0 8h5Z"/>',
    // A money account (docs/financial-accounts.md): an institution's front, not the wallet a market file has.
    bank: '<path d="M3 22h18"/><path d="M6 18v-7M10 18v-7M14 18v-7M18 18v-7"/><path d="M11.1 2.2a2 2 0 0 1 1.8 0l7.9 3.9c.5.2.3.9-.2.9H3.4c-.5 0-.7-.7-.2-.9Z"/>',
    terminal: '<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M6.5 9l3 3-3 3M12 15h5"/>',
    laptop: '<path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9"/><path d="M2 19.5 4 16h16l2 3.5a.6.6 0 0 1-.5.5h-19a.6.6 0 0 1-.5-.5Z"/>',
    // The phone app (the kit's Phone): a capability that needs it (docs/capabilities.md § hosts).
    phone: '<rect x="6.5" y="3" width="11" height="18" rx="2.5"/><path d="M10.5 18h3"/>',
    // A phone as a screen (the page viewer's width): `phone` itself is a handset wherever the productivity set is loaded.
    'phone-screen': '<rect x="6.5" y="3" width="11" height="18" rx="2.5"/><path d="M10.5 18h3"/>',
    cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><path d="M9 1.5V4M15 1.5V4M9 20v2.5M15 20v2.5M20 9h2.5M20 15h2.5M1.5 9H4M1.5 15H4"/>',
    box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5M12 22V12"/>',
    play: '<path d="M6 3.5v17L20 12Z"/>',
    grid: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/>',
    doc: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    slides: '<rect x="2.5" y="4" width="19" height="13" rx="1"/><path d="M12 17v4M8 21h8"/>',
    pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    brush: '<path d="m9.06 11.9 8.07-8.06a2.85 2.85 0 1 1 4.03 4.03l-8.06 8.08"/><path d="M7.07 14.94c-1.66 0-3 1.35-3 3.02 0 1.33-2.5 1.52-2 2.02 1.08 1.1 2.49 2.02 4 2.02 2.2 0 4-1.8 4-4.04a3.01 3.01 0 0 0-3-3.02Z"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="1"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
    film: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M7 3v18M17 3v18M3 7.5h4M3 12h18M3 16.5h4M17 7.5h4M17 16.5h4"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/><path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3"/>',
    circuit: '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M9 9h.01M15 15h.01M9 15v-3h6V9"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9Z"/>',
    printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
    receipt: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8H8M16 12H8M13 16H8"/>',
    // studio and tool apps (apps.json)
    atom: '<circle cx="12" cy="12" r="1"/><path d="M20.2 20.2c2-2-.5-7.8-5.7-13S3.8 1.8 1.8 3.8s.5 7.8 5.7 13 11.4 7.4 12.7 3.4"/><path d="M15.7 15.7c5.2-5.2 7.7-11 5.7-12.9-2-2-7.8.5-13 5.7s-7.7 11-5.7 12.9 7.8-.5 13-5.7Z"/>',
    flask: '<path d="M9 3h6M10 3v6.5L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9.5V3"/><path d="M7 15h10"/>',
    brain: '<path d="M12 5a3 3 0 0 0-5.9-.6A3 3 0 0 0 4 9.5a3.5 3.5 0 0 0 1 6.4A3 3 0 0 0 12 18Z"/><path d="M12 5a3 3 0 0 1 5.9-.6A3 3 0 0 1 20 9.5a3.5 3.5 0 0 1-1 6.4A3 3 0 0 1 12 18Z"/><path d="M12 5v15"/>',
    person: '<circle cx="12" cy="4.5" r="2.5"/><path d="M5 9h14M12 9v6M12 15l-3.5 7M12 15l3.5 7"/>',
    globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
    cloud: '<path d="M17.5 19H8a6 6 0 1 1 5.7-7.9A4.5 4.5 0 1 1 17.5 19Z"/>',
    nodes: '<rect x="2" y="3" width="6" height="6" rx="1"/><rect x="16" y="15" width="6" height="6" rx="1"/><rect x="16" y="3" width="6" height="6" rx="1"/><path d="M8 6h8M8 6c4 0 4 12 8 12"/>',
    graph: '<circle cx="5" cy="6" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M7.5 6h9M6.3 8.2l4.4 7.6M17.7 8.2l-4.4 7.6"/>',
    code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
    telescope: '<path d="m10 10.5 9.5-5.5 1.5 2.6-9.5 5.5Z"/><path d="m4 14 6-3.5 1.5 2.6-6 3.5Z"/><path d="M12 13.5 16 22M12 13.5 8 22"/>',
    orbit: '<circle cx="12" cy="12" r="3"/><circle cx="19" cy="5" r="2"/><path d="M20.8 8.5A9 9 0 1 1 15.5 3.2"/>',
    // the navigation sidebar's anchors and the account menu (old commandagi's Icons.AppsGrid, Link, …)
    apps: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    'folder-open': '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5M12 15V3"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5M12 3v12"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    'user-plus': '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
    'log-in': '<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5M15 12H3"/>',
    'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>',
    // app glyphs that tell apps apart where two would otherwise share one (apps.json)
    pdf: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><rect x="8" y="12" width="8" height="5" rx=".5"/>',
    notebook: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M8.5 2.5v19M12 8h4.5M12 12h4.5M12 16h2.5"/>',
    contract: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 12h5"/><path d="M8 17.5c1-2 2-2 2.5-.3s1.5 1.3 2.5-.4 1.5.9 3 .4"/>',
    scroll: '<path d="M7 3h11a2 2 0 0 1 2 2v12"/><path d="M7 3a2 2 0 0 0-2 2v14a2 2 0 0 0 4 0v-2h11v2a2 2 0 0 1-2 2H7"/><path d="M5 3a2 2 0 0 0-2 2v2h2M10 8h6M10 12h6"/>',
    braces: '<path d="M8 3H7a2 2 0 0 0-2 2v5a2 2 0 0 1-2 2 2 2 0 0 1 2 2v5a2 2 0 0 0 2 2h1"/><path d="M16 21h1a2 2 0 0 0 2-2v-5a2 2 0 0 1 2-2 2 2 0 0 1-2-2V5a2 2 0 0 0-2-2h-1"/>',
    browser: '<rect x="2.5" y="4" width="19" height="16" rx="2"/><path d="M2.5 9h19M6 6.5h.01M9 6.5h.01"/>',
    mailbox: '<path d="M22 17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9.5C2 7 4 5 6.5 5H18a4 4 0 0 1 4 4Z"/><path d="M15 9h3v2M6.5 5A4.5 4.5 0 0 1 11 9.5V19M6 10h2"/>',
    'check-mark': '<path d="M20 6 9 17l-5-5"/>',
    // toolbar verbs (docs/regions.md § toolbars: a bar's buttons are glyphs; the words are the tooltip and the name)
    save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
    undo: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    'arrow-left': '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
    'zoom-in': '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/>',
    'zoom-out': '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>',
    fit: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/><rect x="8" y="8" width="8" height="8" rx="1"/>',
    'actual-size': '<path d="M5 9.5 7.5 7v10M15 9.5 17.5 7v10M12 10.5h.01M12 14.5h.01"/>',
    step: '<path d="M5 4.5 15 12 5 19.5Z"/><path d="M19 5v14"/>',
    'fast-forward': '<path d="M13 19 22 12 13 5Z"/><path d="M2 19 11 12 2 5Z"/>',
    pencil: '<path d="M21.2 6.8a2.8 2.8 0 0 0-4-4L3.8 16.2a2 2 0 0 0-.5.8l-1.3 4.4a.5.5 0 0 0 .6.6l4.4-1.3a2 2 0 0 0 .8-.5Z"/><path d="m15 5 4 4"/>',
    highlighter: '<path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
    // the side lists' edit mode (side-list.js): shown is the filled eye, hidden the struck outline; grip drags a row
    'eye-fill': '<path fill="currentColor" fill-rule="evenodd" d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Zm10 3.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
    'eye-off': '<path d="M9.9 5.2A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-2.4 3.4M6.6 6.6C3.7 8.5 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20"/>',
    grip: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18"/>',
    columns: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M12 3v18"/>',
    rows: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 12h18"/>',
    wrap: '<path d="M3 6h18M3 12h15a3 3 0 0 1 0 6h-4"/><path d="m16 16-2 2 2 2"/><path d="M3 18h7"/>',
    move: '<path d="m5 9-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
    external: '<path d="M15 3h6v6M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
    bars: '<path d="M3 3v18h18"/><path d="M8 17v-5M13 17V8M18 17v-9"/>',
    scatter: '<path d="M3 3v18h18"/><circle cx="8" cy="14" r="1"/><circle cx="12" cy="9" r="1"/><circle cx="16" cy="13" r="1"/><circle cx="18" cy="6.5" r="1"/>',
    heat: '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 9h18M3 15h18M9 3v18M15 3v18"/><path d="M3 3h6v6H3ZM15 9h6v6h-6ZM9 15h6v6H9Z" fill="currentColor" stroke="none"/>',
    crosshair: '<circle cx="12" cy="12" r="9"/><path d="M22 12h-4M6 12H2M12 6V2M12 22v-4"/>',
    'row-plus': '<rect x="3" y="3" width="18" height="10" rx="1"/><path d="M3 8h18M12 16v6M9 19h6"/>',
    'row-minus': '<rect x="3" y="3" width="18" height="10" rx="1"/><path d="M3 8h18M9 19h6"/>',
    'col-plus': '<rect x="3" y="3" width="10" height="18" rx="1"/><path d="M8 3v18M16 12h6M19 9v6"/>',
    'col-minus': '<rect x="3" y="3" width="10" height="18" rx="1"/><path d="M8 3v18M16 12h6"/>',
    'header-row': '<rect x="3" y="3" width="18" height="18" rx="1"/><path d="M3 9h18M9 9v12"/><path d="M4 4h16v4H4Z" fill="currentColor" stroke="none"/>',
    filter: '<path d="M3 4h18l-7 8.5V19l-4 2v-8.5Z"/>',
    parallel: '<path d="M4 3v18M12 3v18M20 3v18"/><path d="m4 8 8 7 8-9M4 17l8-10 8 10"/>'
};
Object.assign(shapes, PRODUCTIVITY_SHAPES);
// A Word document's line glyph is the document's; its app icon draws a .docx page (icons-art.js).
shapes.docx = shapes.doc;
// The World app: a place (a pin over the ground), apart from the 3D editor's box.
shapes.world = '<path d="M12 17s-5-4.3-5-8a5 5 0 0 1 10 0c0 3.7-5 8-5 8Z"/><circle cx="12" cy="9" r="1.8"/><path d="M7.5 15.5 3 18l9 4 9-4-4.5-2.5"/>';
const NS = 'http://www.w3.org/2000/svg';
/** A glyph's shapes as SVG markup on a 24 × 24 grid (stroked), for a picture drawn as SVG text (shell-previews.js). */
export const iconMarkup = name => shapes[name] ?? shapes.dot;
/**
 * App icons (docs/regions.md § app icons). A rounded square in the app's family hue. At 32 px and up it holds a
 * drawing of the app's own object (icons-art.js) in four tones of that hue and white; smaller, the app's line glyph in
 * white. No gradient, shadow or texture. The tile carries the colour, so one palette reads on the shell's black and
 * white grounds alike. The hues are muted and close in lightness, each holds at least 3:1 against white, and none is
 * the shell's gold accent, so a tile never reads as a selection. The family follows the glyph; slate is the shell's own
 * tools and admin.
 */
const FAMILIES = {
    make: { hue: '#3d6c99', glyphs: ['box', 'world', 'play', 'cloud', 'pen', 'circuit', 'globe', 'nodes', 'cpu', 'laptop', 'monitor', 'flask', 'atom', 'crosshair'] },
    media: { hue: '#86558a', glyphs: ['music', 'brush', 'film', 'image', 'camera', 'palette'] },
    documents: { hue: '#4b7a5f', glyphs: ['doc', 'docx', 'file', 'slides', 'folder', 'pdf', 'grid', 'library', 'form'] },
    code: { hue: '#5a5ca0', glyphs: ['code', 'notebook', 'columns', 'database', 'braces', 'chart', 'browser', 'graph', 'telescope', 'orbit', 'terminal', 'branch', 'history'] },
    people: { hue: '#9c6236', glyphs: ['bot', 'chat', 'comment', 'calendar', 'contacts', 'mail', 'mailbox', 'bell', 'compass', 'hand', 'phone', 'sparkles', 'brain', 'user', 'home'] },
    business: { hue: '#2e7676', glyphs: ['store', 'tag', 'wallet', 'bank', 'contract', 'scroll', 'briefcase', 'person', 'check', 'key', 'flag'] },
    admin: { hue: '#52525b', glyphs: ['shield'] },
    more: { hue: '#52525b', glyphs: [] }
};
const FAMILY_OF = Object.fromEntries(Object.entries(FAMILIES).flatMap(([id, f]) => f.glyphs.map(g => [g, id])));
/** An app's family, from its glyph: `make`, `media`, `documents`, `code`, `people`, `business`, `admin`, else `more`. */
export const appFamily = glyph => FAMILY_OF[glyph] ?? 'more';
/** An app's tile colour, from its glyph. */
export const appHue = glyph => FAMILIES[appFamily(glyph)].hue;
/** The name `icon()` draws as an app's tile: any place that takes an icon name can show an app's icon. */
export const appIcon = glyph => `app:${glyph ?? 'dot'}`;
const mix = (a, b, t) => '#' + [1, 3, 5].map(i => { const x = parseInt(a.slice(i, i + 2), 16), y = parseInt(b.slice(i, i + 2), 16); return Math.round(x + (y - x) * t).toString(16).padStart(2, '0'); }).join('');
function appTile(glyph, size) {
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 64 64', width: size, height: size, 'aria-hidden': 'true', focusable: 'false', class: 'icon app-icon', 'data-app-icon': glyph }))
        svg.setAttribute(k, String(v));
    const g = appHue(glyph), art = size >= 32 && APP_ART[glyph];
    if (art) {
        const tones = { g, w: mix(g, '#ffffff', .93), l: mix(g, '#ffffff', .5), m: mix(g, '#ffffff', .22), d: mix(g, '#000000', .42) };
        svg.innerHTML = `<rect width="64" height="64" rx="15" fill="${g}"/>${art.replace(/\{([gwlmd])\}/g, (_, t) => tones[t])}`;
        return svg;
    }
    // The glyph is scaled to 5/8 of the tile; its line is 1.5 tile units, and never under 1.5 px when drawn small.
    const k = .625 * 64 / 24, line = Math.max(1.5, 1.5 * 24 / size) / .625;
    svg.innerHTML = `<rect width="64" height="64" rx="15" fill="${g}"/><g transform="translate(12 12) scale(${k})" fill="none" stroke="#fff" color="#fff" stroke-width="${line}" stroke-linecap="round" stroke-linejoin="round">${shapes[glyph] ?? shapes.dot}</g>`;
    return svg;
}
/** `name` is a glyph of the set above, or `app:<glyph>` for that glyph as an app's tile. */
export function icon(name, size = 16) {
    if (typeof name === 'string' && name.startsWith('app:'))
        return appTile(name.slice(4), size);
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 * 24 / size, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'icon' }))
        svg.setAttribute(k, String(v));
    svg.innerHTML = shapes[name] ?? shapes.dot;
    return svg;
}
