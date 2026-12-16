/* ------------------------------------------------------------------
 * 报告解读编排 —— 术语 + 循证依据 + 复查提醒草稿
 *
 * ============ 它串起哪几件事 ============
 *
 * 前端把**已经脱敏**的报告正文发来，这一层依次做：
 *   1. parseReport —— 抽出类型 / 部位 / 结论 / 是否需要随访
 *   2. explainTerms —— 让模型补词（失败只降级，不抛错）
 *   3. hybridSearch —— 从内置知识库找相关科普条目
 *   4. 生成复查提醒**草稿**（不落库、不自动创建）
 *
 * ============ 边界 ============
 *
 * · 不下诊断、不判断轻重、不推荐用药
 * · 复查提醒只是草稿，日期按报告原文的区间下限估算，最终以报告原文与医嘱为准
 * · 检索失败不影响主流程；模型不可用时界面仍可展示依据与草稿
 * · 不记录正文日志
 * ------------------------------------------------------------------ */

import { explainTerms, type AiTerm } from './term-explainer.js';
import { hybridSearch } from '../rag/search.js';
import {
  KIND_META,
  parseReport,
  type ParsedReport,
  type ReportKind,
} from '../../src/lib/health/reports.js';

/** 一条循证依据（知识库条目的精简展示版） */
export interface ReportSource {
  docId: string;
  title: string;
  snippet: string;
  score: number;
}

/** 复查提醒草稿：仅展示，不落库、不自动创建 */
export interface FollowUpReminderDraft {
  shouldRemind: boolean;
  title: string;
  detail: string;
  reason: string;
  dueHint: string | null;
  suggestedDate: string | null;
  draftOnly: true;
}

export interface InterpretReportResult {
  parsed: {
    kind: ReportKind;
    bodyPart: string | null;
    conclusion: string | null;
    needsFollowUp: boolean;
  };
  terms: AiTerm[];
  termsUnavailable: {
    reason: 'no_model' | 'failed' | 'bad_input';
    message: string;
  } | null;
  sources: ReportSource[];
  reminderDraft: FollowUpReminderDraft | null;
  caveat: string;
}

/** 固定免责声明：不随模型输出变化 */
const CAVEAT =
  '术语仅为字面解释，依据来自知识库科普内容，不判断结果轻重；复查提醒只是依据报告文字生成的草稿，' +
  '不会自动创建，请对照报告原文并遵医嘱确认。以上内容不构成诊断或治疗建议。';

const MAX_QUERY_LEN = 120;
const MAX_SNIPPET_LEN = 160;
/** 明显不相关的检索结果不展示（分数过低说明只是擦边命中） */
const MIN_SOURCE_SCORE = 0.2;
const MAX_QUOTE_LEN = 80;

/**
 * 报告原文里明确提到「建议复查 / 随访 / 复诊」的表述。
 *
 * <p>除了常见的「建议复查」，也覆盖「3-6 个月复查」「2 周后复诊」这种
 * 时间窗直接跟在动词前的写法 —— 只认文字，不做医学判断。
 */
const FOLLOW_UP_ADVICE_RE =
  /(?:建议|请|需要|需|应|宜|定期|按时|择期)[^。；\n]{0,16}(?:复查|随访|复诊)|(?:\d+(?:\.\d+)?(?:\s*[-–—~至到]\s*\d+(?:\.\d+)?)?\s*(?:个月|月|周|星期|年)(?:后|左右)?(?:复查|随访|复诊))/;

const FOLLOW_UP_VERB_RE = /复查|随访|复诊/;

/** 「3-6 个月」「6个月后」「2周」等时间窗 */
const INTERVAL_SOURCE =
  '(\\d+(?:\\.\\d+)?)\\s*(?:[-–—~至到]\\s*(\\d+(?:\\.\\d+)?)\\s*)?(个月|月|周|星期|年)';

type IntervalUnit = 'month' | 'week' | 'year';

