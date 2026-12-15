/**
 * Versioned, read-only description of the Conductor process for hosts.
 *
 * Hosts draw the process from this export instead of copying it. Every value is
 * derived from the same routing and validation functions the driver applies, so
 * the description cannot disagree with a run. It never decides a gate, grants
 * authority or changes a run.
 * @module @deepseek-ai/dsh-conductor/process-model
 */
import { ANALYSIS_CHALLENGE_DEFECTS, criticDefectProblem } from './analysis-challenge.ts'
import { ANALYSIS_ENVELOPE_DEFECTS, analysisDefectProblem } from './analysis.ts'
import { admittedRoute, analysisReworkTarget, CONDUCTOR_ENTRIES, GATED_STAGES, reportProducer, transitionRoute } from './intake.ts'
import { routeGate, stageDefectClass } from './routing.ts'
import { gateOfStage } from './state.ts'
import type { ConductorAdmission, ConductorEntry, ConductorRun, ConductorStage, DefectClass, GateId, RepairReturn, ReportDeliverable } from './types.ts'

/** Version of the process description; it changes only together with a version decision. */
export const CONDUCTOR_PROCESS_MODEL_VERSION = 1

/** The run record format this process description reads. */
export const CONDUCTOR_PROCESS_RECORD_FORMAT = 5

/** One admitted combination of purpose, entry and deliverable. */
export type ConductorProcessProfile =
  | { purpose: 'implementation'; entry: ConductorEntry }
  | { purpose: 'analysis'; entry: ConductorEntry; deliverable: ReportDeliverable }

/** How a stage takes part in a profile. */
export type ConductorStepMode = 'specialist' | 'producer' | 'critic'

/** The kind of deliverable a step produces (D3 step 1: a display label, not a content check). */
export type ConductorDeliverableKind =
  | 'scope-report' | 'plan' | 'execution-baseline' | 'implementation' | 'audit' | 'integration' | 'decision-record'
  | 'prerequisite-report' | 'report-candidate' | 'analysis-challenge' | 'report-decision'

/** What the driver does when a step reports a defect class. */
export type ConductorReworkOutcome =
  | { kind: 'rework'; target: ConductorStage; repairReturns: RepairReturn[] }
  | { kind: 'escalate' }

/** One defect class a step can report and the driver's outcome for it while the gate's rework limit lasts. */
export interface ConductorReworkEdge {
  defect: DefectClass
  outcome: ConductorReworkOutcome
}

/** One gated step of a profile, in run order. */
export interface ConductorProcessStep {
  stage: ConductorStage
  gate: GateId
  mode: ConductorStepMode
  deliverable: ConductorDeliverableKind
  rework: ConductorReworkEdge[]
}

/** A gated stage the profile records as an explicit skip, never as an approval. */
export interface ConductorProcessSkip {
  stage: ConductorStage
  gate: GateId
  reason: 'supplied-work' | 'profile-not-applicable'
}

/** The process of one profile. */
export interface ConductorProcessDescription {
  profile: ConductorProcessProfile
  route: ConductorStage[]
  steps: ConductorProcessStep[]
  skips: ConductorProcessSkip[]
  reportProducer?: ConductorEntry
}

/** The complete versioned process description. */
export interface ConductorProcessModel {
  processModel: typeof CONDUCTOR_PROCESS_MODEL_VERSION
  recordFormatVersion: typeof CONDUCTOR_PROCESS_RECORD_FORMAT
  gates: { stage: ConductorStage; gate: GateId }[]
  /** A structurally invalid output returns to its own stage as a report defect; an authority violation escalates. */
  invalidOutput: 'report-rework-to-same-stage'
  /** Run state that escalates instead of following a rework edge: an exhausted per-gate rework limit or a critical critic finding. */
  escalatesInstead: ('rework-limit-exhausted' | 'critical-critic-finding')[]
  /** Ralph runs only as the Headsman's subordinate loop and owns no gate. */
  subordinateLoops: { owner: ConductorStage; stage: ConductorStage }[]
  profiles: ConductorProcessDescription[]
}

const IMPLEMENTATION_DELIVERABLES: Record<string, ConductorDeliverableKind> = {
  detective: 'scope-report', strategist: 'plan', 'devils-advocate': 'execution-baseline', headsman: 'implementation',
  auditor: 'audit', integrator: 'integration', arbiter: 'decision-record',
}

/**
 * List every admitted profile: three for implementation and six for analysis.
 * @returns profiles in a stable order.
 */
export function conductorProcessProfiles(): ConductorProcessProfile[] {
  return [
    ...CONDUCTOR_ENTRIES.map(entry => ({ purpose: 'implementation' as const, entry })),
    ...CONDUCTOR_ENTRIES.flatMap(entry => (['answer', 'recommendations'] as const)
      .map(deliverable => ({ purpose: 'analysis' as const, entry, deliverable }))),
  ]
}

// Routing reads only purpose, entry and deliverable; material provenance never changes a route.
function admissionOf(profile: ConductorProcessProfile): ConductorAdmission {
  return { ...profile } as ConductorAdmission
}

