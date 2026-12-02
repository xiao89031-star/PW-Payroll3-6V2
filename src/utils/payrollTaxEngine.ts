import {
  CustomSalaryItem,
  Employee,
  PayrollRecord,
  PayrollTaxSettings,
  PayrollTaxSnapshot,
  SalaryTaxBracket,
  SocialSecurityConfig,
  TaxCalculationMethod,
} from '../types';
import {
  PAYROLL_KEYS,
  SalaryFieldsMap,
  calculatePayrollBreakdown,
  parseNumericValue,
  resolveSalaryFieldValue,
  roundCurrency,
} from './payrollCalculator';

export const DEFAULT_EXCHANGE_RATE_KHR = 4000;
export const DEFAULT_SALARY_TAX_LABEL = 'Salary Tax';
export const DEFAULT_SOCIAL_SECURITY_LABEL = 'បសស';

export const DEFAULT_TAX_BRACKETS: SalaryTaxBracket[] = [
  { id: 'bracket_0', minKhr: 0, maxKhr: 1_500_000, ratePercent: 0 },
  { id: 'bracket_5', minKhr: 1_500_001, maxKhr: 2_000_000, ratePercent: 5 },
  { id: 'bracket_10', minKhr: 2_000_001, maxKhr: 8_500_000, ratePercent: 10 },
  { id: 'bracket_15', minKhr: 8_500_001, maxKhr: 12_500_000, ratePercent: 15 },
  { id: 'bracket_20', minKhr: 12_500_001, maxKhr: null, ratePercent: 20 },
];

export const DEFAULT_SOCIAL_SECURITY_CONFIG: SocialSecurityConfig = {
  enabled: true,
  label: DEFAULT_SOCIAL_SECURITY_LABEL,
  mode: 'fixed_usd',
  amountUsd: 6,
  ratePercent: 0,
};

export const DEFAULT_PAYROLL_TAX_SETTINGS: PayrollTaxSettings = {
  id: 'payrollTaxSettings',
  exchangeRateKhr: DEFAULT_EXCHANGE_RATE_KHR,
  salaryTaxEnabled: true,
  taxCalculationMethod: 'progressive_marginal',
  taxBrackets: DEFAULT_TAX_BRACKETS.map((b) => ({ ...b })),
  socialSecurity: { ...DEFAULT_SOCIAL_SECURITY_CONFIG },
};

export interface SalaryTaxCalculationResult {
  taxableUsd: number;
  taxableKhr: number;
  exchangeRateKhr: number;
  taxKhr: number;
  taxUsd: number;
  applicableRatePercent: number;
  rateDisplay: string;
  matchedBracket: SalaryTaxBracket | null;
  calculationMethod: TaxCalculationMethod;
}

export interface SocialSecurityCalculationResult {
  enabled: boolean;
  label: string;
  amountUsd: number;
  rateDisplay: string;
}

export interface TaxSettingsValidationResult {
  valid: boolean;
  errors: string[];
}

export function cloneTaxBrackets(brackets: SalaryTaxBracket[]): SalaryTaxBracket[] {
  return brackets.map((b) => ({
    id: b.id,
    minKhr: b.minKhr,
    maxKhr: b.maxKhr === null || b.maxKhr === undefined ? null : b.maxKhr,
    ratePercent: b.ratePercent,
  }));
}

