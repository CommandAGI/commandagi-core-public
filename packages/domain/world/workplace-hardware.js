// Collider dimensions and anchors are in the same local metres as the CAD.
const box = (hx,hy,hz) => ({type:'box',hx,hy,hz});
const cylinder = (r,half) => ({type:'cylinder',r,half});
const corners = (x,y,z,hx,hy,hz) => Array.from({length:8},(_,i) =>
    [x+(i&1?hx:-hx),y+(i&2?hy:-hy),z+(i&4?hz:-hz)]);
const metal = [0.67,0.69,0.71];
const report = ['count','normal','slip','point'];

export const CABINET_PULL_PROJECTION = 0.080;

export function installHardware(bodies, constraints, contacts, draftingGuide) {
    const byId = new Map(bodies.map(b=>[b.id,b]));
    function add(id, shape, at, mass, color=metal) {
        const b = {id,shape,at,color,friction:0.54,...(mass?{type:'dynamic',mass}:{type:'fixed'})};
        bodies.push(b);
        byId.set(id,b);
        return b;
    }
    function slide(id,a,b,axis,limits,motor) {
        constraints.push({id,type:'prismatic',a,b,axis,limits,motor,
            anchor_a:byId.get(b).at.map((v,i)=>v-byId.get(a).at[i]),anchor_b:[0,0,0]});
        contacts.push({id:id+'-guide',a,b,collide:false});
    }
    if (byId.has('piano-body')) {
        add('pedal-bracket',box(.033,.025,.035),[.10,.235,.035],0,[.12,.11,.10]);
        add('piano-pedal-sustain',box(.017,.078,.006),[.10,.132,.060],.12,[.74,.56,.24]);
        constraints.push({id:'j-sustain',type:'revolute',a:'pedal-bracket',b:'piano-pedal-sustain',
            anchor_a:[0,-.025,.025],anchor_b:[0,.078,0],axis:[1,0,0],limits:[0,.181],
            motor:{target:-.055,stiffness:2,damping:.08}});
        contacts.push({id:'pedal-hinge',a:'pedal-bracket',b:'piano-pedal-sustain',collide:false});
    }
    if (byId.has('exam-notebook')) {
        // Taper to a single vertex. A box would touch the page before the graphite.
        byId.get('hex-pencil').shape = {type:'hull',points:[
            ...corners(-.013,0,0,.075,.0036,.0038),[.088,0,0]]};
        if (draftingGuide) {
            // Passive linear drafting guide. Only the robot can move the carriage.
            // The brass chuck adds 12 g of dead load to the 8 g pencil.
            // The palm grip lets parallel jaws pinch the thin rubber pad.
            const pad=byId.get('rubber-eraser');
            delete pad.rot;
            pad.at=[-.032,.28,.7575];
            add('eraser-grip',cylinder(.011,.031),[-.032,.28,.794],.018,[.32,.36,.41]);
            constraints.push({id:'j-eraser',type:'fixed',a:pad.id,b:'eraser-grip',
                anchor_a:[0,0,.0055],anchor_b:[0,0,-.031]});
            const pencil=byId.get('hex-pencil');
            delete pencil.rot;
            pencil.shape.points=pencil.shape.points.map(([x,y,z])=>[z,y,-x]);
            pencil.at=[-.060,.38,.840];
            add('guide-left',box(.008,.008,.06),[-.123,.46,.80],0);
            add('guide-right',box(.008,.008,.06),[.123,.46,.80],0);
            add('guide-rail',box(.115,.006,.006),[0,.46,.854],0);
            add('guide-carriage',box(.009,.046,.010),[-.060,.42,.854],.045,[.16,.22,.26]);
            slide('j-carriage','guide-rail','guide-carriage',[1,0,0],[-.015,.135],
                {target:0,stiffness:0,damping:1.2});
            add('pencil-chuck',cylinder(.009,.008),[-.060,.38,.890],.012,[.77,.59,.28]);
            constraints.push({id:'j-chuck',type:'fixed',a:'hex-pencil',b:'pencil-chuck',
                anchor_a:[0,0,.05],anchor_b:[0,0,0]});
            contacts.push({id:'chuck-bore',a:'hex-pencil',b:'pencil-chuck',collide:false});
            slide('j-bore','guide-carriage','hex-pencil',[0,0,1],[-.003,.015],
                {target:0,stiffness:0,damping:.3});
        }
        for (const a of ['hex-pencil','rubber-eraser'])
            contacts.push({id:a+'-paper',a,b:'exam-notebook',report});
    }
    if (byId.has('lab-balance')) {
        const base=byId.get('lab-balance');
        base.shape=box(.11,.17,.044);
        base.at[2]=.844;
        add('lab-balance-pan',cylinder(.046,.003),[-.56,.592,.908],.08);
        slide('j-pan',base.id,'lab-balance-pan',[0,0,1],[-.004,.001],
            {target:.08*9.81/500,stiffness:500,damping:14});
        add('lab-cal-weight',cylinder(.010,.0101),[-.56,.32,.8101],.05);
        contacts.push({id:'pan-load',a:'lab-balance-pan',b:['lab-cal-weight','lab-vial','lab-plate-1','lab-plate-2'],report});
        add('micropipette',cylinder(.011,.084),[-.76,.34,.884],.09,[.87,.87,.83]);
        add('pipette-plunger',cylinder(.007,.014),[-.76,.34,.982],.006,[.12,.32,.55]);
        slide('j-plunger','micropipette','pipette-plunger',[0,0,1],[-.020,0],
            {target:.0005,stiffness:150,damping:1.8});
    }
    if (byId.has('breadboard-circuit')) {
        const board=byId.get('breadboard-circuit');
        add('jumper-wire',box(.012,.001,.003),[.015,.365,board.at[2]+.00775],.001,[.15,.24,.72]);
        slide('j-pin',board.id,'jumper-wire',[0,0,1],[0,.016],{target:0,stiffness:8,damping:.1});
        const block=byId.get('m3-fastener-block');
        // A cross recess and matching bit transmit torque through contact.
        const headZ=block.at[2]+.019;
        // The shank enters a 3 mm bore. A shallow counterbore clears
        // the rotating head down to the lower thread stop.
        const walls=(r,z,h)=>[-1,1].flatMap(sign=>[
            corners(sign*(.036+r)/2,0,z,(.036-r)/2,.036,h),
            corners(0,sign*(.036+r)/2,z,r,(.036-r)/2,h)]);
        block.shape={type:'hulls',pieces:[
            ...walls(.0015,-.0015,.0145), ...walls(.0043,.0145,.0015)]};
        const shank=Array.from({length:24},(_,i)=>[
            .0015*Math.cos(i*Math.PI/6),.0015*Math.sin(i*Math.PI/6),i<12?-.015:-.003]);
        const recess=[shank,corners(0,0,-.0015,.003,.003,.0015)];
        for (const i of [-1,1]) for (const j of [-1,1])
            recess.push(corners(i*.00190,j*.00190,.0015,.00110,.00110,.0015));
        add('m3-fastener',{type:'hulls',pieces:recess},[-.20,.38,headZ],.002).angular_damping=25;
        constraints.push({id:'j-thread',type:'screw',a:block.id,b:'m3-fastener',axis:[0,0,1],
            anchor_a:[0,0,.019],anchor_b:[0,0,0],pitch:.0005,limits:[-12*Math.PI,0]});
        contacts.push({id:'thread-block',a:block.id,b:'m3-fastener',collide:false},
            {id:'driver-slot',a:'phillips-screwdriver',b:'m3-fastener',report});
        const driver=byId.get('phillips-screwdriver');
        driver.shape={type:'hulls',pieces:[
            Array.from({length:24},(_,i)=>[i<12?-.108:-.008,
                .0148*Math.cos(i*Math.PI/6),.0148*Math.sin(i*Math.PI/6)]),corners(.0485,0,0,.0565,.002,.002),
            corners(.1065,0,0,.0015,.00065,.0024),corners(.1065,0,0,.0015,.0024,.00065)]};
        driver.at=[-.20,.38,headZ+.109];
        driver.rot=[0,Math.SQRT1_2,0,Math.SQRT1_2];
        // Passive driver bushing supports the shaft while allowing axial and rotary motion.
        add('bushing-post',box(.005,.005,.007),[-.226,.38,headZ+.004],0);
        const guide=add('driver-bushing',{type:'hulls',pieces:[
            corners(0,0,-.00475,.006,.006,.01425),
            corners(0,0,.01775,.006,.006,.00125),
            ...[-1,1].map(sign=>corners(0,sign*.00475,.013,.006,.00125,.0035)),
        ]},[-.213,.38,headZ+.017],0);
        guide.rot=driver.rot;
        constraints.push({id:'j-bushing',type:'cylindrical',a:guide.id,b:driver.id,axis:[1,0,0],
            anchor_a:[0,0,.013],anchor_b:[.092,0,0],travel:[-.0002,.00018]});
        add('soldering-iron',cylinder(.013,.074),[-.42,.46,.814],.12,[.16,.22,.26]);
    }
    if (byId.has('cabinet-door')) {
        const reach = CABINET_PULL_PROJECTION;
        for (const id of ['cabinet-door', 'cabinet-drawer']) {
            const body = byId.get(id);
            const { hx, hy, hz } = body.shape;
            const pieces = [corners(0,0,0,hx,hy,hz)];
            // Keep the space between bar and face empty for the fingers.
            if (id === 'cabinet-door') {
                const x = hx - .036;
                pieces.push(corners(x,-hy-reach,0,.0058,.0058,.068));
                for (const z of [-.068,.068])
                    pieces.push(corners(x,-hy-reach/2,z,.0058,reach/2,.0058));
            } else {
                const front = -hy-.020;
                pieces.push(corners(0,-hy-.010,.004,.276,.01,.084));
                pieces.push(corners(0,front-reach,.004,.072,.0058,.0058));
                for (const x of [-.072,.072])
                    pieces.push(corners(x,front-reach/2,.004,.0058,reach/2,.0058));
            }
            body.shape = { type: 'hulls', pieces };
        }
    }
}

