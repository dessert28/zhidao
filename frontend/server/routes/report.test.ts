/* ------------------------------------------------------------------
 * 报告解读路由测试 —— 参数校验与旧 /terms 兼容
 *
 * 这里 mock 掉模型编排与补词实现，只验证 HTTP 层：
 *   1. /interpret 正常返回结构化结果
 *   2. 缺正文 / 非法 JSON 返回 400，不触碰编排
 *   3. known 最多 40 个
 *   4. 旧的 /terms 路由仍按原样可用
 * ------------------------------------------------------------------ */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { interpretMock, explainMock } = vi.hoisted(() => ({
  interpretMock: vi.fn(),
  explainMock: vi.fn(),
}));

vi.mock('../report/interpret.js', () => ({
  interpretReportWithEvidence: interpretMock,
}));

vi.mock('../report/term-explainer.js', () => ({
  explainTerms: explainMock,
}));

import { reportRoutes } from './report.js';

const INTERPRET_RESULT = {
  parsed: {
    kind: 'CT',
    bodyPart: '胸部',
    conclusion: '左肺上叶磨玻璃结节，建议 3-6 个月复查。',
    needsFollowUp: true,
  },
  terms: [],
  termsUnavailable: { reason: 'no_model', message: '未配置模型，当前只用内置词库' },
  sources: [
    {
      docId: 'kb-026',
      title: '胸部 CT 发现肺结节的随访与就诊',
      snippet: '体检胸部 CT 报告出现肺结节时，建议携带完整报告到呼吸内科就诊。',
      score: 1,
    },
  ],
  reminderDraft: {
    shouldRemind: true,
    title: '复查提醒草稿：报告原文「左肺上叶磨玻璃结节，建议 3-6 个月复查。」',
    detail: '报告原文：「左肺上叶磨玻璃结节，建议 3-6 个月复查。」不会自动创建。',
    reason: '报告原文出现需要复查/随访的表述。',
    dueHint: '按报告原文「3-6 个月」的下限估算。',
    suggestedDate: '2026-04-15',
    draftOnly: true,
  },
  caveat: '以上内容不构成诊断或治疗建议。',
};

let ipCounter = 0;

function post(path: string, body: unknown) {
  ipCounter += 1;
  return reportRoutes.request(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': `10.0.0.${ipCounter}`,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  interpretMock.mockReset();
  explainMock.mockReset();
  interpretMock.mockResolvedValue(INTERPRET_RESULT);
  explainMock.mockResolvedValue({
    ok: true,
    terms: [{ term: '结节', explanation: '组织里长出的一个小团块，具体性质需医生判断。' }],
  });
});

describe('POST /api/report/interpret', () => {
  it('正常返回解析、术语、依据、复查草稿与免责声明', async () => {
    const res = await post('/interpret', {
      text: '胸部 CT 平扫\n检查结论：左肺上叶磨玻璃结节，建议 3-6 个月复查。',
      known: ['磨玻璃密度影'],
      fileName: 'CT报告.jpg',
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.parsed).toEqual(INTERPRET_RESULT.parsed);
    expect(body.termsUnavailable).toEqual(INTERPRET_RESULT.termsUnavailable);
    expect(body.sources).toEqual(INTERPRET_RESULT.sources);
    expect(body.reminderDraft).toEqual(INTERPRET_RESULT.reminderDraft);
    expect(body.caveat).toBe(INTERPRET_RESULT.caveat);

    expect(interpretMock).toHaveBeenCalledTimes(1);
    expect(interpretMock).toHaveBeenCalledWith(
      expect.objectContaining({
        text: expect.stringContaining('磨玻璃结节'),
        known: ['磨玻璃密度影'],
        fileName: 'CT报告.jpg',
      }),
    );
  });

  it('known 最多截取 40 个', async () => {
    const known = Array.from({ length: 45 }, (_, i) => `术语${i}`);
    const res = await post('/interpret', { text: '检查结论：未见明显异常。', known });
    expect(res.status).toBe(200);

    const arg = interpretMock.mock.calls[0]?.[0] as { known?: string[] };
    expect(arg.known).toHaveLength(40);
  });

  it('缺少正文返回 400，且不调用编排', async () => {
    const res = await post('/interpret', { known: [] });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe('bad_input');
    expect(interpretMock).not.toHaveBeenCalled();
  });

  it('正文只有空白返回 400', async () => {
    const res = await post('/interpret', { text: '   \n  ' });
    expect(res.status).toBe(400);
    expect(interpretMock).not.toHaveBeenCalled();
  });

  it('非法 JSON 返回 400', async () => {
    const res = await post('/interpret', '{bad json');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; reason: string };
    expect(body.ok).toBe(false);
    expect(body.reason).toBe('bad_input');
    expect(interpretMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/report/terms（保留）', () => {
  it('仍按原样返回模型补充的术语', async () => {
    const res = await post('/terms', { text: '左肺结节，建议复查。', known: ['结节'] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      terms: Array<{ term: string; explanation: string }>;
    };
    expect(body.ok).toBe(true);
    expect(body.terms).toHaveLength(1);
    expect(body.terms[0]?.term).toBe('结节');
    expect(explainMock).toHaveBeenCalledWith(
      expect.objectContaining({ text: '左肺结节，建议复查。', known: ['结节'] }),
    );
  });
});