export function normalizePayrollTaxSettings(
  raw?: Partial<PayrollTaxSettings> | null
): PayrollTaxSettings {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_PAYROLL_TAX_SETTINGS,
      taxBrackets: cloneTaxBrackets(DEFAULT_TAX_BRACKETS),
      socialSecurity: { ...DEFAULT_SOCIAL_SECURITY_CONFIG },
    };
  }

  const exchangeRateKhr =
    typeof raw.exchangeRateKhr === 'number' &&
    Number.isFinite(raw.exchangeRateKhr) &&
    raw.exchangeRateKhr > 0
      ? raw.exchangeRateKhr
      : DEFAULT_EXCHANGE_RATE_KHR;

  const salaryTaxEnabled =
    typeof raw.salaryTaxEnabled === 'boolean' ? raw.salaryTaxEnabled : true;

  const taxCalculationMethod: TaxCalculationMethod =
    raw.taxCalculationMethod === 'flat_bracket' ? 'flat_bracket' : 'progressive_marginal';

  const rawBrackets = Array.isArray(raw.taxBrackets) && raw.taxBrackets.length > 0
    ? raw.taxBrackets
    : DEFAULT_TAX_BRACKETS;

  const taxBrackets: SalaryTaxBracket[] = rawBrackets.map((b, idx) => ({
    id: typeof b?.id === 'string' && b.id.trim() ? b.id.trim() : `bracket_${idx}`,
    minKhr:
      typeof b?.minKhr === 'number' && Number.isFinite(b.minKhr) && b.minKhr >= 0
        ? Math.round(b.minKhr)
        : 0,
    maxKhr:
      b?.maxKhr === null || b?.maxKhr === undefined
        ? null
        : typeof b.maxKhr === 'number' && Number.isFinite(b.maxKhr)
        ? Math.round(b.maxKhr)
        : null,
    ratePercent:
      typeof b?.ratePercent === 'number' && Number.isFinite(b.ratePercent) && b.ratePercent >= 0
        ? Math.round(b.ratePercent * 100) / 100
        : 0,
  }));

  const rawSs = raw.socialSecurity;
  const socialSecurity: SocialSecurityConfig = {
    enabled:
      typeof rawSs?.enabled === 'boolean' ? rawSs.enabled : DEFAULT_SOCIAL_SECURITY_CONFIG.enabled,
    label:
      typeof rawSs?.label === 'string' && rawSs.label.trim()
        ? rawSs.label.trim()
        : DEFAULT_SOCIAL_SECURITY_LABEL,
    mode: rawSs?.mode === 'percentage' ? 'percentage' : 'fixed_usd',
    amountUsd:
      typeof rawSs?.amountUsd === 'number' && Number.isFinite(rawSs.amountUsd) && rawSs.amountUsd >= 0
        ? roundCurrency(rawSs.amountUsd)
        : DEFAULT_SOCIAL_SECURITY_CONFIG.amountUsd,
    ratePercent:
      typeof rawSs?.ratePercent === 'number' &&
      Number.isFinite(rawSs.ratePercent) &&
      rawSs.ratePercent >= 0
        ? Math.round(rawSs.ratePercent * 100) / 100
        : 0,
  };

  return {
    id: raw.id || 'payrollTaxSettings',
    exchangeRateKhr,
    salaryTaxEnabled,
    taxCalculationMethod,
    taxBrackets,
    socialSecurity,
    updatedDate: raw.updatedDate,
    updatedBy: raw.updatedBy,
  };
}

export function validatePayrollTaxSettings(
  settings: PayrollTaxSettings
): TaxSettingsValidationResult {
  const errors: string[] = [];

  if (!Number.isFinite(settings.exchangeRateKhr) || settings.exchangeRateKhr <= 0) {
    errors.push('Exchange rate (USD to KHR) must be greater than 0.');
  }

  if (settings.salaryTaxEnabled) {
    if (!Array.isArray(settings.taxBrackets) || settings.taxBrackets.length === 0) {
      errors.push('At least one salary tax bracket is required when Salary Tax is enabled.');
    } else {
      const sorted = [...settings.taxBrackets].sort((a, b) => a.minKhr - b.minKhr);
      for (let i = 0; i < sorted.length; i++) {
        const b = sorted[i];
        const rowNum = i + 1;
        if (!Number.isFinite(b.minKhr) || b.minKhr < 0) {
          errors.push(`Bracket #${rowNum}: Minimum KHR must be 0 or greater.`);
        }
        if (b.maxKhr !== null) {
          if (!Number.isFinite(b.maxKhr) || b.maxKhr <= b.minKhr) {
            errors.push(`Bracket #${rowNum}: Maximum KHR must be greater than Minimum KHR.`);
          }
        } else if (i !== sorted.length - 1) {
          errors.push(`Bracket #${rowNum}: Only the highest bracket can be open-ended (Above).`);
        }
        if (!Number.isFinite(b.ratePercent) || b.ratePercent < 0 || b.ratePercent > 100) {
          errors.push(`Bracket #${rowNum}: Tax rate must be between 0% and 100%.`);
        }
        if (i > 0) {
          const prev = sorted[i - 1];
          if (prev.maxKhr !== null && b.minKhr <= prev.maxKhr) {
            errors.push(
              `Bracket #${rowNum}: Minimum KHR (${b.minKhr.toLocaleString()}) overlaps with previous bracket max (${prev.maxKhr.toLocaleString()}).`
            );
          }
        }
      }
    }
  }

  if (!settings.socialSecurity.label || !settings.socialSecurity.label.trim()) {
    errors.push('Social Security deduction label is required.');
  }
  if (settings.socialSecurity.mode === 'fixed_usd') {
    if (!Number.isFinite(settings.socialSecurity.amountUsd) || settings.socialSecurity.amountUsd < 0) {
      errors.push('Social Security fixed amount (USD) must be 0 or greater.');
    }
  } else {
    if (
      !Number.isFinite(settings.socialSecurity.ratePercent) ||
      settings.socialSecurity.ratePercent < 0 ||
      settings.socialSecurity.ratePercent > 100
    ) {
      errors.push('Social Security percentage rate must be between 0% and 100%.');
    }
  }

  return { valid: errors.length === 0, errors };
}

