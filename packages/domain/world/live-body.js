import {walkMap,planWalk} from './sim-paths.js';
// Contact points move with their own bone. Undo that bone's current transform,
// restore the bind frame, then undo the avatar's placement, just as skinning
// does in reverse. SI at the engine boundary, mm in the tissue solver.
const inv = ([x,y,z,w]) => [-x,-y,-z,w];
function rotate([x,y,z,w], [a,b,c]) {
    const u=2*(y*c-z*b), v=2*(z*a-x*c), t=2*(x*b-y*a);
    return [a+w*u+y*t-z*v, b+w*v+z*u-x*t, c+w*t+x*v-y*u];
}
const difference = (a,b) => a.map((v,i)=>v-b[i]);
export function toTissueFrame({ at, yaw }, bind, current, point, normal) {
    const undo = [0,0,-Math.sin(yaw/2),Math.cos(yaw/2)];
    const toBind = v => rotate(bind.q,rotate(inv(current.q),v));
    const origin = difference(bind.p,at);
    const delta = toBind(difference(point,current.p));
    return {
        pointLocalMm: rotate(undo,delta.map((v,i)=>1000*(v+origin[i]))),
        normalLocal: rotate(undo,toBind(normal)),
    };
}

const vec = v => [v.x,v.y,v.z];
const pose = rb => {
    const r = rb.rotation();
    return { p: vec(rb.translation()), q: [r.x,r.y,r.z,r.w] };
};

export class LiveBody {
    constructor(skin,engine) {
        this.skin=skin;
        this.engine=engine;
        this.solver=skin.softTissueSolver;
        this.segments=skin.slots.map((id,i)=>({id,bind:skin.start[i],rb:engine.bodies.get(id)?.rb})).filter(b=>b.rb);
        this.root=this.segments.find(s=>s.id===skin.unit+'-pelvis');
        this.joints=engine.layout.joints.filter(j=>j.id.startsWith(skin.unit+'-')).map(j=>({
            at:j.at, name:j.id.slice(skin.unit.length+1).replaceAll('-','_')
        }));
        this.states=new Float32Array(skin.tissueMap.weldedCount*4);
        this.patches=new Map();
        this.elapsed=0;
        this.previousVelocity=vec(this.root.rb.linvel());
        this.massKg=this.segments.reduce((sum,b)=>sum+b.rb.mass(),0);
        this.contactMoment=[0,0,0];
        this.footImpulse=[0,0];
    }

    // Integrate *all* impulses, including short impacts between rendered frames.
    sample() {
        this.elapsed+=this.engine.dt;
        for (const segment of this.segments) {
            let current;
            this.engine.forEachBodyContact(segment.id,(other,point,normal,impulse)=>{
                if (other.spec.unit===this.skin.unit) return;
                current ??= pose(segment.rb);
                const {pointLocalMm:p,normalLocal:n}=toTissueFrame(this.skin,segment.bind,current,point,normal);
                const foot=segment.id.includes('-foot-');
                const radiusMm=foot?52:segment.id.includes('-hand-')?35:85;
                // Preserve distinct heel/forefoot load and opposing normals.
                const key=[segment.id,other.id,foot?Math.floor(p[0]/95):0,...n.map(Math.round)].join('/');
                let patch=this.patches.get(key);
                if (!patch) {
                    patch={body:segment.id,other:other.id,pointLocalMm:[0,0,0],normalLocal:[0,0,0],forceN:0,radiusMm};
                    if(foot && n[2]>.5)patch.kind='plantar';
                    if(other.spec.shape?.type==='sphere')patch.surfaceRadiusMm=1000*other.spec.shape.r;
                    this.patches.set(key,patch);
                }
                // Resolve vertical support in the world frame before averaging
                // normals in bind space. A ramp or grate also carries weight.
                patch.verticalImpulse=(patch.verticalImpulse??0)+impulse*normal[2];
                if(foot && normal[2]>0){
                    const load=impulse*normal[2];
                    this.footImpulse[segment.id.endsWith('-l')?0:1]+=load;
                    for(let k=0;k<3;k++)this.contactMoment[k]+=load*point[k];
                }
                patch.forceN+=impulse;
                const alpha=impulse/patch.forceN;
                for (let i=0; i<3; i++) {
                    patch.pointLocalMm[i]+=alpha*(p[i]-patch.pointLocalMm[i]);
                    patch.normalLocal[i]+=alpha*(n[i]-patch.normalLocal[i]);
                }
            });
        }
    }

