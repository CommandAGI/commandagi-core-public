import { useState } from "react";
import { Icons } from "@commandagi/ui";
import { useDocumentStore } from "../store/context";
import { useTranslations } from "../../messages";
import { PropertiesPanel } from "./PropertiesPanel";
import { PlacementEditor } from "./PlacementEditor";
import { ParametersPanel } from "./ParametersPanel";
import { ScenePanel } from "./ScenePanel";
import { BackdropPanel } from "./BackdropPanel";
import { VisibilityGroupsPanel } from "./VisibilityGroupsPanel";
import { EnvironmentPanel } from "./EnvironmentPanel";
import { MaterialsPanel } from "./MaterialsPanel";
import { MeasurePanel } from "./MeasurePanel";
import { SynthesisPanel } from "./SynthesisPanel";
import { OptimizePanel } from "./OptimizePanel";
import { DerivedOverlayPanel } from "./DerivedOverlayPanel";
import { DynamicsPanel } from "./DynamicsPanel";
import { RigPanel } from "./RigPanel";
import { AnnotationsPanel } from "./AnnotationsPanel";
import { FabricationPanel } from "./FabricationPanel";
import { NewStudySection } from "../../study/NewStudySection";
import { ChecksPanel } from "./ChecksPanel";
import { BomPanel } from "./BomPanel";
import { InterferencePanel } from "./InterferencePanel";
import { ChangesPanel } from "./ChangesPanel";
import { FastenersPanel } from "./FastenersPanel";
import { DrawingsPanel } from "./DrawingsPanel";
import { EngineeringPanel } from "./EngineeringPanel";
import type { ThreeDHost } from "./host";
import { RunReplayPanel } from "./RunReplayPanel";
import { TrackReplayPanel } from "./TrackReplayPanel";
import { RidePanel } from "./RidePanel";
import { LAUNCH_SIM_SECONDS } from "./launchSim";
import { SIM_COMMANDS_KEY, SIM_SECONDS_KEY, SIM_SECONDS_MAX, SIM_SECONDS_MIN, parseSimCommands, simSeconds } from "./simCommands";

// The right inspector is TWO editor-owned tabs (Object · Studio) plus the shell's universal Agent tab —
// the tab strip lives in the app-shell right-dock HEADER (App.tsx → FocusFrame → dock), so we render only
// the active tab's stacked sections here. The prior eight tabs (properties/scene/material/measure/make/
// synthesize/optimize/simulate) fold into these two by role — see docs/product/DESIGN.md (left = macro/structure,
// right = detail/act-on-selection):
//   • Object — everything about the CURRENT SELECTION: its properties, its material, measurements.
//   • Studio — the whole SCENE and its outputs: bodies + staging, fabrication, simulation, and the
//     generative synthesize/optimize tools.
// `host` is threaded in because this renders in the app-shell dock, OUTSIDE the ThreeDHostProvider, so the
// fabrication ("Make") section can still reach it.
export function RightPanel({
  host,
  canExport,
  animation,
  onLaunchSimulation,
}: {
  host: ThreeDHost;
  /** Whether there's geometry to act on (gates Launch). Import/Export now live on the header icons. */
  canExport?: boolean;
  /**
   * Whether this SURFACE exposes animation ({@link ThreeDSurfaceProfile.animation}) — 3D Studio does,
   * 3D Design does not. It gates the armature/rig section here for the same reason the profile gates the
   * bottom-pane Timeline: a rig authored with no way to key it over time is half a feature wearing a
   * panel. Defaults off, so a caller that forgets it gets the narrower surface rather than the wider one.
   */
  animation?: boolean;
  /** Present only when the host supports launching a sim; simulation is a Studio (scene) action, never
   *  a per-part one. */
  onLaunchSimulation?: () => void;
}) {
  const useStore = useDocumentStore();
  const rightTab = useStore((s) => s.rightTab);

  return (
    // `.threed-inspector`: the right dock's one inset and property grid (editor.css § the inspector's rows).
    <div className="tab-body threed-inspector">
      {rightTab === "object" && (
        <>
          <PropertiesPanel />
          <PlacementEditor />
          <EngineeringPanel />
          <ParametersPanel />
          <MaterialsPanel />
          <MeasurePanel />
        </>
      )}
      {rightTab === "studio" && (
        <>
          <ScenePanel />
          <BackdropPanel />
          <VisibilityGroupsPanel />
          <EnvironmentPanel />
          <AnnotationsPanel />
          {animation && <RigPanel />}
          <DynamicsPanel />
          {onLaunchSimulation && (
            <LaunchSection host={host} canExport={!!canExport} onLaunchSimulation={onLaunchSimulation} />
          )}
          <RunReplayPanel host={host} />
          <TrackReplayPanel />
          <RidePanel />
          <FabricationPanel host={host} />
          <NewStudySection host={host} />
          <DerivedOverlays />
          <SynthesisPanel />
          <OptimizePanel />
        </>
      )}
      {rightTab === "checks" && (
        <>
          <ChecksPanel />
          <InterferencePanel />
          <FastenersPanel />
        </>
      )}
      {rightTab === "bom" && <BomPanel />}
      {rightTab === "drawing" && <DrawingsPanel host={host} />}
      {rightTab === "changes" && <ChangesPanel />}
    </div>
  );
}

