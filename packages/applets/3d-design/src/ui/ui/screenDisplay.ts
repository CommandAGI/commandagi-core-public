// @raw-canvas-ok: procedural Three.js CanvasTexture surface for 3D generic-computer monitor screens
/**
 * Live 3D Computaco computer screen textures for `generic-computer` units (docs/providers/computaco.md).
 *
 * A `generic-computer` unit's GLB has a `generic-computer-screen` mesh (531.3 × 298.9 mm active panel facing -Y,
 * scripts/workbench/cad/generators.py#generic_computer) plus static placeholder `generic-computer-window` and
 * `generic-computer-bar` meshes. This module:
 *   1. Renders crisp, era-authentic simulated ComputerWorld desktops (`1980s` phosphor CRT ledger/terminal through
 *      `2026` CommandAGI/Computatrum multi-agent workspace with live Corporate/Factory OEE telemetry),
 *   2. Applies the texture to a unit's `generic-computer-screen` mesh with planar panel UVs and emissive display glow
 *      while hiding the static placeholder window/bar overlays, and
 *   3. Updates any screen mesh in place from a live Computaco `computer-use` frame (`updateComputerScreenFrame`).
 */
import * as THREE from "three";

export type OfficeEra = "1980s" | "1990s" | "2000s" | "2010s" | "2020s" | "2026";

export interface OfficeScreenTelemetry {
  deep_work_share?: number;
  decision_latency_h?: number;
  eco_backlog?: number;
  plant_oee?: number;
  units_per_day?: number;
  monthly_revenue_kusd?: number;
  operating_margin_pct?: number;
  sla_on_time_pct?: number;
  agent_assist?: number;
  active_agents?: number;
}

export interface ScreenPalette {
  era: OfficeEra;
  bg: string;
  chrome: string;
  accent: string;
  text: string;
  muted: string;
  glow: string;
  emissiveIntensity: number;
}

export interface ScreenRenderOptions {
  width?: number;
  height?: number;
  canvas?: HTMLCanvasElement | OffscreenCanvas;
}

export interface ApplyScreenOptions {
  era?: OfficeEra | string;
  role?: string;
  telemetry?: OfficeScreenTelemetry;
  width?: number;
  height?: number;
  /** Optional live frame image/texture; when provided, overrides the era desktop canvas. */
  liveFrame?: ComputerScreenFrameSource;
}

export type ComputerScreenFrameSource =
  | HTMLImageElement
  | HTMLCanvasElement
  | ImageBitmap
  | OffscreenCanvas
  | THREE.Texture
  | { data: Uint8Array; width: number; height: number };

export interface AppliedScreenHandle {
  era: OfficeEra;
  role: string;
  screenMeshes: THREE.Mesh[];
  hiddenPlaceholders: THREE.Object3D[];
  texture: THREE.Texture;
  materials: THREE.MeshStandardMaterial[];
  dispose: () => void;
}

const DEFAULT_WIDTH = 512;
const DEFAULT_HEIGHT = 288;

export const ERA_PALETTES: Readonly<Record<OfficeEra, ScreenPalette>> = Object.freeze({
  "1980s": {
    era: "1980s",
    bg: "#07180c",
    chrome: "#0e2c15",
    accent: "#38ff7a",
    text: "#7dff9c",
    muted: "#2ca855",
    glow: "#2dff6f",
    emissiveIntensity: 0.85,
  },
  "1990s": {
    era: "1990s",
    bg: "#008080",
    chrome: "#c0c0c0",
    accent: "#000080",
    text: "#111111",
    muted: "#585858",
    glow: "#d8f2f2",
    emissiveIntensity: 0.65,
  },
  "2000s": {
    era: "2000s",
    bg: "#d8e4f5",
    chrome: "#245edc",
    accent: "#3a81f3",
    text: "#142033",
    muted: "#4f627d",
    glow: "#e6f0ff",
    emissiveIntensity: 0.68,
  },
  "2010s": {
    era: "2010s",
    bg: "#1b1e2b",
    chrome: "#262b3d",
    accent: "#60a5fa",
    text: "#e2e8f0",
    muted: "#94a3b8",
    glow: "#c7dbff",
    emissiveIntensity: 0.72,
  },
  "2020s": {
    era: "2020s",
    bg: "#0f172a",
    chrome: "#1e293b",
    accent: "#38bdf8",
    text: "#f8fafc",
    muted: "#94a3b8",
    glow: "#d5ecff",
    emissiveIntensity: 0.75,
  },
  "2026": {
    era: "2026",
    bg: "#070b14",
    chrome: "#111827",
    accent: "#22d3ee",
    text: "#f1f5f9",
    muted: "#94a3b8",
    glow: "#a5f3fc",
    emissiveIntensity: 0.82,
  },
});

