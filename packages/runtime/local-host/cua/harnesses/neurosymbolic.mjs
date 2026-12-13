/**
 * Unified Omni-Modal Neurosymbolic CUA Harness for CommandAGI local-host.
 *
 * Replaces ad-hoc single-modality heuristic harnesses with `@commandagi/neurosymbolic-harness`:
 *   - Lifts live `computer.observe()` items (accessibility/UX graph), optional pixel walls or
 *     foveated saccade embeddings, formal goal parse trees, and CommandAGI `<skill>` repertoires
 *     into one sparse typed `OmniGraph`.
 *   - Runs low-rank graph neural association + learnable symbolic motif matching with zero model calls.
 *   - Escalates cleanly to `planner` when below confidence threshold and learns online from verdicts.
 */
import { createWorldNeurosymbolicHarness, worldInputFromRepertoire } from '../../../../domain/world/symbolic/neurosymbolic.js';

export const meta = {
  name: 'neurosymbolic',
  about: 'Unified omni-modal neurosymbolic harness (CommandAGI/neurosymbolic-harness): low-rank graph neural association + learnable symbolic subgraph library over UX graphs, image walls, saccade graphs, formal parse trees, and CommandAGI skills.',
  models: ['low-rank graph associator (local, zero API calls)', 'optional planner backstop'],
};

/**
 * Run one goal against a CommandAGI `computer` using the unified neurosymbolic harness.
 */
export async function run({
  goal,
  computer,
  repertoire = null,
  devices = [],
  tools = [],
  harness = null,
  planner = null,
  verifyTarget = null,
  limits = {},
  log = () => {},
} = {}) {
  const maxSteps = limits.steps ?? 24;
  const ns = harness ?? createWorldNeurosymbolicHarness({ repertoire, confidenceThreshold: limits.confidenceThreshold ?? 0.45 });
  const worldBlock = worldInputFromRepertoire({ repertoire, devices, tools });
  const history = [];

  for (let step = 0; step < maxSteps; step++) {
    const obs = typeof computer?.observe === 'function' ? await computer.observe() : {};
    const dec = await ns.decide({
      sentence: String(goal ?? ''),
      ...(obs?.items || obs?.nodes || obs?.elements ? { ux: obs } : {}),
      ...(obs?.image ? { image: obs.image } : {}),
      ...(obs?.saccades ? { saccades: obs.saccades } : {}),
      ...(worldBlock.tools.length || worldBlock.devices.length ? { world: worldBlock } : {}),
    });

    log({ event: 'neurosymbolic-step', step, source: dec.source, confidence: dec.confidence, latencyMs: dec.latencyMs, output: dec.output });
    history.push({ step, output: dec.output, confidence: dec.confidence, telemetry: dec.telemetry });

    if (dec.output?.kind === 'action' && dec.confidence >= ns.confidenceThreshold && typeof computer?.act === 'function') {
      const a = dec.output.payload;
      await computer.act(a);
      const reached = typeof verifyTarget === 'function' ? await verifyTarget({ step, action: a, obs }) : true;
      ns.learn(dec.trace, { success: Boolean(reached), reward: reached ? 1.0 : -0.5 });
      if (reached) {
        return { done: true, steps: step + 1, source: 'neurosymbolic', history, snapshot: ns.snapshot() };
      }
      continue;
    }

    if (dec.output?.kind === 'tool' && dec.confidence >= ns.confidenceThreshold) {
      return { done: true, steps: step + 1, source: 'neurosymbolic', toolCall: dec.output.payload, history, snapshot: ns.snapshot() };
    }

    if (typeof planner === 'function') {
      const fb = await planner({ goal, computer, obs, step, neurosymbolic: dec });
      if (fb?.done) {
        return { done: true, steps: step + 1, source: 'backstop', backstop: fb, history, snapshot: ns.snapshot() };
      }
    }
    break;
  }

  return { done: false, steps: history.length, source: 'neurosymbolic', history, snapshot: ns.snapshot() };
}
