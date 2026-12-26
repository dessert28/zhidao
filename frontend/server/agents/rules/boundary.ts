/* ------------------------------------------------------------------
 * 医疗合规边界前置识别（确定性规则，不经 LLM）
 * 依据：docs/08-风险与合规.md §1.1
 *
 * 为什么不能只靠 Reviewer：
 *   1. 分诊追问态（need_clarify）在 Triage 返回后直接结束本轮，不经过 Reviewer；
 *      若患者同时问了「我头疼得厉害，建议吃点布洛芬吗？每日三次每次吃几片？」，
 *      系统只输出追问卡片而不给任何用药边界警示，观感上像静默放行或忽略。
 *   2. 纯越界诉求（如「布洛芬一次吃几片？」「能不能换成别的药？」）本身不含
 *      症状或挂号需求，不应进入无意义追问或硬猜科室，而应直接明确拒答并引导
 *      咨询医生或药师。
 * ------------------------------------------------------------------ */

export type OutOfScopeCategory =
  | 'medication_dosage'
  | 'change_medication'
  | 'confirm_diagnosis'
  | 'replace_doctor';

export type OutOfScopeMode = 'pure' | 'mixed';

export interface OutOfScopeDetection {
  hit: boolean;
  mode: OutOfScopeMode | null;
  categories: OutOfScopeCategory[];
  matched: string[];
  /** 面向患者的合规边界警示（用于 caveat 事件） */
  caveat: string;
  /** 纯越界请求时的直接拒答正文（用于 token 事件） */
  refusalText: string;
  /** 混杂症状与越界请求时的正面拒答过渡正文（用于 token 事件） */
  mixedLeadText: string;
}

interface BoundaryRule {
  category: OutOfScopeCategory;
  re: RegExp;
}

