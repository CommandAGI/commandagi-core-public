// Data-only adapter for the 2026-12-14 catalog. Never execute TSX. Only the
// literal placements and known dimensional declarations are consumed here.
import { buildWorkplaceEnvironment } from './workplace-suite.js';
import { buildWarehouseRackBayCad, buildServerCabinet42UCad, buildDeskTopCad,
    buildErgonomicChairCad, buildPottedTreeCad } from './parametric-assets.js';
import { transformMesh, extrudeSketch, sketchRect } from './parametric-cad.js';
import { industrialProp, installLift } from './warehouse-equipment.js';
import { furnishOffice,centerParts } from './office-furnishings.js';
import {fitHall} from './fulfilment-hall.js';
import { tagBodyMaterial } from './physical-integrity-audit.js';

export const FLAGSHIPS = Object.freeze({
    'office-1970s': ['office_1970s','simulations/office-1970s/office-1970s.3d.tsx'],
    'office-1980s': ['office_1970s','simulations/office-1980s/office-1980s.3d.tsx'],
    'office-1990s': ['modern_office','simulations/office-1990s/office-1990s.3d.tsx'],
    'office-2000s': ['modern_office','simulations/office-2000s/office-2000s.3d.tsx'],
    'office-2010s': ['modern_office','simulations/office-2010s/office-2010s.3d.tsx'],
    'office-2020s': ['modern_office','simulations/office-2020s/office-2020s.3d.tsx'],
    'office-2026': ['modern_office','simulations/office-2026/office-2026.3d.tsx'],
    warehouse: ['warehouse_dispatch','simulations/warehouse/warehouse.3d.tsx'],
    'datacenter-hotswap': ['datacenter_noc','simulations/datacenter-hotswap/data-hall.3d.tsx'],
    'fulfilment-center': ['warehouse_dispatch','factories/fulfilment-center/building.3d.tsx'],
});

const metres = v => v.map(x=>x*.001);
function numbers(s,n) {
    const a=s?.split(',').map(x=>Number(x.trim()));
    if(!a || a.length!==n || !a.every(Number.isFinite))throw Error('Expected '+n+' finite coordinates');
    return a;
}
export function assetAddress(uri) {
    const match=/^cloud:\/\/home\/user-commandagi\/assets\/(polyhaven|objaverse)\/([a-zA-Z0-9_.\/-]+)$/.exec(uri);
    if(!match || match[2].split('/').some(s=>!s || s==='..' || s==='.')) return null;
    return {library:match[1],path:match[2],license:match[1]==='polyhaven'?'CC0-1.0':'see source credit'};
}

