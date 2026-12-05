import React, { useEffect, useMemo, useState } from 'react';
import {
  Language,
  PayrollTaxSettings,
  SalaryTaxBracket,
  SocialSecurityMode,
  TaxCalculationMethod,
} from '../types';
import {
  DEFAULT_EXCHANGE_RATE_KHR,
  DEFAULT_SOCIAL_SECURITY_CONFIG,
  DEFAULT_TAX_BRACKETS,
  calculateSalaryTax,
  calculateSocialSecurity,
  cloneTaxBrackets,
  normalizePayrollTaxSettings,
  validatePayrollTaxSettings,
} from '../utils/payrollTaxEngine';
import { formatCurrencyDisplay } from '../utils/payrollCalculator';
import {
  AlertTriangle,
  ArrowRightLeft,
  Calculator,
  CheckCircle2,
  Landmark,
  Plus,
  RotateCcw,
  Save,
  Shield,
  Trash2,
} from 'lucide-react';

interface PayrollTaxSettingsViewProps {
  settings: PayrollTaxSettings;
  language: Language;
  canEdit: boolean;
  adminEmail: string;
  onSave: (nextSettings: PayrollTaxSettings) => Promise<PayrollTaxSettings>;
}

export const PayrollTaxSettingsView: React.FC<PayrollTaxSettingsViewProps> = ({
  settings,
  language,
  canEdit,
  onSave,
}) => {
  const [draft, setDraft] = useState<PayrollTaxSettings>(() =>
    normalizePayrollTaxSettings(settings)
  );
  const [exchangeRateInput, setExchangeRateInput] = useState<string>(
    String(settings.exchangeRateKhr || DEFAULT_EXCHANGE_RATE_KHR)
  );
  const [ssAmountInput, setSsAmountInput] = useState<string>(
    String(settings.socialSecurity?.amountUsd ?? DEFAULT_SOCIAL_SECURITY_CONFIG.amountUsd)
  );
  const [ssRateInput, setSsRateInput] = useState<string>(
    String(settings.socialSecurity?.ratePercent ?? 0)
  );
  const [previewSalaryUsd, setPreviewSalaryUsd] = useState<string>('600');
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  useEffect(() => {
    const normalized = normalizePayrollTaxSettings(settings);
    setDraft(normalized);
    setExchangeRateInput(String(normalized.exchangeRateKhr));
    setSsAmountInput(String(normalized.socialSecurity.amountUsd));
    setSsRateInput(String(normalized.socialSecurity.ratePercent));
  }, [settings]);

  const effectiveDraft = useMemo<PayrollTaxSettings>(() => {
    const parsedFx = Number(exchangeRateInput.replace(/,/g, '').trim());
    const parsedSsAmount = Number(ssAmountInput.replace(/[$,]/g, '').trim());
    const parsedSsRate = Number(ssRateInput.replace(/[%,]/g, '').trim());

    return {
      ...draft,
      exchangeRateKhr: Number.isFinite(parsedFx) ? parsedFx : 0,
      socialSecurity: {
        ...draft.socialSecurity,
        amountUsd: Number.isFinite(parsedSsAmount) ? parsedSsAmount : 0,
        ratePercent: Number.isFinite(parsedSsRate) ? parsedSsRate : 0,
      },
    };
  }, [draft, exchangeRateInput, ssAmountInput, ssRateInput]);

  const validation = useMemo(
    () => validatePayrollTaxSettings(effectiveDraft),
    [effectiveDraft]
  );

  const sampleUsd = useMemo(() => {
    const parsed = Number(previewSalaryUsd.replace(/[$,]/g, '').trim());
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }, [previewSalaryUsd]);

  const previewTax = useMemo(
    () => calculateSalaryTax(sampleUsd, effectiveDraft),
    [sampleUsd, effectiveDraft]
  );

  const previewSocialSecurity = useMemo(
    () => calculateSocialSecurity(sampleUsd, effectiveDraft.socialSecurity),
    [sampleUsd, effectiveDraft.socialSecurity]
  );

  const handleUpdateBracket = (
    id: string,
    field: 'minKhr' | 'maxKhr' | 'ratePercent',
    rawValue: string
  ) => {
    if (!canEdit) return;
    setFeedback(null);
    const cleaned = rawValue.replace(/,/g, '').trim();
    setDraft((prev) => ({
      ...prev,
      taxBrackets: prev.taxBrackets.map((b) => {
        if (b.id !== id) return b;
        if (field === 'maxKhr') {
          if (cleaned === '') return { ...b, maxKhr: null };
          const num = Number(cleaned);
          return { ...b, maxKhr: Number.isFinite(num) ? Math.max(0, Math.round(num)) : b.maxKhr };
        }
        if (field === 'minKhr') {
          const num = cleaned === '' ? 0 : Number(cleaned);
          return { ...b, minKhr: Number.isFinite(num) ? Math.max(0, Math.round(num)) : b.minKhr };
        }
        const num = cleaned === '' ? 0 : Number(cleaned);
        return {
          ...b,
          ratePercent: Number.isFinite(num) ? Math.max(0, Math.min(100, num)) : b.ratePercent,
        };
      }),
    }));
  };

  const handleAddBracket = () => {
    if (!canEdit) return;
    setFeedback(null);
    setDraft((prev) => {
      const sorted = [...prev.taxBrackets].sort((a, b) => a.minKhr - b.minKhr);
      const last = sorted[sorted.length - 1];
      let nextMin = 0;
      const updated = sorted.map((b, idx) => {
        if (idx === sorted.length - 1 && b.maxKhr === null) {
          const cap = Math.max(b.minKhr + 2_500_000, 15_000_000);
          nextMin = cap + 1;
          return { ...b, maxKhr: cap };
        }
        return b;
      });
      if (last && last.maxKhr !== null) {
        nextMin = last.maxKhr + 1;
      }
      const nextRate = last ? Math.min(100, last.ratePercent + 5) : 0;
      const newBracket: SalaryTaxBracket = {
        id: `bracket_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        minKhr: nextMin,
        maxKhr: null,
        ratePercent: nextRate,
      };
      return {
        ...prev,
        taxBrackets: [...updated, newBracket],
      };
    });
  };

  const handleRemoveBracket = (id: string) => {
    if (!canEdit) return;
    setFeedback(null);
    setDraft((prev) => ({
      ...prev,
      taxBrackets: prev.taxBrackets.filter((b) => b.id !== id),
    }));
  };

  const handleResetDefaultBrackets = () => {
    if (!canEdit) return;
    setFeedback(null);
    setDraft((prev) => ({
      ...prev,
      taxCalculationMethod: 'progressive_marginal',
      taxBrackets: cloneTaxBrackets(DEFAULT_TAX_BRACKETS),
    }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    if (!validation.valid) {
      setFeedback({ type: 'error', msg: validation.errors[0] });
      return;
    }

    setIsSaving(true);
    setFeedback(null);
    try {
      const sortedBrackets = [...effectiveDraft.taxBrackets].sort((a, b) => a.minKhr - b.minKhr);
      const saved = await onSave({
        ...effectiveDraft,
        taxBrackets: sortedBrackets,
      });
      setDraft(normalizePayrollTaxSettings(saved));
      setFeedback({
        type: 'success',
        msg:
          language === 'zh'
            ? '薪资税率、汇率与社保 (បសស) 全局默认设置已保存。历史及已确认薪资记录保持不变。'
            : 'Payroll Tax, Exchange Rate, and Social Security (បសស) defaults saved. Existing historical and confirmed payroll records remain unchanged.',
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to save payroll tax settings.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSave}
      data-testid="payroll-tax-settings-view"
      className="space-y-6"
    >
      {/* Header Banner */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 flex items-center justify-center text-blue-700 shrink-0">
              <Landmark className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                {language === 'zh'
                  ? '薪资税率与汇率设置'
                  : 'Payroll Tax & Exchange Rate Settings'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {language === 'zh'
                  ? '集中配置 USD/KHR 汇率、个人薪资税分级表与默认社保 (បសស) 扣款。修改全局默认值不会静默篡改历史薪资记录。'
                  : 'Configure global defaults for USD to KHR exchange rate, Salary Tax brackets, and Social Security (បសស). Individual employee overrides and historical records are always preserved.'}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {settings.updatedDate && (
            <span className="text-[11px] text-slate-500 font-mono">
              Last saved: {new Date(settings.updatedDate).toLocaleString()}
            </span>
          )}
          {canEdit && (
            <button
              type="submit"
              data-testid="save-tax-settings-btn"
              disabled={isSaving || !validation.valid}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-sm transition disabled:opacity-50"
            >
              <Save className="w-4 h-4" />
              <span>
                {isSaving
                  ? language === 'zh'
                    ? '保存中...'
                    : 'Saving...'
                  : language === 'zh'
                  ? '保存全局设置'
                  : 'Save Settings'}
              </span>
            </button>
          )}
        </div>
      </div>

      {!canEdit && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-4 py-3 rounded-xl text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            Read-only view: Only Super Administrators or admins granted Tax &amp; FX Settings permission can modify these defaults.
          </span>
        </div>
      )}

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          data-testid="tax-settings-feedback"
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
            feedback.type === 'error'
              ? 'bg-rose-50 border-rose-200 text-rose-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          )}
          <span>{feedback.msg}</span>
        </div>
      )}

      {!validation.valid && (
        <div
          role="alert"
          data-testid="tax-settings-validation-errors"
          className="px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs space-y-1"
        >
          <p className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>Please resolve configuration issues before saving:</span>
          </p>
          <ul className="list-disc pl-5 space-y-0.5">
            {validation.errors.map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* A. Exchange Rate Settings */}
        <section
          data-testid="section-exchange-rate"
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
                <ArrowRightLeft className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? 'A. 汇率设置 (USD → KHR)' : 'A. Exchange Rate Settings'}
                </h3>
                <p className="text-xs text-slate-500">
                  {language === 'zh'
                    ? '用于将美元应税薪资折算为柬埔寨瑞尔 (KHR) 以计算薪资税'
                    : 'Used to convert USD salary to KHR for salary tax calculation'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3">
            <label
              htmlFor="exchange-rate-khr-input"
              className="block text-xs font-semibold text-slate-700"
            >
              USD to KHR Exchange Rate
            </label>
            <div className="flex items-center gap-3">
              <div className="px-3 py-2.5 rounded-xl bg-slate-100 border border-slate-200 text-xs font-mono font-bold text-slate-700 whitespace-nowrap">
                1 USD =
              </div>
              <div className="relative flex-1">
                <input
                  id="exchange-rate-khr-input"
                  data-testid="exchange-rate-input"
                  type="number"
                  min="1"
                  step="1"
                  disabled={!canEdit}
                  value={exchangeRateInput}
                  onChange={(e) => {
                    setExchangeRateInput(e.target.value);
                    setFeedback(null);
                  }}
                  className="w-full px-3.5 py-2.5 pr-14 rounded-xl border border-slate-300 bg-white font-mono tabular-nums text-sm font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50 disabled:text-slate-500"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                  KHR
                </span>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] text-slate-600 space-y-1">
              <p>
                Active default:{' '}
                <strong className="font-mono text-slate-900">
                  1 USD = {effectiveDraft.exchangeRateKhr.toLocaleString('en-US')} KHR
                </strong>
              </p>
              <p>
                Each payroll record stores its own exchange rate snapshot. Changing this global rate applies to new payroll records and never silently recalculates historical or confirmed payroll records.
              </p>
            </div>
          </div>
        </section>

        {/* C. Social Security Settings (បសស) */}
        <section
          data-testid="section-social-security"
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-100">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-700 shrink-0">
                <Shield className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh'
                    ? 'B. 社保扣款设置 (បសស)'
                    : 'B. Social Security Settings (បសស)'}
                </h3>
                <p className="text-xs text-slate-500">
                  {language === 'zh'
                    ? '配置默认 បសស 扣款金额或比例，可针对单个员工调整或移除'
                    : 'Default Social Security deduction auto-applied to new payroll records'}
                </p>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
              <input
                type="checkbox"
                data-testid="toggle-social-security"
                disabled={!canEdit}
                checked={draft.socialSecurity.enabled}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({
                    ...prev,
                    socialSecurity: {
                      ...prev.socialSecurity,
                      enabled: e.target.checked,
                    },
                  }));
                }}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-xs font-semibold text-slate-700">
                {draft.socialSecurity.enabled ? 'Enabled' : 'Disabled'}
              </span>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="ss-label-input"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Deduction Display Name
              </label>
              <input
                id="ss-label-input"
                data-testid="ss-label-input"
                type="text"
                disabled={!canEdit}
                value={draft.socialSecurity.label}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({
                    ...prev,
                    socialSecurity: { ...prev.socialSecurity, label: e.target.value },
                  }));
                }}
                placeholder="បសស"
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
              />
            </div>

            <div>
              <label
                htmlFor="ss-mode-select"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Calculation Mode
              </label>
              <select
                id="ss-mode-select"
                data-testid="ss-mode-select"
                disabled={!canEdit}
                value={draft.socialSecurity.mode}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({
                    ...prev,
                    socialSecurity: {
                      ...prev.socialSecurity,
                      mode: e.target.value as SocialSecurityMode,
                    },
                  }));
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
              >
                <option value="fixed_usd">Fixed Amount (USD)</option>
                <option value="percentage">Percentage of Income (%)</option>
              </select>
            </div>
          </div>

          {draft.socialSecurity.mode === 'fixed_usd' ? (
            <div>
              <label
                htmlFor="ss-amount-input"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Default Social Security Deduction (USD)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-500">
                  $
                </span>
                <input
                  id="ss-amount-input"
                  data-testid="ss-amount-input"
                  type="number"
                  min="0"
                  step="0.01"
                  disabled={!canEdit}
                  value={ssAmountInput}
                  onChange={(e) => {
                    setSsAmountInput(e.target.value);
                    setFeedback(null);
                  }}
                  className="w-full pl-8 pr-4 py-2 rounded-xl border border-slate-300 bg-white font-mono tabular-nums text-xs font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
                />
              </div>
            </div>
          ) : (
            <div>
              <label
                htmlFor="ss-rate-input"
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                Default Social Security Rate (% of Total Income)
              </label>
              <div className="relative">
                <input
                  id="ss-rate-input"
                  data-testid="ss-rate-input"
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  disabled={!canEdit}
                  value={ssRateInput}
                  onChange={(e) => {
                    setSsRateInput(e.target.value);
                    setFeedback(null);
                  }}
                  className="w-full px-3.5 pr-9 py-2 rounded-xl border border-slate-300 bg-white font-mono tabular-nums text-xs font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
                />
                <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-500">
                  %
                </span>
              </div>
            </div>
          )}

          <p className="text-[11px] text-slate-500">
            When enabled, <strong className="text-slate-700">{effectiveDraft.socialSecurity.label || 'បសស'}</strong> is automatically included on new employee payroll records. HR can still edit, remove, or manually re-add it per employee without duplicating entries.
          </p>
        </section>
      </div>

      {/* B. Salary Tax Settings (Full Width) */}
      <section
        data-testid="section-salary-tax"
        className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
              <Calculator className="w-4 h-4" />
            </div>
            <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? 'C. 薪资税分级设置 (KHR)' : 'C. Salary Tax Settings'}
                </h3>
              <p className="text-xs text-slate-500">
                {language === 'zh'
                  ? '基于月度应税薪资 (KHR) 的累进税率表。税率仅在 CMS 员工薪资详情中显示，绝不显示于 Telegram 消息。'
                  : 'Monthly taxable salary (KHR) brackets. Applicable tax rate is displayed in CMS employee details only and never shown in Telegram messages.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                data-testid="toggle-salary-tax"
                disabled={!canEdit}
                checked={draft.salaryTaxEnabled}
                onChange={(e) => {
                  setFeedback(null);
                  setDraft((prev) => ({ ...prev, salaryTaxEnabled: e.target.checked }));
                }}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <span className="text-xs font-semibold text-slate-700">
                {draft.salaryTaxEnabled ? 'Salary Tax Enabled' : 'Salary Tax Disabled'}
              </span>
            </label>
          </div>
        </div>

        {/* Calculation Method Selector */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200/80">
          <div className="space-y-0.5">
            <label
              htmlFor="tax-method-select"
              className="text-xs font-bold text-slate-800 block"
            >
              Tax Calculation Method
            </label>
            <p className="text-[11px] text-slate-500">
              {draft.taxCalculationMethod === 'progressive_marginal'
                ? 'Cambodia GDT standard: each slice of monthly KHR salary is taxed at its marginal bracket rate (progressive).'
                : 'Flat bracket mode: entire taxable KHR salary is multiplied by the matching bracket rate.'}
            </p>
          </div>
          <select
            id="tax-method-select"
            data-testid="tax-method-select"
            disabled={!canEdit}
            value={draft.taxCalculationMethod}
            onChange={(e) => {
              setFeedback(null);
              setDraft((prev) => ({
                ...prev,
                taxCalculationMethod: e.target.value as TaxCalculationMethod,
              }));
            }}
            className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500 shrink-0 disabled:bg-slate-100"
          >
            <option value="progressive_marginal">
              Progressive Marginal Brackets (Cambodia Standard)
            </option>
            <option value="flat_bracket">Flat Matching Bracket Rate</option>
          </select>
        </div>

        {/* Tax Brackets Table */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
              Monthly Taxable Salary Brackets (KHR)
            </span>
            {canEdit && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="reset-default-brackets-btn"
                  onClick={handleResetDefaultBrackets}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset Defaults</span>
                </button>
                <button
                  type="button"
                  data-testid="add-tax-bracket-btn"
                  onClick={handleAddBracket}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Bracket</span>
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs border-collapse" data-testid="tax-brackets-table">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-600">
                  <th className="py-2.5 px-4 w-12">#</th>
                  <th className="py-2.5 px-4">Min Salary (KHR)</th>
                  <th className="py-2.5 px-4">Max Salary (KHR)</th>
                  <th className="py-2.5 px-4 w-36">Tax Rate (%)</th>
                  <th className="py-2.5 px-4">Display Range</th>
                  {canEdit && <th className="py-2.5 px-4 w-16 text-right">Remove</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {draft.taxBrackets.map((bracket, index) => (
                  <tr key={bracket.id} data-testid={`tax-bracket-row-${index}`} className="hover:bg-slate-50/50">
                    <td className="py-2.5 px-4 font-mono text-slate-500">{index + 1}</td>
                    <td className="py-2.5 px-4">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        aria-label={`Bracket ${index + 1} Min KHR`}
                        data-testid={`bracket-min-${index}`}
                        disabled={!canEdit}
                        value={bracket.minKhr}
                        onChange={(e) =>
                          handleUpdateBracket(bracket.id, 'minKhr', e.target.value)
                        }
                        className="w-full max-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono tabular-nums text-xs text-slate-900 bg-white outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
                      />
                    </td>
                    <td className="py-2.5 px-4">
                      <input
                        type="number"
                        min="0"
                        step="1"
                        aria-label={`Bracket ${index + 1} Max KHR`}
                        data-testid={`bracket-max-${index}`}
                        disabled={!canEdit}
                        value={bracket.maxKhr === null ? '' : bracket.maxKhr}
                        placeholder="Above (No limit)"
                        onChange={(e) =>
                          handleUpdateBracket(bracket.id, 'maxKhr', e.target.value)
                        }
                        className="w-full max-w-[180px] px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono tabular-nums text-xs text-slate-900 bg-white outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50 placeholder:text-slate-400 placeholder:font-sans"
                      />
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="relative max-w-[110px]">
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.5"
                          aria-label={`Bracket ${index + 1} Tax Rate`}
                          data-testid={`bracket-rate-${index}`}
                          disabled={!canEdit}
                          value={bracket.ratePercent}
                          onChange={(e) =>
                            handleUpdateBracket(bracket.id, 'ratePercent', e.target.value)
                          }
                          className="w-full px-2.5 pr-7 py-1.5 rounded-lg border border-slate-300 font-mono tabular-nums text-xs font-bold text-slate-900 bg-white outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-slate-50"
                        />
                        <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 font-mono">
                          %
                        </span>
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {bracket.maxKhr === null
                        ? `Above ${(Math.max(0, bracket.minKhr - 1)).toLocaleString('en-US')} KHR`
                        : `${bracket.minKhr.toLocaleString('en-US')} – ${bracket.maxKhr.toLocaleString('en-US')} KHR`}
                    </td>
                    {canEdit && (
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          data-testid={`remove-bracket-${index}`}
                          aria-label={`Remove bracket ${index + 1}`}
                          disabled={draft.taxBrackets.length <= 1}
                          onClick={() => handleRemoveBracket(bracket.id)}
                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition disabled:opacity-30 disabled:cursor-not-allowed"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Live Calculation Simulator */}
        <div
          data-testid="tax-preview-simulator"
          className="p-4 rounded-xl bg-blue-50/60 border border-blue-200/80 grid grid-cols-1 md:grid-cols-4 gap-4 items-center"
        >
          <div>
            <label
              htmlFor="sample-salary-usd-input"
              className="block text-[11px] font-bold text-blue-900 mb-1"
            >
              Test Monthly Salary (USD)
            </label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-500">
                $
              </span>
              <input
                id="sample-salary-usd-input"
                data-testid="sample-salary-usd-input"
                type="number"
                min="0"
                step="10"
                value={previewSalaryUsd}
                onChange={(e) => setPreviewSalaryUsd(e.target.value)}
                className="w-full pl-7 pr-3 py-1.5 rounded-lg border border-blue-300 bg-white font-mono tabular-nums text-xs font-bold text-slate-900 outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          <div>
            <span className="block text-[11px] text-slate-500">Converted Taxable Salary</span>
            <span
              data-testid="preview-taxable-khr"
              className="text-sm font-mono tabular-nums font-bold text-slate-900"
            >
              {previewTax.taxableKhr.toLocaleString('en-US')} KHR
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-slate-500">
              Salary Tax (CMS Rate:{' '}
              <strong data-testid="preview-tax-rate" className="text-blue-800">
                {effectiveDraft.salaryTaxEnabled ? previewTax.rateDisplay : 'Disabled'}
              </strong>
              )
            </span>
            <span
              data-testid="preview-tax-usd"
              className="text-sm font-mono tabular-nums font-bold text-rose-700"
            >
              {formatCurrencyDisplay(previewTax.taxUsd)}
            </span>
          </div>

          <div>
            <span className="block text-[11px] text-slate-500">
              Default {previewSocialSecurity.label} ({previewSocialSecurity.rateDisplay})
            </span>
            <span
              data-testid="preview-ss-usd"
              className="text-sm font-mono tabular-nums font-bold text-indigo-700"
            >
              {formatCurrencyDisplay(previewSocialSecurity.amountUsd)}
            </span>
          </div>
        </div>
      </section>
    </form>
  );
};
