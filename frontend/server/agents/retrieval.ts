/* ------------------------------------------------------------------
 * Retrieval Agent —— Agentic RAG 自纠循环
 * 依据：docs/05-Agent契约表.md §4
 *
 * 流程（对应 §4 的五步）：
 *   ① hybrid_search 召回 Top-N
 *   ② 证据充分性判定：≥2 篇 且 最高分 ≥0.75
 *   ③ 不充分 → expand_query 改写查询重试（最多 2 轮）
 *   ④ 生成严格约束在证据内
 *   ⑤ 逐句接地检查，删掉无法溯源的句子
 *
 * 关于本轮实现到什么程度（诚实说明）：
 *   - ① ② ④ ⑤ 是真实实现的
 *   - ③ 的 expand_query 当前是规则改写（同义词扩展），不是 LLM
 *   - ④ 的"生成"当前是**抽取式**（从证据里摘句子），不是生成式
 *
 * 为什么 ④ 用抽取而不是生成：
 *   在知识库只有 10 条、且没有接真实 LLM 的情况下，
 *   让模型"生成"必然引入幻觉，反而破坏接地性。
 *   抽取式的好处是**每一句都能溯源到具体 docId**，
 *   这正是接地检查要保证的性质。
 *   接上 LLM 后（M2），这里换成生成 + 生成后验证，接口不变。
 * ------------------------------------------------------------------ */

import type {
  AgentInput,
  AgentOutput,
  EvidenceRef,
  RetrievalPayload,
  SessionFacts,
  Source,
} from '@shared/types/contract';
import type { AgentEvent } from '@shared/types/events';
import { emptyOutput, safeRun } from './safe-run.js';
import { hybridSearch, isEvidenceSufficient, type SearchHit } from '../rag/search.js';

export const RETRIEVAL_TIMEOUT_MS = 30_000;
/** docs/05 §4：expand_query 最多 2 轮 */
export const MAX_EXPAND_ROUNDS = 2;
/** docs/05 §4：证据充分性阈值 */
export const EVIDENCE_TOP_SCORE = 0.75;
export const EVIDENCE_MIN_DOCS = 2;

const REWRITE_GUARD_MS = 8_000;
const SYNTHESIZE_GUARD_MS = 15_000;

/**
 * 为异步依赖调用加独立超时保护，并在 resolve / reject 时清理定时器。
 */
function withGuard<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), ms);
    p.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/* ============================ 查询改写 ============================ */

/**
 * 同义词/口语 → 医学表达的映射表。
 *
 * 这不是"智能"，是**确定的领域词表**。
 * 好处是可解释、可单测、零延迟；坏处是覆盖有限。
 * 接 LLM 之后这层保留作为"必过的一跳"——
 * 因为 LLM 改写可能把"血压"改没了，规则改写不会。
 */
const SYNONYMS: Array<[RegExp, string]> = [
  [/血糖|糖尿/g, '血糖 空腹血糖'],
  [/血压|高压|低压/g, '血压 血压偏高'],
  [/头晕|眩晕|晕/g, '头晕 眩晕'],
  [/肚子|腹部|胃不舒|胃疼|胃痛/g, '腹痛 上腹部疼痛'],
  [/咳嗽|咳/g, '咳嗽 咳痰'],
  [/过敏/g, '过敏 过敏史 药物过敏'],
  [/检查|化验|报告/g, '检查 化验 重复检查'],
  [/挂号|就诊|看病|准备/g, '就诊准备 材料'],
  [/复诊|随访|复查/g, '复诊 慢性病'],
];

/**
 * 第一次不充分时，把查询扩展一次。
 * 只做一轮：加同义词。第二轮不再扩，避免把查询改得越来越远。
 */
