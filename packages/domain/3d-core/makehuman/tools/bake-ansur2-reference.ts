import { fetchReferenceBytes } from "../../transport/reference-http.js";
/**
 * OFFLINE BAKE — read ANSUR II's own published summary statistics out of NATICK/TR-15/007 and emit
 * `../ansur2-reference.ts`, the table every girth is scored against.
 *
 *   node --import tsx src/model/makehuman/tools/bake-ansur2-reference.ts \
 *       --out src/model/makehuman/ansur2-reference.ts
 *
 * WHY THE REPORT AND NOT THE CSV. The two public CSVs are 6,068 rows of per-subject measurements and
 * would let this file compute any statistic it liked. That is exactly the problem: a threshold computed
 * by the code it validates is not an anchor, and the repo has already been bitten by a number that was
 * self-consistent and wrong. The **printed table** in Gordon et al. (2014) is a value published by the
 * people who took the measurements, and it is what a girth is compared against here.
 *
 * The CSVs still have a job, and it is a control rather than a source: this baker fetches both, computes
 * mean / SD / all 25 percentiles per variable per sex, and **refuses to emit** unless they reproduce the
 * printed table. Two artefacts of one survey that disagree mean the bytes are not the data the report
 * describes, and nothing built on either would mean anything. Measured on 2026-08-27: worst mean Δ
 * 0.05 mm, worst SD Δ 0.05 mm — the printed resolution is 0.01 cm — and **all 950 percentiles exact**.
 * That agreement is also what verifies the PDF text extraction below, which is otherwise the least
 * trustworthy step in the chain.
 *
 * WHAT THIS FILE IS NOT. ANSUR II is a MEASUREMENT-PROTOCOL anchor, not a population model. See
 * `../ansur2.ts`, which owns that distinction and the join; this tool only transcribes.
 *
 * SOURCES, all three fetched over HTTPS from Penn State's OPEN Design Lab mirror of the Natick release:
 *
 *   - `ANSURII-TR15-007.pdf` — Gordon, Blackwell, Bradtmiller, Parham, Barrientos, Paquette, Corner et
 *     al., *2012 Anthropometric Survey of U.S. Army Personnel: Methods and Summary Statistics*,
 *     NATICK/TR-15/007. The printed table.
 *   - `ANSUR_II_MALE_Public.csv`, `ANSUR_II_FEMALE_Public.csv` — the two working databases, the control.
 *
 * `http://tools.openlab.psu.edu/publicData/...` — the scheme the landing page links — now answers 200
 * with an SPA's `index.html` for every path, so it is a silent wrong-bytes trap. **HTTPS** serves the
 * real files. This tool checks `content-type` and byte length rather than trusting the status code.
 */

import { writeFileSync } from "node:fs";
import { inflateRawSync, inflateSync } from "node:zlib";

const BASE = "https://tools.openlab.psu.edu/publicData";

/** The 18 published circumferences, plus stature — which is what separates a small body from a wrong one. */
const WANTED = [
  "ANKLE CIRCUMFERENCE",
  "BALL OF FOOT CIRCUMFERENCE",
  "BICEPS CIRCUMFERENCE, FLEXED",
  "BUTTOCK CIRCUMFERENCE",
  "CALF CIRCUMFERENCE",
  "CHEST CIRCUMFERENCE",
  "FOREARM CIRCUMFERENCE, FLEXED",
  "HAND CIRCUMFERENCE",
  "HEAD CIRCUMFERENCE",
  "HEEL-ANKLE CIRCUMFERENCE",
  "LOWER THIGH CIRCUMFERENCE",
  "NECK CIRCUMFERENCE",
  "NECK CIRCUMFERENCE, BASE",
  "SHOULDER CIRCUMFERENCE",
  "STATURE",
  "THIGH CIRCUMFERENCE",
  "VERTICAL TRUNK CIRCUMFERENCE (USA)",
  "WAIST CIRCUMFERENCE (OMPHALION)",
  "WRIST CIRCUMFERENCE",
] as const;

