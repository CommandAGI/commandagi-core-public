import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isPhysicsOn,
  physicsOnPatch,
  physicsOffPatch,
  defaultActivation,
  activationOf,
  familyActiveInPhase,
  activeSolvers,
  hasAlwaysOn,
  boundsOfPositions,
  longestAxis,
  boneChainFromBounds,
  defaultSource,
  SOURCE_KIND_DEFAULTS,
  runtimePhase,
  shouldRunLiveDynamics,
  partsPending,
  partsMissing,
  dynamicsNames,
} from "./dynamicsHelpers";

test("defaultActivation: assembly always-on, everything else during-simulation", () => {
  assert.equal(defaultActivation("constraint"), "always");
  assert.equal(defaultActivation("rigid"), "simulation");
  assert.equal(defaultActivation("fluid"), "simulation");
});

test("activationOf: authored level wins, else the type default", () => {
  assert.equal(activationOf(undefined, "rigid"), "simulation");
  assert.equal(activationOf({}, "constraint"), "always");
  assert.equal(activationOf({ activation: { rigid: "always" } }, "rigid"), "always");
  assert.equal(activationOf({ activation: { constraint: "off" } }, "constraint"), "off");
});

test("familyActiveInPhase: the monotonic off<anim<sim<always ladder", () => {
  // edit-time only runs "always"
  assert.equal(familyActiveInPhase("always", "edit"), true);
  assert.equal(familyActiveInPhase("simulation", "edit"), false);
  assert.equal(familyActiveInPhase("animation", "edit"), false);
  assert.equal(familyActiveInPhase("off", "edit"), false);
  // animation runs animation/simulation/always
  assert.equal(familyActiveInPhase("animation", "animation"), true);
  assert.equal(familyActiveInPhase("simulation", "animation"), true);
  assert.equal(familyActiveInPhase("always", "animation"), true);
  assert.equal(familyActiveInPhase("off", "animation"), false);
  // simulation runs simulation/always (not animation-only)
  assert.equal(familyActiveInPhase("simulation", "simulation"), true);
  assert.equal(familyActiveInPhase("always", "simulation"), true);
  assert.equal(familyActiveInPhase("animation", "simulation"), false);
  assert.equal(familyActiveInPhase("off", "simulation"), false);
});

test("activeSolvers: defaults — only assembly at edit-time; all-but-off on Play", () => {
  // edit-time: only constraint (its default is "always")
  assert.deepEqual(activeSolvers({}, "edit"), ["constraint"]);
  // simulation: constraint (always) + everything at the "simulation" default
  const onPlay = activeSolvers({}, "simulation");
  assert.ok(onPlay.includes("constraint"));
  assert.ok(onPlay.includes("rigid"));
  assert.ok(onPlay.includes("fluid"));
  // turning rigid off removes it from Play; a soft set to "animation" appears at edit? no — only at anim/sim
  const dyn = { activation: { rigid: "off" as const, soft: "always" as const } };
  assert.ok(!activeSolvers(dyn, "simulation").includes("rigid"));
  assert.ok(activeSolvers(dyn, "edit").includes("soft"));
});

test("a document that names a family outside the vocabulary is refused, wherever it names it", () => {
  assert.throws(() => activeSolvers({ activation: { field: "off" } as never }, "simulation"), /activation\.field/);
  assert.throws(
    () => activeSolvers({ bindings: [{ feature: "d", solver: "warp-drive" } as never] }, "simulation"),
    /feature "d"/,
  );
  assert.deepEqual(activeSolvers({ activation: { thermal: "off" } }, "edit"), ["constraint"]);
});

test("hasAlwaysOn: true by default (assembly), false when assembly is dropped and nothing else is always", () => {
  assert.equal(hasAlwaysOn({}), true); // constraint defaults to always
  assert.equal(hasAlwaysOn({ activation: { constraint: "simulation" } }), false);
  assert.equal(hasAlwaysOn({ activation: { constraint: "simulation", rigid: "always" } }), true);
});

test("isPhysicsOn: rigid is live at edit-time (activation 'always')", () => {
  assert.equal(isPhysicsOn(undefined), false);
  assert.equal(isPhysicsOn({}), false); // rigid defaults to "simulation"
  assert.equal(isPhysicsOn({ activation: { rigid: "simulation" } }), false);
  assert.equal(isPhysicsOn({ activation: { rigid: "always" } }), true);
});

