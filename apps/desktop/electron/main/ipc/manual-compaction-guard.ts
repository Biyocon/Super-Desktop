import { ErrorCodes } from "@pi-desktop/shared";
import type { AgentSidecar } from "../agent-sidecar";

/** Admission mark for a manual compaction whose sidecar call may outlive its RPC deadline. */
export class ManualCompactionGuard {
  readonly active = new Set<string>();
  private readonly timedOut = new Set<string>();
  private projectRemovals = 0;

  constructor(private readonly getSidecar: () => AgentSidecar | null) {}

  /** Release a timed-out mark only after the sidecar reports that the session is idle. */
  async refresh(sessionId: string): Promise<void> {
    if (!this.timedOut.has(sessionId)) return;
    try {
      const result = await this.getSidecar()?.call<{ status?: { isRunning?: boolean } }>("agent.getStatus", { sessionId });
      if (result?.status?.isRunning !== false) return;
    } catch {
      // A missing status reply cannot prove that the sidecar stopped writing.
      return;
    }
    this.timedOut.delete(sessionId);
    this.active.delete(sessionId);
  }

  begin(sessionId: string): void {
    if (this.projectRemovals > 0) {
      throw Object.assign(new Error("Cannot compact while a project is being removed"), {
        errorCode: ErrorCodes.AGENT_BUSY,
      });
    }
    this.active.add(sessionId);
  }

  /** Keep a host deletion from removing a session a sidecar may still write. */
  async runDeletion<T>(operation: () => Promise<T>): Promise<T> {
    for (const sessionId of this.timedOut) await this.refresh(sessionId);
    if (this.active.size > 0) {
      throw Object.assign(new Error("Cannot remove a project while a session is compacting"), {
        errorCode: ErrorCodes.CONFLICT,
      });
    }
    this.projectRemovals += 1;
    try {
      return await operation();
    } finally {
      this.projectRemovals -= 1;
    }
  }

  markTimedOut(sessionId: string): void {
    this.timedOut.add(sessionId);
  }

  finish(sessionId: string): void {
    if (!this.timedOut.has(sessionId)) this.active.delete(sessionId);
  }
}
