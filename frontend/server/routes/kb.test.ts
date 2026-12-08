import { describe, expect, it } from 'vitest';
import { createApp } from '../index.js';
import type { KbDoc } from '../rag/kb.js';

interface KbResponse {
  total: number;
  count: number;
  departments: string[];
  docs: KbDoc[];
}

describe('GET /api/kb', () => {
  const app = createApp();

  it('returns all 45 built-in evidence docs and non-empty sorted departments', async () => {
    const res = await app.request('/api/kb');
    expect(res.status).toBe(200);
    const body = (await res.json()) as KbResponse;
    expect(body.total).toBe(45);
    expect(body.count).toBe(45);
    expect(body.docs).toHaveLength(45);
    expect(body.departments.length).toBeGreaterThan(0);
    expect(body.departments).toContain('内分泌科');
  });

  it('ranks kb-001 first when querying 血糖', async () => {
    const res = await app.request('/api/kb?q=' + encodeURIComponent('血糖'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as KbResponse;
    expect(body.total).toBe(45);
    expect(body.count).toBeGreaterThan(0);
    expect(body.docs[0]?.docId).toBe('kb-001');
  });

  it('finds kb-002 when querying by docId kb-002', async () => {
    const res = await app.request('/api/kb?q=kb-002');
    expect(res.status).toBe(200);
    const body = (await res.json()) as KbResponse;
    expect(body.count).toBeGreaterThan(0);
    expect(body.docs[0]?.docId).toBe('kb-002');
  });

  it('filters accurately by department=内分泌科', async () => {
    const res = await app.request('/api/kb?department=' + encodeURIComponent('内分泌科'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as KbResponse;
    expect(body.total).toBe(45);
    expect(body.count).toBe(body.docs.length);
    expect(body.count).toBeGreaterThan(0);
    expect(body.count).toBeLessThan(45);
    expect(body.docs.every((d) => d.departments.includes('内分泌科'))).toBe(true);
    expect(body.docs.some((d) => d.docId === 'kb-001')).toBe(true);
  });

  it('supports combined q and department filtering', async () => {
    const res = await app.request(
      `/api/kb?q=${encodeURIComponent('血糖')}&department=${encodeURIComponent('内分泌科')}`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as KbResponse;
    expect(body.count).toBeGreaterThan(0);
    expect(body.docs[0]?.docId).toBe('kb-001');
    expect(body.docs.every((d) => d.departments.includes('内分泌科'))).toBe(true);
  });
});
