// A PERSON'S RIG IN THE RIGGING TOOLS (docs/formats.md § a person in the scene, "Its rig in the rigging tools"): the
// human avatar dropped into a file (as the Library drop writes it) offers its rig as an armature — 17 bones, one per
// link, each head where the sim's lowering anchors that joint for the person's look; picking the person shows it in
// the Rig panel; a bone posed past its joint is held to the joint's range and loses a turn the joint does not have;
// "Key pose" writes the pose into the file's code as bone tracks, which read back to the same pose; and the person's
// skin follows the pose (the bent elbow moves the left hand's skin about the elbow, the right hand's not at all).
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/personRig.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { skinMatrices, boneBindLocalFrame } from "@commandagi/3d-core/rig";
import { sampleArmaturePose } from "@commandagi/3d-core/animation";
import { lowerBodyRobot, placeBodyRobots } from "@commandagi/world/sim-bodies.js";
import { skinnedLook, poseSkinned } from "@commandagi/world/sim-mesh.js";
import { parseGLB } from "@commandagi/world/geometry.js";
import "../../messages";
import { documentOfGraph, emptyThreeD, writeBackThreeD } from "./code-source";
import { placePerson } from "./personPlacement";
import { personRig, clampPersonPose, personBodyPoser, type PersonRig } from "./personRig";
import { createDocumentStore } from "../store/document";
import { DocumentStoreProvider } from "../store/context";
import { RigPanel } from "../ui/RigPanel";

