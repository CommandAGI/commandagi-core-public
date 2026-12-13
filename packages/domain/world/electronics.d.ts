/** Types for electronics.js: the electronics engineer's gates (docs/eda-engineer.md). */
export interface Finding { severity: "error" | "warning"; rule: string; message: string; refs: string[] }
export interface PartFacts { ref: string; value?: string; fields?: Record<string, string> }
export function quantity(text: unknown): { value: number; unit: "A" | "W" | "V" | "Ah" } | null;
export interface RailBudget {
  rail: string;
  volts: number | null;
  sources: { ref: string; value: string; ratingMa: number | null; capacityMah?: number; from?: string; quiescentUa?: number; efficiency?: number; linear?: true }[];
  loads: { ref: string; value: string; role?: string; drawMa: number; peakMa: number; sleepUa: number; duty: number; charges?: string }[];
  regulators: { ref: string; supplies: string }[];
  typicalMa: number; peakMa: number; sleepUa: number; averageMa: number;
}
export interface BatteryLife { ref: string; value: string; rail: string; capacityMah: number; volts: number | null; usable: number; averageMa: number; sleepUa: number; peakMa: number; hours: number | null; days: number | null; sleepDays?: number }
export function powerBudget(parts: PartFacts[], options?: { usable?: number }): { rails: RailBudget[]; battery: BatteryLife | null; findings: Finding[] };
export const MCU_PINS: readonly { chip: string; names: string[]; pins: Record<number, "reserved" | "strap" | "usb">; octalPsram?: { variants: string[]; pins: number[] } }[];
export function mcuOf(part: PartFacts): (typeof MCU_PINS)[number] | null;
export interface FirmwarePin { gpio: number; pin: string; name: string; net: string; functions: string[]; parts: { ref: string; pin: string; name?: string; role?: string }[]; role: string | null; held?: "reserved" | "strap" | "usb" }
export function firmwarePins(input: {
  mcu: string;
  pins: { number: string; name: string; net: string | null; gpio: number | null; functions?: string[] }[];
  nets: Record<string, { ref: string; pin: string; name?: string }[]>;
  parts: Record<string, { value?: string; fields?: Record<string, string> }>;
}): { mcu: string; chip: string | null; value: string; pins: FirmwarePin[]; findings: Finding[] };
export interface ProposalPartLike { name: string; kind: string; quantity?: number; note?: string }
export interface Decisions { offBoard?: { part: string; why: string }[]; refusals?: { part?: string; intent: string; why: string }[]; openQuestions?: string[] }
export function coverage(proposal: { parts?: ProposalPartLike[] }, parts: PartFacts[], decisions?: Decisions): {
  parts: { part: string; kind: string; state: "built" | "refused" | "off-board" | "missing"; refs?: string[]; why?: string }[];
  refusals: NonNullable<Decisions["refusals"]>;
  findings: Finding[];
};
export interface Envelope { maxWidth?: number; maxDepth?: number; holes?: { x: number; y: number; drill: number }[]; edges?: Record<string, "top" | "bottom" | "left" | "right"> }
export function envelopeCheck(
  board: { width: number; height: number; holes?: { ref: string; x: number; y: number; drill: number }[]; parts?: { ref: string; for?: string; x: number; y: number; edge?: { x: number; y: number } }[] },
  envelope?: Envelope,
  options?: { edgeReach?: number; holeReach?: number },
): { findings: Finding[] };
export interface PriceBreak { quantity: number; unitPrice: number }
export interface CatalogPart { lcsc: string; model: string; library: string; stock: number; prices: PriceBreak[] }
export function sourcingVerdict(
  part: { ref: string; value?: string; lcsc: string; mpn?: string; quantity: number },
  found: CatalogPart | null,
  options?: { batch?: number },
): Record<string, unknown> & { verdict: "ok" | "error"; message?: string };
export function priceAt(prices: PriceBreak[] | undefined, quantity: number): number | null;
export function partsCost(lines: { ref: string; quantity: number; prices?: PriceBreak[] }[], batches?: number[]): { boards: number; perBoardUsd: number; unpriced?: string[] }[];
export interface SdkPad { type: string; shape: string; at: { x: number; y: number; rot?: number }; size: { w: number; h: number }; layers: string[]; drill?: { w: number; h: number; oval: boolean }; roundrectRatio?: number }
export interface SdkFootprint { name: string; pads: { number: string; name?: string; pad: SdkPad }[]; attr: string[]; courtyard?: { x: number; y: number }[] }
export function kicadFootprint(text: string, options: { names?: Record<string, string> } | undefined, parse: (text: string) => unknown): { footprint: SdkFootprint; body: { x: number; y: number }[] | null; models: string[] };
export function footprintCode(id: string, footprint: SdkFootprint): string;
export interface AntennaZone { side: "top" | "right" | "bottom" | "left"; body: { x: number; y: number }[]; courtyard: { x: number; y: number }[]; rects: { x0: number; y0: number; x1: number; y1: number }[]; notch: number }
export const COURTYARD_MARGIN: number;
export function ownCourtyard(read: { footprint: SdkFootprint; body: { x: number; y: number }[] | null }): { x: number; y: number }[] | null;
export function polyMeetsBox(poly: [number, number][], box: { x0: number; y0: number; x1: number; y1: number }, eps?: number): boolean;
export function antennaZone(read: { footprint: SdkFootprint; body: { x: number; y: number }[] | null; courtyardPoints?: { x: number; y: number }[] }, options?: { margin?: number }): AntennaZone | null;
export function antennaCheck(input: {
  module: { ref: string; zone: AntennaZone; courtyard?: { x0: number; y0: number; x1: number; y1: number } | null; at: { x: number; y: number; rot?: number; side?: "top" | "bottom" } | null };
  board: { width: number; height: number; origin: { x: number; y: number }; copper: string[] };
  keepouts?: { name?: string; points: [number, number][]; layers?: string[]; no?: string[] }[];
  edge?: "top" | "right" | "bottom" | "left" | null;
}, options?: { reach?: number }): { findings: Finding[]; side?: string; gap?: number; rects?: { x0: number; y0: number; x1: number; y1: number }[] };
export const JLCPCB_FEES: Readonly<Record<string, any>>;
export function jlcpcbFees(input: { boards: number; layers: number; widthMm: number; heightMm: number; parts: { ref: string; lcsc: string; library: string; footprint?: string; smdJoints: number; thtJoints: number }[] }, fees?: typeof JLCPCB_FEES): {
  boards: number;
  assembly: { lines: { item: string; usd: number; per: string }[]; usd: number; perBoardUsd: number; source: Record<string, string> };
  pcb: { item: string; usd?: number | null; atLeast?: number; boardsMade: number; why: string };
};
