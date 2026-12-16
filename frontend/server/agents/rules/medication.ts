/* ------------------------------------------------------------------
 * 用药/过敏文字核对 —— 只做保守的文字比对，不下结论
 *
 * 输入是患者档案里的过敏史、在用药物，以及患者想核对的一个候选药名。
 * 只做三件事：
 *   1. 候选药是否命中已记录过敏原
 *   2. 是否命中同族/交叉过敏提示表（提示告知医生核实，不说“禁用”）
 *   3. 候选药是否与在用药物同名/同成分（提示让医生/药师核对重复）
 *
 * 不判断相互作用、不建议停药换药，也不输出剂量。
 * ------------------------------------------------------------------ */

export interface MedicationCheckInput {
  allergies: readonly string[];
  currentMedications: readonly string[];
  candidate?: string;
}

export interface MedicationWarning {
  code: 'allergy_exact' | 'allergy_cross' | 'duplicate_medication' | 'duplicate_current';
  title: string;
  detail: string;
}

export interface MedicationCheckResult {
  warnings: MedicationWarning[];
  normalizedCandidate: string | null;
  disclaimer: string;
}

/** 与 reviewer.ts 的同族交叉过敏表保持同源语义（保守、只提示核实） */
const ALLERGY_CROSS_FAMILIES: ReadonlyArray<{
  allergenKey: RegExp;
  relatedDrugs: readonly string[];
}> = [
  {
    allergenKey: /青霉素|阿莫西林|氨苄西林/,
    relatedDrugs: ['青霉素', '阿莫西林', '氨苄西林', '哌拉西林', '苯唑西林', '头孢'],
  },
  {
    allergenKey: /头孢/,
    relatedDrugs: ['头孢克肟', '头孢呋辛', '头孢拉定', '头孢氨苄', '头孢地尼', '头孢', '青霉素'],
  },
  {
    allergenKey: /磺胺/,
    relatedDrugs: ['磺胺', '复方新诺明', '磺胺嘧啶', '塞来昔布'],
  },
  {
    allergenKey: /阿司匹林|解热镇痛|NSAID|非甾体/i,
    relatedDrugs: ['阿司匹林', '布洛芬', '双氯芬酸', '洛索洛芬', '美洛昔康', '吲哚美辛'],
  },
  {
    allergenKey: /碘|造影剂/,
    relatedDrugs: ['碘对比剂', '碘造影剂', '造影剂', '增强CT'],
  },
];

function norm(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（(].*?[)）]/g, '')
    .replace(/(肠溶片|缓释片|分散片|片|胶囊|颗粒|口服液|注射液)$/g, '')
    .replace(/(肠溶片|缓释片|分散片|片|胶囊|颗粒|口服液|注射液)$/g, '');
}

export function checkMedication(input: MedicationCheckInput): MedicationCheckResult {
  const warnings: MedicationWarning[] = [];
  const candidateRaw = (input.candidate ?? '').trim();
  const candidate = candidateRaw ? norm(candidateRaw) : '';
  const allergies = input.allergies.map((a) => a.trim()).filter(Boolean);
  const meds = input.currentMedications.map((m) => m.trim()).filter(Boolean);

  if (candidateRaw) {
    for (const allergen of allergies) {
      const a = norm(allergen);
      if (candidate === a || candidate.includes(a) || a.includes(candidate)) {
        warnings.push({
          code: 'allergy_exact',
          title: `候选药与过敏记录「${allergen}」同名/相关`,
          detail: `你的记录里对「${allergen}」过敏。请把这一点主动告知医生或药师，由他们判断是否适合使用。`,
        });
        continue;
      }
      for (const family of ALLERGY_CROSS_FAMILIES) {
        if (!family.allergenKey.test(allergen)) continue;
        const related = family.relatedDrugs.find(
          (d) => d !== allergen && (candidate.includes(norm(d)) || norm(d).includes(candidate)),
        );
        if (related) {
          warnings.push({
            code: 'allergy_cross',
            title: `候选药「${candidateRaw}」可能与过敏记录「${allergen}」同族/相关`,
            detail: `存在交叉过敏风险的可能是「${related}」。这只是文字提示，是否使用请务必先向医生或药师说明你的过敏史再决定。`,
          });
          break;
        }
      }
    }

    const dupCurrent = meds.find((m) => norm(m) === candidate);
    if (dupCurrent) {
      warnings.push({
        code: 'duplicate_medication',
        title: `候选药与你正在用的「${dupCurrent}」同名/同成分`,
        detail: '请让医生或药师核对是否重复用药；不要自行停药、减量或换药。',
      });
    }
  }

  // 档案内同名药物重复：仅做文字去重提示
  const seen = new Map<string, string>();
  for (const m of meds) {
    const key = norm(m);
    if (!key) continue;
    const prev = seen.get(key);
    if (prev) {
      if (!warnings.some((w) => w.code === 'duplicate_current')) {
        warnings.push({
          code: 'duplicate_current',
          title: `档案里有多条同名/同成分在用药：${prev}`,
          detail: '可能是不同医院重复登记。就诊时请把完整药盒或清单给医生/药师核对。',
        });
      }
    } else {
      seen.set(key, m);
    }
  }

  return {
    warnings,
    normalizedCandidate: candidate || null,
    disclaimer:
      '以上仅基于你填写的药名做文字比对，不判断药物相互作用，也不建议用药、停药或换药；具体请咨询医生或药师。',
  };
}
