// What the slicer says about a part besides its G-code: its stability warnings as codes, and the filament and time the
// G-code itself reports, with the share that goes to support. A slicer dry run is a machine-specific DFM check
// (docs/research/manufacturability.md § a spike: slicer dry runs); these are its findings.

// PrusaSlicer's print stability issues (SupportSpotsGenerator), by the title it prints.
const ISSUES = [
  ["floating-bridge-anchors", /floating bridge anchors/i],
  ["low-bed-adhesion", /low bed adhesion/i],
  ["loose-extrusions", /loose extrusions/i],
  ["long-bridging-extrusions", /long bridging extrusions/i],
  ["collapsing-overhang", /collapsing overhang/i],
  ["unstable-object", /unstable|object .*(?:may|could) (?:fall|tip|detach)/i],
];

/**
 * The slicer's stderr → [{ code, text }]: each issue PrusaSlicer names after "Detected print stability issues", and each
 * other `print warning:` line as code "unknown" with its text. The order is the slicer's; each code once.
 */
export function slicerWarnings(stderr) {
  const out = [];
  const seen = new Set();
  const add = (code, text) => {
    const key = code === "unknown" ? `${code}:${text}` : code;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ code, text });
  };
  const lines = String(stderr ?? "").split(/\r?\n/);
  let inIssues = false;
  for (const raw of lines) {
    const line = raw.replace(/^.*?print warning:\s*/i, "").trim();
    const isWarning = /print warning:/i.test(raw);
    if (/detected print stability issues/i.test(line)) {
      inIssues = true;
      continue;
    }
    if (!line) continue;
    // PrusaSlicer 2.9.2 names an object's issues on one line: "Floating bridge anchors, Loose extrusions".
    const hits = line.split(/\s*,\s*/).map((part) => [part, ISSUES.find(([, re]) => re.test(part))]).filter(([, hit]) => hit);
    if (hits.length) {
      for (const [part, [code]] of hits) add(code, part);
      continue;
    }
    // Advice lines under an issue ("Consider enabling supports.") belong to it; another warning starts a new block.
    if (isWarning) {
      inIssues = false;
      add("unknown", line);
    } else if (!inIssues && /warning/i.test(raw)) add("unknown", line);
  }
  return out;
}

/** "1h 2m 3s" (PrusaSlicer's estimate) → seconds. */
function seconds(text) {
  let s = 0;
  for (const [, n, u] of String(text).matchAll(/(\d+)\s*([dhms])/g)) s += Number(n) * { d: 86400, h: 3600, m: 60, s: 1 }[u];
  return s;
}

/**
 * The G-code's own summary → { filamentG, supportG, timeS }: the grams and the time PrusaSlicer writes at the end of
 * the file, and the grams extruded under `;TYPE:Support material` (and its interface), from the E moves. Null where the
 * G-code does not say.
 */
export function gcodeSummary(gcode) {
  const text = String(gcode ?? "");
  const tail = text.slice(-60000);
  const num = (re) => {
    const m = re.exec(tail);
    return m ? Number(m[1]) : null;
  };
  const filamentG = num(/^; (?:total )?filament used \[g\] = ([\d.]+)/m);
  const time = /^; estimated printing time \(normal mode\) = (.+)$/m.exec(tail);
  const diameter = num(/^; filament_diameter = ([\d.]+)/m) ?? 1.75;
  const density = num(/^; filament_density = ([\d.]+)/m);
  let relative = false;
  let e = 0;
  let support = false;
  let supportMm = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith(";TYPE:")) {
      support = /^;TYPE:Support material/.test(line);
      continue;
    }
    const code = line.split(";")[0].trim();
    if (!code) continue;
    if (code === "M83") relative = true;
    else if (code === "M82") relative = false;
    else if (/^G92\b/.test(code)) {
      const m = /\bE(-?[\d.]+)/.exec(code);
      if (m) e = Number(m[1]);
    } else if (/^G[0123]\b/.test(code)) {
      const m = /\bE(-?[\d.]+)/.exec(code);
      if (!m) continue;
      const d = relative ? Number(m[1]) : Number(m[1]) - e;
      if (!relative) e = Number(m[1]);
      // Only a move along X or Y lays filament; E alone is a retraction or its undo.
      if (support && d > 0 && /\b[XY]-?[\d.]/.test(code)) supportMm += d;
    }
  }
  const supportG = density === null ? null : Math.round(Math.PI * (diameter / 2) ** 2 * supportMm * density / 10) / 100;
  return { filamentG, supportG, timeS: time ? seconds(time[1]) : null };
}