const SIM_COMMAND_EXAMPLE = '{"at": 1.5, "verb": "motor", "constraint": "hinge", "target": 0.4}';

/** Launch the design as a physics simulation — a Studio (whole-scene) action. Import/Export moved to the
 *  header icons; this is the one remaining scene-level output that isn't a file export. */
function LaunchSection({
  host,
  canExport,
  onLaunchSimulation,
}: {
  host: ThreeDHost;
  canExport: boolean;
  onLaunchSimulation: () => void;
}) {
  const t = useTranslations("editors.3d-design.rightPanel");
  const { setting, updateSetting } = host;
  // The length and the commands are settings, so a person sets them once for every launch (apps.json 3d.*).
  const [seconds, setSeconds] = useState(() => simSeconds(setting?.(SIM_SECONDS_KEY, LAUNCH_SIM_SECONDS), LAUNCH_SIM_SECONDS));
  const [commands, setCommands] = useState(() => {
    const lines = setting?.<unknown>(SIM_COMMANDS_KEY, []);
    return Array.isArray(lines) ? lines.filter((l): l is string => typeof l === "string").join("\n") : "";
  });
  const lines = commands.split("\n").filter((l) => l.trim());
  const { problems } = parseSimCommands(lines);
  return (
    <div className="section">
      <div className="section-title">{t("launchSection.title")}</div>
      <div className="section-body">
        {updateSetting && (
          <>
            <label className="threed-dyn-num">
              {t("launchSection.secondsLabel")}
              <input
                type="number"
                min={SIM_SECONDS_MIN}
                max={SIM_SECONDS_MAX}
                step={0.5}
                value={seconds}
                aria-label={t("launchSection.secondsLabel")}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setSeconds(n);
                  if (Number.isFinite(n) && n >= SIM_SECONDS_MIN && n <= SIM_SECONDS_MAX) void updateSetting(SIM_SECONDS_KEY, n);
                }}
              />
            </label>
            <label className="threed-dyn-num">
              {t("launchSection.commandsLabel")}
              <textarea
                rows={3}
                value={commands}
                spellCheck={false}
                placeholder={t("launchSection.commandsPlaceholder", { example: SIM_COMMAND_EXAMPLE })}
                aria-label={t("launchSection.commandsLabel")}
                onChange={(e) => setCommands(e.target.value)}
                aria-invalid={problems.length > 0}
                data-testid="sim-commands"
                onBlur={() => void updateSetting(SIM_COMMANDS_KEY, lines)}
                onKeyDown={(e) => {
                  // Enter ends a line, and a line is a command: save the lines as they stand (the new line is empty, so it adds none).
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void updateSetting(SIM_COMMANDS_KEY, lines);
                }}
              />
            </label>
            {problems.length > 0 && <div className="err" role="alert" data-testid="sim-commands-problems">{t("launchSection.commandProblems", { problems: problems.join("; ") })}</div>}
          </>
        )}
        <button
          type="button"
          className="text-text hover:bg-panel-2 -mx-2 flex w-[calc(100%+16px)] items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] transition disabled:cursor-not-allowed disabled:opacity-40"
          onClick={onLaunchSimulation}
          disabled={!canExport}
        >
          <Icons.Play className="text-muted h-4 w-4 shrink-0" /> {t("launchSection.launchButton")}
        </button>
      </div>
    </div>
  );
}

/**
 * The derived layer, read against the CURRENT document on every render.
 *
 * `derivedNonce` is the subscription: React cannot see a mutation inside the layer, and a publish is a
 * mutation. What it is NOT is a cache key — `derivedReads()` re-derives freshness against `doc` every
 * time it is called, which is what makes "the overlay dies when the model moves" true of the screen
 * and not only of the model.
 */
function DerivedOverlays() {
  const useStore = useDocumentStore();
  const doc = useStore((s) => s.doc);
  const nonce = useStore((s) => s.derivedNonce);
  const derivedReads = useStore((s) => s.derivedReads);
  const dropDerived = useStore((s) => s.dropDerived);
  void doc;
  void nonce;
  return <DerivedOverlayPanel reads={derivedReads()} onDismiss={dropDerived} />;
}
