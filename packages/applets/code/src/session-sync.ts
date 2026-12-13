import { mergeCodeSessions, type SavedCodeSession } from "./session";
export interface CodeSessionSnapshot {
  session: SavedCodeSession | null;
  etag: string | null;
}
export interface CodeSessionPort {
  read(): Promise<CodeSessionSnapshot>;
  write(session: SavedCodeSession, etag: string | null): Promise<string>;
  recovery(): SavedCodeSession | null;
  remember(session: SavedCodeSession | null, acknowledged?: SavedCodeSession): void;
  report(reason: "unavailable" | "conflict" | "recovered"): void;
}
/** One writer per mounted surface. Failed reads never authorize writes. A conflict blocks this
 * instance until reload, where both remote and recovered drafts are merged before another CAS. */
export class CodeSessionSync {
  private etag: string | null = null;
  private writable = false;
  private queued: SavedCodeSession | null = null;
  private writing = false;
  constructor(private readonly port: CodeSessionPort) {}
  async load(): Promise<SavedCodeSession | null> {
    const recovered = this.port.recovery();
    try {
      const remote = await this.port.read();
      this.etag = remote.etag;
      const session =
        recovered && remote.session
          ? mergeCodeSessions(remote.session, recovered)
          : (recovered ?? remote.session);
      this.writable = true;
      if (recovered) this.port.report("recovered");
      return session;
    } catch {
      this.port.report("unavailable");
      return recovered;
    }
  }
  save(session: SavedCodeSession): void {
    // Save synchronously before scheduling/network: closing a tab cannot lose an in-flight draft.
    this.port.remember(session);
    this.queued = session;
  }
  async flush(): Promise<void> {
    if (this.writing || !this.writable) return;
    this.writing = true;
    try {
      while (this.queued && this.writable) {
        const snapshot = this.queued;
        this.queued = null;
        try {
          this.etag = await this.port.write(snapshot, this.etag);
          // Acknowledgement covers ONLY this snapshot, not edits queued during the request.
          if (!this.queued) this.port.remember(null, snapshot);
        } catch (e) {
          this.writable = false;
          this.port.report(
            e instanceof Error && e.message === "code_session_conflict"
              ? "conflict"
              : "unavailable",
          );
        }
      }
    } finally {
      this.writing = false;
    }
  }
}
