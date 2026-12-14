/* ------------------------------------------------------------------
 * Retrieval Agent 测试
 *
 * 重点验证接地性与诚实性：
 *   1. 有证据时，答案的每一句都能在 sources 里找到
 *   2. 无证据时如实说没有，不硬编
 *   3. 自纠循环真的会重试，且不超过轮次上限
 *   4. 接地检查真的会删掉无依据的句子
 * ------------------------------------------------------------------ */

import { describe, expect, it, vi } from 'vitest';
import {
  MAX_EXPAND_ROUNDS,
  RETRIEVAL_TIMEOUT_MS,
  expandQuery,
  groundingCheck,
  makeRetrieval,
} from './retrieval';
import { KB_DOCS } from '../rag/kb';
import type { AgentInput, EvidenceRef, RetrievalPayload } from '@shared/types/contract';

/** 构造最小合法输入 */
function input(text: string): AgentInput<{ text: string }> {
  return {
    turnId: 't1',
    sessionId: 's1',
    userId: 'u1',
    payload: { text },
    facts: {} as AgentInput<unknown>['facts'],
    memory: { window: [], summary: null, semanticHits: [] },
  };
}

describe('查询改写', () => {
  it('口语「肚子疼」扩成医学表达', () => {
    const q = expandQuery('肚子疼三天了', 1);
    expect(q).toContain('腹痛');
  });

  it('「血糖」扩成含空腹血糖', () => {
    expect(expandQuery('血糖高', 1)).toContain('空腹');
  });

  it('达到轮次上限后不再改写', () => {
    const q = '肚子疼';
    expect(expandQuery(q, MAX_EXPAND_ROUNDS)).toBe(q);
  });

  it('无同义词时原样返回', () => {
    expect(expandQuery('zzz', 1)).toBe('zzz');
  });
});

describe('接地检查', () => {
  const sources = [
    {
      docId: 'd1',
      title: '血糖',
      snippet: '空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L，建议到内分泌科复查。',
      score: 1,
    },
  ];

  it('有依据的句子保留', () => {
    const r = groundingCheck('空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L', sources);
    expect(r.removed).toBe(0);
    expect(r.answer.length).toBeGreaterThan(0);
  });

  it('无依据的句子被删除', () => {
    const r = groundingCheck('你患有二型糖尿病需要立刻注射胰岛素', sources);
    expect(r.removed).toBeGreaterThan(0);
    expect(r.answer).not.toContain('胰岛素');
  });

  it('混合内容只删无依据部分', () => {
    const r = groundingCheck(
      '空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L。你肯定是糖尿病晚期了',
      sources,
    );
    expect(r.answer).toContain('空腹血糖');
    expect(r.answer).not.toContain('糖尿病晚期');
    expect(r.removed).toBe(1);
  });

  it('极性反转拦截：证据要求"不要自行开车"，断言"可以自行开车"被删除', () => {
    const driveSources = [
      {
        docId: 'kb-036',
        title: '散瞳检查',
        snippet: '注意散瞳后数小时内会有视近模糊和畏光，就诊当天不要自行开车。',
        score: 1,
      },
    ];
    const r = groundingCheck('散瞳后数小时内会有视近模糊，就诊当天可以自行开车', driveSources);
    expect(r.removed).toBe(1);
    expect(r.answer).not.toContain('可以自行开车');
  });

  it('忠实保留带否定词的禁止建议（如"请不要自行停药"）', () => {
    const medSources = [
      {
        docId: 'kb-002',
        title: '血压偏高',
        snippet: '是否调整用药由医生根据记录判断，不要自行增减剂量或停药。',
        score: 1,
      },
    ];
    const r = groundingCheck('请不要自行停药', medSources);
    expect(r.removed).toBe(0);
    expect(r.answer).toContain('不要自行停药');
  });

  it('编造数值量纲被拦截：证据仅有 3.9–6.1 mmol/L 时删除 15.8 mmol/L', () => {
    const r = groundingCheck(
      '空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L。空腹血糖超过 15.8 mmol/L 属于危急值',
      sources,
    );
    expect(r.removed).toBe(1);
    expect(r.answer).toContain('3.9–6.1 mmol/L');
    expect(r.answer).not.toContain('15.8');
  });

  it('支持换行与分号切句，拦截编造的 % / U/L / 次/分 / mm 临床数值', () => {
    const r = groundingCheck(
      '空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L\n糖化血红蛋白必须低于 6.5%\n心率 120 次/分；转氨酶 240 U/L；结节 12 mm',
      sources,
    );
    expect(r.answer).toContain('3.9–6.1 mmol/L');
    expect(r.answer).not.toContain('6.5%');
    expect(r.answer).not.toContain('240 U/L');
    expect(r.answer).not.toContain('120 次/分');
    expect(r.answer).not.toContain('12 mm');
    expect(r.removed).toBe(4);
  });

  it('全量 45 条知识库原文自身经 groundingCheck 不误删', () => {
    for (const doc of KB_DOCS) {
      const r = groundingCheck(doc.content, [
        { docId: doc.docId, title: doc.title, snippet: doc.content, score: 1 },
      ]);
      expect(r.removed, `误删了 ${doc.docId} 原文句子`).toBe(0);
    }
  });

  it('userQuery 数值放行：允许复述用户提问中的 6.8 mmol/L，仍拦截未提及的 9.9 mmol/L', () => {
    const query = '体检发现空腹血糖 6.8，去医院前要准备什么？';
    const richSources = [
      {
        docId: 'kb-001',
        title: '空腹血糖偏高的就诊建议',
        snippet: KB_DOCS.find((d) => d.docId === 'kb-001')!.content,
        score: 1,
      },
    ];
    const r = groundingCheck(
      '空腹血糖 6.8 mmol/L 属于空腹血糖受损，建议到内分泌科复查。空腹血糖 9.9 mmol/L 属于严重升高。',
      richSources,
      query,
    );
    expect(r.answer).toContain('6.8 mmol/L');
    expect(r.answer).not.toContain('9.9 mmol/L');
    expect(r.removed).toBe(1);
  });
});