test("physicsOnPatch: rigid→always + ground, preserving other families' levels", () => {
  const p = physicsOnPatch({ activation: { fluid: "always" } });
  assert.equal(p.activation?.rigid, "always");
  assert.equal(p.activation?.fluid, "always"); // preserved
  assert.equal(p.ground?.enabled, true);
  assert.equal(isPhysicsOn({ ...p }), true); // round-trips to "on"
});

test("physicsOffPatch: drops rigid back to during-simulation, leaves others", () => {
  const p = physicsOffPatch({ activation: { rigid: "always", fluid: "always" } });
  assert.equal(p.activation?.rigid, "simulation");
  assert.equal(p.activation?.fluid, "always");
  assert.equal(isPhysicsOn({ ...p }), false);
});

test("boundsOfPositions: computes AABB; null on empty", () => {
  assert.equal(boundsOfPositions(null), null);
  assert.equal(boundsOfPositions([1, 2]), null);
  const b = boundsOfPositions([0, 0, 0, 10, 4, 2, -3, 8, 1]);
  assert.deepEqual(b?.min, [-3, 0, 0]);
  assert.deepEqual(b?.max, [10, 8, 2]);
});

test("longestAxis: picks the widest span", () => {
  assert.equal(longestAxis([0, 0, 0], [10, 2, 3]), 0);
  assert.equal(longestAxis([0, 0, 0], [2, 10, 3]), 1);
  assert.equal(longestAxis([0, 0, 0], [2, 3, 10]), 2);
});

test("boneChainFromBounds: N chained bones span the longest axis, centered on others", () => {
  const bones = boneChainFromBounds([0, 0, 0], [30, 4, 6], 3);
  assert.equal(bones.length, 3);
  // longest axis is x (0..30); each bone abuts the next
  assert.deepEqual(bones[0]!.head, [0, 2, 3]);
  assert.deepEqual(bones[0]!.tail, [10, 2, 3]);
  assert.deepEqual(bones[1]!.head, [10, 2, 3]);
  assert.deepEqual(bones[2]!.tail, [30, 2, 3]);
  // non-dominant axes are centered (y=2, z=3)
  for (const b of bones) {
    assert.equal(b.head[1], 2);
    assert.equal(b.tail[1], 2);
    assert.equal(b.head[2], 3);
    assert.equal(b.tail[2], 3);
  }
});

test("boneChainFromBounds: degenerate mesh still yields a unit chain", () => {
  const bones = boneChainFromBounds([5, 5, 5], [5, 5, 5], 2);
  assert.equal(bones.length, 2);
  // span 0 → effSpan 1 along axis x; head/tail differ so posing has something to grab
  assert.notDeepEqual(bones[0]!.head, bones[0]!.tail);
});

test("boneChainFromBounds: segments clamped to >=1", () => {
  assert.equal(boneChainFromBounds([0, 0, 0], [10, 1, 1], 0).length, 1);
});

test("defaultSource: stamps kind defaults", () => {
  const s = defaultSource("fluid", "src-1", [1, 2, 3]);
  assert.equal(s.kind, "fluid");
  assert.equal(s.id, "src-1");
  assert.equal(s.rate, 100);
  assert.equal(s.radius, 5);
  assert.deepEqual(s.at, [1, 2, 3]);
  assert.equal(s.enabled, true);
});

test("SOURCE_KIND_DEFAULTS: one entry per emitter kind", () => {
  // This guard is the reason a new emitter kind cannot reach the document without a way to author it —
  // it caught `light` on the way in. The list is deliberately hand-written rather than derived from the
  // union: derived, it would assert nothing.
  const kinds = SOURCE_KIND_DEFAULTS.map((k) => k.kind);
  assert.deepEqual([...new Set(kinds)].sort(), [
    "em",
    "fluid",
    "heat",
    "light",
    "reactant",
    "wind",
  ]);
});

test("SOURCE_KIND_DEFAULTS: a light carries the scalar params its spectrum is authored from", () => {
  // A light with no params would still build (the kernel defaults to a 550 nm line), which is exactly
  // why this is asserted: an emitter whose spectrum arrives by default is one nobody chose.
  const lightDefault = SOURCE_KIND_DEFAULTS.find((k) => k.kind === "light");
  assert.ok(lightDefault, "there must be a light preset");
  assert.equal(lightDefault.params?.spectrumKind, "line");
  assert.equal(typeof lightDefault.params?.nm, "number");
  assert.equal(typeof lightDefault.params?.powerW, "number");
  // Point, because it is the only profile that needs no beam axis — a defaulted direction would be a
  // made-up fact about where the author meant to aim.
  assert.equal(lightDefault.params?.profile, "point");
});

