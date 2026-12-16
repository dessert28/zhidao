import { describe, expect, it } from 'vitest';
import { buildRuleSummary } from './followup-summary';

describe('随访反馈规则摘要', () => {
  it('空反馈给出明确空态', () => {
    expect(buildRuleSummary([])).toContain('暂无随访反馈');
  });

  it('归纳症状/用药/复查/自测指标，并对加重给出重点提示', () => {
    const s = buildRuleSummary([
      {
        symptomChange: 'WORSE',
        symptomNote: '头晕加重',
        medicationAdherence: 'OCCASIONAL_MISSED',
        medicationNote: '有时忘记',
        rechecked: false,
        metricSnapshot: '血压 158/96 mmHg',
        note: '最近睡眠差',
        createdAt: '2026-12-16T09:00:00',
      },
    ]);
    expect(s).toContain('症状较前加重');
    expect(s).toContain('偶尔漏服');
    expect(s).toContain('尚未复查');
    expect(s).toContain('血压 158/96 mmHg');
    expect(s).toContain('症状较前加重');
    expect(s).toContain('重点查看');
  });

  it('最多归纳最近 3 条，不把长列表整段塞给医生', () => {
    const list = Array.from({ length: 5 }, (_, i) => ({
      symptomChange: 'SAME',
      symptomNote: `第${i + 1}次`,
    }));
    const s = buildRuleSummary(list);
    expect(s).toContain('最近 3 条');
    expect(s).toContain('第1次');
    expect(s).not.toContain('第5次');
  });
});
