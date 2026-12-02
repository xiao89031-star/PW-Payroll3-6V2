import React, { useState, useEffect, useRef } from 'react';
import { Employee, Language, PayrollMonth, PayrollRecord, PayrollTaxSettings, TelegramBindingStatus, MessageStatus, ConfirmationStatus } from '../types';
import { translations } from '../i18n/translations';
import {
  createPayrollMonth,
  createPayrollRecordsAuthoritatively,
  savePayrollRecordAuthoritatively,
  unlockPayrollRecordAuthoritatively,
  deletePayrollRecord,
  copyPreviousMonthRecords,
} from '../services/db';
import { exportPayrollToCSV, getTelegramBindingStatus } from '../utils/excelParser';
import {
  downloadProfessionalPayrollTemplate,
  exportProfessionalPayrollToExcel,
  getProfessionalExportFilename,
  getProfessionalTemplateFilename,
} from '../utils/professionalPayrollExcel';
import { getEffectiveMessageStatus, parseNetPayInput } from '../utils/payrollDelivery';
import { calculatePayrollBreakdown, PAYROLL_KEYS } from '../utils/payrollCalculator';
import { applyDefaultTaxAndSocialSecurityToRecord, DEFAULT_PAYROLL_TAX_SETTINGS } from '../utils/payrollTaxEngine';
import {
  filterEmployeesByQuery,
  formatEmployeeSearchOption,
  getAddedEmployeeIdsForMonth,
  getAlreadyAddedTooltipText,
  isEmployeeAddedInMonth,
  normalizeEmployeeIdKey,
  removeSelectedEmployeeId,
  toggleSelectedEmployeeId,
  validateNewPayrollRecordBatch,
} from '../utils/employeeSearch';
import { useAuth } from '../context/AuthContext';
import { auth } from '../firebase';
import { getApiUrl } from '../utils/apiClient';
import { ExcelUploadModal } from './ExcelUploadModal';
import { SalaryDetailDrawer } from './SalaryDetailDrawer';
import { SendTelegramConfirmModal } from './SendTelegramConfirmModal';
import {
  Calendar,
  FileSpreadsheet,
  FileText,
  Plus,
  Copy,
  Download,
  ChevronDown,
  Search,
  Eye,
  Edit2,
  Trash2,
  AlertCircle,
  CheckCircle2,
  X,
  CreditCard,
  Send,
  Building,
  Sparkles,
  AlertTriangle,
  Clock,
  RotateCcw,
  ShieldCheck,
  Check,
  Filter,
} from 'lucide-react';

interface PayrollManagementProps {
  payrollMonths: PayrollMonth[];
  selectedMonth: PayrollMonth | null;
  records: PayrollRecord[];
  employees: Employee[];
  payrollTaxSettings?: PayrollTaxSettings;
  language: Language;
  onSelectMonth: (month: PayrollMonth) => void;
  onRefresh: () => Promise<void>;
}

