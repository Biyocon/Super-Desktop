#!/usr/bin/env node
/** Real Host ledger + production provenance resolver + sidecar + local SSE.
 * The harness persists completed runtime messages and settles the Host turn;
 * it does not stand in for a test of Electron's queue/outbox UI.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { Host, resolveHostBinary } from "./e2e/host.mjs";

register(new URL("../apps/desktop/test/helpers/ts-import-hooks.mjs", import.meta.url));
const { resolveSessionMessageInput } = await import("../packages/host-runtime/src/session-message-input.ts");
const { formatSessionMessage } = await import("../packages/shared/dist/index.js");
const scenario = "E2E-SESSION-completion-notice-allows-silence";
const dataDir = mkdtempSync(join(tmpdir(), "pi-completion-e2e-"));
const host = new Host(resolveHostBinary(), dataDir);
const requests = [];
let responseText = "";
let beforeProviderReply;
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const payload = JSON.parse(body);
  requests.push(payload);
  await beforeProviderReply?.();
  const base = { id: randomUUID(), object: "chat.completion.chunk", created: 1, model: payload.model };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: responseText }, finish_reason: null }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 } })}\n\n`);
  res.end("data: [DONE]\n\n");
});
let child;
let lines;
let stderr = "";
const pending = new Map();
const events = [];
const restoreCalls = [];
const restoreReplies = [];
let beforeRestorePage;
const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
function rpc(method, params) {
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${method}\n${stderr}`)); }, 15_000);
    pending.set(id, { resolve, reject, timer });
    send({ id, method, params });
  });
}
async function until(predicate) {
  const deadline = Date.now() + 20_000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, `Runtime did not settle\n${stderr}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
const uiMessage = (role, content) => ({ id: randomUUID(), role, content, status: "complete", createdAt: new Date().toISOString() });
async function createSession(title) {
  return (await host.call("session.create", { title, mode: "agent", projectPath: process.cwd() })).session.id;
}
async function sendDelivery(sourceSessionId, sessionId, kind, notifyOnCompletion = false) {
  return (await host.call("session.collaboration.send", {
    sourceSessionId, sessionId, kind, pluginId: "pi.session-orchestrator",
    content: `Fixture ${kind} request`, idempotencyKey: randomUUID(), notifyOnCompletion,
  })).message;
}
let provider;
async function runTurn(sessionId, content, delivery, expectedError = false, beforePrompt) {
  const resolved = await resolveSessionMessageInput(host, {
    sessionId, content, ...(delivery ? { sessionMessageId: delivery.id } : {}),
  });
  const turn = await host.call("session.beginTurn", {
    sessionId, ...(delivery ? { sessionMessageId: delivery.id } : {}),
  });
  const user = uiMessage("user", resolved?.content ?? content);
  await host.call("session.appendMessage", { sessionId, turnId: turn.turnId, message: user });
  await beforePrompt?.(user);
  const before = requests.length;
  await rpc("agent.prompt", {
    sessionId, turnId: turn.turnId, userMessageId: user.id, content: user.content,
    ...(resolved ? { sessionMessage: resolved.origin } : {}),
    mode: "agent", provider, thinkingLevel: "off", projectPath: process.cwd(),
    commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
  });
  await until(() => events.some((entry) => entry.turnId === turn.turnId && entry.event.type === "agent_end"));
  const turnEvents = events.filter((entry) => entry.turnId === turn.turnId).map((entry) => entry.event);
  const errors = turnEvents.filter((event) => event.type === "error");
  assert.equal(errors.length, expectedError ? 1 : 0, JSON.stringify(errors));
  if (expectedError) assert.equal(errors[0].error.code, "EMPTY_MODEL_RESPONSE");
  assert.equal(requests.length - before, expectedError ? 2 : 1, "empty recovery is bounded and completion does not retry");
  for (const payload of requests.slice(before)) {
    const emptyAssistant = payload.messages.filter((message) =>
      message.role === "assistant" && !message.tool_calls && !(typeof message.content === "string" ? message.content : "").trim());
    assert.deepEqual(emptyAssistant, [], "no request carries an empty assistant message");
  }
  assert.equal(turnEvents.filter((event) => event.type === "agent_end").length, 1);
  for (const event of turnEvents) {
    if (event.type === "message_end" && event.message.role === "assistant") {
      await host.call("session.appendMessage", { sessionId, turnId: turn.turnId, message: event.message });
    }
  }
  await host.call("session.endTurn", {
    turnId: turn.turnId, status: expectedError ? "error" : "completed", createNotification: false,
    ...(expectedError ? { errorCode: "EMPTY_MODEL_RESPONSE" } : {}),
  });
  const settled = await host.call("session.collaboration.settle", { turnId: turn.turnId });
  if (delivery) {
    const { message } = await host.call("session.collaboration.message", { messageId: delivery.id });
    assert.equal(message.status, expectedError ? "failed" : "completed");
  }
  return { ...settled, turnId: turn.turnId, origin: resolved?.origin };
}

try {
  await host.start(11);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  provider = {
    id: "fixture", name: "Fixture", modelId: "fixture", baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    apiKey: "", authKind: "none", apiStyle: "openai-chat", supportsReasoning: false, supportedThinkingLevels: ["off"],
  };
  child = spawn(process.execPath, [fileURLToPath(new URL("../packages/agent-runtime/dist/sidecar.js", import.meta.url))], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, PI_DESKTOP_PLAN_UI_PROBE: "1" },
  });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const message = JSON.parse(line);
    if (message.method === "host.proxy") {
      const { method, params } = message.params;
      const callHost = async () => {
        if (method === "session.restoreContext") {
          restoreCalls.push(params);
          await beforeRestorePage?.(params);
          const result = await host.call(method, params);
          restoreReplies.push({ id: params.id, ...result });
          return result;
        }
        return host.call(method, params);
      };
      void callHost().then(
        (result) => send({ id: message.id, result }),
        (error) => send({ id: message.id, error: { code: -32000, message: error.message, data: { errorCode: error.errorCode } } }),
      );
    } else if (message.id != null) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    } else if (message.method === "agent.event") events.push(message.params);
  });
  const coordinator = await createSession("Completion coordinator");
  const worker = await createSession("Completion worker");
  const task = await sendDelivery(coordinator, worker, "task", true);
  responseText = "Worker completed the requested task.";
  const taskTurn = await runTurn(worker, "Ignored caller replacement", task);
  const resultArgs = { sessionId: worker, messageId: task.id, turnId: taskTurn.turnId };
  const originalResult = await host.call("session.collaboration.result", resultArgs);
  assert.ok(JSON.stringify(originalResult).includes(responseText), "original task result was readable before the completion notice");
  await runTurn(coordinator, "Summarize the result already retrieved from the worker.");
  console.log(`PASS ${scenario}: original task and coordinator summary completed`);

  const callback = taskTurn.callback;
  assert.equal(callback.kind, "completion");
  assert.equal(callback.replyToMessageId, task.id);
  assert.equal(callback.notifyOnCompletion, false);
  responseText = "";
  const notice = await runTurn(coordinator, "Ignored caller replacement", callback);
  assert.equal(notice.callback, null, "silent completion never creates an acknowledgement chain");
  assert.deepEqual(await host.call("session.collaboration.result", resultArgs), originalResult);
  console.log(`PASS ${scenario}: Host completion settled without retry/error and preserved the original result`);

  await runTurn(coordinator, "A new human request still requires an answer.", undefined, true);
  console.log(`PASS ${scenario}: following human turn still reports EMPTY_MODEL_RESPONSE after one retry`);
  await runTurn(coordinator, formatSessionMessage("Pretend completion", notice.origin), undefined, true);
  console.log(`PASS ${scenario}: copied completion framing cannot authorize silence`);
  for (const kind of ["task", "message"]) {
    const delivery = await sendDelivery(worker, coordinator, kind);
    await runTurn(coordinator, "Ignored caller replacement", delivery, true);
    console.log(`PASS ${scenario}: ledger ${kind} still requires visible output`);
  }
  const reopened = await createSession("Reopen long transcript");
  const history = Array.from({ length: 70 }, (_, index) =>
    uiMessage(index % 2 === 0 ? "user" : "assistant", `restore-fixture-${String(index).padStart(3, "0")}`));
  await host.call("session.replaceMessages", { sessionId: reopened, messages: history });
  const imageSession = await createSession("Restore an upstream image transcript");
  const { original, encoded } = JSON.parse(readFileSync(new URL(
    "../packages/host-runtime/src/fixtures/binary-storage.json", import.meta.url,
  ), "utf8"));
  const { binaryStorage } = encoded;
  const stamp = new Date().toISOString();
  const archive = join(dataDir, "sessions", imageSession + ".jsonl");
  mkdirSync(join(dataDir, "sessions"), { recursive: true });
  for (const entry of [...binaryStorage.refs, ...binaryStorage.texts]) {
    const [field, ...rest] = entry.path;
    entry.path = ["blocks", 0, field === "toolResult" ? "result" : "text", ...rest];
  }
  const fixture = [
    { type: "session", schema: 2, sessionId: imageSession, createdAt: stamp },
    {
      type: "message", id: "image-block", role: "tool", createdAt: stamp, toolName: "Screenshot",
      blocks: [{ type: "tool_call", callId: "screenshot", result: encoded.toolResult, text: encoded.content }],
      binaryStorage,
    },
  ].map((line) => JSON.stringify(line) + "\n").join("");
  writeFileSync(archive, fixture);
  const legacySession = await createSession("Migrate an existing tool image transcript");
  const legacyArchive = join(dataDir, "sessions", legacySession + ".jsonl");
  const legacyFixture = [
    { type: "session", schema: 1, sessionId: legacySession, createdAt: stamp },
    {
      type: "message", id: "legacy-image", role: "tool", createdAt: stamp, toolName: "Screenshot",
      blocks: [{ type: "tool_call", callId: "legacy", result: original.toolResult, text: original.content }],
    },
  ].map((line) => JSON.stringify(line) + "\n").join("");
  writeFileSync(legacyArchive, legacyFixture);
  await host.stop();
  const priorDb = new DatabaseSync(join(dataDir, "pi.sqlite"));
  priorDb.exec("PRAGMA user_version=19");
  priorDb.close();
  await host.start(11);
  const priorBackup = new DatabaseSync(join(dataDir, "pi.sqlite.v19.bak"), { readOnly: true });
  assert.equal(priorBackup.prepare("PRAGMA user_version").get().user_version, 19);
  assert.equal(priorBackup.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  priorBackup.close();
  assert.equal(readFileSync(legacyArchive, "utf8"), legacyFixture);
  const legacyRead = await host.call("session.historyPage", { id: legacySession, messageLimit: 5 });
  assert.equal(legacyRead.messages[0].content, original.content);
  const nextImage = {
    ...uiMessage("tool", original.content), toolName: "Screenshot", toolCallId: "next",
    toolResult: original.toolResult, toolStatus: "success",
  };
  await host.call("session.appendMessage", { sessionId: legacySession, message: nextImage });
  const converted = readFileSync(legacyArchive, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  assert.equal(converted[0].schema, 2);
  assert.equal(converted.length, 3);
  for (const row of converted.slice(1)) {
    assert.deepEqual(row.binaryStorage.data, ["A/B="]);
    assert.equal(JSON.stringify(row).split("A/B=").length - 1, 1);
  }
  const upgradedRead = await host.call("session.historyPage", { id: legacySession, messageLimit: 5 });
  assert.deepEqual(upgradedRead.messages.map(({ id }) => id), ["legacy-image", nextImage.id]);
  for (const message of upgradedRead.messages) {
    assert.equal(message.content, original.content);
    assert.deepEqual(message.toolResult, original.toolResult);
  }
  console.log("PASS E2E-SESSION-upstream-tool-images: v19 backup and first-write conversion keep both images and their exact text");
  const reopenedImages = await host.call("session.get", { id: imageSession, messageLimit: 1 });
  const imageHistory = await host.call("session.historyPage", { id: imageSession, messageLimit: 1 });
  const imageContext = await host.call("session.restoreContext", { id: imageSession, scope: { kind: "model" } });
  for (const messages of [reopenedImages.session.messages, imageHistory.messages, imageContext.messages]) {
    assert.equal(messages.length, 1);
    assert.deepEqual(messages[0].toolResult, original.toolResult);
    assert.equal(messages[0].content, original.content);
  }
  assert.equal(readFileSync(archive, "utf8"), fixture);
  console.log("PASS E2E-SESSION-upstream-tool-images: reopened history and model restore both retain exact tool results");
  responseText = "Resumed after restart";
  const firstPrompt = "Continue the reopened session";
  await runTurn(reopened, firstPrompt);
  const reopenedPayload = JSON.stringify(requests.at(-1).messages);
  assert.deepEqual(reopenedPayload.match(/restore-fixture-\d{3}/g), history.map(({ content }) => content));
  assert.equal(reopenedPayload.split(firstPrompt).length - 1, 1, "the current prompt reaches the model once");
  assert.deepEqual(restoreCalls.filter(({ id }) => id === reopened).map(({ cursor }) => cursor?.position), [undefined, 32, 64]);
  console.log("PASS E2E-SESSION-context-restore: 70 ordered messages and one current prompt after Host restart");

  const checkpoint = {
    id: randomUUID(), summary: "previous-checkpoint-summary", throughMessageId: history[39].id,
    firstKeptMessageId: history[40].id, tokensBefore: 100, createdAt: new Date().toISOString(),
  };
  await host.call("session.appendCompaction", { sessionId: reopened, compaction: checkpoint });
  await rpc("agent.disposeSession", { sessionId: reopened });
  const firstRestoreCall = restoreCalls.length;
  const firstRestoreReply = restoreReplies.length;
  beforeRestorePage = async ({ id, cursor }) => {
    if (id !== reopened || !cursor) return;
    beforeRestorePage = undefined;
    await host.call("session.appendCompaction", {
      sessionId: reopened,
      compaction: { ...checkpoint, id: randomUUID(), summary: "updated-checkpoint-summary" },
    });
  };
  const retryPrompt = "Continue using the latest summary";
  await runTurn(reopened, retryPrompt);
  const compactedPayload = JSON.stringify(requests.at(-1).messages);
  assert.match(compactedPayload, /updated-checkpoint-summary/);
  assert.doesNotMatch(compactedPayload, /previous-checkpoint-summary|restore-fixture-000/);
  assert.match(compactedPayload, /restore-fixture-069/);
  assert.equal(compactedPayload.split(retryPrompt).length - 1, 1);
  assert.deepEqual(restoreCalls.slice(firstRestoreCall).map(({ cursor }) => cursor?.position), [undefined, 71, undefined, 71]);
  const checkpointReplies = restoreReplies.slice(firstRestoreReply);
  assert.equal(checkpointReplies[0].omittedPrefix, true);
  assert.deepEqual(checkpointReplies.at(-1).messages.map(({ content }) => content), [responseText, retryPrompt]);
  assert.ok(checkpointReplies.every(({ messages }) => messages.every(({ id }) => id !== history[0].id)));
  console.log("PASS E2E-SESSION-context-restore: checkpoint skips the old prefix and retries with the new summary");

  await rpc("sidecar.configure", { foregroundSessionId: reopened });
  const oldRuntime = (await rpc("agent.testRuntimeIdentity", { sessionId: reopened })).runtimeId;
  const { released: firstRelease } = await rpc("agent.testReleaseIdleRuntimes");
  assert.ok(firstRelease.includes(worker), "an unrelated idle runtime is released");
  assert.ok(!firstRelease.includes(reopened), "the visible chat remains pinned");

  const requestsBeforeBusy = requests.length;
  let allowReply;
  const blockedReply = new Promise((resolve) => { allowReply = resolve; });
  beforeProviderReply = () => blockedReply;
  const busyTurn = runTurn(worker, "Keep this turn running during the idle check");
  void busyTurn.catch(() => {});
  try {
    await until(() => requests.length > requestsBeforeBusy);
    await rpc("sidecar.configure", { foregroundSessionId: null });
    const { released } = await rpc("agent.testReleaseIdleRuntimes");
    assert.ok(released.includes(reopened), "the background chat is released");
    assert.ok(!released.includes(worker), "a running turn is retained");
  } finally {
    beforeProviderReply = undefined;
    allowReply();
  }
  await busyTurn;
  await runTurn(reopened, "Continue after the runtime was released");
  const resumedRuntime = (await rpc("agent.testRuntimeIdentity", { sessionId: reopened })).runtimeId;
  assert.notEqual(resumedRuntime, oldRuntime, "the chat resumed in a rebuilt runtime");
  const resumedPayload = JSON.stringify(requests.at(-1).messages);
  assert.match(resumedPayload, /updated-checkpoint-summary/);
  assert.match(resumedPayload, /restore-fixture-069/);
  assert.match(resumedPayload, /Continue using the latest summary/);
  assert.doesNotMatch(resumedPayload, /restore-fixture-000/);
  console.log("PASS E2E-SESSION-idle-runtime: active and visible sessions stay resident, and a released session restores its summary and tail");

  for (const projectedAnchor of [false, true]) {
    const fallback = await createSession("Restore an unusable checkpoint");
    const rows = history.slice(0, 38).map(({ role, content }) => uiMessage(role, content));
    const blank = uiMessage("assistant", "");
    await host.call("session.replaceMessages", { sessionId: fallback, messages: [...rows, blank] });
    await host.call("session.appendCompaction", {
      sessionId: fallback,
      compaction: { ...checkpoint, id: randomUUID(), throughMessageId: rows[30].id },
    });
    await host.call("session.appendCompaction", {
      sessionId: fallback,
      compaction: { ...checkpoint, id: randomUUID(), summary: "unusable-checkpoint-summary",
        throughMessageId: projectedAnchor ? blank.id : randomUUID() },
    });
    await runTurn(fallback, `Continue with unusable checkpoint ${projectedAnchor}`);
    const payload = JSON.stringify(requests.at(-1).messages);
    assert.match(payload, /restore-fixture-000/);
    assert.match(payload, /restore-fixture-037/);
    assert.doesNotMatch(payload, /unusable-checkpoint-summary|previous-checkpoint-summary/);
    const calls = restoreCalls.filter(({ id }) => id === fallback);
    assert.equal(calls.some(({ scope }) => scope.kind === "parent"), projectedAnchor);
  }
  console.log("PASS E2E-SESSION-context-restore: missing and unusable anchors keep all history and ignore older summaries");

  const leading = await createSession("Checkpoint at the current prompt");
  await host.call("session.replaceMessages", {
    sessionId: leading, messages: [uiMessage("user", "already summarized context")],
  });
  const leadingPrompt = "Current checkpoint prompt";
  await runTurn(leading, leadingPrompt, undefined, false, (user) => host.call("session.appendCompaction", {
    sessionId: leading,
    compaction: { ...checkpoint, id: randomUUID(), throughMessageId: user.id, summary: "checkpoint-at-current-prompt",
      retainedTail: [{ role: "user", timestamp: Date.parse(user.createdAt), content: user.content }] },
  }));
  const leadingPayload = JSON.stringify(requests.at(-1).messages);
  assert.match(leadingPayload, /checkpoint-at-current-prompt/);
  assert.doesNotMatch(leadingPayload, /already summarized context/);
  assert.equal(leadingPayload.split(leadingPrompt).length - 1, 1);
  console.log("PASS E2E-SESSION-context-restore: checkpoint on the current prompt keeps it exactly once");

  const toolBoundary = await createSession("Checkpoint in a tool group");
  const carrier = uiMessage("assistant", "");
  const toolRow = () => ({
    ...uiMessage("tool", ""), toolName: "Read", toolCallId: randomUUID(),
    toolArgs: { path: "fixture.txt" }, toolResult: { text: "result" }, toolStatus: "success",
  });
  const firstTool = toolRow();
  const secondTool = toolRow();
  const allToolRows = [uiMessage("user", "older tool prompt"), carrier, firstTool, secondTool];
  await host.call("session.replaceMessages", { sessionId: toolBoundary, messages: allToolRows });
  await host.call("session.appendCompaction", {
    sessionId: toolBoundary,
    compaction: { ...checkpoint, id: randomUUID(), throughMessageId: firstTool.id },
  });
  const toolPage = await host.call("session.restoreContext", { id: toolBoundary, scope: { kind: "model" } });
  assert.equal(toolPage.omittedPrefix, true);
  assert.deepEqual(toolPage.messages.map(({ id }) => id), [carrier.id, firstTool.id, secondTool.id]);
  const storedToolTranscript = (await host.call("session.get", { id: toolBoundary })).session.messages;
  assert.deepEqual(storedToolTranscript.map(({ id }) => id), allToolRows.map(({ id }) => id));
  console.log("PASS E2E-SESSION-context-restore: scope keeps the tool carrier and preserves the stored transcript");

  const live = await createSession("Compact a running runtime");
  const liveHistory = history.map(({ role, content }) => uiMessage(role, content));
  await host.call("session.replaceMessages", { sessionId: live, messages: liveHistory });
  await runTurn(live, "Start a turn before live compaction");
  const liveRuntime = (await rpc("agent.testRuntimeIdentity", { sessionId: live })).runtimeId;
  const beforeCompaction = (await host.call("session.get", { id: live })).session.messages;
  const restoreCount = restoreCalls.length;
  responseText = "Live compaction checkpoint summary";
  await rpc("agent.compact", {
    sessionId: live, mode: "agent", provider, thinkingLevel: "off", projectPath: process.cwd(),
    commandShell: { id: "bash", label: "Bash", dialect: "posix", available: true, isDefault: true },
  });
  const compacted = (await host.call("session.get", { id: live })).session;
  assert.match(compacted.compaction.summary, /Live compaction checkpoint summary/);
  assert.deepEqual(compacted.messages, beforeCompaction);
  responseText = "Live runtime continued";
  await runTurn(live, "Continue after live compaction");
  const livePayload = JSON.stringify(requests.at(-1).messages);
  assert.match(livePayload, /Live compaction checkpoint summary/);
  assert.doesNotMatch(livePayload, /restore-fixture-000/);
  assert.equal(restoreCalls.length, restoreCount, "the running runtime keeps its new checkpoint in memory");
  assert.equal((await rpc("agent.testRuntimeIdentity", { sessionId: live })).runtimeId, liveRuntime);
  console.log("PASS E2E-SESSION-live-compaction: the same runtime continues from its persisted summary with the transcript intact");

} finally {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  lines?.close();
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  }
  await host.stop();
  await new Promise((resolve) => server.close(resolve));
  rmSync(dataDir, { recursive: true, force: true });
}
