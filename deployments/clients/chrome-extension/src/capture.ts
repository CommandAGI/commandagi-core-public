/**
 * THE MACHINE'S SCREEN — frames of the tab, over the debugger session that is already open.
 *
 * ## Why not `chrome.tabCapture`
 *
 * The decision note names `chrome.tabCapture` as the screen-capture mechanism, and in an MV3
 * extension it is the wrong one for this job. Three reasons, in increasing order of how much they
 * cost:
 *
 *  1. `tabCapture` yields a `MediaStream`. A service worker has no DOM, so turning that into the
 *     `CapturedFrame` (base64 image bytes) `HostClient` wants means standing up an offscreen
 *     document with a `<video>` and a canvas, and keeping it alive.
 *  2. It captures only the tab the user granted it for, from a user gesture, and Chrome shows a
 *     second recording indicator on top of the debugging banner we already caused.
 *  3. It would be a SECOND transport for pixels beside the debugger session that input already
 *     needs — two mechanisms for one job, which this repo treats as a defect rather than a choice.
 *
 * `Page.captureScreenshot` costs nothing extra: the session is already attached for input, it works
 * on a backgrounded tab (`captureVisibleTab` does not), it returns base64 JPEG directly in the
 * worker, and it needs no permission of its own. So the machine's screen rides the transport that
 * was going to exist anyway, and `tabCapture` is not in the manifest — a permission that nothing
 * calls is a permission to delete.
 *
 * ## Scale
 *
 * `HostClient` asks for a scale factor (default 0.75) to keep frames cheap on the wire. CDP applies
 * it at the source via `clip.scale`, so nothing is captured at full size and then thrown away — the
 * daemon has to pay for a full-resolution grab plus a `sharp` resize, and this does not.
 *
 * The reported `width`/`height` are the SCALED pixel dimensions, honestly. They do not affect where
 * a click lands: the viewer normalises every pointer into canonical 1280×800 (see `input.ts`), so
 * the frame's real size is presentation, not geometry.
 *
 * ⟨needs real host⟩ — that Chrome returns a decodable JPEG needs Chrome. What is tested
 * (`capture.test.ts`) is the request built and the dimensions reported for a given viewport + scale.
 */
import type { CaptureAdapter, CapturedFrame } from "@commandagi/host-core";

import type { CdpTabLike } from "./input.js";

/** JPEG quality for the streamed frame. Matches the daemon's CDP tab path (`TabSession.screenshot`). */
const QUALITY = 70;

export interface TabScreenshot {
  base64: string;
  width: number;
  height: number;
}

/** One scaled JPEG of the tab's viewport. Throws if CDP returns nothing — a blank frame published as
 *  if it were the screen is a machine that looks alive and shows the operator a lie. */
export async function captureTabFrame(tab: CdpTabLike, scale: number): Promise<TabScreenshot> {
  const { w, h } = await tab.viewport();
  const clamped = scale > 0 && scale <= 1 ? scale : 1;
  const r = await tab.send<{ data?: string }>("Page.captureScreenshot", {
    format: "jpeg",
    quality: QUALITY,
    clip: { x: 0, y: 0, width: w, height: h, scale: clamped },
  });
  if (!r?.data) throw new Error("Page.captureScreenshot returned no data");
  return {
    base64: r.data,
    width: Math.max(1, Math.round(w * clamped)),
    height: Math.max(1, Math.round(h * clamped)),
  };
}

/**
 * The `CaptureAdapter` handed to `HostClient`. Resolves the target tab per frame for the same reason
 * `BrowserInputAdapter` does: with nothing pinned, switching tabs IS the machine looking elsewhere.
 */
export class TabCaptureAdapter implements CaptureAdapter {
  constructor(private readonly resolve: () => Promise<CdpTabLike | null>) {}

  async screenshot(scale = 0.75): Promise<CapturedFrame> {
    const tab = await this.resolve();
    if (!tab) throw new Error("no attachable tab to capture");
    const shot = await captureTabFrame(tab, scale);
    return {
      base64: shot.base64,
      mime: "image/jpeg",
      width: shot.width,
      height: shot.height,
    };
  }
}
