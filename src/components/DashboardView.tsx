import React from 'react';
import { AuditLog, Employee, Language, PayrollMonth, PayrollRecord } from '../types';
import { translations } from '../i18n/translations';
import { getEffectiveMessageStatus } from '../utils/payrollDelivery';
import { useAuth } from '../context/AuthContext';
import {
  Users,
  Calendar,
  DollarSign,
  FileCheck2,
  Clock,
  CheckCircle,
  ArrowUpRight,
  UserPlus,
  FileSpreadsheet,
  Activity,
  ShieldCheck,
  Download,
  AlertTriangle,
  Send,
  MessageSquare,
} from 'lucide-react';

interface DashboardViewProps {
  employees: Employee[];
  payrollMonths: PayrollMonth[];
  currentMonth: PayrollMonth | null;
  records: PayrollRecord[];
  auditLogs: AuditLog[];
  language: Language;
  onNavigateTab: (tab: 'employees' | 'payroll') => void;
  onOpenUploadExcel: () => void;
  onOpenCreateMonth: () => void;
  onOpenAddEmployee: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  employees,
  payrollMonths,
  currentMonth,
  records,
  auditLogs,
  language,
  onNavigateTab,
  onOpenUploadExcel,
  onOpenCreateMonth,
  onOpenAddEmployee,
}) => {
  const { isViewer, hasPermission } = useAuth();
  const canEmployees = !isViewer && hasPermission('employees');
  const canPayroll = !isViewer && hasPermission('payroll');
  const t = translations[language];

  const activeEmployees = employees.filter((e) => e.status === 'active').length;
  const totalPayrollUSD = records.reduce((acc, r) => acc + (r.netSalary || 0), 0);
  const pendingRecords = records.filter((r) => r.confirmationStatus === 'pending').length;
  const confirmedRecords = records.filter((r) => r.confirmationStatus === 'confirmed').length;
  const disputedRecords = records.filter((r) => r.confirmationStatus === 'disputed');

  const telegramSent = records.filter((r) => getEffectiveMessageStatus(r) === 'sent').length;
  const telegramReady = records.filter((r) => {
    const eff = getEffectiveMessageStatus(r);
    return r.telegramBindingStatus === 'registered' && eff !== 'sent' && eff !== 'sending';
  }).length;
  const telegramMissing = records.filter(
    (r) => r.telegramBindingStatus !== 'registered'
  ).length;

  const confirmedPct = records.length > 0 ? Math.round((confirmedRecords / records.length) * 100) : 0;

  return (
    <div className="space-y-6">
      {/* Welcome Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-blue-950 to-slate-900 rounded-2xl p-6 sm:p-8 text-white shadow-lg border border-slate-800 flex flex-col md:flex-row md:items-center md:justify-between gap-6">
        <div>
          <div className="flex items-center gap-2 mb-2">
            <span className="bg-blue-600/30 text-blue-300 text-xs px-2.5 py-0.5 rounded-full border border-blue-500/40 font-semibold">
              Live Firestore Database
            </span>
            <span className="text-slate-400 text-xs">•</span>
            <span className="text-slate-300 text-xs">Target Headcount: 20–50 Employees</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            {t.appTitle}
          </h1>
          <p className="text-sm text-slate-300 mt-2 max-w-2xl leading-relaxed">
            {currentMonth
              ? `Active Cycle: ${currentMonth.title} (${currentMonth.monthId}). Manage salary structures, Excel imports (cols B-AC), and Telegram ID alignments.`
              : 'Welcome to HR Salary CMS. Manage your employee directory or create your first monthly payroll cycle.'}
          </p>
        </div>

        {/* Quick actions in banner */}
        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {canPayroll && (
            <button
              onClick={() => onNavigateTab('payroll')}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-md transition"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>{t.tabPayroll}</span>
            </button>
          )}
        </div>
      </div>

      {/* Six Primary Metric Cards Mandated by Stage 6 */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
        {/* 1. Total Employees */}
        <div
          onClick={() => onNavigateTab('employees')}
          className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-400 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold text-slate-600">{t.metricTotalEmployees}</span>
            <Users className="w-4 h-4 text-blue-600 group-hover:scale-110 transition" />
          </div>
          <div className="text-2xl font-black text-slate-900 tracking-tight">
            {employees.length}
          </div>
          <div className="text-[11px] text-emerald-600 font-medium mt-1">
            {activeEmployees} active staff
          </div>
        </div>

        {/* 2. Current Payroll Month */}
        <div
          onClick={() => onNavigateTab('payroll')}
          className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-400 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold text-slate-600">{t.metricCurrentMonth}</span>
            <Calendar className="w-4 h-4 text-blue-600 group-hover:scale-110 transition" />
          </div>
          <div className="text-lg font-black text-blue-900 tracking-tight truncate">
            {currentMonth ? currentMonth.monthId : 'None'}
          </div>
          <div className="text-[11px] text-slate-400 mt-1 truncate">
            {currentMonth?.title || 'Create month'}
          </div>
        </div>

        {/* 3. Total Payroll Amount */}
        <div
          onClick={() => onNavigateTab('payroll')}
          className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-400 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold text-slate-600">{t.metricTotalPayroll}</span>
            <DollarSign className="w-4 h-4 text-emerald-600 group-hover:scale-110 transition" />
          </div>
          <div className="text-xl font-black text-slate-900 font-mono tracking-tight truncate">
            ${totalPayrollUSD.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            Total net payout
          </div>
        </div>

        {/* 4. Imported Records */}
        <div
          onClick={() => onNavigateTab('payroll')}
          className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs hover:border-blue-400 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-slate-400 mb-2">
            <span className="text-xs font-semibold text-slate-600">{t.metricImportedRecords}</span>
            <FileCheck2 className="w-4 h-4 text-indigo-600 group-hover:scale-110 transition" />
          </div>
          <div className="text-2xl font-black text-slate-900 tracking-tight">
            {records.length}
          </div>
          <div className="text-[11px] text-slate-500 mt-1">
            in {currentMonth?.monthId || 'current'}
          </div>
        </div>

        {/* 5. Pending Records */}
        <div
          onClick={() => onNavigateTab('payroll')}
          className="bg-white p-5 rounded-2xl border border-amber-200 shadow-xs hover:border-amber-400 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-amber-500 mb-2">
            <span className="text-xs font-semibold text-amber-800">{t.metricPendingConfirmation}</span>
            <Clock className="w-4 h-4 text-amber-600 group-hover:scale-110 transition" />
          </div>
          <div className="text-2xl font-black text-amber-700 tracking-tight">
            {pendingRecords}
          </div>
          <div className="text-[11px] text-amber-600 font-medium mt-1">
            Pending review
          </div>
        </div>

        {/* 6. Confirmed Records */}
        <div
          onClick={() => onNavigateTab('payroll')}
          className="bg-white p-5 rounded-2xl border border-emerald-200 shadow-xs hover:border-emerald-400 transition cursor-pointer group"
        >
          <div className="flex items-center justify-between text-emerald-500 mb-2">
            <span className="text-xs font-semibold text-emerald-800">{t.metricConfirmedRecords}</span>
            <CheckCircle className="w-4 h-4 text-emerald-600 group-hover:scale-110 transition" />
          </div>
          <div className="text-2xl font-black text-emerald-700 tracking-tight">
            {confirmedRecords}
          </div>
          <div className="text-[11px] text-emerald-600 font-medium mt-1">
            {confirmedPct}% verified
          </div>
        </div>
      </div>

      {/* Disputed Records Alert Banner (Requirement 7: Report a Problem HR Notification) */}
      {disputedRecords.length > 0 && (
        <div className="bg-red-50 border-2 border-red-300 rounded-2xl p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5 text-red-900 font-bold text-sm">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
              <span>{t.disputedBannerTitle} ({disputedRecords.length})</span>
            </div>
            <button
              onClick={() => onNavigateTab('payroll')}
              className="px-3 py-1.5 bg-red-700 hover:bg-red-800 text-white rounded-lg text-xs font-semibold shadow-xs transition"
            >
              Review in Payroll Tab →
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            {disputedRecords.map((rec) => (
              <div
                key={rec.id || rec.employeeId}
                className="bg-white border border-red-200 rounded-xl p-3 text-xs space-y-1 shadow-2xs"
              >
                <div className="flex justify-between items-center">
                  <span className="font-bold text-slate-900">
                    {rec.employeeName} ({rec.employeeId})
                  </span>
                  <span className="text-[11px] font-mono text-red-700 bg-red-100 px-2 py-0.5 rounded">
                    ${(rec.netSalary || 0).toFixed(2)}
                  </span>
                </div>
                <div className="text-slate-600 bg-red-50/60 p-2 rounded-lg border border-red-100 text-[11px]">
                  <span className="font-semibold text-red-900">Issue: </span>
                  {rec.disputeRemark || 'Employee requested manual review'}
                </div>
                {rec.disputedAt && (
                  <div className="text-[10px] text-slate-400 text-right">
                    Reported: {new Date(rec.disputedAt).toLocaleString()}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Telegram Batch Delivery Cycle Summary */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-sky-500/10 border border-sky-400/30 flex items-center justify-center text-sky-600 shrink-0">
            <Send className="w-5 h-5" />
          </div>
          <div>
            <div className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <span>Telegram Batch Delivery Status</span>
              {currentMonth && (
                <span className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded font-mono">
                  {currentMonth.monthId}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500">
              Private salary statements delivery via Telegram bot. Real API delivery validation.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs">
          <div className="text-center px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl">
            <span className="text-[10px] text-slate-400 block font-medium">Delivered</span>
            <span className="font-bold text-emerald-700 text-sm font-mono">{telegramSent}</span>
          </div>
          <div className="text-center px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl">
            <span className="text-[10px] text-slate-400 block font-medium">Ready</span>
            <span className="font-bold text-blue-700 text-sm font-mono">{telegramReady}</span>
          </div>
          <div className="text-center px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl">
            <span className="text-[10px] text-slate-400 block font-medium">No Chat ID</span>
            <span className="font-bold text-amber-700 text-sm font-mono">{telegramMissing}</span>
          </div>

          {!isViewer && hasPermission('telegram_send') && (
            <button
              onClick={() => onNavigateTab('payroll')}
              className="flex items-center gap-1.5 px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold transition shadow-xs text-xs"
            >
              <Send className="w-3.5 h-3.5 text-sky-400" />
              <span>{t.sendSalaryTelegram}</span>
            </button>
          )}
        </div>
      </div>

      {/* Two Column Layout: Quick Actions & Audit Trail */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Quick Workflow Actions & Guidelines */}
        <div className="lg:col-span-1 space-y-4">
          <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
            <h3 className="font-bold text-slate-900 text-sm mb-4">
              {t.quickActions}
            </h3>

            <div className="space-y-2.5">
              {canPayroll && (
                <button
                  onClick={onOpenCreateMonth}
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-slate-50 hover:bg-blue-50/70 border border-slate-200 text-slate-800 text-xs font-semibold transition group"
                >
                  <div className="flex items-center gap-2.5">
                    <Calendar className="w-4 h-4 text-blue-600" />
                    <span>{t.createMonth}</span>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition" />
                </button>
              )}

              {canPayroll && (
                <button
                  onClick={onOpenUploadExcel}
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-slate-50 hover:bg-emerald-50/70 border border-slate-200 text-slate-800 text-xs font-semibold transition group"
                >
                  <div className="flex items-center gap-2.5">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
                    <span>{t.uploadExcel}</span>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-slate-400 group-hover:text-emerald-600 transition" />
                </button>
              )}

              {canEmployees && (
                <button
                  onClick={onOpenAddEmployee}
                  className="w-full flex items-center justify-between p-3 rounded-xl bg-slate-50 hover:bg-blue-50/70 border border-slate-200 text-slate-800 text-xs font-semibold transition group"
                >
                  <div className="flex items-center gap-2.5">
                    <UserPlus className="w-4 h-4 text-blue-600" />
                    <span>{t.addEmployee}</span>
                  </div>
                  <ArrowUpRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition" />
                </button>
              )}
            </div>
          </div>

          {/* Business Config Reminder */}
          <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 text-xs text-slate-600 space-y-2">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-blue-600" />
              <span>Standard HR Workflow Rules</span>
            </div>
            <p className="text-[11px] leading-relaxed text-slate-500">
              • HR manually registers employee Telegram Chat IDs in Employee Directory.
            </p>
            <p className="text-[11px] leading-relaxed text-slate-500">
              • Excel upload automatically aligns with existing Employee IDs (columns B to AC).
            </p>
            <p className="text-[11px] leading-relaxed text-slate-500">
              • Zero Telegram messages are sent upon import. Records remain secure in pending status.
            </p>
          </div>
        </div>

        {/* Right Column: Live Audit Logs */}
        <div className="lg:col-span-2 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-blue-600" />
              <h3 className="font-bold text-slate-900 text-sm">
                {t.recentActivity}
              </h3>
            </div>
            <span className="text-[11px] text-slate-400 font-mono">Real-time audit log</span>
          </div>

          <div className="space-y-3">
            {auditLogs.length === 0 ? (
              <div className="py-8 text-center text-slate-400 text-xs">
                {t.noActivity}
              </div>
            ) : (
              auditLogs.slice(0, 7).map((log) => (
                <div
                  key={log.id || log.logId}
                  className="p-3 rounded-xl bg-slate-50 border border-slate-100 flex items-start justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-800">
                      {log.details}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      by <span className="font-mono text-slate-600">{log.adminEmail}</span> • action:{' '}
                      <span className="font-mono text-blue-700">{log.action}</span>
                    </div>
                  </div>
                  <span className="text-[10px] text-slate-400 font-mono shrink-0">
                    {new Date(log.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
