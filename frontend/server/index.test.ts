import { describe, expect, it } from 'vitest';
import { createApp } from './index.js';

describe('BFF CORS', () => {
  it('允许 Capacitor 的 https://localhost 预检', async () => {
    const app = createApp();
    const res = await app.request('/api/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://localhost',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });

    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://localhost');
    const allowHeaders = (res.headers.get('access-control-allow-headers') ?? '').toLowerCase();
    expect(allowHeaders).toContain('authorization');
  });

  it('未知来源不返回 Access-Control-Allow-Origin', async () => {
    const app = createApp();
    const res = await app.request('/api/health', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://evil.example',
        'Access-Control-Request-Method': 'GET',
      },
    });

    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('允许通过 allowOrigin 追加来源（逗号分隔）', async () => {
    const app = createApp({ allowOrigin: 'https://zhidao.example.com,vite.example' });

    for (const origin of ['https://zhidao.example.com', 'vite.example']) {
      const res = await app.request('/api/health', {
        method: 'OPTIONS',
        headers: {
          Origin: origin,
          'Access-Control-Request-Method': 'GET',
        },
      });
      expect(res.headers.get('access-control-allow-origin')).toBe(origin);
    }
  });
});
