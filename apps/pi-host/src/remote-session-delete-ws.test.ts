import { describe, expect, it } from "vitest";

import { RacpClient, bindRacpWebSocket, wsClientTransport } from "@pi-desktop/racp";
import { RuntimeService } from "../../../packages/host-runtime/src/runtime-service.js";
import { harness, OWNER_TOKEN } from "../../../packages/racp/src/test-harness.js";

import { createHostOperations } from "./host-operations.js";

describe("remote session deletion over RACP-WS", () => {
  it("refuses deletion while manual compaction writes, then accepts it after settlement", async () => {
    let exists = true;
    let releaseCompact: (() => void) | undefined;
    let enteredCompact: (() => void) | undefined;
    const compactGate = new Promise<void>((resolve) => { releaseCompact = resolve; });
    const compactEntered = new Promise<void>((resolve) => { enteredCompact = resolve; });
    const host = {
      async call<T>(method: string): Promise<T> {
        switch (method) {
          case "settings.get": return {} as T;
          case "session.get":
          case "session.getMetadata": return { session: exists ? { id: "s1", projectPath: "/test" } : null } as T;
          case "session.delete":
            exists = false;
            return { ok: true } as T;
          default: throw new Error(`unexpected host call: ${method}`);
        }
      },
      isAvailable: () => true,
      onNotification: () => () => undefined,
      onExit: () => () => undefined,
    };
    const sidecar = {
      async call<T>(method: string): Promise<T> {
        if (method !== "agent.compact") throw new Error(`unexpected sidecar call: ${method}`);
        enteredCompact?.();
        await compactGate;
        return { accepted: true } as T;
      },
      onNotification: () => () => undefined,
      onExit: () => () => undefined,
      setProjectInstructionRoot: () => undefined,
      clearProjectInstructionRoot: () => undefined,
      clearVendorAuthBindings: () => undefined,
    };
    const runtime = new RuntimeService({
      getHost: () => host,
      getSidecar: () => sidecar,
      launch: { resolve: async () => ({
        providerId: "provider", modelId: "model", projectPath: "/test", sidecarParams: {},
      }) },
      log: () => undefined,
    });
    const h = await harness({ operations: createHostOperations({ getHost: () => host, runtime }) });
    const binding = await bindRacpWebSocket({ server: h.server, authenticator: h.authenticator, port: 0, log: () => undefined });
    const client = new RacpClient({
      transport: wsClientTransport({ url: `ws://127.0.0.1:${binding.address.port}/v1/racp/ws`, token: OWNER_TOKEN }),
      client: { name: "delete-test", version: "0.15.0" },
    });
    let compacting: Promise<unknown> | undefined;
    try {
      await client.connect();
      compacting = client.request("session/compact", { sessionId: "s1" });
      await compactEntered;
      expect(runtime.isBusy("s1")).toBe(true);
      await expect(client.request("session/delete", { sessionId: "s1" })).rejects.toMatchObject({ code: "CONFLICT" });
      expect(exists).toBe(true);
      releaseCompact?.();
      await compacting;
      await expect(client.request("session/delete", { sessionId: "s1" })).resolves.toEqual({ ok: true });
      expect(exists).toBe(false);
    } finally {
      releaseCompact?.();
      await compacting?.catch(() => undefined);
      await client.close();
      await binding.close();
      h.server.close();
      await runtime.dispose();
    }
  });
});
