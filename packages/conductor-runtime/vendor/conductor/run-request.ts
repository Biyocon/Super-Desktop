/**
 * Validation of a model-facing request that starts or resumes a Conductor run.
 *
 * The `conductor` tool and any other host that starts runs share these checks,
 * so a request that one host accepts is never rejected by another.
 * @module @deepseek-ai/dsh-conductor/run-request
 */
import { admitIntake, requireAnalysisCriteria } from './intake.ts'
import type { ConductorAdmission, ConductorAuthority, IntakeMaterial } from './types.ts'

/** Model-supplied fields of a request that starts or resumes a run. */
export interface ConductorRunRequest {
  purpose: string
  entry: string
  deliverable?: string
  rationale?: string
  materialFiles?: string[]
  scopeSources?: string[]
  plan?: string[]
  planSources?: string[]
  objective: string
  scope?: string[]
  inputArtifacts?: string[]
  allowedPaths?: string[]
  excludedPaths?: string[]
  sourceBaseline?: string
  constraints?: string[]
  acceptanceCriteria?: string[]
  authority?: { owner: string }
  runId?: string
}

/** Fields checked before any material is captured, shared by new and resumed runs. */
export interface PreparedRunRequest {
  objective: string
  authority: ConductorAuthority
  allowedPaths: string[]
  excludedPaths: string[]
  materialFiles: string[]
}

/** A new-run request admitted against its captured materials. */
export interface AdmittedRunRequest {
  admission: ConductorAdmission
  scope: string[]
  inputArtifacts: string[]
  constraints: string[]
  acceptanceCriteria: string[]
  sourceBaseline?: string
}

/**
 * Validate an optional list of normalized, distinct strings.
 * @param value - model-supplied list; absent means empty.
 * @param field - request field named in errors.
 * @returns a copy of the list.
 */
export function normalizedStringList(value: readonly string[] | undefined, field: string): string[] {
  const items = value ?? []
  if (items.some(item => item.length === 0 || item !== item.trim())) {
    throw new Error(`Conductor ${field} must contain only non-empty normalized strings`)
  }
  if (new Set(items).size !== items.length) throw new Error(`Conductor ${field} must not contain duplicates`)
  return [...items]
}

function normalizedPathList(value: readonly string[] | undefined, field: string): string[] {
  const paths = value ?? []
  if (paths.some(path => path.length === 0 || path !== path.trim())) {
    throw new Error(`Conductor ${field} must contain only non-empty normalized paths`)
  }
  if (new Set(paths).size !== paths.length) throw new Error(`Conductor ${field} must not contain duplicates`)
  return [...paths]
}

/**
 * Check the fields every run request needs before material capture.
 * Attribution is accepted; model-supplied closeout authorization never is.
 * @param request - model-supplied request.
 * @returns normalized objective, attribution, path limits and cited material files.
 */
export function prepareRunRequest(request: ConductorRunRequest): PreparedRunRequest {
  if (Object.hasOwn(request, 'closeoutAuthorization')) {
    throw new Error('Conductor closeout authorization is host-only and is not accepted by the model-facing tool')
  }
  const objective = request.objective.trim()
  if (objective.length === 0) throw new Error('Conductor objective must be a non-empty string')
  const owner = request.authority?.owner
  if (typeof owner !== 'string' || owner.length === 0 || owner !== owner.trim()) {
    throw new Error('Conductor authority requires a non-empty normalized owner')
  }
  return {
    objective,
    authority: { owner },
    allowedPaths: normalizedPathList(request.allowedPaths, 'allowedPaths'),
    excludedPaths: normalizedPathList(request.excludedPaths, 'excludedPaths'),
    materialFiles: normalizedStringList(request.materialFiles, 'materialFiles'),
  }
}

/**
 * Admit a new-run request against host-captured materials.
 * Analysis requests are rejected here when they lack measurable acceptance criteria.
 * @param request - model-supplied request.
 * @param materials - the captured current request and cited files.
 * @returns the admission and the remaining normalized run fields.
 */
export function admitRunRequest(request: ConductorRunRequest, materials: readonly IntakeMaterial[]): AdmittedRunRequest {
  const admission = admitIntake({ purpose: request.purpose, entry: request.entry,
    ...request.deliverable === undefined ? {} : { deliverable: request.deliverable }, rationale: request.rationale,
    ...request.scopeSources === undefined ? {} : { scopeSources: request.scopeSources },
    ...request.plan === undefined ? {} : { plan: request.plan },
    ...request.planSources === undefined ? {} : { planSources: request.planSources },
  }, materials)
  const acceptanceCriteria = normalizedStringList(request.acceptanceCriteria, 'acceptanceCriteria')
  requireAnalysisCriteria(admission, acceptanceCriteria)
  return {
    admission,
    scope: normalizedStringList(request.scope, 'scope'),
    inputArtifacts: normalizedStringList(request.inputArtifacts, 'inputArtifacts'),
    constraints: normalizedStringList(request.constraints, 'constraints'),
    acceptanceCriteria,
    ...request.sourceBaseline === undefined ? {} : { sourceBaseline: request.sourceBaseline },
  }
}
