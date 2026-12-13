"use client";

// Read-only 3D preview, best→cheapest:
//   1. GLB  — a low-poly 3D model rebuilt headless from the 3D document by the 3D evaluator (packages/applets/3d-design/eval), served from the
//      file's model sidecar. Interactive (auto-rotating) via ThreeDModelViewer, which needs NO OCCT kernel.
//      This is the path that works for HEADLESS AGENT edits (no browser to snapshot).
//   2. PNG  — the preview the server rendered from these bytes on write (deployments/platform/cloudflare/api-worker drive-thumbnail.ts).
//              It used to be the editor's own WebGL viewport snapshot, taken on a human save, so it
//              existed only for files a person had opened and framed whatever they were looking at.
//   3. Summary — the lightweight feature-graph card, always available.
// We probe the (tiny) GLB before mounting the viewer, since ThreeDModelViewer has no load callback.

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { getModelViewerLoader, type ModelViewerProps } from "@commandagi/appkit-ui";
import ThreeDSummary from "./ThreeDSummary";

// The generic GLB/three.js viewer lives in deployments/platform/cloudflare/web-app-worker (the confidential shell) — 3D gets it lazily via a
// loader the host registers, so this domain UI stays free of `@/` and can move to its own repo. Kept
// ssr:false so the heavy three.js chunk stays out of the server graph.
// `dynamic` is given the props EXPLICITLY. `getModelViewerLoader()` returns a union — the registered
// loader, or the no-op fallback for a host that registered none — and inference over that union
// widens the component's props to `{}`, so every prop below became "not assignable to
// IntrinsicAttributes". The loader's own contract already says `ComponentType<ModelViewerProps>`;
// this stops the union from losing it on the way through.
const ThreeDModelViewer = dynamic<ModelViewerProps>(() => getModelViewerLoader()(), { ssr: false });

interface Props {
  /** The `.3d.tsx` content URL (summary fallback). */
  url: string;
  /** The rendered preview PNG URL (…/drive/:id/thumbnail). */
  thumbUrl: string;
  /** The low-poly GLB URL (…/drive/:id/model). */
  modelUrl: string;
  name: string;
  className?: string;
}

type Stage = "probe" | "model" | "thumb" | "summary";

export default function ThreeDPreview({ url, thumbUrl, modelUrl, name, className }: Props) {
  const [stage, setStage] = useState<Stage>("probe");

  useEffect(() => {
    let alive = true;
    setStage("probe");
    // Low-poly preview GLBs are tiny; a GET probe (not HEAD — the route only serves GET) is cheap and
    // tells us whether a model exists before we mount the heavier viewer.
    fetch(modelUrl)
      .then((r) => {
        if (alive) setStage(r.ok ? "model" : "thumb");
      })
      .catch(() => {
        if (alive) setStage("thumb");
      });
    return () => {
      alive = false;
    };
  }, [modelUrl]);

  if (stage === "model") {
    return (
      <div className={className ?? "h-full w-full"}>
        <ThreeDModelViewer url={modelUrl} name="model.glb" autoRotate className="h-full w-full" />
      </div>
    );
  }

  if (stage === "summary") return <ThreeDSummary url={url} name={name} className={className} />;

  if (stage === "thumb") {
    return (
      <div className={className ?? "h-full w-full"}>
        {/* eslint-disable-next-line @next/next/no-img-element -- R2-served PNG, not a Next static asset */}
        <img
          src={thumbUrl}
          alt={name}
          className="bg-bg h-full w-full object-contain"
          onError={() => setStage("summary")}
          draggable={false}
        />
      </div>
    );
  }

  return <div className={className ?? "h-full w-full"} />; // probing — brief, avoid a flash of fallback
}