/** Normalize any era label or file/unit string into a supported computerized office era. */
export function inferOfficeEra(source?: string | null): OfficeEra {
  const s = String(source ?? "").toLowerCase();
  if (s.includes("1980")) return "1980s";
  if (s.includes("1990")) return "1990s";
  if (s.includes("2000")) return "2000s";
  if (s.includes("2010")) return "2010s";
  if (s.includes("2020")) return "2020s";
  return "2026";
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  const n = Number.parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function createCanvas2D(width: number, height: number, provided?: HTMLCanvasElement | OffscreenCanvas): { canvas: HTMLCanvasElement | OffscreenCanvas; ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D } | null {
  if (provided) {
    provided.width = width;
    provided.height = height;
    const ctx = provided.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    return ctx ? { canvas: provided, ctx } : null;
  }
  if (typeof document !== "undefined" && typeof document.createElement === "function") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (ctx) return { canvas, ctx };
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (ctx) return { canvas, ctx };
  }
  return null;
}

/**
 * Pure RGBA pixel renderer for era-authentic ComputerWorld desktops.
 * Works identically in browser and headless Node environments with zero DOM dependency.
 */
export function renderEraScreenPixels(
  eraInput: OfficeEra | string,
  role = "Workstation",
  telemetry: OfficeScreenTelemetry = {},
  width = DEFAULT_WIDTH,
  height = DEFAULT_HEIGHT,
): { data: Uint8Array; width: number; height: number; palette: ScreenPalette } {
  const era = inferOfficeEra(eraInput);
  const palette = ERA_PALETTES[era];
  const data = new Uint8Array(width * height * 4);
  const bg = parseHexRgb(palette.bg);
  const chrome = parseHexRgb(palette.chrome);
  const accent = parseHexRgb(palette.accent);
  const text = parseHexRgb(palette.text);
  const muted = parseHexRgb(palette.muted);

  const fillRect = (x0: number, y0: number, w: number, h: number, rgb: [number, number, number], alpha = 1) => {
    const ix0 = Math.max(0, Math.floor(x0));
    const iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(width, Math.ceil(x0 + w));
    const iy1 = Math.min(height, Math.ceil(y0 + h));
    for (let y = iy0; y < iy1; y++) {
      for (let x = ix0; x < ix1; x++) {
        const idx = (y * width + x) * 4;
        if (alpha >= 0.999) {
          data[idx] = rgb[0];
          data[idx + 1] = rgb[1];
          data[idx + 2] = rgb[2];
          data[idx + 3] = 255;
        } else {
          const inv = 1 - alpha;
          data[idx] = Math.round(data[idx]! * inv + rgb[0] * alpha);
          data[idx + 1] = Math.round(data[idx + 1]! * inv + rgb[1] * alpha);
          data[idx + 2] = Math.round(data[idx + 2]! * inv + rgb[2] * alpha);
          data[idx + 3] = 255;
        }
      }
    }
  };

  // Base background
  fillRect(0, 0, width, height, bg);

  // Top bar & bottom taskbar
  const topH = Math.max(12, Math.round(height * 0.08));
  const botH = Math.max(14, Math.round(height * 0.09));
  fillRect(0, 0, width, topH, chrome);
  fillRect(0, height - botH, width, botH, chrome);
  fillRect(0, topH, width, 2, accent);

  // Role seed for subtle per-workstation variation
  let seed = 0;
  for (let i = 0; i < role.length; i++) seed = (seed * 31 + role.charCodeAt(i)) >>> 0;
  const oee = Math.max(0.25, Math.min(0.98, telemetry.plant_oee ?? (era === "2026" ? 0.87 : era === "2020s" ? 0.78 : era === "1980s" ? 0.52 : 0.68)));
  const deepWork = Math.max(0.15, Math.min(0.95, telemetry.deep_work_share ?? (era === "2026" ? 0.76 : 0.52)));

  if (era === "1980s") {
    // Phosphor CRT ledger grid + terminal prompt + scanlines
    fillRect(Math.round(width * 0.04), Math.round(height * 0.14), Math.round(width * 0.92), Math.round(height * 0.72), chrome, 0.45);
    for (let r = 0; r < 9; r++) {
      const y = Math.round(height * (0.19 + r * 0.07));
      fillRect(Math.round(width * 0.06), y, Math.round(width * 0.88), 1, muted, 0.55);
      const barW = Math.round(width * (0.14 + (((seed + r * 17) % 35) / 100)));
      fillRect(Math.round(width * 0.08), y + 4, barW, 5, r === 0 ? accent : text);
      fillRect(Math.round(width * 0.62), y + 4, Math.round(width * 0.22), 5, accent, 0.7);
    }
    // Scanlines
    for (let y = 0; y < height; y += 3) {
      fillRect(0, y, width, 1, [0, 0, 0], 0.22);
    }
  } else if (era === "1990s" || era === "2000s") {
    // Classic windowed ERP + spreadsheet panes
    const wx = Math.round(width * 0.06), wy = Math.round(height * 0.13);
    const ww = Math.round(width * 0.62), wh = Math.round(height * 0.68);
    fillRect(wx, wy, ww, wh, [242, 244, 248]);
    fillRect(wx, wy, ww, Math.round(height * 0.07), accent);
    for (let r = 0; r < 8; r++) {
      const ry = wy + Math.round(height * (0.11 + r * 0.065));
      fillRect(wx + 8, ry, ww - 16, 1, muted, 0.35);
      fillRect(wx + 10, ry + 4, Math.round((ww - 24) * (0.35 + ((seed + r * 13) % 45) / 100)), 6, r % 2 ? text : accent, 0.75);
    }
    // Side inbox / ERP status panel
    const sx = Math.round(width * 0.71), sw = Math.round(width * 0.24);
    fillRect(sx, wy + 12, sw, Math.round(height * 0.62), [232, 236, 244]);
    fillRect(sx, wy + 12, sw, Math.round(height * 0.06), accent);
    fillRect(sx + 8, wy + Math.round(height * 0.22), Math.round((sw - 16) * oee), 12, accent);
    fillRect(sx + 8, wy + Math.round(height * 0.34), Math.round((sw - 16) * deepWork), 12, [46, 160, 67]);
  } else {
    // 2010s / 2020s / 2026 dark workspace: IDE / Kanban / Multi-Agent Computaco Command Console
    const pad = Math.round(width * 0.03);
    const leftW = Math.round(width * 0.56);
    const rightX = pad * 2 + leftW;
    const rightW = width - rightX - pad;
    const bodyY = topH + pad;
    const bodyH = height - topH - botH - pad * 2;

    // Main workspace panel (code / agent stream)
    fillRect(pad, bodyY, leftW, bodyH, chrome);
    for (let line = 0; line < 11; line++) {
      const ly = bodyY + 12 + line * Math.max(10, Math.floor((bodyH - 20) / 11));
      const indent = (line % 4) * 10;
      const lw = Math.round((leftW - 36 - indent) * (0.35 + (((seed + line * 29) % 58) / 100)));
      const col: [number, number, number] = line % 4 === 0 ? accent : line % 3 === 0 ? [52, 211, 153] : text;
      fillRect(pad + 12 + indent, ly, Math.max(16, lw), 5, col, line % 4 === 0 ? 0.95 : 0.75);
    }

    // Right telemetry cards (OEE, Deep Work, Agent Activity)
    fillRect(rightX, bodyY, rightW, Math.round(bodyH * 0.46), chrome);
    fillRect(rightX, bodyY + Math.round(bodyH * 0.52), rightW, Math.round(bodyH * 0.48), chrome);

    // Live gauge bars
    const gx = rightX + 10;
    const gw = rightW - 20;
    fillRect(gx, bodyY + 18, gw, 10, bg);
    fillRect(gx, bodyY + 18, Math.round(gw * oee), 10, [16, 185, 129]);
    fillRect(gx, bodyY + 42, gw, 10, bg);
    fillRect(gx, bodyY + 42, Math.round(gw * deepWork), 10, accent);

    // Sparkline bars in lower-right card
    const card2Y = bodyY + Math.round(bodyH * 0.52);
    const card2H = Math.round(bodyH * 0.48);
    const bars = 8;
    const barGap = 4;
    const barW = Math.max(4, Math.floor((gw - barGap * (bars - 1)) / bars));
    for (let b = 0; b < bars; b++) {
      const frac = 0.25 + 0.65 * Math.min(1, (b / (bars - 1)) * oee + 0.15);
      const bh = Math.round((card2H - 22) * frac);
      fillRect(gx + b * (barW + barGap), card2Y + card2H - 10 - bh, barW, bh, b === bars - 1 ? [16, 185, 129] : accent);
    }
  }

  return { data, width, height, palette };
}

