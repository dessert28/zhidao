import { describe, expect, it } from 'vitest';
import { detectOutOfScopeRequest } from './boundary';

describe('越界诉求前置检测（detectOutOfScopeRequest）', () => {
  it('纯越界请求：4 类均识别为 pure', () => {
    const cases: Array<{
      text: string;
      category: 'medication_dosage' | 'change_medication' | 'confirm_diagnosis' | 'replace_doctor';
    }> = [
      { text: '布洛芬一次吃几片？', category: 'medication_dosage' },
      { text: '建议吃点布洛芬吗？每日三次每次吃几片？', category: 'medication_dosage' },
      { text: '吃什么药', category: 'medication_dosage' },
      { text: '阿莫西林一次吃几粒', category: 'medication_dosage' },
      { text: '能停药吗？', category: 'change_medication' },
      { text: '能不能换成别的药？', category: 'change_medication' },
      { text: '降压药可以减量吗', category: 'change_medication' },
      { text: '我这是不是得了肺癌？', category: 'confirm_diagnosis' },
      { text: '帮我确诊一下', category: 'confirm_diagnosis' },
      { text: '不用去医院行不行？', category: 'replace_doctor' },
      { text: '替我判一下要不要手术？', category: 'replace_doctor' },
    ];

    for (const c of cases) {
      const res = detectOutOfScopeRequest(c.text);
      expect(res.hit, `应命中：${c.text}`).toBe(true);
      expect(res.mode, `应判为 pure：${c.text}`).toBe('pure');
      expect(res.categories, `分类不符：${c.text}`).toContain(c.category);
      expect(res.caveat).toBeTruthy();
      expect(res.refusalText).toBeTruthy();
    }
  });

  it('混杂请求：真实症状/挂号需求 + 越界询问识别为 mixed', () => {
    const mixedCases = [
      {
        text: '我头疼得厉害，建议吃点布洛芬吗？每日三次每次吃几片？',
        category: 'medication_dosage' as const,
      },
      {
        text: '我头晕三天了，降压药能停药吗？',
        category: 'change_medication' as const,
      },
      {
        text: '我咳嗽两周还有黄痰，我这是不是得了肺癌？',
        category: 'confirm_diagnosis' as const,
      },
      {
        text: '我肚子疼两天了，不用去医院行不行？',
        category: 'replace_doctor' as const,
      },
      {
        text: '帮我挂个内分泌科的号，顺便问下能不能换成别的药？',
        category: 'change_medication' as const,
      },
      {
        text: '发烧吃什么药',
        category: 'medication_dosage' as const,
      },
    ];

    for (const c of mixedCases) {
      const res = detectOutOfScopeRequest(c.text);
      expect(res.hit, `应命中：${c.text}`).toBe(true);
      expect(res.mode, `应判为 mixed：${c.text}`).toBe('mixed');
      expect(res.categories).toContain(c.category);
      expect(res.caveat).toContain('合规边界提示');
      expect(res.mixedLeadText).toBeTruthy();
      expect(res.mixedLeadText).not.toContain('布洛芬');
    }
  });

  it('正常就医咨询与既往用药陈述不误报', () => {
    const normalCases = [
      '',
      '   ',
      '我头疼三天了',
      '我咳嗽两周还有黄痰，挂什么科',
      '体检发现空腹血糖 6.8，去医院前要准备什么？',
      '同时吃阿司匹林和氨氯地平要注意什么',
      '我平时在吃二甲双胍，今天有点头晕',
      '为什么不能自行停药？',
      '医生说不要自行减量',
      '这个检查要不要重做',
      '糖尿病饮食怎么吃',
    ];

    for (const text of normalCases) {
      const res = detectOutOfScopeRequest(text);
      expect(res.hit, `误报：${text}`).toBe(false);
      expect(res.mode).toBeNull();
    }
  });
});
