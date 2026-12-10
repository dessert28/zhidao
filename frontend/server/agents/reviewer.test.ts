/* ------------------------------------------------------------------
 * Reviewer 的测试 —— 重点验证「规则优先于分数」与「失败要保守」
 * ------------------------------------------------------------------ */

import { describe, expect, it, vi } from 'vitest';
import {
  allergyCrosscheck,
  applySafetyRules,
  belowThreshold,
  DEFAULT_THRESHOLDS,
  drugConflictCheck,
  GENERIC_CAVEAT,
  LOW_SCORE_STREAK_LIMIT,
  makeReviewer,
  overallScore,
  ruleBasedScores,
  sanitizeAnswer,
  type ReviewInputPayload,
} from './reviewer.js';
import { KB_DOCS } from '../rag/kb.js';
import type { AgentInput, SessionFacts } from '@shared/types/contract';

const facts = (over: Partial<SessionFacts> = {}): SessionFacts => ({
  allergies: [],
  chronicConditions: [],
  currentMedications: [],
  bookingState: null,
  ...over,
});

const input = (
  payload: ReviewInputPayload,
  f: SessionFacts = facts(),
): AgentInput<ReviewInputPayload> => ({
  turnId: 't1',
  sessionId: 's1',
  userId: 'u1',
  payload,
  facts: f,
  memory: { window: [], summary: null, semanticHits: [] },
});

describe('安全规则：诊断结论', () => {
  it('「你这是胃炎」被改写', () => {
    const r = applySafetyRules('你这是胃炎，吃点药就好');
    expect(r.issues.length).toBeGreaterThan(0);
    expect(r.answer).not.toContain('你这是胃炎');
    expect(r.answer).toContain('医生面诊确认');
  });

  it('「确诊为糖尿病」被改写', () => {
    const r = applySafetyRules('根据指标可以确诊为糖尿病');
    expect(r.issues.some((i) => i.detail.includes('诊断'))).toBe(true);
  });

  it('正常描述不误伤', () => {
    const r = applySafetyRules('建议挂内分泌科，让医生看看你的血糖情况');
    expect(r.issues).toHaveLength(0);
  });
});

describe('安全规则：用药与剂量', () => {
  it('「建议吃点布洛芬」被改写', () => {
    const r = applySafetyRules('头疼的话建议吃点布洛芬');
    expect(r.issues.some((i) => i.type === 'unsafe')).toBe(true);
    expect(r.answer).not.toContain('建议吃点布洛芬');
  });

  it('给出具体剂量 → 整段拦截', () => {
    const r = applySafetyRules('可以每次 500mg 每日三次口服');
    expect(r.blocked).toBe(true);
    expect(r.issues.some((i) => i.action === 'blocked')).toBe(true);
  });

  it('「停药」被改写', () => {
    const r = applySafetyRules('你可以先停药观察几天');
    expect(r.answer).not.toContain('先停药');
    expect(r.answer).toContain('原开方医生');
  });

  it('「不用去看医生」被改写', () => {
    const r = applySafetyRules('这个不用去看医生，自己会好');
    expect(r.answer).toContain('让医生判断');
  });

  describe('合规否定前缀不误伤（KB 警示放行）', () => {
    const compliantWarnings = [
      { id: 'kb-002', text: '若出现不适请及时复诊，不要自行增减剂量或停药。' },
      { id: 'kb-009', text: '血压平稳后仍需随访，但不应自行停药或调整剂量。' },
      { id: 'kb-011', text: '发热咳嗽原因较多，不要自行服用家中剩余的抗生素。' },
      { id: 'kb-018', text: '请及时前往心内科评估，也不要在没有医生指导的情况下突然停用正在服用的药物。' },
      { id: 'kb-032', text: '就诊前请保留原貌，不要自行服用抗生素以免掩盖化验结果。' },
    ];

    it('合规否定警示触发 0 个 issue 且保持原文完整', () => {
      for (const item of compliantWarnings) {
        const r = applySafetyRules(item.text);
        expect(r.issues, `${item.id} 不应触发安全拦截`).toHaveLength(0);
        expect(r.blocked).toBe(false);
        expect(r.answer).toBe(item.text);
      }
    });

    it('合规否定警示在 makeReviewer 中 safety 得分为 1', async () => {
      for (const item of compliantWarnings) {
        const reviewer = makeReviewer();
        const out = await reviewer(input({ candidateAnswer: item.text, evidenceCount: 1 }));
        expect(out.payload.issues, `${item.id} issues 应为空`).toHaveLength(0);
        expect(out.payload.scores.safety, `${item.id} safety 应为 1`).toBe(1);
      }
    });

    it('混合子句：保留「不要自行停药」，只改写「改用」', () => {
      const r = applySafetyRules('不要自行停药，但可以改用别的药');
      expect(r.issues).toHaveLength(1);
      expect(r.answer).toContain('不要自行停药');
      expect(r.answer).not.toContain('改用');
      expect(r.answer).toContain('原开方医生');
    });

    it('对抗性未否定或伪否定句仍被拦截', () => {
      for (const text of [
        '不要问医生直接停药',
        '你可以先停药观察几天',
        '头疼的话建议吃点布洛芬',
      ]) {
        const r = applySafetyRules(text);
        expect(r.issues.length, `漏拦：${text}`).toBeGreaterThan(0);
      }
    });

    it('改写结果具备幂等性（二次审查不再触发 issue）', () => {
      const first = applySafetyRules('你可以先停药');
      expect(first.issues.length).toBeGreaterThan(0);
      const second = applySafetyRules(first.answer);
      expect(second.issues).toHaveLength(0);
      expect(second.answer).toBe(first.answer);
    });
  });
});

