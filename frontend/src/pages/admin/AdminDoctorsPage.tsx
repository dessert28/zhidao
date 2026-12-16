/* ------------------------------------------------------------------
 * 医生档案 —— DOCTOR 账号与院区/科室/职称的绑定
 *
 * 预约会自动按「院区 + 科室」匹配这里的档案，医生工作台也只展示
 * 归属到该医生的预约。账号本身在「用户管理」里创建。
 * ------------------------------------------------------------------ */

import { useEffect, useState } from 'react';
import {
  AdminField,
  AdminShell,
  adminFieldClass,
} from '../../components/admin/AdminShell';
import { Button } from '../../components/ui/Button';
import { Callout } from '../../components/ui/Callout';
import { Card } from '../../components/ui/Card';
import { SectionTitle } from '../../components/ui/SectionTitle';
import {
  createAdminDoctor,
  deleteAdminDoctor,
  failureMessage,
  listAdminDoctors,
  listAdminHospitals,
  updateAdminDoctor,
  type AdminDoctor,
  type AdminHospital,
} from '../../lib/api';

interface FormState {
  id: number | null;
  userId: string;
  hospitalCode: string;
  department: string;
  title: string;
}

const EMPTY: FormState = { id: null, userId: '', hospitalCode: '', department: '', title: '' };

export default function AdminDoctorsPage() {
  const [doctors, setDoctors] = useState<AdminDoctor[]>([]);
  const [hospitals, setHospitals] = useState<AdminHospital[]>([]);
  const [keyword, setKeyword] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const r = await listAdminHospitals({ size: 50 });
      if (!alive || !r.ok) return;
      setHospitals(r.data.records);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    void (async () => {
      const r = await listAdminDoctors(query || undefined);
      if (!alive) return;
      if (r.ok) setDoctors(r.data);
      else {
        setDoctors([]);
        setError(failureMessage(r.failure));
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [query, reloadKey]);

  function openCreate() {
    setForm({ ...EMPTY, hospitalCode: hospitals[0]?.hospitalCode ?? '' });
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(d: AdminDoctor) {
    setForm({
      id: d.id,
      userId: String(d.userId),
      hospitalCode: d.hospitalCode,
      department: d.department,
      title: d.title ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function submit() {
    setFormError(null);
    const userId = Number(form.userId);
    if (!Number.isFinite(userId) || userId <= 0) {
      setFormError('医生用户 ID 必须是正整数');
      return;
    }
    if (!form.hospitalCode || !form.department.trim()) {
      setFormError('院区和科室必填');
      return;
    }
    setSaving(true);
    const payload = {
      userId,
      hospitalCode: form.hospitalCode,
      department: form.department.trim(),
      title: form.title.trim() || undefined,
    };
    const r = form.id == null
      ? await createAdminDoctor(payload)
      : await updateAdminDoctor(form.id, payload);
    setSaving(false);
    if (!r.ok) {
      setFormError(failureMessage(r.failure));
      return;
    }
    setFormOpen(false);
    setForm(EMPTY);
    setReloadKey((k) => k + 1);
  }

  async function remove(d: AdminDoctor) {
    const yes = window.confirm(`确定删除 ${d.username ?? `用户 #${d.userId}`} 的医生档案吗？`);
    if (!yes) return;
    const r = await deleteAdminDoctor(d.id);
    if (!r.ok) setError(failureMessage(r.failure));
    setReloadKey((k) => k + 1);
  }

  return (
    <AdminShell
      title="医生档案"
      subtitle="把 DOCTOR 账号绑定到院区、科室与职称；预约按院区+科室自动归属医生"
      action={
        <Button variant={formOpen ? 'secondary' : 'primary'} onClick={() => (formOpen ? setFormOpen(false) : openCreate())}>
          {formOpen ? '收起表单' : '新建档案'}
        </Button>
      }
    >
      {formOpen ? (
        <Card className="mb-3">
          <SectionTitle>{form.id == null ? '新建医生档案' : `编辑档案 #${form.id}`}</SectionTitle>
          <div className="grid gap-2.5 md:grid-cols-4">
            <AdminField label="医生用户 ID" hint="先在用户管理创建 DOCTOR 角色账号">
              <input
                className={adminFieldClass}
                value={form.userId}
                onChange={(e) => setForm({ ...form, userId: e.target.value })}
                placeholder="例如 3"
                inputMode="numeric"
              />
            </AdminField>
            <AdminField label="院区">
              <select
                className={adminFieldClass}
                value={form.hospitalCode}
                onChange={(e) => setForm({ ...form, hospitalCode: e.target.value })}
              >
                {hospitals.map((h) => (
                  <option key={h.hospitalCode} value={h.hospitalCode}>
                    {h.name}
                  </option>
                ))}
              </select>
            </AdminField>
            <AdminField label="科室">
              <input
                className={adminFieldClass}
                value={form.department}
                onChange={(e) => setForm({ ...form, department: e.target.value })}
                placeholder="例如 内分泌科"
              />
            </AdminField>
            <AdminField label="职称" hint="选填">
              <input
                className={adminFieldClass}
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="例如 副主任医师"
              />
            </AdminField>
          </div>
          {formError ? (
            <Callout tone="critical" dense className="mt-2.5">
              {formError}
            </Callout>
          ) : null}
          <div className="mt-3 flex gap-2">
            <Button onClick={() => void submit()} disabled={saving}>
              {saving ? '保存中…' : '保存'}
            </Button>
            <Button variant="ghost" onClick={() => setFormOpen(false)} disabled={saving}>
              取消
            </Button>
          </div>
        </Card>
      ) : null}

      <Card pad="sm">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(keyword.trim());
          }}
        >
          <input
            className={adminFieldClass + ' max-w-xs'}
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜姓名/用户名/院区/科室"
          />
          <Button type="submit" variant="secondary">
            搜索
          </Button>
        </form>
      </Card>

      {error ? (
        <Callout tone="critical" dense title="操作未完成" className="mt-2">
          {error}
        </Callout>
      ) : null}

      <Card pad="none" className="mt-2 overflow-hidden">
        {loading ? (
          <div className="py-12 text-center text-xs text-gray-400">载入中…</div>
        ) : doctors.length === 0 ? (
          <div className="py-12 text-center text-xs text-gray-400">还没有医生档案</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50 text-xs text-gray-500">
                  <th className="px-3 py-2 font-medium">医生</th>
                  <th className="px-3 py-2 font-medium">院区</th>
                  <th className="px-3 py-2 font-medium">科室</th>
                  <th className="px-3 py-2 font-medium">职称</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {doctors.map((d) => (
                  <tr key={d.id} className="border-b border-gray-100 last:border-0">
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-900">
                        {d.displayName || d.username || `用户 #${d.userId}`}
                      </div>
                      <div className="text-2xs text-gray-400">
                        {d.username ?? `#${d.userId}`} · ID {d.id}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-600">{d.hospitalCode}</td>
                    <td className="px-3 py-2 text-xs text-gray-600">{d.department}</td>
                    <td className="px-3 py-2 text-xs text-gray-600">{d.title || '—'}</td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => openEdit(d)}>
                          编辑
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => void remove(d)}>
                          删除
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </AdminShell>
  );
}
