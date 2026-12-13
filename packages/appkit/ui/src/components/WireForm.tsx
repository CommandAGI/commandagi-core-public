"use client";

import * as React from "react";
import type * as THREE from "three";
import { cn } from "../cn";

/**
 * The house "wire" motif: a slowly-rotating wireframe sculpture built only from clean rectangular
 * line patches (the poles of the globe close into triangles). One renderer, three forms that make
 * up the platform's substrates:
 *   - "globe"    — a lat/long sphere (worlds / the Foresight world-model). Optionally fades color
 *                  news photos across ~30–50% of its patches (started already at equilibrium).
 *   - "computer" — a gridded monitor on a stand (VM environments).
 *   - "robot"    — a gridded humanoid (embodied agents).
 * A solid, background-coloured copy of each form occludes its back, so the wireframe reads as a real
 * 3D object rather than a tangle of lines.
 *
 * three.js is dynamically imported inside the effect, so it code-splits out of the initial JS and
 * never runs during SSR. Line colour follows the configurable --accent (so it's themeable, not just
 * black), the occluder follows --bg, and both re-resolve on theme/accent flips. Motion only runs while
 * the canvas is on screen (IntersectionObserver pauses the loop); reduced-motion gets a calm static
 * pose. No fallback image — WebGL-less clients just see an empty square (the motif is decorative).
 */

export type WireFormType = "globe" | "computer" | "robot";

const DEFAULT_TILES = [
  "handshake",
  "skyline",
  "trading",
  "crowd",
  "factory",
  "port",
  "satellite",
  "traffic",
  "energy",
  "data",
].map((n) => `/marketing/tile-${n}.jpg`);

// Equirectangular land mask (white land on transparent ocean) painted onto the globe's back-sphere so
// the bare globe reads as Earth — soft monochrome continents over light water. Patch imagery still
// projects on top of it.
const LAND_MASK_SRC = "/marketing/earth-land.png";
// Continent fill luminance (1.0 = white). A light neutral gray so the globe stays soft, not a hard
// dark landmass — distinguishable from near-white water in light mode and near-black water in dark.
const LAND_LUM = 0.8;

