import React, { useState, useEffect } from 'react';
import { Language, PayrollMonth, PayrollRecord } from '../types';
import { translations } from '../i18n/translations';
import { getTelegramBindingStatus } from '../utils/excelParser';
import { getEffectiveMessageStatus } from '../utils/payrollDelivery';
import { auth } from '../firebase';
import { getApiUrl } from '../utils/apiClient';
import { useAuth } from '../context/AuthContext';
import {
  Send,
  CheckCircle2,
  AlertTriangle,
  X,
  Users,
  ShieldCheck,
  RotateCcw,
  Sparkles,
  Key,
  Info,
  Clock,
  ExternalLink,
} from 'lucide-react';

interface SendTelegramConfirmModalProps {
  month: PayrollMonth;
  records: PayrollRecord[];
  language: Language;
  adminEmail: string;
  onClose: () => void;
  onCompleted: () => Promise<void>;
}

export const SendTelegramConfirmModal: React.FC<SendTelegramConfirmModalProps> = ({
  month,
  records,
  language,
  adminEmail,
  onClose,
  onCompleted,
}) => {
  const { isSuperAdmin } = useAuth();
  const t = translations[language];

  const [botStatus, setBotStatus] = useState<{ configured: boolean; botUsername?: string; botName?: string; error?: string } | null>(null);
  const [botTokenInput, setBotTokenInput] = useState('');
  const [showTokenConfig, setShowTokenConfig] = useState(false);
  const [retryFailedOnly, setRetryFailedOnly] = useState(false);

  const [isSending, setIsSending] = useState(false);
  const [sendingProgress, setSendingProgress] = useState<{ current: number; total: number; success: number; failed: number } | null>(null);
  const [resultsSummary, setResultsSummary] = useState<{
    sentCount: number;
    failedCount: number;
    skippedCount: number;
    alreadySentCount: number;
    results: Array<{ employeeId: string; employeeName: string; chatId: string; status: string; reason?: string }>;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Analyze records
  const totalEmployees = records.length;
  const readyToSend = records.filter(r => {
    const status = r.telegramBindingStatus || getTelegramBindingStatus(r.telegramChatId);
    const effectiveStatus = getEffectiveMessageStatus(r);
    return status === 'registered' && effectiveStatus !== 'sent' && effectiveStatus !== 'sending';
  }).length;

  const alreadySent = records.filter(r => getEffectiveMessageStatus(r) === 'sent').length;
  const missingAccount = records.filter(r => {
    const status = r.telegramBindingStatus || getTelegramBindingStatus(r.telegramChatId);
    return status === 'not_registered';
  }).length;
  const invalidAccount = records.filter(r => {
    const status = r.telegramBindingStatus || getTelegramBindingStatus(r.telegramChatId);
    return status === 'invalid_chat_id';
  }).length;
  const failedCount = records.filter(r => getEffectiveMessageStatus(r) === 'failed').length;

  const confirmedCount = records.filter(r => r.confirmationStatus === 'confirmed').length;
  const pendingCount = records.filter(r => r.confirmationStatus === 'pending').length;
  const disputedCount = records.filter(r => r.confirmationStatus === 'disputed').length;

  // Check bot status on mount
  useEffect(() => {
    let cancelled = false;
    async function checkStatus() {
      try {
        const idToken = await auth.currentUser?.getIdToken();
        const res = await fetch(getApiUrl('/api/telegram/status'), {
          headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
        });
        const data = await res.json();
        if (cancelled) return;
        setBotStatus(data);
        if (!data.configured && isSuperAdmin) {
          setShowTokenConfig(true);
        }
      } catch (err) {
        console.error('Failed to check Telegram status:', err);
      }
    }
    checkStatus();
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin]);

  const handleSaveToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin || !botTokenInput.trim()) return;

    try {
      const idToken = await auth.currentUser?.getIdToken();
      const res = await fetch(getApiUrl('/api/telegram/settings'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({ botToken: botTokenInput.trim(), adminEmail }),
      });
      const data = await res.json();
      if (res.ok) {
        setBotStatus({ configured: true, botUsername: data.botUsername, botName: data.botName });
        setShowTokenConfig(false);
        setErrorMessage(null);
      } else {
        setErrorMessage(data.error || 'Failed to validate bot token');
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Network error saving token');
    }
  };

  const [isDryRunning, setIsDryRunning] = useState(false);
  const [dryRunSuccess, setDryRunSuccess] = useState<string | null>(null);

  const handleDryRun = async () => {
    setIsDryRunning(true);
    setErrorMessage(null);
    setDryRunSuccess(null);
    setResultsSummary(null);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      const res = await fetch(getApiUrl('/api/telegram/send-salary'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          monthId: month.monthId,
          adminEmail,
          retryFailedOnly,
          dryRun: true,
          recordsPayload: records,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Dry run simulation failed');
      }

      setDryRunSuccess(`Safe Dry-Run Successful: ${data.sentCount} eligible employee records verified. 0 real messages sent.`);
      setResultsSummary({
        sentCount: data.sentCount,
        failedCount: data.failedCount,
        skippedCount: data.skippedCount,
        alreadySentCount: data.alreadySentCount,
        results: data.results || [],
      });
    } catch (err: any) {
      console.error(err);
      setErrorMessage(err?.message || 'Failed to execute dry-run simulation.');
    } finally {
      setIsDryRunning(false);
    }
  };

  const handleConfirmSend = async () => {
    setIsSending(true);
    setErrorMessage(null);
    setDryRunSuccess(null);
    setResultsSummary(null);

    // Initial progress display
    const targetCount = retryFailedOnly ? failedCount : readyToSend;
    setSendingProgress({
      current: 0,
      total: targetCount,
      success: 0,
      failed: 0,
    });

    try {
      const idToken = await auth.currentUser?.getIdToken();
      const res = await fetch(getApiUrl('/api/telegram/send-salary'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          monthId: month.monthId,
          adminEmail,
          retryFailedOnly,
          dryRun: false,
          recordsPayload: records,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to send payroll batch');
      }

      setResultsSummary({
        sentCount: data.sentCount,
        failedCount: data.failedCount,
        skippedCount: data.skippedCount,
        alreadySentCount: data.alreadySentCount,
        results: data.results || [],
      });

      await onCompleted();
    } catch (err: any) {
      console.error(err);
      setErrorMessage(err?.message || 'Failed to send Telegram salary batch.');
    } finally {
      setIsSending(false);
      setSendingProgress(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95 duration-200">
        
        {/* Modal Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-blue-900 via-slate-900 to-blue-950 text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-400/30 flex items-center justify-center font-bold text-blue-200">
              <Send className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">
                {language === 'zh' ? '批量发送工资条至 Telegram' : 'Send Salary to Telegram Batch'}
              </h3>
              <p className="text-xs text-blue-200">
                Payroll Cycle: <span className="font-semibold text-white">{month.title} ({month.monthId})</span>
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isSending}
            className="text-slate-400 hover:text-white p-1 rounded-md transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          
          {/* Bot Connectivity Status Banner */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <div className={`w-2.5 h-2.5 rounded-full ${botStatus?.configured ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'}`} />
              <div>
                <span className="font-bold text-slate-800">
                  {botStatus?.configured ? `Telegram Bot Connected: @${botStatus.botUsername}` : 'Telegram Bot Token Required'}
                </span>
                <span className="text-slate-500 block text-[11px]">
                  {botStatus?.configured
                    ? `${botStatus.botName} • Ready for batch dispatch`
                    : isSuperAdmin
                    ? 'Configure bot token below to dispatch real messages'
                    : 'Please ask a Super Admin to configure the Telegram Bot token'}
                </span>
              </div>
            </div>

            {isSuperAdmin && (
              <button
                onClick={() => setShowTokenConfig(!showTokenConfig)}
                className="text-blue-700 hover:text-blue-800 font-semibold flex items-center gap-1 text-xs"
              >
                <Key className="w-3.5 h-3.5" />
                <span>{showTokenConfig ? 'Hide Config' : 'Configure Token'}</span>
              </button>
            )}
          </div>

          {/* Bot Token Configuration Inline Form - Super Admin Only */}
          {isSuperAdmin && showTokenConfig && (
            <form onSubmit={handleSaveToken} className="p-4 bg-blue-50/70 border border-blue-200 rounded-xl space-y-3 text-xs">
              <div>
                <label className="font-bold text-blue-950 block mb-1">
                  Telegram Bot API Token (from @BotFather)
                </label>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={botTokenInput}
                    onChange={(e) => setBotTokenInput(e.target.value)}
                    placeholder="e.g. 123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ..."
                    className="flex-1 px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-mono text-xs outline-none focus:ring-2 focus:ring-blue-500"
                    required
                  />
                  <button
                    type="submit"
                    className="px-4 py-1.5 bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-lg shadow-sm"
                  >
                    Save & Test
                  </button>
                </div>
              </div>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                💡 Tip: Talk to <b>@BotFather</b> on Telegram, create a bot via <code>/newbot</code>, copy the HTTP API token, and paste it here.
              </p>
            </form>
          )}

          {/* Error Message */}
          {errorMessage && (
            <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-800 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <span className="font-bold">Error: </span>
                {errorMessage}
              </div>
            </div>
          )}

          {/* Dry Run Success Banner */}
          {dryRunSuccess && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="flex-1">
                <span className="font-bold">Simulation Verified: </span>
                {dryRunSuccess}
              </div>
            </div>
          )}

          {/* Section A: 8 Required Metrics Overview */}
          <div>
            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2.5">
              {language === 'zh' ? '本月员工与 Telegram 账户状态指标' : 'Monthly Employee & Telegram Status Metrics'}
            </h4>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              {/* Total Employees */}
              <div className="p-3 rounded-xl border border-slate-200 bg-white shadow-2xs">
                <span className="text-slate-500 text-[11px] block">{t.metricTotalEmployees}</span>
                <div className="text-lg font-extrabold text-slate-900 mt-0.5">{totalEmployees}</div>
              </div>

              {/* Ready to Send */}
              <div className="p-3 rounded-xl border border-blue-200 bg-blue-50/50 shadow-2xs">
                <span className="text-blue-700 text-[11px] font-medium block">Ready to Send</span>
                <div className="text-lg font-extrabold text-blue-900 mt-0.5">{readyToSend} Staff</div>
              </div>

              {/* Already Sent */}
              <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/50 shadow-2xs">
                <span className="text-emerald-700 text-[11px] font-medium block">Already Sent</span>
                <div className="text-lg font-extrabold text-emerald-900 mt-0.5">{alreadySent} Staff</div>
              </div>

              {/* Missing Telegram Account */}
              <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 shadow-2xs">
                <span className="text-slate-500 text-[11px] block">Missing Telegram</span>
                <div className="text-lg font-extrabold text-slate-700 mt-0.5">{missingAccount} Staff</div>
              </div>

              {/* Confirmed */}
              <div className="p-3 rounded-xl border border-emerald-200 bg-white shadow-2xs">
                <span className="text-emerald-700 text-[11px] block">Confirmed</span>
                <div className="text-lg font-extrabold text-emerald-700 mt-0.5">{confirmedCount}</div>
              </div>

              {/* Pending */}
              <div className="p-3 rounded-xl border border-amber-200 bg-white shadow-2xs">
                <span className="text-amber-700 text-[11px] block">Pending</span>
                <div className="text-lg font-extrabold text-amber-700 mt-0.5">{pendingCount}</div>
              </div>

              {/* Disputed */}
              <div className="p-3 rounded-xl border border-rose-200 bg-rose-50/40 shadow-2xs">
                <span className="text-rose-700 text-[11px] font-medium block">Disputed</span>
                <div className="text-lg font-extrabold text-rose-800 mt-0.5">{disputedCount}</div>
              </div>

              {/* Failed */}
              <div className="p-3 rounded-xl border border-red-200 bg-red-50/50 shadow-2xs">
                <span className="text-red-700 text-[11px] font-medium block">Failed (Retryable)</span>
                <div className="text-lg font-extrabold text-red-900 mt-0.5">{failedCount}</div>
              </div>
            </div>
          </div>

          {/* Sending Progress Display (Section F) */}
          {isSending && (
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-blue-950">
                <span className="flex items-center gap-2">
                  <div className="w-3 h-3 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
                  <span>Dispatching Telegram Notifications...</span>
                </span>
                <span>{readyToSend} Total to Process</span>
              </div>
              <div className="w-full bg-blue-200 h-2 rounded-full overflow-hidden">
                <div className="bg-blue-600 h-full transition-all duration-300 animate-pulse w-full" />
              </div>
              <p className="text-[11px] text-blue-700">
                Sending private messages with inline review buttons. Duplicate prevention is active.
              </p>
            </div>
          )}

          {/* Results Summary (when finished) */}
          {resultsSummary && (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h5 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>Batch Dispatch Completed</span>
                </h5>
                <span className="text-xs text-slate-500 font-mono">
                  Success: <strong className="text-emerald-700">{resultsSummary.sentCount}</strong> • Failed: <strong className="text-red-700">{resultsSummary.failedCount}</strong> • Skipped: <strong>{resultsSummary.skippedCount}</strong>
                </span>
              </div>

              <div className="max-h-48 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded-lg bg-white text-xs">
                {resultsSummary.results.map((res, i) => (
                  <div key={i} className="p-2.5 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-slate-900">{res.employeeName}</span>
                      <span className="text-slate-400 ml-1.5 font-mono text-[11px]">({res.employeeId})</span>
                      {res.reason && (
                        <span className="text-[11px] text-slate-500 block">{res.reason}</span>
                      )}
                    </div>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      res.status === 'sent'
                        ? 'bg-emerald-100 text-emerald-800'
                        : res.status === 'failed'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-slate-100 text-slate-600'
                    }`}>
                      {res.status.toUpperCase()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Duplicate Prevention & Security Notice */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-1.5 text-[11px] text-slate-600">
            <div className="font-bold text-slate-800 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-blue-700" />
              <span>Duplicate Prevention & Telegram Security Rules</span>
            </div>
            <p>• Delivery Key: <code>{month.monthId}_&#123;empId&#125;_salary_notification</code> prevents accidental duplicate messages.</p>
            <p>• Only employees with valid numeric Chat IDs who have started the bot will receive private messages.</p>
            <p>• Salary information is never dispatched to group chats.</p>
            <p>• Employees can only view and confirm their own salary details.</p>
          </div>

          {/* Retry Option */}
          {failedCount > 0 && (
            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="retryFailedOnly"
                checked={retryFailedOnly}
                onChange={(e) => setRetryFailedOnly(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <label htmlFor="retryFailedOnly" className="text-xs text-slate-700 font-medium cursor-pointer">
                Only retry previously failed messages ({failedCount} records)
              </label>
            </div>
          )}

        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between shrink-0">
          <button
            onClick={onClose}
            disabled={isSending || isDryRunning}
            className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded-xl transition"
          >
            {t.cancel}
          </button>

          <div className="flex items-center gap-2">
            <button
              onClick={handleDryRun}
              disabled={isSending || isDryRunning || (retryFailedOnly ? failedCount === 0 : readyToSend === 0)}
              className="px-4 py-2 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded-xl transition flex items-center gap-1.5 shadow-xs"
              title="Verify records, Chat IDs, and message formats without sending real messages"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isDryRunning ? 'Simulating...' : 'Test Dry-Run (Safe)'}</span>
            </button>

            <button
              onClick={handleConfirmSend}
              disabled={isSending || isDryRunning || (retryFailedOnly ? failedCount === 0 : readyToSend === 0)}
              className="px-5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-xl transition flex items-center gap-2 shadow-sm"
            >
              <Send className="w-4 h-4" />
              <span>
                {isSending
                  ? 'Sending Batch...'
                  : retryFailedOnly
                  ? `Retry ${failedCount} Failed Messages`
                  : `Confirm and Send (${readyToSend} Eligible Staff)`}
              </span>
            </button>
          </div>
        </div>

      </div>
    </div>
  );
};
