import { Icons } from "@commandagi/ui";
import { Section } from "./Section";
import { useDocumentStore } from "../store/context";
import { hasArmature } from "@commandagi/3d-core/rig";
import { useTranslations } from "../../messages";

/**
 * The RIG (skeletal animation) Studio section. Create an ARMATURE, add/reparent BONES, auto-bind the
 * selected mesh (linear-blend skinning), enter POSE mode (the viewport gizmo rotates the selected bone
 * about its head), keyframe the pose into the timeline, and toggle RAGDOLL (drive the bones through the
 * live rigid-body engine). Additive: a document with no armature shows only the "New armature" action.
 *
 * Naming: this is the animation ARMATURE — distinct from the SWC `skeleton` reality primitive. Bones deform
 * the SAME mesh vertices the sim-deformable path drives; the viewport skins each frame from the pose here.
 */
export function RigPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.rigPanel");
  const doc = useStore((s) => s.doc);
  const selectedFeature = useStore((s) => s.selectedFeature);
  const selectedArmature = useStore((s) => s.selectedArmature);
  const selectedBone = useStore((s) => s.selectedBone);
  const poseMode = useStore((s) => s.poseMode);
  const ragdollActive = useStore((s) => s.ragdollActive);
  const animPreview = useStore((s) => s.animPreview);

  const addArmature = useStore((s) => s.addArmature);
  const autoRigMesh = useStore((s) => s.autoRigMesh);
  const removeArmature = useStore((s) => s.removeArmature);
  const addBone = useStore((s) => s.addBone);
  const reparentBone = useStore((s) => s.reparentBone);
  const removeBone = useStore((s) => s.removeBone);
  const selectArmature = useStore((s) => s.selectArmature);
  const selectBone = useStore((s) => s.selectBone);
  const setPoseMode = useStore((s) => s.setPoseMode);
  const setRagdoll = useStore((s) => s.setRagdoll);
  const bindSkin = useStore((s) => s.bindSkin);
  const unbindSkin = useStore((s) => s.unbindSkin);
  const keyBonePoses = useStore((s) => s.keyBonePoses);
  const clearBonePose = useStore((s) => s.clearBonePose);

  // A person's rig (../model/personRig) is an armature here too: its bones are its definition's joints, so it is
  // posed and keyed, never edited, bound or deleted.
  const personRigs = useStore((s) => s.personRigs);
  const armatures = [...(doc.armatures ?? []), ...personRigs.map((r) => r.armature)];
  const arm = armatures.find((a) => a.id === selectedArmature) ?? armatures[0];
  const person = !!arm && personRigs.some((r) => r.id === arm.id);
  const skins = doc.skins ?? [];

  // Which feature can be bound: a selected mesh/subdiv/meshBody feature.
  const selFeat = selectedFeature ? doc.features[selectedFeature] : null;
  // `makeHuman` counts as a mesh body here because that is exactly what it rebuilds into — without it the
  // one path that skins a cage and refines afterwards was unreachable from the UI.
  const bindable =
    selFeat &&
    (selFeat.type === "meshBody" || selFeat.type === "subdivBody" || selFeat.type === "makeHuman");
  // One-click auto-rig only works on a triangle-mesh body: it needs the rebuilt mesh vertices (bounds +
  // skin), which only meshBody features expose. subdivBody becomes a B-rep and isn't skinned yet.
  const autoRigable = selFeat?.type === "meshBody" || selFeat?.type === "makeHuman";
  const boundToArm = arm
    ? skins.some((sk) => sk.targetFeature === selectedFeature && sk.armatureId === arm.id)
    : false;

  return (
    <Section id="rig" title={t("title")} defaultOpen={false}>
      <div
        style={{
          paddingLeft: 6,
          paddingRight: 6,
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        {!hasArmature(doc) && !personRigs.length && (
          <p className="text-muted text-[11px]" style={{ margin: "0 0 4px" }}>
            {t("noArmatureHint")}
          </p>
        )}

        {/* ONE-CLICK auto-rig: build a bone chain along the selected mesh and bind it. The consumer default —
            shown whenever a rigable mesh is selected. */}
        {autoRigable && !boundToArm && (
          <button
            type="button"
            className="threed-dyn-primary"
            title={t("autoRigButton.title")}
            onClick={() => {
              if (!selectedFeature) return;
              if (autoRigMesh(selectedFeature)) setPoseMode(true);
            }}
          >
            {t("autoRigButton.label")}
          </button>
        )}
        {!autoRigable && !hasArmature(doc) && !personRigs.length && <div className="hintline">{t("selectMeshHint")}</div>}

        {/* Armature list + create */}
        {armatures.map((a) => (
          <div
            key={a.id}
            data-armature={a.id}
            className="flex items-center gap-2 rounded-md px-2 py-1 text-[12px]"
            style={{
              background: a.id === arm?.id ? "var(--panel-2)" : undefined,
              cursor: "pointer",
            }}
            onClick={() => selectArmature(a.id)}
          >
            {personRigs.some((r) => r.id === a.id) ? <Icons.User className="text-muted h-3.5 w-3.5 shrink-0" /> : <Icons.Layers className="text-muted h-3.5 w-3.5 shrink-0" />}
            <span className="flex-1 truncate">{a.name}</span>
            <span className="text-muted text-[10px]">
              {t("boneCount", { count: a.bones.length })}
            </span>
            {!personRigs.some((r) => r.id === a.id) && <button
              className="text-muted hover:text-bad"
              title={t("deleteArmatureTitle")}
              onClick={(e) => {
                e.stopPropagation();
                removeArmature(a.id);
              }}
            >
              <Icons.Trash className="h-3.5 w-3.5" />
            </button>}
          </div>
        ))}

        <button
          type="button"
          className="hover:bg-panel-2 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition"
          onClick={() => addArmature()}
        >
          <Icons.Plus className="text-muted h-4 w-4 shrink-0" /> {t("newArmatureButton")}
        </button>

        {arm && (
          <>
            {/* Bones */}
            <div className="text-text-soft mt-1 text-[11px] font-medium">
              {t("bonesHeading", { name: arm.name })}
            </div>
            {arm.bones.length === 0 && (
              <p className="text-muted text-[11px]" style={{ margin: 0 }}>
                {t("noBones")}
              </p>
            )}
            {arm.bones.map((b) => (
              <div
                key={b.id}
                data-bone={b.id}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px]"
                style={{
                  background: b.id === selectedBone?.boneId ? "var(--panel-2)" : undefined,
                  cursor: "pointer",
                }}
                onClick={() => selectBone({ armatureId: arm.id, boneId: b.id })}
              >
                <Icons.Crosshair className="text-muted h-3.5 w-3.5 shrink-0" />
                <span className="flex-1 truncate">{b.name}</span>
                {!person && <><select
                  className="bg-panel-2 text-muted rounded px-1 text-[10px]"
                  value={b.parent ?? ""}
                  title={t("parentBoneTitle")}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => reparentBone(arm.id, b.id, e.target.value || undefined)}
                >
                  <option value="">{t("rootOption")}</option>
                  {arm.bones
                    .filter((o) => o.id !== b.id)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                </select>
                <button
                  className="text-muted hover:text-bad"
                  title={t("deleteBoneTitle")}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeBone(arm.id, b.id);
                  }}
                >
                  <Icons.Trash className="h-3 w-3" />
                </button></>}
              </div>
            ))}
            {!person && <><button
              type="button"
              className="hover:bg-panel-2 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition"
              onClick={() => addBone(arm.id)}
            >
              <Icons.Plus className="text-muted h-4 w-4 shrink-0" /> {t("addBoneButton")}
            </button>

            {/* Skin binding */}
            <div className="text-text-soft mt-1 text-[11px] font-medium">{t("skinHeading")}</div>
            {boundToArm ? (
              <button
                type="button"
                className="hover:bg-panel-2 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition"
                onClick={() => selectedFeature && unbindSkin(selectedFeature)}
              >
                <Icons.X className="text-muted h-4 w-4 shrink-0" /> {t("unbindButton")}
              </button>
            ) : (
              <button
                type="button"
                className="hover:bg-panel-2 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition disabled:cursor-not-allowed disabled:opacity-40"
                disabled={!bindable || arm.bones.length === 0}
                title={bindable ? t("bindButton.enabledTitle") : t("bindButton.disabledTitle")}
                onClick={() => bindable && selectedFeature && bindSkin(selectedFeature, arm.id)}
              >
                <Icons.Fork className="text-muted h-4 w-4 shrink-0" /> {t("bindButton.label")}
              </button>
            )}
            <div className="text-muted text-[10px]">
              {t("skinnedCount", { count: skins.filter((s) => s.armatureId === arm.id).length })}
            </div></>}
            {person && <p className="text-muted text-[10px]" style={{ margin: 0 }}>{t("personRigHint")}</p>}

            {/* Pose */}
            <div className="text-text-soft mt-1 text-[11px] font-medium">{t("poseHeading")}</div>
            <button
              type="button"
              className="hover:bg-panel-2 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition"
              style={{ background: poseMode ? "var(--accent-soft, var(--panel-2))" : undefined }}
              onClick={() => {
                setRagdoll(false);
                setPoseMode(!poseMode);
              }}
            >
              <Icons.Move className="text-muted h-4 w-4 shrink-0" />{" "}
              {poseMode ? t("poseToggle.exit") : t("poseToggle.enter")}
            </button>
            <div className="flex gap-1.5">
              <button
                type="button"
                className="hover:bg-panel-2 flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] transition disabled:opacity-40"
                disabled={ragdollActive}
                title={t("keyPoseButton.title", { time: (animPreview ?? 0).toFixed(2) })}
                onClick={() => keyBonePoses(arm.id, animPreview ?? 0)}
              >
                <Icons.Pin className="text-muted h-3.5 w-3.5" /> {t("keyPoseButton.label")}
              </button>
              <button
                type="button"
                className="hover:bg-panel-2 flex flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[12px] transition"
                onClick={() => clearBonePose()}
              >
                <Icons.Undo className="text-muted h-3.5 w-3.5" /> {t("resetPoseButton")}
              </button>
            </div>
            <p className="text-muted text-[10px]" style={{ margin: 0 }}>
              {t("poseHint")}
            </p>

            {/* Ragdoll: a person's bodies are simulated by Play, as its scene's robot */}
            {!person && <><div className="text-text-soft mt-1 text-[11px] font-medium">
              {t("dynamicsHeading")}
            </div>
            <button
              type="button"
              className="hover:bg-panel-2 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12px] transition disabled:opacity-40"
              style={{
                background: ragdollActive ? "var(--accent-soft, var(--panel-2))" : undefined,
              }}
              disabled={arm.bones.length === 0}
              onClick={() => {
                setPoseMode(false);
                setRagdoll(!ragdollActive);
              }}
            >
              <Icons.Play className="text-muted h-4 w-4 shrink-0" />{" "}
              {ragdollActive ? t("ragdollToggle.stop") : t("ragdollToggle.simulate")}
            </button>
            <p className="text-muted text-[10px]" style={{ margin: 0 }}>
              {t("ragdollHint")}
            </p></>}
          </>
        )}
      </div>
    </Section>
  );
}