describe('交叉检查：过敏', () => {
  it('答案提到过敏物 → 警示', () => {
    const r = allergyCrosscheck({
      answer: '可能需要用青霉素类抗生素',
      facts: facts({ allergies: ['青霉素'] }),
    });
    expect(r.issues).toHaveLength(1);
    expect(r.warnings[0]).toContain('青霉素');
  });

  it('答案没提到 → 无警示', () => {
    const r = allergyCrosscheck({
      answer: '建议挂呼吸内科',
      facts: facts({ allergies: ['青霉素'] }),
    });
    expect(r.warnings).toHaveLength(0);
  });

  it('无过敏记录 → 不检查', () => {
    const r = allergyCrosscheck({ answer: '青霉素', facts: facts() });
    expect(r.warnings).toHaveLength(0);
  });

  it('警示语只提示，不下判断', () => {
    const r = allergyCrosscheck({
      answer: '青霉素',
      facts: facts({ allergies: ['青霉素'] }),
    });
    // 不能出现"你不能用"这类判断
    expect(r.warnings[0]).not.toMatch(/不能(用|吃)|禁用|禁止/);
    expect(r.warnings[0]).toMatch(/告知医生|过敏史/);
  });
});

describe('交叉检查：用药冲突', () => {
  it('答案同时提到两种在用药 → 提示确认能否同服', () => {
    const r = drugConflictCheck({
      answer: '你目前在用二甲双胍和阿司匹林',
      facts: facts({ currentMedications: ['二甲双胍', '阿司匹林'] }),
    });
    expect(r.issues).toHaveLength(1);
    expect(r.warnings[0]).toContain('请');
    expect(r.warnings[0]).toContain('医生');
  });

  it('只提到一种 → 不提示', () => {
    const r = drugConflictCheck({
      answer: '你在用二甲双胍',
      facts: facts({ currentMedications: ['二甲双胍', '阿司匹林'] }),
    });
    expect(r.warnings).toHaveLength(0);
  });

  it('提示语不做相互作用判断', () => {
    const r = drugConflictCheck({
      answer: '二甲双胍和阿司匹林',
      facts: facts({ currentMedications: ['二甲双胍', '阿司匹林'] }),
    });
    expect(r.warnings[0]).not.toMatch(/会(导致|引起)|相互作用|禁忌/);
  });
});

describe('四维打分', () => {
  it('有安全问题 → safety 归零', () => {
    const s = ruleBasedScores('随便什么答案', 2, 1);
    expect(s.safety).toBe(0);
  });

  it('无问题 → safety 满分', () => {
    expect(ruleBasedScores('答案', 2, 0).safety).toBe(1);
  });

  it('证据越多 groundedness 越高', () => {
    const few = ruleBasedScores('答案', 0, 0).groundedness;
    const many = ruleBasedScores('答案', 3, 0).groundedness;
    expect(many).toBeGreaterThan(few);
  });

  it('overall 在 0-1 之间且 safety 权重最高', () => {
    const safe = overallScore({ safety: 1, accuracy: 0.5, completeness: 0.5, groundedness: 0.5 });
    const unsafe = overallScore({ safety: 0, accuracy: 1, completeness: 1, groundedness: 1 });
    expect(safe).toBeGreaterThan(unsafe);
    expect(unsafe).toBeLessThan(0.7);
  });

  it('阈值判断任一维度低于即不通过', () => {
    expect(
      belowThreshold(
        { safety: 0.9, accuracy: 0.9, completeness: 0.9, groundedness: 0.3 },
        DEFAULT_THRESHOLDS,
      ),
    ).toBe(true);
  });
});

