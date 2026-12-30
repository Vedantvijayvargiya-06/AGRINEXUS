import React, { useState, useEffect } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../utils/api';
import {
  Settings,
  Users,
  CheckCircle2,
  Save,
  Cpu,
  AlertCircle,
  UserPlus,
  Activity,
  Database,
  ShieldCheck,
  KeyRound,
  History
} from 'lucide-react';

function formatUptime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${rem}s`;
  return `${rem}s`;
}

function formatAuditTime(iso) {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export default function AdminConsoleView({ onOpenDiagnostics }) {
  const { t } = useLanguage();
  const { currentUser } = useAuth();
  const isSystemAdmin = currentUser?.role === 'admin';

  const [health, setHealth] = useState(null);
  const [cropConstants, setCropConstants] = useState([]);
  const [users, setUsers] = useState([]);
  const [dbOverview, setDbOverview] = useState(null);
  const [dbTab, setDbTab] = useState('tables'); // 'tables' | 'logins'
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [selectedCrop, setSelectedCrop] = useState(null);
  const [saveMsg, setSaveMsg] = useState('');
  const [actionError, setActionError] = useState('');

  // Admin staff provisioning form
  const [newStaffName, setNewStaffName] = useState('');
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [newStaffPhone, setNewStaffPhone] = useState('');
  const [newStaffRole, setNewStaffRole] = useState('fpo_admin');
  const [newStaffPassword, setNewStaffPassword] = useState('');
  const [creatingStaff, setCreatingStaff] = useState(false);

  const loadAdminData = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [hRes, cRes, uRes, dbRes] = await Promise.all([
        apiFetch('/api/admin/system-health'),
        apiFetch('/api/admin/crop-constants'),
        apiFetch('/api/auth/users'),
        apiFetch('/api/admin/database-overview')
      ]);

      if (!hRes.ok || !cRes.ok || !uRes.ok) {
        throw new Error('Failed to load administrator telemetry or user registry.');
      }

      const [h, c, u] = await Promise.all([hRes.json(), cRes.json(), uRes.json()]);
      const dbJson = dbRes.ok ? await dbRes.json().catch(() => null) : null;
      setHealth(h);
      setCropConstants(c);
      setUsers(u);
      setDbOverview(dbJson);
      if (c.length > 0) {
        setSelectedCrop((prev) => c.find((item) => item.crop === prev?.crop) || c[0]);
      }
    } catch (err) {
      setLoadError(err.message || 'Unable to load system console data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAdminData();
  }, []);

  const handleNumericField = (field, raw) => {
    const val = raw === '' ? '' : parseFloat(raw);
    setSelectedCrop((prev) => ({ ...prev, [field]: Number.isNaN(val) ? '' : val }));
  };

  const handleUpdateConstants = async (e) => {
    e.preventDefault();
    if (!selectedCrop || !isSystemAdmin) return;
    setActionError('');
    setSaveMsg('');

    const shelfLife = Number(selectedCrop.base_shelf_life_hours);
    const q10 = Number(selectedCrop.q10_factor);
    const procRate = Number(selectedCrop.processing_rate_per_kg);
    const coldRate = Number(selectedCrop.cold_storage_rate_per_day_kg);

    if (!Number.isFinite(shelfLife) || shelfLife < 1 || shelfLife > 10000) {
      setActionError('Base shelf-life hours must be between 1 and 10,000.');
      return;
    }
    if (!Number.isFinite(q10) || q10 < 1.0 || q10 > 5.0) {
      setActionError('Q10 factor must be between 1.0 and 5.0.');
      return;
    }
    if (!Number.isFinite(procRate) || procRate < 0 || !Number.isFinite(coldRate) || coldRate < 0) {
      setActionError('Processing yield and cold storage rate must be non-negative.');
      return;
    }

    const payload = {
      ...selectedCrop,
      base_shelf_life_hours: shelfLife,
      q10_factor: q10,
      processing_rate_per_kg: procRate,
      cold_storage_rate_per_day_kg: coldRate
    };

    try {
      const res = await apiFetch('/api/admin/crop-constants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Failed to save crop constants (${res.status})`);
      }
      setSaveMsg(`Constants for ${selectedCrop.crop} updated successfully.`);
      setTimeout(() => setSaveMsg(''), 2500);
      loadAdminData();
    } catch (err) {
      setActionError(err.message || 'Failed to update crop constants.');
    }
  };

  const handleApproveUser = async (userId, currentStatus) => {
    if (!isSystemAdmin) return;
    setActionError('');
    try {
      const res = await apiFetch('/api/admin/approve-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, is_approved: !currentStatus })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Approval toggle failed (${res.status})`);
      }
      loadAdminData();
    } catch (err) {
      setActionError(err.message || 'Unable to update user approval status.');
    }
  };

  const handleCreateStaff = async (e) => {
    e.preventDefault();
    if (!isSystemAdmin || creatingStaff) return;
    setActionError('');
    setSaveMsg('');

    const cleanName = newStaffName.trim();
    const cleanEmail = newStaffEmail.trim().toLowerCase();
    const cleanPhone = newStaffPhone.trim();

    if (cleanName.length < 2 || cleanName.length > 120) {
      setActionError('Staff name must be between 2 and 120 characters.');
      return;
    }
    if (!cleanEmail && !cleanPhone) {
      setActionError('Provide either a valid email address or a 10-digit phone number.');
      return;
    }
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setActionError('Please enter a valid staff email address.');
      return;
    }
    if (cleanPhone && !/^\d{10}$/.test(cleanPhone)) {
      setActionError('Staff phone number must be exactly 10 digits.');
      return;
    }
    if (
      newStaffPassword.length < 8 ||
      !/[A-Za-z]/.test(newStaffPassword) ||
      !/\d/.test(newStaffPassword)
    ) {
      setActionError('Staff password must be at least 8 characters and include a letter and number.');
      return;
    }

    setCreatingStaff(true);

    try {
      const res = await apiFetch('/api/auth/admin/create-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          email: cleanEmail || null,
          phone: cleanPhone || null,
          role: newStaffRole,
          password: newStaffPassword
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || `Failed to provision account (${res.status})`);
      }

      setSaveMsg(data.message || 'Staff account provisioned successfully.');
      setNewStaffName('');
      setNewStaffEmail('');
      setNewStaffPhone('');
      setNewStaffPassword('');
      await loadAdminData();
    } catch (err) {
      setActionError(err.message || 'Unable to create privileged account.');
    } finally {
      setCreatingStaff(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white p-4 sm:p-6 rounded-2xl shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center space-x-2">
              <span className="p-2 bg-indigo-500/20 text-indigo-400 rounded-lg shrink-0">
                <Settings className="w-5 h-5" />
              </span>
              <h2 className="text-lg sm:text-xl font-black tracking-tight">{t('nav_admin')}</h2>
            </div>
            <p className="text-xs text-slate-300">
              System health telemetry, crop degradation heuristics configuration, and user governance
            </p>
          </div>
          {isSystemAdmin && onOpenDiagnostics && (
            <button
              type="button"
              onClick={onOpenDiagnostics}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-sm shrink-0 self-start sm:self-auto"
            >
              <Activity className="w-4 h-4 shrink-0" />
              <span>Open System Diagnostics</span>
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="p-4 bg-red-50 border border-red-200 text-red-900 rounded-2xl flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center space-x-2 font-semibold">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={loadAdminData}
            className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {actionError && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-800 rounded-xl text-xs font-semibold flex items-center space-x-2">
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {saveMsg && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-semibold flex items-center space-x-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{saveMsg}</span>
        </div>
      )}

      {loading && !health ? (
        <div className="bg-white p-10 rounded-2xl border border-slate-200 text-center text-slate-400 text-xs">
          Loading system telemetry and governance data...
        </div>
      ) : (
        <>
          {/* System Health Telemetry */}
          {health && (
            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4">
              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm min-w-0">
                <span className="text-slate-500 text-[10px] uppercase font-bold block truncate">
                  Server Uptime
                </span>
                <p className="text-xl sm:text-2xl font-black text-emerald-600 mt-1 break-words tabular-nums">
                  {formatUptime(health.uptime_seconds)}
                </p>
                <span className="text-[10px] text-slate-400 break-words">{health.database || 'SQLite'}</span>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm min-w-0">
                <span className="text-slate-500 text-[10px] uppercase font-bold block truncate">
                  DB Query Latency
                </span>
                <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1 break-words tabular-nums">
                  {health.db_latency_ms ?? 0}{' '}
                  <span className="text-xs text-slate-400 font-normal">ms</span>
                </p>
                <span className="text-[10px] text-emerald-600 font-semibold">
                  Integrity: {health.database_integrity || 'ok'}
                </span>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm min-w-0">
                <span className="text-slate-500 text-[10px] uppercase font-bold block truncate">
                  Active Batches
                </span>
                <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1 break-words">
                  {health.total_active_batches}
                </p>
                <span className="text-[10px] text-slate-400">Digital Twins running</span>
              </div>

              <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm min-w-0">
                <span className="text-slate-500 text-[10px] uppercase font-bold block truncate">
                  Registered Users
                </span>
                <p className="text-xl sm:text-2xl font-black text-slate-900 mt-1 break-words">
                  {health.total_registered_users}
                </p>
                <span className="text-[10px] text-slate-400">Across FPO networks</span>
              </div>
            </div>
          )}

          {/* 2-Column Config Area */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Crop Degradation Constants Tuner */}
            <div className="lg:col-span-7 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4 text-xs sm:text-sm min-w-0">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <h3 className="font-bold text-slate-900 flex items-center space-x-2">
                  <Cpu className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Crop Kinetic Constants & Baseline Physics (FR-12.2)</span>
                </h3>
              </div>

              <div className="flex flex-wrap sm:flex-nowrap gap-1.5 sm:space-x-1 sm:gap-0 overflow-x-auto pb-1">
                {cropConstants.map((c) => (
                  <button
                    type="button"
                    key={c.crop}
                    onClick={() => setSelectedCrop(c)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      selectedCrop?.crop === c.crop
                        ? 'bg-emerald-600 text-white shadow-sm'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    {c.crop}
                  </button>
                ))}
              </div>

              {selectedCrop && (
                <form onSubmit={handleUpdateConstants} className="space-y-3 pt-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Base Safe Shelf-Life (Hours at 20°C)
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="10000"
                        required
                        disabled={!isSystemAdmin}
                        value={selectedCrop.base_shelf_life_hours}
                        onChange={(e) => handleNumericField('base_shelf_life_hours', e.target.value)}
                        className="w-full px-3 py-2 sm:py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 disabled:bg-slate-50"
                      />
                      <span className="text-[10px] text-slate-400">
                        {Math.round((Number(selectedCrop.base_shelf_life_hours) || 0) / 24)} days
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Q10 Kinetic Temperature Factor
                      </label>
                      <input
                        type="number"
                        step="0.1"
                        min="1"
                        max="5"
                        required
                        disabled={!isSystemAdmin}
                        value={selectedCrop.q10_factor}
                        onChange={(e) => handleNumericField('q10_factor', e.target.value)}
                        className="w-full px-3 py-2 sm:py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 disabled:bg-slate-50"
                      />
                      <span className="text-[10px] text-slate-400">Decay multiplier per 10°C</span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Processing Yield Value (₹/kg)
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        required
                        disabled={!isSystemAdmin}
                        value={selectedCrop.processing_rate_per_kg}
                        onChange={(e) => handleNumericField('processing_rate_per_kg', e.target.value)}
                        className="w-full px-3 py-2 sm:py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 disabled:bg-slate-50"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Cold Storage Rate (₹/day/kg)
                      </label>
                      <input
                        type="number"
                        step="0.05"
                        min="0"
                        required
                        disabled={!isSystemAdmin}
                        value={selectedCrop.cold_storage_rate_per_day_kg}
                        onChange={(e) =>
                          handleNumericField('cold_storage_rate_per_day_kg', e.target.value)
                        }
                        className="w-full px-3 py-2 sm:py-1.5 border border-slate-300 rounded-lg text-xs font-bold text-slate-900 disabled:bg-slate-50"
                      />
                    </div>
                  </div>

                  {isSystemAdmin && (
                    <div className="pt-3 border-t border-slate-100 flex justify-end">
                      <button
                        type="submit"
                        className="w-full sm:w-auto px-4 py-2.5 sm:py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 shadow-sm"
                      >
                        <Save className="w-3.5 h-3.5 shrink-0" />
                        <span>Save Crop Constants</span>
                      </button>
                    </div>
                  )}
                </form>
              )}
            </div>

            {/* User Governance + Staff Provisioning */}
            <div className="lg:col-span-5 space-y-6 min-w-0">
              <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4 text-xs min-w-0">
                <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                  <h3 className="font-bold text-slate-900 flex items-center space-x-2">
                    <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                    <span>User Governance & Approvals (FR-12.1)</span>
                  </h3>
                </div>

                <div className="space-y-2.5 max-h-[300px] overflow-y-auto">
                  {users.map((u) => (
                    <div
                      key={u.id}
                      className="p-3 bg-slate-50 rounded-xl border border-slate-200 flex flex-col min-[380px]:flex-row min-[380px]:items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-bold text-slate-900 break-words">{u.name}</span>
                          <span className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded text-[9px] uppercase font-bold shrink-0">
                            {u.role}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-500 block break-words">
                          {u.phone || u.email} • {u.locality}
                        </span>
                        {u.last_login_at && (
                          <span className="text-[10px] text-slate-400 block">
                            Last sign-in: {formatAuditTime(u.last_login_at)}
                          </span>
                        )}
                      </div>

                      {isSystemAdmin ? (
                        <button
                          type="button"
                          onClick={() => handleApproveUser(u.id, u.is_approved)}
                          className={`self-start min-[380px]:self-auto px-2.5 py-1.5 sm:py-1 rounded-lg text-[10px] font-bold transition-colors shrink-0 ${
                            u.is_approved
                              ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                              : 'bg-amber-100 text-amber-800 hover:bg-amber-200'
                          }`}
                        >
                          {u.is_approved ? 'Approved ✓' : 'Pending'}
                        </button>
                      ) : (
                        <span className="px-2 py-1 rounded-lg text-[10px] font-bold bg-slate-100 text-slate-700 shrink-0">
                          {u.is_approved ? 'Approved' : 'Pending'}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {isSystemAdmin && (
                <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-3 text-xs min-w-0">
                  <div className="flex items-center space-x-2 border-b border-slate-100 pb-2.5">
                    <UserPlus className="w-4 h-4 text-emerald-600 shrink-0" />
                    <h3 className="font-bold text-slate-900">
                      Provision FPO Admin / Staff Account
                    </h3>
                  </div>

                  <form onSubmit={handleCreateStaff} className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Full Name
                        </label>
                        <input
                          type="text"
                          required
                          minLength={2}
                          value={newStaffName}
                          onChange={(e) => setNewStaffName(e.target.value)}
                          placeholder="Staff full name"
                          className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Assigned Role
                        </label>
                        <select
                          value={newStaffRole}
                          onChange={(e) => setNewStaffRole(e.target.value)}
                          className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-900 bg-white font-semibold"
                        >
                          <option value="fpo_admin">FPO Administrator</option>
                          <option value="admin">System Administrator</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          Work Email
                        </label>
                        <input
                          type="email"
                          required
                          value={newStaffEmail}
                          onChange={(e) => setNewStaffEmail(e.target.value)}
                          placeholder="staff@agrinexus.in"
                          className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-900"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                          10-Digit Phone (Optional)
                        </label>
                        <input
                          type="tel"
                          maxLength={10}
                          value={newStaffPhone}
                          onChange={(e) => setNewStaffPhone(e.target.value.replace(/\D/g, ''))}
                          placeholder="10 digits"
                          className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-900 font-mono"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                        Initial Password (8+ chars)
                      </label>
                      <input
                        type="password"
                        required
                        minLength={8}
                        value={newStaffPassword}
                        onChange={(e) => setNewStaffPassword(e.target.value)}
                        placeholder="Minimum 8 characters"
                        className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs text-slate-900"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={creatingStaff}
                      className="w-full py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white rounded-xl font-bold text-xs flex items-center justify-center space-x-1.5"
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>{creatingStaff ? 'Creating...' : 'Create Staff Account'}</span>
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>

          {/* Database Architecture & Login Audit Explorer */}
          {dbOverview && (
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-sm space-y-4 min-w-0">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Database className="w-4 h-4 text-emerald-600 shrink-0" />
                    <h3 className="font-bold text-slate-900 text-sm">
                      Database Architecture &amp; Login Audit
                    </h3>
                    <span className="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md text-[10px] font-bold">
                      {dbOverview.engine?.engine_type === 'postgresql'
                        ? 'PostgreSQL Cloud Persistent'
                        : 'SQLite Persistent (WAL)'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {dbOverview.total_tables} relational tables • {dbOverview.total_records} total stored records •{' '}
                    Integrity: {dbOverview.engine?.integrity || 'ok'} ({dbOverview.engine?.query_latency_ms ?? 0} ms)
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setDbTab('tables')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center space-x-1.5 transition-colors ${
                      dbTab === 'tables'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Schema ({dbOverview.total_tables} Tables)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setDbTab('logins')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center space-x-1.5 transition-colors ${
                      dbTab === 'logins'
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                    }`}
                  >
                    <History className="w-3.5 h-3.5 shrink-0" />
                    <span>Login Audit ({dbOverview.recent_logins?.length || 0})</span>
                  </button>
                </div>
              </div>

              {dbTab === 'tables' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {(dbOverview.tables || []).map((tbl) => (
                    <div
                      key={tbl.name}
                      className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 space-y-2 min-w-0"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <span className="font-mono font-bold text-slate-900 text-xs break-all block">
                            {tbl.name}
                          </span>
                          <span className="text-[10px] font-semibold text-indigo-700 block">
                            {tbl.category}
                          </span>
                        </div>
                        <span className="px-2 py-0.5 bg-white border border-slate-200 rounded-md text-[11px] font-black text-slate-800 shrink-0 tabular-nums">
                          {tbl.row_count} {tbl.row_count === 1 ? 'row' : 'rows'}
                        </span>
                      </div>

                      <p className="text-[11px] text-slate-600 leading-relaxed break-words">
                        {tbl.description}
                      </p>

                      <div className="flex flex-wrap gap-1 pt-1">
                        <span className="px-1.5 py-0.5 bg-emerald-100 text-emerald-800 rounded text-[9px] font-mono font-bold">
                          PK: {tbl.primary_key}
                        </span>
                        {(tbl.foreign_keys || []).map((fk) => (
                          <span
                            key={fk}
                            className="px-1.5 py-0.5 bg-slate-200 text-slate-700 rounded text-[9px] font-mono break-all"
                          >
                            FK: {fk}
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="space-y-2">
                  {(!dbOverview.recent_logins || dbOverview.recent_logins.length === 0) ? (
                    <div className="p-6 text-center text-xs text-slate-400 bg-slate-50 rounded-xl border border-slate-200">
                      No login events recorded yet. Events are logged automatically when users sign in or sign up.
                    </div>
                  ) : (
                    <>
                      {/* Mobile Card List (zero horizontal clipping at 320px-639px) */}
                      <div className="sm:hidden space-y-2.5">
                        {dbOverview.recent_logins.map((ev) => (
                          <div
                            key={ev.id}
                            className="p-3 bg-slate-50 rounded-xl border border-slate-200 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-bold text-slate-900 text-xs">
                                {ev.identifier_masked}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase shrink-0 ${
                                  ev.status === 'success'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-red-100 text-red-800'
                                }`}
                              >
                                {ev.status}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-600">
                              <div className="flex items-center gap-1.5">
                                <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 bg-white border border-slate-200 text-slate-700 rounded text-[10px] font-bold uppercase">
                                  <KeyRound className="w-3 h-3 shrink-0" />
                                  <span>{ev.auth_method}</span>
                                </span>
                                <span className="font-semibold uppercase text-[10px] text-slate-500">
                                  {ev.role || '—'}
                                </span>
                              </div>
                              <span className="text-[10px] text-slate-500">
                                {formatAuditTime(ev.created_at)}
                              </span>
                            </div>
                            {ev.failure_reason && (
                              <span className="block text-[10px] text-red-600">
                                {ev.failure_reason}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Desktop / Tablet Table */}
                      <div className="hidden sm:block overflow-x-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 text-[10px] uppercase text-slate-500 font-bold">
                              <th className="py-2 pr-3">Account (Masked)</th>
                              <th className="py-2 pr-3">Method</th>
                              <th className="py-2 pr-3">Role</th>
                              <th className="py-2 pr-3">Status</th>
                              <th className="py-2">Time</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {dbOverview.recent_logins.map((ev) => (
                              <tr key={ev.id} className="hover:bg-slate-50">
                                <td className="py-2.5 pr-3 font-mono font-semibold text-slate-800 whitespace-nowrap">
                                  {ev.identifier_masked}
                                </td>
                                <td className="py-2.5 pr-3 whitespace-nowrap">
                                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 bg-slate-100 text-slate-700 rounded text-[10px] font-bold uppercase">
                                    <KeyRound className="w-3 h-3 shrink-0" />
                                    <span>{ev.auth_method}</span>
                                  </span>
                                </td>
                                <td className="py-2.5 pr-3 text-[11px] font-semibold text-slate-600 uppercase whitespace-nowrap">
                                  {ev.role || '—'}
                                </td>
                                <td className="py-2.5 pr-3 whitespace-nowrap">
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                      ev.status === 'success'
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : 'bg-red-100 text-red-800'
                                    }`}
                                  >
                                    {ev.status}
                                  </span>
                                  {ev.failure_reason && (
                                    <span className="block text-[10px] text-red-600 mt-0.5">
                                      {ev.failure_reason}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 text-[11px] text-slate-500 whitespace-nowrap">
                                  {formatAuditTime(ev.created_at)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
