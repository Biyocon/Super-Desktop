/**
 * The Conductor intake contract (D8): the rule The Conductor uses to choose a
 * run's purpose, entry and deliverable, and the parameters of a new run.
 *
 * The `conductor` tool builds its description and parameters from this export,
 * and a host that cannot call the tool asks The Conductor with the same
 * contract. Either way the result passes `prepareRunRequest` and
 * `admitRunRequest` before a run exists.
 * @module @deepseek-ai/dsh-conductor/intake-contract
 */
import { CONDUCTOR_ENTRIES } from './intake.ts'

/** Version of the intake contract; it changes only together with a version decision. */
export const CONDUCTOR_INTAKE_CONTRACT_VERSION = 1

/** How to choose purpose, entry and deliverable. */
const CHOOSE = 'Supply the user\'s objective and constraints without inventing write paths or permissions. '
  + 'Propose purpose implementation or analysis and entry detective, strategist or devils-advocate, with an intake rationale. '
  + 'Analysis requires deliverable answer or recommendations and at least one measurable acceptanceCriteria item. Put deliverable requirements in acceptanceCriteria, not constraints; omission or an empty list is rejected before any specialist starts. '

/** Which sources a request may cite. */
const SOURCES = 'Use current-request and explicitly cited workspace-relative materialFiles as sources; never inspect files before this call or invent source ids. '
  + 'Scope and plan sources must reference current-request or those material paths. A supplied plan may enter devils-advocate; insufficient material receives bounded rework. '

const SELECTION_PARAMETERS = {
  purpose: { type: 'string', enum: ['implementation', 'analysis'], required: true, description: 'Implementation or read-only analysis; verification is not supported.' },
  entry: { type: 'string', enum: [...CONDUCTOR_ENTRIES], required: true, description: 'Entry justified by the supplied work; never grants execution authority.' },
  deliverable: { type: 'string', enum: ['answer', 'recommendations'], description: 'Required for analysis and forbidden for implementation.' },
  rationale: { type: 'string', description: 'Required intake rationale for a new run.' },
} as const

const SOURCE_PARAMETERS = {
  scopeSources: { type: 'array', items: { type: 'string' }, description: 'Supplied scope sources: current-request or cited material file paths.' },
  plan: { type: 'array', items: { type: 'string' }, description: 'Supplied plan steps, when present in the owner material; do not invent them.' },
  planSources: { type: 'array', items: { type: 'string' }, description: 'Supplied plan sources: current-request or cited material file paths.' },
} as const

/** Parameters of a complete new-run request, in the order the `conductor` tool shows them. */
export const CONDUCTOR_RUN_REQUEST_PARAMETERS = {
  ...SELECTION_PARAMETERS,
  materialFiles: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative text files explicitly cited in the current user message.' },
  ...SOURCE_PARAMETERS,
  objective: {
    type: 'string',
    required: true,
    description: 'The desired outcome for the Conductor run.',
  },
  constraints: {
    type: 'array',
    items: { type: 'string' },
    description: 'Non-negotiable limits or restrictions on the work. Put measurable deliverable requirements in acceptanceCriteria, not here.',
  },
  scope: {
    type: 'array',
    items: { type: 'string' },
    description: 'Files, components, or concerns included in the run.',
  },
  inputArtifacts: {
    type: 'array',
    items: { type: 'string' },
    description: 'Artifact paths or identifiers available to every specialist.',
  },
  allowedPaths: {
    type: 'array',
    items: { type: 'string' },
    description: 'Owner-authorized roots that write-capable stages may modify; omission authorizes no writes.',
  },
  excludedPaths: {
    type: 'array',
    items: { type: 'string' },
    description: 'Owner-declared roots excluded from every specialist write.',
  },
  sourceBaseline: {
    type: 'string',
    description: 'Optional source version or commit observed at intake; Detective establishes it when omitted.',
  },
  acceptanceCriteria: {
    type: 'array',
    items: { type: 'string' },
    description: 'Measurable deliverable requirements, required and non-empty for a new analysis. Report criteria must copy these strings verbatim in the same order. Constraints are restrictions, not acceptance criteria.',
  },
  authority: {
    type: 'object',
    additionalProperties: false,
    properties: {
      owner: { type: 'string', required: true },
    },
    description: 'Mandate-owner attribution only. Execution effects require a separate host-owned Gate C approval.',
  },
} as const

/** The intake contract as plain data. */
export interface ConductorIntakeContract {
  version: typeof CONDUCTOR_INTAKE_CONTRACT_VERSION
  /** Instruction text: how to choose, then which sources to cite. */
  instruction: { choose: string; sources: string }
  /** Exactly the fields `admitIntake` accepts. */
  selection: Record<string, unknown>
  /** The complete new-run request that `admitRunRequest` validates. */
  runRequest: Record<string, unknown>
}

/**
 * Return the intake contract.
 * @returns a fresh copy of the instruction text and both parameter sets.
 */
export function conductorIntakeContract(): ConductorIntakeContract {
  return structuredClone({
    version: CONDUCTOR_INTAKE_CONTRACT_VERSION,
    instruction: { choose: CHOOSE, sources: SOURCES },
    // A selection always starts a new run, so its rationale is required; the tool also resumes runs and keeps it optional.
    selection: { ...SELECTION_PARAMETERS, rationale: { ...SELECTION_PARAMETERS.rationale, required: true }, ...SOURCE_PARAMETERS },
    runRequest: CONDUCTOR_RUN_REQUEST_PARAMETERS,
  }) as ConductorIntakeContract
}
