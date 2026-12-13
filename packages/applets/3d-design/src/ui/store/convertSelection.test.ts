import assert from "node:assert/strict";
import test from "node:test";
import { useStore } from "./document";
import { addFeature, newDocument } from "@commandagi/3d-core/document";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import { rebuildFromObservation } from "../model/rebuild-thin";
import type { DocumentObservation } from "@commandagi/3d-core/observation";

function fixture() {
  const doc = addFeature(newDocument("Conversion"), { id: "box", name: "Box", type: "box", operation: "new", center: [0,0,0], size: [10,10,10] });
  const observation: DocumentObservation = { documentId: doc.id, digest: "fixture", errors: {}, rebuildMs: 1,
    bodies: [{ id: "body_0", featureIds: ["box"], bounds: { min: [0,0,0], max: [10,10,0] }, mass: {volume:0,surfaceArea:50,centerOfMass:[0,0,0],inertia:[0,0,0,0,0,0,0,0,0]}, faces:[],edges:[],vertices:[] }] };
  const mesh = {positions: new Float32Array([0,0,0,10,0,0,0,10,0]), normals:new Float32Array([0,0,1,0,0,1,0,0,1]), indices:new Uint32Array([0,1,2])};
  observation.bodies.unshift({...observation.bodies[0]!, id:"other_body",featureIds:[]});
  const otherMesh={...mesh,positions:new Float32Array([100,0,0,110,0,0,100,10,0])};
  const result = rebuildFromObservation(doc,observation,[encodeMesh("other_body",otherMesh),encodeMesh("body_0",mesh)],{} as never);
  return {doc,result,mesh};
}
for (const target of ["mesh","points","splat"] as const) {
  test(`actual store converts observed solid to ${target} without a browser kernel`, () => {
    const previous = useStore.getState(); const f=fixture();
    useStore.setState({doc:f.doc,rebuildResult:f.result,selectedBody:"body_0",selectedFeature:"box",kernel:null,kernelStatus:"ready",kernelError:null,rebuilding:false,past:[],future:[]});
    try {
      assert.throws(()=>f.result.occ.mesh(f.result.bodies[0]!.shape,0.1),/kernel/i,"fixture exposes the real browser prohibition");
      assert.equal(useStore.getState().convertSelection(target).ok,true);
      const created=Object.values(useStore.getState().doc.features).find(feature=>feature.id!=="box")!;
      assert.equal(created.type,{mesh:"meshBody",points:"pointCloud",splat:"gaussianSplat"}[target]);
      assert.deepEqual((created as any).positions,Array.from(f.mesh.positions));
      if(created.type==="meshBody") assert.deepEqual(created.indices,[0,1,2]);
      assert.equal(useStore.getState().past.at(-1),f.doc,"conversion uses the normal undo/persistence document path");
    } finally {useStore.setState(previous,true);}
  });
}
for (const state of ["missing","rebuilding","failed"] as const) {
  test(`conversion refuses ${state} observed geometry without changing the document`,()=>{
    const previous=useStore.getState();const f=fixture();
    if(state==="missing") f.result.meshes=[];
    useStore.setState({doc:f.doc,rebuildResult:f.result,selectedBody:"body_0",selectedFeature:"box",kernel:null,kernelStatus:"ready",kernelError:null,rebuilding:state==="rebuilding",
      // A service that could not rebuild is `rebuildFailure`, never a kernel error (see rebuildFailure.test.ts).
      rebuildFailure:state==="failed"?{message:"service failed",features:["box"],retryable:true,dismissed:false,lastGood:f.result}:null});
    try {const result=useStore.getState().convertSelection("mesh");assert.equal(result.ok,false);assert.ok(result.message);assert.equal(useStore.getState().doc,f.doc);}
    finally {useStore.setState(previous,true);}
  });
}
