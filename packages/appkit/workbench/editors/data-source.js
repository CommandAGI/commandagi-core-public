/** An ordinary source declaration opens its inspector; the view is loaded only when one is opened. */
const load = () => import('./data-source-view.js');

export default {
    id: 'data-source', name: 'Data source', icon: 'database', extensions: [],
    match: path => /\.source\.json$/i.test(String(path ?? '')), defaults: true,
    capabilities: { edit: false }, load,
    mount: async (container, file, ctx) => (await load()).mountDataSource(container, file, ctx),
};
