import { describe, it, expect } from 'vitest';
import {
  detectEmotion,
  isIntentEscapeFromClarify,
  isTopicSwitch,
  isOffTopicChitchat,
  EMOTION_COMFORT,
  EMOTION_CAVEAT,
  EMOTION_DEPARTMENTS,
} from './topic.js';

describe('detectEmotion', () => {
  it('命中失恋类主诉', () => {
    expect(detectEmotion('我失恋了，不舒服').hit).toBe(true);
    expect(detectEmotion('和男朋友分手了，心里很难受').hit).toBe(true);
  });

  it('命中焦虑/压力类主诉', () => {
    expect(detectEmotion('最近工作压力很大，睡不着').hit).toBe(true);
    expect(detectEmotion('我好像有点抑郁').hit).toBe(true);
  });

  it('不误判普通躯体症状', () => {
    expect(detectEmotion('我肚子胀痛三天了').hit).toBe(false);
    expect(detectEmotion('胸口闷，有点疼').hit).toBe(false);
    // 单独的"不舒服"不该判成情绪
    expect(detectEmotion('不舒服').hit).toBe(false);
  });
});

describe('isTopicSwitch', () => {
  const oldSlots = { 部位: '肚子', 时长: '三天', 性质: '胀痛' };

  it('情绪主诉 → 换话题', () => {
    expect(isTopicSwitch('我失恋了，不舒服', oldSlots)).toBe(true);
  });

  it('全新躯体症状（旧槽位没有）→ 换话题', () => {
    expect(isTopicSwitch('我头晕得厉害', oldSlots)).toBe(true);
  });

  it('短回答/补充描述 → 延续追问', () => {
    expect(isTopicSwitch('嗯', oldSlots)).toBe(false);
    expect(isTopicSwitch('三天了', oldSlots)).toBe(false);
    expect(isTopicSwitch('就是肚子这里', oldSlots)).toBe(false);
  });

  it('旧槽位里已有的症状词不算新话题', () => {
    // 肚子在旧槽位里
    expect(isTopicSwitch('肚子还是胀', oldSlots)).toBe(false);
  });

  it('重复同一主诉（被拆成部位+性质或同义归一化）不算新话题', () => {
    expect(isTopicSwitch('头疼', { 部位: '头', 性质: '疼' })).toBe(false);
    expect(isTopicSwitch('头疼', { 部位: '头部', 性质: '疼痛' })).toBe(false);
    expect(isTopicSwitch('头晕', { 部位: '头部', 性质: '头晕' })).toBe(false);
    expect(isTopicSwitch('腰疼', { 部位: '腰', 性质: '疼' })).toBe(false);
  });
});

describe('isOffTopicChitchat', () => {
  it('命中追问中途的无关闲聊', () => {
    expect(isOffTopicChitchat('今天天气不错')).toBe(true);
    expect(isOffTopicChitchat('你好，在吗')).toBe(true);
    expect(isOffTopicChitchat('谢谢')).toBe(true);
  });

  it('只要含症状、部位或有效病程就绝不拦截', () => {
    expect(isOffTopicChitchat('今天刚出现')).toBe(false);
    expect(isOffTopicChitchat('三天了')).toBe(false);
    expect(isOffTopicChitchat('头疼')).toBe(false);
    expect(isOffTopicChitchat('天气冷了膝盖疼')).toBe(false);
  });
});

describe('isIntentEscapeFromClarify', () => {
  it('识别追问中途切去问知识或直接挂号', () => {
    expect(isIntentEscapeFromClarify('空腹血糖正常值是多少？')).toBe(true);
    expect(isIntentEscapeFromClarify('做胃镜要注意什么')).toBe(true);
    expect(isIntentEscapeFromClarify('帮我挂内分泌科的号')).toBe(true);
    expect(isIntentEscapeFromClarify('我想预约消化内科')).toBe(true);
  });

  it('正常追问短回答不误触发逃逸', () => {
    for (const reply of ['三天了', '额头疼', '隐隐作痛', '饭后加重', '没有其他不适', '就是肚子这里']) {
      expect(isIntentEscapeFromClarify(reply), `误判：${reply}`).toBe(false);
    }
  });
});

describe('情绪话术', () => {
  it('共情开场存在且不做诊断', () => {
    expect(EMOTION_COMFORT.length).toBeGreaterThan(10);
    expect(EMOTION_COMFORT).not.toMatch(/抑郁|焦虑症|确诊/);
  });

  it('提示包含心理科与危机热线，但明确不是诊断', () => {
    expect(EMOTION_CAVEAT).toMatch(/心理|精神/);
    expect(EMOTION_CAVEAT).toMatch(/12356/);
  });

  it('科室建议以心理科为首', () => {
    expect(EMOTION_DEPARTMENTS[0]!.name).toBe('临床心理科');
  });
});