export function formatTaxRateDisplay(ratePercent: number): string {
  const clean = Math.round(ratePercent * 100) / 100;
  return `${clean}%`;
}

/**
 * Calculates Salary Tax in KHR and USD using the configured exchange rate, brackets,
 * and calculation method (default: Cambodia progressive marginal brackets).
 */
export function calculateSalaryTax(
  taxableUsd: number,
  settings: Pick<
    PayrollTaxSettings,
    'exchangeRateKhr' | 'salaryTaxEnabled' | 'taxCalculationMethod' | 'taxBrackets'
  >
): SalaryTaxCalculationResult {
  const safeUsd = Number.isFinite(taxableUsd) && taxableUsd > 0 ? taxableUsd : 0;
  const exchangeRateKhr =
    Number.isFinite(settings.exchangeRateKhr) && settings.exchangeRateKhr > 0
      ? settings.exchangeRateKhr
      : DEFAULT_EXCHANGE_RATE_KHR;
  const taxableKhr = Math.round(safeUsd * exchangeRateKhr * 100) / 100;
  const method: TaxCalculationMethod =
    settings.taxCalculationMethod === 'flat_bracket' ? 'flat_bracket' : 'progressive_marginal';

  if (!settings.salaryTaxEnabled || safeUsd <= 0 || !settings.taxBrackets?.length) {
    return {
      taxableUsd: roundCurrency(safeUsd),
      taxableKhr,
      exchangeRateKhr,
      taxKhr: 0,
      taxUsd: 0,
      applicableRatePercent: 0,
      rateDisplay: '0%',
      matchedBracket: null,
      calculationMethod: method,
    };
  }

  const sortedBrackets = [...settings.taxBrackets].sort((a, b) => a.minKhr - b.minKhr);

  if (method === 'flat_bracket') {
    let matched: SalaryTaxBracket | null = sortedBrackets[0] || null;
    for (let i = 0; i < sortedBrackets.length; i++) {
      const b = sortedBrackets[i];
      const prevMax = i > 0 ? sortedBrackets[i - 1].maxKhr : null;
      const lower = i === 0 ? Math.max(0, b.minKhr) : prevMax !== null ? prevMax : Math.max(0, b.minKhr - 1);
      const meetsLower = i === 0 ? taxableKhr >= lower : taxableKhr > lower;
      const meetsUpper = b.maxKhr === null || taxableKhr <= b.maxKhr;
      if (meetsLower && meetsUpper) {
        matched = b;
        break;
      }
      if (meetsLower && b.maxKhr !== null && taxableKhr > b.maxKhr) {
        matched = b;
      }
    }
    const rate = matched ? matched.ratePercent : 0;
    const taxKhr = taxableKhr * (rate / 100);
    const taxUsd = roundCurrency(taxKhr / exchangeRateKhr);
    return {
      taxableUsd: roundCurrency(safeUsd),
      taxableKhr,
      exchangeRateKhr,
      taxKhr: Math.round(taxKhr * 100) / 100,
      taxUsd,
      applicableRatePercent: rate,
      rateDisplay: formatTaxRateDisplay(rate),
      matchedBracket: matched,
      calculationMethod: method,
    };
  }

  // Progressive Marginal Bracket Calculation (Cambodia GDT Tax on Salary standard)
  let totalTaxKhr = 0;
  let matchedBracket: SalaryTaxBracket | null = sortedBrackets[0] || null;

  for (let i = 0; i < sortedBrackets.length; i++) {
    const b = sortedBrackets[i];
    const prevMax = i > 0 ? sortedBrackets[i - 1].maxKhr : null;
    // Handle inclusive integer KHR ranges (e.g. 0–1,500,000 then 1,500,001–2,000,000 => width 500,000)
    const lowerBound =
      i === 0 ? Math.max(0, b.minKhr) : prevMax !== null ? prevMax : Math.max(0, b.minKhr - 1);
    const upperBound = b.maxKhr;

    if (i === 0 && taxableKhr >= lowerBound) {
      matchedBracket = b;
    }

    if (taxableKhr > lowerBound) {
      matchedBracket = b;
      const sliceTop = upperBound !== null ? Math.min(taxableKhr, upperBound) : taxableKhr;
      const taxableSliceKhr = Math.max(0, sliceTop - lowerBound);
      totalTaxKhr += taxableSliceKhr * (b.ratePercent / 100);
    }
  }

  const applicableRatePercent = matchedBracket ? matchedBracket.ratePercent : 0;
  const taxUsd = roundCurrency(totalTaxKhr / exchangeRateKhr);

  return {
    taxableUsd: roundCurrency(safeUsd),
    taxableKhr,
    exchangeRateKhr,
    taxKhr: Math.round(totalTaxKhr * 100) / 100,
    taxUsd,
    applicableRatePercent,
    rateDisplay: formatTaxRateDisplay(applicableRatePercent),
    matchedBracket,
    calculationMethod: method,
  };
}

