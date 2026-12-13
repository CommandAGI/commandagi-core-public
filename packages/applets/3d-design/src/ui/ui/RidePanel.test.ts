/**
 * Choosing a ride in the Studio tab's picker mounts the ride camera: the person picks a live aircraft, a recorded vessel
 * or a unit and a view, the picker sends the same `commandagi:viewer-camera` command an agent's `ride` tool ends in, and
 * the viewport's real RideCameraLayer goes into ride mode on it, keeps the line on screen that names the track's time and
 * source and says live only for the live one. A drag on an orbit keeps the ride; Stop hands the camera back.
 * jsdom stands in for the page; the layer's host (the Viewport's orbit camera, its tracks and bodies) is a plain object.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import React, { createElement } from "react";
import { flushSync } from "react-dom";
import { JSDOM } from "jsdom";
import type { RideSubject, Vec3 } from "@commandagi/geo-core/ride-camera";
import "../../messages";
import { DocumentStoreProvider } from "../store/context";
import { createDocumentStore } from "../store/document";
import type { ThreeDViewportApi } from "./viewportApi";

(globalThis as { React?: typeof React }).React = React;
const dom = new JSDOM(`<!doctype html><div id="root"></div><div id="view"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent });
const { createRoot } = await import("react-dom/client");
const { RidePanel } = await import("./RidePanel");
const { RideCameraLayer } = await import("./rideCameraLayer");

const ORIGIN = { latDeg: 37.8085, lonDeg: -122.4098, heightM: 0 };
const AT = Date.UTC(2026, 10, 6, 18, 4, 12);
const SUBJECTS: Record<string, RideSubject> = {
  "adsb:a1b2c3": { id: "adsb:a1b2c3", label: "UAL123", enu: [2000, 1000, 900], headingDeg: 90, sizeM: 40, mark: "interpolated", kind: "aircraft", atMs: AT, source: "adsb-lol", timing: "live" },
  "mmsi:366985270": { id: "mmsi:366985270", enu: [-500, 300, 0], headingDeg: 270, sizeM: 100, mark: "interpolated", kind: "vessel", atMs: Date.UTC(2025, 5, 11, 19, 10), source: "noaa-ais", timing: "recorded" },
};

test("choosing a ride in the picker mounts the ride camera on it, says live or recorded with its time and source, and Stop frees it", () => {
  const page = dom.window.document;
  const view = page.getElementById("view")!;
  let camera = { eye: [0, -3e6, 3e6] as Vec3, look: [0, 0, 0] as Vec3 };
  const layer = new RideCameraLayer({ datum: "WGS84", origin: ORIGIN, frame: "ENU" } as never, view, {
    readCamera: () => camera,
    writeCamera: (eye, look) => void (camera = { eye, look }),
    track: (id) => SUBJECTS[id],
    body: (id) => (id === "arm-1" ? { id, enu: [0, 0, 1], headingDeg: 0, sizeM: 1 } : undefined),
    bodies: () => ["arm-1"],
    groundAt: () => 0,
    hideMarker: () => {},
  });
  const store = createDocumentStore();
  store.setState({ doc: { ...store.getState().doc, environment: { georeference: { datum: "WGS84", origin: ORIGIN, frame: "ENU" } } } as never });
  store.viewport.register("v", {
    rideables: () => [
      { id: "adsb:a1b2c3", label: "UAL123", kind: "aircraft", timing: "live", source: "adsb-lol" },
      { id: "mmsi:366985270", kind: "vessel", timing: "recorded", source: "noaa-ais" },
      { id: "arm-1", kind: "body" },
    ],
    riding: () => layer.riding(),
  } as unknown as ThreeDViewportApi);
  const root = createRoot(page.getElementById("root")!);
  const ride = () => JSON.parse(view.dataset.ride ?? "{}");
  const badge = () => view.querySelector<HTMLElement>(".viewport-ride-badge")!;
  let now = 1000;
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) layer.update((now += 300));
  };
  try {
    flushSync(() => root.render(createElement(DocumentStoreProvider, { store, children: createElement(RidePanel) })));
    flushSync(() => page.querySelector<HTMLButtonElement>("[data-testid=ride-refresh]")!.click());
    const select = page.querySelector<HTMLSelectElement>("[data-testid=ride-subject]")!;
    const groups = [...select.querySelectorAll("optgroup")].map((g) => g.label);
    assert.deepEqual(groups, ["Aircraft", "Vessels", "Units and bodies of this document"]);
    assert.match(select.textContent ?? "", /UAL123 \(adsb:a1b2c3\) · live/);
    assert.match(select.textContent ?? "", /mmsi:366985270 · recorded/);
    frames(1);
    assert.equal(ride().mode, "free");

    // Pick the live aircraft: the camera rides it in chase view.
    select.value = "adsb:a1b2c3";
    flushSync(() => select.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
    frames(2);
    assert.equal(layer.mode, "ride");
    assert.equal(ride().mode, "ride");
    assert.equal(ride().target, "adsb:a1b2c3");
    assert.equal(ride().view, "chase");
    assert.equal(badge().style.display, "block");
    assert.equal(badge().textContent, "chase · UAL123 (adsb:a1b2c3) · interpolated · live · adsb-lol · 18:04:12 UTC");
    assert.equal(badge().dataset.live, "true");
    assert.deepEqual(ride().subject, { kind: "aircraft", timing: "live", source: "adsb-lol", atMs: AT, mark: "interpolated", enu: [2000, 1000, 900] });

    // Orbit the recorded vessel: its line says recorded with the recording's date, never live; a drag keeps the ride.
    select.value = "mmsi:366985270";
    flushSync(() => select.dispatchEvent(new dom.window.Event("change", { bubbles: true })));
    flushSync(() => page.querySelector<HTMLButtonElement>("[data-view=orbit]")!.click());
    frames(2);
    assert.equal(ride().view, "orbit");
    assert.equal(badge().textContent, "orbit · mmsi:366985270 · interpolated · recorded · noaa-ais · 2025-06-11 19:10:00 UTC");
    assert.equal(badge().dataset.live, "false");
    assert.equal(layer.orbitBy(20, 10), true);
    frames(1);
    assert.equal(ride().mode, "ride");
    assert.equal(ride().orbit.turning, false);
    flushSync(() => page.querySelector<HTMLButtonElement>("[data-testid=ride-refresh]")!.click());
    assert.match(page.querySelector("[data-testid=ride-now]")?.textContent ?? "", /Riding mmsi:366985270 · Orbit/);

    // Stop: the camera is the person's again and the line goes.
    flushSync(() => page.querySelector<HTMLButtonElement>("[data-testid=ride-stop]")!.click());
    frames(1);
    assert.equal(layer.mode, "free");
    assert.equal(badge().style.display, "none");
    assert.equal(layer.orbitBy(20, 10), false, "a drag with no orbit is the person's own");
  } finally {
    flushSync(() => root.unmount());
    layer.dispose();
    store.dispose();
  }
});

test("an agent's ride is answered once the camera is at rest, with the line on screen, the subject's instant and the frame", () => {
  const view = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(view);
  let camera = { eye: [0, -3e6, 3e6] as Vec3, look: [0, 0, 0] as Vec3 };
  const layer = new RideCameraLayer({ datum: "WGS84", origin: ORIGIN, frame: "ENU" } as never, view, {
    readCamera: () => camera,
    writeCamera: (eye, look) => void (camera = { eye, look }),
    track: (id) => SUBJECTS[id],
    body: () => undefined,
    bodies: () => [],
    groundAt: () => 0,
    hideMarker: () => {},
    frame: () => "data:image/jpeg;base64,/9j/AA==",
  });
  const answers: unknown[] = [];
  const reply = (a: unknown) => answers.push(a);
  let now = 1000;
  try {
    dom.window.dispatchEvent(new dom.window.CustomEvent("commandagi:viewer-camera", { detail: { mode: "ride", target: "adsb:a1b2c3", view: "cockpit", reply } }));
    layer.update(now);
    assert.equal(answers.length, 0, "not at rest on the first frame: the camera is 4 km away");
    for (let i = 0; i < 120 && answers.length === 0; i++) layer.update((now += 1000 / 60));
    assert.equal(answers.length, 1);
    const a = answers[0] as Record<string, unknown>;
    assert.equal(a.mode, "ride");
    assert.equal(a.badge, "cockpit · UAL123 (adsb:a1b2c3) · interpolated · live · adsb-lol · 18:04:12 UTC");
    assert.equal(a.live, true);
    assert.deepEqual((a.subject as { atMs: number }).atMs, AT);
    assert.equal(a.frame, "data:image/jpeg;base64,/9j/AA==");
    assert.ok((a.settledMs as number) > 0 && (a.settledMs as number) < 4000, `settled in ${a.settledMs} ms`);
    // A thing that is not drawn is answered at once, with the notice and no ride line.
    dom.window.dispatchEvent(new dom.window.CustomEvent("commandagi:viewer-camera", { detail: { mode: "ride", target: "nothing:here", view: "chase", reply } }));
    layer.update((now += 16));
    const b = answers[1] as Record<string, unknown>;
    assert.equal(b.badge, null);
    assert.match(String(b.notice), /cannot ride nothing:here/);
    // A command that does not read is refused, with the reason.
    dom.window.dispatchEvent(new dom.window.CustomEvent("commandagi:viewer-camera", { detail: { mode: "ride", target: "x", view: "sideways", reply } }));
    assert.match(String((answers[2] as { problem: string }).problem), /chase, cockpit or orbit/);
  } finally {
    layer.dispose();
    view.remove();
  }
});
