/**
 * Gate questions as data (D4): one table that hosts render instead of keeping
 * their own wording. Rows are keyed by gate and purpose because a gate can mean
 * different things in implementation and analysis.
 * @module @deepseek-ai/dsh-conductor/gate-questions
 */
import type { ConductorStage, GateId } from './types.ts'

/** Version of the gate-question table; wording changes are reviewed together with it. */
export const CONDUCTOR_GATE_QUESTIONS_VERSION = 1

/** One text in English, Danish and Chinese. */
export interface ConductorLocalizedText {
  en: string
  da: string
  zh: string
}

/** The question one gate answers for one purpose, and the deliverable it expects. */
export interface ConductorGateQuestion {
  gate: GateId
  purpose: 'implementation' | 'analysis'
  stage: ConductorStage
  question: ConductorLocalizedText
  deliverable: ConductorLocalizedText
}

const ROWS: readonly ConductorGateQuestion[] = [
  {
    gate: 'A', purpose: 'implementation', stage: 'detective',
    question: {
      en: 'Are the problem, the scope and the current source state established well enough to plan?',
      da: 'Er problemet, omfanget og kildekodens nuværende tilstand fastlagt godt nok til at planlægge?',
      zh: '问题、范围和源代码当前状态是否已明确到足以制定计划？',
    },
    deliverable: { en: 'Scope report with the source baseline', da: 'Omfangsrapport med kildebaseline', zh: '附源代码基线的范围报告' },
  },
  {
    gate: 'B', purpose: 'implementation', stage: 'strategist',
    question: {
      en: 'Is there a plan that meets the acceptance criteria within the constraints?',
      da: 'Findes der en plan, der opfylder acceptkriterierne inden for begrænsningerne?',
      zh: '是否有在约束范围内满足验收标准的计划？',
    },
    deliverable: { en: 'Plan with steps, risks and acceptance mapping', da: 'Plan med trin, risici og kobling til acceptkriterier', zh: '包含步骤、风险及验收标准对应关系的计划' },
  },
  {
    gate: 'C', purpose: 'implementation', stage: 'devils-advocate',
    question: {
      en: 'Does the plan hold under challenge, and is its execution baseline ready for owner approval?',
      da: 'Holder planen, når den udfordres, og er dens eksekveringsbaseline klar til ejerens godkendelse?',
      zh: '计划在质疑下是否成立？其执行基线是否已可交由所有者批准？',
    },
    deliverable: { en: 'Challenge result and execution-baseline proposal', da: 'Resultat af udfordringen og forslag til eksekveringsbaseline', zh: '质疑结果和执行基线提案' },
  },
  {
    gate: 'D', purpose: 'implementation', stage: 'headsman',
    question: {
      en: 'Is the approved change implemented, with fresh passing quality evidence?',
      da: 'Er den godkendte ændring implementeret med ny, bestået kvalitetsevidens?',
      zh: '已批准的变更是否已实施，并有新的、通过的质量证据？',
    },
    deliverable: { en: 'Implementation report with quality evidence', da: 'Implementeringsrapport med kvalitetsevidens', zh: '附质量证据的实施报告' },
  },
  {
    gate: 'E', purpose: 'implementation', stage: 'auditor',
    question: {
      en: 'Does independent verification confirm that the change meets the acceptance criteria?',
      da: 'Bekræfter en uafhængig verifikation, at ændringen opfylder acceptkriterierne?',
      zh: '独立验证是否确认该变更满足验收标准？',
    },
    deliverable: { en: 'Audit report with fresh quality evidence', da: 'Auditrapport med ny kvalitetsevidens', zh: '附新质量证据的审计报告' },
  },
  {
    gate: 'F', purpose: 'implementation', stage: 'integrator',
    question: {
      en: 'Is the change integrated and ready for the final decision?',
      da: 'Er ændringen integreret og klar til den endelige afgørelse?',
      zh: '变更是否已集成并可进行最终决定？',
    },
    deliverable: { en: 'Integration report', da: 'Integrationsrapport', zh: '集成报告' },
  },
  {
    gate: 'G', purpose: 'implementation', stage: 'arbiter',
    question: {
      en: 'Is the work a GO, a NO-GO or blocked?',
      da: 'Er arbejdet GO, NO-GO eller blokeret?',
      zh: '该工作是 GO、NO-GO 还是受阻？',
    },
    deliverable: { en: 'Decision record', da: 'Beslutningsprotokol', zh: '决定记录' },
  },
  {
    gate: 'A', purpose: 'analysis', stage: 'detective',
    question: {
      en: 'Are the question and its material understood well enough to report on?',
      da: 'Er spørgsmålet og dets materiale forstået godt nok til at rapportere?',
      zh: '问题及其材料是否已理解到足以撰写报告？',
    },
    deliverable: {
      en: 'Report candidate, or a scope report when Strategist produces the report',
      da: 'Rapportkandidat, eller en omfangsrapport når Strategist udarbejder rapporten',
      zh: '报告候选；若由 Strategist 产出报告，则为范围报告',
    },
  },
  {
    gate: 'B', purpose: 'analysis', stage: 'strategist',
    question: {
      en: 'Does the report answer the question within the acceptance criteria?',
      da: 'Besvarer rapporten spørgsmålet inden for acceptkriterierne?',
      zh: '报告是否在验收标准范围内回答了问题？',
    },
    deliverable: { en: 'Report candidate', da: 'Rapportkandidat', zh: '报告候选' },
  },
  {
    gate: 'C', purpose: 'analysis', stage: 'devils-advocate',
    question: {
      en: 'Does the report candidate hold under challenge?',
      da: 'Holder rapportkandidaten, når den udfordres?',
      zh: '报告候选在质疑下是否成立？',
    },
    deliverable: {
      en: 'Analysis challenge; at Devil\'s Advocate entry, first the report candidate',
      da: 'Analyseudfordring; ved indgang hos Devil\'s Advocate først rapportkandidaten',
      zh: '分析质疑；以 Devil\'s Advocate 为入口时，先产出报告候选',
    },
  },
  {
    gate: 'E', purpose: 'analysis', stage: 'auditor',
    question: {
      en: 'Does an independent audit confirm the current candidate against its material and acceptance criteria?',
      da: 'Bekræfter en uafhængig audit den aktuelle kandidat mod dens materiale og acceptkriterier?',
      zh: '独立审计是否依据材料和验收标准确认当前候选？',
    },
    deliverable: { en: 'Audit of the current candidate', da: 'Audit af den aktuelle kandidat', zh: '对当前候选的审计' },
  },
  {
    gate: 'G', purpose: 'analysis', stage: 'arbiter',
    question: {
      en: 'Is the report accepted, to be revised, or blocked?',
      da: 'Er rapporten accepteret, skal den revideres, eller er den blokeret?',
      zh: '报告是被接受、需要修订，还是受阻？',
    },
    deliverable: { en: 'Report decision', da: 'Rapportafgørelse', zh: '报告决定' },
  },
]

/**
 * Return the gate-question table.
 * @returns a fresh copy; gates outside every analysis route have no analysis row.
 */
export function conductorGateQuestions(): ConductorGateQuestion[] {
  return structuredClone(ROWS) as ConductorGateQuestion[]
}