/**
 * Calculates default Social Security (បសស) deduction in USD.
 */
export function calculateSocialSecurity(
  taxableUsd: number,
  config: SocialSecurityConfig
): SocialSecurityCalculationResult {
  const label = config.label?.trim() || DEFAULT_SOCIAL_SECURITY_LABEL;
  if (!config.enabled) {
    return { enabled: false, label, amountUsd: 0, rateDisplay: 'Disabled' };
  }
  if (config.mode === 'percentage') {
    const safeUsd = Number.isFinite(taxableUsd) && taxableUsd > 0 ? taxableUsd : 0;
    const rate = Math.max(0, config.ratePercent || 0);
    return {
      enabled: true,
      label,
      amountUsd: roundCurrency((safeUsd * rate) / 100),
      rateDisplay: formatTaxRateDisplay(rate),
    };
  }
  const fixedAmount = roundCurrency(Math.max(0, config.amountUsd || 0));
  return {
    enabled: true,
    label,
    amountUsd: fixedAmount,
    rateDisplay: 'Fixed',
  };
}

export function isSalaryTaxDeductionItem(item: CustomSalaryItem): boolean {
  return item.systemType === 'salary_tax';
}

export function isSocialSecurityDeductionItem(item: CustomSalaryItem): boolean {
  return item.systemType === 'social_security';
}

export function hasLegacySalaryTaxField(fields?: SalaryFieldsMap): boolean {
  const val = parseNumericValue(resolveSalaryFieldValue(fields, PAYROLL_KEYS.SALARY_TAX));
  return val !== null && val > 0;
}

export function hasLegacySocialSecurityField(fields?: SalaryFieldsMap): boolean {
  const val = parseNumericValue(
    resolveSalaryFieldValue(fields, PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION)
  );
  return val !== null && val > 0;
}

export function buildTaxSnapshotFromGlobal(
  globalSettings: PayrollTaxSettings,
  nowIso = new Date().toISOString()
): PayrollTaxSnapshot {
  const clean = normalizePayrollTaxSettings(globalSettings);
  return {
    exchangeRateKhr: clean.exchangeRateKhr,
    salaryTaxEnabled: clean.salaryTaxEnabled,
    taxCalculationMethod: clean.taxCalculationMethod,
    taxBrackets: cloneTaxBrackets(clean.taxBrackets),
    socialSecurity: { ...clean.socialSecurity },
    appliedTaxRatePercent: null,
    taxableIncomeKhr: 0,
    taxOverridden: false,
    taxRemoved: false,
    socialSecurityOverridden: false,
    socialSecurityRemoved: false,
    snapshotAt: nowIso,
  };
}

