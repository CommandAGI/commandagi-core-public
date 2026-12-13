import { ModalAcousticEngine, plateModes, membraneModes } from './modal-acoustics.js';
import { MATERIALS } from './physical-mechanics.js';

// Thin radiating skins, not solid blocks. Use scene footprint and nominal
// material gauge for hollow housings. Register lazily to avoid delay lines
// for hundreds of silent objects.
export class ContactAudio {
    constructor(bodies, keys, options) {
        this.engine = new ModalAcousticEngine(options);
        this.scene = new Map(bodies.map(b => [b.id,b]));
        this.keys = new Map(keys.map(k => [k.name,k.bodyId]));
        this.previous = new Map();
    }

    source(id, position) {
        const body = this.scene.get(id);
        if (!body) return false;
        if (!this.engine.bodies.has(id)) {
            const material = /paper|notebook/.test(id) ? 'bond_paper'
                : /pan|fastener|rail|driver/.test(id) ? 'steel_s235'
                : /desk|piano|pkey|cabinet|table/.test(id) ? 'oak_wood'
                : id.startsWith('key-') ? 'pbt_plastic' : 'abs_plastic';
            const {hx=.04,hy=.025,hz=.005,r} = body.shape;
            const thickness = Math.min(2*hz, material==='oak_wood' ? .023 :
                material==='bond_paper' ? .00012 : .001);
            const modes = id.startsWith('drum-head')
                ? membraneModes({radius:r,tension:1450,arealDensity:.32})
                : plateModes({...MATERIALS[material],length:2*(r??hx),width:2*(r??hy),
                    thickness,maxM:3,maxN:3});
            this.engine.registerBody(id,{modes,position:body.at,radiationGain:.12});
        }
        if (position) this.engine.bodies.get(id).position = position;
        return true;
    }

    contacts(reports, dt) {
        for (const {spec,state} of reports) {
            if (!spec.report) continue;
            const [,force,speed,x,y,z] = state;
            const onset = force - (this.previous.get(spec.id) ?? 0);
            this.previous.set(spec.id,force);
            if (!(force>0) || !(onset>.05 || speed>.001)) continue;
            const ids = [spec.b].flat().filter(id=>this.scene.has(id));
            const distance = id => Math.hypot(...this.scene.get(id).at.map((v,i)=>v-state[i+3]));
            const id = ids.length>1 ? ids.sort((a,b)=>distance(a)-distance(b))[0] : ids[0];
            if (!this.source(id,[x,y,z])) continue;
            if (onset>.05) this.engine.exciteImpulse(id,onset*Math.PI/2,null,dt);
            if (speed>.001) this.engine.exciteFriction(id,force,speed,.3,{durationS:dt});
        }
    }

    nativeContacts(hits,dt) {
        for (const id of this.active ?? []) if (!hits.has(id)) this.previous.delete(id);
        this.active = new Set(hits.keys());
        for (const [id,{force,speed,p}] of hits) {
            const onset = force - (this.previous.get(id) ?? 0);
            this.previous.set(id,force);
            if (!(onset>.05 || speed>.001) || !this.source(id,p)) continue;
            if (onset>.05) this.engine.exciteImpulse(id,onset*Math.PI/2,null,dt);
            if (speed>.001) this.engine.exciteFriction(id,force,speed,.3,{durationS:dt});
        }
    }

    event(e, dt) {
        const id = this.keys.get(e.key) ?? (e.kind.startsWith('mouse') ? 'mouse' :
            e.kind==='switch_click' ? 'light-switch-plate' : e.kind==='tact_click' ? 'breadboard-circuit' : null);
        if (!id || !this.source(id,e.pos)) return;
        if (e.speed) this.engine.exciteFriction(id,this.scene.get(id).mass*9.81,e.speed,.35,{durationS:dt});
        else if (e.impulse) this.engine.exciteImpulse(id,e.impulse,null,.001);
    }
}
