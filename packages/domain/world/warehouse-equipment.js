// The warehouse forklift uses the same floating dynamics definition and
// constraint motors as other vehicles. Its load is free, held by friction.
import {lowerBodyRobot} from './sim-bodies.js';
import {shapeMesh} from './sim-mesh.js';
import {extrudeSketch,sketchRect,revolveProfile,sweepTube,transformMesh} from './parametric-cad.js';
import {tagBodyMaterial} from './physical-integrity-audit.js';

const steel={metalness:.64,roughness:.4},ink=[.12,.14,.16],orange=[.94,.48,.07],silver=[.64,.68,.70];
const part=(local,color,material=steel)=>({local,color,material});
const block=(x,y,z,w,d,h,color,m=steel,r=.006)=>part(extrudeSketch({
    outer:sketchRect(x,y,w,d,Math.min(w*.25,d*.25,r),3),depth:h,z0:z,bevel:Math.min(r*.25,h*.16),
}),color,m);
const rim=(radius,width,y,color,m)=>part(revolveProfile({
    profile:[[0,-width/2],[radius*.93,-width/2],[radius,-width*.37],[radius,width*.37],[radius*.93,width/2],[0,width/2]],
    axis:[0,1,0],origin:[0,y,0],segments:32,
}),color,m);

export function installLift(ws,definition,placement,{stagedLoad=true}={}) {
    const {at,yaw,id}=placement;
    const lifted=lowerBodyRobot(definition,{id,device:definition.id,at,yaw});
    for(const b of lifted.bodies){
        const name=b.id.slice(id.length+1);
        b.type='dynamic';
        const parts=[];
        if(name==='chassis'){
            for(const [i,points] of b.shape.pieces.entries())
                parts.push(part(shapeMesh({type:'hull',points}),i===2?ink:orange));
            // Local cab details use the actual chassis centre of mass.
            const dx=b.at[0]-at[0],dy=b.at[1]-at[1];
            const center=[dx*Math.cos(yaw)+dy*Math.sin(yaw),dy*Math.cos(yaw)-dx*Math.sin(yaw),b.at[2]-at[2]];
            const cab=[];
            for(const x of [-.49,.30])for(const y of [-.31,.31])
                cab.push(block(x,y,.70,.047,.043,1.01,ink));
            cab.push(block(-.20,0,.695,.34,.34,.021,silver),
                block(-.20,0,.70,.46,.46,.145,ink,{roughness:.9},.04),
                block(-.43,0,.83,.09,.46,.38,ink,{roughness:.87},.04),
                block(.45,0,.7,.14,.47,.28,ink),
                block(-.97,0,.69,.34,.6,.21,orange,steel,.06));
            for(const y of [-.24,.24])cab.push(block(.355,y,1.62,.035,.105,.074,[.89,.86,.77],{roughness:.15}));
            // Steering column, wheel, spokes, access tread, vents, beacon,
            // mirror stalks and headlamp guards are rigid to the chassis.
            const post=(points,radius=.012,color=ink)=>part(sweepTube({points,radius,sides:10}),color);
            cab.push(post([[.43,0,.90],[.245,0,1.12]],.028),
                post(Array.from({length:33},(_,j)=>[.24+.105*Math.cos(j*Math.PI/16),
                    .14*Math.sin(j*Math.PI/16),1.12+.084*Math.cos(j*Math.PI/16)]),.014));
            for(let i=0;i<3;i++){
                const a=i*Math.PI*2/3;
                cab.push(post([[.24,0,1.12],[.24+.105*Math.cos(a),.14*Math.sin(a),1.12+.084*Math.cos(a)]],.009));
            }
            for(const sign of [-1,1]){
                const y=.357*sign;
                cab.push(block(-.035,y,.28,.71,.145,.058,ink),block(-.045,y,.68,.7,.064,.025,ink),
                    block(-.785,y,.61,.41,.015,.082,ink),block(.71,y,.49,.5,.158,.041,orange),
                    block(.29,.417*sign,1.43,.043,.115,.16,ink),
                    block(.268,.417*sign,1.441,.01,.099,.138,silver,{metalness:.96,roughness:.13}),
                    post([[.3,y,1.59],[.3,.417*sign,1.59],[.3,.417*sign,1.51]]));
                for(let j=0;j<6;j++)cab.push(block(-.74,.369*sign,.36+j*.035,.39,.012,.017,ink));
                for(let j=0;j<8;j++)cab.push(block(-.32+j*.084,y,.337,.01,.123,.01,silver));
            }
            cab.push(part(revolveProfile({profile:[[0,0],[.062,0],[.055,.03],[.043,.11],[0,.11]],
                origin:[-.41,0,1.75],segments:16}),[.97,.47,.05],{roughness:.19}));
            for(let j=0;j<3;j++){
                const y=-.18-.043*j;
                cab.push(post([[.41,y,.92],[.34,y,1.139]],.006,silver),block(.34,y,1.13,.03,.025,.054,ink));
            }
            // Include the beacon and cab posts in collision detection. The
            // source mass and inertia remain those of the complete vehicle.
            const hull=(x,y,z,w,d,h)=>[-1,1].flatMap(i=>[-1,1].flatMap(j=>[0,1].map(k=>
                [x+i*w/2-center[0],y+j*d/2-center[1],z+h*k-center[2]])));
            b.shape.pieces.push(hull(-.41,0,1.75,.124,.124,.11));
            for(const x of [-.49,.30])for(const y of [-.31,.31])b.shape.pieces.push(hull(x,y,.70,.047,.043,1.01));
            for(const p of cab)parts.push({...p,local:transformMesh(p.local,{at:center.map(x=>-x)})});
        }else if(name.startsWith('wheel-')){
            const side=name.endsWith('l')?1:-1;
            parts.push(rim(.23,.14,0,[.075,.08,.085],{roughness:.9}),rim(.129,.145,0,silver),rim(.067,.16,0,ink));
            for(let i=0;i<6;i++){
                const a=i*Math.PI/3;
                const p=rim(.012,.018,.077*side,silver);
                parts.push({...p,local:transformMesh(p.local,{at:[.092*Math.cos(a),0,.092*Math.sin(a)]})});
            }
        }else{
            parts.push(part(shapeMesh(b.shape),name==='carriage'?[.25,.27,.29]:ink));
            if(name==='mast'){
                for(const y of [-.20,.20]){
                    parts.push(block(-.042,y,-.94,.045,.088,1.87,silver),
                        part(sweepTube({points:[[-.065,y,-.91],[-.065,y,.96]],radius:.014,sides:12}),[.38,.40,.39]));
                }
            }
        }
        b.color=parts[0].color;
        tagBodyMaterial(b,'steel_s235');
        ws.bodies.push(b);
        ws.cadBodyLooks.set(b.id,parts);
    }
    ws.constraints.push(...lifted.constraints);
    if(!stagedLoad)return;
    const x=1.56;
    const load={id:'staged-load',type:'dynamic',shape:{type:'box',hx:.40,hy:.35,hz:.23},mass:38,
        at:[at[0]+x*Math.cos(yaw),at[1]+x*Math.sin(yaw),at[2]+.345],
        rot:[0,0,Math.sin(yaw/2),Math.cos(yaw/2)],friction:.72,color:[.69,.50,.32]};
    tagBodyMaterial(load,'oak_wood');
    ws.bodies.push(load);
    const crate=[block(0,0,-.23,.8,.70,.46,load.color,{surface:'wood'})];
    for(const u of [-.24,.24])crate.push(block(u,0,.229,.039,.698,.002,ink));
    for(const y of [-.349,.349])for(const u of [-.24,.24])crate.push(block(u,y,-.23,.039,.004,.46,ink));
    crate.push(block(0,-.35,.025,.19,.003,.127,[.92,.9,.83]));
    for(let i=0;i<29;i++)crate.push(block(-.076+i*.005,-.352,.07,.001+.0008*(i%3),.002,.057,ink));
    ws.cadBodyLooks.set(load.id,crate);
}

