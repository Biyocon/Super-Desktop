import type { ContextCompactionRecord, UiMessage } from "@pi-desktop/shared";
import type { ParentHostProxy } from "./parent-host-proxy.js";

type RestoreCursor = { position: number; generation: string };
type RestoreScope =
  | { kind: "parent" }
  | { kind: "delegation"; parentToolCallIds: string[] };

type RestorePage = {
  messages: UiMessage[];
  compaction: ContextCompactionRecord | null;
  nextCursor: RestoreCursor | null;
};

type RestoredContext = {
  messages: UiMessage[];
  compaction?: ContextCompactionRecord;
};

async function readContext(
  host: Pick<ParentHostProxy, "call">,
  id: string,
  scope?: RestoreScope,
): Promise<RestoredContext> {
  const messages: UiMessage[] = [];
  let compaction: ContextCompactionRecord | undefined;
  let cursor: RestoreCursor | null = null;
  do {
    const page: RestorePage = await host.call("session.restoreContext", {
      id,
      ...(scope ? { scope } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const next = page.nextCursor;
    if (
      next &&
      (page.messages.length === 0 ||
        !Number.isSafeInteger(next.position) ||
        next.position < (cursor?.position ?? 0) + page.messages.length ||
        (!scope && next.position !== messages.length + page.messages.length) ||
        (cursor && next.generation !== cursor.generation))
    ) {
      throw new Error("Invalid session context restore cursor");
    }
    if (!cursor) compaction = page.compaction ?? undefined;
    messages.push(...page.messages);
    cursor = next;
  } while (cursor);
  return { messages, compaction };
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
