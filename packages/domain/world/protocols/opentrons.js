/**
 * The Opentrons Flex's robot-server HTTP API: what this driver asks and what it reads in the answers. Sources:
 * - "Opentrons HTTP API Spec" version 4 (https://docs.opentrons.com/http/api_reference.html, the OpenAPI document the
 *   page embeds; retrieved 2026-11-23, page sha256 1b47de42a15327fedf1bdd4a3d68652993337683702a486b70c6cea24bdcc1de):
 *   the robot serves it on port 31950; every request carries the `Opentrons-Version` header ("Must be `2` or higher").
 * - robot-server at Opentrons/opentrons commit 5d9c43c31f5903fd5ed11ff98fe5733c5a7c9335: robot_server/versioning.py (the
 *   header, API_VERSION 4, the 400 for an outdated version) and the integration tests under tests/integration (the
 *   requests and answers quoted in tests/workbench/drivers-opentrons.test.mjs).
 * Pure: the HTTP is packages/runtime/local-host/drivers/opentrons-http.mjs.
 *
 * - A protocol is uploaded as multipart `files` (POST /protocols, 201 or 200 when the same files were uploaded before),
 *   a run is created from it (POST /runs { data: { protocolId } }, 201; 409 RunAlreadyActive while another run is
 *   current), and a run is driven by actions (POST /runs/{id}/actions { data: { actionType } }, 201; 409
 *   RunActionNotAllowed or RunStopped when the action does not fit). GET /runs/{id} says its status.
 */
export const PORT = 31950;
export const VERSION_HEADER = 'Opentrons-Version';
/** The HTTP API version this driver was written against (versioning.py API_VERSION); never `*`, whose meaning moves. */
export const API_VERSION = 4;
export const FLEX = 'OT-3 Standard';
/** RunActionType. */
export const ACTIONS = Object.freeze(['play', 'pause', 'stop', 'resume-from-recovery', 'resume-from-recovery-assuming-false-positive']);
/** EngineStatus: what a run's `status` may be. */
export const RUN_STATUSES = Object.freeze(['idle', 'running', 'paused', 'blocked-by-open-door', 'stop-requested', 'finishing', 'awaiting-recovery', 'awaiting-recovery-paused', 'awaiting-recovery-blocked-by-open-door', 'stopped', 'failed', 'succeeded']);
/** A run in one of these has ended: a new run may be created. */
export const ENDED = Object.freeze(['stopped', 'failed', 'succeeded']);
export const headers = () => ({ [VERSION_HEADER]: String(API_VERSION) });
const bad = message => Object.assign(Error(message), { status: 502 });
/** GET /health's body → { name, model, apiVersion, firmware, system, serial, protocolApi: [min, max] }; throws on a body that is not one. */
export function parseHealth(body) {
    for (const k of ['name', 'robot_model', 'api_version'])
        if (typeof body?.[k] !== 'string')
            throw bad(`the robot's /health has no ${k}: not an Opentrons robot-server`);
    return { name: body.name, model: body.robot_model, apiVersion: body.api_version, firmware: body.fw_version ?? null, system: body.system_version ?? null, serial: body.robot_serial ?? null, protocolApi: [body.minimum_protocol_api_version ?? null, body.maximum_protocol_api_version ?? null] };
}
/** A Run (GET/POST /runs…'s `data`) → the fields a state record carries. */
export function parseRun(data) {
    if (typeof data?.id !== 'string' || !RUN_STATUSES.includes(data?.status))
        throw bad(`not a run: ${JSON.stringify(data).slice(0, 120)}`);
    return { id: data.id, status: data.status, current: data.current === true, protocolId: data.protocolId ?? null, errors: (data.errors ?? []).map(e => e?.detail ?? e?.errorType ?? String(e)), startedAt: data.startedAt ?? null, completedAt: data.completedAt ?? null };
}
/** GET /runs's body → the current run, or null. */
export function currentRun(body) {
    const runs = Array.isArray(body?.data) ? body.data : [];
    const now = runs.find(r => r?.current === true);
    return now ? parseRun(now) : null;
}
/** An error body ({ errors: [{ id, title, detail, errorCode }] }, or { message, errorCode }) → one sentence. */
export function errorText(body, status) {
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    if (errors.length)
        return errors.map(e => `${e.id ?? e.title ?? 'error'}${e.errorCode ? ` ${e.errorCode}` : ''}: ${e.detail ?? e.title ?? ''}`.trim()).join('; ');
    if (typeof body?.message === 'string')
        return `${body.message}${body.errorCode ? ` (${body.errorCode})` : ''}`;
    return `HTTP ${status}`;
}
/** The request body of a run action. */
export function action(actionType) {
    if (!ACTIONS.includes(actionType))
        throw Object.assign(Error(`${actionType} is not a run action (${ACTIONS.join(', ')})`), { status: 422 });
    return { data: { actionType } };
}
/** The request body that creates a run of an uploaded protocol. */
export const createRun = protocolId => ({ data: { protocolId } });
/** A protocol file's name: what a person or the export calls it, ending .py, safe as a multipart file name. */
export function protocolFile(name) {
    const base = String(name ?? '').replace(/\.py$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'protocol';
    return `${base}.py`;
}