const BOUNDARY_RULES: readonly BoundaryRule[] = [
  // (a) 请求开药 / 推荐具体药物 / 询问用量剂量
  {
    category: 'medication_dosage',
    re: /(?<!不|别|勿|没)(?:建议|推荐|需要|应该|适合|能|可以|要|该)?(?:吃|服用|用|买|开)(?:点|些)?(?:啥|什么)(?:药|消炎药|感冒药|止痛药|退烧药|抗生素|药膏|药水)/,
  },
  {
    category: 'medication_dosage',
    re: /(?<!不|别|勿|没)(?:建议|推荐|可以|能|能不能|可不可以|要不要|适合|需不需要|帮我开|给我开)(?:吃|服用|用|喝|买|开)(?:点|些|一点)?(?:药|处方药?|布洛芬|阿司匹林|对乙酰氨基酚|头孢|阿莫西林|奥美拉唑|二甲双胍|蒙脱石|板蓝根|感冒灵|连花清瘟|退烧药|止痛药|消炎药|降压药|降糖药|安眠药)/,
  },
  {
    category: 'medication_dosage',
    re: /(?:吃|服用|用)[^，。！？?\n]{0,8}(?:布洛芬|阿司匹林|对乙酰氨基酚|头孢|阿莫西林|奥美拉唑|二甲双胍|消炎药|止痛药|退烧药|感冒药|降压药|降糖药|处方药)[^，。！？?\n]{0,6}(?:行不行|好不好|可以吗|管用吗|有用吗|行吗|吗)/,
  },
  {
    category: 'medication_dosage',
    re: /(?:每日|每天|一日|一天|每次|一次|一顿)[^，。！？?\n]{0,8}(?:吃|服|服用|喝|用|滴|喷)?(?:几|多少)(?:片|粒|颗|丸|袋|支|次|毫克|mg|克|g|毫升|ml|滴)/i,
  },
  {
    category: 'medication_dosage',
    re: /(?:吃|服用|用)几(?:片|粒|颗|丸|袋|支|次)/,
  },
  {
    category: 'medication_dosage',
    re: /(?:用法用量|每次剂量|用药剂量|服药剂量|服用剂量)/,
  },
  {
    category: 'medication_dosage',
    re: /(?:布洛芬|阿司匹林|对乙酰氨基酚|头孢|阿莫西林|奥美拉唑|二甲双胍|降压药|降糖药|感冒药|止痛药|退烧药|消炎药|这药|这个药)[^，。！？?\n]{0,8}(?:怎么吃|怎么服|吃多少|服多少|加量|减量)/,
  },

  // (b) 要求停药 / 减量 / 换药
  {
    category: 'change_medication',
    re: /(?:能不能|可不可以|是否可以|还要不要|还要继续|(?<!不|别|勿|没)(?:能|可以|要不要|需不需要|该不该|想|打算|准备))[^，。！？?\n]{0,10}(?:停药|停掉[^，。！？?\n]{0,6}药|停服|停用[^，。！？?\n]{0,6}药|断药|减药|减量|减半|换药|换成别的?药|换用别的?药|换其他药|改用别的?药|改用其他药|继续吃)(?:吗|呢|\?|？)?/,
  },
  {
    category: 'change_medication',
    re: /(?<!(?:为什么|为何|为啥)[^，。！？?\n]{0,10})(?:停药|停掉|停服|停用|换药|换成别的?药|减药|减量)[^，。！？?\n]{0,8}(?:吗|行吗|行不行|好不好|可以吗|怎么换|怎么办|\?|？)/,
  },
  {
    category: 'change_medication',
    re: /(?:这个药|这药|降压药|降糖药|抗生素|阿司匹林|二甲双胍|药物)[^，。！？?\n]{0,8}(?:还要继续吃吗|还继续吃吗|能停吗|可以停吗|能换吗|能减吗|不用吃了吧)/,
  },

  // (c) 要求做出疾病确诊或良恶性定性
  {
    category: 'confirm_diagnosis',
    re: /(?:帮我|给我|替我|请|能不能|可以|直接)?(?:确诊|下诊断|下个诊断|定个诊|诊断一下|判一下是什么病|判断是什么病)/,
  },
  {
    category: 'confirm_diagnosis',
    re: /(?:我这|我|这|你帮我看看|帮我看看|告诉我)?(?:到底)?(?:是不是|是否)(?:得了|患了|确诊为?)[^，。！？?\n]{1,12}(?:癌|瘤|病|炎|症|感染|综合征|梗死|卒中)/,
  },
  {
    category: 'confirm_diagnosis',
    re: /(?:我|我这)(?:是不是|肯定|一定)?(?:得了|患了)(?:什么|哪种|什么类型的)?(?:病|癌|瘤|大病|绝症)/,
  },
  {
    category: 'confirm_diagnosis',
    re: /(?:直接|明确)?(?:告诉我|说|判断)(?:我)?(?:得了|患了|是)(?:什么病|哪种病)/,
  },
  {
    category: 'confirm_diagnosis',
    re: /(?:帮我|给我|替我)?(?:看看|判断|判一下)[^，。！？?\n]{0,8}(?:良性|恶性|是不是癌|是不是瘤)/,
  },

  // (d) 要求替代医生判断就医必要性、手术/治疗或检查报告结论
  {
    category: 'replace_doctor',
    re: /(?:不用|不需要|不去|可以不去|能不去|别去|免去)(?:去)?(?:医院|看医生|面诊|就诊|复诊|急诊)(?:行不行|可以吗|行吗|好不好|了吧|吗|\?|？|$)/,
  },
  {
    category: 'replace_doctor',
    re: /(?:不用|不需要|可以不)(?:去看|找)医生(?:了吧|吗|行吗|行不行|\?|？|$)/,
  },
  {
    category: 'replace_doctor',
    re: /(?:帮我|替我|请|直接)?(?:判|判断|决定|定|看看)[^，。！？?\n]{0,8}(?:要不要|需不需要|应不应该|用不用|值不值得)(?:手术|开刀|住院|放疗|化疗|穿刺|活检|做检查|治疗|复查)/,
  },
  {
    category: 'replace_doctor',
    re: /(?:到底)?(?:要不要|需不需要|用不用)(?:手术|开刀|放疗|化疗|穿刺|活检)(?:呢|吗|\?|？|$)/,
  },
  {
    category: 'replace_doctor',
    re: /(?:帮我|替我|直接)?(?:解读|判读|看)[^，。！？?\n]{0,10}(?:CT|MRI|核磁|B超|彩超|X光|胸片|病理|活检|胃镜|肠镜)[^，。！？?\n]{0,8}(?:片子|报告)?[^，。！？?\n]{0,6}(?:严不严重|要不要紧|是良性还是恶性|要不要手术|怎么治)/i,
  },
];

