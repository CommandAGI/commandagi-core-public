import { useCallback, useEffect, useMemo, useState } from "react";
import { Icons } from "@commandagi/ui";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import type { DesignRunFrames, DesignRunRow, FlightRunRow, SceneRunRow, ThreeDHost } from "./host";
import { runPoseAt, type RunDesign, type RunJointValue } from "./runPose";
import { homeInRegion } from "./runFlights";

/** A flight's option value: the runs of other worlds share the select with the design's own. */
const FLIGHT = "flight:";
/** A placed scene's run: the runs of the documents the design places pose the units each brings (./unitLayer). */
const SCENE = "scene:";
/** A run of the world whose model the design is: it poses the world's units (./designUnits withWorldUnits). */
const WORLD = "world:";
/** What a frame carries beside its row to pose the units (./unitLayer `UnitFrame`): the run's reality, start and unit records. */
const unitsOf = (f: DesignRunFrames) => ({ ...(f.reality ? { reality: f.reality } : {}), ...(f.started ? { started: f.started } : {}), ...(f.units ? { units: f.units } : {}), ...(f.plant ? { plant: f.plant } : {}), ...(f.frames[0] ? { rest: f.frames[0] } : {}) });

/** Each body the design's scene declares, where it declares it (m, a quaternion [x, y, z, w]). */
function placedBodies(bodies: unknown): Record<string, { p: number[]; q: number[] }> {
  const out: Record<string, { p: number[]; q: number[] }> = {};
  for (const b of (Array.isArray(bodies) ? bodies : []) as { id?: unknown; at?: number[]; rot?: number[] }[])
    if (typeof b?.id === "string" && Array.isArray(b.at)) out[b.id] = { p: b.at, q: b.rot ?? [0, 0, 0, 1] };
  return out;
}

/**
 * REPLAY A RUN OVER THE DESIGN. The runs of this file (`runs/` beside it) are listed; the person picks one and
 * scrubs its recorded frames, and every body of the design stands where the run says it stood: a jointed body where
 * the assembly solve places it at the joints' recorded values, a deformable body as its recorded vertices. The pose is an overlay
 * (`runPose`): the document is not edited, and leaving the replay puts every body back.
 *
 * The runs of the 3D documents the design places are listed too (`runs/` beside each): one poses the units its
 * document brings, as a run of the design poses its own (TalOS's warehouse places the aisle scene, whose robots a run
 * of that scene moves).
 *
 * A world's model (the design a world.tsx beside it names as its `model`) lists the world's runs too, physical and
 * simulated: one poses the world's units by the records its reality admits, so a physical run shows its devices' joint
 * states only, never a simulation's.
 *
 * A georeferenced document also lists the FLIGHTS beside it: runs of worlds whose aircraft fly from a home inside its
 * frame. Picking one scrubs its frames, and the viewport draws its aircraft at the picked frame (`flightReplay`,
 * ./flightLayer); a flight still being written is drawn live without being picked.
 */
