/* ------------------------------------------------------------------
 * 话题规则引擎 —— 情绪主诉识别 + 话题切换检测（确定性，不经 LLM）
 *
 * 为什么需要这一层：
 *   分诊会话把槽位（部位/时长/性质）和轮次存在前端 ref 里，每轮带回服务端。
 *   服务端原来只看 `round > 0` 就判定"用户在回答追问"，直接沿用旧槽位。
 *   后果是用户换了一个全新话题（比如从"肚子疼"跳到"我失恋了"）时，
 *   旧症状槽位被硬套到新主诉上，模型把两件事揉成一句 ——
 *   "肚子胀痛三天 + 阿司匹林 + 失恋" 这种四不像就是这么来的。
 *
 *   同样不能靠模型判断"是不是新话题"：这发生在 Supervisor 之前，
 *   此时还没决定要不要调模型，而且这是个确定性的状态机判断，
 *   规则表又快又稳，答辩也能现场演示。
 * ------------------------------------------------------------------ */

/** 情绪/心理困扰主诉的关键词。命中即走心理科路径，不再问"哪个部位、多久"。 */
const EMOTION_PATTERN =
  /(失恋|分手|离婚|被甩|暗恋|单相思|喜欢的人|心碎|难过|难受想哭|想哭|哭了|心情不好|心情低落|情绪低落|心里堵|心里难受|心里不舒服|抑郁|焦虑|压力(大|很大|好大|太大)|撑不住|受不了|崩溃|烦躁|靠谱吗.*(恋爱|感情)|感情(问题|困扰)|男朋友|女朋友|对象.*(分手|吵架))/;

export interface EmotionSignal {
  hit: boolean;
  /** 命中的关键词，供 reason 与前端展示，不记录整句原文 */
  matched: string | null;
}

/**
 * 识别情绪主诉。返回命中与否 + 命中的词。
 *
 * <p>判据保守：只认明确指向心理/情绪的词，不含泛化的"不舒服"
 * （那个词在躯体症状里太常见，误判会把真正的身体不适带偏）。
 */
export function detectEmotion(text: string): EmotionSignal {
  const m = text.match(EMOTION_PATTERN);
  return m ? { hit: true, matched: m[0] } : { hit: false, matched: null };
}

/**
 * 判断本轮是否是一个"新话题"，需要丢弃旧槽位、重新走调度。
 *
 * <p>调用前提：`round > 0`（即上一轮停在追问态）。判据按优先级：
 * <ol>
 *   <li>情绪主诉 → 一定是新话题（用户从身体症状切到情绪问题）</li>
 *   <li>出现明确的"新症状"词且旧槽位里没有相关部位 → 新话题</li>
 *   <li>其余（短回答、部位/时长补充）→ 延续追问</li>
 * </ol>
 *
 * <p><b>保守原则</b>：拿不准时判为"延续"（返回 false）。误判成新话题会
 * 丢掉患者刚说的症状，比多问一句更糟。所以第二条要求"新症状词 + 旧槽位
 * 无对应"同时成立才切换。
 *
 * @param text       本轮用户原话（已脱敏、不含健康档案前缀）
 * @param knownSlots 上一轮累积的槽位
 */
const NEW_COMPLAINT =
  /(头晕|头疼|头痛|肚子疼|肚子痛|胃疼|胃痛|腹痛|胸闷|心慌|心悸|发烧|发热|咳嗽|咳痰|呕吐|腹泻|拉肚子|皮疹|尿频|尿痛|关节疼|关节痛|腰疼|腰痛|膝盖疼|膝盖痛)/;

/**
 * 症状词与旧槽位之间的同义/拆字等价表。
 *
 * <p>背景：患者说「头疼」时，槽位常被拆成 `{ 部位: "头", 性质: "疼" }`
 * 或被 LLM 归一成 `{ 部位: "头部", 性质: "疼痛" }`。若只做连续子串
 * `knownBlob.includes("头疼")`，会把重复说「头疼」误判成换了新话题，
 * 导致服务端清空 `round`、追问轮次永远推进不到上限。
 */
const COMPLAINT_EQUIVALENTS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/^(头疼|头痛)$/, /头.*(疼|痛)/],
  [/^(肚子疼|肚子痛|胃疼|胃痛|腹痛)$/, /(腹|肚|胃).*(疼|痛)/],
  [/^头晕$/, /(头.*晕|眩晕)/],
  [/^胸闷$/, /胸.*闷/],
  [/^(心慌|心悸)$/, /(心慌|心悸)/],
  [/^(发烧|发热)$/, /(发烧|发热)/],
  [/^(咳嗽|咳痰)$/, /咳/],
  [/^(腹泻|拉肚子)$/, /(腹泻|拉肚子)/],
  [/^(腰疼|腰痛)$/, /腰.*(疼|痛)/],
  [/^(关节疼|关节痛)$/, /关节.*(疼|痛)/],
  [/^(膝盖疼|膝盖痛)$/, /膝.*(疼|痛)/],
];

function complaintMatchesKnown(matched: string, compactKnown: string): boolean {
  if (!compactKnown) return false;
  if (compactKnown.includes(matched.slice(0, 2))) return true;
  for (const [complaintRe, knownRe] of COMPLAINT_EQUIVALENTS) {
    if (complaintRe.test(matched) && knownRe.test(compactKnown)) {
      return true;
    }
  }
  return false;
}

