/**
 * ATTACHMENT BOOKKEEPING — one debugger session per tab, and no more.
 *
 * Chrome allows exactly one debugger client per tab, and attaching twice throws. It also drops the
 * session without asking us when the user clicks "Cancel" on the "CommandAGI is debugging this
 * browser" banner, or when the tab is closed, or when it navigates to a page extensions may not
 * debug. So the live set must be maintained from EVENTS, not from what we believe we did — a cache
 * keyed on our own last action goes stale the first time the operator dismisses the banner, and then
 * every frame and every click fails against a session that no longer exists.
 *
 * `AttachmentSet` is that bookkeeping and nothing else. It holds no policy about which tab is the
 * machine (that is `target.ts`) and no policy about what to do with one (that is `input.ts` /
 * `capture.ts`).
 *
 * ⟨needs real host⟩ — the real attach/detach lifecycle needs Chrome. What is tested
 * (`session.test.ts`) is that a second `get` reuses the first attach, that a detach event evicts,
 * and that a failed attach is not remembered as live.
 */
import { attachTab, type DebuggerTabSurface } from "./tabs.js";
import type { ChromeLike } from "./chrome-api.js";

export class AttachmentSet {
  private readonly live = new Map<number, DebuggerTabSurface>();
  /** In-flight attaches, so two concurrent `get`s for one tab do not race into a double attach. */
  private readonly pending = new Map<number, Promise<DebuggerTabSurface>>();

  constructor(private readonly chrome: ChromeLike) {
    chrome.debugger.onDetach.addListener((source) => {
      if (typeof source.tabId === "number") this.evict(source.tabId);
    });
    chrome.tabs.onRemoved.addListener((tabId) => this.evict(tabId));
  }

  /** The attached surface for a tab, attaching if this is the first time. */
  get(tabId: number, listing: { title?: string; url?: string } = {}): Promise<DebuggerTabSurface> {
    const existing = this.live.get(tabId);
    if (existing && !existing.closed) return Promise.resolve(existing);
    const inFlight = this.pending.get(tabId);
    if (inFlight) return inFlight;

    const attach = attachTab(this.chrome.debugger, tabId, listing)
      .then((surface) => {
        this.live.set(tabId, surface);
        return surface;
      })
      .finally(() => {
        this.pending.delete(tabId);
      });
    this.pending.set(tabId, attach);
    return attach;
  }

  /** Tab ids currently attached. */
  attached(): number[] {
    return [...this.live.keys()];
  }

  /** Forget a tab whose session Chrome already tore down — no detach call, it would throw. */
  private evict(tabId: number): void {
    const surface = this.live.get(tabId);
    if (!surface) return;
    surface.markDetached();
    this.live.delete(tabId);
  }

  /** Detach one tab deliberately (the operator un-pinned it, or the host stopped). */
  release(tabId: number): void {
    const surface = this.live.get(tabId);
    if (!surface) return;
    this.live.delete(tabId);
    surface.close();
  }

  /** Detach everything — what stopping the host must do, so no banner outlives the machine. */
  releaseAll(): void {
    for (const tabId of this.attached()) this.release(tabId);
  }
}
