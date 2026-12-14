import test from 'node:test';
import assert from 'node:assert/strict';
import {getNedoWeights} from '../nedo-weights.js';
import {buildNedoGraph,forwardNedoOptimizer} from '../sim-nedo.js';

test('tiled neural cloth update matches the scalar solver across a full tile and tail',()=>{
    // Reference captured from the scalar CPU path, including pinned vertices
    // and the recurrent gradient, log-scale and update history over 8 steps.
    const n=7;
    const weights=getNedoWeights();
    const graph=buildNedoGraph(n,Int32Array.from({length:2*(n-1)},(_,i)=>(i+1)>>1));
    const pinned=Uint8Array.from({length:n},(_,i)=>i%6===1?1:0);
    const gradient=Float64Array.from({length:3*n},(_,i)=>(i%13-6)*.0625);
    const history={lastGrad:Float32Array.from(gradient),lastUpdate:new Float32Array(n*3),
        logScale:Float32Array.of(-3,-4,-5)};
    for(let j=0;j<8;j++){
        const {update,rawGrad,nextLogScale}=forwardNedoOptimizer(weights,gradient,pinned,graph,history);
        history.lastGrad=rawGrad;
        history.lastUpdate=update;
        history.logScale=nextLogScale;
    }
    assert.deepEqual(history.lastUpdate,Float32Array.of(
        9.275341033935547,2.320096969604492,1.290405035018921,0,0,0,
        -6.455036640167236,-2.2600009441375732,-1.2898223400115967,
        -9.212685585021973,-2.3079676628112793,-1.2919706106185913,
        -9.270186424255371,2.322953701019287,1.2900028228759766,
        9.258777618408203,2.3061020374298096,1.264193058013916,
        9.192129135131836,1.964780569076538,-1.0718369483947754));
    assert.deepEqual(history.logScale,Float32Array.of(
        2.2279889583587646,.8442940711975098,.25702762603759766));
});