export function expandQuery(raw: string, round: number): string {
  if (round >= MAX_EXPAND_ROUNDS) return raw;
  let out = raw;
  for (const [pattern, replacement] of SYNONYMS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/* ============================ 抽取式作答 ============================ */

/**
 * 从证据里挑出与问题最相关的句子。
 *
 * 为什么按句子挑而不是整段贴：
 *   整段贴出来会有大量与用户问题无关的内容（比如用户问血糖，
 *   贴出"就诊前带一周记录"这半句就够，不需要整条）。
 *   逐句挑选也让接地检查有粒度。
 *
 * 关键约束：**句子必须在自己的文档里也有命中词**。
 * 曾经出现过的事故：问血糖时答案里混进「带上血压记录」，
 * 因为「偏高」这个词在血压条目里也命中，低分文档因此贡献了句子。
 * 判定句子相关性时只用**本文档自己的命中词**，跨文档不算。
 */
const PREP_QUERY_RE = /(准备|带什么|携带|注意|材料|清单)/;
const PREP_SENTENCE_RE = /(就诊前|准备|携带|带上|记录|材料|化验单|病历|清单)/;

function pickSentences(hit: SearchHit, maxSentences = 2, query = ''): string[] {
  const sentences = hit.doc.content
    .split(/[。；]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);

  if (sentences.length === 0) return [];

  const terms = hit.matchedTerms;
  const isPrepQuery = PREP_QUERY_RE.test(query);
  const scored = sentences.map((s) => {
    const hitCount = terms.filter((t) => s.includes(t)).length;
    // 含就诊指引的句子加分，因为用户要的是"怎么做"
    const actionBonus = /(建议|需要|应|可以|带上|记录|告知|就诊)/.test(s) ? 1 : 0;
    // 准备类提问额外提升含行动/准备词的句子权重，避免被高词频描述句挤掉
    const prepBonus = isPrepQuery && PREP_SENTENCE_RE.test(s) ? 2 : 0;
    return { s, score: hitCount * 2 + actionBonus + prepBonus, hitCount };
  });

  // 没有任何命中词的句子直接丢弃 —— 它和这个问题无关，
  // 哪怕它带了"建议"这种指引词。串味的根源就在这里。
  const relevant = scored.filter((x) => x.hitCount > 0);
  if (relevant.length === 0) return [];

  relevant.sort((a, b) => b.score - a.score);
  return relevant.slice(0, maxSentences).map((x) => x.s);
}

/**
 * 组织答案。
 *
 * 硬约束：**只用传进来的句子**，不添加任何知识库之外的内容。
 * 这是接地性（groundedness）的实现方式 —— 不是"尽量不编"，而是
 * 物理上不可能编（answer 完全由 picked 拼接而成）。
 */
function composeAnswer(picked: Array<{ text: string; docId: string }>): string {
  if (picked.length === 0) return '';
  return picked.map((p) => p.text).join('。') + '。';
}

/* ============================ 接地检查 ============================ */

const PROHIBITION_RE =
  /(?:不要|不应|不可|切勿|切忌|禁止|避免|严禁|勿|请勿)(?:自行|擅自|盲目|急于|立即|长期|连续)*([\u4e00-\u9fa5A-Za-z0-9]{2,8})/g;
const NEGATION_MARKER_RE =
  /(?:不要|不应|不可|切勿|切忌|禁止|避免|严禁|勿|请勿|不宜|不能|不建议|别|切莫)/;
const DOCTOR_CONDITIONAL_RE = /是否|由[^，,；;]{0,6}(?:医生|医师|大夫|药师|麻醉师)|遵医嘱/;
const PROHIBITION_STOP_WORDS = new Set([
  '同时',
  '因为',
  '一次',
  '必要',
  '过度',
  '随意',
  '这样',
  '那样',
  '其他',
  '以下',
  '上述',
  '任何',
  '所有',
  '有些',
  '只凭',
]);
const NUMERIC_UNIT_RE =
  /(\d+(?:\.\d+)?)\s*(mmol\/L|mmHg|μmol\/L|umol\/L|℃|mg|ml|U\/L|g\/L|次\/分|mm|cm|kg|%|小时|天|周|个月|分钟)/gi;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractProhibitedTargets(corpus: string): string[] {
  const targets = new Set<string>();
  PROHIBITION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROHIBITION_RE.exec(corpus)) !== null) {
    const raw = match[1];
    if (!raw) continue;
    for (const part of raw.split(/[或与及]/)) {
      const target = part.trim();
      if (target.length < 2 || PROHIBITION_STOP_WORDS.has(target)) continue;
      targets.add(target);
    }
  }
  return [...targets];
}

function hasPolarityFlip(sentence: string, prohibitedTargets: string[]): boolean {
  if (prohibitedTargets.length === 0) return false;
  const subClauses = sentence.split(/[，,；;]/);
  for (const subClause of subClauses) {
    if (!subClause.trim() || DOCTOR_CONDITIONAL_RE.test(subClause)) continue;
    for (const target of prohibitedTargets) {
      const idx = subClause.indexOf(target);
      if (idx === -1) continue;
      const prefix = subClause.slice(0, idx);
      if (!NEGATION_MARKER_RE.test(prefix)) return true;
    }
  }
  return false;
}

