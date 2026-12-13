/** A business intelligence workspace opens its executive surface; the view is loaded only when opened. */
const load = () => import('./business-intelligence-view.js');

export default {
    id: 'business-intelligence', name: 'Business intelligence', icon: 'chart', extensions: [],
    match: path => /\.(bi|business-intelligence)\.json$/i.test(String(path ?? '')), defaults: true,
    capabilities: { edit: true }, load,
    mount: async (container, file, ctx) => (await load()).mountBusinessIntelligence(container, file, ctx),
};
