/** An institutional operations workspace opens its 9-domain command console; the view is loaded only when opened. */
const load = () => import('./institutional-ops-view.js');

const IS_INSTITUTION_JSON = path => /\.(institution|orgops)\.json$/i.test(String(path ?? ''));
const IS_COMPANY_FILE = path => /\.company\.tsx$/i.test(String(path ?? ''));

export default {
    id: 'institutional-ops', name: 'Institutional operations', icon: 'shield', extensions: [],
    match: path => IS_INSTITUTION_JSON(path) || IS_COMPANY_FILE(path),
    defaults: path => IS_INSTITUTION_JSON(path),
    capabilities: { edit: true }, load,
    mount: async (container, file, ctx) => (await load()).mountInstitutionalOps(container, file, ctx),
};
