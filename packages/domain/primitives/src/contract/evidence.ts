/**
 * Evidence intake: from what people submit to the one text record every deciding seat reads (kernel k7, k10).
 *
 * Text is taken as it is. A media item (image, audio) is fetched once, its bytes checked against the sha256 the
 * submitter committed to, and rendered to text by one renderer of every independent group able to render it — at
 * least two (k10). The renderings are recorded and shown to the parties, who can answer them with their own
 * submissions. An item that cannot be rendered twice is not before the engine: the record says so in its place, the
 * item is listed as unprocessed, and nothing about it counts against the party who submitted it. A modality the law
 * does not admit is refused at submission, never silently dropped. Pure.
 */
import { KERNEL_FLOORS } from "./kernel";
import { renderersFor, type Engine, type Modality } from "./engine";
import type { EngineExecutor, EvidenceText, InputPart, RefPart } from "./determination";
import { renderAttestationRefusal, type Attestation } from "./attestation";

export interface Rendering {
  sha256: string;
  modality: Modality;
  /** Each renderer's text, with its attestor's signature when it has one (an unverified attested rendering is an error). */
  by: Array<{ seat: string; text?: string; error?: string; attestation?: Attestation; attested?: boolean }>;
  /** At least `minRenderers` independent renderers produced text. */
  ok: boolean;
  at: number;
}

/** Refusal for a part the law does not admit, or null. */
export function partRefusal(admitted: readonly Modality[], part: InputPart): string | null {
  if (part.type === "text") return null;
  if (!admitted.includes(part.modality)) return `${part.modality} evidence is not admitted by the law (admitted: ${admitted.join(", ")}); submit it as text or an admitted kind`;
  if (part.ref.startsWith("http://")) return "media must be fetched over https or uploaded";
  return null;
}

/** Render one media item with every independent renderer able to (k10). Never throws. */
export async function renderPart(engine: Engine, part: RefPart, exec: EngineExecutor, opts: { unavailable?: Iterable<string>; now: number }): Promise<Rendering> {
  const seats = renderersFor(engine, part.modality, opts.unavailable);
  const by = await Promise.all(
    seats.map(async (seat): Promise<Rendering["by"][number]> => {
      if (!exec.render) return { seat: seat.id, error: "the executor renders no media" };
      try {
        const out = await exec.render(seat, part);
        const raw = typeof out === "string" ? out : out.text;
        const attestation = typeof out === "string" ? undefined : out.attestation;
        const refused = await renderAttestationRefusal(seat, part.sha256, raw, attestation);
        if (refused) return { seat: seat.id, error: `attestation ${refused}` };
        if (!raw.trim()) return { seat: seat.id, error: "empty rendering" };
        // The text is kept exactly as signed, so anyone can check the attestation against it.
        return { seat: seat.id, text: attestation ? raw : raw.trim(), attested: !!seat.attestor, ...(attestation ? { attestation } : {}) };
      } catch (e) {
        return { seat: seat.id, error: e instanceof Error ? e.message : String(e) };
      }
    }),
  );
  return { sha256: part.sha256, modality: part.modality, by, ok: by.filter((b) => b.text).length >= KERNEL_FLOORS.minRenderers, at: opts.now };
}

/**
 * The text items for a list of submitted parts. `prefix` makes ids unique across submissions (e.g. "claimant/3").
 * Media items contribute one item per successful rendering, or a placeholder when not rendered.
 */
export function evidenceTexts(prefix: string, parts: readonly InputPart[], renderings: ReadonlyMap<string, Rendering>, label?: string): { items: EvidenceText[]; unprocessed: string[] } {
  const items: EvidenceText[] = [];
  const unprocessed: string[] = [];
  parts.forEach((p, i) => {
    const id = `${prefix}/${i + 1}`;
    const head = [label, p.label].filter(Boolean).join(": ") || undefined;
    if (p.type === "text") {
      items.push({ id, label: head, text: p.text });
      return;
    }
    const r = renderings.get(p.sha256);
    if (!r || !r.ok) {
      unprocessed.push(id);
      items.push({ id, label: head, text: `[${p.modality} item sha256 ${p.sha256} could not be rendered by two independent renderers; it is not before you and counts against no one]` });
      return;
    }
    for (const b of r.by)
      if (b.text) items.push({ id: `${id}/${b.seat}`, label: `${head ?? p.modality} — ${p.modality} sha256 ${p.sha256.slice(0, 12)}… as rendered by ${b.seat}`, text: b.text });
  });
  return { items, unprocessed };
}

/** The media parts that still need rendering. */
export function unrendered(parts: readonly InputPart[], renderings: ReadonlyMap<string, Rendering>): RefPart[] {
  const out = new Map<string, RefPart>();
  for (const p of parts) if (p.type === "ref" && !renderings.has(p.sha256)) out.set(p.sha256, p);
  return [...out.values()];
}
