import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { admitRun, decodeReadWindow } from "./admission.js";
import type { ConductorIntakeSelector } from "./intake-selection.js";
import type { ConductorHost } from "./store.js";

// The host Read tool renders `[path#TAG]` plus `N:` prefixes. Intake material is
// cited by file line, so it must carry the file text, not that rendering.
const README = "# Conductor UI test\n\nHarmless fixture.\n\n`calc.js` exports `add(a, b)`.\n";
const window = "[README.md#5C6D]\n1:# Conductor UI test\n2:\n3:Harmless fixture.\n4:\n5:`calc.js` exports `add(a, b)`.";

describe("decodeReadWindow", () => {
  it("returns LF text whose line N is the file's line N", () => {
    const text = decodeReadWindow(window, 5);
    expect(text.split("\n")[4]).toBe("`calc.js` exports `add(a, b)`.");
    expect(text).toBe(README.slice(0, -1));
    expect(text).not.toContain("#5C6D");
  });
  it("keeps colons and line-number-like content inside a line", () => {
    expect(decodeReadWindow("[a.txt#ABCD]\n1:2:3\n2:x:y", 2)).toBe("2:3\nx:y");
  });
  it.each([
    ["missing header", "1:a", 1],
    ["count mismatch", "[a.txt#ABCD]\n1:a\n2:b", 1],
    ["gap in numbering", "[a.txt#ABCD]\n1:a\n3:b", 2],
    ["unprefixed line", "[a.txt#ABCD]\na", 1],
    ["empty file", "[a.txt#ABCD]\n", 0],
    ["whitespace only", "[a.txt#ABCD]\n1: ", 1],
    ["invalid count", "[a.txt#ABCD]\n1:a", "1"],
  ])("fails closed on %s", (_name, value, count) => {
    expect(() => decodeReadWindow(value as string, count)).toThrow("CONDUCTOR_MATERIAL_INCOMPLETE");
  });
});

it("admitRun captures raw file text so critic line spans address the real lines", async () => {
  const root = mkdtempSync(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "conductor-material-"));
  try {
    writeFileSync(join(root, "README.md"), README);
    const host: ConductorHost = { async call<T>(method: string) {
      if (method === "conductorStore.captureSource") return { fingerprint: `sha256:${"a".repeat(64)}` } as T;
      if (method === "tools.execute") return { ok: true, content: { root: "workspace", truncated: false, offset: 0,
        lineCount: 5, totalLines: 5, content: window } } as T;
      throw new Error(`Unexpected external call: ${method}`);
    } };
    const select: ConductorIntakeSelector = async () => ({ contractVersion: 1, dispatchId: "intake-dispatch", workerId: "intake-worker", modelId: "fixture",
      status: "completed", turns: 1, response: { purpose: "analysis", entry: "detective", deliverable: "answer", rationale: "Fixture intake.", scopeSources: ["current-request"] } });
    const { run } = await admitRun(host, { requestId: randomUUID(), sessionId: "owned-material", projectPath: root, purpose: "analysis",
      objective: "Check README.", scope: ["README.md"], allowedPaths: [], excludedPaths: [], acceptanceCriteria: ["Cites README.md."],
      materialPaths: ["README.md"], qualityCommands: [] }, select);
    const material = run.admission.materials.find(item => item.selector === "README.md");
    expect(material?.content.split("\n")[4]).toBe("`calc.js` exports `add(a, b)`.");
    expect(material?.content.startsWith("# Conductor UI test")).toBe(true);
    const request = run.admission.materials.find(item => item.selector === "current-request");
    expect(request?.content).toContain("host-read-text-v1");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