const smoothstep = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export function WireForm({
  form = "globe",
  patches = false,
  tiles = DEFAULT_TILES,
  liveTiles,
  spin = true,
  className,
}: {
  form?: WireFormType;
  /** Globe only: fade imagery across ~30–50% of the patches. */
  patches?: boolean;
  tiles?: string[];
  /**
   * Globe only: a stable getter returning the **current live frame URLs** (one slot per spectated
   * stream, may contain nulls before a stream's first frame). When provided, each patch shows real,
   * moving stream footage that refreshes in place — instead of the static `tiles` photos. The getter
   * identity must be stable (the effect closes over it once); mutate the array it returns in place.
   */
  liveTiles?: () => (string | null)[];
  spin?: boolean;
  className?: string;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let raf = 0;
    let cleanup = () => {};

    (async () => {
      const T = (await import("three")) as typeof THREE;
      if (disposed) return;

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
      } catch {
        return; // no WebGL — keep the fallback art
      }
      if (disposed) {
        renderer.dispose();
        return;
      }

      const reduce =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

      const sizeOf = () =>
        Math.max(96, Math.min(container.clientWidth || 400, container.clientHeight || 400));
      let size = sizeOf();
      const coarse = window.matchMedia?.("(pointer: coarse)").matches;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, coarse ? 1 : 1.25));
      renderer.setSize(size, size, false);
      const el = renderer.domElement;
      el.style.position = "absolute";
      el.style.inset = "0";
      el.style.width = "100%";
      el.style.height = "100%";
      container.appendChild(el);

      const scene = new T.Scene();
      const camera = new T.PerspectiveCamera(34, 1, 0.1, 100);
      // Pull back enough that the form never touches the frame edges (the globe is radius ~1).
      camera.position.set(0, 0, form === "globe" ? 4.0 : 3.9);

      const tilt = new T.Group();
      // Globe has a gentle lean + slight look-down; the patches make the spin about that axis read
      // as rotation (a uniform sphere alone looks static).
      tilt.rotation.x = form === "globe" ? 0.16 : form === "computer" ? 0.12 : 0.06;
      tilt.rotation.z = form === "globe" ? 0.24 : 0;
      scene.add(tilt);
      const root = new T.Group();
      tilt.add(root);
      // Intentional desync: each WireForm starts at a random spin offset and runs at a slightly
      // different speed (set below), so the Computers / Robots / 3D-worlds trio never rotates in
      // lockstep. Like the randomized homepage copy, the small deliberate irregularity reads as
      // craft — three independent objects, not one animation stamped out three times.
      root.rotation.y = Math.random() * Math.PI * 2;

      const lineColor = new T.Color();
      const bgColor = new T.Color();
      const readColors = () => {
        const cs = getComputedStyle(document.documentElement);
        // Lines follow the user's configurable accent (near-black/near-white by default, but themeable).
        lineColor.set((cs.getPropertyValue("--accent") || "#1c1c1a").trim() || "#1c1c1a");
        bgColor.set((cs.getPropertyValue("--bg") || "#fbfbf9").trim() || "#fbfbf9");
      };
      readColors();

      const lineMat = new T.LineBasicMaterial({
        color: lineColor,
        transparent: true,
        opacity: 0.34,
      });
      const occMat = new T.MeshBasicMaterial({ color: bgColor });
      const occluders: THREE.Mesh[] = [];
      const geoms: THREE.BufferGeometry[] = [];

      const addOccluder = (geo: THREE.BufferGeometry, mat: THREE.Material = occMat) => {
        const m = new T.Mesh(geo, mat);
        m.renderOrder = 0;
        root.add(m);
        occluders.push(m);
        geoms.push(geo);
      };

      // ── globe surface: opaque continents that sit ON TOP of the wireframe ─────
      // The texture is land-only (solid gray land, fully transparent ocean), drawn onto a sphere that
      // sits just OUTSIDE the lat/long lines: continents are opaque and occlude the grid, while the
      // transparent ocean lets the grid read through over water. The flat --bg back-sphere stays the
      // water backdrop (and hides the far-side lines). Only the globe builds this.
      let globeCanvas: HTMLCanvasElement | null = null;
      let globeTex: THREE.CanvasTexture | null = null;
      let landMat: THREE.Material | null = null;
      let landImg: HTMLImageElement | null = null;
      const paintGlobe = () => {
        if (!globeCanvas || !globeTex) return;
        const cw = globeCanvas.width,
          chh = globeCanvas.height;
        const g = globeCanvas.getContext("2d");
        if (!g) return;
        g.globalCompositeOperation = "source-over";
        g.clearRect(0, 0, cw, chh); // transparent ocean
        if (landImg && landImg.complete && landImg.naturalWidth) {
          g.drawImage(landImg, 0, 0, cw, chh); // white land / transparent ocean
          g.globalCompositeOperation = "source-in"; // tint only the land, leave ocean transparent
          const lum = Math.round(LAND_LUM * 255)
            .toString(16)
            .padStart(2, "0");
          g.fillStyle = `#${lum}${lum}${lum}`;
          g.fillRect(0, 0, cw, chh);
          g.globalCompositeOperation = "source-over";
        }
        globeTex.needsUpdate = true;
      };
      if (form === "globe" && typeof document !== "undefined") {
        globeCanvas = document.createElement("canvas");
        globeCanvas.width = 1024;
        globeCanvas.height = 512;
        globeTex = new T.CanvasTexture(globeCanvas);
        globeTex.colorSpace = T.SRGBColorSpace;
        // SphereGeometry duplicates its longitude seam at u=0/u=1. CanvasTexture defaults to
        // ClampToEdgeWrapping, which makes the two independently filtered edge columns visible as a
        // dark meridian while the globe turns (especially through transparent antialiased coastline
        // pixels). Treat longitude as periodic instead: samples on either side of the dateline now
        // resolve from the opposite edge of the same map. Disable generated mipmaps as well—the
        // browser builds those levels without a wrapped gutter, reintroducing the seam at smaller
        // rendered sizes even when the base level repeats correctly.
        globeTex.wrapS = T.RepeatWrapping;
        globeTex.wrapT = T.ClampToEdgeWrapping;
        globeTex.generateMipmaps = false;
        globeTex.minFilter = T.LinearFilter;
        globeTex.magFilter = T.LinearFilter;
        // Continents are fully opaque; `transparent` only honours the ocean's zero alpha.
        landMat = new T.MeshBasicMaterial({
          map: globeTex,
          transparent: true,
          opacity: 1,
          depthWrite: false,
          // Discard only truly transparent ocean texels. This prevents zero-alpha RGB from the mask
          // participating in edge blending while retaining its antialiased coastlines.
          alphaTest: 1 / 255,
        });
        landImg = new Image();
        landImg.onload = () => {
          paintGlobe();
        };
        landImg.src = LAND_MASK_SRC;
        paintGlobe(); // empty until the mask loads
      }

      // ── line builders (clean rect grids, no diagonals) ──────────────────────
      const V = (x: number, y: number, z: number) => new T.Vector3(x, y, z);
      const addPlaneGrid = (
        pts: THREE.Vector3[],
        center: THREE.Vector3,
        u: THREE.Vector3, // half-extent vector
        v: THREE.Vector3, // half-extent vector
        nu: number,
        nv: number,
      ) => {
        for (let i = 0; i <= nu; i++) {
          const t = -1 + (2 * i) / nu;
          const c = center.clone().addScaledVector(u, t);
          pts.push(c.clone().sub(v), c.clone().add(v));
        }
        for (let j = 0; j <= nv; j++) {
          const s = -1 + (2 * j) / nv;
          const c = center.clone().addScaledVector(v, s);
          pts.push(c.clone().sub(u), c.clone().add(u));
        }
      };
      const addBoxGrid = (
        pts: THREE.Vector3[],
        c: THREE.Vector3,
        hx: number,
        hy: number,
        hz: number,
        nx: number,
        ny: number,
        nz: number,
      ) => {
        const ex = V(hx, 0, 0),
          ey = V(0, hy, 0),
          ez = V(0, 0, hz);
        addPlaneGrid(pts, c.clone().add(ez), ex, ey, nx, ny);
        addPlaneGrid(pts, c.clone().sub(ez), ex, ey, nx, ny);
        addPlaneGrid(pts, c.clone().add(ex), ez, ey, nz, ny);
        addPlaneGrid(pts, c.clone().sub(ex), ez, ey, nz, ny);
        addPlaneGrid(pts, c.clone().add(ey), ex, ez, nx, nz);
        addPlaneGrid(pts, c.clone().sub(ey), ex, ez, nx, nz);
      };

      let patchCells: { key: string; geo: THREE.BufferGeometry }[] = [];

      if (form === "globe") {
        // Fewer longitudes than latitudes → wider-than-tall (rectangular) patches.
        const R = 1,
          LON = 16,
          LAT = 10;
        const dLon = (Math.PI * 2) / LON,
          dLat = Math.PI / LAT;
        const P = (lat: number, lon: number, r = R) =>
          V(
            Math.cos(lat) * Math.sin(lon),
            Math.sin(lat),
            Math.cos(lat) * Math.cos(lon),
          ).multiplyScalar(r);
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i < LON; i++) {
          const lon = i * dLon;
          for (let s = 0; s < 48; s++)
            pts.push(
              P(-Math.PI / 2 + (s / 48) * Math.PI, lon),
              P(-Math.PI / 2 + ((s + 1) / 48) * Math.PI, lon),
            );
        }
        for (let j = 1; j < LAT; j++) {
          const lat = -Math.PI / 2 + j * dLat;
          for (let s = 0; s < 72; s++)
            pts.push(P(lat, (s / 72) * Math.PI * 2), P(lat, ((s + 1) / 72) * Math.PI * 2));
        }
        const lineGeo = new T.BufferGeometry().setFromPoints(pts);
        geoms.push(lineGeo);
        const lines = new T.LineSegments(lineGeo, lineMat);
        lines.renderOrder = 1;
        root.add(lines);
        addOccluder(new T.SphereGeometry(R * 0.992, 48, 32)); // --bg water backdrop + back-line hider
        if (landMat && globeTex) {
          // Continents on a sphere just outside the lines (R*1.002) so opaque land covers the grid and
          // transparent ocean lets it show through. renderOrder 2 keeps it above the lines.
          const landGeo = new T.SphereGeometry(R * 1.002, 48, 32);
          geoms.push(landGeo);
          const landMesh = new T.Mesh(landGeo, landMat);
          landMesh.renderOrder = 2;
          root.add(landMesh);
        }

        if (patches) {
          const cellGeom = (i: number, j: number) => {
            const n = 5,
              lon0 = i * dLon,
              lat0 = -Math.PI / 2 + j * dLat;
            const pos: number[] = [],
              uv: number[] = [],
              idx: number[] = [];
            for (let b = 0; b <= n; b++)
              for (let a = 0; a <= n; a++) {
                const u = a / n,
                  vv = b / n;
                const p = P(lat0 + vv * dLat, lon0 + u * dLon, R * 1.004);
                pos.push(p.x, p.y, p.z);
                uv.push(u, vv);
              }
            for (let b = 0; b < n; b++)
              for (let a = 0; a < n; a++) {
                const p0 = b * (n + 1) + a;
                idx.push(p0, p0 + (n + 1), p0 + 1, p0 + 1, p0 + (n + 1), p0 + (n + 1) + 1);
              }
            const g = new T.BufferGeometry();
            g.setAttribute("position", new T.Float32BufferAttribute(pos, 3));
            g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
            g.setIndex(idx);
            return g;
          };
          for (let j = 1; j < LAT - 1; j++)
            for (let i = 0; i < LON; i++) {
              const g = cellGeom(i, j);
              geoms.push(g);
              patchCells.push({ key: `${i}-${j}`, geo: g });
            }
        }
      } else if (form === "computer") {
        // Monitor: a gridded screen slab on a neck + base.
        const pts: THREE.Vector3[] = [];
        const sw = 1.5,
          sh = 0.96,
          sd = 0.07;
        addBoxGrid(pts, V(0, 0.34, 0), sw / 2, sh / 2, sd / 2, 8, 5, 1);
        addBoxGrid(pts, V(0, -0.34, 0), 0.07, 0.22, 0.07, 1, 2, 1); // neck
        addBoxGrid(pts, V(0, -0.62, 0), 0.42, 0.04, 0.26, 3, 1, 2); // base
        const lineGeo = new T.BufferGeometry().setFromPoints(pts);
        geoms.push(lineGeo);
        const lines = new T.LineSegments(lineGeo, lineMat);
        lines.renderOrder = 1;
        root.add(lines);
        addOccluder(new T.BoxGeometry(sw * 0.985, sh * 0.985, sd * 0.9).translate(0, 0.34, 0));
        addOccluder(new T.BoxGeometry(0.13, 0.42, 0.13).translate(0, -0.34, 0));
        addOccluder(new T.BoxGeometry(0.82, 0.07, 0.5).translate(0, -0.62, 0));
      } else {
        // Robot: gridded torso + boxy limbs + a small lat/long head.
        const pts: THREE.Vector3[] = [];
        addBoxGrid(pts, V(0, 0.18, 0), 0.26, 0.32, 0.15, 3, 3, 1); // torso
        addBoxGrid(pts, V(-0.4, 0.12, 0), 0.08, 0.3, 0.08, 1, 3, 1); // left arm
        addBoxGrid(pts, V(0.4, 0.12, 0), 0.08, 0.3, 0.08, 1, 3, 1); // right arm
        addBoxGrid(pts, V(-0.15, -0.42, 0), 0.09, 0.3, 0.09, 1, 3, 1); // left leg
        addBoxGrid(pts, V(0.15, -0.42, 0), 0.09, 0.3, 0.09, 1, 3, 1); // right leg
        // head — lat/long sphere
        const hr = 0.2,
          hc = V(0, 0.66, 0);
        const HP = (lat: number, lon: number, r = hr) =>
          hc
            .clone()
            .add(
              V(
                Math.cos(lat) * Math.sin(lon),
                Math.sin(lat),
                Math.cos(lat) * Math.cos(lon),
              ).multiplyScalar(r),
            );
        for (let i = 0; i < 10; i++) {
          const lon = (i / 10) * Math.PI * 2;
          for (let s = 0; s < 16; s++)
            pts.push(
              HP(-Math.PI / 2 + (s / 16) * Math.PI, lon),
              HP(-Math.PI / 2 + ((s + 1) / 16) * Math.PI, lon),
            );
        }
        for (let j = 1; j < 6; j++) {
          const lat = -Math.PI / 2 + (j / 6) * Math.PI;
          for (let s = 0; s < 20; s++)
            pts.push(HP(lat, (s / 20) * Math.PI * 2), HP(lat, ((s + 1) / 20) * Math.PI * 2));
        }
        const lineGeo = new T.BufferGeometry().setFromPoints(pts);
        geoms.push(lineGeo);
        const lines = new T.LineSegments(lineGeo, lineMat);
        lines.renderOrder = 1;
        root.add(lines);
        const occBox = (w: number, h: number, d: number, x: number, y: number) =>
          addOccluder(new T.BoxGeometry(w, h, d).translate(x, y, 0));
        occBox(0.5, 0.62, 0.28, 0, 0.18);
        occBox(0.15, 0.58, 0.15, -0.4, 0.12);
        occBox(0.15, 0.58, 0.15, 0.4, 0.12);
        occBox(0.17, 0.58, 0.17, -0.15, -0.42);
        occBox(0.17, 0.58, 0.17, 0.15, -0.42);
        addOccluder(new T.SphereGeometry(hr * 0.96, 24, 16).translate(0, 0.66, 0));
      }

      // ── globe photo patches: a living field at ~30–50% coverage ──────────────
      // Fully opaque at rest (they fade in/out at the edges of their lifecycle, but hold solid).
      const MAX_OPACITY = 1;
      const live = form === "globe" && patches && !!liveTiles;
      const occupied = new Set<string>();
      type Slot = {
        mesh: THREE.Mesh;
        phase: "idle" | "in" | "hold" | "out";
        t0: number;
        dIn: number;
        dHold: number;
        dOut: number;
        nextAt: number;
        cellKey: string | null;
        // Live mode: this slot owns a texture backed by an <img> whose src we swap to its assigned
        // stream's latest frame, so the patch shows moving footage.
        streamIdx: number;
        lastUrl: string | null;
        liveTex?: THREE.Texture;
        liveImg?: HTMLImageElement;
      };
      const slots: Slot[] = [];
      let textures: THREE.Texture[] = [];
      const usable = patchCells.length;
      // Coverage drifts between 30% and 50% of the patches.
      const MIN_ACTIVE = Math.max(3, Math.round(0.3 * usable));
      const MAX_ACTIVE = Math.max(MIN_ACTIVE + 1, Math.round(0.5 * usable));
      let targetActive = rand(MIN_ACTIVE, MAX_ACTIVE);
      let retargetAt = 0;
      const activeCount = () => {
        let n = 0;
        for (const s of slots) if (s.phase !== "idle") n++;
        return n;
      };

      if (form === "globe" && patches && usable) {
        // Static photo mode preloads shared textures; live mode gives each slot its own swappable one.
        if (!live) {
          const loader = new T.TextureLoader();
          textures = tiles.map((src) => {
            const tx = loader.load(src);
            tx.colorSpace = T.SRGBColorSpace;
            return tx;
          });
        }
        for (let k = 0; k < MAX_ACTIVE; k++) {
          const mat = new T.MeshBasicMaterial({
            transparent: true,
            opacity: 0,
            depthWrite: false,
            side: T.DoubleSide,
            toneMapped: false,
          });
          const mesh = new T.Mesh(patchCells[0]!.geo, mat);
          mesh.renderOrder = 3; // above the continents (renderOrder 2) and the lines
          mesh.visible = false;
          root.add(mesh);
          const slot: Slot = {
            mesh,
            phase: "idle",
            t0: 0,
            dIn: 1,
            dHold: 3,
            dOut: 1,
            nextAt: 0,
            cellKey: null,
            streamIdx: 0,
            lastUrl: null,
          };
          if (live) {
            const img = new Image();
            img.crossOrigin = "anonymous"; // R2 frame URLs are CORS-clean; required for WebGL textures
            const tx = new T.Texture(img);
            tx.colorSpace = T.SRGBColorSpace;
            img.onload = () => {
              tx.needsUpdate = true;
            };
            slot.liveImg = img;
            slot.liveTex = tx;
          }
          slots.push(slot);
        }
      }

      // Indices of streams that currently have a frame to show (live mode only).
      const validFeeds = () => {
        const urls = liveTiles!();
        const out: number[] = [];
        for (let i = 0; i < urls.length; i++) if (urls[i]) out.push(i);
        return out;
      };

      const activate = (slot: Slot, now: number) => {
        // Live mode: don't light up a patch until there's real footage to put on it.
        let feeds: number[] = [];
        if (live) {
          feeds = validFeeds();
          if (!feeds.length) return;
        }
        let cell: { key: string; geo: THREE.BufferGeometry } | null = null;
        for (let tries = 0; tries < 12; tries++) {
          const c = patchCells[(Math.random() * patchCells.length) | 0];
          if (c && !occupied.has(c.key)) {
            cell = c;
            break;
          }
        }
        if (!cell) return;
        occupied.add(cell.key);
        slot.cellKey = cell.key;
        slot.mesh.geometry = cell.geo;
        const mat = slot.mesh.material as THREE.MeshBasicMaterial;
        if (live) {
          slot.streamIdx = feeds[(Math.random() * feeds.length) | 0]!;
          const url = liveTiles!()[slot.streamIdx] ?? null;
          if (url && url !== slot.lastUrl) {
            slot.lastUrl = url;
            slot.liveImg!.src = url;
          }
          mat.map = slot.liveTex!;
        } else {
          const tex = textures[(Math.random() * textures.length) | 0];
          if (tex) mat.map = tex;
        }
        mat.needsUpdate = true;
        slot.mesh.visible = true;
        slot.phase = "in";
        slot.t0 = now;
        slot.dIn = rand(0.7, 1.1);
        slot.dHold = rand(3.5, 7.5);
        slot.dOut = rand(0.8, 1.3);
        if (reduce) {
          mat.opacity = MAX_OPACITY;
          slot.phase = "hold";
          slot.dHold = Infinity;
        }
      };
      const release = (slot: Slot, now: number) => {
        if (slot.cellKey) occupied.delete(slot.cellKey);
        slot.cellKey = null;
        slot.phase = "idle";
        slot.mesh.visible = false;
        (slot.mesh.material as THREE.MeshBasicMaterial).opacity = 0;
        slot.nextAt = now + rand(0.3, 2.2);
      };

      // Start already at equilibrium: pre-fill ~targetActive patches, each at a random age/phase so
      // the field looks like it's been running for a while, not empty-then-filling on load.
      {
        const initN = Math.min(slots.length, Math.round(targetActive));
        for (let k = 0; k < initN; k++) {
          const slot = slots[k]!;
          activate(slot, 0);
          if (slot.phase === "idle") continue;
          const mat = slot.mesh.material as THREE.MeshBasicMaterial;
          if (reduce) continue; // reduce-motion: leave at a full-opacity static hold
          const r = Math.random();
          if (r < 0.78) {
            slot.phase = "hold";
            slot.t0 = -rand(0, slot.dHold);
            mat.opacity = MAX_OPACITY;
          } else if (r < 0.9) {
            const a = Math.random();
            slot.phase = "in";
            slot.t0 = -a * slot.dIn;
            mat.opacity = smoothstep(a) * MAX_OPACITY;
          } else {
            const a = Math.random();
            slot.phase = "out";
            slot.t0 = -a * slot.dOut;
            mat.opacity = (1 - smoothstep(a)) * MAX_OPACITY;
          }
        }
      }

      const updateSlots = (now: number) => {
        if (now >= retargetAt) {
          targetActive = rand(MIN_ACTIVE, MAX_ACTIVE);
          retargetAt = now + rand(3, 8);
        }
        let active = activeCount();
        for (const slot of slots) {
          const mat = slot.mesh.material as THREE.MeshBasicMaterial;
          if (slot.phase === "idle") {
            if (now >= slot.nextAt && active < targetActive) {
              activate(slot, now);
              if (slot.phase !== "idle") active++;
            }
          } else if (slot.phase === "in") {
            const a = (now - slot.t0) / slot.dIn;
            mat.opacity = smoothstep(a) * MAX_OPACITY;
            if (a >= 1) {
              slot.phase = "hold";
              slot.t0 = now;
            }
          } else if (slot.phase === "hold") {
            if (now - slot.t0 >= slot.dHold) {
              slot.phase = "out";
              slot.t0 = now;
            }
          } else if (slot.phase === "out") {
            const a = (now - slot.t0) / slot.dOut;
            mat.opacity = (1 - smoothstep(a)) * MAX_OPACITY;
            if (a >= 1) {
              release(slot, now);
              active--;
            }
          }
        }
      };

      const themeObs = new MutationObserver(() => {
        readColors();
        lineMat.color.copy(lineColor);
        occMat.color.copy(bgColor);
        paintGlobe(); // re-tint continents/water for the new theme
      });
      themeObs.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "data-theme", "style"],
      });

      const ro = new ResizeObserver(() => {
        size = sizeOf();
        renderer.setSize(size, size, false);
      });
      ro.observe(container);

      // Only animate while on screen.
      let onScreen = true;
      const io = new IntersectionObserver(
        (entries) => {
          const e = entries[0];
          onScreen = !!e?.isIntersecting;
          if (onScreen && !raf) loop();
        },
        { threshold: 0.05 },
      );
      io.observe(container);

      const clock = new T.Clock();
      // …and the matching per-instance speed jitter (±~18%) for the intentional desync noted above.
      const speed = (form === "globe" ? 0.12 : 0.16) * (spin ? 1 : 0) * rand(0.82, 1.18);
      let lastLiveRefresh = 0;
      let lastRender = 0;
      let inputPriorityUntil = 0;
      const prioritizeInput = () => {
        inputPriorityUntil = performance.now() + 180;
      };
      window.addEventListener("scroll", prioritizeInput, { passive: true });
      window.addEventListener("wheel", prioritizeInput, { passive: true });
      window.addEventListener("touchmove", prioritizeInput, { passive: true });
      const loop = (timestamp = performance.now()) => {
        if (disposed || !onScreen) {
          raf = 0;
          return;
        }
        raf = requestAnimationFrame(loop);
        // A cached WebGL frame scrolls for free. Never redraw it while the browser is servicing input,
        // and cap ambient rendering at 30fps—the sculpture moves too slowly to benefit from 60.
        if (timestamp < inputPriorityUntil || timestamp - lastRender < 1000 / 30) return;
        lastRender = timestamp;
        const dt = clock.getDelta();
        const now = clock.elapsedTime;
        if (!reduce && spin) root.rotation.y += dt * speed;
        if (slots.length) updateSlots(now);
        // Pull the newest frame for each active patch's stream a few times a second → moving clips.
        if (live && now - lastLiveRefresh > 0.3) {
          lastLiveRefresh = now;
          const urls = liveTiles!();
          for (const s of slots) {
            if (s.phase === "idle") continue;
            const url = urls[s.streamIdx] ?? null;
            if (url && url !== s.lastUrl) {
              s.lastUrl = url;
              s.liveImg!.src = url;
            }
          }
        }
        renderer.render(scene, camera);
      };
      // one synchronous render so first paint is correct even if it starts off-screen
      renderer.render(scene, camera);
      loop();

      cleanup = () => {
        window.removeEventListener("scroll", prioritizeInput);
        window.removeEventListener("wheel", prioritizeInput);
        window.removeEventListener("touchmove", prioritizeInput);
        cancelAnimationFrame(raf);
        themeObs.disconnect();
        ro.disconnect();
        io.disconnect();
        textures.forEach((t) => t.dispose());
        geoms.forEach((g) => g.dispose());
        lineMat.dispose();
        occMat.dispose();
        landMat?.dispose();
        globeTex?.dispose();
        slots.forEach((s) => {
          (s.mesh.material as THREE.Material).dispose();
          s.liveTex?.dispose();
        });
        renderer.dispose();
        el.remove();
      };
    })();

    return () => {
      disposed = true;
      cleanup();
    };
  }, [form, patches, spin, tiles, liveTiles]);

  // No fallback image: the canvas mounts and paints from the effect. WebGL-less clients see an empty
  // square (the motif is decorative), which is preferable to a static image flashing then fading.
  return <div ref={containerRef} className={cn("relative aspect-square w-full", className)} />;
}

export default WireForm;