    measure(frame) {
        const q={},qd={};
        for(const {name,at} of this.joints) {
            if(!Number.isFinite(frame[at])) continue;
            q[name]=frame[at];
            qd[name]=this.elapsed && this.q?.[name]!==undefined ? (q[name]-this.q[name])/this.elapsed : 0;
        }
        this.q=q;
        this.qd=qd;
        return {q,qd};
    }

    solve(muscleState,physiology) {
        const contactWrenches=Array.from(this.patches.values());
        const dt=this.elapsed;
        let supportN=0,seatN=0;
        for(const patch of contactWrenches) {
            patch.forceN/=dt;
            patch.verticalN=patch.verticalImpulse/dt;
            delete patch.verticalImpulse;
            if(patch.body.includes('-foot-')) supportN+=patch.verticalN;
            if(/chair|cushion|bench|seat|stool/.test(patch.other) &&
                /pelvis|thigh/.test(patch.body)) seatN+=patch.verticalN;
        }
        this.patches.clear();
        this.elapsed=0;
        const rb=this.root.rb, velocity=vec(rb.linvel());
        const state=this.solver.solveStep({
            dt, poseState:{...this.q,rootQuat:pose(rb).q}, muscleState, contactWrenches,
            gravityWorld:this.engine.gravity, rootAngVelWorld:vec(rb.angvel()),
            rootLinAccelWorld:difference(velocity,this.previousVelocity).map(v=>dt?v/dt:0),
            respiration:{phase:physiology?.breath_phase,depth:physiology?.breath_depth},
        });
        this.previousVelocity=velocity;
        let maxPressureKPa=0, maxIndentMm=0, maxDisplacementMm=0;
        for(let i=0;i<state.contactIndentMm.length;i++) {
            this.states[4*i]=state.erythemaField[i];
            this.states[4*i+1]=Math.max(0,state.compressionStrain[i]);
            this.states[4*i+2]=Math.max(0,-state.compressionStrain[i]);
            this.states[4*i+3]=this.skin.nailMaskWelded?.[i]??0;
            maxPressureKPa=Math.max(maxPressureKPa,state.contactPressureKpa[i]);
            maxIndentMm=Math.max(maxIndentMm,-state.contactIndentMm[i]);
            const d=state.dispLocalMm;
            maxDisplacementMm=Math.max(maxDisplacementMm,Math.hypot(d[3*i],d[3*i+1],d[3*i+2]));
        }
        this.visual={dispLocalMm:state.dispLocalMm,tissueStateWelded:this.states,opticalChannelsWelded:state.opticalChannels};
        // Centre of pressure uses each substep contact's world coordinates,
        // before remapping the contact to skin space or averaging forces.
        const total=this.footImpulse[0]+this.footImpulse[1];
        const plantar={leftN:this.footImpulse[0]/dt,rightN:this.footImpulse[1]/dt,
            centerOfPressureM:total>1e-8?this.contactMoment.map(x=>x/total):null};
        this.footImpulse.fill(0);
        this.contactMoment.fill(0);
        let seatTravelMm=0;
        for(const patch of contactWrenches){
            if(!patch.other.endsWith('-pan')||!patch.other.startsWith('chair-'))continue;
            const pan=this.engine.bodies.get(patch.other);
            if(pan)seatTravelMm=Math.max(seatTravelMm,1000*(pan.spec.at[2]-pan.rb.translation().z));
        }
        this.telemetry={step:state.stepCount,dt,massKg:this.massKg,plantar,supportN,seatN,seatTravelMm,maxPressureKPa,maxIndentMm,maxDisplacementMm,contactWrenches};
    }
}