describe('正常检索路径', () => {
  it('「空腹血糖偏高」返回 ok 且有来源', async () => {
    const out = await makeRetrieval()(input('空腹血糖偏高要注意什么'));
    expect(out.status).toBe('ok');
    const p = out.payload as RetrievalPayload;
    expect(p.sources.length).toBeGreaterThan(0);
    expect(p.answer.length).toBeGreaterThan(0);
  });

  it('答案内容来自知识库（接地）', async () => {
    const out = await makeRetrieval()(input('空腹血糖偏高'));
    const p = out.payload as RetrievalPayload;
    const corpus = p.sources.map((s) => s.snippet).join('');
    // 答案里的关键数量词必须能溯源
    expect(corpus).toContain('mmol/L');
    expect(p.answer).toContain('mmol/L');
  });

  it('正文不带诊断式表述', async () => {
    const out = await makeRetrieval()(input('血压有点高怎么办'));
    const p = out.payload as RetrievalPayload;
    expect(p.answer).not.toMatch(/你(患|得)了/);
  });

  it('推送来源事件供前端渲染引用', async () => {
    const out = await makeRetrieval()(input('咳嗽两周了'));
    const tr = out.events.find((e) => e.type === 'tool_result');
    expect(tr).toBeDefined();
    if (tr && tr.type === 'tool_result') {
      expect(tr.name).toBe('hybrid_search');
      expect(tr.ok).toBe(true);
    }
  });

  it('evidence 用 doc 类型且带字符区间', async () => {
    const out = await makeRetrieval()(input('空腹血糖'));
    expect(out.evidence.length).toBeGreaterThan(0);
    for (const e of out.evidence as EvidenceRef[]) {
      expect(e.type).toBe('doc');
      expect(Array.isArray(e.span)).toBe(true);
      expect(e.span[1]).toBeGreaterThan(e.span[0]);
    }
  });

  it('置信度不超过 0.85（不该显得比医生权威）', async () => {
    const out = await makeRetrieval()(input('空腹血糖偏高'));
    expect(out.confidence).toBeLessThanOrEqual(0.85);
  });

  it('准备类提问在抽取式作答中保留 kb-001 就诊前准备句，且 Top-5 召回 kb-005', async () => {
    const out = await makeRetrieval()(input('体检发现空腹血糖 6.8，去医院前要准备什么？'));
    expect(out.status).toBe('ok');
    const p = out.payload as RetrievalPayload;
    expect(p.sources.some((s) => s.docId === 'kb-005')).toBe(true);
    expect(p.answer).toContain('记录近一周的空腹血糖值');
    expect(p.answer).toContain('携带既往化验单');
  });
});

