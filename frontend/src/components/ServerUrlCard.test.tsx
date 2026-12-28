import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ServerUrlCard from './ServerUrlCard';
import { SERVER_URL_KEY, setServerUrl } from '../lib/server-url';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ServerUrlCard', () => {
  it('非法地址不发请求并显示错误', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(<ServerUrlCard />);

    fireEvent.change(screen.getByLabelText<HTMLInputElement>('服务器地址'), {
      target: { value: 'ftp://example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存并测试' }));

    expect(screen.getByText('请输入以 http:// 或 https:// 开头的合法地址')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('合法地址保存后探测健康检查并提示连接成功', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<ServerUrlCard />);

    fireEvent.change(screen.getByLabelText<HTMLInputElement>('服务器地址'), {
      target: { value: 'https://zhidao.example.com/' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存并测试' }));

    expect(await screen.findByText('连接成功，BFF 可用')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('https://zhidao.example.com/api/health', {
      cache: 'no-store',
    });
    expect(localStorage.getItem(SERVER_URL_KEY)).toBe('https://zhidao.example.com');
  });

  it('HTTP 失败时显示状态码', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      json: async () => ({ ok: false }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<ServerUrlCard />);

    fireEvent.change(screen.getByLabelText<HTMLInputElement>('服务器地址'), {
      target: { value: 'https://zhidao.example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存并测试' }));

    expect(await screen.findByText('连接失败（HTTP 503）')).toBeTruthy();
  });

  it('网络异常时提示检查地址与网络', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);
    render(<ServerUrlCard />);

    fireEvent.change(screen.getByLabelText<HTMLInputElement>('服务器地址'), {
      target: { value: 'https://zhidao.example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存并测试' }));

    expect(await screen.findByText('无法连接服务器，请检查地址与网络')).toBeTruthy();
  });

  it('清除配置删除 localStorage key 并重置输入与生效地址', () => {
    setServerUrl('https://zhidao.example.com');
    render(<ServerUrlCard />);

    expect(screen.getByText('当前生效：https://zhidao.example.com')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('服务器地址').value).toBe(
      'https://zhidao.example.com',
    );

    fireEvent.click(screen.getByRole('button', { name: '清除配置' }));

    expect(localStorage.getItem(SERVER_URL_KEY)).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('服务器地址').value).toBe('');
    expect(screen.getByText('当前生效：当前站点（同源）')).toBeTruthy();
  });
});