export function readFlagship(name,source) {
    if(!Object.hasOwn(FLAGSHIPS,name))throw Error('Unknown flagship '+name);
    let hall;
    const boxes=[],props=[],people=[],racks=[],units=[];
    const data=source.replace(/^\s*\/\/.*$/gm,'');
    for(const [,id,center,size] of data.matchAll(/<box id="([^"]+)"[^>]*?center=\{\[([^\]]+)\]\} size=\{\[([^\]]+)\]\}/g)){
        boxes.push({id,at:metres(numbers(center,3)),size:metres(numbers(size,3))});
    }
    for(const [,id,address,pos,quaternion,scale] of data.matchAll(/<externalPart id="([^"]+)"[^>]*?fileName="([^"]+)"[^>]*?position: \[([^\]]+)\], quaternion: \[([^\]]+)\], scale: ([0-9.e+-]+)/g)){
        const asset=assetAddress(address);
        if(!asset)continue;
        const credit=source.split('\n').find(l=>l.startsWith('//')&&l.includes(asset.path.split('/').pop().replace('.glb','')))?.slice(2).trim();
        props.push({id,asset,credit,at:metres(numbers(pos,3)),q:numbers(quaternion,4),scale:Number(scale)});
    }
    for(const line of data.split('\n')){
        if(!line.includes('/human-avatar/definition.tsx') || !line.includes('look:'))continue;
        // These catalog records are JSON except for the identifier keys.
        const literal=line.trim().replace(/,$/,'').replace(/([{,]\s*)([a-zA-Z_]+)\s*:/g,'$1"$2":');
        const {id,at,yaw,look}=JSON.parse(literal);
        if(!Array.isArray(at)||at.length!==3||!at.every(Number.isFinite)||!Number.isFinite(yaw))throw Error('Invalid human placement');
        people.push({id,at,yaw,look});
    }
    if(name==='warehouse'){
        // Recognize the two constant asset roots and Q(yaw) helper in this
        // archive without evaluating expressions or resolving arbitrary URIs.
        for(const [,id,lib,file,p,angle,scale] of data.matchAll(/<externalPart id="([^"]+)"[^>]*fileName=\{\x60\$\{(PH|OBJ)\}\/([^\x60]+)\x60\}[^>]*position: \[([^\]]+)\], quaternion: Q\(([-\d.]+)\), scale: ([0-9.e+-]+)/g)){
            const root=lib==='PH'?'polyhaven/models/':'objaverse/';
            const asset=assetAddress('cloud://home/user-commandagi/assets/'+root+file);
            if(!asset)continue;
            const k=Math.SQRT1_2,c=k*Math.cos(Number(angle)/2),s=k*Math.sin(Number(angle)/2);
            const credit=source.split('\n').find(l=>l.startsWith('//')&&l.includes(file))?.slice(2).trim();
            props.push({id,asset,at:metres(numbers(p,3)),q:[c,s,s,c],scale:Number(scale),credit});
        }
        for(const [,id,p,rot] of data.matchAll(/<unit id="(forklift-parked|amr-bay)"[^>]*position=\{\[([^\]]+)\]\} rotation=\{([-\d.]+)\}/g))
            units.push({id,at:metres(numbers(p,3)),yaw:Number(rot)});
        for(const [,kind,list] of data.matchAll(/solid\("(lane_lines|tyre_scuffs|oil_drips|rack_cartons)"[^\n]*\[([\s\S]*?)\n  \]\)/g)){
            let index=0;
            for(const [,x,y,z] of list.matchAll(/block\(\[([^\]]+)\], \[([^\]]+)\], \[([^\]]+)\]/g)){
                const ranges=[x,y,z].map(v=>metres(numbers(v,2)));
                if(kind==='rack_cartons' && ranges[2][0]>.5)continue;
                boxes.push({id:kind+'-'+index++,at:ranges.map(([a,b])=>(a+b)/2),size:ranges.map(([a,b])=>b-a)});
            }
        }
        boxes.push({id:'ceiling',at:[0,0,5.26],size:[20,20,.12]});

        for(const [,id,p,rot] of data.matchAll(/<unit id="(rack-[ab]-\d+)"[^>]*position=\{\[([^\]]+)\]\} rotation=\{(0|Math.PI)\}/g))
            racks.push({id,at:metres(numbers(p,3)),yaw:rot==='0'?0:Math.PI});
        for(const [,id,x,y,z] of data.matchAll(/solid\("(slab|wall_n|wall_w|dado_n)"[^\n]*?block\(\[([^\]]+)\], \[([^\]]+)\], \[([^\]]+)\]/g)){
            const ranges=[x,y,z].map(v=>metres(numbers(v,2)));
            boxes.push({id,at:ranges.map(([lo,hi])=>(lo+hi)/2),size:ranges.map(([lo,hi])=>hi-lo)});
        }
    }
    if(name==='datacenter-hotswap'){
        const [,x,y,z]=data.match(/HALL = \{ x: \[([^\]]+)\].*y: \[([^\]]+)\].*height: (\d+)/);
        const [,east,west]=data.match(/EAST = (-?\d+), WEST = (-?\d+)/);
        const ys=JSON.parse(data.match(/RACK_YS = (\[.*\]);/)[1]);
        for(const row of ['EAST','WEST']){
            const kinds=JSON.parse(data.match(new RegExp(row+'_KINDS = (\\[.*\\]);'))[1]);
            ys.forEach((y,i)=>racks.push({id:row.toLowerCase()+'-'+i,kind:kinds[i],
                at:metres([Number(row==='EAST'?east:west)+(row==='EAST'?450:-450),y,0]),yaw:row==='EAST'?-Math.PI/2:Math.PI/2}));
        }
        boxes.push(...shell(metres(numbers(x,2)),metres(numbers(y,2)),Number(z)/1000));
    }
    if(name==='fulfilment-center'){
        const dims=data.match(/L = (\d+), W = (\d+), BAY = (\d+), BAYS = (\d+), EAVES = (\d+)/);
        const [x,y,bay,count,h]=dims.slice(1).map(Number);
        const docks=JSON.parse(data.match(/DOCK_BAYS = (\[.*\]);/)[1]);
        hall={length:x*.002,width:y*.002,bay:bay*.001,bays:count,eaves:h*.001,docks};
        if(2*x!==bay*count)throw Error('Inconsistent building grid');
        boxes.push(...shell(metres([-x,x]),metres([-y,y]),h/1000));
        for(let i=0;i<=count;i++) for(const side of [-1,1]){
            boxes.push({id:'column-'+i+'-'+(side>0?'n':'s'),at:metres([i*bay-x,side*(y-180),h/2]),size:metres([300,340,h])});
        }
        // Local pick lanes use the building's bay spacing.
        for(const side of [-1,1])for(let i=-3;i<=3;i++)racks.push({id:'pick-'+(side>0?'n':'s')+'-'+(i+3),
            at:[i*bay/3000,side*3.75,0],yaw:side>0?0:Math.PI});
    }
    if(!boxes.some(b=>/^(floor|slab)/.test(b.id)))throw Error('Missing structural floor for '+name);
    return {name,boxes,racks,props,people,units,hall};
}

