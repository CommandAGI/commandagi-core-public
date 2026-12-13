/**
 * A PDF OPEN IN THE APP: the current version, its history for undo and redo, and whether it differs from the file.
 * Every operation of the engine takes a version and gives the next one; `apply` keeps the previous one, so undo is
 * exact (the bytes as they were), whatever the operation was. Versions that fall out of the history are closed.
 */
import { Pdf } from "./document.ts";

export interface Step {
  /** What a person reads in the history ("Highlight", "Rotate pages 2–3"). */
  label: string;
  pdf: Pdf;
}

export class PdfSession {
  private steps: Step[];
  private at = 0;
  private saved: Pdf;
  private listeners = new Set<() => void>();
  readonly limit: number;

  constructor(initial: Pdf, opts: { limit?: number } = {}) {
    this.steps = [{ label: "Open", pdf: initial }];
    this.saved = initial;
    this.limit = opts.limit ?? 50;
  }

  get current(): Pdf {
    return this.steps[this.at]!.pdf;
  }
  get canUndo(): boolean {
    return this.at > 0;
  }
  get canRedo(): boolean {
    return this.at < this.steps.length - 1;
  }
  /** The labels of the steps, oldest first, and which one is current. */
  get history(): { labels: string[]; at: number } {
    return { labels: this.steps.map((s) => s.label), at: this.at };
  }
  /** The current version is not the one last saved. */
  get dirty(): boolean {
    return this.current !== this.saved;
  }

  /** Run an operation on the current version; its result becomes current. Returns what the operation returned. */
  async apply<R extends Pdf | { pdf: Pdf }>(label: string, op: (pdf: Pdf) => Promise<R>): Promise<R> {
    const r = await op(this.current);
    const next = r instanceof Pdf ? r : (r as { pdf: Pdf }).pdf;
    if (next === this.current) return r;
    // A new step drops the redo branch.
    for (const s of this.steps.splice(this.at + 1)) if (s.pdf !== this.saved) void s.pdf.close();
    this.steps.push({ label, pdf: next });
    this.at++;
    while (this.steps.length > this.limit) {
      const old = this.steps.shift()!;
      this.at--;
      if (old.pdf !== this.saved && !this.steps.some((s) => s.pdf === old.pdf)) void old.pdf.close();
    }
    this.emit();
    return r;
  }

  undo(): boolean {
    if (!this.canUndo) return false;
    this.at--;
    this.emit();
    return true;
  }
  redo(): boolean {
    if (!this.canRedo) return false;
    this.at++;
    this.emit();
    return true;
  }

  /** The current version was written to the file. */
  markSaved(): void {
    this.saved = this.current;
    this.emit();
  }

  /** The file changed elsewhere: its version replaces everything (the history starts again). */
  replace(pdf: Pdf, label = "Changed elsewhere"): void {
    for (const s of this.steps) if (s.pdf !== pdf) void s.pdf.close();
    this.steps = [{ label, pdf }];
    this.at = 0;
    this.saved = pdf;
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(): void {
    for (const l of this.listeners) l();
  }
}