/** The CSV column each printed variable is stored under. Hand-written, then CHECKED by the control. */
const COLUMN: Record<string, string> = {
  "ANKLE CIRCUMFERENCE": "anklecircumference",
  "BALL OF FOOT CIRCUMFERENCE": "balloffootcircumference",
  "BICEPS CIRCUMFERENCE, FLEXED": "bicepscircumferenceflexed",
  "BUTTOCK CIRCUMFERENCE": "buttockcircumference",
  "CALF CIRCUMFERENCE": "calfcircumference",
  "CHEST CIRCUMFERENCE": "chestcircumference",
  "FOREARM CIRCUMFERENCE, FLEXED": "forearmcircumferenceflexed",
  "HAND CIRCUMFERENCE": "handcircumference",
  "HEAD CIRCUMFERENCE": "headcircumference",
  "HEEL-ANKLE CIRCUMFERENCE": "heelanklecircumference",
  "LOWER THIGH CIRCUMFERENCE": "lowerthighcircumference",
  "NECK CIRCUMFERENCE": "neckcircumference",
  "NECK CIRCUMFERENCE, BASE": "neckcircumferencebase",
  "SHOULDER CIRCUMFERENCE": "shouldercircumference",
  STATURE: "stature",
  "THIGH CIRCUMFERENCE": "thighcircumference",
  "VERTICAL TRUNK CIRCUMFERENCE (USA)": "verticaltrunkcircumferenceusa",
  "WAIST CIRCUMFERENCE (OMPHALION)": "waistcircumference",
  "WRIST CIRCUMFERENCE": "wristcircumference",
};

/** The id each variable gets in the emitted table — the CSV column, which is already a stable key. */
const PERCENTILE_LEVELS = [
  1, 2, 3, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 97, 98, 99,
];
const PERCENTILE_LABELS = [
  "1ST",
  "2ND",
  "3RD",
  "5TH",
  "10TH",
  "15TH",
  "20TH",
  "25TH",
  "30TH",
  "35TH",
  "40TH",
  "45TH",
  "50TH",
  "55TH",
  "60TH",
  "65TH",
  "70TH",
  "75TH",
  "80TH",
  "85TH",
  "90TH",
  "95TH",
  "97TH",
  "98TH",
  "99TH",
];

// -------------------------------------------------------------------------------------------------
// Fetch
// -------------------------------------------------------------------------------------------------


// -------------------------------------------------------------------------------------------------
// PDF text
// -------------------------------------------------------------------------------------------------

/**
 * Every text-showing operator in every Flate stream, concatenated.
 *
 * Deliberately crude: the numbers this pulls out are checked against the CSVs before anything is
 * emitted, so the extraction does not have to be trusted — it has to be checkable, and it is.
 */
function pdfText(buf: Buffer): string {
  const out: string[] = [];
  let i = 0;
  for (;;) {
    const s = buf.indexOf("stream", i);
    if (s < 0) break;
    let p = s + 6;
    if (buf[p] === 0x0d) p++;
    if (buf[p] === 0x0a) p++;
    const e = buf.indexOf("endstream", p);
    if (e < 0) break;
    i = e + 9;
    const raw = buf.subarray(p, e);
    let data: Buffer | null = null;
    for (const fn of [inflateSync, inflateRawSync]) {
      try {
        data = fn(raw);
        break;
      } catch {
        /* an image, a font, or a stream with no filter — not an error, just not text */
      }
    }
    if (!data) continue;
    const txt = data.toString("latin1");
    if (!/T[Jj]/.test(txt)) continue;
    out.push(showText(txt));
  }
  if (out.length === 0) throw new Error("no text streams — the PDF did not decode");
  return out.join("\n");
}

function unescape(s: string): string {
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (_m, g: string) => {
    const named: Record<string, string> = {
      n: "\n",
      r: "\r",
      t: "\t",
      b: "\b",
      f: "\f",
      "(": "(",
      ")": ")",
      "\\": "\\",
    };
    return named[g] ?? String.fromCharCode(parseInt(g, 8));
  });
}

/**
 * `Td`/`TD` are deliberately NOT treated as breaks.
 *
 * This report justifies prose by re-positioning mid-word, so a break on every `Td` splits "stylion"
 * into "sty lion" and "participant" into "par ticipant" — in the protocol descriptions, which are the
 * load-bearing half of the join. Dropping them costs nothing on the numeric tables: the control still
 * reports all 950 percentiles exact, which is what says the two readings are equivalent for numbers and
 * only one of them is readable for text.
 */
