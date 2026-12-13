import test from "node:test";
import assert from "node:assert/strict";
import { annotationId, annotationRecord, annotationsOf } from "@commandagi/world/annotations.js";
import { frameEditMessage, frameEditRequest } from "./frame-comment";

const T = (s: number) => new Date(Date.parse("2026-12-01T10:00:00Z") + s * 1000).toISOString();

test("frameEditRequest supports both legacy region/at annotations and typed frame anchors", async () => {
  const id = await annotationId("reel.vid.tsx", "move title");
  const [frameAnn] = annotationsOf([
    annotationRecord({
      id,
      from: "person:ada",
      text: "Move title up 40px",
      moment: T(10),
      pin: true,
      anchor: { kind: "frame", time: 2.5, frameIndex: 75, fps: 30, region: { x: 0.1, y: 0.5, w: 0.5, h: 0.2 } },
    }),
  ]);
  const req = frameEditRequest({
    annotation: frameAnn!,
    file: "reel.vid.tsx",
    runStart: T(0),
    settings: { width: 1920, height: 1080, fps: 30 },
    still: "frame-75.png",
  });
  assert.equal(req.kind, "video-frame-edit");
  assert.equal(req.frame.index, 75);
  assert.equal(req.frame.time, 2.5);
  assert.deepEqual(req.region, { x: 192, y: 540, w: 960, h: 216 });
  assert.match(frameEditMessage(req), /video_clips_at/);
});
