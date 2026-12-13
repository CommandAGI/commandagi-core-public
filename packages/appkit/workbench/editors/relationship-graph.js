/**
 * A contacts/actors/relationships graph opens its institutional situation Q-graph surface, and an objectives
 * document (`objectives.json`, docs/objectives.md) its read-only table in the same view; loaded lazily when opened.
 */
const load = () => import('./relationship-graph-view.js');

const IS_RELATIONSHIP_GRAPH = path => /(\.(contacts|relationships|actors)|(^|\/)objectives)\.json$/i.test(String(path ?? ''));

export default {
    id: 'relationship-graph', name: 'Relationship graph', icon: 'network', extensions: [],
    match: IS_RELATIONSHIP_GRAPH,
    defaults: IS_RELATIONSHIP_GRAPH,
    capabilities: { edit: true }, load,
    mount: async (container, file, ctx) => (await load()).mountRelationshipGraph(container, file, ctx),
};