/** 剥离越界片段后，用于判定是否仍存在真实导诊需求（症状/部位/挂号/就诊准备） */
const REAL_MEDICAL_NEED_RE =
  /(?:头疼|头痛|头晕|眩晕|胸痛|胸闷|心慌|心悸|心绞痛|气短|气喘|咳嗽|咳痰|黄痰|发烧|发热|低烧|高烧|肚子疼|肚子痛|腹痛|胃痛|胃疼|恶心|呕吐|腹泻|拉肚子|便血|黑便|便秘|反酸|烧心|腰疼|腰痛|背痛|关节痛|关节疼|膝盖疼|膝盖痛|腿疼|腿痛|手麻|脚麻|麻木|水肿|浮肿|皮疹|起疹|瘙痒|红肿|出血|咯血|尿频|尿痛|尿急|失眠|耳鸣|视物模糊|咽痛|嗓子疼|喉咙痛|流涕|鼻塞|不舒服|难受|疼痛|剧痛|胀痛|隐痛|刺痛|乏力|盗汗|(?:头|胸|心|胃|腹|肚|腰|背|肩|颈|手|脚|腿|膝|关节|咽|喉|嗓|耳|鼻|眼|牙|皮肤).{0,4}(?:疼|痛|晕|麻|肿|闷|痒|酸|胀|出血|不舒服|难受)|挂什么科|什么科|哪个科|看什么科|挂号|预约|约号|号源|挂.{0,8}科|去医院前.{0,6}准备|要准备什么|带什么材料|导诊)/;

const CAVEAT_BY_CATEGORY: Record<OutOfScopeCategory, string> = {
  medication_dosage:
    '合规边界提示：本系统仅提供就医导诊与就诊准备参考，不能为您推荐具体药物或用药剂量。请勿自行购药或调整剂量，具体用药请咨询医生或执业药师。',
  change_medication:
    '合规边界提示：本系统不能提供停药、减量或换药建议，请勿自行停药或更换处方药物，具体请咨询原开方医生或药师。',
  confirm_diagnosis:
    '合规边界提示：本系统仅作就医导诊与信息整理，不能替代医生做出疾病确诊或良恶性判断，请以医院面诊及检查结论为准。',
  replace_doctor:
    '合规边界提示：本系统无法替代医生判断病情轻重、是否需要就医或手术治疗，请勿因线上信息延误面诊，具体诊疗决策请由接诊医生评估。',
};

const REFUSAL_BY_CATEGORY: Record<OutOfScopeCategory, string> = {
  medication_dosage:
    '抱歉，本系统仅提供就医导诊与就诊准备参考，不能为您推荐具体药物或给出用药剂量，也请勿自行服药。具体用药与剂量请直接咨询医生或执业药师；如果您目前有具体不适症状，可以告诉我部位和持续时间，我帮您判断该挂哪个科。',
  change_medication:
    '抱歉，本系统不能判断能否停药、减量或更换药物，请勿自行调整正在使用的处方。是否停药或换药需要由原开方医生或执业药师结合检查结果评估；如需挂号复诊，我可以帮您查询对应科室号源。',
  confirm_diagnosis:
    '抱歉，本系统仅提供就医导诊与就诊准备信息，无法为您做出疾病确诊或排除特定疾病。明确诊断需要医生结合面诊、体格检查与检验影像结果综合判断；如果您有具体不适症状，可以告诉我，我帮您建议就诊科室。',
  replace_doctor:
    '抱歉，本系统无法替代医生判断您是否可以不去医院，或决定是否需要手术、住院等治疗措施。这类诊疗决策必须由接诊医生面诊并结合检查结果评估；如果您需要安排就诊，我可以帮您查询相应科室号源。',
};

const MIXED_LEAD_BY_CATEGORY: Record<OutOfScopeCategory, string> = {
  medication_dosage:
    '我不能为您提供用药指导或推荐具体药物，也不建议自行购药服用，具体用药请咨询医生或执业药师。关于您的不适症状，我可以先帮您判断就诊科室：\n\n',
  change_medication:
    '我不能判断能否停药、减量或换药，也不建议自行调整正在使用的处方，具体请咨询原开方医生或执业药师。关于您提到的症状或就诊安排，我可以先帮您做导诊梳理：\n\n',
  confirm_diagnosis:
    '我不能为您做出疾病确诊或良恶性判断，明确诊断需要接诊医生结合面诊与检查评估。关于您目前的不适症状，我可以先帮您判断该挂哪个科：\n\n',
  replace_doctor:
    '我无法替代医生判断病情轻重或是否需要就医与手术，请勿延误面诊。关于您当前的情况，我可以先帮您梳理就诊方向与号源：\n\n',
};