test("runtimePhase: simulation wins, then animation playback, then edit", () => {
  assert.equal(runtimePhase(false, false), "edit");
  assert.equal(runtimePhase(false, true), "animation");
  assert.equal(runtimePhase(true, false), "simulation");
  assert.equal(runtimePhase(true, true), "simulation");
});

test("timeline playback wakes animation-only dynamics and stopping it sleeps them", () => {
  const dyn = {
    activation: {
      constraint: "off" as const,
      rigid: "animation" as const,
      fluid: "off" as const,
      particles: "off" as const,
      cloth: "off" as const,
      soft: "off" as const,
      thermal: "off" as const,
      "scalar-transport": "off" as const,
      electroquasistatic: "off" as const,
      em: "off" as const,
      molecular: "off" as const,
    },
  };
  assert.equal(
    shouldRunLiveDynamics(dyn, { hasGeometry: true, hasMates: false, animPlaying: false }),
    false,
  );
  assert.equal(
    shouldRunLiveDynamics(dyn, { hasGeometry: true, hasMates: false, animPlaying: true }),
    true,
  );
  assert.equal(runtimePhase(false, true), "animation");
  assert.ok(activeSolvers(dyn, runtimePhase(false, true)).includes("rigid"));
});

test("live dynamics requires geometry and ignores the default constraint family without mates", () => {
  assert.equal(
    shouldRunLiveDynamics({}, { hasGeometry: true, hasMates: false, animPlaying: false }),
    false,
  );
  assert.equal(
    shouldRunLiveDynamics({}, { hasGeometry: true, hasMates: true, animPlaying: false }),
    true,
  );
  assert.equal(
    shouldRunLiveDynamics(
      { activation: { rigid: "always" } },
      { hasGeometry: false, hasMates: false, animPlaying: false },
    ),
    false,
  );
});

test("an always-live cloth waits for the placed files it rests on: no live loop while one is still loading", () => {
  const dyn = { activation: { cloth: "always" as const } };
  const components = [{ id: "shell", fileName: "../out/step/EXO-140.step" }, { id: "beanie", fileName: "models/beanie.glb" }];
  const loaded = new Set(["beanie"]);
  const pending = partsPending(components, (c: { id: string }) => loaded.has(c.id), {});
  assert.equal(pending, true, "the shell's STEP has not arrived");
  assert.equal(shouldRunLiveDynamics(dyn, { hasGeometry: true, hasMates: false, animPlaying: false, partsPending: pending }), false);
  loaded.add("shell");
  assert.equal(partsPending(components, (c: { id: string }) => loaded.has(c.id), {}), false);
  // A file that could not be read is no longer on its way, but the world does not start without it: its bodies would
  // be missing from the run (the 2010s office's stools: four sitters sat on nothing and fell, 2026-11-21).
  const gone = [...components, { id: "gone", fileName: "x.step" }], issues = { gone: { severity: "error" } };
  assert.equal(partsPending(gone, (c: { id: string }) => loaded.has(c.id), issues), false);
  assert.deepEqual(partsMissing(gone, (c: { id: string }) => loaded.has(c.id), issues), ["gone"]);
  assert.equal(shouldRunLiveDynamics(dyn, { hasGeometry: true, hasMates: false, animPlaying: false, partsPending: false, partsMissing: ["gone"] }), false);
  // A warning (a texture left out) is no missing body.
  assert.deepEqual(partsMissing(gone, (c: { id: string }) => loaded.has(c.id) || c.id === "gone", { gone: { severity: "warning" } }), []);
  assert.equal(shouldRunLiveDynamics(dyn, { hasGeometry: true, hasMates: false, animPlaying: false, partsPending: false }), true);
  // Bunker's top sheet meets the bed and the mannequin (placed by path): it waits for those, not for the container.
  const care = [{ id: "container", path: "parts/container.3d.tsx" }, { id: "bed", path: "assets/bed.glb" }, { id: "mannequin", path: "assets/mannequin.glb" }];
  const named = dynamicsNames({ bindings: [{ feature: "top_sheet", solver: "cloth", collide: ["bed", "mannequin"] }] } as never);
  assert.equal(partsPending(care, (c: { id: string }) => c.id === "bed", {}, named), true, "the mannequin is still on its way");
  assert.equal(partsPending(care, (c: { id: string }) => c.id !== "container", {}, named), false, "the container is not waited for");
  assert.equal(partsPending(care, (c: { id: string }) => c.id !== "container", {}), true, "named nothing: every placement, by path too");
});
