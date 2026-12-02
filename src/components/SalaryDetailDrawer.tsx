import React, { useEffect, useMemo, useState } from 'react';
import {
  CustomSalaryItem,
  Employee,
  Language,
  OvertimeRecord,
  OvertimeUnit,
  PayrollRecord,
  PayrollTaxSettings,
  PayrollTaxSnapshot,
  TelegramBindingStatus,
} from '../types';
import { translations } from '../i18n/translations';
import { getTelegramBindingStatus } from '../utils/excelParser';
import { getEffectiveMessageStatus } from '../utils/payrollDelivery';
import {
  formatTelegramSalaryDetails,
  formatTelegramSalaryNotification,
} from '../utils/telegramHelpers';
import {
  FIELD_ALIASES,
  PAYROLL_KEYS,
  SalaryFieldsMap,
  buildPayrollAuditDiff,
  calculateOvertimeLineTotal,
  calculatePayrollBreakdown,
  formatAttendanceDays,
  formatCurrencyDisplay,
  fromCents,
  isOptionalAllowanceVisible,
  parseNumericValue,
  resolveImportedColumnLabel,
  resolveSalaryFieldValue,
  toCents,
  validateCustomSalaryItemInput,
  validateEditableFieldInput,
  validateOvertimeRecordInput,
} from '../utils/payrollCalculator';
import {
  DEFAULT_PAYROLL_TAX_SETTINGS,
  applyDefaultTaxAndSocialSecurityToRecord,
  buildManualOrAutoSalaryTaxItem,
  buildManualOrAutoSocialSecurityItem,
  buildTaxSnapshotFromGlobal,
  isSalaryTaxDeductionItem,
  isSocialSecurityDeductionItem,
  syncAutoDeductionsOnIncomeChange,
} from '../utils/payrollTaxEngine';
import {
  X,
  ArrowLeft,
  Send,
  Eye,
  AlertTriangle,
  Save,
  Lock,
  Unlock,
  Plus,
  Pencil,
  Trash2,
  ShieldAlert,
  ChevronDown,
  ChevronUp,
  ArrowRightLeft,
} from 'lucide-react';

export interface SalaryDetailDrawerProps {
  record: PayrollRecord | null;
  employee?: Employee;
  payrollTaxSettings?: PayrollTaxSettings;
  language: Language;
  adminEmail?: string;
  canSendTelegram?: boolean;
  canEditPayroll?: boolean;
  canViewBankInfo?: boolean;
  initialEditMode?: boolean;
  onClose: () => void;
  onSave: (
    recordId: string,
    updatedData: Partial<PayrollRecord> & {
      unlockForCorrection?: boolean;
      unlockReason?: string;
    },
    auditDetails?: string
  ) => Promise<void>;
  onUnlock?: (recordId: string, reason: string) => Promise<PayrollRecord | void>;
  onSendSingle: (
    recordId: string
  ) => Promise<{ ok: boolean; status?: string; message: string } | void>;
}

interface FieldConfig {
  key: string;
  testId: string;
  labelEn: string;
  labelZh: string;
  isAmount?: boolean;
  isText?: boolean;
  isHalfDayStep?: boolean;
}

const CORE_EARNINGS_FIELDS: FieldConfig[] = [
  { key: PAYROLL_KEYS.BASIC_SALARY, testId: 'basic_salary', labelEn: 'Basic Salary (USD)', labelZh: '基本工资 (USD)', isAmount: true },
  { key: PAYROLL_KEYS.EXPECTED_ATTENDANCE, testId: 'expected_attendance', labelEn: 'Expected Attendance', labelZh: '应出勤天数', isHalfDayStep: true },
  { key: PAYROLL_KEYS.ACTUAL_ATTENDANCE, testId: 'actual_attendance', labelEn: 'Actual Attendance', labelZh: '实际出勤天数', isHalfDayStep: true },
];

const IMPORTED_OVERTIME_FIELDS: FieldConfig[] = [
  { key: PAYROLL_KEYS.OVERTIME_DAYS, testId: 'overtime_days', labelEn: 'Overtime Days', labelZh: '加班天数' },
  { key: PAYROLL_KEYS.OVERTIME_PAY, testId: 'overtime_pay', labelEn: 'Overtime Pay (USD)', labelZh: '加班工资 (USD)', isAmount: true },
];

const OPTIONAL_ALLOWANCE_FIELDS: FieldConfig[] = [
  { key: PAYROLL_KEYS.HOLIDAY_PAY, testId: 'holiday_pay', labelEn: 'Holiday Pay ($)', labelZh: '节假日薪资 ($)', isAmount: true },
  { key: PAYROLL_KEYS.PERFORMANCE_BONUS, testId: 'performance_bonus', labelEn: 'Performance Bonus ($)', labelZh: '业绩奖励 ($)', isAmount: true },
  { key: PAYROLL_KEYS.OTHER_ALLOWANCES, testId: 'other_allowances', labelEn: 'Other Allowances ($)', labelZh: '其他补贴 ($)', isAmount: true },
];

const DEDUCTION_STANDARD_FIELDS: FieldConfig[] = [
  { key: PAYROLL_KEYS.SALARY_TAX, testId: 'salary_tax', labelEn: 'Tax (USD)', labelZh: '工资税金 (USD)', isAmount: true },
  { key: PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION, testId: 'social_security_deduction', labelEn: 'Social Security / NSSF ($)', labelZh: '社保扣款 ($)', isAmount: true },
  { key: PAYROLL_KEYS.ADVANCE_SALARY, testId: 'advance_salary', labelEn: 'Salary Advance ($)', labelZh: '预支工资 ($)', isAmount: true },
  { key: PAYROLL_KEYS.RESERVE_FUND_DEDUCTION, testId: 'reserve_fund_deduction', labelEn: 'Reserve Fund Deduction ($)', labelZh: '备用金扣款 ($)', isAmount: true },
  { key: PAYROLL_KEYS.EQUIPMENT_DEDUCTION, testId: 'equipment_deduction', labelEn: 'Equipment Deduction ($)', labelZh: '装备扣款 ($)', isAmount: true },
  { key: PAYROLL_KEYS.ATTENDANCE_DEDUCTION, testId: 'attendance_deduction', labelEn: 'Attendance Deduction ($)', labelZh: '考勤扣款 ($)', isAmount: true },
  { key: PAYROLL_KEYS.BUSINESS_DEDUCTION, testId: 'business_deduction', labelEn: 'Business Deduction ($)', labelZh: '业务扣款 ($)', isAmount: true },
];

const EXTRA_EDITABLE_FIELDS: FieldConfig[] = [
  { key: PAYROLL_KEYS.LEAVE_RULES, testId: 'leave_rules', labelEn: 'Leave Rules', labelZh: '休假规则', isText: true },
  { key: PAYROLL_KEYS.SPOUSE_INFO, testId: 'spouse_info', labelEn: 'Spouse Allowance Info', labelZh: '夫妻个税申报', isText: true },
  { key: PAYROLL_KEYS.CHILDREN_INFO, testId: 'children_info', labelEn: 'Children Allowance Info', labelZh: '子女个税申报', isText: true },
];

const ALL_EDITABLE_FIELD_CONFIGS = [
  ...CORE_EARNINGS_FIELDS,
  ...IMPORTED_OVERTIME_FIELDS,
  ...OPTIONAL_ALLOWANCE_FIELDS,
  ...DEDUCTION_STANDARD_FIELDS,
  ...EXTRA_EDITABLE_FIELDS,
];

function formatMoneyUsd(val: number): string {
  return formatCurrencyDisplay(val);
}

