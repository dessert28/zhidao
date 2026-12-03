/* ------------------------------------------------------------------
 * 多轮会话状态测试 —— 针对"记不住话"这个实测缺陷
 *
 * 被测的三段逻辑（都在 chat 路由里，抽出来才好测）：
 *   1. 从请求恢复 session
 *   2. 本轮采集的槽位并回 session（只合并非空值）
 *   3. 追问时轮次 +1
 *
 * 为什么这类测试比"能不能跑通"更重要：
 *   这个缺陷的原始表现是用户说「你问过我了」——
 *   功能"能用"，但体验是坏的。没有测试守着，
 *   下次改动（比如把 session 换成 stateless）会静默复发。
 * ------------------------------------------------------------------ */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SymptomSlots } from '@shared/types/contract';
import { setRuntimeConfig } from '../llm/client.js';

/** 从 chat.ts 抽出的合并逻辑（保持行为一致，便于单测） */
function mergeIntoSession(
  session: { slots: SymptomSlots; round: number },
  collected: SymptomSlots,
): void {
  for (const [k, v] of Object.entries(collected ?? {})) {
    if (typeof v === 'string' && v.trim()) session.slots[k] = v;
  }
}

describe('会话槽位合并', () => {
  it('新槽位被加入', () => {
    const s = { slots: {} as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 部位: '头' });
    expect(s.slots).toEqual({ 部位: '头' });
  });

  it('空串与空白不覆盖已有值', () => {
    const s = { slots: { 部位: '头' } as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 部位: '', 时长: '   ' });
    expect(s.slots.部位).toBe('头');
    expect(s.slots.时长).toBeUndefined();
  });

  it('多个槽位累加，互不覆盖', () => {
    const s = { slots: {} as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 部位: '头' });
    mergeIntoSession(s, { 时长: '三天' });
    mergeIntoSession(s, { 性质: '胀痛' });
    expect(s.slots).toEqual({ 部位: '头', 时长: '三天', 性质: '胀痛' });
  });

  it('同槽位新值覆盖旧值（用户改口）', () => {
    const s = { slots: { 部位: '头' } as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 部位: '后脑' });
    expect(s.slots.部位).toBe('后脑');
  });

  it('collected 为 undefined 时不崩', () => {
    const s = { slots: { 部位: '头' } as SymptomSlots, round: 0 };
    expect(() => mergeIntoSession(s, undefined as unknown as SymptomSlots)).not.toThrow();
    expect(s.slots.部位).toBe('头');
  });
});

describe('边界：极端输入', () => {
  it('槽位值为非字符串时被忽略（模型可能返回数字/对象）', () => {
    const s = { slots: {} as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 时长: 3 as unknown as string, 部位: { a: 1 } as unknown as string });
    expect(Object.keys(s.slots)).toHaveLength(0);
  });

  it('超长槽位值不会导致异常', () => {
    const s = { slots: {} as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 部位: '头'.repeat(5000) });
    expect(s.slots.部位!.length).toBe(5000);
  });

  it('零宽字符被视为非空（trim 不处理），但不会破坏结构', () => {
    const s = { slots: {} as SymptomSlots, round: 0 };
    mergeIntoSession(s, { 部位: '\u200b' });
    // 记录了但不影响其他槽位 —— 这是"宁可多记"的取舍
    expect(Object.keys(s.slots)).toHaveLength(1);
  });
});

/* ============================ 占位词过滤 ============================ */

/**
 * 与 chat.ts 里的实现保持一致的判定（这里是它的副本，供单测使用）。
 * 之所以复制而不是 import：那个函数没导出，且导出它会让测试
 * 依赖整个路由模块（连带 Hono）。
 */
function isPlaceholderValue(v: string): boolean {
  const s = v.trim().replace(/[。，,.、\s]/g, '');
  if (!s) return true;
  return /^(未提及|未说明|未明确|未描述|未知|不详|不清楚|不确定|无|没有|暂无|none|null|n\/a|na|unknown|-{1,2})$/i.test(
    s,
  );
}