(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div>`, { url: "http://localhost/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, CSS: { escape: (s: string) => s } });
const { createRoot } = await import("react-dom/client");

const ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url));
const AVATAR = "cloud://home/user-commandagi/global/devices/human-avatar/definition.tsx";
const { readOntology } = (await import(path.join(ROOT, "packages/runtime/local-host/ontology.mjs"))) as { readOntology(name: string, text: string): Promise<unknown> };
const file = path.join(ROOT, "working/home+user-commandagi+global/devices/human-avatar/definition.tsx");
const avatar = await readOntology(file, readFileSync(file, "utf8"));
const links = (avatar as { links: { node: string; parent?: string; joint?: { name?: string } }[] }).links;

/** A blank file with the avatar dropped into it, as the Library panel writes it: → its text and its document read back. */
function droppedFile(): { text: string; doc: ThreeDDocument } {
  const before = emptyThreeD("Blank");
  const placed = placePerson(structuredClone(before), { device: AVATAR, at: [0.4, -1.2, 0], yaw: Math.PI / 2 });
  const r = writeBackThreeD("", { id: "", nodes: {} } as never, before, placed.doc, "Blank");
  if (r.kind !== "ok") assert.fail(r.reason);
  return { text: r.text, doc: read(r.text) };
}
const read = (text: string) => documentOfGraph(runCodeSource({ path: "Blank.3d.tsx", source: text, inputs: {} }).graph);
const robotOf = (doc: ThreeDDocument) => (doc.scene as { robots: { id: string; device: string; at: number[]; yaw: number }[] }).robots[0]!;
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
/** The turn a bone pose makes, in the document's axes (row-major 3×3). */
function worldTurn(rig: PersonRig, boneId: string, rot: number[]): number[] {
  const bone = rig.armature.bones.find((b) => b.id === boneId)!;
  const M = skinMatrices({ ...rig.armature, bones: [{ ...bone, parent: undefined }] }, { [boneId]: { rot: rot as [number, number, number] } })[0]!;
  return [M[0]!, M[4]!, M[8]!, M[1]!, M[5]!, M[9]!, M[2]!, M[6]!, M[10]!];
}
/** A bone's pose (the rig's bone-local Euler XYZ, degrees) that turns it `angle` radians about its joint's own axis. */
function aboutJoint(rig: PersonRig, boneId: string, angle: number, axis = rig.turns[boneId]![0]!.axis): [number, number, number] {
  const B = boneBindLocalFrame(rig.armature.bones.find((b) => b.id === boneId)!);
  // The axis in the bone's frame, then Rodrigues, then the rig's decomposition R = Rx·Ry·Rz.
  const [x, y, z] = [0, 1, 2].map((k) => axis[0]! * B[4 * k]! + axis[1]! * B[4 * k + 1]! + axis[2]! * B[4 * k + 2]!) as [number, number, number];
  const C = Math.cos(angle), S = Math.sin(angle), t = 1 - C;
  const R = [t * x * x + C, t * x * y - S * z, t * x * z + S * y, t * x * y + S * z, t * y * y + C, t * y * z - S * x, t * x * z - S * y, t * y * z + S * x, t * z * z + C];
  return [Math.atan2(-R[5]!, R[8]!), Math.asin(R[2]!), Math.atan2(-R[1]!, R[0]!)].map((v) => (v * 180) / Math.PI) as [number, number, number];
}
/** The angle of a rotation, and its axis. */
function angleAxis(R: number[]): { angle: number; axis: number[] } {
  const angle = Math.acos(Math.max(-1, Math.min(1, (R[0]! + R[4]! + R[8]! - 1) / 2)));
  const a = [R[7]! - R[5]!, R[2]! - R[6]!, R[3]! - R[1]!], l = Math.hypot(...a) || 1;
  return { angle, axis: a.map((v) => v / l) };
}

test("a dropped person's rig is an armature of 17 bones at the joints its look's body puts them, its joints' turns its definition's", () => {
  const { doc } = droppedFile();
  const robot = robotOf(doc);
  const rig = personRig(robot, avatar)!;
  assert.ok(rig, "the avatar is a person with a rig");
  assert.equal(rig.armature.id, "person");
  assert.deepEqual(rig.armature.bones.map((b) => b.name), links.map((l) => l.node));
  assert.equal(rig.armature.bones.length, 17);
  assert.equal(rig.armature.bones.find((b) => b.name === "forearm_l")!.parent, "person/upper_arm_l");
  // Each jointed bone's head is where the sim's lowering anchors its joint (world, mm): the same person, the same joints.
  const low = lowerBodyRobot(avatar, robot);
  const bodyAt = new Map(low.bodies.map((b) => [b.id as string, b.at as number[]]));
  const yaw = robot.yaw, c = Math.cos(yaw), s = Math.sin(yaw);
  let checked = 0;
  for (const k of low.constraints) {
    const node = links.find((l) => l.joint?.name && `person-${l.joint.name.replace(/_/g, "-")}` === k.id)?.node;
    if (!node) continue;
    const [ax, ay, az] = k.anchor_b as number[], at = bodyAt.get(k.b as string)!;
    const anchor = [(at[0]! + c * ax! - s * ay!) * 1000, (at[1]! + s * ax! + c * ay!) * 1000, (at[2]! + az!) * 1000];
    assert.ok(dist(rig.armature.bones.find((b) => b.name === node)!.head, anchor) < 1, `${node}'s bone starts at its joint`);
    checked++;
  }
  assert.equal(checked, 15, "every jointed body's joint");
  // The floating base turns freely; the neck is carried, with no turn of its own; an elbow is a hinge; a shoulder a ball.
  assert.equal(rig.turns["person/pelvis"], null);
  assert.deepEqual(rig.turns["person/neck"], []);
  assert.deepEqual(rig.turns["person/forearm_l"]!.map((t) => [t.name, t.min, t.max]), [["elbow_l", -0.3, 2.3]]);
  assert.deepEqual(rig.turns["person/upper_arm_l"]!.map((t) => t.name), ["shoulder_l", "shoulder_l_abduct", "shoulder_l_twist"]);
  // Turned with the person: its yaw of 90° makes the definition's −y elbow axis +x.
  assert.ok(dist(rig.turns["person/forearm_l"]![0]!.axis, [1, 0, 0]) < 1e-5);
});