const cross=([a,b,c],[x,y,z])=>[b*z-c*y,c*x-a*z,a*y-b*x];
const dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];

// Damped least squares in task space. Three positive pivots even when a
// straight elbow puts two joint axes on the same line.
export function reachAdjustment(columns,error) {
    const matrix=error.map((v,i)=>[
        ...error.map((_,j)=>columns.reduce((s,c)=>s+c[i]*c[j],i===j?.0121:0)),v
    ]);
    for(let k=0;k<3;k++){
        const pivot=matrix[k][k];
        for(let j=k;j<4;j++)matrix[k][j]/=pivot;
        for(let i=0;i<3;i++)if(i!==k){
            const scale=matrix[i][k];
            for(let j=k;j<4;j++)matrix[i][j]-=scale*matrix[k][j];
        }
    }
    const v=matrix.map(row=>row[3]);
    return columns.map(c=>Math.max(-.35,Math.min(.35,dot(c,v))));
}

// Estimate the endpoint Jacobian from the live anatomy. Both lever arms
// and joint axes follow the measured rotation of the parent link.
export function reachFeedback(live,side,target,position,commands,dt) {
    const {engine,skin:{unit}}=live;
    const hand=unit+'-hand-'+side;
    const endpoint=vec(engine.bodies.get(hand).rb.translation());
    const delta=difference(target,position);
    const d=Math.hypot(delta[0],delta[1]);
    if(d<.12)return null;
    const contact=live.telemetry?.contactWrenches.filter(w=>w.body===hand)
        .reduce((f,w)=>f+w.forceN,0)??0;
    // Point with the distal end of the hand. Back off if it meets a ledge.
    const gap=.11+Math.min(.12,.004*contact);
    const error=difference(target,endpoint);
    for(let i=0;i<2;i++)error[i]-=gap*delta[i]/d;
    const columns=[],joints=[];
    for(const joint of ['shoulder','elbow']){
        const id=unit+'-'+joint+'-'+side;
        // Multi-axis motors point back to their parent constraint.
        const motor=engine.motorOf(id)?.spec;
        const spec=motor?.c??motor;
        if(!spec?.anchor_a)return null;
        const parent=pose(engine.bodies.get(spec.a).rb);
        const arm=difference(difference(endpoint,parent.p),rotate(parent.q,spec.anchor_a));
        for(const dof of [spec,...(spec.dofs??[])]){
            columns.push(cross(rotate(parent.q,dof.axis),arm));
            joints.push(dof.id.slice(unit.length+1).replaceAll('-','_'));
        }
    }
    const update=reachAdjustment(columns,error);
    for(const [i,name] of joints.entries()){
        const last=live.q[name];
        if(!Number.isFinite(last)||!Number.isFinite(commands[name]))continue;
        const desired=last+update[i];
        const mix=1-Math.exp(-dt/.1);
        const correction=Math.max(-.17,Math.min(.17,mix*(desired-commands[name])));
        commands[name]+=correction;
    }
    return {centreDistanceM:Math.hypot(...difference(target,endpoint)),contactN:contact};
}

