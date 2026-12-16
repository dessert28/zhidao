import { describe, expect, it } from 'vitest';
import { checkMedication } from './medication';

describe('checkMedication：只做保守的文字核对', () => {
  it('候选药命中过敏原（去剂型后缀）时给出 exact 提示', () => {
    const r = checkMedication({
      allergies: ['阿莫西林'],
      currentMedications: [],
      candidate: '阿莫西林胶囊',
    });
    expect(r.warnings.map((w) => w.code)).toContain('allergy_exact');
    expect(r.disclaimer).toContain('不判断药物相互作用');
  });

  it('青霉素过敏 + 头孢类候选药给出交叉过敏提示', () => {
    const r = checkMedication({
      allergies: ['青霉素'],
      currentMedications: [],
      candidate: '头孢克肟',
    });
    expect(r.warnings.map((w) => w.code)).toContain('allergy_cross');
    expect(r.warnings[0]?.detail).toContain('医生或药师');
  });

  it('候选药与在用药同名时提示核对重复', () => {
    const r = checkMedication({
      allergies: [],
      currentMedications: ['阿司匹林肠溶片'],
      candidate: '阿司匹林片',
    });
    expect(r.warnings.map((w) => w.code)).toContain('duplicate_medication');
  });

  it('档案中重复登记同名药物时提示 duplicate_current', () => {
    const r = checkMedication({
      allergies: [],
      currentMedications: ['二甲双胍片', '二甲双胍胶囊'],
    });
    expect(r.warnings.map((w) => w.code)).toContain('duplicate_current');
  });

  it('无匹配时不给警告，也不臆造结论', () => {
    const r = checkMedication({
      allergies: ['青霉素'],
      currentMedications: ['氨氯地平'],
      candidate: '布洛芬',
    });
    expect(r.warnings).toEqual([]);
    expect(r.normalizedCandidate).toBe('布洛芬');
  });
});
