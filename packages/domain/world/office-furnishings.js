// Offline substitutes for the office catalog. All coordinates in metres.
// Build the support envelope from the finished mesh, including protrusions.
import {extrudeSketch,sketchRect,sketchCircle,revolveProfile,transformMesh,mergeMeshes,sweepTube} from './parametric-cad.js';
import {buildNotebookKeyboard,buildLaptopDisplayLidCad} from './workplace-suite.js';
import {buildArticulatedDeskLampCad} from './parametric-assets.js';

const ink=[.12,.14,.15],paper=[.91,.89,.80],steel=[.64,.66,.65],walnut=[.43,.27,.18];
const metal={metalness:.71,roughness:.32},cloth={surface:'cloth',roughness:.92},wood={surface:'wood',roughness:.49};
const glass={roughness:.14,opacity:.17};
const slab=(x,y,z,w,d,h,r=.002)=>extrudeSketch({
    outer:sketchRect(x,y,w,d,Math.min(w*.3,d*.3,r),3),depth:h,z0:z,bevel:Math.min(r*.32,h*.22),
});
export function furnishOffice(id){
    const parts=[];
    const push=(local,color,material={})=>parts.push({local,color,material});
    const rect=(x,y,z,w,d,h,c,m,r)=>push(slab(x,y,z,w,d,h,r),c,m);
    const panel=(w,h,y,z)=>{
        rect(0,y,z,w,.036,h,ink,metal);
        rect(0,y-.019,z+.013,w-.026,.005,h-.026,[.09,.12,.17],{roughness:.14,metalness:.16});
    };
    if(id.startsWith('water-cooler-')){
        const ivory=[.83,.82,.73];
        rect(0,0,0,.362,.33,.075,ink);
        rect(0,0,.075,.37,.34,.48,ivory,{},.025);
        rect(0,.06,.555,.37,.22,.24,ivory,{},.022);
        rect(0,0,.795,.37,.34,.14,ivory,{},.022);
        rect(0,-.107,.556,.27,.119,.018,steel,metal);
        for(let i=-6;i<=6;i++)rect(i*.019,-.107,.574,.008,.092,.001,ink);
        for(const side of [-1,1]){
            rect(side*.074,-.103,.74,.03,.075,.055,steel,metal);
            rect(side*.074,-.122,.788,.045,.079,.018,side>0?[.24,.47,.59]:[.74,.19,.09]);
        }
        push(revolveProfile({profile:[[0,.935],[.063,.935],[.064,.972],[.102,1.013],
            [.136,1.071],[.139,1.10],[.144,1.11],[.144,1.129],[.136,1.137],
            [.136,1.334],[.143,1.341],[.143,1.356],[.135,1.37],[.127,1.39],[0,1.392]],
            segments:32}),[.43,.67,.78],{roughness:.17,opacity:.63});
    }else if(id.startsWith('coat-stand-')){
        push(revolveProfile({profile:[[0,0],[.198,0],[.18,.025],[.067,.062],[.023,.123],
            [.017,1.68],[.029,1.703],[.026,1.73],[0,1.74]]}),walnut,wood);
        for(let j=0;j<6;j++){
            const a=j*Math.PI/3;
            const points=[[.017,1.53],[.104,1.56],[.165,1.66],[.186,1.72]]
                .map(([r,h])=>[r*Math.cos(a),r*Math.sin(a),h-.13*(j%2)]);
            push(sweepTube({points,radius:.013,sides:8}),walnut,wood);
        }
    }else if(id.startsWith('clock-')){
        const disk=(profile,c,m)=>push(revolveProfile({axis:[0,-1,0],profile,segments:64}),c,m);
        disk([[0,0],[.174,0],[.18,.02],[.177,.043],[.16,.046],[.16,.034],[0,.034]],walnut,wood);
        disk([[0,.034],[.16,.034],[.16,.035],[0,.035]],paper);
        const line=(a,r0,r1,y,radius,c)=>push(sweepTube({
            points:[r0,r1].map(r=>[r*Math.sin(a),y,r*Math.cos(a)]),radius,sides:6,
        }),c);
        for(let i=0;i<60;i++)line(i*Math.PI/30,i%5?.144:.125,.151,-.036,i%5?.0009:.003,ink);
        line(-.88,-.017,.094,-.039,.006,ink);
        line(1.23,-.021,.131,-.043,.003,ink);
        line(2.32,-.031,.135,-.046,.0014,[.75,.12,.06]);
    }else if(id.startsWith('fire-alarm-')){
        rect(0,0,0,.132,.04,.15,[.72,.16,.08],{},.012);
        rect(0,-.021,.019,.097,.017,.067,paper);
        rect(0,-.041,.061,.081,.028,.013,steel,metal);
        rect(0,-.022,.107,.088,.009,.023,paper);
    }else if(id.startsWith('typewriter-')){
        const enamel=[.26,.37,.35];
        rect(0,0,0,.42,.34,.058,enamel,{},.028);
        rect(0,.076,.058,.41,.17,.083,enamel,{},.021);
        const keys=[];
        for(let i=0;i<4;i++)for(let j=0;j<12;j++){
            keys.push(extrudeSketch({outer:sketchCircle((j-5.5+i*.16)*.028,-.109+.027*i,.0118,10),
                z0:.058,depth:.014+.009*i,bevel:.001}));
        }
        push(mergeMeshes(keys),paper);
        rect(0,-.143,.059,.18,.021,.015,ink);
        push(revolveProfile({profile:[[0,-.23],[.016,-.23],[.016,-.19],[.032,-.19],[.032,.19],[.016,.19],[.016,.23],[0,.23]],
            axis:[1,0,0],origin:[0,.08,.156],segments:16}),ink);
        rect(0,.114,.131,.209,.002,.174,paper);
        rect(0,.04,.145,.385,.009,.008,steel,metal);
    }else if(id.startsWith('telephone-')){
        rect(0,0,0,.21,.22,.055,[.29,.22,.17],{},.025);
        push(revolveProfile({profile:[[0,.056],[.072,.056],[.07,.074],[.036,.074],[.034,.065],[0,.065]],
            origin:[0,-.032,0],segments:24}),steel,metal);
        for(let j=0;j<10;j++){
            const a=j*.56;
            push(extrudeSketch({outer:sketchCircle(.052*Math.cos(a),-.032+.052*Math.sin(a),.009,10),
                depth:.002,z0:.074}),ink);
        }
        push(sweepTube({points:[[-.098,.067,.072],[-.074,.067,.112],[.074,.067,.112],[.098,.067,.072]],
            radii:[.039,.02,.02,.039],sides:14}),ink);
    }else if(id.startsWith('papers-')){
        for(let j=0;j<5;j++)rect(.004*Math.cos(j),.009*Math.sin(j),j*.002,.21,.28,.002,j===0?walnut:paper);
    }else if(id.startsWith('ashtray-')){
        push(revolveProfile({profile:[[0,0],[.065,0],[.072,.031],[.06,.031],[.055,.008],[0,.008]],segments:24}),[.23,.30,.27],{roughness:.09});
    }else if(id.startsWith('lamp-')){
        parts.push(...buildArticulatedDeskLampCad());
    }else if(id.startsWith('laptop-')){
        for(const p of buildNotebookKeyboard())push(transformMesh(p.local,{at:[0,0,.006]}),p.color,p.material);
        const angle=-.24;
        for(const p of buildLaptopDisplayLidCad({width:.32,height:.21,depth:.010}))
            push(transformMesh(p.local,{rot:[Math.sin(angle/2),0,0,Math.cos(angle/2)],at:[0,.127,.112]}),p.color,p.material);
    }else if(/^(monitor|display)-/.test(id)){
        if(id.startsWith('display-') && id!=='display-5')panel(2.17,1.19,0,0);
        else {
            rect(0,0,0,.22,.18,.012,steel,metal);
            rect(0,.04,.012,.05,.03,.30,steel,metal);
            panel(.58,.34,0,.12);
        }
    }else if(/^(phone-booth|meeting-pod)-/.test(id)){
        const w=id.startsWith('meeting')?2.15:1.02;
        for(const side of [-1,1])rect(side*(w-.06)/2,0,0,.06,1.04,2.15,ink,metal);
        for(const z of [0,2.1])rect(0,0,z,w,1.04,.05,ink,metal);
        rect(0,.5,.05,w-.12,.03,2.05,[.31,.43,.42],cloth);
        rect(0,-.5,.05,w-.12,.014,2.05,[.68,.81,.84],glass);
        rect(w/2-.17,-.53,.85,.018,.04,.39,steel,metal);
        rect(0,.25,1.04,w-.12,.49,.04,walnut,wood);
    }else if(/^(sofa|armchair|lounge-chair)-/.test(id)){
        const w=id.startsWith('sofa')?1.86:.86,c=[.32,.41,.40];
        const n=w>1?3:1;
        for(const x of [-1,1])for(const y of [-.31,.31])rect(x*(w/2-.08),y,0,.05,.05,.16,walnut,wood);
        rect(0,0,.14,w,.78,.20,c,cloth,.057);
        for(let i=0;i<n;i++){
            const dx=(w-.19)/n,x=(i-(n-1)/2)*dx;
            rect(x,-.08,.34,dx-.012,.65,.13,[.39,.49,.48],cloth,.06);
            rect(x,.30,.34,dx-.012,.18,.55,c,cloth,.065);
        }
        for(const side of [-1,1])rect(side*(w-.09)/2,0,.34,.09,.78,.27,c,cloth,.04);
    }else if(/^(coffee-table|ping-pong-table)-/.test(id)){
        const ping=id.startsWith('ping'),w=ping?2.74:1.05,d=ping?1.525:.53,h=ping ? .76 : .39;
        for(const x of [-1,1])for(const y of [-1,1])rect(x*(w/2-.09),y*(d/2-.08),0,.045,.045,h-.035,ink,metal);
        rect(0,0,h-.035,w,d,.035,ping?[.12,.31,.38]:walnut,ping?{}:wood);
        if(ping){
            rect(0,0,h,.004,d+.06,.15,ink,{opacity:.45});
            rect(0,0,h+.15,.009,d+.06,.007,paper);
            for(const s of [-1,1])rect(0,s*(d/2-.018),h,w-.024,.02,.001,paper);
        }
    }else if(id.startsWith('3d-printer-')){
        for(const z of [0,.46])rect(0,0,z,.43,.4,.05,ink,metal);
        for(const x of [-.19,.19])for(const y of [-.18,.18])rect(x,y,.05,.027,.027,.41,steel,metal);
        rect(0,0,.11,.34,.32,.025,ink);
        rect(0,0,.37,.40,.04,.04,steel,metal);
        rect(.04,0,.30,.08,.08,.10,ink);
    }else if(id.startsWith('box-')){
        rect(0,0,0,.38,.28,.20,[.64,.48,.30]);
        rect(0,0,.20,.38,.049,.002,[.73,.58,.38],{roughness:.29});
    }else if(id.startsWith('bookcase-')||id.startsWith('books-')){
        const shelf=id.startsWith('bookcase');
        if(shelf){
            for(const side of [-1,1])rect(side*.49,0,0,.024,.38,1.86,walnut,wood);
            for(let i=0;i<6;i++)rect(0,0,i*.367,1,.37,.025,walnut,wood);
        }
        const volumes=[[],[],[],[]];
        for(let i=0;i<(shelf?5:1);i++)for(let j=0;j<23;j++){
            const h=.21+.09*Math.abs(Math.sin(i*27+j));
            volumes[(j*7+i)%4].push(slab((j-11)*.041,0,i*.367+(shelf ? .025 : 0),.039,.23,h));
        }
        [ink,[.31,.18,.17],[.66,.52,.25],[.22,.32,.34]].forEach((c,i)=>push(mergeMeshes(volumes[i]),c));
    }else return null;
    return centerParts(parts);
}

export function centerParts(parts){
    const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x);
    for(const {local} of parts)local.positions.forEach((v,i)=>{
        lo[i%3]=Math.min(v,lo[i%3]);hi[i%3]=Math.max(v,hi[i%3]);
    });
    const center=lo.map((v,i)=>(v+hi[i])/2);
    for(const p of parts)p.local=transformMesh(p.local,{at:center.map(v=>-v)});
    return {parts,size:lo.map((v,i)=>hi[i]-v)};
}