test("a bone posed past its joint is held to its range, and loses a turn its joint lacks", () => {
  const rig = personRig(robotOf(droppedFile().doc), avatar)!;
  const elbow = "person/forearm_l", axis = rig.turns[elbow]![0]!.axis;
  const within = clampPersonPose(rig, elbow, { rot: [0, 0, 0] });
  assert.deepEqual(within.rot!.map((v) => Math.abs(v)), [0, 0, 0]);
  const about = (angle: number) => aboutJoint(rig, elbow, angle);
  const bent = clampPersonPose(rig, elbow, { rot: about(1) });
  let turn = angleAxis(worldTurn(rig, elbow, bent.rot!));
  assert.ok(Math.abs(turn.angle - 1) < 1e-4 && dist(turn.axis, axis) < 1e-4, "a bend in range is kept");
  const over = clampPersonPose(rig, elbow, { rot: about(3) });
  turn = angleAxis(worldTurn(rig, elbow, over.rot!));
  assert.ok(Math.abs(turn.angle - 2.3) < 1e-4 && dist(turn.axis, axis) < 1e-4, `3 rad is held at the elbow's 2.3 (got ${turn.angle})`);
  // A turn about an axis square to the elbow's (a twist of the forearm) is no turn an elbow has: nothing of it is left.
  const bone = rig.armature.bones.find((b) => b.id === elbow)!, along = bone.tail.map((v, i) => v - bone.head[i]!);
  const square = [axis[1]! * along[2]! - axis[2]! * along[1]!, axis[2]! * along[0]! - axis[0]! * along[2]!, axis[0]! * along[1]! - axis[1]! * along[0]!];
  const sq = Math.hypot(...square);
  const twisted = clampPersonPose(rig, elbow, { rot: aboutJoint(rig, elbow, 0.7, square.map((v) => v / sq) as never), pos: [5, 0, 0] });
  assert.ok(angleAxis(worldTurn(rig, elbow, twisted.rot!)).angle < 1e-6, "an elbow does not twist");
  assert.equal(twisted.pos, undefined, "a jointed bone does not slide");
  // A ball joint: a shoulder raised sideways 3 rad is held at its abduction's 2.6.
  const shoulder = "person/upper_arm_l", abduct = rig.turns[shoulder]![1]!;
  turn = angleAxis(worldTurn(rig, shoulder, clampPersonPose(rig, shoulder, { rot: aboutJoint(rig, shoulder, 3, abduct.axis) }).rot!));
  assert.ok(Math.abs(turn.angle - abduct.max) < 1e-4 && dist(turn.axis, abduct.axis) < 1e-4, `held at ${abduct.max} (got ${turn.angle})`);
  // The floating base turns freely.
  assert.deepEqual(clampPersonPose(rig, "person/pelvis", { rot: [10, 20, 30] }), { rot: [10, 20, 30] });
});

