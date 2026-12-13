import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { wiresInto } from '@commandagi/document/graph';
import { importKicad } from './kicad-import';
import { readNets, documentNetlist } from './circuit';
import { exportKicadPcb } from './kicad-export';
import { runCodeSource } from '@commandagi/document/code/runner';
import { circuitToCode } from './circuit-code';
import { openCodeDocument } from './code-document';
test('KiCad 10 routed air buffer retains named pad and copper nets through its code', async () => {
 const pcbText=readFileSync(new URL('../../../../../tests/workbench/fixtures/kicad/eeg-air/eeg-air.kicad_pcb',import.meta.url),'utf8');
 const graph=importKicad({pcbText},{id:'eeg-air'}).graph;
 const nets=readNets(graph);assert.equal(nets.length,6);
 for(const net of nets) assert.ok(wiresInto(net.node,'copper').length>0,net.name);
 const list=documentNetlist(graph);
 const run=async(path:string,source:string)=>runCodeSource({path,source,inputs:{}}).graph;
 const disk=new Map<string,string>();
 const written=await circuitToCode(graph,'Air',{read:async p=>disk.get(p)??null,run});
 assert.equal(written.kind,'ok',written.kind==='refused'?written.reason:'');
 for(const f of written.kind==='ok'?written.files:[]) disk.set(f.path,f.text);
 const {graph:doc}=await openCodeDocument('Air.pcb.tsx',disk.get('Air.pcb.tsx')!,{read:async p=>disk.get(p)??null,run});
 assert.deepEqual(documentNetlist(doc),list);
 const exported=exportKicadPcb(doc);assert.ok(exported);
 const reopened=importKicad({pcbText:exported},{id:'eeg-air'}).graph;
 const connections=(nets:typeof list.nets)=>nets.map(n=>({name:n.name,nodes:n.nodes.map(p=>`${p.ref}.${p.pin}`).sort()})).sort((a,b)=>a.name.localeCompare(b.name));
 assert.deepEqual(connections(documentNetlist(reopened).nets),connections(list.nets));
 assert.equal(readNets(reopened).reduce((n,net)=>n+wiresInto(net.node,'copper').length,0),nets.reduce((n,net)=>n+wiresInto(net.node,'copper').length,0));
});

test('the routed 32-bank controller retains a supply net with more than 256 copper objects', () => {
 const pcbText=readFileSync(new URL('../../../../../tests/workbench/fixtures/kicad/eeg-air/controller.kicad_pcb',import.meta.url),'utf8');
 const graph=importKicad({pcbText},{id:'controller'}).graph;
 const supply=readNets(graph).find(n=>n.name==='DVDD');assert.ok(supply);
 assert.ok(wiresInto(supply.node,'copper').length>256);
 assert.ok(exportKicadPcb(graph));
});
