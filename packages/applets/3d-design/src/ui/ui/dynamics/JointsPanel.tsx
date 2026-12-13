"use client";

// THE JOINTS A DESIGN MOVES ON — the editor's own door to `dynamics.joints`.
//
// The dynamics graph, the compiler and the engine have taken joints and actuators for a while, and the SDK's
// `<joint>` element is the document's own field (`dynamics.joints`); nothing in the editor wrote one, so a mechanism
// existed only in a file a person edited by hand (docs/next.md § worlds: option C). This section authors them where
// the bodies are: the body that moves, the body it moves relative to, the kind, the axis, the limits and a drive.
//
// Every edit is a `commitDoc`, not a plain `set`: commitDoc is the door that writes the change into the `.3d.tsx`
// (`../model/code-source`), so the joint is in the design's code as the gesture ends and a person who reopens the
// file has it. The joint names its body by the body's id, which is the feature that made it (`base`, `split:2`): the
// id the body keeps when a feature is added before it, and the key its placement is written under.
//
// Every edit also PLACES the bodies the joints move: the one assembly solve (`solveAssembly`, mates and joints) runs
// over the edited document, and the placed bodies go into the same commit, so two picked faces meet in the view and
// in the code at once. An over-constrained chain is refused by its joint, and the joint is written unplaced.

import { useState } from "react";
import { IconButton, Icons } from "@commandagi/ui";
import { solveAssembly, toComponentSpace } from "@commandagi/3d-core/assembly";
import { useDocumentStore } from "../../store/context";
import type { PickHit } from "../../store/document";
import { rimOfHit } from "../rimPick";
import { assemblyBodies, jointWithFace, type JointSide } from "../../model/joint-pick";
import { Section } from "../Section";
import { useTranslations } from "../../../messages";
import { effectiveBodyMeta } from "../../model/body-meta";
import type { DynamicsJoint, JointKind, ThreeDDocument, Vec3 } from "@commandagi/3d-core/types";
import { Vec3Field } from "../Vec3Field";

/** The joint kinds the one scene format and its engine run (a screw's slide is tied to its turn there too). */
const KINDS: readonly JointKind[] = ["revolute", "prismatic", "cylindrical", "screw", "planar", "spherical", "universal", "fixed"];
/** The drives the engine runs: effort or a commanded value, and only on the two single-axis joints. */
const DRIVES = ["none", "position", "velocity", "torque"] as const;
type Drive = (typeof DRIVES)[number];
/** The kinds whose one free axis a `limits` pair bounds (radians when it turns, millimetres when it slides). */
const LIMITED = new Set<JointKind>(["revolute", "prismatic", "cylindrical", "screw", "planar"]);
/** The kinds that turn (their limits and target are radians) — the rest slide or do not move. */
const TURNS = new Set<JointKind>(["revolute", "cylindrical", "screw", "planar", "spherical", "universal"]);
/** The pitch a new screw joint starts with (an M6 thread), so it can be placed before a person sets its own. @unit mm */
const SCREW_PITCH = 1;

const AXES: { name: "x" | "y" | "z"; value: Vec3 }[] = [
  { name: "x", value: [1, 0, 0] },
  { name: "y", value: [0, 1, 0] },
  { name: "z", value: [0, 0, 1] },
];

/** A body a joint may name: what the file calls it, and the name a person reads. */
interface BodyChoice {
  ref: string;
  /** The rebuild's id for the body, which a picked face names. */
  bodyId?: string;
  label: string;
  /** The body's centre in the document's space (mm), where a new joint's anchor starts. */
  centre: Vec3;
}

function axisName(axis: Vec3 | undefined): "x" | "y" | "z" {
  const a = axis ?? [0, 0, 1];
  const i = a.findIndex((v) => Math.abs(v) > 0);
  return AXES[i < 0 ? 2 : i]!.name;
}