export function industrialProp(id){
    const parts=[];
    const panel=(...args)=>parts.push(block(...args));
    const blue=[.13,.29,.42],timber=[.64,.48,.29],white=[.85,.85,.82];
    if(id.startsWith('dock-door-')){
        for(let i=0;i<27;i++)panel(0,0,i*.146,2.91,.064,.141,silver);
        for(const u of [-1.51,1.51])panel(u,0,0,.11,.13,4.14,ink);
        for(const u of [-.86,0,.86])panel(u,-.045,1.77,.66,.034,.22,[.34,.44,.53],{roughness:.16});
        panel(0,0,3.96,3.16,.24,.24,blue);
    }else if(id.startsWith('lamp-')){
        parts.push(part(revolveProfile({profile:[[0,.02],[.29,.02],[.13,.19],[.08,.3],[0,.3]],segments:24}),ink));
        panel(0,0,0,.39,.39,.022,white,{emissive:white,emissiveIntensity:4});
        parts.push(part(sweepTube({points:[[0,0,.26],[0,0,.8]],radius:.006,sides:8}),ink));
    }else if(id.startsWith('crate-')){
        panel(0,0,0,.58,.38,.27,blue);
        for(const z of [.02,.23])panel(0,0,z,.60,.40,.025,blue);
        for(const side of [-1,1])for(let j=-3;j<=3;j++)panel(j*.078,side*.19,.045,.009,.018,.185,blue);
    }else if(id.startsWith('spare-pallet-')){
        for(const v of [-.32,0,.32])panel(0,v,0,1.2,.12,.11,timber,{surface:'wood'});
        for(let i=-4;i<=4;i++)panel(i*.133,0,.11,.12,.80,.033,timber,{surface:'wood'});
    }else if(id.startsWith('cone-')){
        panel(0,0,0,.36,.36,.038,ink);
        for(const [z0,z1,c] of [[.038,.27,orange],[.27,.38,white],[.38,.57,orange]])
            parts.push(part(revolveProfile({profile:[[0,z0],[.16-.23*z0,z0],[.16-.23*z1,z1],[0,z1]],segments:20}),c,{roughness:.51}));
    }else if(id==='tool-cart'||id==='worn-rack'){
        const cart=id==='tool-cart',h=cart ? .92 : 1.98;
        for(const x of [-.42,.42])for(const y of [-.2,.2])panel(x,y,0,.04,.04,h,ink);
        for(let i=0;i<5;i++)panel(0,0,(h-.042)*i/4,.89,.45,.042,cart?[.56,.17,.12]:blue);
    }else if(id==='power-box'){
        panel(0,0,0,.57,.23,.68,silver);
        panel(.22,-.125,.26,.02,.034,.15,ink);
    }else if(id.startsWith('extinguisher')){
        parts.push(part(revolveProfile({profile:[[0,0],[.099,0],[.099,.47],[.083,.51],[.03,.54],[0,.54]],segments:24}),[.70,.12,.07]));
        panel(.04,0,.54,.15,.033,.04,ink);
    }else return null;
    return parts;
}
