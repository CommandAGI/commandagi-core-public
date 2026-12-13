import test from 'node:test';
import assert from 'node:assert/strict';
import { newDocument, addFeature } from '@commandagi/3d-core/document';
import type { ExternalPartRef } from '@commandagi/3d-core/types';
import { linkedModelCacheKey } from '@commandagi/3d-core/linked-assets';
import { rebuildFromObservation } from './rebuild-thin';
import type { LoadedPart } from './rebuild';

test('a host without browser file access cannot overrule a successfully decoded linked model',()=>{
 const feature:ExternalPartRef={id:'pcb',name:'Board',type:'externalPart',fileName:'board.pcb.tsx',importer:'pcb.tsx',operation:'new',placement:{position:[0,0,0],quaternion:[0,0,0,1],scale:1}};
 const doc=addFeature(newDocument(),feature);
 const observation={documentId:doc.id,digest:'',bodies:[],errors:{pcb:'linked part geometry not loaded yet'},rebuildMs:0};
 const mesh:LoadedPart={kind:'mesh',positions:new Float32Array([0,0,0,1,0,0,0,1,0]),normals:new Float32Array([0,0,1,0,0,1,0,0,1]),indices:new Uint32Array([0,1,2])};
 const unresolved=rebuildFromObservation(doc,observation,[],{} as never,new Map());
 assert.match(unresolved.errors.pcb!,/not loaded/);
 const resolved=rebuildFromObservation(doc,observation,[],{} as never,new Map([[linkedModelCacheKey(feature),mesh]]));
 assert.equal(resolved.meshBodies.length,1);
 assert.equal(resolved.errors.pcb,undefined);
});

test('a placement the service built is not drawn again by the page: its triangles are not read', () => {
  const at = (id: string, fileName: string): ExternalPartRef => ({ id, name: id, type: 'externalPart', fileName, operation: 'new', placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 } });
  const built = at('carousel', 'carousel.3d.tsx'), glb = at('lamp', 'lamp.glb');
  const doc = addFeature(addFeature(newDocument(), built), glb);
  // The page's own drawing of a placed file (its sub-mesh, its placement, its paint atlas) reads its triangles.
  let read = 0;
  const triangles = new Uint32Array([0, 1, 2]);
  const meshOf = (counted: boolean): LoadedPart => ({
    kind: 'mesh', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    get indices() { if (counted) read++; return triangles; },
  });
  const parts = new Map([[linkedModelCacheKey(built), meshOf(true)], [linkedModelCacheKey(glb), meshOf(false)]]);
  const body = { id: 'carousel/tower', featureIds: ['carousel'], bounds: { min: [0, 0, 0] as [number, number, number], max: [1, 1, 0] as [number, number, number] }, mass: { volume: 0, surfaceArea: 0.5, centerOfMass: [0, 0, 0] as [number, number, number], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] }, faces: [], edges: [], vertices: [] };
  const observation = { documentId: doc.id, digest: '', bodies: [body], errors: { lamp: 'a mesh is drawn by the page' }, rebuildMs: 0 };
  const result = rebuildFromObservation(doc, observation as never, [], {} as never, parts);
  assert.equal(read, 0, 'the served placement is the service\'s bodies alone');
  assert.deepEqual(result.meshBodies.map((m) => m.featureId), ['lamp'], 'the file the service did not build is still drawn here');
  assert.deepEqual(result.bodies.map((b) => b.id), ['carousel/tower']);
  assert.equal(result.errors.carousel, undefined);
});

test('a feature on a body the service builds has no error of its own here: the service says whether it failed', () => {
  const face = { kind: 'face' as const, signature: { point: [0, 0, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number], area: 400 } };
  let doc = addFeature(newDocument(), { id: 'box', name: 'Box', type: 'box', center: [0, 0, 0], size: [20, 20, 20], operation: 'new' });
  doc = addFeature(doc, { id: 'hole', name: 'Hole', type: 'hole', face, diameter: 6, depth: 10, through: true, style: 'simple' });
  const observation = { documentId: doc.id, digest: '', bodies: [], errors: {}, rebuildMs: 0 };
  const built = rebuildFromObservation(doc, observation, [], {} as never, new Map());
  assert.deepEqual(built.errors, {}, 'the hole found no face only because this pass builds no solid');
  assert.deepEqual(built.diagnostics.deferredToServer, ['box', 'hole']);
  const failed = rebuildFromObservation(doc, { ...observation, errors: { hole: 'hole face not found' } }, [], {} as never, new Map());
  assert.deepEqual(failed.errors, { hole: 'hole face not found' }, 'the service\'s error is the hole\'s');
});

test('a placed scene the service built still draws its GLB props: the service sends b-rep bodies only', () => {
  const at = (id: string, fileName: string, position: [number, number, number]): ExternalPartRef => ({ id, name: id, type: 'externalPart', fileName, operation: 'new', placement: { position, quaternion: [0, 0, 0, 1], scale: 1 } });
  const rack = at('rack', 'assets/rack/model.glb', [0, 0, 0]);
  const scene = addFeature(addFeature(newDocument(), { id: 'deck', name: 'Deck', type: 'box', center: [0, 0, 0], size: [20, 20, 20], operation: 'new' }), rack);
  const aisle = at('aisle', '../demos/aisle/aisle.3d.tsx', [1000, 0, 0]);
  const doc = addFeature(newDocument(), aisle);
  const glb: LoadedPart = { kind: 'mesh', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]) };
  const parts = new Map<string, LoadedPart>([[linkedModelCacheKey(aisle), { kind: 'document', doc: scene } as LoadedPart], [linkedModelCacheKey(rack), glb]]);
  const deck = { id: 'aisle/deck', featureIds: ['aisle'], bounds: { min: [990, -10, -10] as [number, number, number], max: [1010, 10, 10] as [number, number, number] }, mass: { volume: 8000, surfaceArea: 2400, centerOfMass: [1000, 0, 0] as [number, number, number], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0] }, faces: [], edges: [], vertices: [] };
  const result = rebuildFromObservation(doc, { documentId: doc.id, digest: '', bodies: [deck], errors: {}, rebuildMs: 0 } as never, [], {} as never, parts);
  const props = result.meshBodies.filter((m) => m.featureId === 'aisle');
  assert.equal(props.length, 1, 'the rack is drawn by the page');
  assert.ok(props[0]!.id.startsWith('aisle/'));
  assert.equal(props[0]!.positions[0], 1000, 'where the placement puts the scene');
  assert.deepEqual(result.bodies.map((b) => b.id), ['aisle/deck']);
  // The scene the service also built alone is held as its triangles with the document beside them (the warehouse's
  // page held all three so, and drew no prop, 2026-11-07).
  const alone: LoadedPart = { kind: 'mesh', positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), document: scene };
  const held = rebuildFromObservation(doc, { documentId: doc.id, digest: '', bodies: [deck], errors: {}, rebuildMs: 0 } as never, [], {} as never, new Map([...parts, [linkedModelCacheKey(aisle), alone]]));
  assert.equal(held.meshBodies.filter((m) => m.featureId === 'aisle').length, 1, 'the rack is drawn from the held document');
});