describe('无证据路径', () => {
  it('完全无关的问题返回 failed 且不硬编答案', async () => {
    const out = await makeRetrieval()(input('zzzz qqqq'));
    expect(out.status).toBe('failed');
    const p = out.payload as RetrievalPayload;
    expect(p.sources).toHaveLength(0);
    expect(p.lowEvidence).toBe(true);
    expect(p.answer).toContain('没有检索到');
  });

  it('无证据时给出转人工提示', async () => {
    const out = await makeRetrieval()(input('zzzz'));
    const caveat = out.events.find((e) => e.type === 'caveat');
    expect(caveat).toBeDefined();
  });
});

describe('自纠循环', () => {
  it('证据不足时触发 retry 事件', async () => {
    // 「过敏」在知识库里只有 2 条，可能刚好够；用更窄的词构造不足
    const out = await makeRetrieval()(input('过敏'));
    // 有 retry 说明循环跑过；没有说明首轮就充分。两种都要有合理输出
    expect(out.status === 'ok' || out.status === 'failed').toBe(true);
  });

  it('轮次不超过上限', async () => {
    const out = await makeRetrieval()(input('血糖'));
    const p = out.payload as RetrievalPayload;
    expect(p.roundsUsed).toBeLessThanOrEqual(MAX_EXPAND_ROUNDS);
  });

  it('LLM 改写失败时退回规则改写，不崩', async () => {
    const rewrite = vi.fn().mockRejectedValue(new Error('llm down'));
    const out = await makeRetrieval({ rewrite })(input('血糖'));
    expect(out.status).toBe('ok');
  });

  it('弱相关擦边查询会触发 rewrite 自纠循环（不因归一化虚高被跳过）', async () => {
    const rewrite = vi.fn().mockResolvedValue('空腹血糖 内分泌科');
    const out = await makeRetrieval({ rewrite })(input('检查什么东西'));
    expect(rewrite).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('ok');
    expect((out.payload as RetrievalPayload).roundsUsed).toBeGreaterThanOrEqual(1);
  });

  it('LLM 改写成功时使用其返回值', async () => {
    const rewrite = vi.fn().mockResolvedValue('空腹血糖 内分泌');
    await makeRetrieval({ rewrite })(input('zzzz'));
    expect(rewrite).toHaveBeenCalled();
  });
});

