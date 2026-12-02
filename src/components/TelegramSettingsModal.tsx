import React, { useState, useEffect } from 'react';
import { Language } from '../types';
import { translations } from '../i18n/translations';
import { getTelegramSettings } from '../services/db';
import { auth } from '../firebase';
import { getApiUrl } from '../utils/apiClient';
import { useAuth } from '../context/AuthContext';
import { cleanTelegramUsername } from '../utils/telegramHelpers';
import {
  X,
  Send,
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  HelpCircle,
  MessageSquare,
} from 'lucide-react';

interface TelegramSettingsModalProps {
  language: Language;
  adminEmail: string;
  onClose: () => void;
}

export const TelegramSettingsModal: React.FC<TelegramSettingsModalProps> = ({
  language,
  adminEmail,
  onClose,
}) => {
  const { isSuperAdmin } = useAuth();
  const t = translations[language];

  const [botToken, setBotToken] = useState('');
  const [botUsername, setBotUsername] = useState('');
  const [botName, setBotName] = useState('');
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Shared HR / Admin Contact Settings (initialized blank, never hardcoded to @PrimeWayHR)
  const [hrDisplayName, setHrDisplayName] = useState('');
  const [hrTelegramUsername, setHrTelegramUsername] = useState('');
  const [hrDescription, setHrDescription] = useState('');
  const [isHrContactEnabled, setIsHrContactEnabled] = useState(true);
  const [isSavingHrContact, setIsSavingHrContact] = useState(false);
  const [testChatId, setTestChatId] = useState('');

  const getAuthHeaders = async (withJson = false): Promise<Record<string, string>> => {
    const idToken = await auth.currentUser?.getIdToken();
    return {
      ...(withJson ? { 'Content-Type': 'application/json' } : {}),
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    };
  };

  useEffect(() => {
    let cancelled = false;

    async function loadSettings() {
      setIsInitialLoading(true);
      try {
        const [fsSettings, headers] = await Promise.all([
          getTelegramSettings(),
          getAuthHeaders(false),
        ]);

        if (cancelled) return;

        if (fsSettings) {
          setBotToken(fsSettings.botToken || '');
          setBotUsername(fsSettings.botUsername || '');
          setBotName(fsSettings.botName || '');
          if (fsSettings.hrContact) {
            setHrDisplayName(fsSettings.hrContact.displayName || '');
            setHrTelegramUsername(fsSettings.hrContact.telegramUsername || '');
            setHrDescription(fsSettings.hrContact.description || '');
            setIsHrContactEnabled(fsSettings.hrContact.isEnabled !== false);
          }
        }

        if (headers.Authorization) {
          const [statusRes, contactRes] = await Promise.all([
            fetch(getApiUrl('/api/telegram/status'), { headers }),
            fetch(getApiUrl('/api/telegram/hr-contact'), { headers }),
          ]);

          if (cancelled) return;

          if (statusRes.ok) {
            const statusData = await statusRes.json();
            if (statusData.configured) {
              setBotUsername(statusData.botUsername || '');
              setBotName(statusData.botName || '');
            }
          }

          if (contactRes.ok) {
            const contactData = await contactRes.json();
            if (contactData.hrContact) {
              setHrDisplayName(contactData.hrContact.displayName || '');
              setHrTelegramUsername(contactData.hrContact.telegramUsername || '');
              setHrDescription(contactData.hrContact.description || '');
              setIsHrContactEnabled(contactData.hrContact.isEnabled !== false);
            }
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          setFeedback({ type: 'error', message: err?.message || 'Failed to load Telegram settings.' });
        }
      } finally {
        if (!cancelled) {
          setIsInitialLoading(false);
        }
      }
    }

    if (isSuperAdmin) {
      loadSettings();
    } else {
      setIsInitialLoading(false);
    }

    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin]);

  const handleTestAndSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setFeedback(null);

    const cleanToken = botToken.trim();
    if (!cleanToken) {
      setFeedback({ type: 'error', message: 'Bot Token cannot be empty.' });
      setIsLoading(false);
      return;
    }

    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch(getApiUrl('/api/telegram/settings'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ botToken: cleanToken, adminEmail }),
      });
      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Failed to validate Telegram bot token.');
      }

      setBotUsername(data.botUsername || '');
      setBotName(data.botName || '');
      setFeedback({
        type: 'success',
        message: `Successfully connected to bot @${data.botUsername} (${data.botName})!`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Error connecting to Telegram API.' });
    } finally {
      setIsLoading(false);
    }
  };

  const handleManualSync = async () => {
    setIsTesting(true);
    setFeedback(null);
    try {
      const headers = await getAuthHeaders(false);
      const res = await fetch(getApiUrl('/api/telegram/sync-updates'), { method: 'POST', headers });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to sync updates.');
      }
      setFeedback({
        type: 'success',
        message: data.message || `Synced ${data.processed || 0} pending updates from Telegram.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Failed to sync updates.' });
    } finally {
      setIsTesting(false);
    }
  };

  const handleSaveHrContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingHrContact(true);
    setFeedback(null);

    const cleanedUser = cleanTelegramUsername(hrTelegramUsername);
    if (isHrContactEnabled && !hrDisplayName.trim()) {
      setFeedback({ type: 'error', message: 'Contact Display Name is required when HR Contact is enabled.' });
      setIsSavingHrContact(false);
      return;
    }
    if (isHrContactEnabled && !cleanedUser) {
      setFeedback({ type: 'error', message: 'Please enter a valid Telegram Username (e.g. @him_sreyneang).' });
      setIsSavingHrContact(false);
      return;
    }

    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch(getApiUrl('/api/telegram/hr-contact'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          displayName: hrDisplayName.trim(),
          telegramUsername: hrTelegramUsername.trim(),
          description: hrDescription.trim(),
          isEnabled: isHrContactEnabled,
          adminEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save HR contact settings.');
      }
      if (data.hrContact) {
        setHrDisplayName(data.hrContact.displayName || '');
        setHrTelegramUsername(data.hrContact.telegramUsername || '');
        setHrDescription(data.hrContact.description || '');
        setIsHrContactEnabled(data.hrContact.isEnabled !== false);
      }
      setFeedback({
        type: 'success',
        message: `HR Contact Settings saved to Firestore! Shared button: "${data.hrContact.displayName}" (${data.hrContact.telegramUsername || 'N/A'}) - ${data.hrContact.isEnabled ? 'Enabled' : 'Disabled'}`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Error saving HR contact settings.' });
    } finally {
      setIsSavingHrContact(false);
    }
  };

  const cleanedUsernamePreview = cleanTelegramUsername(hrTelegramUsername);
  const contactButtonWillHide = !isHrContactEnabled || !hrDisplayName.trim() || !cleanedUsernamePreview;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150">
        
        {/* Header - Always visible, fixed at top */}
        <div className="shrink-0 px-6 py-4 bg-slate-900 text-white flex items-center justify-between z-10">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600/30 border border-blue-400/40 flex items-center justify-center text-blue-300">
              <Send className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-sm">
                {language === 'zh' ? 'Telegram Bot 服务配置' : 'Telegram Bot Configuration'}
              </h3>
              <p className="text-[11px] text-slate-400">
                {language === 'zh' ? '用于向员工私聊发送工资条明细及确认' : 'Direct private delivery of salary statements'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="text-slate-400 hover:text-white transition p-1.5 rounded-lg hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content - Independent vertical scrolling */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {!isSuperAdmin ? (
            <div className="p-4 bg-red-50 border border-red-200 rounded-xl text-red-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>Access denied. Only Super Admins can configure Telegram Bot and HR Contact settings.</span>
            </div>
          ) : (
            <>
              {feedback && (
                <div className={`p-3 rounded-xl border text-xs flex items-center justify-between ${
                  feedback.type === 'success'
                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                    : 'bg-red-50 text-red-800 border-red-200'
                }`}>
                  <span>{feedback.message}</span>
                  <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-slate-600 ml-2">×</button>
                </div>
              )}

              {isInitialLoading && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-500 flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-blue-600" />
                  <span>Loading saved Telegram & HR Contact settings from Firestore...</span>
                </div>
              )}

              {botUsername && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="text-[11px] text-emerald-700 font-medium block">Active Bot:</span>
                      <span className="font-bold text-emerald-950 font-mono text-sm">@{botUsername}</span>
                      {botName && <span className="text-emerald-700 ml-2 font-normal">({botName})</span>}
                    </div>
                    <a
                      href={`https://t.me/${botUsername}?start=welcome`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:underline bg-white px-2.5 py-1 rounded-lg border border-emerald-200"
                    >
                      <span>Open Bot</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {/* Webhook & Mode Status */}
                  <div className="pt-2 border-t border-emerald-200/60 flex items-center justify-between text-[11px]">
                    <div className="flex items-center gap-1.5 text-emerald-900">
                      <span className="inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                      <span>Update Mode: <b>Single-Mode Webhook / Polling Ready</b></span>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        setIsLoading(true);
                        setFeedback(null);
                        try {
                          const headers = await getAuthHeaders(false);
                          const res = await fetch(getApiUrl('/api/telegram/webhook/setup'), { method: 'POST', headers });
                          const d = await res.json();
                          if (!res.ok) throw new Error(d.error || d.message || 'Error updating webhook');
                          setFeedback({ type: d.ok ? 'success' : 'error', message: d.message || 'Webhook updated.' });
                        } catch (e: any) {
                          setFeedback({ type: 'error', message: e?.message || 'Error updating webhook' });
                        } finally {
                          setIsLoading(false);
                        }
                      }}
                      className="text-emerald-800 hover:text-emerald-950 underline font-medium"
                    >
                      Sync Webhook
                    </button>
                  </div>
                </div>
              )}

              <form onSubmit={handleTestAndSave} className="space-y-3.5">
                <div>
                  <label className="font-bold text-slate-800 block mb-1">
                    Telegram Bot Token
                  </label>
                  <input
                    type="password"
                    value={botToken}
                    onChange={(e) => setBotToken(e.target.value)}
                    placeholder={isInitialLoading ? 'Loading...' : 'Paste token from @BotFather...'}
                    disabled={isInitialLoading}
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
                    required
                  />
                  <span className="text-[11px] text-slate-400 block mt-1">
                    Token is securely stored in Firestore and never exposed to unauthorized users.
                  </span>
                </div>

                <div className="flex justify-between items-center pt-2">
                  <button
                    type="button"
                    onClick={handleManualSync}
                    disabled={isTesting || !botUsername || isInitialLoading}
                    className="flex items-center gap-1.5 px-3 py-2 text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl font-semibold transition disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} />
                    <span>Sync Bot Updates</span>
                  </button>

                  <button
                    type="submit"
                    disabled={isLoading || isInitialLoading}
                    className="px-5 py-2 text-white bg-blue-700 hover:bg-blue-800 rounded-xl font-semibold transition shadow-sm disabled:opacity-50"
                  >
                    {isLoading ? 'Verifying...' : 'Save & Verify Token'}
                  </button>
                </div>
              </form>

              {/* Shared HR Contact Settings (Used identically for BOTH /start Welcome & Salary Notification buttons) */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-3.5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <div className="w-6 h-6 rounded-md bg-blue-100 flex items-center justify-center text-blue-700">
                      <MessageSquare className="w-3.5 h-3.5" />
                    </div>
                    <div>
                      <h4 className="font-bold text-slate-800 text-xs">HR Contact Settings (Shared)</h4>
                      <p className="text-[11px] text-slate-500">Powers both the /start welcome contact button and salary notification contact button</p>
                    </div>
                  </div>
                  <label className="flex items-center gap-1.5 cursor-pointer bg-white px-2.5 py-1 rounded-lg border border-slate-200">
                    <input
                      type="checkbox"
                      checked={isHrContactEnabled}
                      onChange={(e) => setIsHrContactEnabled(e.target.checked)}
                      disabled={isInitialLoading}
                      className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                    />
                    <span className="text-[11px] font-semibold text-slate-700">
                      {isHrContactEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                  </label>
                </div>

                {!isInitialLoading && contactButtonWillHide && (
                  <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-800 flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      {!isHrContactEnabled
                        ? 'HR Contact is currently disabled. The contact button will be hidden on both /start welcome and salary messages.'
                        : 'Provide both a Contact Display Name and a valid Telegram Username (e.g. @him_sreyneang), otherwise the contact button will be hidden.'}
                    </span>
                  </div>
                )}

                <form onSubmit={handleSaveHrContact} className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="font-semibold text-slate-700 block mb-1 text-[11px]">Contact Display Name (Button Label)</label>
                      <input
                        type="text"
                        value={hrDisplayName}
                        onChange={(e) => setHrDisplayName(e.target.value)}
                        placeholder={isInitialLoading ? 'Loading...' : 'e.g. Call Me'}
                        disabled={isInitialLoading}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
                        required={isHrContactEnabled}
                      />
                    </div>

                    <div>
                      <label className="font-semibold text-slate-700 block mb-1 text-[11px]">Telegram Username</label>
                      <input
                        type="text"
                        value={hrTelegramUsername}
                        onChange={(e) => setHrTelegramUsername(e.target.value)}
                        placeholder={isInitialLoading ? 'Loading...' : 'e.g. @him_sreyneang'}
                        disabled={isInitialLoading}
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
                        required={isHrContactEnabled}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="font-semibold text-slate-700 block mb-1 text-[11px]">Optional Contact Description</label>
                    <input
                      type="text"
                      value={hrDescription}
                      onChange={(e) => setHrDescription(e.target.value)}
                      placeholder="e.g. Contact HR for assistance."
                      disabled={isInitialLoading}
                      className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
                    />
                  </div>

                  {cleanedUsernamePreview && isHrContactEnabled && (
                    <div className="flex items-center justify-between text-[11px] text-blue-900 bg-blue-50 px-2.5 py-1.5 rounded-lg border border-blue-200">
                      <span>
                        Button: <b>{hrDisplayName.trim() || '(no label)'}</b> → <code className="font-mono">https://t.me/{cleanedUsernamePreview}</code>
                      </span>
                      <a
                        href={`https://t.me/${cleanedUsernamePreview}`}
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold flex items-center gap-1 hover:underline text-blue-700"
                      >
                        <span>Test Link</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}

                  <div className="flex justify-end pt-1">
                    <button
                      type="submit"
                      disabled={isSavingHrContact || isInitialLoading}
                      className="px-4 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg font-medium text-xs shadow-xs transition disabled:opacity-50"
                    >
                      {isSavingHrContact ? 'Saving...' : 'Save HR Contact'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Test /start Welcome Message Section */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                <span className="font-bold text-slate-800 block text-[11px]">Test /start Welcome Message (English + 2 Buttons):</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={testChatId}
                    onChange={(e) => setTestChatId(e.target.value)}
                    placeholder="Enter Telegram Chat ID (e.g. 542109876)"
                    className="flex-1 px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono outline-none focus:ring-1 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const trimmed = testChatId.trim();
                      if (!trimmed) {
                        setFeedback({ type: 'error', message: 'Please enter a Telegram Chat ID to test.' });
                        return;
                      }
                      setIsLoading(true);
                      setFeedback(null);
                      try {
                        const headers = await getAuthHeaders(true);
                        const res = await fetch(getApiUrl('/api/telegram/test-welcome'), {
                          method: 'POST',
                          headers,
                          body: JSON.stringify({ chatId: trimmed }),
                        });
                        const d = await res.json();
                        if (!res.ok) {
                          throw new Error(d.error || 'Failed to send test message.');
                        }
                        if (d.sent) {
                          setFeedback({ type: 'success', message: `Test welcome sent to ${trimmed}! Telegram Message ID: ${d.telegramResponse?.result?.message_id}` });
                        } else {
                          setFeedback({ type: 'error', message: d.telegramResponse?.description || 'Failed to send test message.' });
                        }
                      } catch (e: any) {
                        setFeedback({ type: 'error', message: e?.message || 'Error testing welcome message' });
                      } finally {
                        setIsLoading(false);
                      }
                    }}
                    disabled={isLoading || !botUsername || isInitialLoading}
                    className="px-3 py-1.5 bg-slate-800 text-white hover:bg-slate-900 rounded-lg text-xs font-medium transition disabled:opacity-50"
                  >
                    Send Test
                  </button>
                </div>
              </div>

              {/* Quick Guide */}
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5 text-[11px] text-slate-600">
                <div className="font-bold text-slate-800 flex items-center gap-1.5 mb-1">
                  <HelpCircle className="w-3.5 h-3.5 text-blue-600" />
                  <span>How Employee Telegram Registration Works:</span>
                </div>
                <p>1. Employees open the Telegram bot and click <b>Start</b> (or send <code>/start</code>).</p>
                <p>2. The bot replies with the English welcome message and 2 buttons: <b>Copy ID</b> and your shared HR Contact button.</p>
                <p>3. HR registers this numeric Chat ID in Employee Directory under the employee profile.</p>
                <p>4. During Monthly Payroll, clicking <b>Send Salary to Telegram</b> delivers private statements directly.</p>
              </div>
            </>
          )}
        </div>

        {/* Footer - Always visible, fixed at bottom */}
        <div className="shrink-0 px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200 rounded-lg transition"
          >
            {t.close}
          </button>
        </div>

      </div>
    </div>
  );
};
