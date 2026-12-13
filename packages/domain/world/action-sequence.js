/** A bounded script is data: every step still crosses the ordinary admission and recording boundary. */
export async function executeSequence(steps, execute, { limit = 64, failed = r => r?.ok === false || r?.isError === true || r?.state === 'unknown' || r?.outcome === 'unknown' || !!r?.refused } = {}) {
    if (!Array.isArray(steps) || !steps.length || steps.length > limit)
        throw Error(`a sequence needs 1 to ${limit} steps`);
    if (steps.some(s => !s || typeof s !== 'object' || Array.isArray(s)))
        throw Error('each sequence step must be an object');
    const results = [];
    for (let index = 0; index < steps.length; index++) {
        let result;
        try {
            result = await execute(steps[index], index);
        } catch {
            // An executor may include a secret in its exception. Never echo it or retry the step.
            result = { ok: false, state: 'unknown', error: 'step_failed' };
        }
        results.push(result);
        if (failed(result)) return { ok: false, stoppedAt: index, attempted: results.length, remaining: steps.length - results.length, results };
    }
    return { ok: true, attempted: results.length, remaining: 0, results };
}