export const PayrollManagement: React.FC<PayrollManagementProps> = ({
  payrollMonths,
  selectedMonth,
  records,
  employees,
  payrollTaxSettings = DEFAULT_PAYROLL_TAX_SETTINGS,
  language,
  onSelectMonth,
  onRefresh,
}) => {
  const { user, isSuperAdmin, isViewer, hasPermission } = useAuth();
  const canSendTelegram = !isViewer && hasPermission('telegram_send');
  const canEditPayroll = !isViewer && hasPermission('payroll');
  const canViewBankInfo =
    isSuperAdmin || (hasPermission('payroll') && hasPermission('employees'));
  const t = translations[language];
  const adminEmail = user?.email || 'hr_admin';

  const [searchTerm, setSearchTerm] = useState('');
  const [filterBinding, setFilterBinding] = useState<string>('all');
  const [filterMessage, setFilterMessage] = useState<string>('all');
  const [filterConfirmation, setFilterConfirmation] = useState<string>('all');

  const [isCreateMonthOpen, setIsCreateMonthOpen] = useState(false);
  const [isCopyModalOpen, setIsCopyModalOpen] = useState(false);
  const [isUploadExcelOpen, setIsUploadExcelOpen] = useState(false);
  const [isSendTelegramModalOpen, setIsSendTelegramModalOpen] = useState(false);
  const [viewingRecord, setViewingRecord] = useState<PayrollRecord | null>(null);
  const [startDrawerInEdit, setStartDrawerInEdit] = useState(false);
  const [deletingRecord, setDeletingRecord] = useState<PayrollRecord | null>(null);
  const [isAddRecordOpen, setIsAddRecordOpen] = useState(false);

  // Create Month Form states
  const [newMonthYear, setNewMonthYear] = useState<number>(2026);
  const [newMonthNum, setNewMonthNum] = useState<number>(11);
  const [newMonthTitle, setNewMonthTitle] = useState('November 2026');

  // Copy Month state
  const [sourceMonthId, setSourceMonthId] = useState<string>('');

  // Add Record Form states
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<string[]>([]);
  const [employeeSearchQuery, setEmployeeSearchQuery] = useState('');
  const [addNetPayInput, setAddNetPayInput] = useState<string>('');
  const [addRecordError, setAddRecordError] = useState<string | null>(null);
  const [hoveredDisabledTooltip, setHoveredDisabledTooltip] = useState<{
    employeeId: string;
    top: number;
    left: number;
    right: number;
    height: number;
  } | null>(null);

  useEffect(() => {
    setSelectedEmployeeIds([]);
    setHoveredDisabledTooltip(null);
    setAddRecordError(null);
  }, [selectedMonth?.monthId]);

  useEffect(() => {
    if (!isAddRecordOpen) {
      setHoveredDisabledTooltip(null);
    }
  }, [isAddRecordOpen]);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [sendingSingleId, setSendingSingleId] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<{ text: string; type?: 'success' | 'error' } | null>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        exportMenuRef.current &&
        !exportMenuRef.current.contains(event.target as Node)
      ) {
        setIsExportMenuOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isExportMenuOpen]);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 4000);
  };

  const handleDownloadTemplate = async () => {
    if (isDownloadingTemplate) return;
    setIsExportMenuOpen(false);
    setIsDownloadingTemplate(true);
    try {
      await downloadProfessionalPayrollTemplate({
        monthId: selectedMonth?.monthId || null,
        monthTitle: selectedMonth?.title || null,
        exchangeRateKhr: payrollTaxSettings?.exchangeRateKhr ?? null,
      });
      const filename = getProfessionalTemplateFilename();
      showToast(
        language === 'zh'
          ? `已下载双语工资表模板 (${filename} — 包含 English Template 与 中文模板)`
          : `Downloaded Bilingual Payroll Template (${filename} — English Template & 中文模板)`
      );
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Failed to download template.', 'error');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const handleExportFormat = async (format: 'xlsx' | 'csv') => {
    if (!selectedMonth || isExportingExcel) return;
    setIsExportMenuOpen(false);
    if (format === 'csv') {
      try {
        exportPayrollToCSV(selectedMonth.title, records);
        showToast(
          language === 'zh'
            ? `已导出 ${selectedMonth.title} CSV (.csv)`
            : `Exported ${selectedMonth.title} to CSV (.csv)`
        );
      } catch (err) {
        console.error(err);
        showToast(err instanceof Error ? err.message : 'Failed to export CSV file.', 'error');
      }
      return;
    }

    setIsExportingExcel(true);
    try {
      await exportProfessionalPayrollToExcel({
        monthId: selectedMonth.monthId,
        monthTitle: selectedMonth.title,
        records,
        employees,
        payrollTaxSettings: payrollTaxSettings || DEFAULT_PAYROLL_TAX_SETTINGS,
      });
      const filename = getProfessionalExportFilename(selectedMonth.monthId);
      showToast(
        language === 'zh'
          ? `已导出双语专业工资表 (${filename} — 包含 English Template 与 中文模板)`
          : `Exported Payroll Excel (${filename} — English Template & 中文模板)`
      );
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Failed to export payroll file.', 'error');
    } finally {
      setIsExportingExcel(false);
    }
  };

  // Month creation
  const handleCreateMonth = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      const padMonth = String(newMonthNum).padStart(2, '0');
      const monthId = `${newMonthYear}-${padMonth}`;

      await createPayrollMonth(
        {
          monthId,
          title: newMonthTitle || `${monthId}`,
          year: newMonthYear,
          month: newMonthNum,
          status: 'draft',
          totalEmployees: 0,
          totalAmount: 0,
          createdDate: new Date().toISOString(),
          updatedDate: new Date().toISOString(),
        },
        adminEmail
      );

      showToast(`Created payroll cycle ${newMonthTitle}`);
      setIsCreateMonthOpen(false);
      await onRefresh();
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Failed to create payroll month.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Copy previous month
  const handleCopyMonth = async () => {
    if (!selectedMonth || !sourceMonthId) return;
    setIsSubmitting(true);
    try {
      const copiedCount = await copyPreviousMonthRecords(selectedMonth.monthId, sourceMonthId, adminEmail);
      showToast(`Copied ${copiedCount} salary records from ${sourceMonthId}`);
      setIsCopyModalOpen(false);
      await onRefresh();
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Failed to copy month structure.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Save drawer / edit record via authoritative backend calculation
  const handleSaveRecord = async (
    recordId: string,
    updatedData: Partial<PayrollRecord> & {
      unlockForCorrection?: boolean;
      unlockReason?: string;
    }
  ) => {
    const saved = await savePayrollRecordAuthoritatively(
      recordId,
      {
        payrollMonth: updatedData.payrollMonth || viewingRecord?.payrollMonth || selectedMonth?.monthId,
        employeeId: updatedData.employeeId || viewingRecord?.employeeId,
        salaryFields: updatedData.salaryFields,
        customAllowances: updatedData.customAllowances,
        customDeductions: updatedData.customDeductions,
        overtimeRecords: updatedData.overtimeRecords,
        taxSnapshot: updatedData.taxSnapshot,
        telegramUsername: updatedData.telegramUsername,
        telegramChatId: updatedData.telegramChatId,
        confirmationStatus: updatedData.confirmationStatus,
        disputeRemark: updatedData.disputeRemark,
        unlockForCorrection: updatedData.unlockForCorrection,
        unlockReason: updatedData.unlockReason,
        baseRecord: viewingRecord || records.find((r) => r.payrollRecordId === recordId || r.id === recordId),
      },
      adminEmail
    );
    showToast('Record saved and recalculated.');
    await onRefresh();
    if (viewingRecord && (viewingRecord.payrollRecordId === recordId || viewingRecord.id === recordId)) {
      setViewingRecord(saved);
    }
  };

  // Unlock confirmed/locked record for authorized HR correction
  const handleUnlockRecord = async (recordId: string, reason: string) => {
    const baseRec =
      viewingRecord || records.find((r) => r.payrollRecordId === recordId || r.id === recordId);
    const unlocked = await unlockPayrollRecordAuthoritatively(
      recordId,
      reason,
      adminEmail,
      baseRec
    );
    showToast('Payroll record unlocked for correction.');
    await onRefresh();
    if (viewingRecord && (viewingRecord.payrollRecordId === recordId || viewingRecord.id === recordId)) {
      setViewingRecord(unlocked);
    }
    return unlocked;
  };

  // Send single employee Telegram message
  const handleSendSingleTelegram = async (
    recordId: string
  ): Promise<{ ok: boolean; status?: string; message: string }> => {
    if (!canSendTelegram) {
      return { ok: false, message: 'Forbidden: Your account does not have permission to send Telegram salary notifications.' };
    }
    if (!selectedMonth) {
      return { ok: false, message: 'No payroll month selected.' };
    }
    setSendingSingleId(recordId);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      const currentRec = records.find(r => r.payrollRecordId === recordId || r.id === recordId);
      const res = await fetch(getApiUrl('/api/telegram/send-salary'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
        },
        body: JSON.stringify({
          monthId: selectedMonth.monthId,
          recordIds: [recordId],
          adminEmail,
          recordsPayload: currentRec ? [currentRec] : records,
          employeesPayload: employees,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to dispatch Telegram message');
      }

      const itemRes = data.results?.[0];
      if (itemRes && (itemRes.status === 'sent' || itemRes.status === 'dry_run_success')) {
        const msg = `Sent salary statement to ${itemRes.employeeName} (Msg ID: ${itemRes.messageId || 'OK'})`;
        showToast(msg);
        await onRefresh();
        return { ok: true, status: itemRes.status, message: msg };
      }

      const failMsg = itemRes?.reason || 'Message dispatch failed';
      showToast(failMsg, 'error');
      await onRefresh();
      return { ok: false, status: itemRes?.status, message: failMsg };
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to send Telegram message';
      showToast(errMsg, 'error');
      return { ok: false, message: errMsg };
    } finally {
      setSendingSingleId(null);
    }
  };

  // Delete record
  const handleDeleteRecordConfirm = async () => {
    if (!deletingRecord || !selectedMonth) return;
    setIsSubmitting(true);
    try {
      await deletePayrollRecord(
        deletingRecord.payrollRecordId || deletingRecord.id || `${selectedMonth.monthId}_${deletingRecord.employeeId}`,
        selectedMonth.monthId,
        adminEmail
      );
      showToast(`Deleted salary record for ${deletingRecord.employeeName}`);
      setDeletingRecord(null);
      await onRefresh();
    } catch (err) {
      console.error(err);
      showToast(err instanceof Error ? err.message : 'Failed to delete record.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  // Add ad-hoc record(s) — supports selecting multiple available employees in one operation
  // while strictly blocking duplicates for the active payroll month.
  const handleAddAdhocRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddRecordError(null);
    if (!selectedMonth) return;

    const batchValidation = validateNewPayrollRecordBatch(
      selectedEmployeeIds,
      selectedMonth.monthId,
      records,
      language
    );
    if (!batchValidation.valid) {
      setAddRecordError(
        batchValidation.error ||
          (language === 'zh'
            ? '请至少选择一名尚未添加到本月工资表的员工。'
            : 'Please select at least one available employee from the directory.')
      );
      return;
    }

    const parsedNet = parseNetPayInput(addNetPayInput);
    if (!parsedNet.valid || parsedNet.value === null) {
      setAddRecordError(parsedNet.error || 'Please enter Net Pay (USD).');
      return;
    }

    const selectedEmps: Employee[] = [];
    for (const empId of batchValidation.uniqueEmployeeIds) {
      const emp = employees.find(
        (x) => normalizeEmployeeIdKey(x.employeeId) === normalizeEmployeeIdKey(empId)
      );
      if (!emp) {
        setAddRecordError(`Employee ID ${empId} does not exist in Employee Directory.`);
        return;
      }
      selectedEmps.push(emp);
    }

    setIsSubmitting(true);
    try {
      const nowIso = new Date().toISOString();
      const recordsToCreate: Omit<PayrollRecord, 'id'>[] = selectedEmps.map((emp) => {
        const recId = `${selectedMonth.monthId}_${emp.employeeId}`;
        const binding = getTelegramBindingStatus(emp.telegramChatId);
        const calculated = calculatePayrollBreakdown(
          {
            [PAYROLL_KEYS.BASIC_SALARY]: parsedNet.value!,
          },
          {
            employee: emp,
            forceCalculateTotals: true,
          }
        );

        const baseNewRecord: PayrollRecord = {
          payrollRecordId: recId,
          employeeId: emp.employeeId,
          payrollMonth: selectedMonth.monthId,
          employeeName: emp.employeeName,
          position: emp.position || emp.department || 'Staff',
          department: emp.department || emp.position || 'Staff',
          telegramUsername: emp.telegramUsername || '',
          telegramChatId: emp.telegramChatId || '',
          telegramBindingStatus: binding,
          netSalary: calculated.netSalary,
          salaryFields: {
            ...calculated.salaryFields,
            'Employee ID': emp.employeeId,
          },
          customAllowances: [],
          customDeductions: [],
          overtimeRecords: [],
          messageStatus: 'not_sent',
          telegramMessageId: undefined,
          messageSentAt: undefined,
          messageError: undefined,
          confirmationStatus: 'pending',
          createdDate: nowIso,
          updatedDate: nowIso,
        };

        return applyDefaultTaxAndSocialSecurityToRecord(baseNewRecord, payrollTaxSettings, {
          employee: emp,
          nowIso,
        });
      });

      await createPayrollRecordsAuthoritatively(
        selectedMonth.monthId,
        recordsToCreate,
        adminEmail
      );

      if (selectedEmps.length === 1) {
        showToast(
          language === 'zh'
            ? `已为 ${selectedEmps[0].employeeName} 添加薪资记录`
            : `Added salary record for ${selectedEmps[0].employeeName}`
        );
      } else {
        showToast(
          language === 'zh'
            ? `已成功添加 ${selectedEmps.length} 名员工的薪资记录`
            : `Added salary records for ${selectedEmps.length} employees`
        );
      }
      setSelectedEmployeeIds([]);
      setHoveredDisabledTooltip(null);
      setIsAddRecordOpen(false);
      await onRefresh();
    } catch (err) {
      console.error(err);
      setAddRecordError(err instanceof Error ? err.message : 'Failed to add record.');
      // Refresh records so any concurrent additions immediately reflect as disabled in the modal
      await onRefresh();
    } finally {
      setIsSubmitting(false);
    }
  };

  // 8 Required Metrics per Specification
  const totalEmployees = records.length;
  const readyToSendCount = records.filter(r => {
    const status = r.telegramBindingStatus || getTelegramBindingStatus(r.telegramChatId);
    const effectiveStatus = getEffectiveMessageStatus(r);
    return status === 'registered' && effectiveStatus !== 'sent' && effectiveStatus !== 'sending';
  }).length;

  const alreadySentCount = records.filter(r => getEffectiveMessageStatus(r) === 'sent').length;
  const missingAccountCount = records.filter(r => {
    const status = r.telegramBindingStatus || getTelegramBindingStatus(r.telegramChatId);
    return status === 'not_registered' || status === 'invalid_chat_id';
  }).length;

  const confirmedCount = records.filter(r => r.confirmationStatus === 'confirmed').length;
  const pendingCount = records.filter(r => r.confirmationStatus === 'pending').length;
  const disputedCount = records.filter(r => r.confirmationStatus === 'disputed').length;
  const failedCount = records.filter(r => getEffectiveMessageStatus(r) === 'failed').length;

  const getCalculatedNetSalary = (rec: PayrollRecord): number => {
    const calc = calculatePayrollBreakdown(rec.salaryFields || {}, {
      customAllowances: rec.customAllowances,
      customDeductions: rec.customDeductions,
      overtimeRecords: rec.overtimeRecords,
      forceCalculateTotals: true,
    });
    if (calc.hasBreakdownInputs && !calc.calculationBlocked) {
      return calc.netSalary;
    }
    return rec.netSalary || 0;
  };

  const totalPayout =
    Math.round(records.reduce((sum, r) => sum + getCalculatedNetSalary(r), 0) * 100) / 100;

  // Filter records
  const filteredRecords = records.filter((r) => {
    const binding = r.telegramBindingStatus || getTelegramBindingStatus(r.telegramChatId);
    const msgStatus = getEffectiveMessageStatus(r);
    const confStatus = r.confirmationStatus || 'pending';

    // Binding filter
    if (filterBinding !== 'all' && binding !== filterBinding) return false;
    // Message status filter
    if (filterMessage !== 'all' && msgStatus !== filterMessage) return false;
    // Confirmation status filter
    if (filterConfirmation !== 'all' && confStatus !== filterConfirmation) return false;

    // Search term
    const s = searchTerm.toLowerCase();
    return (
      r.employeeId.toLowerCase().includes(s) ||
      r.employeeName.toLowerCase().includes(s) ||
      (r.position && r.position.toLowerCase().includes(s)) ||
      (r.department && r.department.toLowerCase().includes(s)) ||
      (r.telegramUsername && r.telegramUsername.toLowerCase().includes(s)) ||
      (r.telegramChatId && r.telegramChatId.includes(s))
    );
  });

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      {toastMessage && (
        <div className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-xl flex items-center gap-3 animate-fade-in border ${
          toastMessage.type === 'error'
            ? 'bg-red-900 border-red-600 text-white'
            : 'bg-emerald-900 border-emerald-600 text-white'
        }`}>
          {toastMessage.type === 'error' ? (
            <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          )}
          <span className="text-sm font-medium">{toastMessage.text}</span>
        </div>
      )}

      {/* Top Header & Month Controls */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h2 className="text-xl font-bold text-slate-900 tracking-tight">
              {t.payrollTitle}
            </h2>
            {selectedMonth && (
              <span
                data-testid="payroll-month-badge"
                className="inline-flex items-center whitespace-nowrap shrink-0 bg-blue-100 text-blue-900 font-mono tabular-nums text-xs font-bold px-2.5 py-1 rounded-md"
              >
                {selectedMonth.monthId}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-xl">
            {t.payrollSubtitle}
          </p>
        </div>

        {/* Action Buttons Toolbar */}
        <div className="flex flex-wrap items-center gap-2 lg:justify-end">
          {/* Month Selector dropdown */}
          <div className="relative shrink-0">
            <select
              value={selectedMonth?.monthId || ''}
              onChange={(e) => {
                const found = payrollMonths.find((m) => m.monthId === e.target.value);
                if (found) onSelectMonth(found);
              }}
              className="appearance-none bg-slate-50 border border-slate-300 text-slate-900 text-xs font-semibold rounded-xl pl-3 pr-8 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer shadow-2xs whitespace-nowrap"
            >
              {payrollMonths.length === 0 ? (
                <option value="">No payroll cycles</option>
              ) : (
                payrollMonths.map((m) => (
                  <option key={m.monthId} value={m.monthId}>
                    {m.title} ({m.monthId})
                  </option>
                ))
              )}
            </select>
          </div>

          {/* New Month Button */}
          {canEditPayroll && (
            <button
              type="button"
              onClick={() => setIsCreateMonthOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 text-xs font-semibold transition whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4 text-slate-600 shrink-0" />
              <span>{t.createMonth}</span>
            </button>
          )}

          {/* Copy Month Button */}
          {canEditPayroll && selectedMonth && payrollMonths.length > 1 && (
            <button
              type="button"
              onClick={() => {
                const otherMonths = payrollMonths.filter((m) => m.monthId !== selectedMonth.monthId);
                if (otherMonths.length > 0) setSourceMonthId(otherMonths[0].monthId);
                setIsCopyModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 text-xs font-semibold transition whitespace-nowrap shrink-0"
            >
              <Copy className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>{t.copyPreviousMonth}</span>
            </button>
          )}

          {/* Import Payroll Button (.xlsx, .csv — Chinese & English Templates) */}
          {canEditPayroll && selectedMonth && (
            <button
              type="button"
              data-testid="upload-payroll-file-btn"
              onClick={() => setIsUploadExcelOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-4 h-4 shrink-0" />
              <span>{language === 'zh' ? '导入工资表' : 'Import Payroll'}</span>
            </button>
          )}

          {/* Download Template Button (Unified Bilingual Excel: English Template & 中文模板) */}
          {selectedMonth && (
            <button
              type="button"
              data-testid="download-template-btn"
              disabled={isDownloadingTemplate}
              onClick={handleDownloadTemplate}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-semibold shadow-2xs transition whitespace-nowrap shrink-0 disabled:opacity-60"
              title={
                language === 'zh'
                  ? '下载双语专业工资表模板（包含 English Template 与 中文模板）'
                  : 'Download bilingual Excel template (English Template & 中文模板)'
              }
            >
              <Download className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>{language === 'zh' ? '下载模板' : 'Download Template'}</span>
            </button>
          )}

          {/* Export Payroll Dropdown (Professional Bilingual Excel .xlsx & CSV) */}
          {records.length > 0 && selectedMonth && (
            <div ref={exportMenuRef} className="relative shrink-0">
              <button
                type="button"
                data-testid="export-file-dropdown-btn"
                aria-haspopup="menu"
                aria-expanded={isExportMenuOpen}
                disabled={isExportingExcel}
                onClick={() => setIsExportMenuOpen((prev) => !prev)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-900 text-white text-xs font-semibold shadow-sm transition whitespace-nowrap shrink-0 disabled:opacity-60"
                title={language === 'zh' ? '导出工资表' : 'Export Payroll'}
              >
                <Download className="w-4 h-4 shrink-0" />
                <span>{language === 'zh' ? '导出工资表' : 'Export Payroll'}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 text-slate-300 transition-transform shrink-0 ${
                    isExportMenuOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {isExportMenuOpen && (
                <div
                  role="menu"
                  data-testid="export-file-menu"
                  className="absolute left-0 sm:left-auto sm:right-0 mt-1.5 w-64 bg-white border border-slate-200 rounded-xl shadow-lg py-1.5 z-30"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-excel-option"
                    onClick={() => handleExportFormat('xlsx')}
                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-100 hover:text-slate-900 flex items-center gap-2 transition"
                  >
                    <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                    <div className="flex flex-col">
                      <span>
                        {language === 'zh'
                          ? '导出专业工资表 Excel (.xlsx)'
                          : 'Export Payroll Excel (.xlsx)'}
                      </span>
                      <span className="text-[10px] font-normal text-slate-500">
                        English Template + 中文模板
                      </span>
                    </div>
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-csv-option"
                    onClick={() => handleExportFormat('csv')}
                    className="w-full px-3.5 py-2 text-left text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 flex items-center gap-2 transition"
                  >
                    <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                    <span>CSV (.csv)</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* MANDATORY PROMINENT BUTTON: Send Salary to Telegram */}
          {selectedMonth && canSendTelegram && (
            <button
              type="button"
              onClick={() => setIsSendTelegramModalOpen(true)}
              disabled={records.length === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 active:bg-blue-900 text-white text-xs font-bold shadow-md transition hover:shadow-lg disabled:opacity-50 whitespace-nowrap shrink-0"
              title={readyToSendCount > 0 ? `Ready to send to ${readyToSendCount} eligible employees` : 'Review and send Telegram statements'}
            >
              <Send className="w-4 h-4 text-blue-200 shrink-0" />
              <span>{language === 'zh' ? '发送工资条至 Telegram' : 'Send Salary to Telegram'}</span>
              {readyToSendCount > 0 && (
                <span className="bg-blue-500/40 text-blue-100 text-[10px] px-1.5 py-0.5 rounded-full font-bold">
                  {readyToSendCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* SECTION A: 8 Required Metrics Dashboard */}
      {selectedMonth && (
        <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">
              {language === 'zh' ? '本月薪资与 Telegram 投递指标' : 'Monthly Payroll & Telegram Metrics'}
            </span>
            <span className="text-xs text-slate-500 font-mono">
              Total Payout: <strong className="text-blue-950 font-extrabold">${totalPayout.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-xs">
            {/* 1. Total Employees */}
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
              <span className="text-[11px] text-slate-500 block">Total Employees</span>
              <div className="text-lg font-extrabold text-slate-900 mt-0.5">{totalEmployees}</div>
            </div>

            {/* 2. Ready to Send */}
            <div className="bg-blue-50/70 p-3 rounded-xl border border-blue-200">
              <span className="text-[11px] text-blue-700 font-medium block">Ready to Send</span>
              <div className="text-lg font-extrabold text-blue-900 mt-0.5">{readyToSendCount}</div>
            </div>

            {/* 3. Already Sent */}
            <div className="bg-emerald-50/70 p-3 rounded-xl border border-emerald-200">
              <span className="text-[11px] text-emerald-700 font-medium block">Already Sent</span>
              <div className="text-lg font-extrabold text-emerald-900 mt-0.5">{alreadySentCount}</div>
            </div>

            {/* 4. Missing Telegram Account */}
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
              <span className="text-[11px] text-slate-500 block">Missing Telegram</span>
              <div className="text-lg font-extrabold text-slate-700 mt-0.5">{missingAccountCount}</div>
            </div>

            {/* 5. Confirmed */}
            <div className="bg-emerald-50/40 p-3 rounded-xl border border-emerald-200">
              <span className="text-[11px] text-emerald-700 block">Confirmed</span>
              <div className="text-lg font-extrabold text-emerald-700 mt-0.5">{confirmedCount}</div>
            </div>

            {/* 6. Pending */}
            <div className="bg-amber-50/50 p-3 rounded-xl border border-amber-200">
              <span className="text-[11px] text-amber-700 block">Pending</span>
              <div className="text-lg font-extrabold text-amber-700 mt-0.5">{pendingCount}</div>
            </div>

            {/* 7. Disputed */}
            <div className={`p-3 rounded-xl border ${disputedCount > 0 ? 'bg-rose-50 border-rose-300' : 'bg-slate-50 border-slate-200'}`}>
              <span className={`text-[11px] block font-medium ${disputedCount > 0 ? 'text-rose-800' : 'text-slate-500'}`}>Disputed</span>
              <div className={`text-lg font-extrabold mt-0.5 ${disputedCount > 0 ? 'text-rose-700' : 'text-slate-700'}`}>{disputedCount}</div>
            </div>

            {/* 8. Failed */}
            <div className={`p-3 rounded-xl border ${failedCount > 0 ? 'bg-red-50 border-red-300' : 'bg-slate-50 border-slate-200'}`}>
              <span className={`text-[11px] block font-medium ${failedCount > 0 ? 'text-red-800' : 'text-slate-500'}`}>Failed</span>
              <div className={`text-lg font-extrabold mt-0.5 ${failedCount > 0 ? 'text-red-700' : 'text-slate-700'}`}>{failedCount}</div>
            </div>
          </div>
        </div>
      )}

      {/* Search, Filters and Table */}
      {selectedMonth && (
        <div className="space-y-4">
          <div className="flex flex-col lg:flex-row items-center justify-between gap-3 bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs">
            {/* Search Input */}
            <div className="relative flex-1 w-full lg:w-auto">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search by Employee ID, Name, Position, Telegram..."
                className="w-full pl-9 pr-4 py-1.5 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50"
              />
            </div>

            {/* Filters Row */}
            <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
              {/* Telegram Binding Filter */}
              <select
                value={filterBinding}
                onChange={(e) => setFilterBinding(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 font-medium outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="all">Telegram: All</option>
                <option value="registered">Registered Only</option>
                <option value="not_registered">Not Registered</option>
                <option value="invalid_chat_id">Invalid Chat ID</option>
              </select>

              {/* Message Status Filter */}
              <select
                value={filterMessage}
                onChange={(e) => setFilterMessage(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 font-medium outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="all">Message: All</option>
                <option value="not_sent">Not Sent</option>
                <option value="sent">Sent</option>
                <option value="failed">Failed</option>
              </select>

              {/* Confirmation Status Filter */}
              <select
                value={filterConfirmation}
                onChange={(e) => setFilterConfirmation(e.target.value)}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 font-medium outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="all">Confirmation: All</option>
                <option value="pending">Pending</option>
                <option value="confirmed">Confirmed</option>
                <option value="disputed">Disputed</option>
                <option value="locked">Locked</option>
              </select>

              {canEditPayroll && (
                <button
                  onClick={() => {
                    setSelectedEmployeeIds([]);
                    setHoveredDisabledTooltip(null);
                    setEmployeeSearchQuery('');
                    setAddNetPayInput('');
                    setAddRecordError(null);
                    setIsAddRecordOpen(true);
                  }}
                  data-testid="open-add-salary-record-btn"
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200 text-xs font-semibold transition"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t.addSalaryRecord}</span>
                </button>
              )}
            </div>
          </div>

          {/* Salary Records Table (Section A Mandated Columns) */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Employee ID</th>
                    <th className="py-3 px-4">Name</th>
                    <th className="py-3 px-4">Position</th>
                    <th className="py-3 px-4">Telegram Username</th>
                    <th className="py-3 px-4">Telegram Chat ID & Binding</th>
                    <th className="py-3 px-4 text-right">Net Salary</th>
                    <th className="py-3 px-4 text-center">Message Status</th>
                    <th className="py-3 px-4 text-center">Confirmation</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRecords.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        <FileSpreadsheet className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                        <p>{t.noPayrollRecords}</p>
                      </td>
                    </tr>
                  ) : (
                    filteredRecords.map((rec) => {
                      const binding = rec.telegramBindingStatus || getTelegramBindingStatus(rec.telegramChatId);
                      const isSendingThis = sendingSingleId === rec.payrollRecordId;
                      const effectiveMsgStatus = getEffectiveMessageStatus(rec, isSendingThis);

                      return (
                        <tr
                          key={rec.id || rec.payrollRecordId}
                          onClick={() => {
                            setStartDrawerInEdit(false);
                            setViewingRecord(rec);
                          }}
                          className="hover:bg-blue-50/40 transition cursor-pointer group"
                        >
                          {/* 1. Employee ID */}
                          <td className="py-3.5 px-4 font-mono font-bold text-blue-900">
                            {rec.employeeId}
                          </td>

                          {/* 2. Name */}
                          <td className="py-3.5 px-4 font-semibold text-slate-900 group-hover:text-blue-700 transition">
                            {rec.employeeName}
                          </td>

                          {/* 3. Position */}
                          <td className="py-3.5 px-4 text-slate-600">
                            {rec.position || rec.department || '-'}
                          </td>

                          {/* 4. Telegram Username */}
                          <td className="py-3.5 px-4 font-mono text-slate-700">
                            {rec.telegramUsername ? (
                              <span className="text-blue-700 font-medium">{rec.telegramUsername}</span>
                            ) : (
                              <span className="text-slate-400 italic">None</span>
                            )}
                          </td>

                          {/* 5. Telegram Chat ID & Binding Status */}
                          <td className="py-3.5 px-4">
                            <div className="flex flex-col gap-0.5">
                              {rec.telegramChatId ? (
                                <span className="font-mono text-slate-800 font-bold">{rec.telegramChatId}</span>
                              ) : (
                                <span className="text-slate-400 italic text-[11px]">Unregistered</span>
                              )}

                              {binding === 'registered' ? (
                                <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 font-semibold">
                                  <CheckCircle2 className="w-3 h-3 text-emerald-500" /> Registered
                                </span>
                              ) : binding === 'invalid_chat_id' ? (
                                <span className="inline-flex items-center gap-1 text-[10px] text-red-700 font-semibold">
                                  <AlertTriangle className="w-3 h-3 text-red-500" /> Invalid Chat ID
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] text-slate-400">
                                  <Clock className="w-3 h-3" /> Not Registered
                                </span>
                              )}
                            </div>
                          </td>

                          {/* 6. Net Salary (USD) */}
                          <td className="py-3.5 px-4 font-mono font-bold text-blue-950 text-right text-sm">
                            ${getCalculatedNetSalary(rec).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>

                          {/* 7. Message Status */}
                          <td className="py-3.5 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-semibold border ${
                              effectiveMsgStatus === 'sent'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : effectiveMsgStatus === 'failed'
                                ? 'bg-red-50 text-red-800 border-red-200'
                                : effectiveMsgStatus === 'sending'
                                ? 'bg-blue-50 text-blue-800 border-blue-200 animate-pulse'
                                : 'bg-slate-100 text-slate-600 border-slate-200'
                            }`}>
                              {effectiveMsgStatus === 'sent' && <Check className="w-3 h-3 text-emerald-600" />}
                              {effectiveMsgStatus === 'failed' && <AlertTriangle className="w-3 h-3 text-red-600" />}
                              {(effectiveMsgStatus === 'not_sent' ? 'NOT SENT' : effectiveMsgStatus).toUpperCase()}
                            </span>
                            {rec.messageError && effectiveMsgStatus !== 'sent' && (
                              <span className="text-[10px] text-red-600 block mt-0.5 truncate max-w-[120px] mx-auto" title={rec.messageError}>
                                {rec.messageError}
                              </span>
                            )}
                          </td>

                          {/* 8. Confirmation Status */}
                          <td className="py-3.5 px-4 text-center">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                                rec.confirmationStatus === 'confirmed'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : rec.confirmationStatus === 'disputed'
                                  ? 'bg-rose-50 text-rose-800 border border-rose-200 font-bold'
                                  : rec.confirmationStatus === 'locked'
                                  ? 'bg-slate-800 text-white'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                              }`}
                            >
                              {rec.confirmationStatus === 'confirmed' && <CheckCircle2 className="w-3 h-3" />}
                              {rec.confirmationStatus === 'disputed' && <AlertTriangle className="w-3 h-3" />}
                              {rec.confirmationStatus}
                            </span>
                            {rec.disputeRemark && (
                              <span className="text-[10px] text-rose-700 block mt-0.5 truncate max-w-[120px] mx-auto" title={rec.disputeRemark}>
                                "{rec.disputeRemark}"
                              </span>
                            )}
                          </td>

                          {/* 9. Actions */}
                          <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="flex items-center justify-end gap-1">
                              {/* View Details */}
                              <button
                                onClick={() => {
                                  setStartDrawerInEdit(false);
                                  setViewingRecord(rec);
                                }}
                                className="p-1.5 text-blue-700 hover:bg-blue-100 rounded-md transition font-semibold flex items-center gap-1 text-[11px]"
                                title={t.viewSalaryDetails}
                              >
                                <Eye className="w-3.5 h-3.5" />
                                <span className="hidden sm:inline">Details</span>
                              </button>

                              {/* Single Telegram Send / Resend */}
                              {canSendTelegram && (
                                <button
                                  onClick={() => handleSendSingleTelegram(rec.payrollRecordId)}
                                  disabled={isSendingThis || binding !== 'registered'}
                                  className={`p-1.5 rounded-md transition ${
                                    binding === 'registered'
                                      ? 'text-blue-700 hover:bg-blue-50'
                                      : 'text-slate-300 cursor-not-allowed'
                                  }`}
                                  title={binding === 'registered' ? 'Send Telegram message to this employee' : 'Cannot send: Chat ID not registered'}
                                >
                                  <Send className={`w-3.5 h-3.5 ${isSendingThis ? 'animate-spin' : ''}`} />
                                </button>
                              )}

                              {/* Edit Record (opens Full Salary Breakdown in edit mode) */}
                              {canEditPayroll && (
                                <button
                                  onClick={() => {
                                    setStartDrawerInEdit(true);
                                    setViewingRecord(rec);
                                  }}
                                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md transition"
                                  title={t.editSalaryRecord}
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {/* Delete Record */}
                              {canEditPayroll && (
                                <button
                                  onClick={() => setDeletingRecord(rec)}
                                  className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition"
                                  title={t.deleteSalaryRecord}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Salary Details Drawer (Redesigned 4-Section Payroll Detail View) */}
      {viewingRecord && (
        <SalaryDetailDrawer
          key={`${viewingRecord.payrollRecordId}-${startDrawerInEdit ? 'edit' : 'view'}`}
          record={viewingRecord}
          employee={employees.find(
            (e) => e.employeeId.toUpperCase() === viewingRecord.employeeId.toUpperCase()
          )}
          payrollTaxSettings={payrollTaxSettings}
          language={language}
          adminEmail={adminEmail}
          canSendTelegram={canSendTelegram}
          canEditPayroll={canEditPayroll}
          canViewBankInfo={canViewBankInfo}
          initialEditMode={startDrawerInEdit}
          onClose={() => {
            setViewingRecord(null);
            setStartDrawerInEdit(false);
          }}
          onSave={handleSaveRecord}
          onUnlock={handleUnlockRecord}
          onSendSingle={handleSendSingleTelegram}
        />
      )}

      {/* Send Telegram Batch Confirmation Modal (Sections B, E, F) */}
      {isSendTelegramModalOpen && selectedMonth && (
        <SendTelegramConfirmModal
          month={selectedMonth}
          records={records}
          language={language}
          adminEmail={adminEmail}
          onClose={() => setIsSendTelegramModalOpen(false)}
          onCompleted={async () => {
            await onRefresh();
          }}
        />
      )}

      {/* Excel Upload Modal */}
      {isUploadExcelOpen && (
        <ExcelUploadModal
          currentMonth={selectedMonth}
          employees={employees}
          existingRecords={records}
          payrollTaxSettings={payrollTaxSettings}
          language={language}
          onClose={() => setIsUploadExcelOpen(false)}
          onImportComplete={onRefresh}
        />
      )}

      {/* Create Month Modal */}
      {isCreateMonthOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-base">{t.createMonth}</h3>
              <button onClick={() => setIsCreateMonthOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateMonth} className="space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Year</label>
                  <input
                    type="number"
                    value={newMonthYear}
                    onChange={(e) => setNewMonthYear(parseInt(e.target.value) || 2026)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold text-slate-700 block mb-1">Month (1-12)</label>
                  <input
                    type="number"
                    min="1"
                    max="12"
                    value={newMonthNum}
                    onChange={(e) => {
                      const m = parseInt(e.target.value) || 1;
                      setNewMonthNum(m);
                      const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
                      setNewMonthTitle(`${monthNames[m - 1]} ${newMonthYear}`);
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Cycle Title</label>
                <input
                  type="text"
                  value={newMonthTitle}
                  onChange={(e) => setNewMonthTitle(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setIsCreateMonthOpen(false)}
                  className="px-4 py-2 text-xs text-slate-600 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting}
                  className="px-4 py-2 text-xs text-white bg-blue-700 hover:bg-blue-800 rounded-lg font-semibold shadow-sm"
                >
                  {isSubmitting ? 'Creating...' : 'Create Month'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Copy Month Modal */}
      {isCopyModalOpen && selectedMonth && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 text-base">{t.copyPreviousMonth}</h3>
              <button onClick={() => setIsCopyModalOpen(false)} className="text-slate-400 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3 text-xs">
              <p className="text-slate-600">
                Copy salary structures from another month into <b>{selectedMonth.title}</b>.
              </p>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Source Month</label>
                <select
                  value={sourceMonthId}
                  onChange={(e) => setSourceMonthId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                >
                  {payrollMonths
                    .filter((m) => m.monthId !== selectedMonth.monthId)
                    .map((m) => (
                      <option key={m.monthId} value={m.monthId}>
                        {m.title} ({m.monthId})
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setIsCopyModalOpen(false)}
                className="px-4 py-2 text-xs text-slate-600 font-semibold"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleCopyMonth}
                disabled={isSubmitting}
                className="px-4 py-2 text-xs text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg font-semibold shadow-sm"
              >
                {isSubmitting ? 'Copying...' : 'Copy Records'}
              </button>
            </div>
          </div>
        </div>
      )}



      {/* Delete Record Confirmation Modal */}
      {deletingRecord && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4">
            <h3 className="font-bold text-slate-900 text-base">{t.deleteSalaryRecord}</h3>
            <p className="text-xs text-slate-600">
              Are you sure you want to delete the salary record for <b>{deletingRecord.employeeName}</b> ({deletingRecord.employeeId})?
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => setDeletingRecord(null)}
                className="px-4 py-2 text-xs text-slate-600 font-semibold"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleDeleteRecordConfirm}
                disabled={isSubmitting}
                className="px-4 py-2 text-xs text-white bg-red-600 hover:bg-red-700 rounded-lg font-semibold shadow-sm"
              >
                {isSubmitting ? 'Deleting...' : t.delete}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Ad-hoc Record Modal */}
      {isAddRecordOpen && (() => {
        const filteredAddEmployees = filterEmployeesByQuery(employees, employeeSearchQuery);
        const addedEmployeeIdsForMonth = getAddedEmployeeIdsForMonth(records, selectedMonth?.monthId);
        const selectedEmployees = selectedEmployeeIds
          .filter((id) => !isEmployeeAddedInMonth(id, addedEmployeeIdsForMonth))
          .map((id) =>
            employees.find((e) => normalizeEmployeeIdKey(e.employeeId) === normalizeEmployeeIdKey(id))
          )
          .filter((emp): emp is Employee => Boolean(emp));
        const tooltipText = getAlreadyAddedTooltipText(language);

        const tooltipStyle: React.CSSProperties | null = hoveredDisabledTooltip
          ? (() => {
              const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1280;
              const fitsRight = hoveredDisabledTooltip.right + 250 <= viewportW;
              if (fitsRight) {
                return {
                  left: hoveredDisabledTooltip.right + 10,
                  top: hoveredDisabledTooltip.top + hoveredDisabledTooltip.height / 2,
                  transform: 'translateY(-50%)',
                };
              }
              return {
                right: Math.max(12, viewportW - hoveredDisabledTooltip.right),
                top: Math.max(8, hoveredDisabledTooltip.top - 34),
              };
            })()
          : null;

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
            <div className="bg-white rounded-2xl shadow-xl max-w-md w-full p-6 space-y-4 max-h-[90vh] flex flex-col">
              <div className="flex items-center justify-between shrink-0">
                <h3 className="font-bold text-slate-900 text-base">{t.addSalaryRecord}</h3>
                <button
                  type="button"
                  onClick={() => {
                    setHoveredDisabledTooltip(null);
                    setIsAddRecordOpen(false);
                  }}
                  className="text-slate-400 hover:text-slate-600"
                  aria-label="Close"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <form onSubmit={handleAddAdhocRecord} noValidate className="space-y-3 text-xs overflow-y-auto flex-1">
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold text-slate-700 block">
                      {language === 'zh' ? '选择员工' : 'Select Employee'}
                    </label>
                    {selectedEmployees.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSelectedEmployeeIds([])}
                        data-testid="clear-selected-employees-btn"
                        className="text-[11px] font-semibold text-blue-600 hover:text-blue-800"
                      >
                        {language === 'zh'
                          ? `清除全部 (${selectedEmployees.length})`
                          : `Clear all (${selectedEmployees.length})`}
                      </button>
                    )}
                  </div>

                  {/* Searchable Employee Input */}
                  <div className="relative">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={employeeSearchQuery}
                      onChange={(e) => {
                        setEmployeeSearchQuery(e.target.value);
                        setHoveredDisabledTooltip(null);
                        if (addRecordError) setAddRecordError(null);
                      }}
                      placeholder={
                        language === 'zh'
                          ? '按姓名、员工编号或职位搜索...'
                          : 'Search employee by Name, ID or Position...'
                      }
                      data-testid="add-record-employee-search"
                      className="w-full pl-9 pr-8 py-2 border border-slate-300 rounded-lg text-xs outline-none focus:ring-2 focus:ring-blue-500"
                    />
                    {employeeSearchQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setEmployeeSearchQuery('');
                          setHoveredDisabledTooltip(null);
                        }}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                        aria-label="Clear search"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Selected Employees Summary List */}
                  {selectedEmployees.length > 0 && (
                    <div
                      data-testid="selected-employees-container"
                      className="flex flex-wrap gap-1.5 p-2 rounded-lg bg-blue-50/80 border border-blue-200 max-h-24 overflow-y-auto"
                    >
                      {selectedEmployees.map((emp) => (
                        <div
                          key={emp.employeeId}
                          data-testid={`selected-employee-chip-${emp.employeeId}`}
                          className="inline-flex items-center gap-1.5 max-w-full px-2 py-1 rounded-md bg-white border border-blue-200 text-blue-950 text-[11px] font-semibold shadow-2xs"
                        >
                          <span className="truncate">{formatEmployeeSearchOption(emp)}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedEmployeeIds((prev) =>
                                removeSelectedEmployeeId(prev, emp.employeeId)
                              )
                            }
                            aria-label={`Remove ${emp.employeeId}`}
                            className="text-blue-500 hover:text-blue-800 shrink-0"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Scrollable Filtered Employee Results */}
                  <div
                    data-testid="employee-search-results"
                    onScroll={() => setHoveredDisabledTooltip(null)}
                    className="border border-slate-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100 bg-slate-50/40"
                  >
                    {filteredAddEmployees.length === 0 ? (
                      <div
                        data-testid="employee-search-empty"
                        className="py-4 px-3 text-center text-slate-500 text-xs"
                      >
                        {language === 'zh' ? '未找到员工' : 'No employee found'}
                      </div>
                    ) : (
                      filteredAddEmployees.map((emp) => {
                        const isAlreadyAdded = isEmployeeAddedInMonth(
                          emp.employeeId,
                          addedEmployeeIdsForMonth
                        );
                        const isSelected =
                          !isAlreadyAdded &&
                          selectedEmployeeIds.some(
                            (id) =>
                              normalizeEmployeeIdKey(id) ===
                              normalizeEmployeeIdKey(emp.employeeId)
                          );

                        if (isAlreadyAdded) {
                          return (
                            <div
                              key={emp.employeeId}
                              data-testid={`employee-option-wrapper-${emp.employeeId}`}
                              className="cursor-not-allowed"
                              onMouseEnter={(e) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setHoveredDisabledTooltip({
                                  employeeId: emp.employeeId,
                                  top: rect.top,
                                  left: rect.left,
                                  right: rect.right,
                                  height: rect.height,
                                });
                              }}
                              onMouseLeave={() => {
                                setHoveredDisabledTooltip((curr) =>
                                  curr?.employeeId === emp.employeeId ? null : curr
                                );
                              }}
                            >
                              <button
                                type="button"
                                disabled
                                aria-disabled="true"
                                data-testid={`employee-option-${emp.employeeId}`}
                                data-already-added="true"
                                className="w-full text-left px-3 py-2 flex items-center justify-between gap-2 bg-slate-100/90 text-slate-400 cursor-not-allowed select-none"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <span className="w-3.5 h-3.5 rounded border border-slate-300 bg-slate-200/80 shrink-0" />
                                  <span className="truncate text-slate-400">
                                    {formatEmployeeSearchOption(emp)}
                                  </span>
                                </span>
                              </button>
                            </div>
                          );
                        }

                        return (
                          <button
                            key={emp.employeeId}
                            type="button"
                            data-testid={`employee-option-${emp.employeeId}`}
                            data-already-added="false"
                            aria-pressed={isSelected}
                            onMouseEnter={() => {
                              if (hoveredDisabledTooltip) setHoveredDisabledTooltip(null);
                            }}
                            onClick={() => {
                              setSelectedEmployeeIds((prev) =>
                                toggleSelectedEmployeeId(
                                  prev,
                                  emp.employeeId,
                                  addedEmployeeIdsForMonth
                                )
                              );
                              if (addRecordError) setAddRecordError(null);
                            }}
                            className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition cursor-pointer ${
                              isSelected
                                ? 'bg-blue-600 text-white font-semibold'
                                : 'hover:bg-blue-50 text-slate-800'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <span
                                className={`w-3.5 h-3.5 rounded border flex items-center justify-center shrink-0 ${
                                  isSelected
                                    ? 'border-white bg-white/20 text-white'
                                    : 'border-slate-300 bg-white'
                                }`}
                              >
                                {isSelected && <Check className="w-2.5 h-2.5" />}
                              </span>
                              <span className="truncate">{formatEmployeeSearchOption(emp)}</span>
                            </span>
                            {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>

                <div>
                  <label className="font-semibold text-slate-700 block mb-1">Net Pay (USD)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={addNetPayInput}
                    onChange={(e) => {
                      setAddNetPayInput(e.target.value);
                      if (addRecordError) setAddRecordError(null);
                    }}
                    placeholder="Enter Net Pay (USD)"
                    data-testid="add-record-net-pay-input"
                    className={`w-full px-3 py-2 border rounded-lg text-xs font-mono outline-none focus:ring-2 focus:ring-blue-500 ${
                      addRecordError ? 'border-red-400 bg-red-50/40' : 'border-slate-300'
                    }`}
                  />
                </div>
                {addRecordError && (
                  <div
                    data-testid="add-record-error-alert"
                    className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-[11px] text-red-700 flex items-center gap-1.5"
                  >
                    <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                    <span>{addRecordError}</span>
                  </div>
                )}
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setHoveredDisabledTooltip(null);
                      setIsAddRecordOpen(false);
                    }}
                    className="px-4 py-2 text-xs text-slate-600 font-semibold"
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || selectedEmployees.length === 0}
                    data-testid="add-record-submit-btn"
                    className="px-4 py-2 text-xs text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-lg font-semibold shadow-sm"
                  >
                    {isSubmitting
                      ? language === 'zh'
                        ? '保存中...'
                        : 'Saving...'
                      : selectedEmployees.length > 1
                      ? `${t.save} (${selectedEmployees.length})`
                      : t.save}
                  </button>
                </div>
              </form>
            </div>

            {/* Hover-only tooltip for disabled employees — rendered outside scroll container so it never clips or covers employee names */}
            {hoveredDisabledTooltip && tooltipStyle && (
              <div
                role="tooltip"
                data-testid="disabled-employee-tooltip"
                style={tooltipStyle}
                className="fixed z-[60] pointer-events-none px-2.5 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-medium shadow-lg whitespace-nowrap"
              >
                {tooltipText}
              </div>
            )}
          </div>
        );
      })()}

    </div>
  );
};