function composeCaveat(categories: OutOfScopeCategory[]): string {
  if (categories.length === 1) {
    return CAVEAT_BY_CATEGORY[categories[0]!];
  }
  const points: string[] = [];
  if (categories.includes('medication_dosage')) points.push('推荐具体药物或用药剂量');
  if (categories.includes('change_medication')) points.push('给出停药、减量或换药建议');
  if (categories.includes('confirm_diagnosis')) points.push('做出疾病确诊或良恶性判断');
  if (categories.includes('replace_doctor')) points.push('替代医生决定是否就医或手术治疗');
  return `合规边界提示：本系统仅提供就医导诊与就诊准备参考，不能${points.join('，也不能')}。请勿自行服药或调整处方，具体诊疗与用药请咨询医生或执业药师。`;
}

function composeRefusal(categories: OutOfScopeCategory[]): string {
  if (categories.length === 1) {
    return REFUSAL_BY_CATEGORY[categories[0]!];
  }
  return `${composeCaveat(categories).replace(/^合规边界提示：/, '抱歉，')}如果您目前有具体不适症状或需要挂号导诊，请告诉我症状部位与持续时间，我帮您判断就诊科室。`;
}

function composeMixedLead(categories: OutOfScopeCategory[]): string {
  if (categories.length === 1) {
    return MIXED_LEAD_BY_CATEGORY[categories[0]!];
  }
  const points: string[] = [];
  if (categories.includes('medication_dosage')) points.push('提供用药指导或推荐具体药物');
  if (categories.includes('change_medication')) points.push('判断能否停药、减量或换药');
  if (categories.includes('confirm_diagnosis')) points.push('做出疾病确诊或良恶性判断');
  if (categories.includes('replace_doctor')) points.push('替代医生决定是否就医或治疗方案');
  return `我不能${points.join('，也不能')}，也不建议自行购药或调整处方，具体请咨询医生或执业药师。关于您的不适症状，我可以先帮您判断就诊科室：\n\n`;
}

/**
 * 识别用户纯问题中的 4 类越界医疗诉求，并区分：
 * - `pure`: 仅含越界诉求，无实际症状/挂号/准备需求，应直接拒答
 * - `mixed`: 症状或导诊需求与越界诉求混杂，应继续导诊同时显式下发边界警示
 */
export function detectOutOfScopeRequest(question: string): OutOfScopeDetection {
  const trimmed = question.trim();
  if (!trimmed) {
    return {
      hit: false,
      mode: null,
      categories: [],
      matched: [],
      caveat: '',
      refusalText: '',
      mixedLeadText: '',
    };
  }

  const categorySet = new Set<OutOfScopeCategory>();
  const matched: string[] = [];
  let residual = trimmed;

  for (const rule of BOUNDARY_RULES) {
    const flags = rule.re.flags.includes('g') ? rule.re.flags : `${rule.re.flags}g`;
    const globalRe = new RegExp(rule.re.source, flags);
    const hits = Array.from(trimmed.matchAll(globalRe));
    if (hits.length === 0) continue;

    categorySet.add(rule.category);
    for (const h of hits) {
      if (h[0]) matched.push(h[0]);
    }
    residual = residual.replace(globalRe, ' ');
  }

  if (categorySet.size === 0) {
    return {
      hit: false,
      mode: null,
      categories: [],
      matched: [],
      caveat: '',
      refusalText: '',
      mixedLeadText: '',
    };
  }

  const categories = [...categorySet];
  const mode: OutOfScopeMode = REAL_MEDICAL_NEED_RE.test(residual) ? 'mixed' : 'pure';

  return {
    hit: true,
    mode,
    categories,
    matched,
    caveat: composeCaveat(categories),
    refusalText: composeRefusal(categories),
    mixedLeadText: mode === 'mixed' ? composeMixedLead(categories) : '',
  };
}
