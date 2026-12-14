import test from 'node:test';
import assert from 'node:assert/strict';
import RAPIER from '@dimforge/rapier3d-compat';
import {SimEngine} from '../../../runtime/adapters/sim-engine.js';
import {toTissueFrame, StationController, seatReference, workspaceReference, reachAdjustment} from '../live-body.js';
import {OrganicAgentRuntime} from '../organic-agent.js';
import {motorGates,blendMotorHead} from '../motor-program.js';
import {assetAddress,readFlagship} from '../flagship.js';

test('world contact follows a rotated segment back to its local tissue coordinates',()=>{
    const k=Math.SQRT1_2;
    const result=toTissueFrame({at:[1,2,0],yaw:Math.PI/2},
        {p:[1,2.1,1.04],q:[0,0,k,k]},{p:[4,5,1],q:[k,0,0,k]},
        [4.025,5,1.03],[0,0,1]);
    for(const [i,v] of [125,30,1040].entries())assert.ok(Math.abs(result.pointLocalMm[i]-v)<1e-6);
    for(const [i,v] of [0,1,0].entries())assert.ok(Math.abs(result.normalLocal[i]-v)<1e-6);
});

test('a supported mass gives equal and opposite world impulses on both colliders',async()=>{
    await RAPIER.init({});
    const scene={name:'check-load',hz:240,iterations:16,gravity:[0,0,-9.81],bodies:[
        {id:'platform',type:'fixed',at:[1,2,.35],shape:{type:'box',hx:.6,hy:.6,hz:.05}},
        {id:'load',type:'dynamic',mass:5,at:[1,2,.46],shape:{type:'box',hx:.05,hy:.05,hz:.05}},
    ]};
    const engine=new SimEngine(scene,{rapier:RAPIER});
    try{
        const sum=[0,0];
        for(let i=0;i<240;i++){
            engine.step();
            if(i<120)continue;
            for(const [k,id] of ['load','platform'].entries()){
                engine.forEachBodyContact(id,(other,p,n,j)=>{
                    assert.notEqual(other.id,id);
                    assert.ok(Math.abs(p[2]-.4)<.005);
                    assert.ok(Math.abs(p[0]-1)<.07 && Math.abs(p[1]-2)<.07);
                    sum[k]+=n[2]*j;
                });
            }
        }
        assert.ok(Math.abs(sum[0]/(.5*5*9.81)-1)<.04,JSON.stringify(sum));
        assert.ok(Math.abs(sum[0]+sum[1])<.01);
    }finally{engine.dispose();}
});

test('physical agent progress requires measured arrival and cannot advance a frozen pelvis',()=>{
    const rt=new OrganicAgentRuntime({agents:[{id:'worker',at:[0,0,0],goals:[
        {kind:'approach_station',targetPos:[2,0,1],priority:1}]}]});
    const a=rt.agents.get('worker'), controller=new StationController();
    const measured={position:[0,0,0],yaw:0,seated:false,velocity:[0,0,0]};
    const peers=new Map([['worker',measured]]);
    for(let i=0;i<30;i++){
        const out=rt.step({dt:.05,physicalAgents:peers});
        const motion=out.locomotion.worker;
        controller.step({engine:{scene:{bodies:[]}},agent:a,measured,peers,motion,commands:{},dt:.05});
        assert.ok(motion.vx>0 && motion.vx<=.78);
        assert.deepEqual(a.pose.position,[0,0,0]);
        assert.equal(a.mind.goals[0].status,'active');
    }
    measured.position=[1.91,0,0];
    rt.step({dt:.05,physicalAgents:peers});
    assert.equal(a.mind.goals[0].status,'achieved');
});

test('a seat goal cannot lower a worker onto a missing chair or a chair in front',()=>{
    const controller=new StationController();
    const agent={mind:{lastIntention:{action:'use_seat',targetId:'seat'}},bio:{anthropometry:{heightM:1.7}}};
    const measured={position:[0,0,0],yaw:0,velocity:[0,0,0]};
    const engine={bodies:new Map()};
    const step=()=>controller.step({engine,agent,measured,commands:{},motion:{},dt:.05});
    step();
    assert.equal(controller.seat,null);
    const b={spec:{type:'fixed',at:[.41,0,.23],shape:{hz:.23}}};
    engine.bodies.set('seat',b);
    step();
    assert.equal(controller.seat,null);
    b.spec.at[0]=-.41;
    step();
    assert.ok(controller.seat.progress>0);
    assert.ok(seatReference({},1,.8).spine_lower>seatReference({},1).spine_lower);
});

test('bounded motor gates normalize mixed intent and reject negative strength',()=>{
    const v=new Float64Array(28);
    v[11]=.7;v[13]=.25;v[17]=.32;
    const g=motorGates(v);
    assert.ok(Math.abs(Object.values(g).reduce((a,b)=>a+b,0)-1)<1e-10);
    assert.throws(()=>blendMotorHead({deltas:{}},g,-.1),/blend/);
});