export function sanitizePayrollTaxSnapshot(
  raw: unknown
): PayrollTaxSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Partial<PayrollTaxSnapshot>;
  const normalized = normalizePayrollTaxSettings(obj);
  return {
    exchangeRateKhr: normalized.exchangeRateKhr,
    salaryTaxEnabled: normalized.salaryTaxEnabled,
    taxCalculationMethod: normalized.taxCalculationMethod,
    taxBrackets: normalized.taxBrackets,
    socialSecurity: normalized.socialSecurity,
    appliedTaxRatePercent:
      typeof obj.appliedTaxRatePercent === 'number' && Number.isFinite(obj.appliedTaxRatePercent)
        ? obj.appliedTaxRatePercent
        : null,
    taxableIncomeKhr:
      typeof obj.taxableIncomeKhr === 'number' && Number.isFinite(obj.taxableIncomeKhr)
        ? obj.taxableIncomeKhr
        : undefined,
    taxOverridden: Boolean(obj.taxOverridden),
    taxRemoved: Boolean(obj.taxRemoved),
    socialSecurityOverridden: Boolean(obj.socialSecurityOverridden),
    socialSecurityRemoved: Boolean(obj.socialSecurityRemoved),
    snapshotAt: typeof obj.snapshotAt === 'string' ? obj.snapshotAt : undefined,
  };
}

/**
 * Ensures at most one managed salary_tax item and one managed social_security item exist.
 */
export function deduplicateSystemDeductions(
  items: CustomSalaryItem[],
  salaryFields?: SalaryFieldsMap
): CustomSalaryItem[] {
  const hasLegacyTax = hasLegacySalaryTaxField(salaryFields);
  const hasLegacyNssf = hasLegacySocialSecurityField(salaryFields);
  let seenTax = false;
  let seenNssf = false;

  const result: CustomSalaryItem[] = [];
  for (const item of items) {
    if (isSalaryTaxDeductionItem(item)) {
      if (hasLegacyTax || seenTax) continue;
      seenTax = true;
    } else if (isSocialSecurityDeductionItem(item)) {
      if (hasLegacyNssf || seenNssf) continue;
      seenNssf = true;
    }
    result.push(item);
  }
  return result;
}

/**
 * Applies global Payroll Tax & Social Security settings as defaults when initializing
 * a NEW payroll record (or explicitly applying defaults to an uncustomized pending record).
 *
 * Hard Guarantees:
 * - Confirmed / locked records are NEVER modified.
 * - Existing records that already have a taxSnapshot keep their snapshot (global setting changes
 *   never silently recalculate historical records).
 * - Never duplicates Salary Tax or Social Security if already present in customDeductions or legacy salaryFields.
 * - Respects taxRemoved / taxOverridden / socialSecurityRemoved / socialSecurityOverridden flags.
 */