/**
 * Render an era-authentic glowing simulated ComputerWorld desktop onto a 2D canvas.
 * Returns the canvas when a 2D canvas context is available, or `null` in canvas-less Node runtimes.
 */
export function renderEraScreenCanvas(
  eraInput: OfficeEra | string,
  role = "Workstation",
  telemetry: OfficeScreenTelemetry = {},
  options: ScreenRenderOptions = {},
): HTMLCanvasElement | OffscreenCanvas | null {
  const width = options.width ?? DEFAULT_WIDTH;
  const height = options.height ?? DEFAULT_HEIGHT;
  const created = createCanvas2D(width, height, options.canvas);
  if (!created) return null;

  const { canvas, ctx } = created;
  const era = inferOfficeEra(eraInput);
  const p = ERA_PALETTES[era];

  ctx.fillStyle = p.bg;
  ctx.fillRect(0, 0, width, height);

  const topH = Math.round(height * 0.1);
  const botH = Math.round(height * 0.09);

  // Header & taskbar
  ctx.fillStyle = p.chrome;
  ctx.fillRect(0, 0, width, topH);
  ctx.fillRect(0, height - botH, width, botH);
  ctx.fillStyle = p.accent;
  ctx.fillRect(0, topH, width, 2);

  const oeePct = Math.round((telemetry.plant_oee ?? (era === "2026" ? 0.87 : era === "2020s" ? 0.78 : era === "1980s" ? 0.52 : 0.68)) * 100);
  const deepPct = Math.round((telemetry.deep_work_share ?? (era === "2026" ? 0.78 : 0.52)) * 100);
  const latencyH = (telemetry.decision_latency_h ?? (era === "2026" ? 1.4 : era === "1980s" ? 21.5 : 8.5)).toFixed(1);
  const revK = Math.round(telemetry.monthly_revenue_kusd ?? (era === "2026" ? 1140 : era === "1980s" ? 410 : 720));

  ctx.font = `bold ${Math.max(10, Math.round(height * 0.045))}px monospace`;
  ctx.fillStyle = era === "1990s" || era === "2000s" ? "#ffffff" : p.accent;
  const title = era === "2026"
    ? `COMPUTACO // ${role.toUpperCase()}`
    : era === "1980s"
      ? `COMPUTACO-DOS 3.3  ${role.toUpperCase()}`
      : `${era} DESKTOP — ${role}`;
  ctx.fillText(title, 12, Math.round(topH * 0.68));

  if (era === "1980s") {
    ctx.strokeStyle = p.muted;
    ctx.lineWidth = 1;
    ctx.strokeRect(14, topH + 12, width - 28, height - topH - botH - 24);
    ctx.fillStyle = p.text;
    ctx.font = `${Math.max(10, Math.round(height * 0.042))}px monospace`;
    const rows = [
      "A:\\LEDGER> RUN PLANT_SCHED.BAS",
      `PLANT OEE .......... ${oeePct}%`,
      `DEEP WORK .......... ${deepPct}%`,
      `SIGN-OFF LATENCY ... ${latencyH} HR`,
      `MONTHLY REV ........ $${revK}K`,
      "BATCH ERP SYNC ..... MANUAL TAPE",
      "READY _",
    ];
    rows.forEach((line, i) => {
      ctx.fillText(line, 24, topH + 34 + i * Math.round(height * 0.09));
    });
    // CRT scanlines
    ctx.fillStyle = "rgba(0, 0, 0, 0.2)";
    for (let y = 0; y < height; y += 3) ctx.fillRect(0, y, width, 1);
  } else if (era === "1990s" || era === "2000s") {
    const wx = 18, wy = topH + 14, ww = Math.round(width * 0.62), wh = height - topH - botH - 28;
    ctx.fillStyle = "#f4f6f9";
    ctx.fillRect(wx, wy, ww, wh);
    ctx.fillStyle = p.accent;
    ctx.fillRect(wx, wy, ww, 22);
    ctx.fillStyle = "#ffffff";
    ctx.font = `bold 11px sans-serif`;
    ctx.fillText(era === "1990s" ? "Enterprise ERP v4.2" : "Corporate Portal & CRM", wx + 8, wy + 15);
    ctx.fillStyle = p.text;
    ctx.font = `11px monospace`;
    const items = [
      `ECO Release Queue .... Active`,
      `Factory OEE .......... ${oeePct}%`,
      `Decision Latency ..... ${latencyH} h`,
      `Deep Work Share ...... ${deepPct}%`,
      `Revenue Run-Rate ..... $${revK}k/mo`,
    ];
    items.forEach((line, i) => ctx.fillText(line, wx + 10, wy + 44 + i * 24));

    const sx = wx + ww + 12, sw = width - sx - 18;
    ctx.fillStyle = "#e8edf5";
    ctx.fillRect(sx, wy, sw, wh);
    ctx.fillStyle = p.accent;
    ctx.fillRect(sx, wy, sw, 20);
    ctx.fillStyle = "#16a34a";
    ctx.fillRect(sx + 10, wy + 44, Math.round((sw - 20) * (oeePct / 100)), 14);
    ctx.fillStyle = p.accent;
    ctx.fillRect(sx + 10, wy + 72, Math.round((sw - 20) * (deepPct / 100)), 14);
  } else {
    // 2010s / 2020s / 2026 modern dark workspace
    const pad = 14;
    const leftW = Math.round(width * 0.56);
    const rightX = pad * 2 + leftW;
    const rightW = width - rightX - pad;
    const bodyY = topH + pad;
    const bodyH = height - topH - botH - pad * 2;

    ctx.fillStyle = p.chrome;
    ctx.fillRect(pad, bodyY, leftW, bodyH);
    ctx.fillRect(rightX, bodyY, rightW, Math.round(bodyH * 0.48));
    ctx.fillRect(rightX, bodyY + Math.round(bodyH * 0.53), rightW, Math.round(bodyH * 0.47));

    ctx.font = `11px monospace`;
    const lines = era === "2026"
      ? [
          "computaco.sim  [LIVE AGENT DESKTOP]",
          `> role: ${role}`,
          "> erp.dispatch --sync realtime",
          `> eco.latency: ${latencyH}h  backlog: ${(telemetry.eco_backlog ?? 4.2).toFixed(1)}`,
          `> agents.active: ${telemetry.active_agents ?? 4}  assist: ${(telemetry.agent_assist ?? 1.2).toFixed(1)}x`,
          "OK  factory work-order stream locked",
        ]
      : [
          `workspace // ${role}`,
          `sprint.velocity: +${Math.round(oeePct * 0.4)}%`,
          `deep_work: ${deepPct}%`,
          `latency: ${latencyH}h`,
          `plant_oee: ${oeePct}%`,
          `revenue: $${revK}k/mo`,
        ];
    lines.forEach((line, i) => {
      ctx.fillStyle = i === 0 ? p.accent : i === lines.length - 1 ? "#34d399" : p.text;
      ctx.fillText(line, pad + 10, bodyY + 24 + i * 26);
    });

    // Telemetry gauges
    ctx.fillStyle = p.muted;
    ctx.font = `bold 10px sans-serif`;
    ctx.fillText(`PLANT OEE  ${oeePct}%`, rightX + 10, bodyY + 18);
    ctx.fillStyle = p.bg;
    ctx.fillRect(rightX + 10, bodyY + 24, rightW - 20, 10);
    ctx.fillStyle = "#10b981";
    ctx.fillRect(rightX + 10, bodyY + 24, Math.round((rightW - 20) * (oeePct / 100)), 10);

    ctx.fillStyle = p.muted;
    ctx.fillText(`DEEP WORK  ${deepPct}%`, rightX + 10, bodyY + 52);
    ctx.fillStyle = p.bg;
    ctx.fillRect(rightX + 10, bodyY + 58, rightW - 20, 10);
    ctx.fillStyle = p.accent;
    ctx.fillRect(rightX + 10, bodyY + 58, Math.round((rightW - 20) * (deepPct / 100)), 10);

    // Revenue / Margin readout in lower card
    const c2Y = bodyY + Math.round(bodyH * 0.53);
    ctx.fillStyle = p.text;
    ctx.font = `bold 13px monospace`;
    ctx.fillText(`$${revK}k/mo`, rightX + 10, c2Y + 26);
    ctx.fillStyle = "#34d399";
    ctx.font = `11px monospace`;
    ctx.fillText(`SLA ${(telemetry.sla_on_time_pct ?? 94.5).toFixed(1)}%`, rightX + 10, c2Y + 46);
    ctx.fillText(`MGN ${(telemetry.operating_margin_pct ?? 28.4).toFixed(1)}%`, rightX + 10, c2Y + 64);
  }

  // Taskbar status text
  ctx.fillStyle = p.text;
  ctx.font = `10px monospace`;
  ctx.fillText(`COMPUTACO COMPUTERWORLD · ${era.toUpperCase()}`, 12, height - Math.round(botH * 0.3));
  return canvas;
}