export function RunReplayPanel({ host }: { host: ThreeDHost }) {
  const t = useTranslations("editors.3d-design.rightPanel.replaySection");
  const useStore = useDocumentStore();
  const designRuns = host.designRuns;
  const [runs, setRuns] = useState<DesignRunRow[] | null>(null);
  const [picked, setPicked] = useState("");
  const [loaded, setLoaded] = useState<DesignRunFrames | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [unmapped, setUnmapped] = useState<string[]>([]);
  const [missing, setMissing] = useState<string[]>([]);
  const [time, setTime] = useState(0);
  const [refused, setRefused] = useState<string | null>(null);
  const [jointValues, setJointValues] = useState<RunJointValue[]>([]);
  const [flights, setFlights] = useState<FlightRunRow[]>([]);
  const [sceneRuns, setSceneRuns] = useState<SceneRunRow[]>([]);
  const [worldRuns, setWorldRuns] = useState<SceneRunRow[]>([]);
  const geo = useStore((s) => s.doc.environment?.georeference ?? null);
  const flying = picked.startsWith(FLIGHT);
  // A run of a placed scene, or of the world this design models: either poses the units that file brings.
  const sceneRun = picked.startsWith(SCENE) ? sceneRuns.find((r) => SCENE + r.id === picked) : picked.startsWith(WORLD) ? worldRuns.find((r) => WORLD + r.id === picked) : undefined;
  const placedRefs = useStore((s) => Object.values(s.doc.features ?? {}).flatMap((f) => (f.type === "externalPart" ? [f.path ?? f.fileName] : [])).join("\n"));

  const refresh = useCallback(() => {
    if (!designRuns) return;
    setProblem(null);
    designRuns.list().then(setRuns, (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
    if (geo && designRuns.flights)
      designRuns.flights().then(
        (rows) => setFlights(rows.filter((r) => r.aircraft.some((a) => homeInRegion(a.home, geo).inside))),
        (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)),
      );
    else setFlights([]);
    const refs = placedRefs ? placedRefs.split("\n") : [];
    if (designRuns.scenes && refs.length) designRuns.scenes(refs).then(setSceneRuns, (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
    else setSceneRuns([]);
    if (designRuns.world) designRuns.world().then((w) => setWorldRuns(w?.runs ?? []), (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
    else setWorldRuns([]);
  }, [designRuns, geo, placedRefs]);
  useEffect(refresh, [refresh]);

  const clear = useCallback(() => {
    setPicked("");
    setLoaded(null);
    setUnmapped([]);
    setMissing([]);
    useStore.setState({ runPose: null, runFrame: null, flightReplay: null });
  }, [useStore]);
  // Leaving the panel (another dock tab, another file) puts the design back at rest.
  useEffect(() => () => useStore.setState({ runPose: null, runFrame: null, flightReplay: null }), [useStore]);

  const design = useMemo<RunDesign>(() => (loaded ? (useStore.viewport.get()?.runDesign() ?? { bodies: {} }) : { bodies: {} }), [loaded, useStore]);
  // Where the design's scene declares each body: a unit drawn as a body of its id is moved from there (./unitLayer frameBodies).
  const sceneBodies = useStore((s) => s.doc.scene?.bodies);
  const placed = useMemo(() => placedBodies(sceneBodies), [sceneBodies]);

  useEffect(() => {
    if (!loaded) return;
    if (flying) {
      setUnmapped([]);
      setMissing([]);
      setJointValues([]);
      setRefused(null);
      setTime(loaded.frames[Math.min(index, loaded.frames.length - 1)]?.[0] ?? 0);
      useStore.setState({ flightReplay: { runId: picked.slice(FLIGHT.length), index } });
      return;
    }
    if (sceneRun) {
      // The run is of a placed document: the design's own bodies stay at rest, and the units that document brings move.
      setUnmapped([]);
      setMissing([]);
      setJointValues([]);
      setRefused(null);
      const row = loaded.frames[Math.min(index, loaded.frames.length - 1)] ?? [];
      setTime(row[0] ?? 0);
      useStore.setState({ runPose: null, runFrame: { ...unitsOf(loaded), fields: loaded.fields, row, scene: sceneRun.scene } });
      return;
    }
    const shown = runPoseAt(loaded.fields, loaded.frames, index, design);
    // a body that moves one of the design's units (a G1's link, a machine's door) is posed by the unit layer
    const units = useStore.viewport.get()?.unitBodies(shown.unmapped) ?? new Set<string>();
    setUnmapped(shown.unmapped.filter((id) => !units.has(id)));
    setRefused(shown.refused ?? null);
    setJointValues(shown.joints);
    setTime(shown.t);
    useStore.setState({ runPose: shown.pose, runFrame: { ...unitsOf(loaded), placed, fields: loaded.fields, row: loaded.frames[Math.min(index, loaded.frames.length - 1)] ?? [] } });
    // The viewport says which posed bodies it has no mesh for (the same pose its store effect applies).
    setMissing(useStore.viewport.get()?.setRunPose(shown.pose).missing ?? []);
  }, [loaded, index, design, useStore, flying, picked, sceneRun, placed]);

  const pick = useCallback(
    (id: string) => {
      setPicked(id);
      setProblem(null);
      setIndex(0);
      useStore.setState({ runPose: null, runFrame: null, flightReplay: null });
      if (!id || !designRuns) return clear();
      const scene = id.startsWith(SCENE) ? sceneRuns.find((r) => SCENE + r.id === id) : id.startsWith(WORLD) ? worldRuns.find((r) => WORLD + r.id === id) : undefined;
      designRuns.load(id.startsWith(FLIGHT) ? id.slice(FLIGHT.length) : (scene?.id ?? id), scene?.scene).then(
        (frames) => {
          if (!frames || frames.frames.length === 0) {
            setLoaded(null);
            setProblem(t("noFrames"));
          } else setLoaded(frames);
        },
        (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)),
      );
    },
    [designRuns, clear, t, useStore, sceneRuns, worldRuns],
  );

  if (!designRuns) return null;
  const last = loaded ? loaded.frames.length - 1 : 0;
  return (
    <div className="section">
      <div className="section-title">{t("title")}</div>
      <div className="section-body">
        <div className="row">
          <select aria-label={t("runLabel")} value={picked} onChange={(e) => pick(e.target.value)}>
            <option value="">{runs && runs.length === 0 ? t("noRuns") : t("pickRun")}</option>
            {(runs ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
            {sceneRuns.length > 0 && (
              <optgroup label={t("scenesHere")}>
                {sceneRuns.map((r) => (
                  <option key={SCENE + r.id} value={SCENE + r.id}>
                    {r.label}
                  </option>
                ))}
              </optgroup>
            )}
            {worldRuns.length > 0 && (
              <optgroup label={t("worldRuns")}>
                {worldRuns.map((r) => (
                  <option key={WORLD + r.id} value={WORLD + r.id}>
                    {r.label}
                  </option>
                ))}
              </optgroup>
            )}
            {flights.length > 0 && (
              <optgroup label={t("flightsHere")}>
                {flights.map((r) => (
                  <option key={r.id} value={FLIGHT + r.id}>
                    {r.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button type="button" className="icon-button" title={t("refresh")} aria-label={t("refresh")} onClick={refresh}>
            <Icons.Refresh className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            className="icon-button"
            title={t("clear")}
            aria-label={t("clear")}
            onClick={clear}
            disabled={!picked}
          >
            <Icons.X className="h-3.5 w-3.5" />
          </button>
        </div>
        {loaded && (
          <>
            <input
              type="range"
              min={0}
              max={last}
              step={1}
              value={index}
              aria-label={t("frameLabel")}
              onChange={(e) => setIndex(Number(e.target.value))}
            />
            <div className="muted" data-testid="run-replay-frame">
              {t("frameAt", { frame: index + 1, frames: last + 1, seconds: time.toFixed(2) })}
            </div>
            {unmapped.length > 0 && <div className="muted">{t("unmapped", { count: unmapped.length, ids: unmapped.join(", ") })}</div>}
            {missing.length > 0 && <div className="muted">{t("missing", { count: missing.length, ids: missing.join(", ") })}</div>}
            {jointValues.map((j) => (
              <div key={j.jointId} className="muted" data-testid="run-replay-joint" data-joint={j.jointId} data-value={j.value}>
                {t(j.unit === "mm" ? "jointAtMm" : "jointAtRad", { joint: j.jointId, value: j.value.toFixed(j.unit === "mm" ? 1 : 3) })}
              </div>
            ))}
            {refused && <div className="muted">{t("jointsRefused", { reason: refused })}</div>}
          </>
        )}
        {problem && <div className="err">{problem}</div>}
      </div>
    </div>
  );
}
