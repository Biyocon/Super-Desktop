import {
  conductorGateQuestions, conductorProcessModel, type ConductorRun,
} from "@pi-desktop/conductor-runtime/engine";
import type {
  ConductorDeliverableKind, ConductorGate, ConductorProcessStepView, ConductorProcessView, ConductorReportView, ConductorStage,
} from "@pi-desktop/shared";

type Profile = ReturnType<typeof conductorProcessModel>["profiles"][number]["profile"];
type Step = ReturnType<typeof conductorProcessModel>["profiles"][number]["steps"][number];

function sameProfile(profile: Profile, admission: ConductorRun["admission"]): boolean {
  return profile.purpose === admission.purpose && profile.entry === admission.entry
    && (profile.purpose === "implementation" || profile.deliverable === admission.deliverable);
}

/**
 * Draw this run's process from the pinned engine's process model (D7) and gate
 * questions (D4). The description is static; the state of each step comes only
 * from the run's recorded gate decisions, so a step is shown as passed only when
 * a receipted GateRecord passed it. Returns undefined for a record format the
 * model does not describe.
 */
export function projectProcess(run: ConductorRun): ConductorProcessView | undefined {
  const model = conductorProcessModel();
  if (model.recordFormatVersion !== run.recordFormatVersion) return undefined;
  const description = model.profiles.find(item => sameProfile(item.profile, run.admission));
  if (!description) return undefined;
  const questions = conductorGateQuestions().filter(row => row.purpose === run.admission.purpose);
  const finished = run.status !== "running" && run.status !== "rework";
  // Analysis Gate C can hold a producer and a critic step for one stage; the
  // engine tells them apart by the record's analysis mode and run.analysisMode.
  const split = (mode: string) => mode === "producer" || mode === "critic";
  const sameStep = (step: Step, stage: string, mode: string | null | undefined) =>
    step.stage === stage && (!split(step.mode) || mode === undefined || mode === step.mode);
  const exact = description.steps.findIndex(step => step.stage === run.currentStage && (!split(step.mode) || run.analysisMode === step.mode));
  const active = finished ? -1 : exact >= 0 ? exact : description.steps.findIndex(step => step.stage === run.currentStage);
  const steps = description.steps.map((step, index): ConductorProcessStepView => {
    const records = run.history.filter(record => record.kind === "evaluated" && record.gate === step.gate
      && sameStep(step, record.stage, record.analysis?.mode));
    const last = records.at(-1);
    // The active step wins over an earlier pass: a rework that returns here is
    // being redone, and every later step must pass again before it counts.
    const state: ConductorProcessStepView["state"] = index === active ? "current"
      : last?.decision === "escalate" || last?.decision === "abort" ? "escalated"
      : last?.decision === "rework" ? "rework"
      : active >= 0 && index > active ? "pending"
      : last?.decision === "pass" ? "passed" : "pending";
    const row = questions.find(item => item.gate === step.gate);
    return {
      stage: step.stage as ConductorStage, gate: step.gate as ConductorGate, mode: step.mode, deliverable: step.deliverable,
      ...(row ? { question: { ...row.question }, expected: { ...row.deliverable } } : {}),
      state,
      rework: step.rework.map(edge => edge.outcome.kind === "rework"
        ? { defect: edge.defect, target: edge.outcome.target as ConductorStage } : { defect: edge.defect }),
    };
  });
  return {
    processModel: model.processModel, recordFormat: 5, steps,
    skips: description.skips.map(skip => ({ stage: skip.stage as ConductorStage, gate: skip.gate as ConductorGate, reason: skip.reason,
      recorded: run.history.some(record => record.kind === "skipped" && record.gate === skip.gate) })),
    ...(description.reportProducer ? { reportProducer: description.reportProducer as ConductorStage } : {}),
  };
}

/** Display label (D3 step 1) for a saved report, taken from the matching process step. */
export function reportDeliverable(process: ConductorProcessView | undefined, kind: ConductorReportView["kind"], stage: ConductorStage): ConductorDeliverableKind | undefined {
  if (!process) return undefined;
  const step = (mode: string) => process.steps.find(item => item.stage === stage && item.mode === mode)?.deliverable;
  if (kind === "candidate") return step("producer");
  if (kind === "challenge") return step("critic");
  if (kind === "decision" || kind === "specialist") return step("specialist");
  if (kind === "analysis") return step("specialist") ?? step("producer");
  return undefined;
}