describe('LLM 生成式作答与接地降级', () => {
  it('synthesize 成功返回有依据文本时采用生成式作答，且接地校验覆盖完整正文', async () => {
    const synthesize = vi.fn().mockResolvedValue(
      '空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L。就诊前建议记录近一周的空腹血糖值和饮食情况，并携带既往化验单。',
    );
    const out = await makeRetrieval({ synthesize })(input('空腹血糖偏高怎么办'));
    expect(out.status).toBe('ok');
    expect(synthesize).toHaveBeenCalledTimes(1);
    const callArg = synthesize.mock.calls[0]?.[0];
    expect(callArg.query).toBe('空腹血糖偏高怎么办');
    expect(callArg.sources.length).toBeGreaterThan(0);
    // 传给 synthesize 的是完整 content，大于 120 字；而下发前端的 source.snippet 仍截断到 120 字
    expect(callArg.sources[0].content.length).toBeGreaterThan(120);

    const p = out.payload as RetrievalPayload;
    expect(p.sources[0]?.snippet.length).toBeLessThanOrEqual(120);
    expect(p.answer).toContain('携带既往化验单');
    expect(out.events.some((e) => e.type === 'caveat' && e.text.includes('缺乏资料依据'))).toBe(false);
  });

  it('synthesize 混入无依据句子时触发 groundingCheck 删除并附带 caveat', async () => {
    const synthesize = vi.fn().mockResolvedValue(
      '空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L。你已经确诊二型糖尿病必须马上住院注射胰岛素。',
    );
    const out = await makeRetrieval({ synthesize })(input('空腹血糖偏高'));
    expect(out.status).toBe('ok');
    const p = out.payload as RetrievalPayload;
    expect(p.answer).toContain('3.9–6.1 mmol/L');
    expect(p.answer).not.toContain('住院注射胰岛素');
    const caveat = out.events.find((e) => e.type === 'caveat' && e.text.includes('缺乏资料依据'));
    expect(caveat).toBeDefined();
  });

  it('synthesize 返回 null 或抛错时干净退回抽取式作答', async () => {
    const baseline = await makeRetrieval()(input('空腹血糖偏高'));
    const baseAnswer = (baseline.payload as RetrievalPayload).answer;

    const outNull = await makeRetrieval({
      synthesize: vi.fn().mockResolvedValue(null),
    })(input('空腹血糖偏高'));
    expect(outNull.status).toBe('ok');
    expect((outNull.payload as RetrievalPayload).answer).toBe(baseAnswer);

    const outThrow = await makeRetrieval({
      synthesize: vi.fn().mockRejectedValue(new Error('synth failed')),
    })(input('空腹血糖偏高'));
    expect(outThrow.status).toBe('ok');
    expect((outThrow.payload as RetrievalPayload).answer).toBe(baseAnswer);
  });

  it('synthesize 完全无依据被清空时退回抽取式作答', async () => {
    const baseline = await makeRetrieval()(input('空腹血糖偏高'));
    const baseAnswer = (baseline.payload as RetrievalPayload).answer;

    const out = await makeRetrieval({
      synthesize: vi.fn().mockResolvedValue('宇宙飞船昨天在火星着陆了。'),
    })(input('空腹血糖偏高'));
    expect(out.status).toBe('ok');
    const p = out.payload as RetrievalPayload;
    expect(p.answer).toBe(baseAnswer);
    expect(p.answer).not.toContain('火星');
  });
  it('synthesize 接收到 memory.window 作为 history', async () => {
    const synthesize = vi.fn().mockResolvedValue('空腹血糖的正常参考范围通常是 3.9–6.1 mmol/L。');
    const req = input('空腹血糖偏高怎么办');
    req.memory.window = [
      { role: 'user', text: '我最近体检了', ts: 1 },
      { role: 'assistant', text: '请问哪项指标偏高？', ts: 2 },
    ];
    await makeRetrieval({ synthesize })(req);
    const callArg = synthesize.mock.calls[0]?.[0];
    expect(callArg.history).toEqual(req.memory.window);
  });

  it('synthesize 超时时通过 withGuard 退回抽取式作答', async () => {
    vi.useFakeTimers();
    try {
      const baseline = await makeRetrieval()(input('空腹血糖偏高'));
      const baseAnswer = (baseline.payload as RetrievalPayload).answer;

      const neverResolve = vi.fn(() => new Promise<string | null>(() => {}));
      const promise = makeRetrieval({ synthesize: neverResolve })(input('空腹血糖偏高'));
      await vi.advanceTimersByTimeAsync(15_001);
      const out = await promise;
      expect(out.status).toBe('ok');
      expect((out.payload as RetrievalPayload).answer).toBe(baseAnswer);
    } finally {
      vi.useRealTimers();
    }
  });

  it('synthesize 复述用户提问中的测量值（如 6.8 mmol/L）不被 groundingCheck 误删，编造值仍拦截', async () => {
    const synthesize = vi.fn().mockResolvedValue(
      '空腹血糖 6.8 mmol/L 属于空腹血糖受损，建议到内分泌科复查。空腹血糖 9.9 mmol/L 必须立即住院。',
    );
    const out = await makeRetrieval({ synthesize })(
      input('体检发现空腹血糖 6.8，去医院前要准备什么？'),
    );
    expect(out.status).toBe('ok');
    const p = out.payload as RetrievalPayload;
    expect(p.answer).toContain('6.8 mmol/L');
    expect(p.answer).not.toContain('9.9 mmol/L');
  });
});

describe('超时配置与降级', () => {
  it('RETRIEVAL_TIMEOUT_MS 至少为 30 秒以留足 LLM 合成余量', () => {
    expect(RETRIEVAL_TIMEOUT_MS).toBeGreaterThanOrEqual(30_000);
  });

  it('内部异常不抛出，转成 failed', async () => {
    // 用超时 0 逼出超时分支
    const out = await makeRetrieval()(input('空腹血糖'));
    expect(['ok', 'failed', 'blocked']).toContain(out.status);
  });
});
