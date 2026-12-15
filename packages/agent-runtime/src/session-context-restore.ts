import type { ContextCompactionRecord, UiMessage } from "@pi-desktop/shared";
import type { ParentHostProxy } from "./parent-host-proxy.js";

type RestoreCursor = { position: number; generation: string };
type RestoreScope =
  | { kind: "parent" | "model" }
  | { kind: "delegation"; parentToolCallIds: string[] };

type RestorePage = {
  messages: UiMessage[];
  archivedTasks?: UiMessage[];
  omittedPrefix?: boolean;
  compaction: ContextCompactionRecord | null;
  nextCursor: RestoreCursor | null;
};

type RestoredContext = {
  messages: UiMessage[];
  archivedTasks: UiMessage[];
  omittedPrefix: boolean;
  compaction?: ContextCompactionRecord;
};

async function readContext(
  host: Pick<ParentHostProxy, "call">,
  id: string,
  scope?: RestoreScope,
): Promise<RestoredContext> {
  const messages: UiMessage[] = [];
  const archivedTasks: UiMessage[] = [];
  let omittedPrefix = false;
  let compaction: ContextCompactionRecord | undefined;
  let cursor: RestoreCursor | null = null;
  do {
    const page: RestorePage = await host.call("session.restoreContext", {
      id,
      ...(scope ? { scope } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const next = page.nextCursor;
    const count = page.messages.length + (page.archivedTasks?.length ?? 0);
    if (
      next &&
      (count === 0 ||
        !Number.isSafeInteger(next.position) ||
        next.position < (cursor?.position ?? 0) + count ||
        (!scope && next.position !== messages.length + page.messages.length) ||
        (cursor && next.generation !== cursor.generation))
    ) {
      throw new Error("Invalid session context restore cursor");
    }
    if (!cursor) {
      compaction = page.compaction ?? undefined;
      omittedPrefix = page.omittedPrefix === true;
    }
    messages.push(...page.messages);
    if (page.archivedTasks) archivedTasks.push(...page.archivedTasks);
    cursor = next;
  } while (cursor);
  return { messages, archivedTasks, omittedPrefix, compaction };
}

/** Restore a consistent history, restarting once if a write invalidated the cursor. */
export async function restoreSessionContext(
  host: Pick<ParentHostProxy, "call">,
  id: string,
  scope?: RestoreScope,
): Promise<RestoredContext> {
  try {
    return await readContext(host, id, scope);
  } catch (error) {
    if ((error as { errorCode?: string } | null)?.errorCode !== "CONFLICT") throw error;
    return readContext(host, id, scope);
  }
}