export function applyDefaultTaxAndSocialSecurityToRecord(
  record: PayrollRecord,
  globalSettings: PayrollTaxSettings,
  options?: {
    employee?: Partial<Employee>;
    nowIso?: string;
    forceRefreshPendingSnapshot?: boolean;
  }
): PayrollRecord {
  const isLocked =
    record.confirmationStatus === 'confirmed' || record.confirmationStatus === 'locked';
  if (isLocked) {
    return record;
  }

  const nowIso = options?.nowIso || new Date().toISOString();
  const hasExistingSnapshot = Boolean(record.taxSnapshot);

  // Historical/previously snapshotted records retain their frozen settings unless explicitly refreshed
  if (hasExistingSnapshot && !options?.forceRefreshPendingSnapshot) {
    return record;
  }

  const snapshot: PayrollTaxSnapshot = hasExistingSnapshot && record.taxSnapshot
    ? {
        ...buildTaxSnapshotFromGlobal(globalSettings, nowIso),
        taxOverridden: Boolean(record.taxSnapshot.taxOverridden),
        taxRemoved: Boolean(record.taxSnapshot.taxRemoved),
        socialSecurityOverridden: Boolean(record.taxSnapshot.socialSecurityOverridden),
        socialSecurityRemoved: Boolean(record.taxSnapshot.socialSecurityRemoved),
      }
    : buildTaxSnapshotFromGlobal(globalSettings, nowIso);

  const baseCalc = calculatePayrollBreakdown(record.salaryFields, {
    employee: options?.employee,
    customAllowances: record.customAllowances,
    customDeductions: record.customDeductions,
    overtimeRecords: record.overtimeRecords,
    forceCalculateTotals: true,
  });

  if (baseCalc.calculationBlocked) {
    return {
      ...record,
      taxSnapshot: snapshot,
    };
  }

  const totalIncomeUsd = baseCalc.totalIncome;
  let nextDeductions = deduplicateSystemDeductions(
    [...(record.customDeductions || [])],
    record.salaryFields
  );

  const hasLegacyTax = hasLegacySalaryTaxField(record.salaryFields);
  const hasLegacyNssf = hasLegacySocialSecurityField(record.salaryFields);
  const existingTaxIdx = nextDeductions.findIndex(isSalaryTaxDeductionItem);
  const existingNssfIdx = nextDeductions.findIndex(isSocialSecurityDeductionItem);

  // 1. Salary Tax default
  const taxResult = calculateSalaryTax(totalIncomeUsd, snapshot);
  snapshot.appliedTaxRatePercent = snapshot.salaryTaxEnabled
    ? taxResult.applicableRatePercent
    : null;
  snapshot.taxableIncomeKhr = taxResult.taxableKhr;

  if (
    snapshot.salaryTaxEnabled &&
    !snapshot.taxRemoved &&
    !snapshot.taxOverridden &&
    !hasLegacyTax
  ) {
    if (existingTaxIdx >= 0) {
      if (!nextDeductions[existingTaxIdx].isManualOverride) {
        nextDeductions[existingTaxIdx] = {
          ...nextDeductions[existingTaxIdx],
          amount: taxResult.taxUsd,
          rateDisplay: taxResult.rateDisplay,
          updatedAt: nowIso,
        };
      }
    } else {
      nextDeductions.push({
        id: `deduct_tax_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: DEFAULT_SALARY_TAX_LABEL,
        amount: taxResult.taxUsd,
        systemType: 'salary_tax',
        rateDisplay: taxResult.rateDisplay,
        isManualOverride: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  // 2. Social Security (បសស) default
  const ssResult = calculateSocialSecurity(totalIncomeUsd, snapshot.socialSecurity);
  if (
    snapshot.socialSecurity.enabled &&
    !snapshot.socialSecurityRemoved &&
    !snapshot.socialSecurityOverridden &&
    !hasLegacyNssf
  ) {
    if (existingNssfIdx >= 0) {
      if (!nextDeductions[existingNssfIdx].isManualOverride) {
        nextDeductions[existingNssfIdx] = {
          ...nextDeductions[existingNssfIdx],
          label: ssResult.label,
          amount: ssResult.amountUsd,
          rateDisplay: ssResult.rateDisplay,
          updatedAt: nowIso,
        };
      }
    } else {
      nextDeductions.push({
        id: `deduct_nssf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: ssResult.label,
        amount: ssResult.amountUsd,
        systemType: 'social_security',
        rateDisplay: ssResult.rateDisplay,
        isManualOverride: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  nextDeductions = deduplicateSystemDeductions(nextDeductions, record.salaryFields);

  const finalCalc = calculatePayrollBreakdown(record.salaryFields, {
    employee: options?.employee,
    customAllowances: record.customAllowances,
    customDeductions: nextDeductions,
    overtimeRecords: record.overtimeRecords,
    forceCalculateTotals: true,
  });

  return {
    ...record,
    netSalary: finalCalc.netSalary,
    salaryFields: finalCalc.salaryFields,
    customAllowances: finalCalc.customAllowances,
    customDeductions: finalCalc.customDeductions,
    overtimeRecords: finalCalc.overtimeRecords,
    taxSnapshot: snapshot,
  };
}

/**
 * Recalculates non-overridden auto Salary Tax and percentage Social Security items
 * when an employee's income changes in the CMS drawer, strictly using the record's own snapshot
 * (never silently adopting changed global settings onto existing records).
 */
export function syncAutoDeductionsOnIncomeChange(params: {
  totalIncomeUsd: number;
  customDeductions: CustomSalaryItem[];
  taxSnapshot?: PayrollTaxSnapshot;
  salaryFields?: SalaryFieldsMap;
  nowIso?: string;
}): {
  customDeductions: CustomSalaryItem[];
  taxSnapshot?: PayrollTaxSnapshot;
} {
  const { totalIncomeUsd, customDeductions, taxSnapshot, salaryFields } = params;
  if (!taxSnapshot) {
    return { customDeductions, taxSnapshot };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const hasLegacyTax = hasLegacySalaryTaxField(salaryFields);
  const hasLegacyNssf = hasLegacySocialSecurityField(salaryFields);
  const taxResult = calculateSalaryTax(totalIncomeUsd, taxSnapshot);
  const ssResult = calculateSocialSecurity(totalIncomeUsd, taxSnapshot.socialSecurity);

  const nextSnapshot: PayrollTaxSnapshot = {
    ...taxSnapshot,
    appliedTaxRatePercent: taxSnapshot.salaryTaxEnabled
      ? taxResult.applicableRatePercent
      : taxSnapshot.appliedTaxRatePercent,
    taxableIncomeKhr: taxResult.taxableKhr,
  };

  const nextDeductions = customDeductions.map((item) => {
    if (
      isSalaryTaxDeductionItem(item) &&
      !taxSnapshot.taxOverridden &&
      !taxSnapshot.taxRemoved &&
      !item.isManualOverride &&
      !hasLegacyTax
    ) {
      return {
        ...item,
        amount: taxResult.taxUsd,
        rateDisplay: taxResult.rateDisplay,
        updatedAt: nowIso,
      };
    }
    if (
      isSocialSecurityDeductionItem(item) &&
      !taxSnapshot.socialSecurityOverridden &&
      !taxSnapshot.socialSecurityRemoved &&
      !item.isManualOverride &&
      !hasLegacyNssf &&
      taxSnapshot.socialSecurity.mode === 'percentage'
    ) {
      return {
        ...item,
        amount: ssResult.amountUsd,
        rateDisplay: ssResult.rateDisplay,
        updatedAt: nowIso,
      };
    }
    return item;
  });

  return {
    customDeductions: deduplicateSystemDeductions(nextDeductions, salaryFields),
    taxSnapshot: nextSnapshot,
  };
}

/**
 * Helper to manually re-add Salary Tax to an employee's record without duplicating.
 */
export function buildManualOrAutoSalaryTaxItem(params: {
  totalIncomeUsd: number;
  settings: PayrollTaxSettings | PayrollTaxSnapshot;
  existingDeductions: CustomSalaryItem[];
  salaryFields?: SalaryFieldsMap;
  nowIso?: string;
}): { item?: CustomSalaryItem; taxResult: SalaryTaxCalculationResult; duplicateError?: string } {
  const { totalIncomeUsd, settings, existingDeductions, salaryFields } = params;
  const nowIso = params.nowIso || new Date().toISOString();
  const taxResult = calculateSalaryTax(totalIncomeUsd, settings);

  if (
    hasLegacySalaryTaxField(salaryFields) ||
    existingDeductions.some(isSalaryTaxDeductionItem)
  ) {
    return {
      taxResult,
      duplicateError: 'Salary Tax deduction already exists on this payroll record.',
    };
  }

  return {
    taxResult,
    item: {
      id: `deduct_tax_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: DEFAULT_SALARY_TAX_LABEL,
      amount: taxResult.taxUsd,
      systemType: 'salary_tax',
      rateDisplay: taxResult.rateDisplay,
      isManualOverride: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}

/**
 * Helper to manually re-add Social Security (បសស) to an employee's record without duplicating.
 */
export function buildManualOrAutoSocialSecurityItem(params: {
  totalIncomeUsd: number;
  config: SocialSecurityConfig;
  existingDeductions: CustomSalaryItem[];
  salaryFields?: SalaryFieldsMap;
  nowIso?: string;
}): { item?: CustomSalaryItem; ssResult: SocialSecurityCalculationResult; duplicateError?: string } {
  const { totalIncomeUsd, config, existingDeductions, salaryFields } = params;
  const nowIso = params.nowIso || new Date().toISOString();
  // When HR explicitly clicks "+ Add បសស", calculate using configured amount/rate even if global auto-default is disabled
  const effectiveConfig: SocialSecurityConfig = { ...config, enabled: true };
  const ssResult = calculateSocialSecurity(totalIncomeUsd, effectiveConfig);

  if (
    hasLegacySocialSecurityField(salaryFields) ||
    existingDeductions.some(isSocialSecurityDeductionItem)
  ) {
    return {
      ssResult,
      duplicateError: `${ssResult.label} (Social Security) already exists on this payroll record.`,
    };
  }

  return {
    ssResult,
    item: {
      id: `deduct_nssf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      label: ssResult.label,
      amount: ssResult.amountUsd,
      systemType: 'social_security',
      rateDisplay: ssResult.rateDisplay,
      isManualOverride: false,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  };
}
