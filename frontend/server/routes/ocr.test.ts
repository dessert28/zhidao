import { describe, expect, it, vi } from 'vitest';
import type { LabItem, ParamItem } from '../ocr/recognize.js';

vi.mock('../ocr/recognize.js', () => ({
  recognizeReportImage: vi.fn(async () => ({
    ok: true as const,
    kind: 'LAB' as const,
    title: '姓名：张三 血常规检查',
    findings: '患者：张三，联系手机 13812345678，肺纹理略粗。',
    conclusion: '身份证 110101199003071234 复查血糖，姓名：张三',
    items: [
      {
        name: '空腹血糖（姓名：张三）',
        value: '8.4 mmol/L（13812345678）',
        reference: '3.9-6.1（身份证 110101199003071234）',
      },
    ],
    params: [
      {
        name: '心率（姓名：张三）',
        value: '72 次/分 13812345678',
      },
    ],
    rawText: [
      '检查名称：姓名：张三 血常规检查',
      '检查所见：患者：张三，联系手机 13812345678，肺纹理略粗。',
      '空腹血糖（姓名：张三） 8.4 mmol/L（13812345678）（参考范围 3.9-6.1（身份证 110101199003071234））',
      '心率（姓名：张三） 72 次/分 13812345678',
      '检查结论：身份证 110101199003071234 复查血糖，姓名：张三',
    ].join('\n'),
  })),
}));

import { ocrRoutes } from './ocr.js';

interface OcrSuccessResponse {
  ok: true;
  kind: string;
  title: string | null;
  findings: string | null;
  conclusion: string | null;
  items: LabItem[];
  params: ParamItem[];
  text: string;
  maskedCount: number;
}

describe('POST /api/ocr/report 全字段出关脱敏', () => {
  it('对 title、findings、conclusion、items、params 与 text 全部遮蔽 PII', async () => {
    const res = await ocrRoutes.request('/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        base64: 'AAAA',
        mimeType: 'image/png',
        byteSize: 100,
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as OcrSuccessResponse;
    expect(body.ok).toBe(true);
    expect(body.maskedCount).toBeGreaterThanOrEqual(3);

    const serialized = JSON.stringify(body);
    for (const pii of ['张三', '13812345678', '110101199003071234']) {
      expect(serialized).not.toContain(pii);
      expect(body.text).not.toContain(pii);
      expect(body.title ?? '').not.toContain(pii);
      expect(body.findings ?? '').not.toContain(pii);
      expect(body.conclusion ?? '').not.toContain(pii);
      expect(JSON.stringify(body.items)).not.toContain(pii);
      expect(JSON.stringify(body.params)).not.toContain(pii);
    }

    expect(body.title).toContain('［姓名已遮蔽］');
    expect(body.findings).toContain('138****5678');
    expect(body.conclusion).toContain('1101**********1234');
    expect(body.items[0]?.name).toContain('［姓名已遮蔽］');
    expect(body.items[0]?.value).toContain('138****5678');
    expect(body.items[0]?.reference).toContain('1101**********1234');
    expect(body.params[0]?.name).toContain('［姓名已遮蔽］');
    expect(body.params[0]?.value).toContain('138****5678');
  });
});
