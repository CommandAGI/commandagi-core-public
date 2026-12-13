// SI dimensions shared by the colliders, local CAD meshes and contact readers.
import { extrudeSketch, revolveProfile, sketchRect } from './parametric-cad.js';
import { createToolState, SurfaceWritingEngine, WRITING_MEDIA } from './surface-writing.js';

const wood = [.54, .32, .15], steel = [.55, .59, .64], rubber = [.08, .09, .11];
const linen = [.94, .91, .82];
const canvas = {center: [.547, .574, .996], widthM: .35, heightM: .32};
const brushLength = .19;
const pigments = [
    {x: .508, rgb: [168, 42, 34]},
    {x: .568, rgb: [240, 179, 38]},
    {x: .628, rgb: [33, 66, 143]},
];
const paletteY = .28, paintZ = .755;
const bayX = .495, seatY = .982, seatZ = .94;
const carriers = [['nvme-sled', 'sled-on-backplane'], ['nvme-sled-spare', 'spare-on-backplane']];

export function installExtensions(preset, {bodies, constraints, contacts, cadBodyLooks, interactiveSpec}) {
    function add(id, at, shape, color, mass, mesh) {
        bodies.push({id, at, shape, color, friction: .48,
            ...(mass ? {type: 'dynamic', mass} : {type: 'fixed'})});
        if (mesh) cadBodyLooks.set(id, [{local: mesh, color,
            material: {roughness: .46, metalness: color === steel ? .74 : .04}}]);
    }
    function block(id, at, hx, hy, hz, color, mass) {
        add(id, at, {type: 'box', hx, hy, hz}, color, mass, extrudeSketch({
            outer: sketchRect(0, 0, 2*hx, 2*hy, Math.min(.003, hx*.4, hy*.4), 3),
            z0: -hz, depth: 2*hz,
        }));
    }
    function disk(id, at, r, half, color) {
        add(id, at, {type: 'cylinder', r, half}, color, 0, revolveProfile({
            profile: [[0,-half], [r,-half], [r,half], [0,half]], segments: 48,
        }));
    }
    function sensor(id, a, b) {
        contacts.push({id, a, b, report: ['count','normal','slip','point']});
    }
    function fasten(a, b, offset) {
        constraints.push({id: 'mount-'+b, a, b, type: 'fixed', anchor_a: offset, anchor_b: [0,0,0]});
        contacts.push({id: 'mount-contact-'+b, a, b, collide: false});
    }

    if (preset === 'creative_studio') {
        interactiveSpec.canvas = {...canvas, center: [...canvas.center]};
        const [x,y,z] = canvas.center;
        for (const side of [-1, 1]) {
            block('easel-foot-'+side, [x+side*.132, .52, .75], .018,.128,.01, wood);
            block('easel-upright-'+side, [x+side*.132, .604, .97], .014,.014,.21, wood);
        }
        block('easel-ledge', [x,.578,.827], .193,.026,.009, wood);
        block('easel-canvas', [x,y+.008,z], canvas.widthM/2,.008,canvas.heightM/2, linen);
        block('oil-palette', [.568,paletteY,.744], .094,.054,.004, wood);
        const pads = pigments.map(({x, rgb}, i) => {
            const id = 'pigment-'+i;
            disk(id, [x,paletteY,paintZ-.0035], .022,.0035, rgb.map(c => c/255));
            return id;
        });
        // The working end is local +Y. A tapered hull lets only the bristles
        // touch a plane when the handle is inclined.
        const h = brushLength/2, points = [[0,h,0]];
        for (const y of [-h,h-.022]) {
            for (const x of [-.005,.005]) for (const z of [-.005,.005]) points.push([x,y,z]);
        }
        add('oil-brush', [.435,.316,.745], {type: 'hull', points}, wood, .021,
            revolveProfile({axis: [0,1,0], profile: [[0,-h],[.005,-h],[.005,h-.022],[0,h]]}));
        cadBodyLooks.get('oil-brush').push({
            local: revolveProfile({axis: [0,1,0], profile: [[0,.05],[.0052,.05],[.0052,.073],[0,.073]]}),
            color: steel, material: {metalness: .8, roughness: .23},
        });
        sensor('oil-on-canvas', 'oil-brush', 'easel-canvas');
        sensor('oil-on-palette', 'oil-brush', pads);
    }

    if (preset === 'piano_conservatory') {
        // Two membranes with different radii share a mallet. ContactAudio
        // synthesizes their modes from the actual head radii and impulses.
        for (const [suffix, x, y, r, top] of [['',.598,.222,.137,.748], ['-tom',.596,.51,.113,.818]]) {
            disk('drum-base'+suffix, [x,y,.012], .114,.012, rubber);
            disk('drum-stand'+suffix, [x,y,(top-.14)/2], .017,(top-.188)/2, steel);
            disk('drum-shell'+suffix, [x,y,top-.085], r,.079, [.42,.12,.08]);
            disk('drum-hoop'+suffix, [x,y,top-.012], r+.003,.006, steel);
            disk('drum-head'+suffix, [x,y,top-.003], r,.003, linen);
            sensor('mallet-on'+(suffix || '-drum'), 'drum-mallet', 'drum-head'+suffix);
        }
        block('mallet-rack', [.78,.225,.332], .028,.17,.332, wood);
        block('mallet-rest', [.78,.14,.671], .028,.04,.007, rubber);
        add('drum-mallet', [.78,.345,.685], {type:'sphere', r:.021}, linen, .032);
        block('mallet-grip', [.78,.205,.685], .007,.12,.007, wood, .029);
        fasten('drum-mallet','mallet-grip',[0,-.14,0]);
    }

    if (preset === 'datacenter_noc') {
        // Open-front 2.5-inch bay projecting from rack 3. The rails and stop
        // constrain insertion by collision. Neither carrier is tied to the rack.
        block('nvme-backplane', [bayX,1.044,seatZ+.01], .046,.006,.021, [.07,.33,.18]);
        for (const side of [-1,1]) {
            block('nvme-rail-'+side, [bayX+side*.043,.98,seatZ+.01], .003,.058,.016, steel);
        }
        block('nvme-roof', [bayX,.98,seatZ+.028], .046,.058,.002, steel);
        block('nvme-shelf', [bayX-.056,.986,seatZ-.006], .102,.064,.003, steel);
        for (const [id, report] of carriers) {
            const spare = id.endsWith('spare'), x = spare ? bayX-.116 : bayX;
            block(id, [x,seatY,seatZ], .038,.056,.003, steel, .049);
            block(id+'-drive', [x,seatY+.003,seatZ+.01], .035,.05,.007, rubber, .097);
            block(id+'-handle', [x,seatY-.063,seatZ+.008], .034,.007,.011,
                spare ? [.13,.58,.85] : [.98,.47,.12], .018);
            fasten(id, id+'-drive', [0,.003,.01]);
            fasten(id, id+'-handle', [0,-.063,.008]);
            sensor(report, id, 'nvme-backplane');
        }
    }
}

