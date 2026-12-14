// Low-detail geometry at the far end of the building. Group coplanar stock by
// finish so distant bays don't require a draw call for every piece of steel.
import {shapeMesh} from './sim-mesh.js';
import {mergeMeshes, transformMesh} from './parametric-cad.js';

const liner=[.70,.73,.74],dark=[.17,.21,.24],beam=[.35,.41,.45];
const blue=[.12,.26,.47],orange=[.84,.41,.11],yellow=[.96,.73,.09];
const stock=[[.72,.55,.35],[.58,.43,.31],[.69,.49,.34],[.65,.53,.40]];
const lamp=[.91,.95,1],day=[.76,.87,1];
function batch() {
    const groups=new Map();
    return {
        box(x,y,z,w,d,h,c){
            const mesh=shapeMesh({type:'box',hx:w/2,hy:d/2,hz:h/2});
            if(!groups.has(c))groups.set(c,[]);
            groups.get(c).push(transformMesh(mesh,{at:[x,y,z+h/2]}));
        },
        parts(){
            return Array.from(groups,([color,meshes])=>({
                local:mergeMeshes(meshes),color,material:color===lamp||color===day?
                    {emissive:color,emissiveIntensity:color===lamp?6:1.6,roughness:.25}:
                    stock.includes(color)?{roughness:.84}:{roughness:.45,metalness:.36},
            }));
        },
    };
}

// The additional high-bay rows are fixed storage envelopes. Only the central
// dispatch station contains individually articulated, transferable products.
function stockRow(seed) {
    const {box,parts}=batch();
    let state=seed+17;
    const uniform=()=> (state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296;
    for(let k=0;k<=6;k++){
        for(const s of [-1,1]){
            box((k-3)*2.4,s*.52,-3,.096,.085,6,blue);
            box((k-3)*2.4,s*.52,-3,.145,.13,.45,yellow);
        }
        if(k===6)break;
        const x=(k-2.5)*2.4;
        for(let layer=0;layer<4;layer++){
            const z=-3+1.49*layer;
            for(const s of [-1,1])box(x,s*.52,z,2.34,.08,.135,orange);
            if(uniform()<.13)continue;
            box(x,0,z+.14,2.28,1.06,.13,stock[2]);
            for(let j=0;j<2;j++){
                const h=.52+uniform()*.65,dx=x+(j-.5)*1.13;
                const c=stock[Math.floor(uniform()*4)];
                box(dx,0,z+.27,1.08,1,h,c);
                for(const s of [-1,1])box(dx+.24,s*.503,z+.43,.20,.005,.13,liner);
            }
        }
    }
    return parts();
}

export function fitHall(add,{length,width,bay,bays,eaves,docks}){
    // The long axes of the roof beams align with the portal columns.
    const half=length*.5;
    for(let k=1;k<bays;k++){
        const x=k*bay-half;
        const {box,parts}=batch();
        for(const z of [-.29,.24])box(0,0,z,.31,width-.6,.05,beam);
        box(0,0,-.24,.032,width-.6,.48,beam);
        for(let j=-3;j<=3;j++){
            box(0,j*bay,-.34,.29,2.74,.05,dark);
            box(0,j*bay,-.36,.24,2.69,.02,lamp);
        }
        add('hall-portal-'+k,[x,0,eaves-.29],[.31,width-.6,.72],beam,parts());
    }
    for(const s of [-1,1]){
        const {box,parts}=batch();
        for(let k=0;k<bays;k++){
            const x=(k+.5)*bay-half;
            for(let j=1;j<10;j++)box(x+(j-5)*bay/10,0,-3.9,.043,.055,8.9,liner);
            box(x,0,-5,bay,.12,1.1,beam);
            if(s<0 && docks.includes(k)){
                for(const dx of [-1.85,1.85]){
                    box(x+dx,0,-5,2.85,.21,3.46,dark);
                    for(let j=0;j<10;j++)box(x+dx,0,-4.99+j*.325,2.62,.24,.307,liner);
                    for(const edge of [-1,1])box(x+dx+edge*1.42,0,-5,.105,.25,1,yellow);
                }
            }else if(k%3===1){
                for(let j=-2;j<=2;j++)box(x+j*1.28,0,.83,1.22,.18,2.11,day);
            }
        }
        add('hall-liner-'+(s>0?'n':'s'),[0,s*(width/2-.14),eaves/2],[length,.25,eaves],liner,parts());
    }
    let row=0;
    for(const y of [-20,-14,-8,8,14,20]){
        for(const x of [-39,-19.5,0,19.5,39]){
            add('hall-stock-'+row,[x,y,3],[14.50,1.18,6],blue,stockRow(row++));
        }
    }
}