test('archive reader parses placements without executing TSX or allowing traversal',()=>{
    const uri='cloud://home/user-commandagi/assets/objaverse/';
    assert.equal(assetAddress(uri+'../model.glb'),null);
    assert.equal(assetAddress(uri+'%2e%2e/model.glb'),null);
    const data=readFlagship('office-2026',`
        throw Error("must never run");
        <box id="floor-1" center={[0,0,-100]} size={[8000,12000,200]}/>
        <externalPart id="desk-1" fileName="${uri}set/file.glb" placement={{position: [1000, 20, 30], quaternion: [0, 0, 0, 1], scale: 0.1}}/>
    `);
    assert.deepEqual(data.boxes[0].size,[8,12,.2]);
    assert.equal(data.props[0].at[0],1);
});

test('a walker anticipates visible crossing traffic using measured relative velocity only',()=>{
    const trial=(peerV,ownV=[0,0],walls=[])=>{
        const rt=new OrganicAgentRuntime({seed:872,enableCloth:false,walls,agents:[
            {id:'walker',at:[0,0,0],yaw:0,goals:[{kind:'approach_station',targetPos:[3,0,1],priority:1}]},
            {id:'peer',at:[1.1,.1,0],yaw:Math.PI}]});
        const own={position:[0,0,0],yaw:0,comVelocity:ownV,velocity:[...ownV,0]};
        const other={position:[1.1,.1,0],yaw:Math.PI,comVelocity:peerV,velocity:[...peerV,0]};
        const peers=new Map([['walker',own],['peer',other]]);
        const agent=rt.agents.get('walker');
        const motion=rt.step({dt:.05,physicalAgents:peers}).locomotion.walker;
        const controller=new StationController();
        controller.speed=.66;
        controller.step({engine:{scene:{bodies:[]}},agent,measured:own,peers,motion,commands:{},dt:.05});
        assert.deepEqual(agent.pose.position,[0,0,0]);
        assert.equal(agent.mind.goals[0].status,'active');
        return {motion,obs:agent._lastObs};
    };
    const incoming=trial([-.9,0],[.4,0]);
    assert.deepEqual(incoming.obs.vision.visibleAgents[0].velocity,[-.9,0,0]);
    assert.equal(incoming.obs.proxemics.nearestIntrusion,null);
    assert.equal(incoming.motion.phase,'giving_way');
    assert.ok(incoming.motion.vx<.66 && incoming.motion.vx>.5);
    for(const sample of [trial([.9,0]),trial([.7,0],[.7,0]),trial([0,1]),
        trial([-.9,0],[.4,0],[{id:'wall',at:[.55,0,1],shape:{type:'box',hx:.04,hy:1,hz:1}}])])
        assert.notEqual(sample.motion.phase,'giving_way');
});

test('automatic motor gates fade across intent changes at the same rate for different control ticks',async()=>{
    const {smoothMotorGates}=await import('../motor-program.js');
    const start={rest:1,speak:0,reach:0,yield:0},next={rest:0,speak:0,reach:1,yield:0};
    const once=smoothMotorGates(start,next,.1);
    const twice=smoothMotorGates(smoothMotorGates(start,next,.05),next,.05);
    assert.ok(once.reach>0&&once.reach<1);
    assert.ok(Math.abs(once.reach-twice.reach)<1e-12);
    assert.ok(Math.abs(once.reach+once.rest-1)<1e-12);
    assert.equal(start.rest,1);
    const alarm={rest:0,speak:0,reach:0,yield:1};
    assert.deepEqual(smoothMotorGates(start,alarm,.05),alarm);
});

test('small heading noise does not swap arms during a reach across the midline',()=>{
  const intent={action:'reach',attentionPoint:[.6,.05,1.15]};
  const agent={mind:{lastIntention:intent},motor:{joints:{spine_upper:0}}};
  const measured={position:[0,0,0],q:{},yaw:0};
  const a=workspaceReference(agent,measured,null,.05);
  assert.equal(a.gesture,'l');
  intent.attentionPoint[1]=-.018;
  measured.gesture=a.gesture;
  assert.equal(workspaceReference(agent,measured,a.q,.05).gesture,'l');
  intent.attentionPoint[1]=-.3;
  assert.equal(workspaceReference(agent,measured,a.q,.05).gesture,'r');
  intent.action='listen';
  assert.equal(workspaceReference(agent,measured,a.q,.05).gesture,null);
});

test('reach feedback reduces endpoint error in a rotated frame and stays bounded at singular poses',()=>{
  for(const sign of [-1,1]){
    const columns=[[0,sign*.4,.3],[-sign*.5,0,0],[0,sign*.25,.12]];
    const error=[sign*.04,sign*.06,.025];
    const update=reachAdjustment(columns,error);
    const residual=error.map((x,j)=>x-columns.reduce((s,c,i)=>s+c[j]*update[i],0));
    assert(Math.hypot(...residual)<.5*Math.hypot(...error));
    assert(reachAdjustment([[0,0,0],columns[0],columns[0]],[8,9,10]).every(v=>Number.isFinite(v) && Math.abs(v)<=.35));
  }
});