function hasFabricatedMeasurement(sentence: string, corpus: string, userQuery?: string): boolean {
  NUMERIC_UNIT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUMERIC_UNIT_RE.exec(sentence)) !== null) {
    const numStr = match[1];
    const unit = match[2];
    if (!numStr || !unit) continue;
    const pairedRe = new RegExp(
      `(?<![\\d.])${escapeRegExp(numStr)}(?:[^。；，,;、\\n]{0,15})?${escapeRegExp(unit)}`,
      'i',
    );
    if (pairedRe.test(corpus)) continue;
    if (userQuery) {
      const userNumRe = new RegExp(`(?<![\\d.])${escapeRegExp(numStr)}(?!\\d|\\.\\d)`);
      if (userNumRe.test(userQuery)) continue;
    }
    return true;
  }
  return false;
}

function stripForOverlap(text: string): string {
  return text.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, '').toLowerCase();
}

/**
 * 逐句接地检查（docs/05 §4 第 ⑤ 步）。
 *
 * 判据（三层防护）：
 *   1. 极性反转拦截：证据中的禁止项（如"不要自行开车"）在无否定词子句中出现则删除
 *   2. 数值量纲接地：带单位的数值必须能在证据中找到对应数值与单位配对
 *   3. 内容 bigram 覆盖率：去除标点与空白后的 2-gram 重合率 ≥ 0.45
 */