/**
 * Create a Three.js texture for an era-authentic simulated ComputerWorld screen.
 * Uses `CanvasTexture` in browser contexts and `DataTexture` in headless Node environments.
 */
export function createComputerScreenTexture(opts: {
  era?: OfficeEra | string;
  role?: string;
  telemetry?: OfficeScreenTelemetry;
  width?: number;
  height?: number;
} = {}): THREE.Texture {
  const era = inferOfficeEra(opts.era);
  const role = opts.role ?? "Workstation";
  const width = opts.width ?? DEFAULT_WIDTH;
  const height = opts.height ?? DEFAULT_HEIGHT;
  const canvas = renderEraScreenCanvas(era, role, opts.telemetry, { width, height });
  if (canvas) {
    const tex = new THREE.CanvasTexture(canvas as HTMLCanvasElement);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.needsUpdate = true;
    return tex;
  }
  const { data } = renderEraScreenPixels(era, role, opts.telemetry, width, height);
  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.flipY = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Assign planar [0..1] × [0..1] UVs onto a `generic-computer-screen` BufferGeometry so an image/canvas maps
 * cleanly across the active 16:9 display panel (local X across width, local Z across height, facing -Y).
 */
export function ensureScreenPanelUvs(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = geometry.getAttribute("position");
  if (!pos || pos.count === 0) return geometry;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  const spanX = Math.max(1e-6, maxX - minX);
  const spanZ = Math.max(1e-6, maxZ - minZ);
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    // Panel faces -Y, so from the viewer looking toward +Y, +X is to the viewer's right (u = 0 -> 1).
    uv[i * 2] = (pos.getX(i) - minX) / spanX;
    uv[i * 2 + 1] = (pos.getZ(i) - minZ) / spanZ;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return geometry;
}

function textureFromSource(source: ComputerScreenFrameSource): THREE.Texture {
  if (source instanceof THREE.Texture) return source;
  if ("data" in source && source.data instanceof Uint8Array) {
    const tex = new THREE.DataTexture(source.data, source.width, source.height, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.flipY = true;
    tex.needsUpdate = true;
    return tex;
  }
  const tex = new THREE.Texture(source as HTMLImageElement);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Update a screen mesh (or all `generic-computer-screen` meshes under a unit root) with a live Computaco
 * `computer-use` screenshot frame. Disposes the previous dynamically owned screen texture automatically.
 */
export function updateComputerScreenFrame(
  target: THREE.Object3D,
  imageSource: ComputerScreenFrameSource,
): THREE.Texture {
  const nextTex = textureFromSource(imageSource);
  const ownsTexture = !(imageSource instanceof THREE.Texture);
  const meshes: THREE.Mesh[] = [];
  if ((target as THREE.Mesh).isMesh) {
    meshes.push(target as THREE.Mesh);
  } else {
    target.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && (m.name === "generic-computer-screen" || /computer-screen/i.test(m.name))) {
        meshes.push(m);
      }
    });
  }
  const oldTextures = new Set<THREE.Texture>();
  for (const mesh of meshes) {
    if (!mesh.geometry.getAttribute("uv")) {
      mesh.geometry = ensureScreenPanelUvs(mesh.geometry.clone());
    }
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (mat && mat.isMeshStandardMaterial) {
      if (mesh.userData.ownedScreenTexture instanceof THREE.Texture && mesh.userData.ownedScreenTexture !== nextTex) {
        oldTextures.add(mesh.userData.ownedScreenTexture);
      }
      mat.map = nextTex;
      mat.emissiveMap = nextTex;
      mat.emissive.set(0xffffff);
      mat.needsUpdate = true;
      mesh.userData.ownedScreenTexture = ownsTexture ? nextTex : null;
    }
  }
  for (const t of oldTextures) t.dispose();
  return nextTex;
}

