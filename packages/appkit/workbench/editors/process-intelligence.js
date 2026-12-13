/** A process intelligence folder (`process.tsx`, `*.process.json`, `outcomes.jsonl`) opens its Process Intelligence console; the view is loaded only when opened. */
const load = () => import('./process-intelligence-view.js');

const IS_PROCESS_TSX = path => /(?:^|\/)process\.tsx$/i.test(String(path ?? '')) || /\.process\.tsx$/i.test(String(path ?? ''));
const IS_PROCESS_JSON = path => /\.process\.json$/i.test(String(path ?? ''));
const IS_OUTCOMES_LEDGER = path => /(?:^|\/)outcomes\.jsonl$/i.test(String(path ?? ''));

export default {
    id: 'process-intelligence',
    name: 'Process intelligence',
    icon: 'loop',
    extensions: [],
    match: path => IS_PROCESS_TSX(path) || IS_PROCESS_JSON(path) || IS_OUTCOMES_LEDGER(path),
    defaults: path => IS_PROCESS_TSX(path) || IS_PROCESS_JSON(path) || IS_OUTCOMES_LEDGER(path),
    capabilities: { edit: true },
    load,
    mount: async (container, file, ctx) => (await load()).mountProcessIntelligence(container, file, ctx),
};