export class OilPainting {
    constructor(plane = canvas) {
        this.plane = plane;
        this.writingEngine = new SurfaceWritingEngine({...plane, paperProfile: 'canvas_linen', resX: 525});
        this.brush = createToolState('oil_brush', {inkRemainingMl: .11});
        this.medium = {...WRITING_MEDIA.oil_brush};
        this.reserves = pigments.map(() => 2); // mL
        this.previous = null;
        this._dirtyVisual = true;
    }

    step(pose, force, dt) {
        const engine = this.writingEngine;
        engine.step(dt);
        const prev = this.previous;
        this.previous = null; // never bridge a lift with an interpolated stroke
        if (!pose) return;
        const {pos, axis} = pose;
        const [x,y,z] = pos.map((p, i) => p + axis[i] * brushLength/2);
        const load = force('oil-on-palette');
        if (load >= this.medium.minForceN && axis[2] < -.25 && z <= paintZ+.0002 && z >= paintZ-.007) {
            const i = pigments.findIndex(p => Math.hypot(x-p.x, y-paletteY) <= .022);
            if (i >= 0) {
                const ml = Math.min(this.reserves[i], .24*dt*Math.min(1,load/.5), .2-this.brush.inkRemainingMl);
                if (ml > 0) {
                    const total = this.brush.inkRemainingMl + ml;
                    this.medium.rgb = this.medium.rgb.map((c,k) => c+(pigments[i].rgb[k]-c)*ml/total);
                    this.brush.inkRemainingMl = total;
                    this.reserves[i] -= ml;
                }
            }
        }
        const normalForceN = force('oil-on-canvas');
        const {center: [cx,cy,cz], widthM, heightM} = this.plane;
        if (normalForceN < this.medium.minForceN || axis[1] < .25 || cy-y < -.008 ||
            Math.abs(x-cx)>widthM/2 || Math.abs(z-cz)>heightM/2) return;

        const xM = x-cx+widthM/2, yM = cz-z+heightM/2;
        const mark = engine.applyTipContact({
            xM, yM, zClearanceM: cy-y, normalForceN, dt,
            prevXM: prev?.xM, prevYM: prev?.yM,
            velXY: prev ? [(xM-prev.xM)/dt, (yM-prev.yM)/dt] : [0,0],
            tiltRad: Math.acos(Math.min(1,axis[1])), azimuthRad: Math.atan2(-axis[2],axis[0]),
            medium: this.medium, toolState: this.brush,
        });
        if (mark.marked) {
            this.previous = {xM,yM};
            this._dirtyVisual = true;
        }
    }