// Convert attended points into a smooth, reachable hand reference. A pointing
// gesture stops short of a display. The tracker is a proposal, so large IK
// residuals fade back to the bounded anatomical reference.
export function workspaceReference(agent, measured, previous, dt) {
    const intent=agent.mind.lastIntention;
    const q={...agent.motor.joints};
    // Reset axial rotation after a seated task, including during rise.
    q.shoulder_l_twist=0;
    q.shoulder_r_twist=0;
    const target=intent.attentionPoint;
    let gesture=null;
    if (target && (intent.action==='inspect' || intent.action==='reach')) {
        const [x,y,z]=difference(target,measured.position);
        const c=Math.cos(measured.yaw),s=Math.sin(measured.yaw);
        const ahead=x*c+y*s, left=y*c-x*s;
        const height=agent.look?.height_m??1.74;
        if (ahead>0.12 && ahead<1.25 && Math.abs(left)<.78 && z>.55) {
            // A small change in stance must not switch hands mid-reach.
            const previousSide=intent.action==='reach'?measured.gesture:null;
            const side=previousSide && Math.abs(left)<.12 ? previousSide : left>.04?'l':'r';
            const sign=side==='l'?1:-1;
            const reach=intent.action==='reach';
            const raise=Math.atan2(ahead,Math.max(.05,.81*height-z));
            q['shoulder_'+side]=Math.min(1.42,raise*(reach ? .91 : .44));
            q['shoulder_'+side+'_abduct']=Math.max(-.10,Math.min(.43,(left*sign-.11*height)*.85));
            q['elbow_'+side]=reach ? .28 : Math.min(1.10,.58+.38*raise);
            q['wrist_'+side]=-.11;
            q.spine_upper+=Math.min(.105,.12*ahead);
            gesture=side;
        }
    }
    const alpha=1-Math.exp(-dt/.20);
    for (const name of Object.keys(q)) {
        const last=previous?.[name]??measured.q[name]??q[name];
        const rate=name.startsWith('neck')?5:2.4;
        if (/^(shoulder|elbow|wrist|spine_upper)/.test(name))
            q[name]=last+Math.max(-rate*dt,Math.min(rate*dt,alpha*(q[name]-last)));
    }
    return {q,gesture};
}

export function measuredPlacement(live) {
    const {skin,root}=live;
    const current=pose(root.rb);
    const offset=rotate(current.q,rotate(inv(root.bind.q),difference(skin.at,root.bind.p)));
    const forward=rotate(current.q,[1,0,0]);
    let mass=0,px=0,py=0,vx=0,vy=0,feet=0,fx=0,fy=0;
    for(const {rb,id} of live.segments){
        const m=rb.mass(),p=rb.worldCom(),v=rb.linvel();
        mass+=m;
        px+=p.x*m;py+=p.y*m;vx+=v.x*m;vy+=v.y*m;
        if(id.includes('-foot-')){fx+=p.x;fy+=p.y;feet++;}
    }
    return {
        position:[current.p[0]+offset[0],current.p[1]+offset[1],skin.at[2]],
        yaw:Math.atan2(forward[1],forward[0]),
        upright:current.p[2]>root.bind.p[2]-.08 && (live.telemetry?.supportN??0)>.5*mass*9.81,
        seated:(live.telemetry?.seatN??0)>50 && current.p[2]<root.bind.p[2]-.18,
        seatId:live.telemetry?.contactWrenches.find(p=>/pelvis|thigh/.test(p.body) &&
            /chair|cushion|seat|bench|stool/.test(p.other) && p.verticalN>0)?.other,
        velocity:vec(root.rb.linvel()),q:live.q,
        comVelocity:mass?[vx/mass,vy/mass]:[0,0],
        comOffset:mass&&feet?[px/mass-fx/feet,py/mass-fy/feet]:[0,0],
    };
}

// Lower with the knees flexed and the trunk over the feet. For the reverse
// transfer, first bring the centre of mass forward over the planted feet,
// then extend the legs before straightening the trunk (sim-humanoid.js).
const smooth=x=>{ const t=Math.max(0,Math.min(1,x)); return t*t*t*(10+t*(-15+6*t)); };
export function seatReference(joints,progress,riseSeconds=-1,params={}) {
    const {bend=.45,tuck=0,delay=0,hip=.34,knee=.32,ankle=.22,spine=.60,lead=.8,extend=2.4}=params;
    const landing=smooth(progress);
    const prep=smooth(riseSeconds/lead);
    const stand=smooth((riseSeconds-lead)/extend);
    const lean=bend*Math.sin(Math.PI*smooth(progress-delay))*(1-prep);
    const weight=landing*(1-stand);
    const q={...joints,spine_lower:.05+lean+(spine-.05)*prep*(1-stand*stand),
        spine_upper:.30*lean+.22*prep*(1-stand*stand)};
    for(const side of ['l','r']){
        const dip=tuck*Math.sin(Math.PI*landing);
        q['hip_'+side]=.06+(1.39+hip*prep)*weight;
        q['knee_'+side]=.12+(1.33+knee*prep)*weight+dip;
        q['ankle_'+side]=.06*(1-weight)+ankle*prep*weight+dip;
        q['shoulder_'+side]=.12+.35*lean+.4*prep*(1-stand);
        q['elbow_'+side]=.24+.27*weight;
    }
    return q;
}