function showText(content: string): string {
  let res = "";
  const re = /\[((?:[^\[\]\\]|\\.)*)\]\s*TJ|\(((?:[^()\\]|\\.)*)\)\s*Tj|\bT\*|\bET\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content))) {
    if (m[1] !== undefined) {
      const sub = /\(((?:[^()\\]|\\.)*)\)|(-?\d+(?:\.\d+)?)/g;
      let n: RegExpExecArray | null;
      while ((n = sub.exec(m[1]))) {
        if (n[1] !== undefined) res += unescape(n[1]);
        // A big negative kern is a word space in a TJ array; a small one is tracking.
        else if (Number(n[2]) < -150) res += " ";
      }
    } else if (m[2] !== undefined) res += unescape(m[2]);
    else res += "\n";
  }
  return res;
}

// -------------------------------------------------------------------------------------------------
// The printed table
// -------------------------------------------------------------------------------------------------

interface Pair {
  female: number;
  male: number;
}
interface Printed {
  name: string;
  number: number;
  description: string;
  mean: Pair;
  sd: Pair;
  min: Pair;
  max: Pair;
  n: Pair;
  /** 25 values per sex, in `PERCENTILE_LEVELS` order. */
  percentiles: { female: number[]; male: number[] };
}

function readPrinted(txt: string, name: string): Printed {
  // A heading can break across lines mid-phrase, and `NECK CIRCUMFERENCE` is a prefix of
  // `NECK CIRCUMFERENCE, BASE` — hence the whitespace class and the trailing boundary.
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
  const head = new RegExp(`\\((\\d+)\\)\\s+${esc}(?![A-Z,])`, "g");

  let number: number | null = null;
  let stats: Omit<Printed, "name" | "number" | "description" | "percentiles"> | null = null;
  let percentiles: Printed["percentiles"] | null = null;
  let description: string | null = null;

  let h: RegExpExecArray | null;
  while ((h = head.exec(txt))) {
    number ??= Number(h[1]);
    // Each variable's stats page and its frequency table both start with this heading; a window that
    // does not contain the pattern is skipped rather than guessed at.
    const win = txt.slice(head.lastIndex, head.lastIndex + 6000);

    if (!stats) {
      const pair = (label: string): Pair | null => {
        const m = new RegExp(
          `(\\d+\\.\\d+)\\s+${label}\\s+(\\d+\\.\\d+)\\s+(\\d+\\.\\d+)\\s+${label}\\s+(\\d+\\.\\d+)`,
        ).exec(win);
        return m ? { female: Number(m[1]), male: Number(m[3]) } : null;
      };
      const mean = pair("MEAN");
      const sd = pair("STANDARD DEVIATION");
      const min = pair("MINIMUM");
      const max = pair("MAXIMUM");
      const nm = /NUMBER OF PARTICIPANTS\s+(\d+)[\s\S]{0,80}?NUMBER OF PARTICIPANTS\s+(\d+)/.exec(
        win,
      );
      if (mean && sd && min && max && nm)
        stats = { mean, sd, min, max, n: { female: Number(nm[1]), male: Number(nm[2]) } };
    }

    if (!percentiles) {
      const female: number[] = [];
      const male: number[] = [];
      const from = win.indexOf("PERCENTILES");
      const scope = from >= 0 ? win.slice(from) : win;
      for (const label of PERCENTILE_LABELS) {
        // `49.50 19.49  1ST  49.70 19.57` — female cm, female in, label, male cm, male in
        const m = new RegExp(
          `(\\d+\\.\\d+)\\s+(\\d+\\.\\d+)\\s*${label}\\s+(\\d+\\.\\d+)\\s+(\\d+\\.\\d+)`,
        ).exec(scope);
        if (!m) break;
        female.push(Number(m[1]));
        male.push(Number(m[3]));
      }
      if (female.length === PERCENTILE_LABELS.length) {
        percentiles = { female, male };
        description = (from > 0 ? win.slice(0, from) : win).replace(/\s+/g, " ").trim();
      }
    }
  }
  if (number === null) throw new Error(`${name}: no section heading found`);
  if (!stats) throw new Error(`${name}: no MEAN/SD/MIN/MAX block found`);
  if (!percentiles || !description) throw new Error(`${name}: no percentile table found`);
  return { name, number, description, ...stats, percentiles };
}

// -------------------------------------------------------------------------------------------------
// The control
// -------------------------------------------------------------------------------------------------

interface Csv {
  column(name: string): number[];
  rows: number;
}

