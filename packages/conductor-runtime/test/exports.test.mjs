import assert from "node:assert/strict";
import test from "node:test";
import {
  admitRunRequest, captureIntakeMaterial, CONDUCTOR_ENTRIES, CONDUCTOR_GATE_QUESTIONS_VERSION, CONDUCTOR_INTAKE_CONTRACT_VERSION,
  CONDUCTOR_PROCESS_MODEL_VERSION, conductorGateQuestions, conductorIntakeContract, conductorProcessModel, prepareRunRequest,
} from "../dist/engine.mjs";

// The rc.8 exports are engine-owned and tested upstream. These checks pin their
// shape in the built engine Desktop ships, so a pin that drops or changes them
// fails here before a consumer reads a different process or intake contract.
const owner = "owned-exports-fixture";
const materials = [captureIntakeMaterial("current-request", "Explain the fixture.", { sessionId: owner, eventIndex: 0 })];

test("process model describes the nine admitted profiles for record format 5", () => {
  const model = conductorProcessModel();
  assert.equal(model.processModel, CONDUCTOR_PROCESS_MODEL_VERSION);
  assert.equal(model.recordFormatVersion, 5);
  assert.deepEqual(model.profiles.map(({ profile }) => [profile.purpose, profile.entry, profile.deliverable ?? null]), [
    ...CONDUCTOR_ENTRIES.map(entry => ["implementation", entry, null]),
    ...CONDUCTOR_ENTRIES.flatMap(entry => [["analysis", entry, "answer"], ["analysis", entry, "recommendations"]]),
  ]);
  assert.deepEqual(model.subordinateLoops, [{ owner: "headsman", stage: "ralph" }]);
  for (const { profile, steps, skips } of model.profiles) {
    assert.ok(steps.length > 0 && steps.every(step => step.gate && step.deliverable), JSON.stringify(profile));
    assert.ok(skips.every(skip => !steps.some(step => step.stage === skip.stage)), "A skipped stage is never also a step");
  }
});

test("gate questions cover every gate a profile uses in English, Danish and Chinese", () => {
  const rows = conductorGateQuestions();
  assert.equal(CONDUCTOR_GATE_QUESTIONS_VERSION, 1);
  const used = new Set(conductorProcessModel().profiles.flatMap(({ profile, steps }) => steps.map(step => `${profile.purpose}:${step.gate}`)));
  assert.deepEqual(new Set(rows.map(row => `${row.purpose}:${row.gate}`)), used);
  for (const row of rows) for (const text of [row.question, row.deliverable]) for (const language of ["en", "da", "zh"]) assert.ok(text[language].trim(), `${row.gate} ${language}`);
});

test("intake contract and shared run-request validation agree on a new run", () => {
  const contract = conductorIntakeContract();
  assert.equal(contract.version, CONDUCTOR_INTAKE_CONTRACT_VERSION);
  assert.deepEqual(Object.keys(contract.selection).sort(), ["deliverable", "entry", "plan", "planSources", "purpose", "rationale", "scopeSources"]);
  assert.deepEqual(contract.selection.entry.enum, [...CONDUCTOR_ENTRIES]);
  assert.ok(contract.instruction.choose && contract.instruction.sources);
  const request = { purpose: "analysis", entry: "strategist", deliverable: "recommendations", rationale: "Owner asked for options.",
    scopeSources: ["current-request"], objective: "Explain the fixture.", acceptanceCriteria: ["Lists two options."], authority: { owner } };
  assert.equal(prepareRunRequest(request).objective, "Explain the fixture.");
  assert.deepEqual(admitRunRequest(request, materials).admission.entry, "strategist");
  assert.throws(() => admitRunRequest({ ...request, acceptanceCriteria: [] }, materials), /acceptanceCriteria/);
  assert.throws(() => admitRunRequest({ ...request, entry: "headsman" }, materials));
  assert.throws(() => prepareRunRequest({ ...request, closeoutAuthorization: {} }), /host-only/);
});
