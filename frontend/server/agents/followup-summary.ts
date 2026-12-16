/* ------------------------------------------------------------------
 * 随访反馈摘要 —— 把患者自填的结构化反馈整理成医生能快速读完的一段话
 *
 * 规则优先：
 *   1. 没有 LLM / 调用失败 / 输出被安全规则拦截 → 本地规则拼接摘要；
 *   2. 有 LLM → 严格只做归纳（不诊断、不调整用药），输出再过 Reviewer 的
 *      安全规则表；拦截则回退规则摘要。
 *
 * 输入只包含随访反馈字段，不包含病历原文或身份信息。
 * ------------------------------------------------------------------ */

import { askText } from '../llm/client.js';
import { applySafetyRules } from './reviewer.js';

export interface FollowUpFeedbackInput {
  symptomChange?: string;
  symptomNote?: string | null;
  medicationAdherence?: string | null;
  medicationNote?: string | null;
  rechecked?: boolean;
  recheckedDate?: string | null;
  metricSnapshot?: string | null;
  note?: string | null;
  createdAt?: string | null;
}

export interface FollowUpSummaryResult {
  summary: string;
  source: 'llm' | 'rule';
  degraded?: boolean;
  disclaimer: string;
}

const DISCLAIMER =
  '以上为患者自填随访反馈的结构化摘要，不构成诊断或用药建议；请医生结合病历与面诊判断。';

const SYMPTOM_LABEL: Record<string, string> = {
  BETTER: '症状较前好转',
  SAME: '症状无明显变化',
  WORSE: '症状较前加重',
};

const ADHERENCE_LABEL: Record<string, string> = {
  REGULAR: '按医嘱规律服药',
  OCCASIONAL_MISSED: '偶尔漏服',
  NOT_TAKING: '未服药',
  NO_MEDICATION: '目前未用药',
};

function cleanText(v: unknown, max = 200): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function describeOne(f: FollowUpFeedbackInput): string {
  const parts: string[] = [];
  const change = SYMPTOM_LABEL[(f.symptomChange ?? '').toUpperCase()] ?? '症状变化未填';
  parts.push(change);
  const symNote = cleanText(f.symptomNote);
  if (symNote) parts.push(`症状补充：${symNote}`);

  const adherence = f.medicationAdherence
    ? ADHERENCE_LABEL[f.medicationAdherence.toUpperCase()] ?? f.medicationAdherence
    : '';
  if (adherence) parts.push(`用药：${adherence}`);
  const medNote = cleanText(f.medicationNote);
  if (medNote) parts.push(`用药补充：${medNote}`);

  if (f.rechecked) {
    parts.push(f.recheckedDate ? `已复查（${cleanText(f.recheckedDate, 20)}）` : '已复查');
  } else {
    parts.push('尚未复查');
  }
  const metric = cleanText(f.metricSnapshot, 300);
  if (metric) parts.push(`最近自测：${metric}`);
  const note = cleanText(f.note);
  if (note) parts.push(`其他：${note}`);
  return parts.join('；');
}

export function buildRuleSummary(feedbacks: readonly FollowUpFeedbackInput[]): string {
  if (feedbacks.length === 0) return '暂无随访反馈。';
  const recent = feedbacks.slice(0, 3);
  const lines = recent.map((f, i) => {
    const date = cleanText(f.createdAt, 16).replace('T', ' ');
    return `${i + 1}. ${date ? `${date}：` : ''}${describeOne(f)}`;
  });
  const worst = recent.some((f) => (f.symptomChange ?? '').toUpperCase() === 'WORSE');
  return (
    `最近 ${recent.length} 条随访反馈：\n` +
    lines.join('\n') +
    (worst ? '\n提示：有反馈记录症状较前加重，请医生重点查看。' : '')
  );
}

export async function summarizeFollowUpFeedbacks(
  feedbacks: readonly FollowUpFeedbackInput[],
): Promise<FollowUpSummaryResult> {
  const rule = buildRuleSummary(feedbacks);
  if (feedbacks.length === 0) {
    return { summary: rule, source: 'rule', disclaimer: DISCLAIMER };
  }

  const compact = feedbacks.slice(0, 5).map((f) => ({
    symptomChange: cleanText(f.symptomChange, 20),
    symptomNote: cleanText(f.symptomNote),
    medicationAdherence: cleanText(f.medicationAdherence, 30),
    medicationNote: cleanText(f.medicationNote),
    rechecked: Boolean(f.rechecked),
    recheckedDate: cleanText(f.recheckedDate, 20),
    metricSnapshot: cleanText(f.metricSnapshot, 300),
    note: cleanText(f.note),
    createdAt: cleanText(f.createdAt, 30),
  }));

  const llmText = await askText({
    system: [
      '你是医生工作台的随访信息整理助手。',
      '只根据给出的随访反馈做客观归纳，不得诊断疾病、不得给用药/剂量/停药建议、不得推测未提供的信息。',
      '用中文输出不超过 180 字的一段摘要，按症状变化、用药情况、是否复查、自测指标组织；如有症状加重，提示医生重点查看。',
    ].join('\n'),
    prompt: JSON.stringify(compact),
    temperature: 0.1,
    maxTokens: 280,
  });

  if (!llmText) {
    return { summary: rule, source: 'rule', degraded: true, disclaimer: DISCLAIMER };
  }
  const safe = applySafetyRules(llmText);
  if (safe.blocked || !safe.answer.trim()) {
    return { summary: rule, source: 'rule', degraded: true, disclaimer: DISCLAIMER };
  }
  return { summary: safe.answer.trim(), source: 'llm', disclaimer: DISCLAIMER };
}