// Two opposing nylon key probes on the Franka finger pads. Each probe moves
// with its own jaw and contributes its mass and inertia to that joint.
export function typingProbes(device) {
    const definition = structuredClone(device);
    const channel = definition.channels.find(c => c.id === 'joints');
    const parts = [];
    const half = [3.5,1.8,8], center = [0,1.8,62.5]; // mm in each jaw
    const volume = 8*half[0]*half[1]*half[2];
    const mass = volume*1e-9*1150;
    for (const name of ['fr3_finger_joint1','fr3_finger_joint2']) {
        const link = channel.dynamics.links.find(l => l.after === name);
        if (!link) throw Error('The paired typing probes fit the FR3 hand only');
        const total = link.mass_kg+mass;
        const delta = center.map((v,i)=>(v-link.com_mm[i])/1000);
        const reduced = link.mass_kg*mass/total;
        for (let i=0;i<3;i++) {
            const j=(i+1)%3, k=(i+2)%3;
            link.inertia_kg_m2[i] += reduced*(delta[j]**2+delta[k]**2)
                + mass*(half[j]**2+half[k]**2)*1e-6/3;
            link.com_mm[i] += delta[i]*1000*mass/total;
        }
        for (const [index,i,j] of [[3,0,1],[4,0,2],[5,1,2]])
            link.inertia_kg_m2[index] -= reduced*delta[i]*delta[j];
        link.mass_kg = total;
        link.cad_volume_mm3 += volume;
        link.hulls_mm.push(corners(...center,...half));
        parts.push({name,center:center.map(v=>v/1000),half:half.map(v=>v/1000)});
    }
    channel.kinematics.tip_mm[2]=channel.dynamics.gripper.origin_mm[2]+center[2]+half[2];
    return {definition,parts};
}