    renderPageRgb() {
        this._dirtyVisual = false;
        return this.writingEngine.renderPageRgb();
    }

    getState() {
        const {depositedMassUg, strokeSteps} = this.writingEngine.getPage();
        return {depositedMassUg, strokeSteps, pigmentRgb: [...this.medium.rgb],
            brushMl: this.brush.inkRemainingMl, paletteMl: [...this.reserves]};
    }
}

export class DrumKit {
    constructor() {
        this.heads = ['mallet-on-drum','mallet-on-tom'].map(id => ({id, forceN: 0, hits: 0, impulseNs: 0}));
    }

    step(force, dt) {
        for (const head of this.heads) {
            const load = force(head.id);
            if (load > .05 && head.forceN <= .05) head.hits++;
            head.impulseNs += load*dt;
            head.forceN = load;
        }
    }

    getState() {
        return {heads: this.heads.map(head => ({...head}))};
    }
}

export class NvmeBay {
    constructor() {
        this.connected = 'nvme-sled';
        this.disconnects = 0;
        this.insertions = 0;
        this.contactN = 0;
    }

    step(readPose, force) {
        const before = this.connected;
        this.connected = null;
        this.contactN = 0;
        for (const [id, report] of carriers) {
            const pose = readPose(id);
            if (!pose) continue;
            const {pos:[x,y,z], axis, up} = pose;
            // The connector pins remain engaged through the first millimetres
            // of withdrawal, even at rest when the backstop load is zero.
            const load = force(report);
            if (Math.abs(x-bayX) <= .0025 && Math.abs(z-seatZ) <= .002 &&
                y >= seatY-(id === before ? .004 : .001) && y <= seatY+.002 &&
                axis[1] > .999 && up[2] > .999 && (id === before || load > 0 || y >= seatY-.0005)) {
                this.connected = id;
                this.contactN = load;
                break;
            }
        }
        if (before !== this.connected) {
            if (before) this.disconnects++;
            if (this.connected) this.insertions++;
        }
    }

    getState() {
        return {...this};
    }
}
