// Trace actuator-driven edges separately from passive outputs. Gravity,
// spring return and coasting can all produce transducer events on their own.
export class ContactTrace {
    constructor(auditor) {
        this.auditor = auditor;
        this.latest = new Map();
        this.linked = {};
        this.unattributed = {};
    }

    touch(action, body, hand, effort, impulse, time) {
        if (!action || !body || !(effort > 0 && impulse > 0)) return;
        this.latest.set(body,{action,body,hand,effort,impulse,time});
    }

    output(record, step, time) {
        const {sourceId,channel} = record;
        const body = ({SW_TACT:'bb-tact-switch',SW_WALL_TOGGLE:'light-switch-toggle'})[sourceId]
            ?? sourceId.replace(/^piano-key-/, 'pkey-');
        const sources = body === 'hex-pencil' ? [body,'pencil-chuck','guide-carriage']
            : body === 'rubber-eraser' ? [body,'eraser-grip'] : [body];
        const hit = sources.map(id=>this.latest.get(id)).filter(Boolean).sort((a,b)=>b.time-a.time)[0];
        if (!hit || time-hit.time > .04) {
            this.unattributed[channel] = (this.unattributed[channel] ?? 0)+1;
            return;
        }
        const cause = {sourceId:hit.hand,targetId:hit.body,channel,time:hit.time,step:hit.action.step};
        const log = event => this.auditor.recordEvent(event).id;
        const command = log({...cause,...hit.action,stage:'action'});
        const effort = log({...cause,stage:'joint_effort',magnitude:hit.effort,parentEventId:command});
        const impulse = log({...cause,stage:'contact_impulse',magnitude:hit.impulse,parentEventId:effort});
        const transducer = log({...record,step,time,stage:'transducer',parentEventId:impulse});
        log({...record,step,time,stage:'output',parentEventId:transducer});
        this.linked[channel] = (this.linked[channel] ?? 0)+1;
    }
}