export function groundingCheck(
  answer: string,
  sources: Source[],
  userQuery?: string,
): { answer: string; removed: number } {
  const sentences = answer
    .split(/[。！？；\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const corpus = sources.map((s) => s.snippet).join('');
  const prohibitedTargets = extractProhibitedTargets(corpus);
  const strippedCorpus = stripForOverlap(corpus);

  const kept: string[] = [];
  let removed = 0;

  for (const s of sentences) {
    if (hasPolarityFlip(s, prohibitedTargets) || hasFabricatedMeasurement(s, corpus, userQuery)) {
      removed++;
      continue;
    }

    const clean = stripForOverlap(s);
    const grams: string[] = [];
    for (let i = 0; i < clean.length - 1; i++) grams.push(clean.slice(i, i + 2));
    if (grams.length === 0) {
      kept.push(s);
      continue;
    }
    const found = grams.filter((g) => strippedCorpus.includes(g)).length;
    if (found / grams.length >= 0.45) {
      kept.push(s);
    } else {
      removed++;
    }
  }

  return { answer: kept.join('。'), removed };
}

/* ============================ Agent ============================ */

export interface RetrievalInputPayload {
  text: string;
}

export interface RetrievalDeps {
  /** 可选的 LLM 改写（M2 接入）。失败时退回规则改写 */
  rewrite?(query: string, round: number): Promise<string | null>;
  /** 可选的 LLM 证据受限生成式作答。失败或接地为空时退回抽取式 */
  synthesize?(input: {
    query: string;
    sources: Array<{ docId: string; title: string; content: string }>;
    facts: SessionFacts;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    memorySummary?: string | null;
  }): Promise<string | null>;
}

export function makeRetrieval(deps: RetrievalDeps = {}) {
  const handle = async (
    input: AgentInput<RetrievalInputPayload>,
  ): Promise<AgentOutput<RetrievalPayload>> => {
    const events: AgentEvent[] = [];
    const refinedQueries: string[] = [];
    let query = input.payload.text;

    /* ---- 第 ①② 步：检索 + 充分性判定 ---- */
    /*
     * 用 hybridSearch 而不是 search：
     *   向量路可用时走 BM25 + 向量双路 RRF 融合，
     *   不可用时（pgvector 没起）自动退回纯 BM25 —— 行为与之前完全一致。
     *
     * 这个降级由 hybridSearch 内部处理，这里不需要判断环境。
     * 这样「评委 clone 下来直接跑」那条承诺不受影响。
     */
    let hits = await hybridSearch(query, 5);
    let roundsUsed = 0;

    /* ---- 第 ③ 步：自纠循环 ---- */
    while (!isEvidenceSufficient(hits) && roundsUsed < MAX_EXPAND_ROUNDS) {
      roundsUsed++;

      let next: string | null = null;
      if (deps.rewrite) {
        try {
          next = await withGuard(deps.rewrite(query, roundsUsed), REWRITE_GUARD_MS);
        } catch {
          next = null; // LLM 改写失败或超时 → 规则改写
        }
      }
      const expanded = next ?? expandQuery(query, roundsUsed);

      if (expanded === query) break; // 改不动了，再试也没意义
      query = expanded;
      refinedQueries.push(query);

      events.push({
        type: 'retry',
        reason: '证据不足，已扩展检索词',
        from: 'retrieval',
        to: 'retrieval',
        round: roundsUsed,
      });

      hits = await hybridSearch(query, 5);
    }

    const sources: Source[] = hits.map((h) => ({
      docId: h.doc.docId,
      title: h.doc.title,
      snippet: h.doc.content.slice(0, 120),
      score: h.score,
    }));

    const fullSources: Source[] = hits.map((h) => ({
      docId: h.doc.docId,
      title: h.doc.title,
      snippet: h.doc.content,
      score: h.score,
    }));

    const lowEvidence = !isEvidenceSufficient(hits);

    /* ---- 无证据：直接如实说，不硬编 ---- */
    if (hits.length === 0) {
      return {
        status: 'failed',
        payload: {
          answer: '知识库里没有检索到与这个问题直接相关的资料。',
          sources: [],
          roundsUsed,
          refinedQueries,
          lowEvidence: true,
        },
        confidence: 0,
        evidence: [],
        events: [
          ...events,
          {
            type: 'caveat',
            text: '未检索到相关资料，无法给出有依据的回答。建议咨询医生或到门诊导诊台询问。',
          },
        ],
      };
    }

    /* ---- 第 ④⑤ 步：生成式作答（优先）+ 逐句接地检查 + 抽取式兜底 ---- */
    const runExtractive = (): { answer: string; removed: number } => {
      const picked: Array<{ text: string; docId: string }> = [];
      for (const [idx, h] of hits.slice(0, 2).entries()) {
        const maxSentences = idx === 0 ? 3 : 2;
        for (const s of pickSentences(h, maxSentences, input.payload.text)) {
          picked.push({ text: s, docId: h.doc.docId });
        }
      }
      const raw = composeAnswer(picked);
      const g = groundingCheck(raw, fullSources, input.payload.text);
      return {
        answer: g.answer ? `${g.answer}。` : raw,
        removed: g.removed,
      };
    };

    let answer = '';
    let removedCount = 0;

    if (deps.synthesize) {
      let synth: string | null = null;
      try {
        synth = await withGuard(
          deps.synthesize({
            query: input.payload.text,
            sources: hits.map((h) => ({
              docId: h.doc.docId,
              title: h.doc.title,
              content: h.doc.content,
            })),
            facts: input.facts,
            history: input.memory.window,
            memorySummary: input.memory.summary ?? undefined,
          }),
          SYNTHESIZE_GUARD_MS,
        );
      } catch {
        synth = null;
      }

      const trimmed = synth?.trim();
      if (trimmed) {
        const grounded = groundingCheck(trimmed, fullSources, input.payload.text);
        if (grounded.answer.trim()) {
          answer = /[。！？]$/.test(grounded.answer) ? grounded.answer : `${grounded.answer}。`;
          removedCount = grounded.removed;
        }
      }
    }

    if (!answer) {
      const extractive = runExtractive();
      answer = extractive.answer;
      removedCount = extractive.removed;
    }

    if (removedCount > 0) {
      events.push({
        type: 'caveat',
        text: `已删除 ${removedCount} 句缺乏资料依据的内容。`,
      });
    }

    /* ---- 证据不足时诚实标注 ---- */
    if (lowEvidence) {
      events.push({
        type: 'caveat',
        text: '本问题检索到的资料较少，以上内容仅供参考，建议以医生意见为准。',
      });
    }

    /* ---- 引用事件：把来源推给前端渲染 ---- */
    // 复用 tool_result 承载来源列表 —— 契约的 14 类事件里没有独立的
    // sources 事件，而 tool_result 的语义正是"工具返回了什么"，
    // 检索结果天然属于这一类。前端按 name 区分渲染。
    events.push({
      type: 'tool_result',
      name: 'hybrid_search',
      ok: true,
      result: { count: sources.length, sources },
    });

    /*
     * EvidenceRef 的形状是 { type, id, span }，其中 span 是字符区间。
     * 检索层拿到的是整篇文档，没有句级偏移，所以这里给整篇的范围
     * [0, content.length] —— 标注为粗粒度溯源，而不是假装精确。
     */
    const evidence: EvidenceRef[] = hits.map((h) => ({
      type: 'doc',
      id: h.doc.docId,
      span: [0, h.doc.content.length] as [number, number],
    }));

    // 置信度：证据越充分越高，但不超过 0.85 —— 检索结果不该显得比医生权威
    const confidence = lowEvidence ? 0.45 : Math.min(0.85, 0.6 + hits.length * 0.05);

    return {
      status: 'ok',
      payload: { answer, sources, roundsUsed, refinedQueries, lowEvidence },
      confidence: Number(confidence.toFixed(2)),
      evidence,
      events,
    };
  };

  return (input: AgentInput<RetrievalInputPayload>) =>
    safeRun(handle, input, {
      agent: 'retrieval',
      timeoutMs: RETRIEVAL_TIMEOUT_MS,
      fallback: emptyOutput<RetrievalPayload>({
        answer: '',
        sources: [],
        roundsUsed: 0,
        refinedQueries: [],
        lowEvidence: true,
      }),
    });
}
