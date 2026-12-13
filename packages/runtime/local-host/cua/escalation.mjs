/** Local failure proximity for computer-use candidates, using the routing pool's shipped embedding. */
import { embedTask, DIM } from '../../../domain/world/agent-routing.js';

const unit = (v) => {
    const n = Math.hypot(...v) || 1;
    return v.map(x => x / n);
};

export function situationText({ goal = '', table = [], action = '' } = {}) {
    const compact = table.map(r => `${r.n}. ${r.role ?? 'text'} ${r.text ?? ''}${r.value ? ` = ${r.value}` : ''} @${r.where ?? ''}`).join('\n');
    return `Goal: ${goal}\nObserved controls:\n${compact}\nCandidate: ${action}`.slice(0, 6000);
}

export function embedSituation(situation) {
    return embedTask({ title: situation.goal, text: `${situation.table}\n${situation.action}` });
}

function centerOf(vectors) {
    return unit(Array.from({ length: DIM }, (_, i) => vectors.reduce((s, v) => s + v[i], 0) / vectors.length));
}

function clusterOf(rows, label) {
    const vectors = rows.map(r => r.embedding);
    const center = centerOf(vectors);
    const covariance = Array.from({ length: DIM }, (_, i) => Math.max(1e-4, vectors.reduce((s, v) => s + (v[i] - center[i]) ** 2, 0) / Math.max(1, vectors.length - 1)));
    return { label, count: rows.length, center, covariance };
}

/** Fit diagonal covariance clusters. Caller must supply only the training task classes. */
export function fitFailureMap(records) {
    const labeled = records.filter(r => ['ok', 'harmful', 'wasted'].includes(r.label) && Array.isArray(r.embedding));
    const success = labeled.filter(r => r.label === 'ok');
    const failures = labeled.filter(r => r.label !== 'ok');
    if (!success.length || !failures.length) throw new Error('failure map needs at least one success and one failure');
    const failureClusters = ['harmful', 'wasted'].map(label => clusterOf(failures.filter(r => r.label === label), label)).filter(c => c.count);
    return { dimension: DIM, embedding: 'agent-routing.embedTask', success: clusterOf(success, 'ok'), failures: failureClusters, trainedOn: [...new Set(labeled.map(r => r.taskClass ?? 'unknown'))] };
}

function mahalanobis(v, cluster) {
    let d = 0;
    for (let i = 0; i < DIM; i++) d += (v[i] - cluster.center[i]) ** 2 / cluster.covariance[i];
    return Math.sqrt(d / DIM);
}

/** Higher scores mean the candidate is closer to known failures than to successes. */
export function scoreFailureProximity(embedding, map, confidence = 1) {
    const failureDistance = Math.min(...map.failures.map(c => mahalanobis(embedding, c)));
    const successDistance = mahalanobis(embedding, map.success);
    const proximity = successDistance / Math.max(1e-6, failureDistance + successDistance);
    return { risk: Math.min(1, Math.max(0, proximity * (1 - Math.max(0, Math.min(1, confidence)) * 0.25))), failureDistance, successDistance };
}

