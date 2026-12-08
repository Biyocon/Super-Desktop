import type { AgentStatus } from "@pi-desktop/shared";

const IDLE_RUNTIME_TTL_MS = 30 * 60_000;
export const IDLE_RUNTIME_SWEEP_MS = 60_000;

type IdleCandidate = {
  getStatus(): Pick<AgentStatus, "isRunning" | "planningState">;
  dispose(): Promise<void>;
};

/** Release replayable runtimes after a period without active work. */
export class IdleRuntimes<R extends IdleCandidate> {
  private readonly lastUsed = new Map<string, number>();
  private readonly holds = new Map<string, number>();
  private readonly disposing = new Map<string, Promise<void>>();

  constructor(
    private readonly runtimes: Map<string, R>,
    private readonly isPinned: (sessionId: string, runtime: R) => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** Protect a runtime through preparation and execution of a session operation. */
  async during<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    this.holds.set(sessionId, (this.holds.get(sessionId) ?? 0) + 1);
    try {
      const disposal = this.disposing.get(sessionId);
      if (disposal) await disposal;
      return await operation();
    } finally {
      const remaining = this.holds.get(sessionId)! - 1;
      if (remaining > 0) this.holds.set(sessionId, remaining);
      else this.holds.delete(sessionId);
      if (this.runtimes.has(sessionId)) this.lastUsed.set(sessionId, this.now());
      else this.lastUsed.delete(sessionId);
    }
  }

  private isBusy(sessionId: string, runtime: R): boolean {
    if (this.holds.has(sessionId) || this.isPinned(sessionId, runtime)) return true;
    const status = runtime.getStatus();
    return status.isRunning || status.planningState === "awaiting_approval";
  }

  async release(ttlMs = IDLE_RUNTIME_TTL_MS): Promise<string[]> {
    const now = this.now();
    const expired: Array<{ sessionId: string; runtime: R; usedAt: number }> = [];
    for (const [sessionId, runtime] of this.runtimes) {
      if (this.isBusy(sessionId, runtime)) {
        this.lastUsed.set(sessionId, now);
        continue;
      }
      const usedAt = this.lastUsed.get(sessionId) ?? now;
      this.lastUsed.set(sessionId, usedAt);
      if (now - usedAt >= ttlMs) expired.push({ sessionId, runtime, usedAt });
    }
    for (const sessionId of this.lastUsed.keys()) {
      if (!this.runtimes.has(sessionId)) this.lastUsed.delete(sessionId);
    }

    const released: string[] = [];
    for (const { sessionId, runtime, usedAt } of expired) {
      if (
        this.runtimes.get(sessionId) !== runtime ||
        this.lastUsed.get(sessionId) !== usedAt ||
        this.isBusy(sessionId, runtime)
      ) continue;
      this.runtimes.delete(sessionId);
      this.lastUsed.delete(sessionId);
      const disposal = Promise.resolve().then(() => runtime.dispose()).catch(() => {
        process.stderr.write("[runtime] failed to dispose an idle runtime\n");
      });
      this.disposing.set(sessionId, disposal);
      try {
        await disposal;
        released.push(sessionId);
      } finally {
        this.disposing.delete(sessionId);
      }
    }
    return released;
  }
}
