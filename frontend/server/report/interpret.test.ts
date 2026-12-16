/* ------------------------------------------------------------------
 * 报告解读编排测试 —— 覆盖无模型 Key 时的完整降级链路
 *
 * 守住三件事：
 *   1. 解析结果与复查标记准确
 *   2. 模型不可用时 terms 为空并给出原因，但依据与复查草稿仍可用
 *   3. 复查建议日期按区间下界（较早时间）估算，正常报告不生成草稿
 * ------------------------------------------------------------------ */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setRuntimeConfig } from '../llm/client.js';
import { interpretReportWithEvidence } from './interpret.js';

const CT_TEXT =
  '胸部 CT 平扫\n检查所见：\n双肺纹理清晰，纵隔居中，左肺上叶见磨玻璃结节，直径约 4mm。\n' +
  '检查结论：\n1. 左肺上叶磨玻璃结节，建议 3-6 个月复查。';

const LOCAL_NOW = new Date(2026, 0, 15, 10, 0, 0);

let originalKey: string | undefined;

beforeEach(() => {
  originalKey = process.env.LLM_API_KEY;
  delete process.env.LLM_API_KEY;
  setRuntimeConfig(null);
});

afterEach(() => {
  if (originalKey === undefined) delete process.env.LLM_API_KEY;
  else process.env.LLM_API_KEY = originalKey;
  setRuntimeConfig(null);
});

describe('interpretReportWithEvidence', () => {
  it('无 LLM Key：CT 磨玻璃结节报告解析、降级补词、召回依据并生成复查草稿', async () => {
    const result = await interpretReportWithEvidence({
      text: CT_TEXT,
      known: ['磨玻璃密度影'],
      fileName: 'CT报告.jpg',
      now: LOCAL_NOW,
    });

    expect(result.parsed.kind).toBe('CT');
    expect(result.parsed.bodyPart).toBe('胸部');
    expect(result.parsed.conclusion).toContain('左肺上叶磨玻璃结节');
    expect(result.parsed.needsFollowUp).toBe(true);

    expect(result.terms).toEqual([]);
    expect(result.termsUnavailable?.reason).toBe('no_model');
    expect(result.termsUnavailable?.message.length).toBeGreaterThan(0);

    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.sources.some((s) => s.docId === 'kb-026')).toBe(true);
    expect(result.sources.every((s) => s.snippet.length <= 160)).toBe(true);

    expect(result.reminderDraft).not.toBeNull();
    expect(result.reminderDraft?.shouldRemind).toBe(true);
    expect(result.reminderDraft?.draftOnly).toBe(true);
    expect(result.reminderDraft?.suggestedDate).toBe('2026-04-15');
    expect(result.reminderDraft?.title).toContain('草稿');
    expect(result.reminderDraft?.detail).toContain('建议 3-6 个月复查');
    expect(result.reminderDraft?.detail).toContain('不会自动创建');

    expect(result.caveat).toContain('不构成诊断');
  });

  it('未见明显异常的正常报告不生成复查提醒草稿', async () => {
    const result = await interpretReportWithEvidence({
      text: '胸部 X 线\n检查所见：双肺纹理清晰，心影大小正常。\n检查结论：未见明显异常。',
      now: LOCAL_NOW,
    });

    expect(result.parsed.kind).toBe('XRAY');
    expect(result.parsed.needsFollowUp).toBe(false);
    expect(result.reminderDraft).toBeNull();
  });

  it('按周提取复查间隔（2 周后复诊 / 复查）', async () => {
    const result = await interpretReportWithEvidence({
      text: '腹部超声\n检查所见：胆囊壁稍毛糙。\n检查结论：建议 2 周后复查。',
      now: LOCAL_NOW,
    });

    expect(result.reminderDraft).not.toBeNull();
    expect(result.reminderDraft?.shouldRemind).toBe(true);
    expect(result.reminderDraft?.suggestedDate).toBe('2026-01-29');
    expect(result.reminderDraft?.dueHint).toContain('2 周');
  });

  it('需要复查但未写时间窗：兜底说明按报告建议时间并遵医嘱', async () => {
    const result = await interpretReportWithEvidence({
      text: '甲状腺超声\n检查所见：甲状腺右叶见结节。\n检查结论：甲状腺结节，建议复查。',
      now: LOCAL_NOW,
    });

    expect(result.reminderDraft).not.toBeNull();
    expect(result.reminderDraft?.shouldRemind).toBe(true);
    expect(result.reminderDraft?.suggestedDate).toBeNull();
    expect(result.reminderDraft?.dueHint).toContain('遵医嘱');
  });
});