export function JointsPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.jointsPanel");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const commitDoc = useStore((s) => s.commitDoc);
  const armPick = useStore((s) => s.armPick);
  const faceRef = useStore((s) => s.faceRef);
  const [picking, setPicking] = useState<{ id: string; side: JointSide } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);

  const dyn = doc.dynamics ?? {};
  const joints = dyn.joints ?? [];
  const meta = effectiveBodyMeta(doc, rebuildResult);
  const occ = rebuildResult?.occ ?? null;

  /** Every body a joint may name. A solid names its id (the feature that made it, stable in the file); a mesh body
   *  names its feature. The anchor starts at the body's centre, which is where a hinge between two parts usually is. */
  const choices: BodyChoice[] = [
    ...(rebuildResult?.bodies ?? []).map((b) => {
      const box = occ ? occ.getBoundingBox(b.shape) : null;
      const centre: Vec3 = box
        ? [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]
        : [0, 0, 0];
      return { ref: b.id, bodyId: b.id, label: meta[b.id]?.name ?? b.id, centre };
    }),
    ...(rebuildResult?.meshBodies ?? []).map((m) => ({
      ref: m.featureId,
      label: doc.features[m.featureId]?.name ?? m.featureId,
      centre: [0, 0, 0] as Vec3,
    })),
  ];
  const labelOf = (ref: string | undefined) =>
    ref === undefined ? t("world") : (choices.find((c) => c.ref === ref)?.label ?? ref);

  /** The document with its bodies where the mates and joints put them; a refused solve leaves it as it is. */
  const placed = (d: ThreeDDocument): ThreeDDocument => {
    const solved = solveAssembly(d, { bodies: assemblyBodies(useStore.getState().rebuildResult) });
    setRefusal(solved.refused?.message ?? null);
    return solved.refused ? d : solved.doc;
  };
  const commit = (next: DynamicsJoint[]) => commitDoc(placed({ ...doc, dynamics: { ...dyn, joints: next } }), "joints");

  const add = () => {
    const [a, b] = choices;
    if (!a) return;
    // The first free id: a removed joint's id is not handed to the next one (two joints would share it in the file).
    const taken = new Set(joints.map((j) => j.id));
    let n = joints.length + 1;
    while (taken.has(`joint-${n}`)) n++;
    const id = `joint-${n}`;
    const joint: DynamicsJoint = {
      id,
      kind: "revolute",
      a: a.ref,
      ...(b ? { b: b.ref } : {}),
      anchor: a.centre,
      axis: [0, 0, 1],
    };
    commit([...joints, joint]);
  };

  const update = (id: string, patch: Partial<DynamicsJoint>) =>
    commit(joints.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  /** Write a joint whole: the way a property is REMOVED (`b`, an actuator, limits), which a merge cannot do because a
   *  missing key never reaches the file. */
  const replace = (id: string, next: DynamicsJoint) => commit(joints.map((j) => (j.id === id ? next : j)));

  /** Arm a face pick in the view for one side of a joint. The face fills that side's body and reference, and the
   *  anchor and axis (a hole's centre and axis when the face has one hole). The write is a `commitDoc`. */
  const pickFace = (id: string, side: JointSide) => {
    setProblem(null);
    setPicking({ id, side });
    armPick({
      kind: "face",
      take: (hit: PickHit) => {
        if (!("face" in hit)) return false;
        const state = useStore.getState();
        const choice = choices.find((c) => c.bodyId === hit.face.bodyId);
        const ref = faceRef(hit.face);
        if (!state.rebuildResult || !choice || !ref) {
          setProblem(t("pickNoBody"));
          return false;
        }
        const rim = rimOfHit(state.rebuildResult, hit);
        const hole = rim && rim !== "several" ? rim : null;
        const d = state.doc;
        const current = (d.dynamics?.joints ?? []).find((j) => j.id === id);
        if (!current) return true;
        const point: Vec3 = hole ? hole.center : ref.signature.point;
        const normal: Vec3 = hole ? hole.normal : (ref.signature.normal ?? [0, 0, 1]);
        // The view shows the body where it is placed; the joint records the face where the body draws it.
        const own = toComponentSpace(d, hit.face.bodyId, point, normal);
        const next = jointWithFace(current, side, {
          body: choice.ref,
          point,
          normal,
          own: { point: own.point, normal: own.direction },
          label: t("faceLabel", { body: choice.label }),
        });
        state.commitDoc(
          placed({ ...d, dynamics: { ...d.dynamics, joints: (d.dynamics?.joints ?? []).map((j) => (j.id === id ? next : j)) } }),
          "joints",
        );
        return true;
      },
      end: () => setPicking((p) => (p?.id === id && p.side === side ? null : p)),
    });
  };

  const remove = (id: string) => commit(joints.filter((j) => j.id !== id));

  const driveOf = (joint: DynamicsJoint): Drive =>
    joint.actuator?.mode === "velocity" || joint.actuator?.mode === "torque" ? joint.actuator.mode : joint.actuator ? "position" : "none";

  /** The drive a person picked, written as the actuator the compiler reads. `undefined` removes the actuator, so a
   *  joint with no drive leaves that property out of the file too. */
  const setDrive = (joint: DynamicsJoint, mode: Drive) => {
    const { actuator: _drop, ...rest } = joint;
    if (mode === "none") return replace(joint.id, rest);
    const target = joint.actuator?.target ?? (TURNS.has(joint.kind) ? 0.4 : 10);
    const gain = joint.actuator?.gain;
    return update(joint.id, { actuator: { mode, target, ...(gain !== undefined ? { gain } : {}) } });
  };

  return (
    <Section
      id="dynamics-joints"
      title={t("title")}
      defaultOpen={false}
      actions={
        <button onClick={add} disabled={!choices.length} title={t("addTitle")}>
          {t("add")}
        </button>
      }
    >
      {refusal && (
        <div className="hintline" role="alert">
          {t("refused", { reason: refusal })}
        </div>
      )}
      {choices.length === 0 ? (
        <div className="hintline">{t("noBodies")}</div>
      ) : joints.length === 0 ? (
        <div className="hintline">{t("emptyHint")}</div>
      ) : (
        <div className="scroll">
          {joints.map((joint, i) => {
            const drive = driveOf(joint);
            const moving = choices.some((c) => c.ref === joint.a);
            return (
              <div key={joint.id} className="threed-dyn-sub">
                <div className="threed-dyn-subhead">
                  <span>{t("joint", { index: i + 1 })}</span>
                  <span className="actions">
                    <button title={t("removeTitle")} onClick={() => remove(joint.id)}>
                      ✕
                    </button>
                  </span>
                </div>
                {!moving && <div className="hintline">{t("missingBody", { body: joint.a })}</div>}
                <label className="threed-dyn-row" title={t("kindTitle")}>
                  <span>{t("kind")}</span>
                  <select
                    aria-label={t("kind")}
                    value={joint.kind}
                    onChange={(e) => {
                      const kind = e.target.value as JointKind;
                      update(joint.id, { kind, ...(kind === "screw" && !joint.pitch ? { pitch: SCREW_PITCH } : {}) });
                    }}
                  >
                    {KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t(`kinds.${k}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="threed-dyn-row" title={t("movesTitle")}>
                  <span>{t("moves")}</span>
                  <select
                    aria-label={t("moves")}
                    value={joint.a}
                    onChange={(e) => {
                      const next: DynamicsJoint = { ...joint, a: e.target.value };
                      // The pick that names the body it already moves relative to SWAPS the two sides: the same pair of
                      // bodies, turned round. Without it the joint would be left bound to the world.
                      if (next.b === next.a) next.b = joint.a;
                      // A joint never names one body on both sides (a joint to the world is a joint with no `b`).
                      if (next.b === next.a) delete next.b;
                      // The anchor follows the body that now moves when the person has left it at the old one's centre:
                      // a hinge about another body's centre has a long arm, and a light body on it stalls against the
                      // floor long before the drive's target.
                      const was = choices.find((c) => c.ref === joint.a), now = choices.find((c) => c.ref === next.a);
                      if (was && now && samePoint(joint.anchor, was.centre)) next.anchor = now.centre;
                      replace(joint.id, next);
                    }}
                  >
                    {!moving && <option value={joint.a}>{joint.a}</option>}
                    {choices.map((c) => (
                      <option key={c.ref} value={c.ref}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="threed-dyn-row" title={t("relativeToTitle")}>
                  <span>{t("relativeTo")}</span>
                  <select
                    aria-label={t("relativeTo")}
                    value={joint.b ?? ""}
                    onChange={(e) => {
                      const { b: _drop, ...rest } = joint;
                      replace(joint.id, e.target.value ? { ...rest, b: e.target.value } : rest);
                    }}
                  >
                    <option value="">{t("world")}</option>
                    {choices.filter((c) => c.ref !== joint.a).map((c) => (
                      <option key={c.ref} value={c.ref}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="threed-dyn-row" title={t("pickTitle")}>
                  <span>{t("faces")}</span>
                  <span className="actions">
                    {(["a", "b"] as const).map((side) => (
                      <IconButton
                        key={side}
                        size="xs"
                        aria-label={t(side === "a" ? "pickMoving" : "pickOther")}
                        title={t(side === "a" ? "pickMoving" : "pickOther")}
                        aria-pressed={picking?.id === joint.id && picking.side === side}
                        onClick={() => pickFace(joint.id, side)}
                      >
                        <Icons.Crosshair className="h-4 w-4" />
                      </IconButton>
                    ))}
                  </span>
                </div>
                {(joint.refA || joint.refB) && (
                  <div className="pl-hint">
                    {t("facesHint", { a: joint.refA?.label ?? t("noFace"), b: joint.refB?.label ?? t("noFace") })}
                  </div>
                )}
                {picking?.id === joint.id && (
                  <div className="hintline">{problem ?? t(picking.side === "a" ? "pickingMoving" : "pickingOther")}</div>
                )}
                <label className="threed-dyn-row" title={t("axisTitle")}>
                  <span>{t("axis")}</span>
                  <select
                    aria-label={t("axis")}
                    value={axisName(joint.axis)}
                    onChange={(e) => update(joint.id, { axis: AXES.find((a) => a.name === e.target.value)!.value })}
                  >
                    {AXES.map((a) => (
                      <option key={a.name} value={a.name}>
                        {a.name.toUpperCase()}
                      </option>
                    ))}
                  </select>
                </label>
                <Vec3Field
                  className="threed-dyn-row"
                  title={t("anchorTitle")}
                  label={t("anchor")}
                  step={1}
                  value={[0, 1, 2].map((d) => Math.round((joint.anchor[d] ?? 0) * 100) / 100) as unknown as Vec3}
                  axisLabel={(axis) => t("anchorAria", { axis: axis.toUpperCase() })}
                  onChange={(d, value) => {
                    const anchor: Vec3 = [...joint.anchor] as Vec3;
                    anchor[d] = Number(value) || 0;
                    update(joint.id, { anchor });
                  }}
                />
                {LIMITED.has(joint.kind) && (
                  <label className="threed-dyn-row" title={t("limitsTitle")}>
                    <span>{t("limits")}</span>
                    <span className="threed-dyn-num">
                      <input
                        type="number"
                        step={1}
                        aria-label={t("limitAria", { end: t("from") })}
                        value={joint.limits?.[0] ?? ""}
                        placeholder={t("from")}
                        onChange={(e) => {
                          const lo = e.target.value === "" ? undefined : Number(e.target.value);
                          update(joint.id, { limits: limitsWith(lo, joint.limits?.[1]) });
                        }}
                      />
                      <input
                        type="number"
                        step={1}
                        aria-label={t("limitAria", { end: t("to") })}
                        value={joint.limits?.[1] ?? ""}
                        placeholder={t("to")}
                        onChange={(e) => {
                          const hi = e.target.value === "" ? undefined : Number(e.target.value);
                          update(joint.id, { limits: limitsWith(joint.limits?.[0], hi) });
                        }}
                      />
                    </span>
                  </label>
                )}
                {joint.kind === "screw" && (
                  <label className="threed-dyn-row" title={t("pitchTitle")}>
                    <span>{t("pitch")}</span>
                    <span className="threed-dyn-num">
                      <input
                        type="number"
                        step={0.25}
                        min={0}
                        aria-label={t("pitch")}
                        value={joint.pitch ?? ""}
                        onChange={(e) => {
                          const pitch = Number(e.target.value);
                          const { pitch: _drop, ...rest } = joint;
                          replace(joint.id, pitch > 0 ? { ...rest, pitch } : rest);
                        }}
                      />
                    </span>
                  </label>
                )}
                {joint.kind !== "fixed" && (
                  <label className="threed-dyn-row" title={t("homeTitle")}>
                    <span>{t("home")}</span>
                    <span className="threed-dyn-num">
                      <input
                        type="number"
                        step={joint.kind === "prismatic" ? 1 : 0.05}
                        aria-label={t("home")}
                        value={joint.home ?? 0}
                        onChange={(e) => replace(joint.id, withNumber(joint, "home", e.target.value))}
                      />
                      {joint.kind === "cylindrical" && (
                        <input
                          type="number"
                          step={1}
                          aria-label={t("homeTravel")}
                          title={t("homeTravelTitle")}
                          value={joint.homeTravel ?? 0}
                          onChange={(e) => replace(joint.id, withNumber(joint, "homeTravel", e.target.value))}
                        />
                      )}
                    </span>
                  </label>
                )}
                <label className="threed-dyn-row" title={t("driveTitle")}>
                  <span>{t("drive")}</span>
                  <select
                    aria-label={t("drive")}
                    value={drive}
                    onChange={(e) => setDrive(joint, e.target.value as Drive)}
                  >
                    {DRIVES.map((d) => (
                      <option key={d} value={d}>
                        {t(`drives.${d}`)}
                      </option>
                    ))}
                  </select>
                </label>
                {joint.actuator && (
                  <label className="threed-dyn-row" title={t("targetTitle")}>
                    <span>{t("target")}</span>
                    <span className="threed-dyn-num">
                      <input
                        type="number"
                        step={0.05}
                        aria-label={t("target")}
                        value={joint.actuator.target ?? 0}
                        onChange={(e) =>
                          update(joint.id, { actuator: { ...joint.actuator!, target: Number(e.target.value) || 0 } })
                        }
                      />
                      <input
                        type="number"
                        step={1}
                        aria-label={t("gain")}
                        title={t("gainTitle")}
                        value={joint.actuator.gain ?? 50}
                        onChange={(e) =>
                          update(joint.id, { actuator: { ...joint.actuator!, gain: Number(e.target.value) || 50 } })
                        }
                      />
                    </span>
                  </label>
                )}
                <div className="pl-hint">{t("movingHint", { a: labelOf(joint.a), b: labelOf(joint.b) })}</div>
              </div>
            );
          })}
        </div>
      )}
    </Section>
  );
}

/** A limits pair from either end, or none when both ends are unset (an unset limit is no limit). */
function limitsWith(lo: number | undefined, hi: number | undefined): [number, number] | undefined {
  return lo === undefined || hi === undefined ? undefined : [lo, hi];
}

/** The joint with one of its home values set from a field; an empty or zero field leaves it out of the file. */
function withNumber(joint: DynamicsJoint, key: "home" | "homeTravel", text: string): DynamicsJoint {
  const { [key]: _drop, ...rest } = joint;
  const value = Number(text);
  return text === "" || !Number.isFinite(value) || value === 0 ? rest : { ...rest, [key]: value };
}

/** Whether a joint's anchor is still where a body's centre put it (to a hundredth of a millimetre). */
function samePoint(a: Vec3, b: Vec3): boolean {
  return a.every((v, i) => Math.abs(v - (b[i] ?? 0)) < 0.01);
}
