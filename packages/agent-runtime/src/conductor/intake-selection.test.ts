import { createServer, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { captureIntakeMaterial, conductorIntakeContract } from "@pi-desktop/conductor-runtime/engine";
import type { RuntimeProviderConfig } from "../provider-binding.js";
import { admitConductorSelection, conductorIntakePrompt, createConductorIntakeSelector, type ConductorIntakeMandate } from "./intake-selection.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanups.splice(0)) await close(); });

const sessionId = "owner-intake";
const materials = [
  captureIntakeMaterial("current-request", "Review plan.md and say whether it holds.", { sessionId: sessionId as never, eventIndex: 0 }),
  captureIntakeMaterial("plan.md", "1. Add the cache.\n2. Measure it."),
];
function mandate(overrides: Partial<ConductorIntakeMandate> = {}): ConductorIntakeMandate {
  return { sessionId, objective: "Review the supplied plan.", purpose: "analysis", scope: ["plan.md"], allowedPaths: [], excludedPaths: [],
    acceptanceCriteria: ["States whether the plan holds."], constraints: ["No external effects."], ...overrides };
}

describe("The Conductor's intake selection (D8)", () => {
  it("builds the prompt from the pinned engine contract, not a Desktop copy", () => {
    const contract = conductorIntakeContract();
    const prompt = conductorIntakePrompt(mandate(), materials, { dispatchId: "d", workerId: "w" });
    expect(prompt.systemPrompt).toContain(contract.instruction.choose);
    expect(prompt.systemPrompt).toContain(contract.instruction.sources);
    expect(prompt.systemPrompt).toContain(JSON.stringify(contract.selection));
    expect(prompt.systemPrompt).toContain("fixed purpose analysis");
    const task = JSON.parse(prompt.task);
    expect(task.identity).toEqual({ stage: "conductor", mode: "intake", dispatchId: "d", workerId: "w" });
    expect(task.materials.map((item: { selector: string }) => item.selector)).toEqual(["current-request", "plan.md"]);
    expect(task.mandate).not.toHaveProperty("allowedPaths");
  });

  it("admits the chosen entry and deliverable, including a supplied plan", () => {
    const admitted = admitConductorSelection({ purpose: "analysis", entry: "devils-advocate", deliverable: "recommendations",
      rationale: "The owner supplied a plan to challenge.", scopeSources: ["current-request"], plan: ["Add the cache.", "Measure it."], planSources: ["plan.md"] },
    mandate(), materials);
    expect(admitted.admission).toMatchObject({ purpose: "analysis", entry: "devils-advocate", deliverable: "recommendations" });
    expect(admitted.admission.planSources).toEqual([materials[1]?.id]);
    expect(admitted.acceptanceCriteria).toEqual(["States whether the plan holds."]);
  });

  it("never lets the selection change the owner's purpose or add mandate fields", () => {
    expect(() => admitConductorSelection({ purpose: "implementation", entry: "detective", rationale: "Write it." }, mandate(), materials))
      .toThrow("CONDUCTOR_INTAKE_PURPOSE_MISMATCH");
    expect(() => admitConductorSelection({ purpose: "analysis", entry: "detective", deliverable: "answer", rationale: "x", allowedPaths: ["src"] }, mandate(), materials))
      .toThrow("CONDUCTOR_INTAKE_SELECTION_INVALID");
    expect(() => admitConductorSelection(["detective"], mandate(), materials)).toThrow("CONDUCTOR_INTAKE_SELECTION_INVALID");
  });

  it("rejects selections the engine refuses: unknown sources, missing rationale or deliverable, invented entries", () => {
    for (const value of [
      { purpose: "analysis", entry: "detective", deliverable: "answer", rationale: "x", scopeSources: ["notes.md"] },
      { purpose: "analysis", entry: "detective", deliverable: "answer" },
      { purpose: "analysis", entry: "detective", rationale: "x" },
      { purpose: "analysis", entry: "headsman", deliverable: "answer", rationale: "x" },
    ]) expect(() => admitConductorSelection(value, mandate(), materials)).toThrow("CONDUCTOR_INTAKE_SELECTION_INVALID");
    expect(() => admitConductorSelection({ purpose: "implementation", entry: "detective", deliverable: "answer", rationale: "x" },
      mandate({ purpose: "implementation" }), materials)).toThrow("CONDUCTOR_INTAKE_SELECTION_INVALID");
  });

  async function provider(reply: (response: ServerResponse) => void) {
    const bodies: Record<string, unknown>[] = [];
    const server = createServer(async (request, response) => {
      const parts: Buffer[] = []; for await (const part of request) parts.push(Buffer.from(part));
      bodies.push(JSON.parse(Buffer.concat(parts).toString()));
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      reply(response);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture server missing port");
    const origin = `http://127.0.0.1:${address.port}`;
    const realFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      if (url.origin !== origin) return Promise.reject(new Error("Non-fixture network denied"));
      return realFetch(input, init);
    });
    cleanups.push(async () => { server.closeAllConnections(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); });
    const config: RuntimeProviderConfig = { id: "intake-fixture", name: "Fixture", baseUrl: `${origin}/v1`, modelId: "fixture-model",
      apiKey: "task-owned-fixture-key", apiStyle: "openai-completions", authKind: "api-key", supportsReasoning: false, supportedThinkingLevels: ["off"] };
    return { select: createConductorIntakeSelector({ provider: config, thinkingLevel: "off" }), bodies };
  }
  const send = (response: ServerResponse, text: string) => {
    response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fixture-model", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 1, model: "fixture-model", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ id: "c", choices: [], usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 } })}\n\n`);
    response.end("data: [DONE]\n\n");
  };

  it("makes one tool-less call and records the model, usage and exact response", async () => {
    const selection = { purpose: "analysis", entry: "detective", deliverable: "answer", rationale: "Start from scope.", scopeSources: ["current-request"] };
    const fixture = await provider(response => send(response, JSON.stringify(selection)));
    const result = await fixture.select(mandate(), materials, new AbortController().signal);
    expect(result).toMatchObject({ contractVersion: 1, modelId: expect.stringContaining("fixture-model"), status: "completed", response: selection,
      usage: { inputTokens: 21, outputTokens: 9 } });
    expect(fixture.bodies).toHaveLength(1);
    expect(fixture.bodies[0]?.tools).toBeUndefined();
    expect(fixture.bodies[0]?.max_tokens ?? fixture.bodies[0]?.max_completion_tokens).toBe(4096);
  });

  it("refuses prose instead of guessing an entry", async () => {
    const fixture = await provider(response => send(response, "Start with the Detective."));
    await expect(fixture.select(mandate(), materials, new AbortController().signal)).rejects.toThrow("CONDUCTOR_INTAKE_OUTPUT_INVALID_JSON");
  });

  it("stops when the admission is cancelled", async () => {
    const controller = new AbortController();
    controller.abort(new Error("CONDUCTOR_CANCELLED"));
    const fixture = await provider(response => send(response, "{}"));
    await expect(fixture.select(mandate(), materials, controller.signal)).rejects.toThrow("CONDUCTOR_CANCELLED");
    expect(fixture.bodies).toHaveLength(0);
  });
});