function parseCsv(buf: Buffer): Csv {
  // latin1: the demographic columns carry non-UTF8 bytes and a lossy decode would corrupt them. Every
  // column this tool reads is numeric, but decoding the file wrongly to read part of it is how a
  // silent defect starts.
  const lines = buf
    .toString("latin1")
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
  const cols = lines[0]!.split(",");
  const rows = lines.slice(1).map((l) => l.split(","));
  return {
    rows: rows.length,
    column(name) {
      const i = cols.indexOf(name);
      if (i < 0) throw new Error(`no column ${name}`);
      return rows.map((r) => {
        const v = Number(r[i]);
        if (!Number.isFinite(v)) throw new Error(`${name}: non-numeric ${JSON.stringify(r[i])}`);
        return v;
      });
    },
  };
}

const mean = (v: number[]): number => v.reduce((a, b) => a + b, 0) / v.length;
const sd = (v: number[]): number => {
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
};
/** Nearest-rank order statistic — the convention the printed table uses, verified by it agreeing. */
const percentile = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;

/** Throws unless the CSVs reproduce the printed table. Returns the worst residuals, for the record. */
function control(printed: Printed[], male: Csv, female: Csv): string {
  let worstMean = 0;
  let worstSd = 0;
  let worstPct = 0;
  let pctChecked = 0;
  for (const v of printed) {
    const col = COLUMN[v.name];
    if (!col) throw new Error(`no CSV column declared for ${v.name}`);
    for (const [sex, csv] of [
      ["female", female],
      ["male", male],
    ] as const) {
      const vals = csv.column(col); // integer millimetres
      if (vals.length !== v.n[sex])
        throw new Error(`${v.name}/${sex}: CSV has ${vals.length} rows, report says ${v.n[sex]}`);
      const sorted = [...vals].sort((a, b) => a - b);
      // Printed centimetres × 10 is exact — the report prints 2 dp, the CSV is integer mm.
      worstMean = Math.max(worstMean, Math.abs(mean(vals) - v.mean[sex] * 10));
      worstSd = Math.max(worstSd, Math.abs(sd(vals) - v.sd[sex] * 10));
      if (Math.abs(Math.min(...vals) - v.min[sex] * 10) > 0.5)
        throw new Error(`${v.name}/${sex}: minimum disagrees`);
      if (Math.abs(Math.max(...vals) - v.max[sex] * 10) > 0.5)
        throw new Error(`${v.name}/${sex}: maximum disagrees`);
      PERCENTILE_LEVELS.forEach((p, i) => {
        worstPct = Math.max(
          worstPct,
          Math.abs(percentile(sorted, p) - v.percentiles[sex][i]! * 10),
        );
        pctChecked++;
      });
    }
  }
  // The printed resolution is 0.01 cm = 0.1 mm, so a rounding-sized residual is agreement and anything
  // larger is not. The percentiles are order statistics of integer millimetres and must land EXACTLY.
  if (worstMean > 0.1) throw new Error(`CSV/report mean disagreement ${worstMean.toFixed(3)} mm`);
  if (worstSd > 0.1) throw new Error(`CSV/report SD disagreement ${worstSd.toFixed(3)} mm`);
  if (worstPct > 0) throw new Error(`CSV/report percentile disagreement ${worstPct.toFixed(1)} mm`);
  return (
    `${printed.length} variables × 2 sexes: worst mean Δ ${worstMean.toFixed(3)} mm, ` +
    `worst SD Δ ${worstSd.toFixed(3)} mm, ${pctChecked} percentiles all exact`
  );
}

// -------------------------------------------------------------------------------------------------
// Emit
// -------------------------------------------------------------------------------------------------

const mm = (cm: number): string => (Math.round(cm * 100) / 10).toFixed(1);

