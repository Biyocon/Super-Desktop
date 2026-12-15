import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import ts from "typescript";

const file = new URL("../electron/main/ipc/manual-compaction-guard.ts", import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const module = { exports: {} };
new Function("require", "exports", "module", outputText)((id) => {
  assert.equal(id, "@pi-desktop/shared");
  return { ErrorCodes: { AGENT_BUSY: "AGENT_BUSY", CONFLICT: "CONFLICT" } };
}, module.exports, module);
const { ManualCompactionGuard } = module.exports;
const nodeRequire = createRequire(import.meta.url);

function projectRemoveHandler(guard, calls) {
  const workspaceFile = new URL("../electron/main/ipc/workspace-ipc.ts", import.meta.url);
  const compiled = ts.transpileModule(readFileSync(workspaceFile, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const workspaceModule = { exports: {} };
  new Function("require", "exports", "module", compiled)((id) => {
    if (id.startsWith("node:")) return nodeRequire(id);
    if (id === "@pi-desktop/shared") return {
      ErrorCodes: { AGENT_BUSY: "AGENT_BUSY", CONFLICT: "CONFLICT", INVALID_ARGUMENT: "INVALID_ARGUMENT" },
      IPC: { invoke: { projectRemove: "project/remove" } },
    };
    return {};
  }, workspaceModule.exports, workspaceModule);
  const handlers = new Map();
  workspaceModule.exports.registerWorkspaceIpc({
    registrar: {
      handle: (channel, handler) => handlers.set(channel, handler),
      handleWithEvent: (channel, handler) => handlers.set(channel, handler),
    },
    getHost: () => ({ call: async (method, input) => {
      calls.push({ method, input });
      return { removed: true, sessionsRemoved: 1 };
    } }),
    getSidecar: () => null,
    manualCompaction: guard,
    currentWorkspacePath: () => null,
  });
  return handlers.get("project/remove");
}

test("project removal refuses a sidecar compaction before its host cascade", async () => {
  const guard = new ManualCompactionGuard(() => null);
  guard.begin("session-a");
  let called = false;
  await assert.rejects(guard.runDeletion(async () => { called = true; }), {
    errorCode: "CONFLICT",
  });
  assert.equal(called, false);
  guard.finish("session-a");
});

test("Desktop project-remove IPC refuses the cascade while manual compaction owns a session", async () => {
  const guard = new ManualCompactionGuard(() => null);
  const calls = [];
  const remove = projectRemoveHandler(guard, calls);
  guard.begin("session-a");
  await assert.rejects(remove({ path: "C:/project" }), { errorCode: "CONFLICT" });
  assert.deepEqual(calls, []);
  guard.finish("session-a");
  assert.deepEqual(await remove({ path: "C:/project" }), { removed: true, sessionsRemoved: 1 });
  assert.equal(calls[0].method, "projects.remove");
});

test("project removal blocks a compaction admitted while its host cascade runs", async () => {
  const guard = new ManualCompactionGuard(() => null);
  let release;
  const removing = guard.runDeletion(() => new Promise((resolve) => { release = resolve; }));
  await assert.rejects(async () => guard.begin("session-a"), { errorCode: "AGENT_BUSY" });
  release();
  await removing;
  guard.begin("session-a");
  assert.equal(guard.active.has("session-a"), true);
  guard.finish("session-a");
});

test("project removal keeps a timed-out compaction blocked until sidecar reports idle", async () => {
  let running = true;
  let unavailable = true;
  const guard = new ManualCompactionGuard(() => ({
    call: async () => {
      if (unavailable) throw new Error("status unavailable");
      return { status: { isRunning: running } };
    },
  }));
  guard.begin("session-a");
  guard.markTimedOut("session-a");
  guard.finish("session-a");
  await assert.rejects(guard.runDeletion(async () => undefined), { errorCode: "CONFLICT" });
  unavailable = false;
  await assert.rejects(guard.runDeletion(async () => undefined), { errorCode: "CONFLICT" });
  running = false;
  let called = false;
  await guard.runDeletion(async () => { called = true; });
  assert.equal(called, true);
});
