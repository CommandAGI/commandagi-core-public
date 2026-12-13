/**
 * Unified Neurosymbolic Harness Bridge for CommandAGI.
 *
 * Delegates all omni-modal graph encoding, low-rank neural subsymbolic association,
 * learnable symbolic subgraph matching, graph coarsening, and code materialization
 * directly to the public `@commandagi/neurosymbolic-harness` package (single source of
 * truth shared with ComputaCo — zero duplicated matcher or neural code).
 *
 * Bridges CommandAGI's own ontology (`<skill>` repertoires, devices/channels, worlds)
 * into `SubgraphLibrary` motifs and `OmniGraph` nodes.
 */
import {
  LowRankTypedAssociator,
  NeurosymbolicHarness,
  OmniGraph,
  SubgraphLibrary,
  composeGraphs,
  encodeOmniInput,
  fromConversation,
  fromImageTensor,
  fromKinematicGraph,
  fromParseTree,
  fromSaccadeGraph,
  fromTokenString,
  fromUxGraph,
  fromVideoFrames,
  fromWorldState,
  hashTextEmbedding,
  inspectArchitecture,
  materializeToPython,
  materializeToTypeScript,
  parseSentenceToTree,
} from '@commandagi/neurosymbolic-harness';

export {
  LowRankTypedAssociator,
  NeurosymbolicHarness,
  OmniGraph,
  SubgraphLibrary,
  composeGraphs,
  encodeOmniInput,
  fromConversation,
  fromImageTensor,
  fromKinematicGraph,
  fromParseTree,
  fromSaccadeGraph,
  fromTokenString,
  fromUxGraph,
  fromVideoFrames,
  fromWorldState,
  inspectArchitecture,
  materializeToPython,
  materializeToTypeScript,
  parseSentenceToTree,
};

/**
 * Lift a CommandAGI `<skill>` (from `./skills.js` `readSkill`) into a reusable Motif
 * in `SubgraphLibrary` so the unified neurosymbolic harness can select & invoke skills
 * alongside GUI, saccade, image, robot, and dialogue motifs.
 */
export function skillToMotif(skill, { dim = 32, priority = 0.9 } = {}) {
  const name = String(skill?.name ?? 'skill');
  const about = String(skill?.about ?? name);
  return {
    id: `cagi-skill:${name}`,
    name: `Skill: ${name}`,
    description: about,
    domain: 'skill',
    priority,
    pattern: {
      nodes: [
        { var: 'vp', types: ['parse_vp'], modalities: ['parse_tree'] },
        { var: 'verb', types: ['parse_v'], modalities: ['parse_tree'] },
        { var: 'obj', types: ['parse_np'], modalities: ['parse_tree'] },
        { var: 'sk', types: ['skill'], modalities: ['world'], attrEq: { name } },
      ],
      edges: [
        { src: 'vp', dst: 'verb', types: ['syn_verb'] },
        { src: 'vp', dst: 'obj', types: ['syn_obj'] },
        { src: 'obj', dst: 'sk', types: ['neural_assoc'], minWeight: 0.35 },
      ],
    },
    output: {
      kind: 'tool',
      template: {
        tool: 'play_skill',
        name: '{sk.attrs.name}',
        address: '{sk.attrs.address}',
        args: { verb: '{verb.label}', target: '{obj.label}' },
      },
    },
    prototype: Array.from(hashTextEmbedding(`${name} ${about}`, dim)),
    stats: {
      matches: 0,
      successes: 0,
      failures: 0,
      avgReward: 0.85,
      utility: 0.85,
      origin: 'imported',
      createdAt: 0,
      updatedAt: 0,
    },
  };
}

function extractSkills(repertoire) {
  if (!repertoire) return [];
  if (Array.isArray(repertoire)) return repertoire;
  if (Array.isArray(repertoire.skills)) return repertoire.skills;
  if (repertoire.skills instanceof Map) return [...repertoire.skills.values()];
  if (repertoire.byAddress instanceof Map) return [...repertoire.byAddress.values()];
  return [];
}

/**
 * Create a CommandAGI-wired `NeurosymbolicHarness`, optionally pre-populating its
 * `SubgraphLibrary` with admitted CommandAGI `<skill>` definitions from `repertoire`.
 */
export function createWorldNeurosymbolicHarness({
  id = 'commandagi-neurosymbolic-1.0',
  name = 'CommandAGI Unified Neurosymbolic Harness',
  repertoire = null,
  neural = {},
  library = null,
  confidenceThreshold = 0.45,
  backstop = undefined,
} = {}) {
  const dim = neural.dim ?? 32;
  const lib = library instanceof SubgraphLibrary ? library : new SubgraphLibrary({ dim, ...(library ? { motifs: library.motifs, includeBuiltins: false } : {}) });
  for (const sk of extractSkills(repertoire)) {
    lib.add(skillToMotif(sk, { dim }));
  }
  return new NeurosymbolicHarness({ id, name, neural: { dim, ...neural }, library: lib, confidenceThreshold, backstop });
}

/** Convert CommandAGI `repertoire` + `devices` into the `world` input block for `decide()`. */
export function worldInputFromRepertoire({ repertoire = null, devices = [], tools = [] } = {}) {
  const admitted = extractSkills(repertoire);
  return {
    tools: [
      ...tools,
      ...admitted.map(sk => ({
        id: `skill:${sk.name}`,
        name: sk.name,
        type: 'skill',
        description: sk.about ?? '',
        attrs: { address: sk.address ?? '', args: sk.args ?? [] },
      })),
    ],
    devices: devices.map(d => ({
      id: d.id ?? d.name,
      name: d.name ?? d.id,
      type: 'device',
      description: d.about ?? d.kind ?? '',
      attrs: d.attrs ?? {},
    })),
  };
}
