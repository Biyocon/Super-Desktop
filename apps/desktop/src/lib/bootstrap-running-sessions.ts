import type { SessionSummary } from "@pi-desktop/shared";

/** Combine Main's active turns and the sidecar's stoppable native turns.
 * Events received during bootstrap take precedence over the earlier snapshot. */
export function bootstrapRunningSessions(
  current: Record<string, boolean>,
  activeTurnIds?: Record<string, string>,
  sessions: readonly Pick<SessionSummary, "id" | "source" | "capabilities">[] = [],
): Record<string, boolean> {
  return {
    ...Object.fromEntries(Object.keys(activeTurnIds ?? {}).map(id => [id, true])),
    ...Object.fromEntries(sessions
      .filter((session) => session.source === "pi-native" && session.capabilities?.canStop === true)
      .map((session) => [session.id, true])),
    ...current,
  };
}