function shell([x0,x1],[y0,y1],h){
    const x=(x0+x1)/2,y=(y0+y1)/2,w=x1-x0,d=y1-y0;
    return [{id:'floor',at:[x,y,-.08],size:[w,d,.16]},{id:'ceiling',at:[x,y,h+.06],size:[w,d,.12]},
        ...[x0,x1].map((u,i)=>({id:'wall-x-'+i,at:[u,y,h/2],size:[.12,d,h]})),
        ...[y0,y1].map((v,i)=>({id:'wall-y-'+i,at:[x,v,h/2],size:[w,.12,h]}))];
}
const yawQ = a=>[0,0,Math.sin(a/2),Math.cos(a/2)];
const lift = (parts,dz)=>parts.map(p=>({...p,local:transformMesh(p.local,{at:[0,0,dz]})}));
const box = (x,y,z,w,d,h,color,material={})=>({local:extrudeSketch({outer:sketchRect(x,y,w,d,.002,2),depth:h,z0:z}),color,material});

// Preserve the live task station, articulated peripherals, contacts, and
// domain mechanisms. Replace the compact room with the catalog envelope.
export function buildFlagship(spec,opts={},resolve=null,resolveUnit=null) {
    const {name,boxes,props,people,racks}=spec;
    const base=FLAGSHIPS[name][0];
    const ws=buildWorkplaceEnvironment({...opts,preset:base});
    const office=name.startsWith('office-'),dc=name==='datacenter-hotswap';
    const remove=/^(floor|side-wall-[rl]|front-wall|back-wall|arch-room|baseboard-b|wall-slat-.*|panel-70s-.*|rack-[lr1-6])$/;
    ws.bodies=ws.bodies.filter(b=>!remove.test(b.id));
    for(const id of ws.cadBodyLooks.keys())if(remove.test(id))ws.cadBodyLooks.delete(id);
    const add=(id,at,[w,d,h],color,parts=null,rot=null,material='steel_s235')=>{
        if(![w,d,h].every(v=>v>0&&Number.isFinite(v)))throw Error('Invalid size '+id);
        const b={id,type:'fixed',shape:{type:'box',hx:w/2,hy:d/2,hz:h/2},at,color,friction:id==='floor'?.95:.58};
        if(rot)b.rot=rot;
        tagBodyMaterial(b,material);
        ws.bodies.push(b);
        if(parts)ws.cadBodyLooks.set(id,parts);
    };
    for(const {id,at,size} of boxes){
        const floor=/^(floor|slab)/.test(id),glass=id.startsWith('window-glass'),partition=id.startsWith('cell-glass');
        const color=id.startsWith('lane_lines')?[.96,.71,.09]:id.startsWith('tyre_scuffs')?[.41,.42,.41]:
          id.startsWith('oil_drips')?[.30,.29,.27]:id.startsWith('rack_cartons')?[.64,.47,.30]:floor?(office?ws.preset==='office_1970s'?[.56,.35,.19]:[.64,.49,.33]:[.51,.52,.51]):
          glass?[.74,.84,.94]:id.includes('frame')?[.23,.25,.26]:[.84,.83,.78];
        const bodyId=floor?'floor':'hall-'+id.replaceAll('_','-');
        add(bodyId,at,size,color,partition?[box(0,0,-size[2]/2,...size,[.65,.80,.88],{opacity:.09,roughness:.08})]:glass?[box(0,0,-size[2]/2,...size,color,{emissive:color,emissiveIntensity:1.4,roughness:.12})]:null,
            null,glass||partition?'borosilicate_glass':floor&&office?'oak_wood':'steel_s235');
    }
    for(const {id,at,yaw,kind} of racks){
        const h=dc?2.02:2.45;
        const parts=dc?buildServerCabinet42UCad({kind,seed:ws.bodies.length}):buildWarehouseRackBayCad();
        // Recess the service bay to clear the live NVMe rails in the aisle.
        const service=dc && id==='east-6' ? .14 : 0;
        add('hall-rack-'+id,[at[0]+service,at[1],h/2],dc?[.60,.90,h]:[2.02,.94,h],[.15,.23,.35],lift(parts,-h/2),yawQ(yaw));
    }
    if(spec.hall)fitHall(add,spec.hall);
    const placed=[],unresolved=[],substitutes=[],reserved=[],credits=[],desks=[];
    for(const prop of props){
        let {id,at:[x,y,z],q}=prop;
        // The robot and its actual operating desk occupy the central work bay.
        if(office && Math.abs(x)<2.15 && Math.abs(y)<1.8){reserved.push(id);continue;}
        const native=resolve?.(prop);
        if(native){
            add('hall-'+id,native.at,native.size,[.65,.64,.59],native.parts);
            placed.push(id);
            credits.push({id,...prop.asset,credit:prop.credit??null});
        } else if(/^(desk|table|sit-stand-desk|bench)-/.test(id)){
            const long=id.startsWith('table'),bench=id.startsWith('bench');
            const paired=name==='office-2020s' && id.startsWith('sit-stand');
            if(paired){
                const front=Number(id.split('-').pop())%2;
                x+=front?-.31:.31;
                y=front?2.04:2.76;
            }
            const w=long?2.1:bench?2.45:1.68,d=long?1.16:paired ? .72 : .80,h=bench ? .96 : .74;
            desks.push({x,y,w,d,h,id});
            const parts=lift(buildDeskTopCad({width:w,depth:d,thickness:.036}),h/2-.018);
            for(const u of [-.62,.62])for(const v of [-.30,.30])parts.push(box(u,v,-h/2,.048,.048,h-.036,[.23,.25,.27],{metalness:.63}));
            add('hall-'+id,[x,y,h/2],[w,d,h],[.52,.39,.26],parts,yawQ(2*Math.atan2(q[2],q[3])));
        }else if(/^chair-/.test(id)){
            const parts=buildErgonomicChairCad(),angle=2*Math.atan2(q[2],q[3]);
            // A low seat collider leaves room to sit. A separate thin lumbar
            // support resists leaning without filling the gap above the seat.
            const baseId='chair-hall-'+id;
            add(baseId,[x,y,.205],[.54,.54,.41],[.36,.37,.35],lift(parts.slice(0,7),-.205),yawQ(angle));
            // Passive spring support. The pan and the person exchange real
            // impulses. The motor target stays constant throughout the task.
            const pan={id:baseId+'-pan',type:'dynamic',at:[x,y,.4375],rot:yawQ(angle),
                shape:{type:'box',hx:.202,hy:.212,hz:.0225},mass:3.4,friction:.75,color:[.16,.18,.22]};
            tagBodyMaterial(pan,'abs_plastic');
            ws.bodies.push(pan);
            ws.cadBodyLooks.set(pan.id,lift(parts.slice(7,8),-.4375));
            ws.constraints.push({id:baseId+'-spring',type:'prismatic',a:baseId,b:pan.id,
                anchor_a:[0,0,.2325],anchor_b:[0,0,0],axis:[0,0,1],limits:[-.026,0],
                motor:{target:0,stiffness:41000,damping:1300}});
            const group=(key,from,to,cx,cy,cz,w,d,h)=>{
                const local=parts.slice(from,to).map(p=>({...p,local:transformMesh(p.local,{at:[-cx,-cy,-cz]})}));
                add('chair-hall-'+id+'-'+key,[x+cx*Math.cos(angle)-cy*Math.sin(angle),
                    y+cx*Math.sin(angle)+cy*Math.cos(angle),cz],[w,d,h],[.26,.27,.28],local,yawQ(angle));
            };
            group('back',8,11,0,-.25,.67,.42,.06,.55);
            group('left',11,13,-.24,0,.52,.066,.22,.24);
            group('right',13,15,.24,0,.52,.066,.22,.24);
        }else if(/^plant-/.test(id)){
            add('plant-hall-'+id,[x,y,.18],[.40,.40,.36],[.5,.4,.3],lift(buildPottedTreeCad({height:1.12,seed:ws.bodies.length}),-.18));
        }else if(/^(light|pendant)-/.test(id)){
            const col=[1,.96,.87];
            add('hall-'+id,[x,y,Math.max(2.15,z)],[.56,.56,.05],col,[box(0,0,-.025,.56,.56,.05,col,{emissive:col,emissiveIntensity:2})]);
        }else {
            const industrial=(!office || id.startsWith('extinguisher')) && industrialProp(id);
            const propModel=industrial ? centerParts(industrial) : furnishOffice(id);
            if(!propModel){unresolved.push(id);continue;}
            const {parts,size}=propModel;
            let angle=2*Math.atan2(q[2],q[3]),baseZ=0;
            if(industrial){
                baseZ=z;
                if(id.startsWith('dock-door-'))y-=.15;
            }else if(/^(clock|fire-alarm|water-cooler)-/.test(id)){
                angle=Math.PI/2;
                x=-8+size[1]/2+.003;
                if(!id.startsWith('water-cooler'))baseZ=z-size[2]/2;
            }else if(/^display-[123]$/.test(id)){
                angle=Math.PI/2;
                baseZ=.90;
                x=-7.55;
            }else if(/^(typewriter|telephone|papers|ashtray|lamp|laptop|display|monitor|box|3d-printer)-/.test(id)){
                const desk=desks.reduce((a,b)=>!a||Math.hypot(b.x-x,b.y-y)<Math.hypot(a.x-x,a.y-y)?b:a,null);
                if(!desk || Math.hypot(desk.x-x,desk.y-y)>1.45){reserved.push(id);continue;}
                angle=name==='office-2020s' && desk.y>2.4 ? Math.PI : 0;
                if(id.startsWith('laptop-') && desk.id.startsWith('sit-stand')){
                    x=desk.x-(name==='office-2026' ? .31 : 0);
                    if(name==='office-2026'&&desk.id.endsWith('-2'))x+=.45;
                    y=desk.y-Math.cos(angle)*.19;
                }
                const clamp=(v,c,w,d)=>Math.max(c-(w-d)*.5,Math.min(c+(w-d)*.5,v));
                x=clamp(x,desk.x,desk.w,size[0]); y=clamp(y,desk.y,desk.d,size[1]);
                baseZ=desk.h;
            }
            add('hall-'+id,[x,y,baseZ+size[2]/2],size,[.37,.36,.35],parts,yawQ(angle));
        }
        if(!native)substitutes.push(id);
    }
    for(const unit of spec.units??[]){
        const def=resolveUnit?.(unit.id);
        if(def && unit.id==='forklift-parked'){
            installLift(ws,def,unit);
            placed.push(unit.id);
        }else unresolved.push(unit.id);
    }
    if(dc) {
        // Both technicians work inside the cold aisle. The compact room's
        // right-hand position lies inside an archived cabinet.
        for(const entry of [...ws.humans,...ws.humanAgents]){
            if(entry.id==='aisha'){entry.at=[.015,1.72,0];entry.yaw=-2.34;}
            if(entry.id==='sam'){entry.at=[-.84,.72,0];entry.yaw=.45;}
        }
    }
    if(office && opts.includeHumans!==false && people.length){
        // Keep clear of the robot workspace and any fixed seat or equipment
        // footprint at spawn. Archive routines never enter the policy list.
        const chair=ws.bodies.find(b=>b.id==='chair-hall-chair-7-pan');
        const adjusted=people.map(h=>/sport_top|shorts/.test(h.look.outfit)?
            {...h,look:{...h.look,outfit:'fitted_tee_jeans',top:[.28,.42,.47],bottom:[.19,.22,.25]}}:h).map(h=>name==='office-2026' && h.id==='cleo' && chair ?
            {...h,at:[chair.at[0],chair.at[1]+.24*h.look.height_m,0],yaw:Math.PI/2} : h);
        ws.humans=placeOfficeWorkers(adjusted,ws.bodies,name);
        ws.humanAgents=ws.humans.map((h,i)=>{
            const peer=ws.humans.filter(p=>p!==h).sort((a,b)=>distance(h,a)-distance(h,b))[0];
            if(name==='office-2026' && h.id==='cleo' && chair)
                return {...h,role:'reviewer',goals:[
                    {kind:'use_seat',targetId:chair.id,priority:1},
                    {kind:'inspect_target',targetPos:[-4,3.04,1.04],priority:.8},
                ]};
            if(name==='office-2026' && h.id==='eli')
                return {...h,role:'reviewer',goals:[
                    {kind:'approach_station',targetPos:[-6.4,-.15,1.5],priority:1},
                    {kind:'review_display',targetPos:[-7.48,.12,1.45],priority:.8},
                ]};
            return {...h,role:'office_worker',name:h.id,goals:peer?[{kind:'coordinate_with',id:h.id+'-sync',
                peerId:peer.id,topic:'handoff',priority:.72}]:[],beliefs:[{id:h.id+'-status',topic:'handoff',
                statement:i%2?'The review is ready for the next shift.':'I have the updated schedule.'}]};
        });
    }
    ws.cameraPresets.hall_cam=office?{eye:[6.4,-.4,1.68],target:[-2,1.5,1.1],fovDeg:59}:
        dc?{eye:[-.42,-3.1,1.56],target:[-.42,.65,1.12],fovDeg:58}:
        {eye:[4.2,-1.4,2.2],target:[-1.4,.75,1],fovDeg:55};
    ws.preset=name;
    ws.meta={...ws.meta,flagship:{name,base,placed,substitutes,reserved,credits,unresolved,structureCount:boxes.length,rackCount:racks.length}};
    return ws;
}
function distance(a,b){return Math.hypot(a.at[0]-b.at[0],a.at[1]-b.at[1]);}