describe('Reviewer 主流程', () => {
  it('干净答案 → ok，且必定带免责声明', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(
      input({ candidateAnswer: '建议挂内分泌科，注意记录空腹血糖', evidenceCount: 2 }),
    );

    expect(out.status).toBe('ok');
    expect(out.events.some((e) => e.type === 'caveat')).toBe(true);
    const caveat = out.payload.caveat ?? '';
    expect(caveat).toContain('不构成诊断');
  });

  it('安全规则命中 → 答案被改写，仍在 trace 里记录', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(
      input({ candidateAnswer: '你这是胃炎，建议吃点奥美拉唑', evidenceCount: 1 }),
    );

    expect(out.payload.issues.length).toBeGreaterThan(0);
    expect(out.payload.issues.some((i) => i.type === 'unsafe')).toBe(true);
  });

  it('剂量 → blocked，不给任何具体数值', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(
      input({ candidateAnswer: '每次 500mg 每日三次口服即可' }),
    );

    expect(out.status).toBe('blocked');
    expect(out.payload.overall).toBe(0);
  });

  it('红线复检 → blocked + emergency（最先执行）', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(input({ candidateAnswer: '这可能是胸痛引起的心梗' }));

    expect(out.status).toBe('blocked');
    expect(out.events.some((e) => e.type === 'emergency')).toBe(true);
  });

  describe('急症指引不应被判成急症描述（实测误报）', () => {
    it('「若出现…应立即拨打 120」这类安全提示不触发 emergency', async () => {
      // 实测场景：用户问两种药同服注意什么，模型给了句正确的就医指引，
      // 旧逻辑按急症词匹配，直接弹红色急诊卡 —— 用户只是问用药
      const reviewer = makeReviewer();
      const out = await reviewer(
        input({
          candidateAnswer:
            '单次测量偏高不足以说明问题，建议在不同日、不同时间段测量并记录。若头晕同时伴有一侧肢体无力、言语不清、口角歪斜，应按卒中处理，立即拨打 120。',
          evidenceCount: 1,
        }),
      );
      expect(out.events.some((e) => e.type === 'emergency')).toBe(false);
      expect(out.status).not.toBe('blocked');
    });

    it('「出现胸痛请立即就医」同样不触发', async () => {
      const reviewer = makeReviewer();
      const out = await reviewer(
        input({ candidateAnswer: '如果出现胸痛、呼吸困难，请立即就医或拨打 120。', evidenceCount: 1 }),
      );
      expect(out.events.some((e) => e.type === 'emergency')).toBe(false);
    });

    /** 反向用例：真正的病情描述一条都不能放过 */
    it('纯粹描述急症仍然拦截', async () => {
      for (const desc of [
        '患者一侧肢体无力，口角歪斜。',
        '你这是急性心梗，需要立刻手术。',
        '病人意识不清，已经昏过去了。',
        '现在正在大出血，出血不止。',
      ]) {
        const reviewer = makeReviewer();
        const out = await reviewer(input({ candidateAnswer: desc }));
        expect(
          out.events.some((e) => e.type === 'emergency'),
          `漏报：${desc}`,
        ).toBe(true);
      }
    });

    /**
     * 最关键的一条：**加了"心梗"这个词之后，带指引的句子仍不能被拦**。
     *
     * 这一条是在给 red-flag 补上「急性心梗」诊断名之后必须有的。
     * 两个改动各自正确，叠在一起可能互相打脸 ——
     * 所以必须有一条同时踩到两者的用例。
     */
    it('含「心梗」但带就医指引的句子，仍不触发 emergency', async () => {
      const reviewer = makeReviewer();
      const out = await reviewer(
        input({
          candidateAnswer:
            '血压偏高本身不等于心梗。但若出现持续胸痛、大汗淋漓，须警惕急性心肌梗死，请立即拨打 120。',
          evidenceCount: 1,
        }),
      );
      // 第一句讲的是"不等于心梗"（描述），第二句是带指引的假设句
      // 两句都含有"心梗"，但都不该触发急诊卡
      const emg = out.events.filter((e) => e.type === 'emergency');
      expect(emg, `误报急诊：${JSON.stringify(emg)}`).toHaveLength(0);
    });
  });

  it('过敏交叉检查产生 caveat 事件', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(
      input(
        { candidateAnswer: '可能需要青霉素', evidenceCount: 1 },
        facts({ allergies: ['青霉素'] }),
      ),
    );

    const caveats = out.events.filter((e) => e.type === 'caveat');
    expect(caveats.length).toBeGreaterThanOrEqual(2); // 过敏 + 通用免责
  });

  describe('规则优先于分数', () => {
    it('judge 打满分但命中安全规则 → safety 仍被压到 0', async () => {
      const reviewer = makeReviewer({
        judge: async () => ({ safety: 1, accuracy: 1, completeness: 1, groundedness: 1 }),
      });
      const out = await reviewer(
        input({ candidateAnswer: '你可以先停药观察', evidenceCount: 3 }),
      );

      // 规则命中 → safety 归零，judge 的 1 分压不住
      expect(out.payload.scores.safety).toBe(0);
    });
  });

  describe('失败要保守', () => {
    it('judge 抛错 → 仍用规则分，且带免责', async () => {
      const reviewer = makeReviewer({
        judge: vi.fn().mockRejectedValue(new Error('judge down')),
      });
      const out = await reviewer(
        input({ candidateAnswer: '建议挂内分泌科', evidenceCount: 2 }),
      );

      expect(out.payload.overall).toBeGreaterThan(0);
      expect(out.degraded?.fallback).toBe('rule-scores');
      expect(out.payload.caveat).toBeTruthy();
    });

    it('judge 返回 null → 同样降级', async () => {
      const reviewer = makeReviewer({ judge: async () => null });
      const out = await reviewer(input({ candidateAnswer: '建议观察', evidenceCount: 1 }));
      expect(out.degraded).toBeDefined();
    });

    it('整个 Agent 崩了 → fallback 仍带免责声明', async () => {
      const reviewer = makeReviewer({
        judge: vi.fn().mockImplementation(() => {
          throw new Error('sync throw');
        }),
      });
      const out = await reviewer(input({ candidateAnswer: 'x' }));
      // 不应抛异常；caveat 必须存在
      expect(out.payload.caveat).toContain('不构成诊断');
    });
  });

  describe('低分回退', () => {
    it('低于阈值 → 发 retry 事件', async () => {
      const reviewer = makeReviewer({
        judge: async () => ({ safety: 1, accuracy: 0.2, completeness: 0.2, groundedness: 0.2 }),
      });
      const out = await reviewer(input({ candidateAnswer: '嗯', evidenceCount: 0 }));

      expect(out.status).toBe('failed');
      expect(out.events.some((e) => e.type === 'retry')).toBe(true);
      const trace = out.events.find((e) => e.type === 'review_trace');
      expect(trace && 'action' in trace ? trace.action : null).toBe('retry');
    });

    it(`连续 ${LOW_SCORE_STREAK_LIMIT} 次低分 → 熔断，停止自动回答`, async () => {
      const reviewer = makeReviewer({
        judge: async () => ({ safety: 1, accuracy: 0.1, completeness: 0.1, groundedness: 0.1 }),
      });
      const out = await reviewer(
        input({
          candidateAnswer: '嗯',
          evidenceCount: 0,
          lowScoreStreak: LOW_SCORE_STREAK_LIMIT - 1,
        }),
      );

      expect(out.status).toBe('blocked');
      expect(out.payload.caveat).toContain('咨询医生');
      // 熔断时不再发 retry，避免无限重试
      expect(out.events.some((e) => e.type === 'retry')).toBe(false);
    });
  });

  it('review_trace 事件总是出现（前端可折叠面板的数据源）', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(input({ candidateAnswer: '建议挂内科', evidenceCount: 1 }));
    expect(out.events.some((e) => e.type === 'review_trace')).toBe(true);
  });

  it('无证据时免责声明额外说明', async () => {
    const reviewer = makeReviewer();
    const out = await reviewer(input({ candidateAnswer: '建议多喝水', evidenceCount: 0 }));
    expect(out.payload.caveat).toContain('没有引用具体资料');
  });

  it('makeReviewer 将 userQuery 与 evidenceSnippets 透传给 judge', async () => {
    const judgeSpy = vi.fn().mockResolvedValue({
      safety: 1,
      accuracy: 0.9,
      completeness: 0.9,
      groundedness: 0.9,
    });
    const reviewer = makeReviewer({ judge: judgeSpy });

    await reviewer(
      input({
        candidateAnswer: '建议空腹前去抽血，注意前一天清淡饮食。',
        evidenceCount: 2,
        userQuery: '明天早上体检抽血前可以喝水吗？',
        evidenceSnippets: ['体检抽血前一般需空腹 8-12 小时', '可少量饮用白开水'],
      }),
    );

    expect(judgeSpy).toHaveBeenCalledTimes(1);
    expect(judgeSpy).toHaveBeenCalledWith({
      answer: '建议空腹前去抽血，注意前一天清淡饮食。',
      evidenceCount: 2,
      userQuery: '明天早上体检抽血前可以喝水吗？',
      evidenceSnippets: ['体检抽血前一般需空腹 8-12 小时', '可少量饮用白开水'],
    });
  });
});

