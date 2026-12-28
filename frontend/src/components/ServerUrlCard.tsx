/* ------------------------------------------------------------------
 * 服务器地址配置卡
 *
 * 安卓版通过远端 BFF 访问智诊通；Web 同源部署可留空。
 * 保存后立即探测 /api/health，让用户当场知道地址是否可达。
 * ------------------------------------------------------------------ */

import { useState } from 'react';
import { apiUrl, getServerUrl, normalizeServerUrl, setServerUrl } from '../lib/server-url';
import { Button } from './ui/Button';
import { Card } from './ui/Card';

interface Status {
  tone: 'ok' | 'error';
  message: string;
}

const SAME_ORIGIN_LABEL = '当前站点（同源）';

export default function ServerUrlCard() {
  const [draft, setDraft] = useState(() => getServerUrl());
  const [effective, setEffective] = useState(() => getServerUrl() || SAME_ORIGIN_LABEL);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);

  async function handleSave() {
    if (testing) return;
    if (normalizeServerUrl(draft) === null) {
      setStatus({ tone: 'error', message: '请输入以 http:// 或 https:// 开头的合法地址' });
      return;
    }

    setServerUrl(draft);
    setEffective(getServerUrl() || SAME_ORIGIN_LABEL);
    setTesting(true);
    setStatus(null);
    try {
      const res = await fetch(apiUrl('/api/health'), { cache: 'no-store' });
      if (!res.ok) {
        setStatus({ tone: 'error', message: `连接失败（HTTP ${res.status}）` });
        return;
      }
      const body: unknown = await res.json();
      const ok =
        typeof body === 'object' && body !== null && 'ok' in body && body.ok === true;
      if (ok) {
        setStatus({ tone: 'ok', message: '连接成功，BFF 可用' });
      } else {
        setStatus({ tone: 'error', message: `连接失败（HTTP ${res.status}）` });
      }
    } catch {
      setStatus({ tone: 'error', message: '无法连接服务器，请检查地址与网络' });
    } finally {
      setTesting(false);
    }
  }

  function handleClear() {
    if (testing) return;
    setServerUrl('');
    setDraft(getServerUrl());
    setEffective(getServerUrl() || SAME_ORIGIN_LABEL);
    setStatus(null);
  }

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-base font-semibold tracking-tight text-gray-900">服务器地址</h2>
        <p className="mt-1 text-xs leading-relaxed text-gray-500">
          安卓版通过 BFF 访问智诊通；填写部署好的 BFF 根地址（如 https://zhidao.example.com）。Web
          同源版可留空。
        </p>
      </div>

      <input
        type="url"
        inputMode="url"
        aria-label="服务器地址"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder="https://zhidao.example.com"
        disabled={testing}
        className="block h-10 w-full rounded-lg border border-gray-200 px-3 font-mono text-sm text-gray-800 disabled:opacity-60"
      />

      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void handleSave()} disabled={testing}>
          保存并测试
        </Button>
        <Button variant="secondary" onClick={handleClear} disabled={testing}>
          清除配置
        </Button>
      </div>

      <p className="text-xs text-gray-500">当前生效：{effective}</p>

      <div role="status" aria-live="polite" className="min-h-5 text-xs">
        {status ? (
          <span
            className={
              status.tone === 'ok'
                ? 'rounded-lg border border-green-200 bg-green-50 px-2 py-1 text-green-800'
                : 'rounded-lg border border-red-200 bg-red-50 px-2 py-1 text-red-700'
            }
          >
            {status.message}
          </span>
        ) : null}
      </div>
    </Card>
  );
}