// Preserve already-clear spots first. Search a deterministic sequence of
// concentric rings only for blocked spawns, before any physics body exists.
// A blocked seat must never make a worker disappear from the scene.
function placeOfficeWorkers(people,bodies,name) {
    const floor=bodies.find(b=>b.id==='floor');
    const occupied=new Map();
    const clear=(h,at)=>{
        // Reserve a turning step around the hips. A torso-only check
        // allowed a toe to catch a chair as the worker faced a speaker.
        // The seat transfer below deliberately starts closer to its pan.
        const sweep=Math.max(.40,.25*(h.look.height_m??1.74));
        if(!floor || Math.abs(at[0]-floor.at[0])>floor.shape.hx-sweep ||
            Math.abs(at[1]-floor.at[1])>floor.shape.hy-sweep)return false;
        for(const p of occupied.values())
            if(Math.hypot(at[0]-p.at[0],at[1]-p.at[1])<.65)return false;
        for(const b of bodies){
            if(b.id==='floor'||(name==='office-2026' && h.id==='cleo' &&
                b.id.startsWith('chair-hall-chair-7')))continue;
            const {hx,hy,hz,r}=b.shape;
            const halfHeight=hz??r??0;
            if(b.at[2]-halfHeight>at[2]+Math.max(1.95,h.look.height_m??0) ||
                b.at[2]+halfHeight<=at[2])continue;
            const dx=at[0]-b.at[0],dy=at[1]-b.at[1];
            const yaw=b.rot?2*Math.atan2(b.rot[2],b.rot[3]):0;
            const c=Math.cos(yaw),s=Math.sin(yaw);
            const x=Math.max(0,Math.abs(c*dx+s*dy)-(hx??r??0));
            const y=Math.max(0,Math.abs(-s*dx+c*dy)-(hy??r??0));
            if(x*x+y*y<sweep*sweep)return false;
        }
        return true;
    };
    for(const h of people)if(clear(h,h.at))occupied.set(h.id,h);
    for(const h of people){
        if(occupied.has(h.id))continue;
        search: for(let ring=1;ring<=32;ring++){
            const radius=.125*ring;
            for(let i=0;i<8*ring;i++){
                const angle=h.yaw+Math.PI+i*Math.PI/(4*ring);
                const at=[h.at[0]+radius*Math.cos(angle),h.at[1]+radius*Math.sin(angle),h.at[2]];
                if(clear(h,at)){
                    occupied.set(h.id,{...h,at});
                    break search;
                }
            }
        }
        if(!occupied.has(h.id))throw Error('No clear floor space for '+h.id+' in '+name);
    }
    return people.map(h=>occupied.get(h.id));
}
