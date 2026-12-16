/* ------------------------------------------------------------------
 * 排班与号源容量
 *
 * 配置了排班的「院区 + 科室 + 日期」以后，挂号页的号源以排班为准：
 * 启用行按 30 分钟生成时段、容量按行叠加；停用（enabled=false）即停诊。
 * 没配排班的日期继续使用院区适配器默认号表。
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
  createAdminSchedule,
  deleteAdminSchedule,
  failureMessage,
  listAdminDoctors,
  listAdminHospitals,
  listAdminSchedules,
  updateAdminSchedule,
  type AdminDoctor,
  type AdminHospital,
  type AdminSchedule,
} from '../../lib/api';

interface FormState {
  id: number | null;
  doctorUserId: string;
  hospitalCode: string;
  department: string;
  workDate: string;
  startTime: string;
  endTime: string;
  capacity: string;
  enabled: boolean;
}

const EMPTY: FormState = {
  id: null,
  doctorUserId: '',
  hospitalCode: '',
  department: '',
  workDate: new Date().toLocaleDateString('sv-SE'),
  startTime: '08:30',
  endTime: '11:30',
  capacity: '3',
  enabled: true,
};

export default function AdminSchedulesPage() {
  const [schedules, setSchedules] = useState<AdminSchedule[]>([]);
  const [doctors, setDoctors] = useState<AdminDoctor[]>([]);
  const [hospitals, setHospitals] = useState<AdminHospital[]>([]);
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
      const [h, d] = await Promise.all([
        listAdminHospitals({ size: 50 }),
        listAdminDoctors(),
      ]);
      if (!alive) return;
      if (h.ok) {
        setHospitals(h.data.records);
        setForm((f) => ({ ...f, hospitalCode: f.hospitalCode || h.data.records[0]?.hospitalCode || '' }));
      }
      if (d.ok) {
        setDoctors(d.data);
        setForm((f) => ({
          ...f,
          doctorUserId: f.doctorUserId || (d.data[0] ? String(d.data[0].userId) : ''),
          hospitalCode: f.hospitalCode || d.data[0]?.hospitalCode || '',
          department: f.department || d.data[0]?.department || '',
        }));
      }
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
      const r = await listAdminSchedules();
      if (!alive) return;
      if (r.ok) setSchedules(r.data);
      else {
        setSchedules([]);
        setError(failureMessage(r.failure));
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [reloadKey]);

  function openCreate() {
    const d = doctors[0];
    setForm({
      ...EMPTY,
      doctorUserId: d ? String(d.userId) : '',
      hospitalCode: d?.hospitalCode ?? hospitals[0]?.hospitalCode ?? '',
      department: d?.department ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(s: AdminSchedule) {
    setForm({
      id: s.id,
      doctorUserId: String(s.doctorUserId),
      hospitalCode: s.hospitalCode,
      department: s.department,
      workDate: s.workDate,
      startTime: s.startTime,
      endTime: s.endTime,
      capacity: String(s.capacity),
      enabled: s.enabled,
    });
    setFormError(null);
    setFormOpen(true);
  }

  async function submit() {
    setFormError(null);
    const doctorUserId = Number(form.doctorUserId);
    const capacity = Number(form.capacity);
    if (!Number.isFinite(doctorUserId) || doctorUserId <= 0) {
      setFormError('请选择医生');
      return;
    }
    if (!form.hospitalCode || !form.department.trim() || !form.workDate) {
      setFormError('院区、科室、日期必填');
      return;
    }
    if (!Number.isFinite(capacity) || capacity < 1 || capacity > 100) {
      setFormError('容量需在 1-100 之间');
      return;
    }
    setSaving(true);
    const payload = {
      doctorUserId,
      hospitalCode: form.hospitalCode,
      department: form.department.trim(),
      workDate: form.workDate,
      startTime: form.startTime,
      endTime: form.endTime,
      capacity,
      enabled: form.enabled,
    };
    const r = form.id == null
      ? await createAdminSchedule(payload)
      : await updateAdminSchedule(form.id, payload);
    setSaving(false);
    if (!r.ok) {
      setFormError(failureMessage(r.failure));
      return;
    }
    setFormOpen(false);
    setReloadKey((k) => k + 1);
  }

  async function toggle(s: AdminSchedule) {
    const r = await updateAdminSchedule(s.id, {
      doctorUserId: s.doctorUserId,
      hospitalCode: s.hospitalCode,
      department: s.department,
      workDate: s.workDate,
      startTime: s.startTime,
      endTime: s.endTime,
      capacity: s.capacity,
      enabled: !s.enabled,
    });
    if (!r.ok) setError(failureMessage(r.failure));
    setReloadKey((k) => k + 1);
  }

  async function remove(s: AdminSchedule) {
    if (!window.confirm(`确定删除 ${s.doctorName ?? s.doctorUserId} ${s.workDate} 的排班吗？`)) return;
    const r = await deleteAdminSchedule(s.id);
    if (!r.ok) setError(failureMessage(r.failure));
    setReloadKey((k) => k + 1);
  }

  return (
    <AdminShell
      title="排班与号源"
      subtitle="配置后覆盖该院区该科室该日期的默认号表；停用即停诊，多行同时段容量叠加"
      action={
        <Button variant={formOpen ? 'secondary' : 'primary'} onClick={() => (formOpen ? setFormOpen(false) : openCreate())}>
          {formOpen ? '收起表单' : '新建排班'}
        </Button>
      }
    >
      {error ? (
        <Callout tone="critical" dense title="操作未完成" className="mb-2">
          {error}
        </Callout>
      ) : null}

      {formOpen ? (
        <Card className="mb-3">
          <SectionTitle>{form.id == null ? '新建排班' : `编辑排班 #${form.id}`}</SectionTitle>
          <div className="grid gap-2.5 md:grid-cols-4">
            <AdminField label="医生">
              <select
                className={adminFieldClass}
                value={form.doctorUserId}
                onChange={(e) => {
                  const d = doctors.find((x) => String(x.userId) === e.target.value);
                  setForm({
                    ...form,
                    doctorUserId: e.target.value,
                    hospitalCode: d?.hospitalCode ?? form.hospitalCode,
                    department: d?.department ?? form.department,
                  });
                }}
              >
                {doctors.map((d) => (
                  <option key={d.userId} value={String(d.userId)}>
                    {d.displayName || d.username || `医生 #${d.userId}`}（{d.hospitalCode}·{d.department}）
                  </option>
                ))}
              </select>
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
            <AdminField label="日期">
              <input
                type="date"
                className={adminFieldClass}
                value={form.workDate}
                min={new Date().toLocaleDateString('sv-SE')}
                onChange={(e) => setForm({ ...form, workDate: e.target.value })}
              />
            </AdminField>
            <AdminField label="开始时间" hint="HH:mm">
              <input
                className={adminFieldClass}
                value={form.startTime}
                onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                placeholder="08:30"
              />
            </AdminField>
            <AdminField label="结束时间" hint="HH:mm，不含端点">
              <input
                className={adminFieldClass}
                value={form.endTime}
                onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                placeholder="11:30"
              />
            </AdminField>
            <AdminField label="每时段容量" hint="每 30 分钟">
              <input
                className={adminFieldClass}
                value={form.capacity}
                onChange={(e) => setForm({ ...form, capacity: e.target.value })}
                inputMode="numeric"
              />
            </AdminField>
            <AdminField label="状态">
              <label className="flex h-9 items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={form.enabled}
                  onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                  className="h-4 w-4 accent-brand-600"
                />
                启用（不勾选=停诊）
              </label>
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

      <Card pad="none" className="overflow-hidden">
        {loading ? (
          <div className="py-12 text-center text-xs text-gray-400">载入中…</div>
        ) : schedules.length === 0 ? (
          <div className="py-12 text-center text-xs text-gray-400">还没有排班</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-gray-200 bg-gray-50 text-gray-500">
                  <th className="px-3 py-2 font-medium">医生</th>
                  <th className="px-3 py-2 font-medium">院区 / 科室</th>
                  <th className="px-3 py-2 font-medium">日期</th>
                  <th className="px-3 py-2 font-medium">时间</th>
                  <th className="px-3 py-2 font-medium">容量</th>
                  <th className="px-3 py-2 font-medium">状态</th>
                  <th className="px-3 py-2 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {schedules.map((s) => (
                  <tr key={s.id} className="border-b border-gray-100 last:border-0">
                    <td className="px-3 py-2 text-gray-800">
                      {s.doctorName || `医生 #${s.doctorUserId}`}
                    </td>
                    <td className="px-3 py-2 text-gray-600">
                      {s.hospitalCode} · {s.department}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-gray-700">{s.workDate}</td>
                    <td className="px-3 py-2 tabular-nums text-gray-600">
                      {s.startTime}–{s.endTime}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-gray-600">{s.capacity}</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() => void toggle(s)}
                        className={
                          'rounded-full px-2 py-0.5 ' +
                          (s.enabled ? 'bg-done-soft text-done' : 'bg-gray-100 text-gray-500')
                        }
                      >
                        {s.enabled ? '出诊' : '停诊'}
                      </button>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <div className="flex justify-end gap-1.5">
                        <Button size="sm" variant="secondary" onClick={() => openEdit(s)}>
                          编辑
                        </Button>
                        <Button size="sm" variant="danger" onClick={() => void remove(s)}>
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