function emit(printed: Printed[], verdict: string, sha: Record<string, string>): string {
  const rows = printed
    .map((v) => {
      const arr = (a: number[]): string => `[${a.map(mm).join(", ")}]`;
      return `  {
    id: ${JSON.stringify(COLUMN[v.name])},
    printedAs: ${JSON.stringify(v.name)},
    reportNumber: ${v.number},
    protocol:
      ${JSON.stringify(v.description)},
    female: {
      n: ${v.n.female}, meanMm: ${mm(v.mean.female)}, sdMm: ${mm(v.sd.female)}, minMm: ${mm(v.min.female)}, maxMm: ${mm(v.max.female)},
      percentilesMm: ${arr(v.percentiles.female)},
    },
    male: {
      n: ${v.n.male}, meanMm: ${mm(v.mean.male)}, sdMm: ${mm(v.sd.male)}, minMm: ${mm(v.min.male)}, maxMm: ${mm(v.max.male)},
      percentilesMm: ${arr(v.percentiles.male)},
    },
  },`;
    })
    .join("\n");

  return `/**
 * GENERATED by \`tools/bake-ansur2-reference.ts\` — do not edit by hand.
 *
 * ANSUR II's own PUBLISHED summary statistics, transcribed from the printed table in
 * Gordon et al. (2014), *2012 Anthropometric Survey of U.S. Army Personnel: Methods and Summary
 * Statistics*, NATICK/TR-15/007 — the 18 circumferences it reports, plus stature.
 *
 * **These are published values, not values computed from our own bodies or from anything in this
 * package.** That is the entire reason the file exists: a girth checked against a number this code
 * derived would be checked against itself.
 *
 * The baker refuses to emit unless the two public per-subject CSVs reproduce every number here. On the
 * run that produced this file: ${verdict}.
 *
 * Units are MILLIMETRES throughout — the report prints centimetres to 2 dp and the conversion is an
 * exact ×10, which is also the unit \`bodyGirths()\` returns.
 *
 * ANSUR II is a MEASUREMENT-PROTOCOL anchor and NOT a model of humanity; see \`./ansur2.ts\`, which owns
 * that distinction, the join and the coverage gap.
 */

/** The percentile levels every \`percentilesMm\` array is indexed by, in order. */
export const ANSUR2_PERCENTILE_LEVELS: readonly number[] = [
  ${PERCENTILE_LEVELS.join(", ")},
];

export interface Ansur2SexStats {
  /** Participants measured for this variable. */
  readonly n: number;
  readonly meanMm: number;
  readonly sdMm: number;
  /** The smallest and largest values OBSERVED in this survey — not bounds on humanity. */
  readonly minMm: number;
  readonly maxMm: number;
  /** 25 values, indexed by {@link ANSUR2_PERCENTILE_LEVELS}. */
  readonly percentilesMm: readonly number[];
}

export interface Ansur2Variable {
  /** The column name in the two public CSVs — already a stable key, so it is the id here too. */
  readonly id: string;
  /** The heading the report prints, which is not always the CSV column's spelling. */
  readonly printedAs: string;
  /** Its number in NATICK/TR-15/007's variable list. */
  readonly reportNumber: number;
  /** The measurement protocol, in the report's own words. THE thing that makes a join defensible. */
  readonly protocol: string;
  readonly female: Ansur2SexStats;
  readonly male: Ansur2SexStats;
}

export const ANSUR2_VARIABLES: readonly Ansur2Variable[] = [
${rows}
];

/** Byte hashes of the three sources this table was baked from, as fetched. */
export const ANSUR2_SOURCE_SHA256: Readonly<Record<string, string>> = {
${Object.entries(sha)
  .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`)
  .join("\n")}
};
`;
}

// -------------------------------------------------------------------------------------------------

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0 || i + 1 >= process.argv.length) throw new Error(`missing --${name}`);
  return process.argv[i + 1]!;
}

async function main(): Promise<void> {
  const out = arg("out");
  const { createHash } = await import("node:crypto");
  const sha: Record<string, string> = {};
  const hash = (name: string, b: Buffer): Buffer => {
    sha[name] = createHash("sha256").update(b).digest("hex");
    return b;
  };

  console.log("fetching…");
  const pdf = hash(
    "ANSURII-TR15-007.pdf",
    await fetchReferenceBytes(BASE, "ANSURII-TR15-007.pdf", "application/pdf"),
  );
  const maleCsv = hash(
    "ANSUR_II_MALE_Public.csv",
    await fetchReferenceBytes(BASE, "ANSUR_II_MALE_Public.csv", "text/csv"),
  );
  const femaleCsv = hash(
    "ANSUR_II_FEMALE_Public.csv",
    await fetchReferenceBytes(BASE, "ANSUR_II_FEMALE_Public.csv", "text/csv"),
  );
  for (const [k, v] of Object.entries(sha)) console.log(`  ${k}  ${v}`);

  const txt = pdfText(pdf);
  const printed = WANTED.map((name) => readPrinted(txt, name));
  console.log(`read ${printed.length} variables from the printed table`);

  const verdict = control(printed, parseCsv(maleCsv), parseCsv(femaleCsv));
  console.log(`CONTROL PASSED — ${verdict}`);

  writeFileSync(out, emit(printed, verdict, sha));
  console.log(`wrote ${out}`);
}

void main();