interface ExtractedInterval {
  lower: number;
  unit: IntervalUnit;
  matchText: string;
  snippet: string;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

function clipQuote(value: string, maxLen: number): string {
  return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
}

/** 组织检索查询：部位 + 类型 + 结论（或所见），截断控制噪音 */
function buildEvidenceQuery(parsed: ParsedReport, text: string): string {
  const core = normalizeText(parsed.conclusion ?? parsed.findings ?? text);
  if (!core) return '';
  const meta = KIND_META[parsed.kind];
  const context = [parsed.bodyPart, parsed.kind === 'OTHER' ? '' : meta.label]
    .filter((p): p is string => Boolean(p))
    .join(' ');
  return `${context} ${core}`.trim().slice(0, MAX_QUERY_LEN);
}

async function findSources(parsed: ParsedReport, text: string): Promise<ReportSource[]> {
  const query = buildEvidenceQuery(parsed, text);
  if (!query) return [];
  try {
    const hits = await hybridSearch(query, 3);
    return hits
      .filter((h) => h.score >= MIN_SOURCE_SCORE)
      .slice(0, 3)
      .map((h) => ({
        docId: h.doc.docId,
        title: h.doc.title,
        snippet: normalizeText(h.doc.content).slice(0, MAX_SNIPPET_LEN),
        score: h.score,
      }));
  } catch {
    // 检索只是附加信息，挂了不能拖垮解读主流程
    return [];
  }
}

function toUnitKind(unit: string): IntervalUnit {
  if (unit.includes('周') || unit.includes('星期')) return 'week';
  if (unit.includes('年')) return 'year';
  return 'month';
}

function unitInDays(unit: IntervalUnit, lower: number): number {
  if (unit === 'week') return lower * 7;
  if (unit === 'year') return lower * 365;
  return lower * 30;
}

/** 取命中时间窗所在的句子（到句号/分号为止），用于原文引用 */
function sentenceAround(source: string, start: number, end: number): string {
  const before = source.slice(0, start);
  const lastBreak = Math.max(
    before.lastIndexOf('。'),
    before.lastIndexOf('；'),
    before.lastIndexOf(';'),
  );
  const after = source.slice(end);
  const breaks = ['。', '；', ';']
    .map((ch) => after.indexOf(ch))
    .filter((i) => i >= 0);
  const nextBreak = breaks.length > 0 ? Math.min(...breaks) : -1;
  const from = lastBreak + 1;
  const to = nextBreak >= 0 ? end + nextBreak : source.length;
  return normalizeText(source.slice(from, to));
}

function extractIntervalFrom(source: string): ExtractedInterval | null {
  const normalized = normalizeText(source);
  if (!normalized) return null;

  const re = new RegExp(INTERVAL_SOURCE, 'g');
  let best: (ExtractedInterval & { days: number }) | null = null;
  let m: RegExpExecArray | null;

  while ((m = re.exec(normalized)) !== null) {
    const lower = Number(m[1]);
    if (!Number.isFinite(lower) || lower <= 0) continue;

    const unitText = m[3] ?? '个月';
    const unit = toUnitKind(unitText);
    const sentence = sentenceAround(normalized, m.index, m.index + m[0].length);
    const nearAfter = normalized.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (!FOLLOW_UP_VERB_RE.test(`${sentence} ${nearAfter}`)) continue;

    const days = unitInDays(unit, lower);
    if (!best || days < best.days) {
      best = {
        lower,
        unit,
        matchText: normalizeText(m[0]),
        snippet: sentence,
        days,
      };
    }
  }

  if (!best) return null;
  return {
    lower: best.lower,
    unit: best.unit,
    matchText: best.matchText,
    snippet: best.snippet,
  };
}

/** 从结论优先，其次所见，最后全文提取复查间隔 */
function extractInterval(parsed: ParsedReport, text: string): ExtractedInterval | null {
  const segments = [parsed.conclusion, parsed.findings, text];
  for (const segment of segments) {
    if (!segment) continue;
    const found = extractIntervalFrom(segment);
    if (found) return found;
  }
  return null;
}

function addMonthsClamped(base: Date, months: number): Date {
  const day = base.getDate();
  const out = new Date(base.getFullYear(), base.getMonth() + months, 1);
  const lastDay = new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate();
  out.setDate(Math.min(day, lastDay));
  return out;
}

/** 本地日期 YYYY-MM-DD（不用 toISOString，避免时区把日期挪一天） */
function formatLocalDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** 按区间下界（较早时间，保守）估算建议日期 */
function estimateDate(now: Date, interval: ExtractedInterval): Date {
  if (interval.unit === 'week') {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.floor(interval.lower * 7));
  }
  if (interval.unit === 'year') return addMonthsClamped(now, Math.floor(interval.lower * 12));
  if (Number.isInteger(interval.lower)) return addMonthsClamped(now, interval.lower);
  return new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + Math.floor(interval.lower * 30),
  );
}