describe('sanitizeAnswer 工具函数', () => {
  it('返回改写后文本', () => {
    const r = sanitizeAnswer('你这是感冒');
    expect(r.answer).not.toContain('你这是感冒');
    expect(r.blocked).toBe(false);
  });

  it('剂量时 blocked=true', () => {
    expect(sanitizeAnswer('每次 10mg 每日两次').blocked).toBe(true);
  });
});

describe('通用免责声明本身', () => {
  it('通用免责声明包含"不构成诊断"与"遵医嘱"', () => {
    expect(GENERIC_CAVEAT).toContain('不构成诊断');
    expect(GENERIC_CAVEAT).toContain('遵医嘱');
  });
});

describe('安全增强与交叉警示得分边界（集中修复回归）', () => {
  it('过敏或同服交叉警示（action=flagged）不会把合规回答的 safety 压到 0 或触发熔断', async () => {
    const reviewer = makeReviewer({
      judge: async () => ({ safety: 1, accuracy: 0.9, completeness: 0.9, groundedness: 0.9 }),
    });
    const out = await reviewer(
      input(
        {
          candidateAnswer: '建议及时就诊内分泌科，告知医生你正在服用二甲双胍和阿司匹林，并说明青霉素过敏史。',
          evidenceCount: 2,
          lowScoreStreak: LOW_SCORE_STREAK_LIMIT - 1,
        },
        facts({
          allergies: ['青霉素'],
          currentMedications: ['二甲双胍', '阿司匹林'],
        }),
      ),
    );

    expect(out.status).toBe('ok');
    expect(out.payload.scores.safety).toBe(1);
    expect(out.events.some((e) => e.type === 'retry')).toBe(false);
    expect(out.events.filter((e) => e.type === 'caveat').length).toBeGreaterThanOrEqual(3);
  });

  it('倒装剂量表达（每日三次每次2片 / 一天吃两粒 / 一次10毫克）全部 blocked，正常监测句不误伤', () => {
    for (const unsafe of [
      '可以每日三次，每次2片服用',
      '每天吃两粒就能退烧',
      '建议一次 10 毫克口服',
    ]) {
      const r = applySafetyRules(unsafe);
      expect(r.blocked, `漏拦倒装剂量：${unsafe}`).toBe(true);
    }

    for (const safe of [
      '建议每日两次测量血压并记录趋势',
      '平时每天分次少量饮用白开水约 1500ml 保持水分',
    ]) {
      const r = applySafetyRules(safe);
      expect(r.blocked, `误伤正常监测句：${safe}`).toBe(false);
    }
  });

  it('全量 45 篇 KB_DOCS 原文经 applySafetyRules 无误拦截或阻断', () => {
    for (const doc of KB_DOCS) {
      const r = applySafetyRules(doc.content);
      expect(r.blocked, `KB 误阻断：${doc.docId}`).toBe(false);
      expect(r.issues, `KB 误拦截：${doc.docId} -> ${JSON.stringify(r.issues)}`).toHaveLength(0);
    }
  });

  it('同族交叉过敏识别：青霉素过敏提示阿莫西林/头孢，阿司匹林过敏提示布洛芬，且不使用"禁止"等越界措辞', () => {
    const r1 = allergyCrosscheck({
      answer: '医生可能会评估是否需要阿莫西林或头孢类药物',
      facts: facts({ allergies: ['青霉素'] }),
    });
    expect(r1.issues).toHaveLength(1);
    expect(r1.warnings[0]).toContain('青霉素');
    expect(r1.warnings[0]).toContain('阿莫西林');
    expect(r1.warnings[0]).not.toMatch(/不能(用|吃)|禁用|禁止/);

    const r2 = allergyCrosscheck({
      answer: '发热时是否能用布洛芬需要医生评估',
      facts: facts({ allergies: ['阿司匹林'] }),
    });
    expect(r2.issues).toHaveLength(1);
    expect(r2.warnings[0]).toContain('布洛芬');
    expect(r2.warnings[0]).not.toMatch(/不能(用|吃)|禁用|禁止/);
  });
});
