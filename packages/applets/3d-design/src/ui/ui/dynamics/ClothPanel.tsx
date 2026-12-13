import { useSyncExternalStore } from "react";
import { useDocumentStore } from "../../store/context";
import { Section } from "../Section";
import { useTranslations } from "../../../messages";
import { effectiveBodyMeta } from "../../model/body-meta";
import { hasFabric } from "@commandagi/3d-core/fabric";
import { clothReadout } from "@commandagi/app-3d-design/sim/engine-world";
import { useClothMaterials } from "../useSearchPathMaterials";

/**
 * A cloth's fabric and its collision group (docs/formats.md § simulations, cloth): each mesh body bound to the cloth
 * solver names the materials row its fabric is read from (absent: its own engineering grade) and the bodies it
 * collides with (none ticked: the rigid bodies near it). While the world runs, the forces it reads: the highest
 * contact pressure (the colour on the cloth), and per body the normal force it presses with and the net force.
 */
export function ClothPanel() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.dynamicsPanel");
  const doc = useStore((s) => s.doc);
  const rebuildResult = useStore((s) => s.rebuildResult);
  const setBodyDynamics = useStore((s) => s.setBodyDynamics);
  const rows = useClothMaterials(doc.id);
  const readout = useSyncExternalStore(clothReadout.subscribe, clothReadout.get, clothReadout.get);
  const bindings = (doc.dynamics?.bindings ?? []).filter((b) => b.solver === "cloth");
  if (!bindings.length) return null;
  const fabrics = rows.filter((r) => hasFabric(r as never));
  const meta = effectiveBodyMeta(doc, rebuildResult);
  // What a cloth can collide with: the solids, and the mesh bodies no cloth binding governs.
  const clothFeatures = new Set(bindings.map((b) => b.feature));
  const solids = [
    ...(rebuildResult?.bodies ?? []).map((b) => ({ id: b.id })),
    ...(rebuildResult?.meshBodies ?? []).filter((m) => !clothFeatures.has(m.featureId)).map((m) => ({ id: m.featureId })),
  ];
  // A mesh body is named by its feature (its body id is the feature's, prefixed).
  const featureOf = new Map((rebuildResult?.meshBodies ?? []).map((m) => [m.id, m.featureId]));
  const nameOf = (id: string) => meta[id]?.name ?? doc.features[featureOf.get(id) ?? id]?.name ?? id;
  return (
    <Section id="dynamics-cloth" title={t("cloth.section")} defaultOpen={true}>
      {bindings.map((b) => {
        const group = new Set(b.collide ?? []);
        return (
          <div key={b.feature} className="threed-dyn-cloth" data-cloth={b.feature}>
            <div className="threed-dyn-simhead">{nameOf(b.feature)}</div>
            <label className="threed-dyn-row" title={t("cloth.fabricTitle")}>
              <span>{t("cloth.fabric")}</span>
              <select
                aria-label={t("cloth.fabric")}
                value={b.material ?? ""}
                onChange={(e) => setBodyDynamics(b.feature, { material: e.target.value || undefined })}
              >
                <option value="">{t("cloth.fabricOwnGrade")}</option>
                {fabrics.map((r) => (
                  <option key={`${r.table}:${r.id}`} value={r.id} title={r.name}>
                    {r.id}
                  </option>
                ))}
              </select>
            </label>
            <div className="hintline">{group.size ? t("cloth.collidesNamed", { count: group.size }) : t("cloth.collidesNear")}</div>
            <div className="scroll" role="group" aria-label={t("cloth.collidesWith")}>
              {solids.map((s) => (
                <label key={s.id} className="threed-dyn-row">
                  <span>{nameOf(s.id)}</span>
                  <input
                    type="checkbox"
                    checked={group.has(s.id)}
                    aria-label={t("cloth.collideWith", { name: nameOf(s.id) })}
                    onChange={(e) => {
                      const next = new Set(group);
                      if (e.target.checked) next.add(s.id);
                      else next.delete(s.id);
                      setBodyDynamics(b.feature, { collide: next.size ? [...next] : undefined });
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
        );
      })}
      {readout && (
        <div className="threed-dyn-cloth-forces" data-cloth-max-pa={readout.maxPa.toFixed(1)}>
          <div className="threed-dyn-simhead">{t("cloth.pressure", { max: readout.maxPa.toFixed(0) })}</div>
          <div className="threed-dyn-pressure-ramp" aria-hidden="true" />
          {readout.cloth.map((c) => (
            <div key={`${c.featureId}:${c.bodyId}`} className="hintline" data-cloth-on={c.bodyId} data-press-n={c.press.toFixed(3)}>
              {t("cloth.onBody", {
                name: nameOf(c.bodyId),
                press: c.press.toPrecision(3),
                net: Math.hypot(...c.force).toPrecision(3),
                fz: c.force[2].toPrecision(3),
                area: (c.areaMm2 / 100).toFixed(1),
              })}
            </div>
          ))}
          {readout.limited && <div className="hintline">{t("cloth.limited")}</div>}
        </div>
      )}
    </Section>
  );
}