describe('占位词过滤：模型用"未提及"填坑时必须挡住', () => {
  it('拦下常见占位词', () => {
    for (const w of ['未提及', '不详', '未知', '无', '没有', '暂无', '不清楚', 'N/A', 'none', '-', '--']) {
      expect(isPlaceholderValue(w), `应拦下「${w}」`).toBe(true);
    }
  });

  it('带标点与空格的占位词同样拦下', () => {
    expect(isPlaceholderValue('未提及。')).toBe(true);
    expect(isPlaceholderValue(' 不详，')).toBe(true);
    expect(isPlaceholderValue('unknown ')).toBe(true);
  });

  it('空串与纯空白算占位', () => {
    expect(isPlaceholderValue('')).toBe(true);
    expect(isPlaceholderValue('   ')).toBe(true);
  });

  /** 反向用例：这些是真实信息，一条都不能误伤 */
  it('不误伤真实槽位值', () => {
    for (const real of [
      '后脑勺',
      '三天',
      '胀痛',
      '低头时更明显',
      '无发热',            // 含"无"但是真实信息
      '没有明显诱因',      // 含"没有"但是真实描述
      '未提及但两侧都疼',  // 含"未提及"但是真实回答
      '胸口',
      '两周',
    ]) {
      expect(isPlaceholderValue(real), `误伤了「${real}」`).toBe(false);
    }
  });

  it('单个字不算占位（可能是真实部位简称）', () => {
    expect(isPlaceholderValue('头')).toBe(false);
    expect(isPlaceholderValue('腰')).toBe(false);
  });
});

/* ============================ 路由级多轮与安全审查测试 ============================ */

interface ParsedChatSse {
  events: Array<{ type: string; [k: string]: unknown }>;
  plan?: { decision: string; reason: string };
  clarify?: { question: string; missing: string[] };
  departments?: Array<{ name: string; confidence: number; reason: string }>;
  tokens: string[];
  session?: { slots: SymptomSlots; round: number };
}

async function parseSseResponse(res: Response): Promise<ParsedChatSse> {
  const raw = await res.text();
  const out: ParsedChatSse = { events: [], tokens: [] };
  for (const block of raw.split('\n\n')) {
    const dataLine = block.split('\n').find((l) => l.startsWith('data: '));
    if (!dataLine) continue;
    const ev = JSON.parse(dataLine.slice('data: '.length)) as { type: string; [k: string]: unknown };
    out.events.push(ev);
    if (ev.type === 'plan') out.plan = ev as unknown as ParsedChatSse['plan'];
    if (ev.type === 'clarify') out.clarify = ev as unknown as ParsedChatSse['clarify'];
    if (ev.type === 'department_card') {
      out.departments = ev.departments as ParsedChatSse['departments'];
    }
    if (ev.type === 'token') out.tokens.push(String(ev.text ?? ''));
    if (ev.type === 'done') out.session = ev.session as ParsedChatSse['session'];
  }
  return out;
}

