// @ts-nocheck — verbatim cad-x UI; predates our stricter tsconfig (noUncheckedIndexedAccess). Chrome is restyled via editor.css; component logic preserved as-is per port rules.
import { useEffect, useState } from "react";
import * as THREE from "three";
import { useDocumentStore } from "../store/context";
import type { ShapeHandle, OccApi } from "../kernel/occ/api";
import type { BodyTransform } from "@commandagi/3d-core/materials";
import { useTranslations } from "../../messages";
import { placedBody, placedMoveOf } from "../model/placed-move";

/**
 * Numeric placement editor for the selected body — the keyboard counterpart to
 * the transform gizmo. Edits the same per-body transform (position / rotation /
 * uniform scale) that the gizmo produces, so the two stay in sync.
 *
 * A body of a placed file has no transform of its own: its numbers are its placement's `moves` entry, in its file's
 * frame (model/placed-move.ts), as the code states them. What is typed is that entry, so a turn shows as a turn and an
 * edit is never a second move on top of the first.
 */
export function PlacementEditor() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.placementEditor");
  const selectedBody = useStore((s) => s.selectedBody);
  const mode = useStore((s) => s.mode);
  const result = useStore((s) => s.rebuildResult);
  const doc = useStore((s) => s.doc);
  const setBodyTransform = useStore((s) => s.setBodyTransform);
  const setPlacedMove = useStore((s) => s.setPlacedMove);

  const body = selectedBody ? result?.bodies.find((b) => b.id === selectedBody) : null;
  const placed = selectedBody ? placedBody(doc, selectedBody) : undefined;
  const move = placed ? placedMoveOf(placed) : undefined;
  const xform = selectedBody && !placed ? doc.bodyMeta?.[selectedBody]?.transform : undefined;

  const pivot: [number, number, number] =
    xform?.pivot ?? (result && body ? boundsCenter(result.occ, body.shape) : [0, 0, 0]);
  const pos = move ? move.position : (xform?.position ?? pivot);
  const quat = move ? move.quaternion : xform?.quaternion;
  const eul = quatToEulerDeg(quat ?? [0, 0, 0, 1]);
  const scale = move ? move.scale || 1 : (xform?.scale ?? 1);

  const [p, setP] = useState<[number, number, number]>(pos);
  const [r, setR] = useState<[number, number, number]>(eul);
  const [sc, setSc] = useState(scale);

  // Resync the fields when the selection or the (gizmo-driven) transform or move changes.
  useEffect(() => {
    setP(pos);
    setR(eul);
    setSc(scale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedBody, pos.join(), quat?.join(), scale]);

  if (!selectedBody || !body || mode !== "model") return null;

  const apply = (np: [number, number, number], nr: [number, number, number], ns: number) => {
    if (placed) {
      setPlacedMove(selectedBody, { position: np, quaternion: eulerDegToQuat(nr), scale: ns });
      return;
    }
    const next: BodyTransform = { position: np, quaternion: eulerDegToQuat(nr), scale: ns, pivot };
    setBodyTransform(selectedBody, next);
  };
  const file = placed ? (placed.placement.path ?? placed.placement.fileName ?? placed.placement.name) : null;

  const num = (v: string, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };

  return (
    <div className="placement-panel cagi-stage-safe-right">
      <div className="placement-title" data-placed-move={placed ? `${placed.placement.id}/${placed.body}` : undefined}>
        {placed ? t("placedTitle", { file }) : t("title")}
      </div>
      <Triple
        label={t("posLabel")}
        values={p}
        onChange={(i, v) => {
          const np = [...p] as [number, number, number];
          np[i] = num(v, p[i]);
          setP(np);
          apply(np, r, sc);
        }}
      />
      <Triple
        label={t("rotLabel")}
        values={r}
        onChange={(i, v) => {
          const nr = [...r] as [number, number, number];
          nr[i] = num(v, r[i]);
          setR(nr);
          apply(p, nr, sc);
        }}
      />
      <div className="placement-row">
        <span className="placement-lbl">{t("scaleLabel")}</span>
        <input
          type="number"
          step={0.1}
          min={0.01}
          value={sc}
          onChange={(e) => {
            const ns = Math.max(0.01, num(e.target.value, sc));
            setSc(ns);
            apply(p, r, ns);
          }}
        />
        <button
          title={t("resetTitle")}
          onClick={() => {
            if (placed) {
              setPlacedMove(selectedBody, null);
              return;
            }
            setP(pivot);
            setR([0, 0, 0]);
            setSc(1);
            apply(pivot, [0, 0, 0], 1);
          }}
        >
          {t("resetButton")}
        </button>
      </div>
    </div>
  );
}

function Triple({
  label,
  values,
  onChange,
}: {
  label: string;
  values: [number, number, number];
  onChange: (i: number, v: string) => void;
}) {
  return (
    <div className="placement-row">
      <span className="placement-lbl">{label}</span>
      {[0, 1, 2].map((i) => (
        <input
          key={i}
          type="number"
          step={1}
          value={round(values[i])}
          onChange={(e) => onChange(i, e.target.value)}
        />
      ))}
    </div>
  );
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function boundsCenter(occ: OccApi, shape: ShapeHandle): [number, number, number] {
  try {
    const b = occ.getBounds(shape);
    return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
  } catch {
    return [0, 0, 0];
  }
}

function quatToEulerDeg(q: [number, number, number, number]): [number, number, number] {
  const e = new THREE.Euler().setFromQuaternion(
    new THREE.Quaternion(q[0], q[1], q[2], q[3]),
    "XYZ",
  );
  const d = 180 / Math.PI;
  return [e.x * d, e.y * d, e.z * d];
}

function eulerDegToQuat(r: [number, number, number]): [number, number, number, number] {
  const rad = Math.PI / 180;
  const q = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(r[0] * rad, r[1] * rad, r[2] * rad, "XYZ"),
  );
  return [q.x, q.y, q.z, q.w];
}