// The planner sees structural footprints and the current positions of
// neighbors. Every command is relative to the measured pelvis orientation.
// A fixed operating point from the rigid-bench search in tune_seating.
// Hold the reference gains constant within a transfer. Only the contact
// solver determines whether the pelvis has settled on the support.
export const SEAT_TRANSFER = Object.freeze({
    bend: 0.5475957072973865,
    tuck: 0.16504728410345323,
    delay: 0.2220077531884548,
    hip: 0.06,
    knee: 0.3894102841000375,
    ankle: 0.19591530470816468,
    spine: 0.42927726471502337,
    lead: 1.179699397199086,
    extend: 2.210001869517474,
});

export class StationController {
    constructor() {
        this.speed=0;
        this.route=null;
        this.seat=null;
    }

    step({engine,agent,measured,peers,motion,commands,dt}) {
        const {position:p,yaw}=measured;
        const intent=agent.mind.lastIntention;
        const wrap=x=>Math.atan2(Math.sin(x),Math.cos(x));
        const distance=pt=>Math.hypot(pt[0]-p[0],pt[1]-p[1]);
        const approach=intent.action==='approach_station' && intent.attentionPoint;
        const wantsSeat=intent.action==='use_seat';
        // Orient the head to a transient sound without stepping away from
        // the seat or spinning mid-stride. Proxemic yielding stays active.
        if(intent.action==='attend_to' && agent.mind.goals.some(g=>g.status==='active' &&
            (g.kind==='use_seat'||g.kind==='approach_station'))){
            motion.heading=yaw;
            motion.turn=false;
        }
        if(!this.seat && wantsSeat && intent.targetId){
            const s=engine.bodies.get(intent.targetId);
            if(s && (s.spec.type==='fixed' || /^chair-hall-chair-\d+-pan$/.test(s.id)) && /chair|bench|stool|seat/.test(intent.targetId)){
                const [x,y,z]=s.spec.at;
                const behind=(p[0]-x)*Math.cos(yaw)+(p[1]-y)*Math.sin(yaw);
                const side=(p[1]-y)*Math.cos(yaw)-(p[0]-x)*Math.sin(yaw);
                const height=agent.bio.anthropometry.heightM;
                const top=z+s.spec.shape.hz;
                // Never fold the knees unless a known support actually
                // occupies the space behind the worker.
                if(Math.abs(behind-.24*height)<.075 && Math.abs(side)<.09 &&
                    top>=.42 && top<=.50 && Math.hypot(...measured.velocity)<.25)
                    this.seat={id:intent.targetId,progress:0,rise:-1,rest:0};
                else if(distance(s.spec.at)<.60){
                    const face=Math.atan2(p[1]-y,p[0]-x);
                    motion.heading=face;
                    motion.turn=Math.abs(wrap(face-yaw))>.16;
                    motion.phase='aligning';
                }
            }
        }
        if(this.seat){
            const s=this.seat;
            const gone=!engine.bodies.has(s.id);
            const shouldRise=approach || intent.action==='stand' ||
                (intent.action==='yield_space' && measured.seated) || gone;
            if(s.rise<0 && s.progress>=1 && shouldRise)s.rise=0;
            if(s.rise>=0)s.rise+=dt;
            else s.progress=Math.min(1,s.progress+dt/2.2);
            const params=engine.seatParameters??SEAT_TRANSFER;
            const target=seatReference(commands,s.progress,s.rise,params);
            for(const [name,value] of Object.entries(target)){
                if(s.progress===1 && s.rise<0 && !/^(hip|knee|ankle)/.test(name)) continue;
                commands[name]=value;
            }
            if(s.rise>=0){
                // Open the elbows laterally before flexing over the feet.
                const opening=smooth(s.rise/.34);
                const straight=smooth((s.rise-(params.lead??.8))/
                    (params.extend??2.4));
                for(const side of ['l','r']){
                    commands['shoulder_'+side+'_twist']=(side==='l'?.32:.39)*(1-opening);
                    commands['shoulder_'+side+'_abduct']=(-.11+.31*opening)*(1-straight);
                    commands['elbow_'+side]=.92*(1-straight)+.24*straight;
                    commands['shoulder_'+side]+=.18*(1-opening);
                }
            }else{
                // Keep hands outside the flexing knees. After the seat bears
                // weight, let the forearms settle inward instead of holding
                // the reaching posture. Follow sounds mainly with the head.
                const k=smooth(s.progress*1.65);
                const resting=measured.seated && s.progress>=.99 && intent.action!=='reach';
                s.rest=Math.min(1,Math.max(0,(s.rest??0)+(resting ? dt/.69 : -dt/.32)));
                const r=smooth(s.rest);
                for(const side of ['l','r']){
                    const shoulder='shoulder_'+side,elbow='elbow_'+side;
                    commands[shoulder]=Math.max(commands[shoulder],(.36-.06*r)*k);
                    commands[elbow]=Math.max(commands[elbow],(.89+.035*r)*k);
                    commands[shoulder+'_abduct']=(.14-.25*r)*k;
                    commands[shoulder+'_twist']=(side==='l'?.32:.39)*r;
                    commands['wrist_'+side]=-.13*r;
                }
                for(const name of ['spine_lower_twist','spine_upper_twist']){
                    if(Number.isFinite(commands[name]))commands[name]*=1-.83*k;
                }
            }
            Object.assign(motion,{vx:0,vy:0,heading:yaw,turn:false,
                phase:s.rise>=0?'standing_up':s.progress<1?'lowering':measured.seated?'seated':'unloaded'});
            if(s.rise>=(params.lead??.8)+(params.extend??2.4))this.seat=null;
            return;
        }
        if(!approach || measured.seated){
            this.speed=0;
            this.route=null;
            if(measured.seated)Object.assign(motion,{vx:0,vy:0,turn:false});
            return;
        }
        if(!this.route || distance(this.route.from)>.65 || this.route.age>.9 ||
           this.route.goal.some((v,i)=>v!==approach[i])){
            if(!this.map || !this.route || this.route.goal.some((v,i)=>v!==approach[i]))
                this.map=walkMap({bodies:engine.scene.bodies.filter(b=>b.type==='fixed' && b.id!=='arch-room')},
                {around:[p,approach]});
            const aside=[];
            for(const [id,peer] of peers){
                if(id===agent.id)continue;
                const [x,y]=peer.position;
                aside.push([x,y,.30]);
            }
            this.route={...planWalk(this.map,p.slice(0,2),approach.slice(0,2),{aside}),age:0,from:p,goal:approach};
        }
        this.route.age+=dt;
        const {points,error}=this.route;
        if(error){
            this.speed=0;
            Object.assign(motion,{vx:0,vy:0,turn:false,heading:yaw,phase:'blocked',error});
            return;
        }
        while(points.length>1 && distance(points[0])<.23)points.shift();
        const next=points[0]??approach;
        const angle=wrap(Math.atan2(next[1]-p[1],next[0]-p[0])-yaw);
        const remaining=distance(approach);
        // Slow down for a predicted crossing without changing the task,
        // the route or the physical root. A current intrusion has already
        // been handled by the motor controller above this layer.
        const crossing=agent._lastObs?.proxemics?.approaching;
        const desired=crossing?0:Math.min(.78,Math.max(0,remaining-.10)*1.45)*Math.max(0,Math.cos(angle));
        this.speed+=Math.max(-1.65*dt,Math.min(1.1*dt,desired-this.speed));
        motion.heading=wrap(yaw+Math.max(-.54,Math.min(.54,angle)));
        motion.turn=Math.abs(angle)>.21 && remaining>.16;
        motion.vx=this.speed;
        motion.vy=Math.sin(angle)*Math.min(this.speed,.18);
        motion.phase=crossing?'giving_way':'approaching';
        if(crossing)motion.crossing={...crossing};
        motion.remaining=remaining;
    }
}
