// Weight-space control for the frozen 28→64→64→14 neuromuscular policy.
// Task vectors are learned together against the same base checkpoint. Only
// the eight upper-body rows change. The last column of each delta is a bias.
const outputs = {
    l_ankle_pitch:'ankle_l', r_ankle_pitch:'ankle_r',
    l_hip_pitch:'hip_l', r_hip_pitch:'hip_r',
    neck_yaw_cmd:'neck_turn', neck_pitch_cmd:'neck_nod',
    spine_yaw_cmd:'spine_upper_twist', spine_pitch_cmd:'spine_upper',
    r_shoulder_pitch_cmd:'shoulder_r', r_elbow_flex_cmd:'elbow_r',
    l_shoulder_pitch_cmd:'shoulder_l', l_elbow_flex_cmd:'elbow_l',
};
const modes=['reach','speak','yield','rest'];
const clip=(v,l,h)=>Math.max(l,Math.min(h,v));

export function compileMotorProgram(raw,edits=null) {
    if(raw?.layers?.[0]?.weight)return raw;
    if(raw?.schema!=='commandagi.organic-human-motor.v1'||raw.activation!=='silu')
        throw Error('Unsupported organic motor checkpoint');
    const layers=raw.layers.map(({W,b},i)=>({
        weight:W,bias:b,activation:i===raw.layers.length-1?'linear':'silu',
    }));
    const last=layers.at(-1);
    if(edits) {
        const valid=edits.schema==='worldsim.motor-edits.v1' &&
            JSON.stringify(edits.output_names)===JSON.stringify(raw.output_names.slice(6)) &&
            modes.every(m=>{
                const matrix=edits.deltas?.[m];
                return matrix?.length===8 && matrix.every(row=>row.length===last.weight[0].length+1 &&
                    row.every(x=>Number.isFinite(x)&&Math.abs(x)<1));
            });
        if(!valid)throw Error('Incompatible motor task vectors');
    }
    return {schema:raw.schema,obsMean:raw.input_mean,obsStd:raw.input_std,layers,
        jointOrder:raw.output_names.map(n=>outputs[n]??null),bounds:raw.output_bounds,
        deltas:edits?.deltas??null};
}

// A sparse manual mixture leaves any unused weight on the base network.
// null restores the intent-dependent gates. Copy the spec at the API edge.
export function motorSettings({strength=1,mix=null}={}) {
    if(!Number.isFinite(strength)||strength<0||strength>1)throw RangeError('Motor strength must be in [0, 1]');
    if(mix===null)return {strength,mix};
    if(typeof mix!=='object'||Array.isArray(mix)||Object.keys(mix).some(k=>!modes.includes(k)))
        throw TypeError('Expected reach, speak, yield or rest weights');
    const weights=Object.fromEntries(modes.map(k=>[k,Object.hasOwn(mix,k)?mix[k]:0]));
    if(modes.some(k=>!Number.isFinite(weights[k])||weights[k]<0)||
        modes.reduce((v,k)=>v+weights[k],0)>1+1e-12)
        throw RangeError('Expected a nonnegative motor mix summing to at most one');
    return {strength,mix:weights};
}

export function motorGates(obs) {
    const reach=clip(obs[13]*1.5,0,1);
    const speak=clip(obs[17]*1.8,0,1)*(1-reach);
    const retreat=clip(Math.hypot(obs[11],obs[12]),0,1)*(1-reach-speak);
    return {reach,speak,yield:retreat,rest:Math.max(0,1-reach-speak-retreat)};
}

// A continuous first-order filter on the weights avoids instantly swapping
// whole output rows between speech and pointing. A new yield cue takes
// priority immediately. Manual mixes bypass the filter in the controller.
export function smoothMotorGates(previous,next,dt) {
    if(!previous || next.yield>previous.yield)return next;
    const alpha=-Math.expm1(-Math.max(0,dt)/.12);
    return Object.fromEntries(modes.map(k=>[k,previous[k]*(1-alpha)+next[k]*alpha]));
}

// Compose W0 + Σ a_i ΔW_i before inference. Hidden layers and the source
// arrays are immutable. Zero strength is the unmodified checkpoint.
export function blendMotorHead(program,gates,strength=1) {
    if(!program.deltas || strength===0)return program.layers.at(-1);
    if(!Number.isFinite(strength)||strength<0||strength>1||
        modes.some(k=>!Number.isFinite(gates[k])||gates[k]<0)||
        modes.reduce((v,k)=>v+gates[k],0)>1.000001)throw Error('Invalid motor blend');
    const base=program.layers.at(-1);
    const weight=base.weight.slice(),bias=base.bias.slice();
    for(let o=6;o<weight.length;o++){
        const row=weight[o]=Float64Array.from(weight[o]);
        for(const name of modes){
            const a=strength*gates[name];
            if(!a)continue;
            const delta=program.deltas[name][o-6];
            bias[o]+=a*delta[row.length];
            for(let j=0;j<row.length;j++)row[j]+=a*delta[j];
        }
    }
    return {weight,bias,activation:base.activation};
}

// Express an attended target in the agent frame at shoulder height. Clamp
// outside the trained workspace and suppress reach when facing away.
export function motorObservation({motor,agent,intention,measured,yaw,pitch,shift,fatigue,speech,height}) {
    const {position:p,yaw:heading}=agent.pose;
    const c=Math.cos(heading),s=Math.sin(heading);
    const local=([x,y])=>[c*x+s*y,-s*x+c*y];
    const [vx,vy]=local(measured?.comVelocity??[0,0]);
    const [dx,dy]=local(measured?.comOffset??[0,0]);
    const [ux,uy]=local(intention.yieldVector??[0,0]);
    const a=intention.attentionPoint;
    const [x,y]=a?local([a[0]-p[0],a[1]-p[1]]):[0,0];
    const z=a?a[2]-p[2]-height*(measured?.seated ? .59 : .81):0;
    const reach=x>.1 && x<1.25 && Math.abs(y)<.78 && z>-.8 ?
        (intention.action==='reach'?1:intention.action==='inspect' ? .46 : 0):0;
    const q=measured?.q??motor.joints;
    return [clip(dx,-.15,.15),clip(dy,-.15,.15),clip(vx,-.65,.65),clip(vy,-.65,.65),
        motor.comPitch,motor.comRoll,motor.comPitchVel,motor.comRollVel,
        yaw,pitch,shift,ux,uy,reach,clip(x,.15,.55),clip(y,-.35,.35),clip(z,-.35,.32),speech,
        ...['neck_turn','neck_nod','spine_upper_twist','spine_upper','shoulder_r','elbow_r','shoulder_l','elbow_l']
            .map(k=>q[k]??motor.joints[k]??0),
        fatigue,Math.sin(agent.bio.physiology.breath_phase??0)];
}