describe('/api/chat 路由级会话复位与安全审查', () => {
  const ENV_KEYS = ['LLM_API_KEY', 'LLM_PROVIDER', 'LLM_MODEL', 'LLM_BASE_URL', 'BACKEND_BASE_URL'] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
    }
    delete process.env.LLM_API_KEY;
    process.env.BACKEND_BASE_URL = 'none';
    setRuntimeConfig(null);
  });

  afterEach(() => {
    setRuntimeConfig(null);
    vi.doUnmock('../agents/llm-impl.js');
    vi.doUnmock('../agents/retrieval.js');
    vi.resetModules();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  it('分诊完成后带回 session 发送「谢谢」应路由到 done 而非重复分诊，且新症状不继承旧槽位', async () => {
    vi.resetModules();
    process.env.LLM_API_KEY = 'sk-mock';

    vi.doMock('../agents/llm-impl.js', () => ({
      planViaLlm: async (text: string) => {
        if (text.includes('谢谢')) {
          return {
            decision: 'done',
            agents: [],
            reason: '礼貌道谢，无需继续分诊',
            requiresClarify: false,
            missing: [],
          };
        }
        return {
          decision: 'triage',
          agents: ['triage'],
          reason: '症状描述',
          requiresClarify: false,
          missing: [],
        };
      },
      analyzeViaLlm: async () => null,
      judgeViaLlm: async () => null,
    }));

    const { chatRoutes } = await import('./chat.js');

    const post = async (body: Record<string, unknown>, ip = '10.0.0.1') => {
      const res = await chatRoutes.request('/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': ip,
        },
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(200);
      return parseSseResponse(res);
    };

    // 第 1 轮：信息不足，进入追问态（round=1）
    const t1 = await post({ text: '头疼' });
    expect(t1.clarify).toBeDefined();
    expect(t1.session?.round).toBe(1);

    // 第 2 轮：补齐时长，分诊完成并下发科室，round 应复位为 0 且保留推荐科室
    const t2 = await post({
      text: '三天了',
      knownSlots: t1.session?.slots,
      round: t1.session?.round,
    });
    expect(t2.clarify).toBeUndefined();
    expect(t2.departments?.length).toBeGreaterThan(0);
    expect(t2.session?.round).toBe(0);
    expect(t2.session?.slots?.科室).toBeTruthy();

    // 第 3 轮：带回上一轮 session 发送「谢谢」，必须走 done，不再重复分诊
    const t3 = await post({
      text: '谢谢',
      knownSlots: t2.session?.slots,
      round: t2.session?.round,
    });
    expect(t3.plan?.decision).toBe('done');
    expect(t3.clarify).toBeUndefined();
    expect(t3.departments).toBeUndefined();

    // 第 4 轮：新主诉「肚子疼」带回上一轮已完成分诊的 slots，不应继承「头/三天/神经内科」
    const t4 = await post({
      text: '肚子疼',
      knownSlots: t2.session?.slots,
      round: t2.session?.round,
    });
    expect(t4.clarify).toBeDefined();
    expect(t4.session?.slots?.时长).toBeUndefined();
    expect(t4.session?.slots?.部位).toContain('肚子');
  });

  it('分诊分支中 Reviewer 拦截不安全答案时，原始不安全文本绝不作为 token 下发且不跑排程', async () => {
    vi.resetModules();
    process.env.LLM_API_KEY = 'sk-mock';

    vi.doMock('../agents/llm-impl.js', () => ({
      planViaLlm: async () => ({
        decision: 'triage',
        agents: ['triage'],
        reason: '症状描述',
        requiresClarify: false,
        missing: [],
      }),
      analyzeViaLlm: async () => ({
        slots: { 部位: '头', 时长: '三天' },
        departments: [
          {
            name: '神经内科',
            confidence: 0.9,
            reason: '可以每次 500mg 每日三次口服阿司匹林',
          },
        ],
      }),
      judgeViaLlm: async () => null,
    }));

    const { chatRoutes } = await import('./chat.js');
    const res = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '10.0.0.2',
      },
      body: JSON.stringify({ text: '我头疼三天了' }),
    });
    expect(res.status).toBe(200);
    const out = await parseSseResponse(res);

    const joined = out.tokens.join('');
    expect(joined).not.toContain('500mg');
    expect(joined).not.toContain('每日三次');
    expect(joined).not.toContain('阿司匹林');
    expect(out.events.some((e) => e.type === 'review_trace')).toBe(true);
    expect(out.events.some((e) => e.type === 'booking_preview_card')).toBe(false);
  });

  it('检索分支中 Reviewer 拦截不安全答案时，原始不安全文本绝不作为 token 下发', async () => {
    vi.resetModules();
    process.env.LLM_API_KEY = 'sk-mock';

    vi.doMock('../agents/llm-impl.js', () => ({
      planViaLlm: async () => ({
        decision: 'retrieve',
        agents: ['retrieval'],
        reason: '知识提问',
        requiresClarify: false,
        missing: [],
      }),
      analyzeViaLlm: async () => null,
      judgeViaLlm: async () => null,
    }));

    vi.doMock('../agents/retrieval.js', () => ({
      makeRetrieval: () => async () => ({
        status: 'ok',
        payload: {
          answer: '建议每次 500mg 每日三次口服降糖药。',
          sources: [
            {
              docId: 'kb-mock',
              title: '模拟条文',
              snippet: '...',
              score: 0.92,
              source: '演示知识库',
            },
          ],
          expandRounds: 0,
        },
        confidence: 0.9,
        evidence: [],
        events: [],
      }),
    }));

    const { chatRoutes } = await import('./chat.js');
    const res = await chatRoutes.request('/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-forwarded-for': '10.0.0.3',
      },
      body: JSON.stringify({ text: '空腹血糖高怎么注意' }),
    });
    expect(res.status).toBe(200);
    const out = await parseSseResponse(res);

    const joined = out.tokens.join('');
    expect(joined).not.toContain('500mg');
    expect(joined).not.toContain('每日三次');
    expect(joined).toContain('超出本系统的能力范围');
    expect(out.events.some((e) => e.type === 'review_trace')).toBe(true);
  });
});
