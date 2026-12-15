#!/usr/bin/env node
// Real Electron renderer, preload, Desktop main, Host and sidecar. The model
// pauses on loopback so Stop can run before or after actual streamed content.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { createTempDataDir, resolveElectronBinary } from "./e2e/boot.mjs";
import { Host, resolveHostBinary } from "./e2e/host.mjs";
import { waitFor } from "./e2e/wait.mjs";

const root = createTempDataDir("pi-history-actions-");
const profile = join(root, "profile");
const dataDir = join(root, "data");
const project = join(root, "project");
const prefix = "A retained prefix";
const original = "The original branch answer";
const replacement = "The alternate branch answer";
const pending = "An unanswered prompt to recover";
const partialPrompt = "A prompt with a started reply";
const partial = "A partial reply to preserve";
const requests = new Set();
const provider = createServer(async (req, res) => {
  if (!req.url.endsWith("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const last = JSON.stringify(JSON.parse(body).messages.at(-1));
  const prompt = [pending, partialPrompt].find((text) => last.includes(text));
  if (!prompt) {
    res.writeHead(422).end();
    return;
  }
  requests.add(prompt);
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.flushHeaders();
  if (prompt === partialPrompt) {
    res.write("data: " + JSON.stringify({
      id: "history-action-fixture", object: "chat.completion.chunk", created: 1, model: "fixture",
      choices: [{ index: 0, delta: { role: "assistant", content: partial }, finish_reason: null }],
    }) + "\n\n");
  }
});

const binaryPath = resolveHostBinary();
const host = new Host(binaryPath, dataDir);
let child, socket, exited;
let output = "";
try {
  await mkdir(project);
  provider.listen(0, "127.0.0.1");
  await once(provider, "listening");
  await host.start();
  await host.call("workspace.set", { path: project });
  const { provider: config } = await host.call("providers.create", {
    name: "Loopback fixture", vendorKey: "custom", type: "openai_compatible",
    protocol: "openai_compatible", baseUrl: "http://127.0.0.1:" + provider.address().port + "/v1",
    authKind: "none", defaultModelId: "fixture", apiStyle: "chat_completions",
  });
  await host.call("settings.set", {
    language: "en", defaultMode: "agent", defaultProviderId: config.id,
    defaultModelId: "fixture", defaultPermissionMode: "auto",
  });
  const { session } = await host.call("session.create", {
    title: "History actions fixture", mode: "agent", projectPath: project,
    providerId: config.id, modelId: "fixture",
  });
  const sessionId = session.id;
  const row = (id, role, content) => ({
    id, role, content, createdAt: new Date().toISOString(), status: "complete",
  });
  const append = (message) => host.call("session.appendMessage", { sessionId, message });
  await append(row("kept", "user", prefix));
  await append(row("kept-answer", "assistant", "Kept answer"));
  await append(row("remove", "user", "Remove this turn"));
  await append(row("remove-answer", "assistant", "Also remove this answer"));
  await append(row("branch", "user", "A prompt with two saved answers"));
  await append(row("original", "assistant", original));
  const { revision } = await host.call("session.truncateFrom", { sessionId, fromMessageId: "branch" });
  await append({
    ...row("alternate", "user", "A prompt with two saved answers"),
    revisionRootId: "branch", revisionCount: revision.revisionCount, activeRevision: revision.activeRevision,
  });
  await append(row("alternate-answer", "assistant", replacement));
  assert.equal((await host.call("session.saveActiveRevision", { sessionId })).saved?.archived, true);
  await host.stop();

  const { appDir, electronBinary } = resolveElectronBinary();
  const agentsDir = join(root, "agents");
  const codingAgentDir = join(root, "coding-agent");
  await Promise.all([mkdir(agentsDir), mkdir(codingAgentDir)]);
  const entry = join(root, "electron-entry.cjs");
  // Keep the normal quit/flush path. The native confirmation is outside the renderer.
  await writeFile(entry, [
    'const { app, dialog } = require("electron");',
    "app.setPath('userData', " + JSON.stringify(profile) + ");",
    "const showMessageBox = dialog.showMessageBox.bind(dialog);",
    "dialog.showMessageBox = (...args) => {",
    "  const options = args.at(-1);",
    "  if (options?.title === 'Quit Super-Desktop?' && options.buttons?.[1] === 'Quit') return Promise.resolve({ response: 1 });",
    "  return showMessageBox(...args);",
    "};",
    "require(" + JSON.stringify(join(appDir, "out/main/index.js")) + ");",
  ].join("\n"));
  const env = {
    ...process.env, ELECTRON_RENDERER_URL: "", PI_DESKTOP_DATA_DIR: dataDir,
    PI_DESKTOP_HOST_BIN: binaryPath, PI_DESKTOP_START_MAXIMIZED: "0",
    PI_DESKTOP_AGENTS_DIR: agentsDir, PI_CODING_AGENT_DIR: codingAgentDir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.PI_DESKTOP_BOOT_PROBE;
  child = spawn(electronBinary, [
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, entry,
  ], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
  exited = once(child, "close");
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => { output = (output + chunk).slice(-20000); });
  }
  let endpoint;
  await waitFor(async () => {
    if (child.exitCode !== null) throw new Error("Electron exited before the renderer opened");
    const port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(output)?.[1];
    if (!port) return false;
    const response = await fetch("http://127.0.0.1:" + port + "/json/list", { signal: AbortSignal.timeout(2000) });
    const target = (await response.json()).find((entry) => entry.type === "page" &&
      entry.url.includes("/out/renderer/index.html") && !entry.url.includes("surface="));
    endpoint = target?.webSocketDebuggerUrl;
    return Boolean(endpoint);
  }, 30000, "isolated Electron renderer");
  assert(new URL(endpoint).hostname === "127.0.0.1");
  socket = new WebSocket(endpoint);
  await once(socket, "open");
  let nextCall = 0;
  const calls = new Map();
  socket.addEventListener("message", ({ data }) => {
    const reply = JSON.parse(data);
    calls.get(reply.id)?.(reply);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextCall;
    const timer = setTimeout(() => {
      calls.delete(id);
      reject(new Error(method + " timed out"));
    }, 10000);
    calls.set(id, (reply) => {
      calls.delete(id);
      clearTimeout(timer);
      if (reply.error) reject(new Error(reply.error.message));
      else resolve(reply.result);
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const dom = async (selector, expression) =>
    evaluate("(() => { const element = document.querySelector(" + JSON.stringify(selector) + "); return " + expression + "; })()");
  const click = async (selector) => {
    await waitFor(() => dom(selector, "!!element && !element.disabled"), 10000, selector);
    await dom(selector, "element.click()");
  };
  const visible = (text) => evaluate("document.body.innerText.includes(" + JSON.stringify(text) + ")");
  const history = () => evaluate("(async () => { const p = window.piDesktop; const r = await p.invoke(p.channels.invoke.sessionGet, " +
    JSON.stringify(sessionId) + "); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.data.session.messages; })()");
  await waitFor(() => evaluate("!!window.piDesktop && !!document.querySelector('[data-nav=settings]') && !document.querySelector('.startup-splash')"),
    30000, "application ready");
  await click('[data-sidebar-session-row="' + sessionId + '"] .thread-item-main');
  await waitFor(() => visible(replacement), 10000, "alternate branch visible");

  await click('[data-message-id="remove"] button.danger');
  await waitFor(async () => !(await dom('[data-message-id="remove"]', "!!element")), 10000, "deleted turn gone");
  assert(!(await history()).some(({ id }) => id === "remove" || id === "remove-answer"));
  assert((await history()).some(({ content }) => content === prefix));
  console.log("PASS Electron message deletion");

  await click('[data-message-id="alternate"] .revision-nav:first-child');
  await waitFor(() => visible(original), 10000, "original revision visible");
  assert(!(await visible(replacement)));
  assert((await history()).some(({ id, content }) => id === "original" && content === original));
  console.log("PASS Electron revision activation");

  const composer = '.composer-input[contenteditable="true"]';
  const stopped = async (text) => {
    await waitFor(() => dom(composer, "!!element"), 10000, "composer ready");
    await dom(composer, "element.focus()");
    await send("Input.insertText", { text });
    await click(".send-btn");
    await waitFor(() => requests.has(text), 15000, "loopback model received " + text);
    if (text === partialPrompt) await waitFor(() => visible(partial), 10000, "partial reply rendered");
    await click(".stop-btn");
    await waitFor(async () => !(await dom(".stop-btn", "!!element")), 15000, "Stop completed");
  };
  await stopped(pending);
  await waitFor(() => dom(composer, "element?.innerText.trim() === " + JSON.stringify(pending)), 10000, "draft restored");
  assert(!(await history()).some(({ content }) => content === pending));
  console.log("PASS Electron Stop restores unanswered draft");

  // Clear the restored draft through the actual editor before the next send.
  await dom(composer, "element.focus()");
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65,
    modifiers: process.platform === "darwin" ? 4 : 2 });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65 });
  await stopped(partialPrompt);
  await waitFor(async () => (await history()).some(({ content, status }) => content === partial && status === "aborted"),
    10000, "partial reply persisted as aborted");
  assert.equal(await dom(composer, "element?.innerText.trim()"), "");
  assert((await history()).some(({ content }) => content === partialPrompt));
  console.log("PASS Electron Stop preserves a started reply");
  await evaluate("(() => { const p = window.piDesktop; void p.invoke(p.channels.invoke.appQuit); return true; })()");
  await waitFor(() => child.exitCode !== null, 15000, "Electron shutdown");
  assert.equal(child.exitCode, 0);
  await host.start();
  const { session: reopened } = await host.call("session.get", { id: sessionId });
  assert(reopened.messages.some(({ id, content }) => id === "original" && content === original));
  assert(reopened.messages.some(({ content, status }) => content === partial && status === "aborted"));
  assert(!reopened.messages.some(({ id, content }) => id === "remove" || id === "remove-answer" || content === pending));
  console.log("PASS Electron history actions survive restart");
} catch (error) {
  console.error(output.slice(-8000));
  throw error;
} finally {
  socket?.close();
  if (child && child.exitCode === null && child.signalCode === null) child.kill();
  if (exited) await exited.catch(() => undefined);
  await host.stop();
  provider.closeAllConnections();
  await new Promise((resolve) => provider.close(resolve));
  await rm(root, { recursive: true, force: true });
}
