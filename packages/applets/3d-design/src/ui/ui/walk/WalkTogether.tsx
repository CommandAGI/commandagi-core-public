/**
 * The other people in a walk of the Matrix (docs/matrix/together.md): while this page walks a georeferenced document and
 * its host has presence doors, the page's walker joins the rooms near it, and the others are drawn as the walker is
 * (../peerLayer). Shown or hidden is the walk's own Show / Hide: a hidden walker (the default) is seen by nobody, a
 * shown one by everyone near it. The workbench carries no chat: the Matrix app's People panel does.
 */
import { useEffect, useRef, useState } from "react";
import { together } from "@commandagi/adapters/together.js";
import { useDocumentStore } from "../../store/context";
import { useThreeDHostIfAny } from "../host";
import { useTranslations } from "../../../messages";

type Client = ReturnType<typeof together>;

export function WalkTogether() {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.walk");
  const doors = useThreeDHostIfAny()?.together;
  const walking = useStore((s) => s.walk?.phase === "walking" && s.walk.ghost !== null);
  const ghost = useStore((s) => s.walk?.ghost ?? true);
  const client = useRef<Client | null>(null);
  const [names, setNames] = useState<string[]>([]);

  useEffect(() => {
    if (!doors || !walking) return;
    const c = together({ url: doors.url, post: doors.post });
    client.current = c;
    c.setVisible(useStore.getState().walk?.ghost ? "hidden" : "everyone");
    const off = c.subscribe((s: { peers: { name: string }[] }) => setNames(s.peers.map((p) => p.name)));
    const tick = setInterval(() => {
      const vp = useStore.viewport.get();
      const f = vp?.togetherFrame?.();
      if (f) c.move(f);
      vp?.setPeers?.(c.state().peers);
    }, 100);
    return () => {
      clearInterval(tick);
      off();
      c.close();
      client.current = null;
      useStore.viewport.get()?.setPeers?.([]);
      setNames([]);
    };
  }, [doors, walking, useStore]);

  useEffect(() => {
    client.current?.setVisible(ghost ? "hidden" : "everyone");
  }, [ghost]);

  if (!doors || !walking) return null;
  return (
    <div className="threed-walk-people" data-testid="walk-people" data-people={names.length} title={ghost ? t("youHidden") : t("youShown")}>
      {names.length ? t("peopleHere", { names: names.join(", ") }) : t("nobodyHere")}
    </div>
  );
}