function buildReminderDraft(
  parsed: ParsedReport,
  text: string,
  now: Date,
): FollowUpReminderDraft | null {
  const shouldRemind = parsed.needsFollowUp || FOLLOW_UP_ADVICE_RE.test(text);
  if (!shouldRemind) return null;

  const interval = extractInterval(parsed, text);
  const rawQuote = normalizeText(interval?.snippet ?? parsed.conclusion ?? parsed.findings ?? text);
  const quote = clipQuote(rawQuote, MAX_QUOTE_LEN);
  const suggestedDate = interval ? formatLocalDate(estimateDate(now, interval)) : null;

  const title = `复查提醒草稿：报告原文「${clipQuote(quote, 36)}」`;
  const timingText = interval
    ? `报告中提到的复查时间窗为「${interval.matchText}」，建议日期仅按区间下限估算，实际时间请遵医嘱。`
    : '报告中未写明具体复查间隔，请按报告建议时间安排。';
  const detail =
    `报告原文：「${quote}」${timingText}` +
    '这是依据报告文字生成的草稿，不会自动创建提醒；请对照报告原文并与医生确认。';
  const reason =
    `报告原文出现需要复查/随访的表述：「${quote}」。` +
    '据此生成复查提醒草稿，是否创建以及何时复查请以报告原文与医生意见为准。';
  const dueHint = interval
    ? `按报告原文「${interval.matchText}」的下限估算为 ${suggestedDate ?? '未计算出的日期'}；实际请以报告原文与医生意见为准。`
    : '报告未写明具体复查时间，请按报告建议时间并遵医嘱安排。';

  return {
    shouldRemind: true,
    title,
    detail,
    reason,
    dueHint,
    suggestedDate,
    draftOnly: true,
  };
}

/**
 * 报告解读主入口：解析 + 补词 + 循证依据 + 复查提醒草稿。
 *
 * <p>任何一环失败都只降级为对应字段为空/带原因，不抛异常 ——
 * 报告解读不能因为模型或检索不可用就变成白屏。
 */
export async function interpretReportWithEvidence(args: {
  text: string;
  known?: string[];
  fileName?: string | null;
  now?: Date;
}): Promise<InterpretReportResult> {
  const text = typeof args.text === 'string' ? args.text : '';
  const parsed = parseReport(text, args.fileName ?? null);
  const now = args.now ?? new Date();

  const known = Array.isArray(args.known)
    ? args.known
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter(Boolean)
        .slice(0, 40)
    : [];

  let terms: AiTerm[] = [];
  let termsUnavailable: InterpretReportResult['termsUnavailable'] = null;
  try {
    const explained = await explainTerms({ text, known });
    if (explained.ok) {
      terms = explained.terms;
    } else {
      termsUnavailable = { reason: explained.reason, message: explained.message };
    }
  } catch {
    termsUnavailable = { reason: 'failed', message: '模型调用失败，可稍后再试' };
  }

  const sources = await findSources(parsed, text);
  const reminderDraft = buildReminderDraft(parsed, text, now);

  return {
    parsed: {
      kind: parsed.kind,
      bodyPart: parsed.bodyPart,
      conclusion: parsed.conclusion,
      needsFollowUp: parsed.needsFollowUp,
    },
    terms,
    termsUnavailable,
    sources,
    reminderDraft,
    caveat: CAVEAT,
  };
}