export function isTopicSwitch(
  text: string,
  knownSlots: Record<string, string | undefined>,
): boolean {
  if (detectEmotion(text).hit) return true;

  const m = text.match(NEW_COMPLAINT);
  if (!m) return false;

  const compactKnown = Object.values(knownSlots)
    .filter(Boolean)
    .join('')
    .replace(/\s+/g, '');
  return !complaintMatchesKnown(m[0], compactKnown);
}

/**
 * 追问态下的明显无关闲聊检测（如「今天天气不错」「吃饭了吗」）。
 *
 * <p>仅在 `continuingClarify` 状态下调用，目的是防止闲聊句里的「今天」等词
 * 被正则误抽成病程时长、提前结束分诊并清空已有部位槽位。
 *
 * <p><b>严格保守原则</b>：只要出现任何身体部位、症状、病程、医学指标或挂号词，
 * 一律返回 `false`，宁可交给 Triage 处理也不拦截正常补充描述。
 */
const MEDICAL_OR_SLOT_CUE =
  /(头|胸|腹|肚|胃|腰|背|肩|颈|手|脚|膝|关节|咽|喉|耳|鼻|眼|皮肤|疼|痛|晕|吐|拉|咳|喘|烧|发热|痒|麻|肿|闷|慌|失眠|便秘|血|压|糖|指标|化验|报告|挂号|预约|科室|医生|药|分钟|小时|几天|\d+天|[一二两三四五六七八九十半几]+天|昨天|前天|今天(?!天气|星期|周[一二三四五六日天]|礼拜|几号|放假|周末|气)|周|个月|年|刚出现|没明显|没有其他|差不多|大概|一直|最近)/;

const OFF_TOPIC_CHITCHAT =
  /(天气|下雨|下雪|刮风|晴天|阴天|太阳|温度|吃饭了吗|吃了吗|吃了没|早安|晚安|你好|您好|在吗|哈哈|呵呵|谢谢|多谢|感谢|辛苦了|真棒|厉害|再见|拜拜)/;

export function isOffTopicChitchat(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (MEDICAL_OR_SLOT_CUE.test(trimmed)) return false;
  return OFF_TOPIC_CHITCHAT.test(trimmed);
}

const CLARIFY_ESCAPE_SCHEDULE =
  /(挂号|挂个|挂一个|挂.{0,8}(?:科|号)|预约|约个|约号|改约|取消预约)/;
const CLARIFY_ESCAPE_KNOWLEDGE =
  /(正常值|参考范围|参考值|是什么|是什么意思|有什么区别|要注意什么|需要注意什么|吃什么好|怎么准备|要准备什么|要不要空腹|需要空腹吗|能一起吃吗|能不能一起吃|科普)/;

/**
 * 追问态下的“显式切回知识提问或直接挂号”检测。
 * 若用户在分诊追问中途直接改问科普/指标问题或发起挂号，应放行给 Supervisor 重新路由，
 * 而不是强行按分诊追问回答吞回 Triage。
 */
export function isIntentEscapeFromClarify(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return CLARIFY_ESCAPE_SCHEDULE.test(trimmed) || CLARIFY_ESCAPE_KNOWLEDGE.test(trimmed);
}

/**
 * 情绪主诉分诊的科室建议。
 *
 * <p>用户选择的处理方式：**心理科为主 + 提示排查躯体**。
 * 所以首选临床心理科/精神心理科，同时保留全科作为"先排查身体"的入口；
 * 不硬把情绪问题说成"你没病"，也不做诊断。
 */
export const EMOTION_DEPARTMENTS = [
  {
    name: '临床心理科',
    confidence: 0.82,
    reason: '情绪困扰方面的主诉，适合由心理科评估',
  },
  {
    name: '精神卫生科',
    confidence: 0.6,
    reason: '若情绪低落持续两周以上，可到精神卫生科进一步评估',
  },
  {
    name: '全科医学科',
    confidence: 0.4,
    reason: '若同时有明显躯体不适，可先由全科排查身体原因',
  },
] as const;

/**
 * 情绪主诉的共情开场：先接住情绪，再谈就医。
 *
 * <p>为什么要有这一段：分诊系统如果上来就甩科室卡片，对带着情绪来的
 * 用户是二次伤害 —— 他是在求助，不是在报症状。先给一两句朴素的
 * 认可，让他知道"这里听懂了"，后面的建议才听得进去。
 *
 * <p>边界：不做心理咨询、不说教、不灌鸡汤、不下"你这是抑郁"的判断。
 * 只表达"难受是被允许的、值得被认真对待"这一层意思。
 */
export const EMOTION_COMFORT =
  '听你这么说，这段时间心里肯定不好受。这种难受是真实的，也值得被认真对待，不用一个人硬扛。';

/** 情绪主诉的排查提示：不做诊断，只提示"该做什么" */
export const EMOTION_CAVEAT =
  '如果这些感受已经持续两周以上，或伴随持续失眠、食欲明显改变、无法缓解的胸闷心慌，建议到临床心理科或精神卫生科评估；也可以先到全科排查身体原因。如果出现伤害自己的念头，请尽快联系家人朋友陪同就医，或拨打心理援助热线（如 12356）。';