function stripTelegramHtmlForPreview(html: string): string {
  return html
    .replace(/<\/?(b|strong|code|i|em)>/gi, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function buildInitialDraftInputs(record: PayrollRecord): Record<string, string> {
  const fields = record.salaryFields || {};
  const draft: Record<string, string> = {};

  for (const field of ALL_EDITABLE_FIELD_CONFIGS) {
    let val = resolveSalaryFieldValue(fields, field.key);
    if ((val === undefined || val === null) && field.key === PAYROLL_KEYS.BASIC_SALARY) {
      const legacyBasic = fields['Basic Salary'];
      if (legacyBasic !== undefined && legacyBasic !== null && legacyBasic !== '') {
        val = legacyBasic;
      }
    }
    draft[field.key] = val !== undefined && val !== null ? String(val) : '';
  }
  return draft;
}

function buildSalaryMapFromDraft(
  baseFields: SalaryFieldsMap | undefined,
  draft: Record<string, string>
): SalaryFieldsMap {
  const next: SalaryFieldsMap = { ...(baseFields || {}) };
  for (const field of ALL_EDITABLE_FIELD_CONFIGS) {
    const raw = draft[field.key] ?? '';
    if (field.isHalfDayStep) {
      const trimmed = raw.trim();
      if (trimmed === '') {
        next[field.key] = null;
      } else {
        const parsed = parseNumericValue(trimmed);
        if (parsed !== null) {
          next[field.key] = parsed;
        }
      }
      continue;
    }
    const check = validateEditableFieldInput(raw, field.labelEn, { isText: field.isText });
    if (check.valid) {
      next[field.key] = check.value;
    }
  }
  return next;
}

export const SalaryDetailDrawer: React.FC<SalaryDetailDrawerProps> = ({
  record,
  employee,
  payrollTaxSettings = DEFAULT_PAYROLL_TAX_SETTINGS,
  language,
  adminEmail = 'hr_admin',
  canSendTelegram = true,
  canEditPayroll = true,
  canViewBankInfo = true,
  onClose,
  onSave,
  onUnlock,
  onSendSingle,
}) => {
  if (!record) return null;

  const t = translations[language];
  const isLockedStatus =
    record.confirmationStatus === 'confirmed' || record.confirmationStatus === 'locked';
  const canModifyFields = canEditPayroll && !isLockedStatus;

  const [draftInputs, setDraftInputs] = useState<Record<string, string>>(() =>
    buildInitialDraftInputs(record)
  );
  const [customAllowances, setCustomAllowances] = useState<CustomSalaryItem[]>(
    () => record.customAllowances || []
  );
  const [customDeductions, setCustomDeductions] = useState<CustomSalaryItem[]>(
    () => record.customDeductions || []
  );
  const [overtimeRecords, setOvertimeRecords] = useState<OvertimeRecord[]>(
    () => record.overtimeRecords || []
  );
  const [taxSnapshot, setTaxSnapshot] = useState<PayrollTaxSnapshot | undefined>(
    () => record.taxSnapshot
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [telegramUsername, setTelegramUsername] = useState<string>(
    record.telegramUsername || employee?.telegramUsername || ''
  );
  const [telegramChatId, setTelegramChatId] = useState<string>(
    record.telegramChatId || employee?.telegramChatId || ''
  );
  const [confirmationStatus, setConfirmationStatus] = useState<
    PayrollRecord['confirmationStatus']
  >(record.confirmationStatus || 'pending');
  const [disputeRemark, setDisputeRemark] = useState<string>(record.disputeRemark || '');
  const [isSaving, setIsSaving] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [hasUnsavedDraftChanges, setHasUnsavedDraftChanges] = useState(false);
  const [isAdditionalOpen, setIsAdditionalOpen] = useState(false);

  // Telegram Preview Modal state
  const [isTelegramPreviewOpen, setIsTelegramPreviewOpen] = useState(false);
  const [telegramPreviewTab, setTelegramPreviewTab] = useState<'summary' | 'detail'>('detail');

  // Unlock modal/inline state for confirmed/locked records
  const [isUnlockOpen, setIsUnlockOpen] = useState(false);
  const [unlockReasonInput, setUnlockReasonInput] = useState('');
  const [isUnlocking, setIsUnlocking] = useState(false);

  // Custom Item Add/Edit Modal state (supports both custom items and legacy standard deduction fields)
  const [itemModal, setItemModal] = useState<{
    category: 'allowance' | 'deduction';
    editingId?: string;
    legacyFieldKey?: string;
    label: string;
    amount: string;
    description: string;
    error?: string;
  } | null>(null);

  // Overtime Add/Edit Modal state
  const [overtimeModal, setOvertimeModal] = useState<{
    editingId?: string;
    type: string;
    unit: OvertimeUnit;
    quantity: string;
    rate: string;
    error?: string;
  } | null>(null);

  // Inline Delete Confirmation state (custom allowance / deduction or legacy deduction field)
  const [pendingDeleteItem, setPendingDeleteItem] = useState<{
    category: 'allowance' | 'deduction';
    id: string;
    legacyFieldKey?: string;
    label: string;
  } | null>(null);

  // Inline Delete Confirmation state (overtime record)
  const [pendingDeleteOvertime, setPendingDeleteOvertime] = useState<{
    id: string;
    type: string;
  } | null>(null);

  useEffect(() => {
    setDraftInputs(buildInitialDraftInputs(record));
    setCustomAllowances(record.customAllowances || []);
    setCustomDeductions(record.customDeductions || []);
    setOvertimeRecords(record.overtimeRecords || []);
    setTaxSnapshot(record.taxSnapshot);
    setFieldErrors({});
    setTelegramUsername(record.telegramUsername || employee?.telegramUsername || '');
    setTelegramChatId(record.telegramChatId || employee?.telegramChatId || '');
    setConfirmationStatus(record.confirmationStatus || 'pending');
    setDisputeRemark(record.disputeRemark || '');
    setHasUnsavedDraftChanges(false);
    setIsUnlockOpen(false);
    setUnlockReasonInput('');
    setItemModal(null);
    setOvertimeModal(null);
    setPendingDeleteItem(null);
    setPendingDeleteOvertime(null);
  }, [record.payrollRecordId, record.updatedDate, record.confirmationStatus]);

  useEffect(() => {
    setFeedback(null);
  }, [record.payrollRecordId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (itemModal) {
          setItemModal(null);
        } else if (overtimeModal) {
          setOvertimeModal(null);
        } else if (isTelegramPreviewOpen) {
          setIsTelegramPreviewOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [itemModal, overtimeModal, isTelegramPreviewOpen, onClose]);

  const effectiveProfile = useMemo(() => {
    const fields = record.salaryFields || {};
    return {
      employeeName: employee?.employeeName || record.employeeName,
      employeeId: record.employeeId,
      position:
        employee?.position ||
        employee?.department ||
        record.position ||
        record.department ||
        'Staff',
      abaAccount:
        employee?.abaAccount?.trim() ||
        String(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ABA_ACCOUNT) ?? '').trim(),
      abaAccountName:
        employee?.abaAccountName?.trim() ||
        String(resolveSalaryFieldValue(fields, PAYROLL_KEYS.ABA_NAME) ?? '').trim(),
    };
  }, [employee, record]);

  // Keep exact existing calculation logic untouched
  const liveBreakdown = useMemo(() => {
    const sourceFields = hasUnsavedDraftChanges
      ? buildSalaryMapFromDraft(record.salaryFields, draftInputs)
      : record.salaryFields;

    return calculatePayrollBreakdown(sourceFields, {
      employee: {
        employeeName: effectiveProfile.employeeName,
        position: effectiveProfile.position,
        abaAccount: effectiveProfile.abaAccount,
        abaAccountName: effectiveProfile.abaAccountName,
      },
      customAllowances,
      customDeductions,
      overtimeRecords,
      fallbackNetSalary: hasUnsavedDraftChanges ? undefined : record.netSalary,
      forceCalculateTotals: hasUnsavedDraftChanges,
    });
  }, [
    hasUnsavedDraftChanges,
    draftInputs,
    record.salaryFields,
    record.netSalary,
    customAllowances,
    customDeductions,
    overtimeRecords,
    effectiveProfile,
  ]);

  const visibleOptionalAllowanceFields = useMemo(() => {
    return OPTIONAL_ALLOWANCE_FIELDS.filter(
      (field) =>
        isOptionalAllowanceVisible(record.salaryFields, field.key) ||
        (draftInputs[field.key] ?? '').trim() !== ''
    );
  }, [record.salaryFields, draftInputs]);

  const bindingStatus: TelegramBindingStatus =
    getTelegramBindingStatus(telegramChatId) || record.telegramBindingStatus || 'not_registered';
  const effectiveMessageStatus = getEffectiveMessageStatus(record, isSending);

  const overtimeQuantityBadge = useMemo(() => {
    if (overtimeRecords.length > 0) {
      const hours = overtimeRecords
        .filter((r) => r.unit === 'hour')
        .reduce((acc, r) => acc + r.quantity, 0);
      const days = overtimeRecords
        .filter((r) => r.unit === 'day')
        .reduce((acc, r) => acc + r.quantity, 0);
      const parts: string[] = [];
      if (hours > 0) parts.push(`${hours}h`);
      if (days > 0) parts.push(`${days}d`);
      return parts.length > 0 ? `(${parts.join(', ')})` : '(0h)';
    }
    if (liveBreakdown.overtimeDays !== null && liveBreakdown.overtimeDays > 0) {
      return `(${liveBreakdown.overtimeDays}d)`;
    }
    return '(0h)';
  }, [overtimeRecords, liveBreakdown.overtimeDays]);

  const previewRecordSnapshot = useMemo<PayrollRecord>(() => {
    return {
      ...record,
      employeeName: effectiveProfile.employeeName,
      position: effectiveProfile.position,
      department: effectiveProfile.position,
      netSalary: liveBreakdown.netSalary,
      salaryFields: liveBreakdown.salaryFields,
      customAllowances: liveBreakdown.customAllowances,
      customDeductions: liveBreakdown.customDeductions,
      overtimeRecords: liveBreakdown.overtimeRecords,
      telegramUsername: telegramUsername.trim(),
      telegramChatId: telegramChatId.trim(),
    };
  }, [record, effectiveProfile, liveBreakdown, telegramUsername, telegramChatId]);

  const telegramPreviewText = useMemo(() => {
    if (!isTelegramPreviewOpen) return '';
    const html =
      telegramPreviewTab === 'summary'
        ? formatTelegramSalaryNotification(previewRecordSnapshot, { employee })
        : formatTelegramSalaryDetails(previewRecordSnapshot, undefined, { employee });
    return stripTelegramHtmlForPreview(html);
  }, [isTelegramPreviewOpen, telegramPreviewTab, previewRecordSnapshot, employee]);

  const handleFieldInputChange = (field: FieldConfig, rawVal: string) => {
    if (!canModifyFields) return;
    setHasUnsavedDraftChanges(true);
    const label = language === 'zh' ? field.labelZh : field.labelEn;
    const validation = validateEditableFieldInput(rawVal, label, {
      isText: field.isText,
      stepHalfDay: field.isHalfDayStep,
    });

    const nextDraft = { ...draftInputs, [field.key]: rawVal };
    const nextErrors = { ...fieldErrors };
    if (!validation.valid && validation.error) {
      nextErrors[field.key] = validation.error;
      setDraftInputs(nextDraft);
      setFieldErrors(nextErrors);
      return;
    }

    delete nextErrors[field.key];
    const draftMap = buildSalaryMapFromDraft(record.salaryFields, nextDraft);
    const recalc = calculatePayrollBreakdown(draftMap, {
      changedKey: field.key,
      employee: {
        employeeName: effectiveProfile.employeeName,
        position: effectiveProfile.position,
        abaAccount: effectiveProfile.abaAccount,
        abaAccountName: effectiveProfile.abaAccountName,
      },
      customAllowances,
      customDeductions,
      overtimeRecords,
      forceCalculateTotals: true,
    });

    if (
      field.key === PAYROLL_KEYS.BASIC_SALARY ||
      field.key === PAYROLL_KEYS.EXPECTED_ATTENDANCE
    ) {
      if (overtimeRecords.length === 0 && recalc.overtimePay !== null) {
        nextDraft[PAYROLL_KEYS.OVERTIME_PAY] = String(recalc.overtimePay);
        delete nextErrors[PAYROLL_KEYS.OVERTIME_PAY];
      }
    } else if (overtimeRecords.length === 0 && field.key === PAYROLL_KEYS.OVERTIME_DAYS) {
      nextDraft[PAYROLL_KEYS.OVERTIME_PAY] =
        recalc.overtimePay !== null ? String(recalc.overtimePay) : '';
      delete nextErrors[PAYROLL_KEYS.OVERTIME_PAY];
    }

    if (taxSnapshot && !recalc.calculationBlocked) {
      const synced = syncAutoDeductionsOnIncomeChange({
        totalIncomeUsd: recalc.totalIncome,
        customDeductions,
        taxSnapshot,
        salaryFields: draftMap,
      });
      setCustomDeductions(synced.customDeductions);
      if (synced.taxSnapshot) {
        setTaxSnapshot(synced.taxSnapshot);
      }
    }

    setDraftInputs(nextDraft);
    setFieldErrors(nextErrors);
  };

  const persistCurrentState = async (
    nextCustomAllowances: CustomSalaryItem[],
    nextCustomDeductions: CustomSalaryItem[],
    nextOvertimeRecords: OvertimeRecord[] = overtimeRecords,
    overrideDraft?: Record<string, string>,
    overrideTaxSnapshot?: PayrollTaxSnapshot
  ) => {
    if (!canModifyFields) {
      setFeedback({
        type: 'error',
        msg: isLockedStatus
          ? 'This payroll record is locked. Unlock it first to save edits.'
          : 'You do not have permission to edit payroll records.',
      });
      return;
    }

    const activeDraft = overrideDraft || draftInputs;
    const activeTaxSnapshot =
      overrideTaxSnapshot !== undefined ? overrideTaxSnapshot : taxSnapshot;
    const errors: Record<string, string> = {};
    const validatedMap: SalaryFieldsMap = { ...(record.salaryFields || {}) };

    for (const field of ALL_EDITABLE_FIELD_CONFIGS) {
      const raw = activeDraft[field.key] ?? '';
      const label = language === 'zh' ? field.labelZh : field.labelEn;
      const check = validateEditableFieldInput(raw, label, {
        isText: field.isText,
        stepHalfDay: field.isHalfDayStep,
      });
      if (!check.valid) {
        errors[field.key] = check.error || `Invalid value for ${label}`;
      } else {
        validatedMap[field.key] = check.value;
        for (const alias of FIELD_ALIASES[field.key] || []) {
          if (alias !== field.key && !/^Col_/.test(alias) && alias in validatedMap) {
            validatedMap[alias] = check.value;
          }
        }
      }
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      setFeedback({
        type: 'error',
        msg: 'Please fix invalid inputs before saving.',
      });
      return;
    }

    const finalBreakdown = calculatePayrollBreakdown(validatedMap, {
      employee: {
        employeeName: effectiveProfile.employeeName,
        position: effectiveProfile.position,
        abaAccount: effectiveProfile.abaAccount,
        abaAccountName: effectiveProfile.abaAccountName,
      },
      customAllowances: nextCustomAllowances,
      customDeductions: nextCustomDeductions,
      overtimeRecords: nextOvertimeRecords,
      forceCalculateTotals: true,
    });

    if (finalBreakdown.calculationBlocked) {
      setFeedback({
        type: 'error',
        msg:
          finalBreakdown.calculationBlockReason ||
          'Invalid attendance values. Please correct Expected Attendance and Actual Attendance.',
      });
      return;
    }

    setIsSaving(true);
    setFeedback(null);
    try {
      const cleanChatId = telegramChatId.trim();
      const newBindingStatus = getTelegramBindingStatus(cleanChatId);
      const updatedPayload: Partial<PayrollRecord> = {
        payrollMonth: record.payrollMonth,
        employeeId: record.employeeId,
        employeeName: effectiveProfile.employeeName,
        position: effectiveProfile.position,
        department: effectiveProfile.position,
        netSalary: finalBreakdown.netSalary,
        salaryFields: finalBreakdown.salaryFields,
        customAllowances: finalBreakdown.customAllowances,
        customDeductions: finalBreakdown.customDeductions,
        overtimeRecords: finalBreakdown.overtimeRecords,
        ...(activeTaxSnapshot ? { taxSnapshot: activeTaxSnapshot } : {}),
        telegramUsername: telegramUsername.trim(),
        telegramChatId: cleanChatId,
        telegramBindingStatus: newBindingStatus,
        confirmationStatus,
        disputeRemark: confirmationStatus === 'disputed' ? disputeRemark : undefined,
      };

      const auditDetails = buildPayrollAuditDiff(record, updatedPayload, adminEmail);
      await onSave(record.payrollRecordId, updatedPayload, auditDetails);
      setHasUnsavedDraftChanges(false);
      setFeedback({
        type: 'success',
        msg:
          language === 'zh'
            ? '薪资计算已保存并重新核算。'
            : 'Salary breakdown saved and recalculated.',
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to save changes.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    await persistCurrentState(customAllowances, customDeductions, overtimeRecords);
  };

  const handleSaveCustomItemModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemModal) return;
    const validation = validateCustomSalaryItemInput({
      label: itemModal.label,
      amount: itemModal.amount,
      description: itemModal.description,
    });
    if (!validation.valid || validation.label === undefined || validation.amount === undefined) {
      setItemModal({ ...itemModal, error: validation.error || 'Invalid input' });
      return;
    }

    const nowIso = new Date().toISOString();

    // Editing a legacy standard deduction field (stored in salaryFields)
    if (itemModal.legacyFieldKey) {
      const nextDraft = {
        ...draftInputs,
        [itemModal.legacyFieldKey]: String(validation.amount),
      };
      let nextSnapshot = taxSnapshot;
      if (itemModal.legacyFieldKey === PAYROLL_KEYS.SALARY_TAX) {
        const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
        nextSnapshot = { ...baseSnap, taxOverridden: true, taxRemoved: false };
      } else if (itemModal.legacyFieldKey === PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION) {
        const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
        nextSnapshot = { ...baseSnap, socialSecurityOverridden: true, socialSecurityRemoved: false };
      }
      setDraftInputs(nextDraft);
      if (nextSnapshot !== taxSnapshot) setTaxSnapshot(nextSnapshot);
      setHasUnsavedDraftChanges(true);
      setItemModal(null);

      if (Object.keys(fieldErrors).length === 0) {
        await persistCurrentState(
          customAllowances,
          customDeductions,
          overtimeRecords,
          nextDraft,
          nextSnapshot
        );
      }
      return;
    }

    const isAllowance = itemModal.category === 'allowance';
    const currentList = isAllowance ? customAllowances : customDeductions;
    let nextList: CustomSalaryItem[];
    let nextSnapshot = taxSnapshot;

    if (itemModal.editingId) {
      const targetItem = currentList.find((item) => item.id === itemModal.editingId);
      const isTaxOverride = Boolean(!isAllowance && targetItem && isSalaryTaxDeductionItem(targetItem));
      const isSsOverride = Boolean(!isAllowance && targetItem && isSocialSecurityDeductionItem(targetItem));

      if (isTaxOverride) {
        const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
        nextSnapshot = { ...baseSnap, taxOverridden: true, taxRemoved: false };
      } else if (isSsOverride) {
        const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
        nextSnapshot = { ...baseSnap, socialSecurityOverridden: true, socialSecurityRemoved: false };
      }

      nextList = currentList.map((item) =>
        item.id === itemModal.editingId
          ? {
              ...item,
              label: validation.label!,
              amount: validation.amount!,
              description: validation.description,
              ...(isTaxOverride || isSsOverride ? { isManualOverride: true } : {}),
              updatedAt: nowIso,
            }
          : item
      );
    } else {
      const prefix = isAllowance ? 'allow' : 'deduct';
      const newItem: CustomSalaryItem = {
        id: `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: validation.label,
        amount: validation.amount,
        ...(validation.description ? { description: validation.description } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      nextList = [...currentList, newItem];
    }

    let nextAllowances = isAllowance ? nextList : customAllowances;
    let nextDeductions = isAllowance ? customDeductions : nextList;

    // If an allowance changed and this record has an active taxSnapshot, recalculate non-overridden auto tax
    if (isAllowance && nextSnapshot) {
      const draftMap = buildSalaryMapFromDraft(record.salaryFields, draftInputs);
      const recalc = calculatePayrollBreakdown(draftMap, {
        customAllowances: nextAllowances,
        customDeductions: nextDeductions,
        overtimeRecords,
        forceCalculateTotals: true,
      });
      if (!recalc.calculationBlocked) {
        const synced = syncAutoDeductionsOnIncomeChange({
          totalIncomeUsd: recalc.totalIncome,
          customDeductions: nextDeductions,
          taxSnapshot: nextSnapshot,
          salaryFields: draftMap,
          nowIso,
        });
        nextDeductions = synced.customDeductions;
        nextSnapshot = synced.taxSnapshot;
      }
    }

    setCustomAllowances(nextAllowances);
    setCustomDeductions(nextDeductions);
    if (nextSnapshot !== taxSnapshot) setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);
    setItemModal(null);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        nextAllowances,
        nextDeductions,
        overtimeRecords,
        undefined,
        nextSnapshot
      );
    }
  };

  const handleConfirmDeleteCustomItem = async () => {
    if (!pendingDeleteItem) return;
    const nowIso = new Date().toISOString();

    // Deleting a legacy deduction stored in salaryFields
    if (pendingDeleteItem.legacyFieldKey) {
      const nextDraft = {
        ...draftInputs,
        [pendingDeleteItem.legacyFieldKey]: '',
      };
      let nextSnapshot = taxSnapshot;
      if (pendingDeleteItem.legacyFieldKey === PAYROLL_KEYS.SALARY_TAX) {
        const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
        nextSnapshot = { ...baseSnap, taxRemoved: true, taxOverridden: false };
      } else if (pendingDeleteItem.legacyFieldKey === PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION) {
        const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
        nextSnapshot = { ...baseSnap, socialSecurityRemoved: true, socialSecurityOverridden: false };
      }
      setDraftInputs(nextDraft);
      if (nextSnapshot !== taxSnapshot) setTaxSnapshot(nextSnapshot);
      setHasUnsavedDraftChanges(true);
      setPendingDeleteItem(null);

      if (Object.keys(fieldErrors).length === 0) {
        await persistCurrentState(
          customAllowances,
          customDeductions,
          overtimeRecords,
          nextDraft,
          nextSnapshot
        );
      }
      return;
    }

    const isAllowance = pendingDeleteItem.category === 'allowance';
    const deletedDeduction = !isAllowance
      ? customDeductions.find((item) => item.id === pendingDeleteItem.id)
      : undefined;

    let nextSnapshot = taxSnapshot;
    if (deletedDeduction && isSalaryTaxDeductionItem(deletedDeduction)) {
      const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
      nextSnapshot = { ...baseSnap, taxRemoved: true };
    } else if (deletedDeduction && isSocialSecurityDeductionItem(deletedDeduction)) {
      const baseSnap = nextSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
      nextSnapshot = { ...baseSnap, socialSecurityRemoved: true };
    }

    const nextAllowances = isAllowance
      ? customAllowances.filter((item) => item.id !== pendingDeleteItem.id)
      : customAllowances;
    let nextDeductions = !isAllowance
      ? customDeductions.filter((item) => item.id !== pendingDeleteItem.id)
      : customDeductions;

    if (isAllowance && nextSnapshot) {
      const draftMap = buildSalaryMapFromDraft(record.salaryFields, draftInputs);
      const recalc = calculatePayrollBreakdown(draftMap, {
        customAllowances: nextAllowances,
        customDeductions: nextDeductions,
        overtimeRecords,
        forceCalculateTotals: true,
      });
      if (!recalc.calculationBlocked) {
        const synced = syncAutoDeductionsOnIncomeChange({
          totalIncomeUsd: recalc.totalIncome,
          customDeductions: nextDeductions,
          taxSnapshot: nextSnapshot,
          salaryFields: draftMap,
          nowIso,
        });
        nextDeductions = synced.customDeductions;
        nextSnapshot = synced.taxSnapshot;
      }
    }

    setCustomAllowances(nextAllowances);
    setCustomDeductions(nextDeductions);
    if (nextSnapshot !== taxSnapshot) setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);
    setPendingDeleteItem(null);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        nextAllowances,
        nextDeductions,
        overtimeRecords,
        undefined,
        nextSnapshot
      );
    }
  };

  const handleQuickAddSalaryTax = async () => {
    if (!canModifyFields) return;
    const nowIso = new Date().toISOString();
    const draftMap = buildSalaryMapFromDraft(record.salaryFields, draftInputs);
    const activeSettings = taxSnapshot || payrollTaxSettings;
    const { item, taxResult, duplicateError } = buildManualOrAutoSalaryTaxItem({
      totalIncomeUsd: liveBreakdown.totalIncome,
      settings: {
        ...activeSettings,
        salaryTaxEnabled: true,
      },
      existingDeductions: customDeductions,
      salaryFields: draftMap,
      nowIso,
    });
    if (duplicateError || !item) {
      setFeedback({ type: 'error', msg: duplicateError || 'Salary Tax already exists.' });
      return;
    }

    const baseSnap = taxSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
    const nextSnapshot: PayrollTaxSnapshot = {
      ...baseSnap,
      salaryTaxEnabled: true,
      appliedTaxRatePercent: taxResult.applicableRatePercent,
      taxableIncomeKhr: taxResult.taxableKhr,
      taxRemoved: false,
      taxOverridden: false,
    };
    const nextDeductions = [...customDeductions, item];
    setCustomDeductions(nextDeductions);
    setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        customAllowances,
        nextDeductions,
        overtimeRecords,
        undefined,
        nextSnapshot
      );
    }
  };

  const handleQuickAddSocialSecurity = async () => {
    if (!canModifyFields) return;
    const nowIso = new Date().toISOString();
    const draftMap = buildSalaryMapFromDraft(record.salaryFields, draftInputs);
    const activeConfig = (taxSnapshot || payrollTaxSettings).socialSecurity;
    const { item, duplicateError } = buildManualOrAutoSocialSecurityItem({
      totalIncomeUsd: liveBreakdown.totalIncome,
      config: activeConfig,
      existingDeductions: customDeductions,
      salaryFields: draftMap,
      nowIso,
    });
    if (duplicateError || !item) {
      setFeedback({ type: 'error', msg: duplicateError || 'Social Security deduction already exists.' });
      return;
    }

    const baseSnap = taxSnapshot || buildTaxSnapshotFromGlobal(payrollTaxSettings, nowIso);
    const nextSnapshot: PayrollTaxSnapshot = {
      ...baseSnap,
      socialSecurityRemoved: false,
      socialSecurityOverridden: false,
    };
    const nextDeductions = [...customDeductions, item];
    setCustomDeductions(nextDeductions);
    setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        customAllowances,
        nextDeductions,
        overtimeRecords,
        undefined,
        nextSnapshot
      );
    }
  };

  const handleApplyGlobalDefaultsToRecord = async () => {
    if (!canModifyFields) return;
    const nowIso = new Date().toISOString();
    const draftMap = buildSalaryMapFromDraft(record.salaryFields, draftInputs);
    const updatedRec = applyDefaultTaxAndSocialSecurityToRecord(
      {
        ...record,
        salaryFields: draftMap,
        customAllowances,
        customDeductions,
        overtimeRecords,
        taxSnapshot,
      },
      payrollTaxSettings,
      { employee, nowIso, forceRefreshPendingSnapshot: true }
    );
    const nextDeductions = updatedRec.customDeductions || [];
    const nextSnapshot = updatedRec.taxSnapshot;
    setCustomDeductions(nextDeductions);
    setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        customAllowances,
        nextDeductions,
        overtimeRecords,
        undefined,
        nextSnapshot
      );
    }
  };

  const handleSaveOvertimeModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overtimeModal) return;

    const check = validateOvertimeRecordInput({
      type: overtimeModal.type,
      unit: overtimeModal.unit,
      quantity: overtimeModal.quantity,
      rate: overtimeModal.rate,
    });
    if (
      !check.valid ||
      check.type === undefined ||
      check.unit === undefined ||
      check.quantity === undefined ||
      check.rate === undefined ||
      check.total === undefined
    ) {
      setOvertimeModal({ ...overtimeModal, error: check.error || 'Invalid overtime input' });
      return;
    }

    const nowIso = new Date().toISOString();
    let nextList: OvertimeRecord[];
    if (overtimeModal.editingId) {
      nextList = overtimeRecords.map((item) =>
        item.id === overtimeModal.editingId
          ? {
              ...item,
              type: check.type!,
              unit: check.unit!,
              quantity: check.quantity!,
              rate: check.rate!,
              total: check.total!,
              updatedAt: nowIso,
            }
          : item
      );
    } else {
      const newRecord: OvertimeRecord = {
        id: `ot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: check.type,
        unit: check.unit,
        quantity: check.quantity,
        rate: check.rate,
        total: check.total,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      nextList = [...overtimeRecords, newRecord];
    }

    const nextOtTotal = fromCents(nextList.reduce((acc, item) => acc + toCents(item.total), 0));
    const nextDraft = {
      ...draftInputs,
      [PAYROLL_KEYS.OVERTIME_PAY]: String(nextOtTotal),
    };
    let nextDeductions = customDeductions;
    let nextSnapshot = taxSnapshot;
    if (nextSnapshot) {
      const draftMap = buildSalaryMapFromDraft(record.salaryFields, nextDraft);
      const recalc = calculatePayrollBreakdown(draftMap, {
        customAllowances,
        customDeductions,
        overtimeRecords: nextList,
        forceCalculateTotals: true,
      });
      if (!recalc.calculationBlocked) {
        const synced = syncAutoDeductionsOnIncomeChange({
          totalIncomeUsd: recalc.totalIncome,
          customDeductions,
          taxSnapshot: nextSnapshot,
          salaryFields: draftMap,
          nowIso,
        });
        nextDeductions = synced.customDeductions;
        nextSnapshot = synced.taxSnapshot;
      }
    }

    setOvertimeRecords(nextList);
    setDraftInputs(nextDraft);
    setCustomDeductions(nextDeductions);
    if (nextSnapshot !== taxSnapshot) setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);
    setOvertimeModal(null);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        customAllowances,
        nextDeductions,
        nextList,
        nextDraft,
        nextSnapshot
      );
    }
  };

  const handleConfirmDeleteOvertime = async () => {
    if (!pendingDeleteOvertime) return;
    const nowIso = new Date().toISOString();
    const nextList = overtimeRecords.filter((item) => item.id !== pendingDeleteOvertime.id);
    const nextOtTotal = fromCents(nextList.reduce((acc, item) => acc + toCents(item.total), 0));
    const nextDraft = {
      ...draftInputs,
      [PAYROLL_KEYS.OVERTIME_PAY]: nextList.length > 0 ? String(nextOtTotal) : '',
    };

    let nextDeductions = customDeductions;
    let nextSnapshot = taxSnapshot;
    if (nextSnapshot) {
      const draftMap = buildSalaryMapFromDraft(record.salaryFields, nextDraft);
      const recalc = calculatePayrollBreakdown(draftMap, {
        customAllowances,
        customDeductions,
        overtimeRecords: nextList,
        forceCalculateTotals: true,
      });
      if (!recalc.calculationBlocked) {
        const synced = syncAutoDeductionsOnIncomeChange({
          totalIncomeUsd: recalc.totalIncome,
          customDeductions,
          taxSnapshot: nextSnapshot,
          salaryFields: draftMap,
          nowIso,
        });
        nextDeductions = synced.customDeductions;
        nextSnapshot = synced.taxSnapshot;
      }
    }

    setOvertimeRecords(nextList);
    setDraftInputs(nextDraft);
    setCustomDeductions(nextDeductions);
    if (nextSnapshot !== taxSnapshot) setTaxSnapshot(nextSnapshot);
    setHasUnsavedDraftChanges(true);
    setPendingDeleteOvertime(null);

    if (Object.keys(fieldErrors).length === 0) {
      await persistCurrentState(
        customAllowances,
        nextDeductions,
        nextList,
        nextDraft,
        nextSnapshot
      );
    }
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const reason = unlockReasonInput.trim();
    if (!reason) {
      setFeedback({ type: 'error', msg: 'Please provide a reason to unlock this payroll record.' });
      return;
    }
    setIsUnlocking(true);
    setFeedback(null);
    try {
      if (onUnlock) {
        await onUnlock(record.payrollRecordId, reason);
      } else {
        await onSave(record.payrollRecordId, {
          confirmationStatus: 'pending',
          unlockForCorrection: true,
          unlockReason: reason,
        });
      }
      setConfirmationStatus('pending');
      setIsUnlockOpen(false);
      setUnlockReasonInput('');
      setFeedback({
        type: 'success',
        msg: 'Payroll record unlocked for correction. Edit fields and save changes.',
      });
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to unlock record.',
      });
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleSendTelegram = async () => {
    setIsSending(true);
    setFeedback(null);
    try {
      const result = await onSendSingle(record.payrollRecordId);
      if (result && !result.ok) {
        setFeedback({
          type: 'error',
          msg: result.message || 'Failed to send Telegram notification.',
        });
      } else {
        setFeedback({
          type: 'success',
          msg: (result && result.message) || 'Telegram notification sent successfully.',
        });
      }
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        msg: err instanceof Error ? err.message : 'Failed to send Telegram notification.',
      });
    } finally {
      setIsSending(false);
    }
  };

  const renderInputField = (field: FieldConfig, labelOverride?: string) => {
    const err = fieldErrors[field.key];
    const labelText = labelOverride || (language === 'zh' ? field.labelZh : field.labelEn);
    const val = draftInputs[field.key] ?? '';

    return (
      <div key={field.key} data-testid={`field-row-${field.testId}`} className="min-w-0">
        <label
          htmlFor={`input-${field.testId}`}
          className="block text-xs font-medium text-slate-700 mb-1.5 truncate"
          title={labelText}
        >
          {labelText}
        </label>
        <input
          id={`input-${field.testId}`}
          data-testid={`input-${field.testId}`}
          type={field.isHalfDayStep ? 'number' : 'text'}
          step={field.isHalfDayStep ? '0.5' : undefined}
          min={field.isHalfDayStep ? '0' : undefined}
          inputMode={field.isText ? 'text' : 'decimal'}
          value={val}
          onChange={(e) => handleFieldInputChange(field, e.target.value)}
          disabled={!canModifyFields}
          placeholder={field.isText ? 'Optional' : field.isHalfDayStep ? 'e.g. 25.5' : '0'}
          className={`w-full px-3 py-2 rounded-lg border text-sm font-mono tabular-nums outline-none transition ${
            !canModifyFields
              ? 'bg-slate-50 border-slate-200 text-slate-500 cursor-not-allowed'
              : err
              ? 'bg-rose-50/40 border-rose-400 text-rose-900 focus:ring-2 focus:ring-rose-500'
              : 'bg-white border-slate-200 hover:border-slate-300 text-slate-900 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20'
          }`}
        />
        {err && <p className="text-[11px] text-rose-600 mt-1">{err}</p>}
      </div>
    );
  };

  const deliveryLabel = (() => {
    if (effectiveMessageStatus === 'sent') return language === 'zh' ? '已发送' : 'Sent';
    if (effectiveMessageStatus === 'sending') return language === 'zh' ? '发送中' : 'Sending';
    if (effectiveMessageStatus === 'failed') return language === 'zh' ? '发送失败' : 'Failed';
    if (bindingStatus === 'registered') return language === 'zh' ? '就绪' : 'Ready';
    return language === 'zh' ? '未就绪' : 'Not Ready';
  })();

  const deliveryToneClass =
    effectiveMessageStatus === 'sent'
      ? 'text-emerald-600'
      : effectiveMessageStatus === 'failed'
      ? 'text-rose-600'
      : 'text-amber-600';

  const confirmationLabel = (() => {
    if (record.confirmationStatus === 'confirmed') return language === 'zh' ? '已确认' : 'Confirmed';
    if (record.confirmationStatus === 'disputed') return language === 'zh' ? '有异议' : 'Disputed';
    if (record.confirmationStatus === 'locked') return language === 'zh' ? '已锁定' : 'Locked';
    return language === 'zh' ? '待确认' : 'Pending';
  })();

  const confirmationToneClass =
    record.confirmationStatus === 'confirmed'
      ? 'text-emerald-600'
      : record.confirmationStatus === 'disputed'
      ? 'text-rose-600'
      : record.confirmationStatus === 'locked'
      ? 'text-slate-700'
      : 'text-amber-600';

  const hasStructuredOvertime = overtimeRecords.length > 0;
  const hasImportedOvertime =
    !hasStructuredOvertime &&
    ((draftInputs[PAYROLL_KEYS.OVERTIME_DAYS] ?? '').trim() !== '' ||
      (draftInputs[PAYROLL_KEYS.OVERTIME_PAY] ?? '').trim() !== '' ||
      liveBreakdown.overtimePay !== null ||
      liveBreakdown.overtimeDays !== null);

  return (
    <div
      data-testid="salary-detail-overlay"
      className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto lg:overflow-hidden lg:flex lg:flex-col"
    >
      {/* Pinned Top Header & 5-Column Employee Info Strip (stays visible when scrolling) */}
      <header
        data-testid="salary-detail-pinned-header"
        className="lg:shrink-0 bg-slate-50 border-b border-slate-200/80"
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 pb-4 space-y-3.5">
        {/* Top Back Navigation & Action Header */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="min-w-0">
            <button
              type="button"
              data-testid="drawer-back-btn"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 mb-2 transition"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>{language === 'zh' ? '返回月度薪资列表' : 'Back to Monthly Payroll'}</span>
            </button>

            <div className="flex items-baseline gap-2 flex-wrap">
              <h2
                data-testid="header-employee-name"
                className="text-2xl font-extrabold text-slate-900 tracking-tight"
              >
                {effectiveProfile.employeeName}
              </h2>
              <span
                data-testid="header-employee-id"
                className="text-lg font-medium text-slate-500 font-mono"
              >
                ({effectiveProfile.employeeId})
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1 flex items-center gap-1.5 flex-wrap">
              <span data-testid="header-position">{effectiveProfile.position}</span>
              <span aria-hidden="true">·</span>
              <span>
                {language === 'zh' ? '薪资月份' : 'Month'}{' '}
                <strong className="font-semibold text-slate-700 font-mono">
                  {record.payrollMonth}
                </strong>
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0 sm:pt-5">
            {/* Preview Telegram Message Button */}
            <button
              type="button"
              data-testid="preview-telegram-btn"
              onClick={() => setIsTelegramPreviewOpen(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold shadow-2xs whitespace-nowrap transition"
            >
              <Eye className="w-4 h-4 text-slate-500 shrink-0" />
              <span>
                {language === 'zh' ? '预览 Telegram 消息' : 'Preview Telegram Message'}
              </span>
            </button>

            {/* Primary Save Salary Calculation Button */}
            {canModifyFields && (
              <button
                type="button"
                data-testid="drawer-save-btn"
                onClick={() => handleSave()}
                disabled={
                  isSaving ||
                  liveBreakdown.calculationBlocked ||
                  Object.keys(fieldErrors).length > 0
                }
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold shadow-sm whitespace-nowrap transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Save className="w-4 h-4 shrink-0" />
                <span>
                  {isSaving
                    ? language === 'zh'
                      ? '保存中...'
                      : 'Saving...'
                    : language === 'zh'
                    ? '保存薪资计算'
                    : 'Save Salary Calculation'}
                </span>
              </button>
            )}

            {/* Unlock Button for Confirmed / Locked Records */}
            {canEditPayroll && isLockedStatus && !isUnlockOpen && (
              <button
                type="button"
                data-testid="unlock-payroll-btn"
                onClick={() => setIsUnlockOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 text-xs font-semibold whitespace-nowrap transition"
              >
                <Unlock className="w-4 h-4 shrink-0" />
                <span>{language === 'zh' ? '解锁修改' : 'Unlock for Correction'}</span>
              </button>
            )}

            {/* Close Icon */}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition"
              title={t.close}
              aria-label="Close salary detail"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Feedback Banner */}
        {feedback && (
          <div
            data-testid="drawer-feedback-banner"
            className={`px-4 py-3 rounded-xl text-xs font-medium flex items-center justify-between border ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            <span>{feedback.msg}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="text-slate-500 hover:text-slate-800 px-1"
              aria-label="Dismiss notification"
            >
              ×
            </button>
          </div>
        )}

        {/* Top 5-Column Employee Info Summary Strip */}
        <section
          data-testid="section-employee-info"
          className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden"
        >
          <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 lg:gap-5">
            <div className="min-w-0">
              <span className="text-[11px] font-medium text-slate-500 block">
                {language === 'zh' ? '银行及 ABA 开户姓名' : 'Bank & ABA Account Name'}
              </span>
              <span
                data-testid="header-aba-name"
                className="text-xs font-semibold text-slate-900 mt-1 block truncate"
              >
                {canViewBankInfo
                  ? effectiveProfile.abaAccountName
                    ? `ABA Bank · ${effectiveProfile.abaAccountName}`
                    : 'ABA Bank · —'
                  : 'Restricted'}
              </span>
            </div>

            <div className="min-w-0">
              <span className="text-[11px] font-medium text-slate-500 block">
                {language === 'zh' ? 'ABA 银行账号' : 'ABA Account Number'}
              </span>
              <span
                data-testid="header-bank-account"
                className="text-xs font-mono tabular-nums font-semibold text-slate-900 mt-1 block truncate"
              >
                {canViewBankInfo ? effectiveProfile.abaAccount || '—' : 'Restricted'}
              </span>
            </div>

            <div className="min-w-0">
              <span className="text-[11px] font-medium text-slate-500 block">
                {language === 'zh' ? 'Telegram 用户名' : 'Telegram Username'}
              </span>
              <span
                data-testid="header-telegram-username"
                className="text-xs font-semibold text-slate-900 mt-1 block truncate"
              >
                {telegramUsername.trim()
                  ? telegramUsername.trim().startsWith('@')
                    ? telegramUsername.trim()
                    : `@${telegramUsername.trim()}`
                  : '—'}
              </span>
            </div>

            <div className="min-w-0">
              <span className="text-[11px] font-medium text-slate-500 block">
                {language === 'zh' ? 'Telegram 绑定状态' : 'Telegram Binding'}
              </span>
              <div className="text-xs mt-1 flex items-center gap-1.5 flex-wrap">
                <span className="font-mono tabular-nums text-slate-700">
                  {telegramChatId || '—'}
                </span>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span
                  className={`font-semibold ${
                    bindingStatus === 'registered' ? 'text-emerald-600' : 'text-amber-600'
                  }`}
                >
                  {bindingStatus === 'registered'
                    ? language === 'zh'
                      ? '已绑定'
                      : 'Bound'
                    : bindingStatus === 'invalid_chat_id'
                    ? language === 'zh'
                      ? 'ID 无效'
                      : 'Invalid ID'
                    : language === 'zh'
                    ? '未绑定'
                    : 'Not Bound'}
                </span>
              </div>
            </div>

            <div className="min-w-0">
              <span className="text-[11px] font-medium text-slate-500 block">
                {language === 'zh' ? '发送与确认状态' : 'Delivery & Confirmation'}
              </span>
              <div className="text-xs mt-1 flex items-center gap-1.5 flex-wrap">
                <span className={`font-semibold ${deliveryToneClass}`}>{deliveryLabel}</span>
                <span className="text-slate-300" aria-hidden="true">
                  ·
                </span>
                <span className={`font-semibold ${confirmationToneClass}`}>
                  {confirmationLabel}
                </span>
              </div>
            </div>
          </div>

          {/* Payroll Lock Banner */}
          {isLockedStatus && (
            <div
              data-testid="payroll-locked-banner"
              className="px-6 py-3 bg-amber-50/80 border-t border-amber-200 text-xs flex items-start gap-2.5 text-amber-900"
            >
              <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  {record.confirmationStatus === 'confirmed'
                    ? 'Payroll record is locked (Confirmed by employee)'
                    : 'Payroll record is locked by HR'}
                </p>
                <p className="text-[11px] text-amber-800 mt-0.5">
                  Salary fields and custom items cannot be modified unless unlocked for correction with an audit reason.
                </p>
              </div>
            </div>
          )}

          {/* Inline Unlock Form */}
          {isUnlockOpen && (
            <form
              onSubmit={handleUnlockSubmit}
              data-testid="unlock-reason-form"
              className="px-6 py-4 bg-amber-50 border-t border-amber-200 space-y-3"
            >
              <div className="flex items-center gap-1.5 text-xs font-bold text-amber-900">
                <ShieldAlert className="w-4 h-4 text-amber-700" />
                <span>Unlock Confirmed Payroll Record for Correction</span>
              </div>
              <input
                type="text"
                data-testid="unlock-reason-input"
                value={unlockReasonInput}
                onChange={(e) => setUnlockReasonInput(e.target.value)}
                placeholder="Enter reason for unlocking (required for Audit Log)..."
                className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs outline-none focus:ring-2 focus:ring-amber-500"
                required
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsUnlockOpen(false);
                    setUnlockReasonInput('');
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-amber-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="confirm-unlock-btn"
                  disabled={isUnlocking}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-50"
                >
                  {isUnlocking ? 'Unlocking...' : 'Confirm Unlock'}
                </button>
              </div>
            </form>
          )}

          {/* Dispute Notice Banner (if disputed) */}
          {record.confirmationStatus === 'disputed' && (
            <div className="px-6 py-3 bg-rose-50 border-t border-rose-200 text-xs space-y-0.5">
              <div className="flex items-center gap-1.5 font-bold text-rose-900">
                <AlertTriangle className="w-4 h-4 text-rose-600" />
                <span>Employee Reported Salary Issue</span>
              </div>
              <p className="text-rose-800">
                "{record.disputeRemark || 'No specific explanation provided.'}"
              </p>
            </div>
          )}
        </section>
        </div>
      </header>

      {/* Scrollable Body: Left 4 Numbered Sections scroll while Right Final Salary Summary stays pinned */}
      <div
        data-testid="salary-detail-scroll-body"
        className="lg:flex-1 lg:min-h-0 lg:overflow-y-auto"
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-5">
          {/* Main 2-Column Layout: Left 4 Numbered Sections + Right Sticky Final Salary Summary */}
          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_368px] gap-6 items-start">
            {/* LEFT COLUMN */}
            <div className="space-y-5 min-w-0 pb-6">
            {/* 1. Basic Salary & Attendance (Strictly existing fields — NO Paid/Unpaid Leave Days) */}
            <section
              data-testid="section-earnings-allowances"
              className="bg-white rounded-2xl border border-slate-200/80 p-6 space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? '1. 基本工资与考勤' : '1. Basic Salary & Attendance'}
                </h3>
                <span className="text-xs text-slate-500">
                  Rule:{' '}
                  <strong className="font-semibold text-slate-700">
                    Strict Actual / Expected (0.5d step)
                  </strong>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {CORE_EARNINGS_FIELDS.map((field) => renderInputField(field))}
              </div>

              {liveBreakdown.calculationBlocked && (
                <div
                  role="alert"
                  data-testid="attendance-validation-error"
                  className="px-3.5 py-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2"
                >
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>
                    {liveBreakdown.calculationBlockReason ||
                      'Invalid attendance values. Please correct Expected Attendance and Actual Attendance.'}
                  </span>
                </div>
              )}

              <div className="pt-1 flex flex-wrap items-center gap-x-6 gap-y-1.5 text-xs text-slate-500">
                <div data-testid="attendance-leave-days-row">
                  {language === 'zh' ? '请假天数（无薪）' : 'Leave Days (Unpaid)'}:{' '}
                  <span
                    data-testid="value-leave-days"
                    className="font-mono tabular-nums font-semibold text-slate-900"
                  >
                    {liveBreakdown.calculationBlocked
                      ? '—'
                      : liveBreakdown.leaveDays !== null
                      ? `${formatAttendanceDays(liveBreakdown.leaveDays)} ${language === 'zh' ? '天' : liveBreakdown.leaveDays === 1 ? 'day' : 'days'}`
                      : '0 days'}
                  </span>
                </div>
                <div>
                  {language === 'zh' ? '日均工资（自动计算）' : 'Daily Wage'}:{' '}
                  <span
                    data-testid="value-daily_wage"
                    className="font-mono tabular-nums font-semibold text-slate-900"
                  >
                    {liveBreakdown.calculationBlocked
                      ? '—'
                      : formatMoneyUsd(liveBreakdown.dailyWage ?? 0)}
                  </span>
                </div>
                <div data-testid="attendance-earned-basic-row">
                  {language === 'zh' ? '实际出勤基本工资' : 'Earned Basic Salary'}:{' '}
                  <span
                    data-testid="value-earned-basic-salary"
                    className="font-mono tabular-nums font-semibold text-slate-900"
                  >
                    {liveBreakdown.calculationBlocked
                      ? '—'
                      : formatMoneyUsd(
                          liveBreakdown.earnedBasicSalary ?? liveBreakdown.basicSalary ?? 0
                        )}
                  </span>
                </div>
              </div>
            </section>

            {/* 2. Overtime Breakdown */}
            <section
              data-testid="overtime-section"
              className="bg-white rounded-2xl border border-slate-200/80 p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
                <div className="flex items-baseline gap-2.5">
                  <h3 className="text-sm font-bold text-slate-900">
                    {language === 'zh' ? '2. 加班明细' : '2. Overtime Breakdown'}
                  </h3>
                  {liveBreakdown.totalOvertime > 0 && (
                    <span
                      data-testid="overtime-section-total"
                      className="text-xs font-mono tabular-nums font-semibold text-emerald-700"
                    >
                      {formatMoneyUsd(liveBreakdown.totalOvertime)}
                    </span>
                  )}
                </div>

                {canModifyFields && (
                  <button
                    type="button"
                    data-testid="add-overtime-btn"
                    onClick={() =>
                      setOvertimeModal({
                        type: '',
                        unit: 'hour',
                        quantity: '',
                        rate: '',
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{language === 'zh' ? '添加加班项目' : 'Add Overtime Line'}</span>
                  </button>
                )}
              </div>

              {hasStructuredOvertime ? (
                <div className="divide-y divide-slate-100 border-t border-slate-100 -mx-6 px-6">
                  {overtimeRecords.map((item) => {
                    const isConfirmingDelete = pendingDeleteOvertime?.id === item.id;
                    const unitWord =
                      item.unit === 'day'
                        ? item.quantity === 1
                          ? 'Day'
                          : 'Days'
                        : item.quantity === 1
                        ? 'Hour'
                        : 'Hours';
                    const rateUnitWord = item.unit === 'day' ? 'day' : 'hour';

                    return (
                      <div
                        key={item.id}
                        data-testid="overtime-record-item"
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 break-words">
                            {item.type}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                            {item.unit === 'day' ? 'By Day' : 'By Hour'} · {Number(item.quantity)}{' '}
                            {unitWord} × {formatMoneyUsd(item.rate)} / {rateUnitWord}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-mono tabular-nums font-bold text-slate-900">
                            {formatMoneyUsd(item.total)}
                          </span>

                          {canModifyFields && !isConfirmingDelete && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                data-testid={`edit-overtime-${item.id}`}
                                onClick={() =>
                                  setOvertimeModal({
                                    editingId: item.id,
                                    type: item.type,
                                    unit: item.unit,
                                    quantity: String(item.quantity),
                                    rate: String(item.rate),
                                  })
                                }
                                className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded-md transition"
                                title="Edit overtime record"
                                aria-label={`Edit ${item.type}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                data-testid={`delete-overtime-${item.id}`}
                                onClick={() =>
                                  setPendingDeleteOvertime({
                                    id: item.id,
                                    type: item.type,
                                  })
                                }
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition"
                                title="Delete overtime record"
                                aria-label={`Delete ${item.type}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}

                          {canModifyFields && isConfirmingDelete && (
                            <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                              <span className="text-[11px] text-rose-800 font-medium">Delete?</span>
                              <button
                                type="button"
                                data-testid="confirm-delete-overtime-btn"
                                onClick={handleConfirmDeleteOvertime}
                                className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteOvertime(null)}
                                className="px-1.5 py-0.5 rounded text-slate-600 hover:bg-slate-200 text-[11px] font-medium"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : hasImportedOvertime ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                  {IMPORTED_OVERTIME_FIELDS.map((field) => renderInputField(field))}
                </div>
              ) : (
                <p data-testid="empty-overtime-state" className="text-xs text-slate-500">
                  {language === 'zh'
                    ? '本月暂无加班记录。'
                    : 'No overtime entries for this month.'}
                </p>
              )}
            </section>

            {/* 3. Custom Allowances */}
            <section
              data-testid="section-custom-allowances"
              className="bg-white rounded-2xl border border-slate-200/80 p-6 space-y-4"
            >
              <div className="flex items-center justify-between gap-3 pb-3.5 border-b border-slate-100">
                <h3 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? '3. 补贴与奖金项目' : '3. Custom Allowances'}
                </h3>

                {canModifyFields && (
                  <button
                    type="button"
                    data-testid="add-allowance-btn"
                    onClick={() =>
                      setItemModal({
                        category: 'allowance',
                        label: '',
                        amount: '',
                        description: '',
                      })
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 whitespace-nowrap transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{language === 'zh' ? '添加补贴' : 'Add Allowance'}</span>
                  </button>
                )}
              </div>

              {visibleOptionalAllowanceFields.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pb-2">
                  {visibleOptionalAllowanceFields.map((field) => {
                    const importedTitle = resolveImportedColumnLabel(
                      liveBreakdown.salaryFields,
                      field.key,
                      language === 'zh' ? field.labelZh : field.labelEn
                    );
                    return renderInputField(field, importedTitle);
                  })}
                </div>
              )}

              {customAllowances.length > 0 ? (
                <div className="divide-y divide-slate-100 border-t border-slate-100 -mx-6 px-6">
                  {customAllowances.map((item) => {
                    const isConfirmingDelete =
                      pendingDeleteItem?.category === 'allowance' &&
                      pendingDeleteItem.id === item.id;

                    return (
                      <div
                        key={item.id}
                        data-testid="custom-allowance-item"
                        className="py-3 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-900 break-words">
                            {item.label}
                          </p>
                          {item.description && (
                            <p className="text-[11px] text-slate-500 mt-0.5 break-words">
                              {item.description}
                            </p>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <span className="text-xs font-mono tabular-nums font-bold text-emerald-700">
                            {formatMoneyUsd(item.amount)}
                          </span>

                          {canModifyFields && !isConfirmingDelete && (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                data-testid={`edit-custom-allowance-${item.id}`}
                                onClick={() =>
                                  setItemModal({
                                    category: 'allowance',
                                    editingId: item.id,
                                    label: item.label,
                                    amount: String(item.amount),
                                    description: item.description || '',
                                  })
                                }
                                className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded-md transition"
                                title="Edit allowance"
                                aria-label={`Edit ${item.label}`}
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                data-testid={`delete-custom-allowance-${item.id}`}
                                onClick={() =>
                                  setPendingDeleteItem({
                                    category: 'allowance',
                                    id: item.id,
                                    label: item.label,
                                  })
                                }
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition"
                                title="Delete allowance"
                                aria-label={`Delete ${item.label}`}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}

                          {canModifyFields && isConfirmingDelete && (
                            <div className="flex items-center gap-1.5 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                              <span className="text-[11px] text-rose-800 font-medium">Delete?</span>
                              <button
                                type="button"
                                data-testid="confirm-delete-custom-item-btn"
                                onClick={handleConfirmDeleteCustomItem}
                                className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingDeleteItem(null)}
                                className="px-1.5 py-0.5 rounded text-slate-600 hover:bg-slate-200 text-[11px] font-medium"
                              >
                                Cancel
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : visibleOptionalAllowanceFields.length === 0 ? (
                <p className="text-xs text-slate-500">
                  {language === 'zh' ? '暂无自定义补贴项目。' : 'No custom allowances added.'}
                </p>
              ) : null}
            </section>

            {/* 4. Deductions, Advances & Tax */}
            {(() => {
              const legacyDeductionRows = DEDUCTION_STANDARD_FIELDS.map((field) => {
                const parsed = parseNumericValue(draftInputs[field.key]);
                if (parsed === null || parsed <= 0) return null;
                return {
                  field,
                  label:
                    field.key === PAYROLL_KEYS.SALARY_TAX
                      ? 'Salary Tax'
                      : field.key === PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION
                      ? 'បសស (Social Security)'
                      : language === 'zh'
                      ? field.labelZh
                      : field.labelEn,
                  amount: parsed,
                };
              }).filter((r): r is { field: FieldConfig; label: string; amount: number } => r !== null);

              const hasSalaryTax =
                customDeductions.some(isSalaryTaxDeductionItem) ||
                legacyDeductionRows.some((r) => r.field.key === PAYROLL_KEYS.SALARY_TAX);
              const hasSocialSecurity =
                customDeductions.some(isSocialSecurityDeductionItem) ||
                legacyDeductionRows.some(
                  (r) => r.field.key === PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION
                );

              const hasAnyDeductionRow =
                legacyDeductionRows.length > 0 || customDeductions.length > 0;
              const activeExchangeRate =
                taxSnapshot?.exchangeRateKhr ?? payrollTaxSettings.exchangeRateKhr;
              const convertedKhr = Math.round(
                liveBreakdown.totalIncome * activeExchangeRate
              );

              return (
                <section
                  data-testid="section-deductions-tax"
                  className="bg-white rounded-2xl border border-slate-200/80 p-6 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3.5 border-b border-slate-100">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-bold text-slate-900">
                        {language === 'zh'
                          ? '4. 扣款、预支与税金'
                          : '4. Deductions, Advances & Tax'}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {language === 'zh'
                          ? '可自定义调整、删除或重新添加薪资税、社保 (បសស) 与其他扣款项目。税率仅在 CMS 显示。'
                          : 'Edit, remove, or add Salary Tax, បសស (Social Security), and custom deductions. Tax rates are CMS-only and never sent to Telegram.'}
                      </p>
                    </div>

                    {canModifyFields && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {!hasSalaryTax && (
                          <button
                            type="button"
                            data-testid="quick-add-salary-tax-btn"
                            onClick={handleQuickAddSalaryTax}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-semibold transition"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Salary Tax</span>
                          </button>
                        )}
                        {!hasSocialSecurity && (
                          <button
                            type="button"
                            data-testid="quick-add-social-security-btn"
                            onClick={handleQuickAddSocialSecurity}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 text-xs font-semibold transition"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>{payrollTaxSettings.socialSecurity.label || 'បសស'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid="add-deduction-btn"
                          onClick={() =>
                            setItemModal({
                              category: 'deduction',
                              label: '',
                              amount: '',
                              description: '',
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold whitespace-nowrap shrink-0 transition"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          <span>{language === 'zh' ? '自定义扣款' : 'Custom Deduction'}</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Exchange Rate & Tax Snapshot Info Strip (CMS-only) */}
                  <div
                    data-testid="record-exchange-rate-banner"
                    className="px-3.5 py-2.5 rounded-xl bg-slate-50 border border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600"
                  >
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      <span className="inline-flex items-center gap-1.5">
                        <ArrowRightLeft className="w-3.5 h-3.5 text-slate-400" />
                        <span>Exchange Rate Used:</span>
                        <strong
                          data-testid="record-exchange-rate-value"
                          className="font-mono text-slate-900"
                        >
                          1 USD = {activeExchangeRate.toLocaleString('en-US')} KHR
                        </strong>
                        {taxSnapshot ? (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                            Record Snapshot
                          </span>
                        ) : (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600 font-medium">
                            Historical (Global Default)
                          </span>
                        )}
                      </span>
                      {!liveBreakdown.calculationBlocked && liveBreakdown.totalIncome > 0 && (
                        <span className="font-mono tabular-nums text-slate-500">
                          Taxable Equiv: {convertedKhr.toLocaleString('en-US')} KHR
                        </span>
                      )}
                    </div>

                    {canModifyFields && !taxSnapshot && (!hasSalaryTax || !hasSocialSecurity) && (
                      <button
                        type="button"
                        data-testid="apply-global-tax-defaults-btn"
                        onClick={handleApplyGlobalDefaultsToRecord}
                        className="text-[11px] font-semibold text-blue-700 hover:text-blue-800 underline underline-offset-2"
                      >
                        Apply Global Tax &amp; {payrollTaxSettings.socialSecurity.label || 'បសស'} Defaults
                      </button>
                    )}
                  </div>

                  {hasAnyDeductionRow ? (
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <table className="w-full text-left text-xs border-collapse" data-testid="deductions-table">
                        <thead>
                          <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                            <th className="py-2.5 px-4">Deduction Item</th>
                            <th className="py-2.5 px-3 text-center w-24">Rate</th>
                            <th className="py-2.5 px-4 text-right w-28">Amount</th>
                            {canModifyFields && (
                              <th className="py-2.5 px-3 text-right w-24">Actions</th>
                            )}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {/* Legacy standard deduction fields stored in salaryFields */}
                          {legacyDeductionRows.map(({ field, label, amount }) => {
                            const legacyId = `legacy_${field.key}`;
                            const isConfirmingDelete =
                              pendingDeleteItem?.category === 'deduction' &&
                              pendingDeleteItem.id === legacyId;
                            return (
                              <tr
                                key={legacyId}
                                data-testid={`legacy-deduction-row-${field.testId}`}
                                className="hover:bg-slate-50/50"
                              >
                                <td className="py-3 px-4">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-semibold text-slate-900">{label}</span>
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                                      Record
                                    </span>
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-center font-mono text-slate-400">
                                  —
                                </td>
                                <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-rose-600">
                                  -{formatMoneyUsd(amount)}
                                </td>
                                {canModifyFields && (
                                  <td className="py-3 px-3 text-right">
                                    {!isConfirmingDelete ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          data-testid={`edit-legacy-deduction-${field.testId}`}
                                          onClick={() =>
                                            setItemModal({
                                              category: 'deduction',
                                              legacyFieldKey: field.key,
                                              label,
                                              amount: String(amount),
                                              description: '',
                                            })
                                          }
                                          className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded-md transition"
                                          title={`Edit ${label}`}
                                          aria-label={`Edit ${label}`}
                                        >
                                          <Pencil className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          data-testid={`delete-legacy-deduction-${field.testId}`}
                                          onClick={() =>
                                            setPendingDeleteItem({
                                              category: 'deduction',
                                              id: legacyId,
                                              legacyFieldKey: field.key,
                                              label,
                                            })
                                          }
                                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition"
                                          title={`Delete ${label}`}
                                          aria-label={`Delete ${label}`}
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                                        <button
                                          type="button"
                                          data-testid="confirm-delete-custom-item-btn"
                                          onClick={handleConfirmDeleteCustomItem}
                                          className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                                        >
                                          Confirm
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setPendingDeleteItem(null)}
                                          className="px-1.5 py-0.5 rounded text-slate-600 hover:bg-slate-200 text-[11px] font-medium"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}

                          {/* Managed & Custom Deductions */}
                          {customDeductions.map((item) => {
                            const isConfirmingDelete =
                              pendingDeleteItem?.category === 'deduction' &&
                              pendingDeleteItem.id === item.id;
                            const isTax = isSalaryTaxDeductionItem(item);
                            const isSs = isSocialSecurityDeductionItem(item);

                            return (
                              <tr
                                key={item.id}
                                data-testid={
                                  isTax
                                    ? 'deduction-row-salary-tax'
                                    : isSs
                                    ? 'deduction-row-social-security'
                                    : 'custom-deduction-item'
                                }
                                className="hover:bg-slate-50/50"
                              >
                                <td className="py-3 px-4 min-w-0">
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-semibold text-slate-900 break-words">
                                      {item.label}
                                    </span>
                                    {(isTax || isSs) && (
                                      <span
                                        className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${
                                          item.isManualOverride
                                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                            : 'bg-blue-50 text-blue-700 border border-blue-200'
                                        }`}
                                      >
                                        {item.isManualOverride ? 'Custom Override' : 'Auto'}
                                      </span>
                                    )}
                                  </div>
                                  {item.description && (
                                    <p className="text-[11px] text-slate-500 mt-0.5 break-words">
                                      {item.description}
                                    </p>
                                  )}
                                </td>

                                <td
                                  data-testid={
                                    isTax
                                      ? 'salary-tax-rate-cell'
                                      : isSs
                                      ? 'social-security-rate-cell'
                                      : undefined
                                  }
                                  className="py-3 px-3 text-center font-mono tabular-nums"
                                >
                                  {item.rateDisplay ? (
                                    <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-semibold text-[11px]">
                                      {item.rateDisplay}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400">—</span>
                                  )}
                                </td>

                                <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-rose-600">
                                  -{formatMoneyUsd(item.amount)}
                                </td>

                                {canModifyFields && (
                                  <td className="py-3 px-3 text-right">
                                    {!isConfirmingDelete ? (
                                      <div className="inline-flex items-center gap-1">
                                        <button
                                          type="button"
                                          data-testid={`edit-custom-deduction-${item.id}`}
                                          onClick={() =>
                                            setItemModal({
                                              category: 'deduction',
                                              editingId: item.id,
                                              label: item.label,
                                              amount: String(item.amount),
                                              description: item.description || '',
                                            })
                                          }
                                          className="p-1.5 text-slate-400 hover:text-blue-700 hover:bg-blue-50 rounded-md transition"
                                          title="Edit deduction"
                                          aria-label={`Edit ${item.label}`}
                                        >
                                          <Pencil className="w-3.5 h-3.5" />
                                        </button>
                                        <button
                                          type="button"
                                          data-testid={`delete-custom-deduction-${item.id}`}
                                          onClick={() =>
                                            setPendingDeleteItem({
                                              category: 'deduction',
                                              id: item.id,
                                              label: item.label,
                                            })
                                          }
                                          className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-md transition"
                                          title="Delete deduction"
                                          aria-label={`Delete ${item.label}`}
                                        >
                                          <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                      </div>
                                    ) : (
                                      <div className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                                        <button
                                          type="button"
                                          data-testid="confirm-delete-custom-item-btn"
                                          onClick={handleConfirmDeleteCustomItem}
                                          className="px-2 py-0.5 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold"
                                        >
                                          Confirm
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setPendingDeleteItem(null)}
                                          className="px-1.5 py-0.5 rounded text-slate-600 hover:bg-slate-200 text-[11px] font-medium"
                                        >
                                          Cancel
                                        </button>
                                      </div>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}
                        </tbody>
                        <tfoot>
                          <tr className="bg-slate-50 border-t border-slate-200">
                            <td className="py-2.5 px-4 font-bold text-slate-800">
                              {language === 'zh' ? '扣款合计' : 'Total Deductions'}
                            </td>
                            <td className="py-2.5 px-3" />
                            <td
                              data-testid="deductions-table-total"
                              className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-rose-700"
                            >
                              -{formatMoneyUsd(liveBreakdown.totalDeductions)}
                            </td>
                            {canModifyFields && <td className="py-2.5 px-3" />}
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : (
                    <p data-testid="empty-deductions-state" className="text-xs text-slate-500">
                      {language === 'zh' ? '暂无扣款项目。' : 'No deductions configured for this record.'}
                    </p>
                  )}
                </section>
              );
            })()}

            {/* Collapsible Additional Settings (Leave Rules) */}
            <section
              data-testid="section-additional-settings"
              className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden"
            >
              <button
                type="button"
                data-testid="additional-settings-toggle"
                onClick={() => setIsAdditionalOpen((prev) => !prev)}
                aria-expanded={isAdditionalOpen}
                className="w-full px-6 py-4 flex items-center justify-between text-left hover:bg-slate-50/70 transition"
              >
                <span className="text-xs font-semibold text-slate-700">
                  {language === 'zh'
                    ? '其他设置（休假规则）'
                    : 'Additional Settings (Leave Rules)'}
                </span>
                {isAdditionalOpen ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {isAdditionalOpen && (
                <div className="px-6 pb-6 pt-2 border-t border-slate-100 space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    {EXTRA_EDITABLE_FIELDS.map((field) => renderInputField(field))}
                  </div>

                  {canModifyFields && confirmationStatus === 'disputed' && (
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Dispute Explanation Remark
                      </label>
                      <textarea
                        value={disputeRemark}
                        onChange={(e) => {
                          setHasUnsavedDraftChanges(true);
                          setDisputeRemark(e.target.value);
                        }}
                        rows={2}
                        placeholder="Enter reason for dispute..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs bg-white outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20"
                      />
                    </div>
                  )}

                  {record.unlockedAt && (
                    <div className="pt-2 border-t border-slate-100 text-[11px] text-slate-500">
                      Last unlocked by <strong className="text-slate-700">{record.unlockedBy}</strong> on{' '}
                      {new Date(record.unlockedAt).toLocaleString()} · Reason: "{record.unlockReason}"
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          {/* RIGHT COLUMN: Sticky Final Salary Summary Card */}
          <aside
            data-testid="section-salary-summary"
            className="bg-white rounded-2xl border border-slate-200/80 p-6 lg:sticky lg:top-5 space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">
                {language === 'zh' ? '最终薪资汇总' : 'Final Salary Summary'}
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {language === 'zh'
                  ? '实时只读核算（美元 USD，保留 2 位小数）'
                  : 'Read-only live calculation (USD, rounded to 2 decimals)'}
              </p>
            </div>

            <div className="space-y-3 pt-2 text-xs">
              <div className="flex items-center justify-between gap-4">
                <span className="text-slate-600">
                  {language === 'zh' ? '实际出勤基本工资' : 'Earned Basic Salary'}
                </span>
                <span
                  data-testid="summary-earned-basic-salary"
                  className="font-mono tabular-nums font-semibold text-slate-900"
                >
                  {liveBreakdown.calculationBlocked
                    ? '—'
                    : formatMoneyUsd(
                        liveBreakdown.earnedBasicSalary ?? liveBreakdown.basicSalary ?? 0
                      )}
                </span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="text-slate-600">
                  {language === 'zh' ? '加班总计' : 'Total Overtime'}{' '}
                  <span className="text-slate-400">{overtimeQuantityBadge}</span>
                </span>
                <span
                  data-testid="section-total-overtime"
                  className="font-mono tabular-nums font-semibold text-slate-900"
                >
                  {formatMoneyUsd(liveBreakdown.totalOvertime)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="text-slate-600">
                  {language === 'zh' ? '补贴合计' : 'Total Allowances'}
                </span>
                <span
                  data-testid="section-total-allowances"
                  className="font-mono tabular-nums font-semibold text-slate-900"
                >
                  {formatMoneyUsd(liveBreakdown.totalAllowances)}
                </span>
              </div>
            </div>

            <div className="border-t border-slate-100 pt-3.5 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-4">
                <span className="font-bold text-slate-900">
                  {language === 'zh' ? '总收入 (Total Income)' : 'Total Income'}
                </span>
                <span
                  data-testid="summary-total-earnings"
                  className="font-mono tabular-nums font-bold text-slate-900"
                >
                  {liveBreakdown.calculationBlocked
                    ? '—'
                    : formatMoneyUsd(liveBreakdown.totalIncome)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-4">
                <span className="font-medium text-rose-600">
                  {language === 'zh' ? '扣款合计' : 'Total Deductions'}
                </span>
                <span
                  data-testid="summary-total-deductions"
                  className="font-mono tabular-nums font-semibold text-rose-600"
                >
                  -{formatMoneyUsd(liveBreakdown.totalDeductions)}
                </span>
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4 flex items-baseline justify-between gap-3">
              <span className="text-sm font-bold text-slate-900">
                {language === 'zh' ? '实发薪资 (USD)' : 'Net Salary (USD)'}
              </span>
              <span
                data-testid="summary-net-salary"
                className="text-3xl font-extrabold font-mono tabular-nums text-slate-900 tracking-tight"
              >
                {liveBreakdown.calculationBlocked
                  ? '—'
                  : formatMoneyUsd(liveBreakdown.netSalary)}
              </span>
            </div>

            {/* Direct Send Telegram Action inside Summary Card when permitted */}
            {canSendTelegram && (
              <div className="pt-2 border-t border-slate-100">
                <button
                  type="button"
                  data-testid="send-single-telegram-btn"
                  onClick={handleSendTelegram}
                  disabled={
                    isSending ||
                    bindingStatus !== 'registered' ||
                    liveBreakdown.calculationBlocked ||
                    Object.keys(fieldErrors).length > 0
                  }
                  className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold border transition ${
                    bindingStatus === 'registered' && !liveBreakdown.calculationBlocked
                      ? 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                      : 'bg-slate-50 text-slate-400 border-slate-200 cursor-not-allowed'
                  }`}
                  title={
                    liveBreakdown.calculationBlocked
                      ? liveBreakdown.calculationBlockReason || 'Fix attendance values first'
                      : bindingStatus === 'registered'
                      ? 'Send private salary notification via Telegram'
                      : 'Employee Telegram Chat ID not registered'
                  }
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {isSending
                      ? language === 'zh'
                        ? '发送中...'
                        : 'Sending...'
                      : effectiveMessageStatus === 'sent'
                      ? language === 'zh'
                        ? '重新发送 Telegram 工资单'
                        : 'Resend Telegram Payslip'
                      : language === 'zh'
                      ? '发送 Telegram 工资单'
                      : 'Send Telegram Payslip'}
                  </span>
                </button>
              </div>
            )}
          </aside>
          </div>
        </div>
      </div>

      {/* Telegram Message Preview Modal */}
      {isTelegramPreviewOpen && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/60 flex items-center justify-center p-4"
          data-testid="telegram-preview-modal"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div>
                <h4 className="text-sm font-bold text-slate-900">
                  {language === 'zh' ? 'Telegram 工资单消息预览' : 'Preview Telegram Message'}
                </h4>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  {effectiveProfile.employeeName} ({effectiveProfile.employeeId}) · {record.payrollMonth}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsTelegramPreviewOpen(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded"
                aria-label="Close preview"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 pt-3 pb-2 border-b border-slate-100 flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setTelegramPreviewTab('summary')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  telegramPreviewTab === 'summary'
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {language === 'zh' ? '主通知消息' : 'Notification Summary'}
              </button>
              <button
                type="button"
                onClick={() => setTelegramPreviewTab('detail')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                  telegramPreviewTab === 'detail'
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {language === 'zh' ? '薪资明细消息' : 'Full Salary Details'}
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 bg-slate-50/70">
              <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-800 bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
                {telegramPreviewText}
              </pre>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0 bg-white">
              <button
                type="button"
                onClick={() => setIsTelegramPreviewOpen(false)}
                className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 transition"
              >
                {t.close}
              </button>
              {canSendTelegram && (
                <button
                  type="button"
                  onClick={async () => {
                    await handleSendTelegram();
                    setIsTelegramPreviewOpen(false);
                  }}
                  disabled={
                    isSending ||
                    bindingStatus !== 'registered' ||
                    liveBreakdown.calculationBlocked ||
                    Object.keys(fieldErrors).length > 0
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {isSending
                      ? 'Sending...'
                      : effectiveMessageStatus === 'sent'
                      ? 'Resend Telegram'
                      : 'Send Telegram'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Custom Allowance or Deduction Modal */}
      {itemModal && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/60 flex items-center justify-center p-4"
          data-testid="custom-item-modal"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">
                {itemModal.editingId || itemModal.legacyFieldKey
                  ? itemModal.category === 'allowance'
                    ? 'Edit Custom Allowance'
                    : 'Edit Deduction'
                  : itemModal.category === 'allowance'
                  ? 'Add Custom Allowance'
                  : 'Add Custom Deduction'}
              </h4>
              <button
                type="button"
                onClick={() => setItemModal(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCustomItemModal} className="p-5 space-y-4 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  {itemModal.category === 'allowance' ? 'Allowance Name' : 'Deduction Name'} (Khmer / English)
                </label>
                <input
                  type="text"
                  data-testid="custom-item-name-input"
                  value={itemModal.label}
                  disabled={Boolean(itemModal.legacyFieldKey)}
                  onChange={(e) =>
                    setItemModal({ ...itemModal, label: e.target.value, error: undefined })
                  }
                  placeholder={
                    itemModal.category === 'allowance'
                      ? 'e.g. ប្រាក់ឧបត្ថម្ភអាហារ / Meal Allowance'
                      : 'e.g. ការកាត់ប្រាក់ឯកសណ្ឋាន / Uniform Deduction'
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 outline-none focus:ring-2 focus:ring-blue-500 text-slate-900 disabled:bg-slate-100 disabled:text-slate-500"
                  required
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Amount ($)</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-mono">
                    $
                  </span>
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid="custom-item-amount-input"
                    value={itemModal.amount}
                    onChange={(e) =>
                      setItemModal({ ...itemModal, amount: e.target.value, error: undefined })
                    }
                    placeholder="0.00"
                    className="w-full pl-7 pr-3 py-2 rounded-lg border border-slate-300 font-mono tabular-nums font-semibold outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  Description (Optional)
                </label>
                <textarea
                  data-testid="custom-item-description-input"
                  value={itemModal.description}
                  onChange={(e) =>
                    setItemModal({ ...itemModal, description: e.target.value, error: undefined })
                  }
                  rows={2}
                  placeholder="Optional explanation or note..."
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                />
              </div>

              {itemModal.error && (
                <p className="text-xs font-medium text-rose-600">{itemModal.error}</p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setItemModal(null)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="save-custom-item-btn"
                  disabled={isSaving}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
                >
                  {isSaving ? 'Saving...' : 'Save Item'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add / Edit Overtime Modal */}
      {overtimeModal && (
        <div
          className="fixed inset-0 z-[60] bg-slate-900/60 flex items-center justify-center p-4"
          data-testid="overtime-modal"
        >
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h4 className="text-sm font-bold text-slate-900">
                {overtimeModal.editingId ? 'Edit Overtime Record' : 'Add Overtime Record'}
              </h4>
              <button
                type="button"
                onClick={() => setOvertimeModal(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded"
                aria-label="Close overtime modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveOvertimeModal} className="p-5 space-y-4 text-xs">
              {overtimeRecords.length === 0 &&
                !overtimeModal.editingId &&
                liveBreakdown.overtimePay !== null &&
                liveBreakdown.overtimePay > 0 && (
                  <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-900">
                    Imported Overtime Pay ({formatMoneyUsd(liveBreakdown.overtimePay)}) is currently set. Adding structured overtime entries replaces that single imported amount so overtime is never double-counted.
                  </div>
                )}

              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  Overtime Description / Type (Khmer / English)
                </label>
                <input
                  type="text"
                  data-testid="overtime-type-input"
                  value={overtimeModal.type}
                  onChange={(e) =>
                    setOvertimeModal({ ...overtimeModal, type: e.target.value, error: undefined })
                  }
                  placeholder="e.g. Regular Overtime / ថែមម៉ោងថ្ងៃឈប់សម្រាក"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                  required
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1.5">
                  Overtime Unit
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    data-testid="overtime-unit-hour"
                    onClick={() =>
                      setOvertimeModal({ ...overtimeModal, unit: 'hour', error: undefined })
                    }
                    className={`py-2 px-3 rounded-lg border text-xs font-semibold transition ${
                      overtimeModal.unit === 'hour'
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    By Hour
                  </button>
                  <button
                    type="button"
                    data-testid="overtime-unit-day"
                    onClick={() =>
                      setOvertimeModal({ ...overtimeModal, unit: 'day', error: undefined })
                    }
                    className={`py-2 px-3 rounded-lg border text-xs font-semibold transition ${
                      overtimeModal.unit === 'day'
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    By Day
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    {overtimeModal.unit === 'day'
                      ? 'Number of Overtime Days'
                      : 'Number of Overtime Hours'}
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    data-testid="overtime-quantity-input"
                    value={overtimeModal.quantity}
                    onChange={(e) =>
                      setOvertimeModal({
                        ...overtimeModal,
                        quantity: e.target.value,
                        error: undefined,
                      })
                    }
                    placeholder={overtimeModal.unit === 'day' ? 'e.g. 1.5' : 'e.g. 5'}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono tabular-nums font-semibold outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                    required
                  />
                </div>

                <div>
                  <label className="font-semibold text-slate-700 block mb-1">
                    {overtimeModal.unit === 'day'
                      ? 'Overtime Rate per Day ($)'
                      : 'Overtime Rate per Hour ($)'}
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-mono">
                      $
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      data-testid="overtime-rate-input"
                      value={overtimeModal.rate}
                      onChange={(e) =>
                        setOvertimeModal({
                          ...overtimeModal,
                          rate: e.target.value,
                          error: undefined,
                        })
                      }
                      placeholder="0.00"
                      className="w-full pl-7 pr-3 py-2 rounded-lg border border-slate-300 font-mono tabular-nums font-semibold outline-none focus:ring-2 focus:ring-blue-500 text-slate-900"
                      required
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 flex items-center justify-between">
                <span className="font-semibold text-slate-700">Calculated Overtime Total</span>
                <span
                  data-testid="overtime-modal-total"
                  className="text-sm font-mono tabular-nums font-extrabold text-emerald-800"
                >
                  {(() => {
                    const q = Number(String(overtimeModal.quantity).replace(/[,\s]/g, ''));
                    const r = Number(String(overtimeModal.rate).replace(/[$,\s]/g, ''));
                    if (
                      overtimeModal.quantity.trim() !== '' &&
                      overtimeModal.rate.trim() !== '' &&
                      Number.isFinite(q) &&
                      Number.isFinite(r) &&
                      q >= 0 &&
                      r >= 0
                    ) {
                      return formatMoneyUsd(calculateOvertimeLineTotal(q, r));
                    }
                    return formatMoneyUsd(0);
                  })()}
                </span>
              </div>

              {overtimeModal.error && (
                <p className="text-xs font-medium text-rose-600">{overtimeModal.error}</p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOvertimeModal(null)}
                  className="px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="save-overtime-btn"
                  disabled={isSaving}
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50"
                >
                  {isSaving ? 'Saving...' : 'Save Overtime'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
