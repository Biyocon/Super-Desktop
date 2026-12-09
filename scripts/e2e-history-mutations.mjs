#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { HostProcess } from "../packages/host-runtime/dist/host-process.js";
import { MAX_HOST_STDIN_LINE_BYTES } from "../packages/shared/dist/index.js";
import { createTempDataDir } from "./e2e/boot.mjs";
import { resolveHostBinary } from "./e2e/host.mjs";

// Generate deterministic, incompressible PNG fixtures locally.
function screenshot(seed) {
  const side = 1024;
  const pixels = Buffer.alloc((side * 3 + 1) * side);
  let state = seed;
  for (let y = 0; y < side; y++) {
    for (let x = 1; x <= side * 3; x++) {
      state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
      pixels[y * (side * 3 + 1) + x] = state & 255;
    }
  }
  function chunk(name, bytes) {
    const body = Buffer.concat([Buffer.from(name), bytes]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length);
    const checksum = Buffer.alloc(4); checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, body, checksum]);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(side); header.writeUInt32BE(side, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

const dataDir = createTempDataDir("pi-history-mutations-");
const createdAt = "2026-10-24T19:00:00.000Z";
const binaryPath = resolveHostBinary();
const start = () => new HostProcess({ binaryPath, dataDir, onStderr: (text) => process.stderr.write(text) });
let host = start();
const message = (id, role, content) => ({ id, role, content, createdAt });
let maxMutationBytes = 0;
const mutation = (method, params) => {
  const size = Buffer.byteLength(JSON.stringify({ method, params }));
  assert.ok(size < 512, "existing-history operations use identifiers and flags");
  maxMutationBytes = Math.max(maxMutationBytes, size);
  return host.call(method, params, 130_000);
};

try {
  await host.handshake();
  const { session } = await host.call("session.create", { title: "Large image history", mode: "agent" });
  const sessionId = session.id;
  const append = (row, turnId) => host.call("session.appendMessage", { sessionId, message: row, turnId });
  const toolRows = [];
  let uniqueBytes = 0;
  await append(message("image-root", "user", "Keep this screenshot history"));
  for (let index = 0; uniqueBytes <= MAX_HOST_STDIN_LINE_BYTES; index++) {
    const data = screenshot(index + 1);
    const toolResult = { content: [{ type: "image", mimeType: "image/png", data }] };
    const id = "tool-" + index;
    const row = {
      ...message(id, "tool", JSON.stringify(toolResult, null, 2)),
      toolName: "Screenshot", toolCallId: id, toolStatus: "success", toolResult,
    };
    uniqueBytes += data.length;
    toolRows.push(row);
    await append(row);
  }
  assert.equal(new Set(toolRows.map((row) => row.toolResult.content[0].data)).size, toolRows.length);
  const oldUpload = { sessionId, messages: toolRows.slice(0, 9) };
  await assert.rejects(host.call("session.replaceMessages", oldUpload), { errorCode: "LIMIT_EXCEEDED" });
  const path = join(dataDir, "sessions", sessionId + ".jsonl");
  assert.ok((await stat(path)).size > MAX_HOST_STDIN_LINE_BYTES, "unique history alone exceeds the old upload limit");

  const { turnId } = await host.call("session.beginTurn", { sessionId });
  const pending = message("pending", "user", "Return to my draft");
  await append(pending, turnId);
  await assert.rejects(
    mutation("session.deleteMessage", { sessionId, messageId: pending.id }),
    { errorCode: "TURN_RUNNING" },
  );
  const retract = () => mutation("session.retractPendingPrompt", { sessionId, userMessageId: pending.id, turnId });
  assert.equal((await retract()).reason, "turn_running");
  await host.call("session.endTurn", { turnId, status: "aborted", createNotification: false });
  assert.equal((await retract()).retracted, true);
  assert.equal((await retract()).retracted, false);

  const root = message("revision-root", "user", "A later question");
  const original = message("revision-original", "assistant", "Original archived answer");
  await append(root);
  await append(original);
  const archived = await host.call("session.truncateFrom", { sessionId, fromMessageId: root.id }, 130_000);
  assert.ok(archived.revision);
  await append({
    ...root, id: "revision-new-root", revisionRootId: root.id,
    revisionCount: archived.revision.revisionCount, activeRevision: archived.revision.activeRevision,
  });
  await append(message("revision-new", "assistant", "Replacement answer"));
  assert.equal((await host.call("session.saveActiveRevision", { sessionId })).saved?.archived, true);
  const { revisions } = await host.call("session.listRevisions", { sessionId, rootUserId: root.id });
  assert.ok(revisions.length >= 2);
  assert.deepEqual(await mutation("session.activateRevision", {
    sessionId, rootUserId: root.id, revisionIndex: revisions[0].revisionIndex,
    requireCanonicalPrefix: true, returnMessages: false,
  }), { ok: true });
  const activated = (await host.call("session.get", { id: sessionId, messageLimit: 2 })).session;
  assert.equal(activated.messages.at(-1).id, original.id);
  const removed = await mutation("session.deleteMessage", { sessionId, messageId: root.id });
  assert.deepEqual(removed, { ok: true, deleted: true, deletedCount: 2 });
  const repeated = await mutation("session.deleteMessage", { sessionId, messageId: root.id });
  assert.equal(repeated.deleted, false);

  await host.dispose();
  host = start();
  await host.handshake();
  for (const [index, expected] of toolRows.entries()) {
    const { session: page } = await host.call("session.get", { id: sessionId, messageBefore: index + 2, messageLimit: 1 });
    assert.equal(page.messages[0].id, expected.id);
    assert.deepEqual(page.messages[0].toolResult, expected.toolResult);
    assert.equal(page.messages[0].content, expected.content);
  }
  const last = (await host.call("session.get", { id: sessionId, messageLimit: 1 })).session;
  assert.equal(last.messages[0].id, toolRows.at(-1).id);
  const raw = await readFile(path, "utf8");
  assert.equal(raw.split('"binaryStorage"').length - 1, toolRows.length);
  console.log("PASS E2E-SESSION-large-history-mutations", { uniqueImageBytes: uniqueBytes, maxMutationBytes });
} finally {
  await host.dispose();
  await rm(dataDir, { recursive: true, force: true });
}