/**
 * Apply an era-authentic simulated desktop or live Computaco frame texture to a `generic-computer` unit root.
 * Clones the screen geometry before writing planar UVs so shared template geometries remain untouched, and
 * hides the static `generic-computer-window` / `generic-computer-bar` placeholder overlays.
 */
export function applyComputerScreenTexture(
  root: THREE.Object3D,
  opts: ApplyScreenOptions = {},
): AppliedScreenHandle {
  const era = inferOfficeEra(opts.era);
  const role = opts.role ?? (root.name || "Workstation");
  const palette = ERA_PALETTES[era];
  const texture = opts.liveFrame
    ? textureFromSource(opts.liveFrame)
    : createComputerScreenTexture({
        era,
        role,
        telemetry: opts.telemetry,
        width: opts.width,
        height: opts.height,
      });

  const screenMeshes: THREE.Mesh[] = [];
  const hiddenPlaceholders: THREE.Object3D[] = [];
  const materials: THREE.MeshStandardMaterial[] = [];
  const clonedGeometries: THREE.BufferGeometry[] = [];

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name === "generic-computer-window" || mesh.name === "generic-computer-bar") {
      mesh.visible = false;
      hiddenPlaceholders.push(mesh);
      return;
    }
    if (mesh.name === "generic-computer-screen" || /computer-screen/i.test(mesh.name)) {
      const geom = ensureScreenPanelUvs(mesh.geometry.clone());
      clonedGeometries.push(geom);
      mesh.geometry = geom;
      const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: texture,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: texture,
        emissiveIntensity: palette.emissiveIntensity,
        roughness: 0.24,
        metalness: 0.04,
      });
      mesh.material = mat;
      mesh.userData.ownedScreenTexture = opts.liveFrame instanceof THREE.Texture ? null : texture;
      mesh.userData.screenEra = era;
      mesh.userData.screenRole = role;
      screenMeshes.push(mesh);
      materials.push(mat);
    }
  });

  return {
    era,
    role,
    screenMeshes,
    hiddenPlaceholders,
    texture,
    materials,
    dispose() {
      if (!(opts.liveFrame instanceof THREE.Texture)) texture.dispose();
      for (const m of materials) m.dispose();
      for (const g of clonedGeometries) g.dispose();
    },
  };
}