test("picking the person shows its rig in the Rig panel; a posed bone is held, keyed into the file's code, and read back", () => {
  const { text, doc } = droppedFile();
  const rig = personRig(robotOf(doc), avatar)!;
  const store = createDocumentStore();
  const page = dom.window.document, root = createRoot(page.getElementById("root")!);
  try {
    store.setState({ doc });
    // The Rig section as a person left it open (Section keeps its state in the browser).
    dom.window.localStorage.setItem("cagi.3d.section.rig", "1");
    store.getState().setPersonRigs([rig]);
    flushSync(() => root.render(createElement(DocumentStoreProvider, { store, children: createElement(RigPanel) })));
    flushSync(() => store.getState().selectPerson("person"));
    assert.equal(store.getState().selectedArmature, "person");
    assert.deepEqual(store.getState().selectedBone, { armatureId: "person", boneId: "person/pelvis" });
    const bones = [...page.querySelectorAll("[data-bone]")].map((e) => (e as HTMLElement).dataset.bone);
    assert.equal(bones.length, 17, "its 17 bones are listed");
    assert.ok(bones.includes("person/forearm_l"));
    assert.equal(page.querySelector('[data-armature="person"] button'), null, "a person's rig is not deleted from here");

    // The tools pose the elbow 170° about whatever axis the gizmo gives: held to the elbow's range.
    flushSync(() => store.getState().setBonePose("person/forearm_l", { rot: [170, 0, 0] }));
    const held = store.getState().bonePose["person/forearm_l"]!;
    assert.ok(angleAxis(worldTurn(rig, "person/forearm_l", held.rot!)).angle <= 2.3 + 1e-6);
    flushSync(() => store.getState().keyBonePoses("person", 0));
    const after = store.getState().doc;
    const r = writeBackThreeD(text, runCodeSource({ path: "Blank.3d.tsx", source: text, inputs: {} }).graph, doc, after, "Blank");
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.match(r.text, /armatureId: "person", boneId: "person\/forearm_l"/, "the pose is the file's bone track");
    const back = sampleArmaturePose(read(r.text).animation, "person", 0)["person/forearm_l"]!;
    assert.ok(dist(back.rot!, held.rot!) < 1e-3, "the file reads back to the pose");
  } finally {
    flushSync(() => root.unmount());
  }
});

test("the person's skin follows its rig: a bent left elbow moves the left hand about the elbow, and the right hand not at all", () => {
  const { doc } = droppedFile();
  const robot = robotOf(doc);
  const rig = personRig(robot, avatar)!;
  const glb = readFileSync(path.join(ROOT, "working/home+user-commandagi+global/devices/human-avatar/assets/model.glb"));
  const meshes = parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), { scenes: "all" });
  const placed = placeBodyRobots({ robots: [robot] }, { [AVATAR]: avatar });
  const p = placed.people[0]!;
  const look = skinnedLook({ ...p, definition: avatar }, meshes, (placed.scene as unknown as { bodies: { id: string; at?: number[]; rot?: number[] }[] }).bodies)!;
  assert.ok(look, "the avatar's model is a skinned person");
  const slot = new Map(look.slots.map((s, j) => [s, j]));
  const skin = look.meshes.find((m) => m.name === "skin")!;
  const handL = slot.get("person-hand-l")!, handR = slot.get("person-hand-r")!;
  // Vertices carried by one hand only.
  const only = (j: number) => { const out: number[] = []; for (let v = 0; v < skin.rest.length / 3; v++) if (skin.index[4 * v] === j && skin.weight[4 * v]! > 0.99) out.push(v); return out; };
  const left = only(handL), right = only(handR);
  assert.ok(left.length > 20 && right.length > 20);
  const elbow = rig.armature.bones.find((b) => b.name === "forearm_l")!.head;
  const at = (v: number) => [skin.positions[3 * v]!, skin.positions[3 * v + 1]!, skin.positions[3 * v + 2]!];
  const rest = (v: number) => [skin.rest[3 * v]!, skin.rest[3 * v + 1]!, skin.rest[3 * v + 2]!];

  const pose = { "person/forearm_l": clampPersonPose(rig, "person/forearm_l", { rot: aboutJoint(rig, "person/forearm_l", 1.5) }) };
  const bend = angleAxis(worldTurn(rig, "person/forearm_l", pose["person/forearm_l"].rot!)).angle;
  assert.ok(Math.abs(bend - 1.5) < 1e-4, `the elbow bends 1.5 rad (${bend})`);
  const poseOf = personBodyPoser(rig, skinMatrices(rig.armature, pose));
  poseSkinned(look, (id: string) => (slot.has(id) ? poseOf(id, look.start[slot.get(id)!]!) : null));
  const v = left[0]!;
  assert.ok(dist(at(v), rest(v)) > 50, "the left hand moved");
  assert.ok(Math.abs(dist(at(v), elbow) - dist(rest(v), elbow)) < 0.5, "about the elbow");
  for (const w of right) assert.ok(dist(at(w), rest(w)) < 1e-3, "the right hand did not move");
});
