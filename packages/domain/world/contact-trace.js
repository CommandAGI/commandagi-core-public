// Trace actuator-driven edges separately from passive settling/gravity-rest
// outputs and genuinely unattributed unexpected outputs.
export class ContactTrace {
    constructor(auditor, options = {}) {
        this.auditor = auditor;
        this.latest = new Map();
        this.linked = {};
        this.passive = {};
        this.unattributed = {};
        this.jointAttribution = {};
        this.contactWindowS = options.contactWindowS ?? 0.04;
        this.settleWindowS = options.settleWindowS ?? 0.08;
        this.topJoints = options.topJoints ?? 5;
        this.minJointEffort = options.minJointEffort ?? 1e-4;
        this.startTime = null;
    }

    markReset(time = 0) {
        this.startTime = Number.isFinite(time) ? time : 0;
    }

    _normalizeJointEfforts(jointEfforts) {
        if (!jointEfforts) return null;
        const raw = [];
        if (Array.isArray(jointEfforts)) {
            for (const item of jointEfforts) {
                if (Array.isArray(item) && item.length >= 2) {
                    const effort = Number(item[1]);
                    if (Number.isFinite(effort) && Math.abs(effort) >= this.minJointEffort) {
                        raw.push({ joint: String(item[0]), effort, absEffort: Math.abs(effort) });
                    }
                } else if (item && typeof item === 'object') {
                    const joint = item.joint ?? item.name ?? item.id;
                    const effort = Number(item.effort ?? item.tau ?? item.torque ?? item.magnitude);
                    if (joint != null && Number.isFinite(effort) && Math.abs(effort) >= this.minJointEffort) {
                        raw.push({ joint: String(joint), effort, absEffort: Math.abs(effort) });
                    }
                }
            }
        } else if (typeof jointEfforts === 'object') {
            for (const [joint, val] of Object.entries(jointEfforts)) {
                const effort = Number(val);
                if (Number.isFinite(effort) && Math.abs(effort) >= this.minJointEffort) {
                    raw.push({ joint: String(joint), effort, absEffort: Math.abs(effort) });
                }
            }
        }
        if (!raw.length) return null;
        raw.sort((a, b) => b.absEffort - a.absEffort);
        return raw.slice(0, this.topJoints).map(({ joint, effort, absEffort }) => ({
            joint,
            effort: Number(effort.toFixed(6)),
            absEffort: Number(absEffort.toFixed(6)),
        }));
    }

    touch(action, body, hand, effort, impulse, time, jointEfforts = null) {
        if (!action || !body) return;
        const joints = this._normalizeJointEfforts(jointEfforts);
        let eff = Number(effort);
        if (!(eff > 0) && joints?.length) {
            eff = Math.hypot(...joints.map(j => j.effort));
        }
        if (!(eff > 0 && impulse > 0)) return;
        if (this.startTime === null && Number.isFinite(time)) this.startTime = time;
        this.latest.set(body, { action, body, hand, effort: eff, impulse, time, jointEfforts: joints });
    }

    _isPassiveEdge(record, step, time, context) {
        if (record?.passive === true || context?.passive === true) return true;
        if (step === 0) return true;
        if (this.startTime !== null && Number.isFinite(time) && (time - this.startTime) <= this.settleWindowS) {
            return true;
        }
        if (context && Object.prototype.hasOwnProperty.call(context, 'action')) {
            const act = context.action;
            if (!act) return true;
            const mag = Number(act.magnitude ?? 0);
            const hasGrip = act.detail?.grip !== undefined && act.detail?.grip !== null;
            if (!(mag > 1e-9) && !hasGrip) return true;
        }
        return false;
    }

    output(record, step, time, context = null) {
        const { sourceId, channel } = record;
        const body = ({ SW_TACT: 'bb-tact-switch', SW_WALL_TOGGLE: 'light-switch-toggle' })[sourceId]
            ?? sourceId.replace(/^piano-key-/, 'pkey-');
        const sources = body === 'hex-pencil' ? [body, 'pencil-chuck', 'guide-carriage']
            : body === 'rubber-eraser' ? [body, 'eraser-grip'] : [body];
        const hit = sources.map(id => this.latest.get(id)).filter(Boolean).sort((a, b) => b.time - a.time)[0];
        if (!hit || time - hit.time > this.contactWindowS) {
            if (this._isPassiveEdge(record, step, time, context)) {
                this.passive[channel] = (this.passive[channel] ?? 0) + 1;
                return 'passive';
            }
            this.unattributed[channel] = (this.unattributed[channel] ?? 0) + 1;
            return 'unattributed';
        }
        const cause = { sourceId: hit.hand, targetId: hit.body, channel, time: hit.time, step: hit.action.step };
        const log = event => this.auditor.recordEvent(event).id;
        const command = log({ ...cause, ...hit.action, stage: 'action' });
        const effortDetail = hit.jointEfforts?.length
            ? {
                joints: hit.jointEfforts,
                topJoint: hit.jointEfforts[0].joint,
                topEffort: hit.jointEfforts[0].effort,
                totalNorm: Number(hit.effort.toFixed(6)),
            }
            : null;
        const effort = log({ ...cause, stage: 'joint_effort', magnitude: hit.effort, detail: effortDetail, parentEventId: command });
        const impulse = log({ ...cause, stage: 'contact_impulse', magnitude: hit.impulse, parentEventId: effort });
        const transducer = log({ ...record, step, time, stage: 'transducer', parentEventId: impulse });
        log({ ...record, step, time, stage: 'output', parentEventId: transducer });
        this.linked[channel] = (this.linked[channel] ?? 0) + 1;
        if (effortDetail) {
            const cur = this.jointAttribution[channel] ?? { count: 0, lastTopJoint: null, lastJoints: [], peakByJoint: {} };
            cur.count += 1;
            cur.lastTopJoint = effortDetail.topJoint;
            cur.lastJoints = effortDetail.joints;
            for (const j of effortDetail.joints) {
                cur.peakByJoint[j.joint] = Math.max(cur.peakByJoint[j.joint] ?? 0, j.absEffort);
            }
            this.jointAttribution[channel] = cur;
        }
        return 'linked';
    }
}