function gate(stage: ConductorStage): GateId {
  return gateOfStage(stage) as GateId
}

// The validators filter defects first, so transitionRoute rejecting an edge here is a driver/export disagreement and throws.
function edge(
  admission: ConductorAdmission, stage: ConductorStage, analysisMode: ConductorRun['analysisMode'], defect: DefectClass, target: ConductorStage,
): ConductorReworkEdge {
  const { repairReturns } = transitionRoute({ admission, analysisMode, currentStage: stage, repairReturns: [] }, 'rework', defect, target)
  return { defect, outcome: { kind: 'rework', target, repairReturns } }
}

function implementationStep(admission: ConductorAdmission, stage: ConductorStage): ConductorProcessStep {
  const defects = [...new Set<DefectClass>(['scope', 'plan', stageDefectClass(stage)])]
  const rework = defects.map((defect): ConductorReworkEdge => {
    const routed = routeGate(gate(stage), 'rework', defect)
    return routed.nextStage === undefined ? { defect, outcome: { kind: 'escalate' as const } }
      : edge(admission, stage, null, defect, routed.nextStage)
  })
  return { stage, gate: gate(stage), mode: 'specialist', deliverable: IMPLEMENTATION_DELIVERABLES[stage] as ConductorDeliverableKind, rework }
}

function analysisStep(admission: ConductorAdmission & { purpose: 'analysis' }, stage: ConductorStage, mode: ConductorStepMode): ConductorProcessStep {
  const producer = reportProducer(admission)
  let rework: ConductorReworkEdge[]
  let deliverable: ConductorDeliverableKind
  if (mode === 'critic') {
    deliverable = 'analysis-challenge'
    rework = ANALYSIS_CHALLENGE_DEFECTS
      .filter(defect => criticDefectProblem(admission.entry, admission.deliverable, defect) === undefined)
      .map(defect => edge(admission, stage, 'critic', defect, analysisReworkTarget(defect, producer, producer)))
  } else if (stage === 'arbiter') {
    deliverable = 'report-decision'
    rework = [edge(admission, stage, null, 'analysis', analysisReworkTarget('analysis', stage, producer))]
  } else {
    deliverable = stage === 'auditor' ? 'audit' : mode === 'producer' ? 'report-candidate' : 'prerequisite-report'
    rework = ANALYSIS_ENVELOPE_DEFECTS
      .filter(defect => analysisDefectProblem(admission, stage, 'rework', defect) === undefined)
      .map(defect => edge(admission, stage, mode === 'producer' ? 'producer' : null, defect, analysisReworkTarget(defect, stage, producer)))
  }
  return { stage, gate: gate(stage), mode, deliverable, rework }
}

function analysisSteps(admission: ConductorAdmission & { purpose: 'analysis' }, route: ConductorStage[]): ConductorProcessStep[] {
  const producer = reportProducer(admission)
  return route.flatMap((stage): ConductorProcessStep[] => {
    if (stage === 'devils-advocate') {
      // Devil's Advocate always challenges the candidate; as entry it first produces it.
      return producer === 'devils-advocate'
        ? [analysisStep(admission, stage, 'producer'), analysisStep(admission, stage, 'critic')]
        : [analysisStep(admission, stage, 'critic')]
    }
    return [analysisStep(admission, stage, stage === producer ? 'producer' : 'specialist')]
  })
}

/**
 * Describe one profile from the engine's route, routing and validation rules.
 * @param profile - an admitted combination of purpose, entry and deliverable.
 * @returns its route, steps with rework edges, and explicit skips.
 */
export function describeConductorProcess(profile: ConductorProcessProfile): ConductorProcessDescription {
  const admission = admissionOf(profile)
  const route = admittedRoute(admission)
  const entryIndex = GATED_STAGES.indexOf(profile.entry)
  const skips = GATED_STAGES.flatMap((stage, index): ConductorProcessSkip[] => index < entryIndex
    ? [{ stage, gate: gate(stage), reason: 'supplied-work' }]
    : route.includes(stage) ? [] : [{ stage, gate: gate(stage), reason: 'profile-not-applicable' }])
  if (admission.purpose === 'implementation') {
    return { profile, route, steps: route.slice(route.indexOf(profile.entry)).map(stage => implementationStep(admission, stage)), skips }
  }
  return { profile, route, steps: analysisSteps(admission, route), skips, reportProducer: reportProducer(admission) }
}

/**
 * Build the complete versioned process description (D7).
 * @returns a fresh description; callers may keep or change their copy.
 */
export function conductorProcessModel(): ConductorProcessModel {
  return {
    processModel: CONDUCTOR_PROCESS_MODEL_VERSION,
    recordFormatVersion: CONDUCTOR_PROCESS_RECORD_FORMAT,
    gates: GATED_STAGES.map(stage => ({ stage, gate: gate(stage) })),
    invalidOutput: 'report-rework-to-same-stage',
    escalatesInstead: ['rework-limit-exhausted', 'critical-critic-finding'],
    subordinateLoops: [{ owner: 'headsman', stage: 'ralph' }],
    profiles: conductorProcessProfiles().map(describeConductorProcess),
  }
}
