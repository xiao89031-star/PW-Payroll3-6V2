import React, { useState, useRef, useEffect } from 'react';
import {
  Employee,
  Language,
} from '../types';
import { translations } from '../i18n/translations';
import {
  addEmployee,
  updateEmployee,
  deleteEmployee,
  checkDuplicateEmployeeId,
  checkDuplicateTelegramChatId,
} from '../services/db';
import { useAuth } from '../context/AuthContext';
import {
  extractUserFriendlyFirestoreError,
  isValidIsoCalendarDate,
  OptionalEmployeeStringField,
} from '../utils/employeePayload';
import {
  exportEmployeesToCSV,
  exportEmployeesToExcel,
  parseEmployeeImportRows,
  parseEmployeeSpreadsheetBuffer,
} from '../utils/employeeTransfer';
import {
  Users,
  UserPlus,
  Search,
  Filter,
  Edit2,
  Trash2,
  FileSpreadsheet,
  FileText,
  AlertCircle,
  CheckCircle2,
  X,
  CreditCard,
  Send,
  Upload,
  Download,
  Power,
} from 'lucide-react';

interface EmployeeManagementProps {
  employees: Employee[];
  language: Language;
  onRefresh: () => Promise<void>;
}

export const EmployeeManagement: React.FC<EmployeeManagementProps> = ({
  employees,
  language,
  onRefresh,
}) => {
  const { user, isViewer, isSuperAdmin, hasPermission } = useAuth();
  const canEditEmployees = !isViewer && (isSuperAdmin || hasPermission('employees'));
  const t = translations[language];
  const adminEmail = user?.email || 'hr_admin';

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [deletingEmployee, setDeletingEmployee] = useState<Employee | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [errorToast, setErrorToast] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [togglingStatusId, setTogglingStatusId] = useState<string | null>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isExportMenuOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isExportMenuOpen]);

  // Form states
  const [employeeId, setEmployeeId] = useState('');
  const [employeeName, setEmployeeName] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [department, setDepartment] = useState('');
  const [position, setPosition] = useState('');
  const [telegramUsername, setTelegramUsername] = useState('');
  const [telegramChatId, setTelegramChatId] = useState('');
  const [abaAccount, setAbaAccount] = useState('');
  const [abaAccountName, setAbaAccountName] = useState('');
  const [employmentStartDate, setEmploymentStartDate] = useState('');
  const [employeeGroup, setEmployeeGroup] = useState('');
  const [status, setStatus] = useState<'active' | 'inactive'>('active');

  const showNotification = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => setSuccessToast(null), 4000);
  };

  const showErrorToast = (msg: string) => {
    setErrorToast(msg);
    setTimeout(() => setErrorToast(null), 5000);
  };

  const openAddModal = () => {
    setEditingEmployee(null);
    setEmployeeId('');
    setEmployeeName('');
    setIdNumber('');
    setDepartment('Staff');
    setPosition('Staff');
    setTelegramUsername('');
    setTelegramChatId('');
    setAbaAccount('');
    setAbaAccountName('');
    setEmploymentStartDate('');
    setEmployeeGroup('');
    setStatus('active');
    setFormError(null);
    setIsModalOpen(true);
  };

  const openEditModal = (emp: Employee) => {
    setEditingEmployee(emp);
    setEmployeeId(emp.employeeId);
    setEmployeeName(emp.employeeName);
    setIdNumber(emp.idNumber || '');
    const pos = emp.position || emp.department || '';
    setDepartment(pos);
    setPosition(pos);
    setTelegramUsername(emp.telegramUsername || '');
    setTelegramChatId(emp.telegramChatId || '');
    setAbaAccount(emp.abaAccount || '');
    setAbaAccountName(emp.abaAccountName || '');
    setEmploymentStartDate(emp.employmentStartDate || '');
    setEmployeeGroup(emp.employeeGroup || '');
    setStatus(emp.status);
    setFormError(null);
    setIsModalOpen(true);
  };

  const handleSaveEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const cleanEmpId = employeeId.trim().toUpperCase();
    const cleanName = employeeName.trim();
    const cleanChatId = telegramChatId.trim();
    const cleanStartDate = employmentStartDate.trim();
    const cleanGroup = employeeGroup.trim();

    if (!cleanEmpId) {
      setFormError('Employee ID is required.');
      return;
    }
    if (!cleanName) {
      setFormError('Employee Name is required.');
      return;
    }
    if (cleanStartDate && !isValidIsoCalendarDate(cleanStartDate)) {
      setFormError('Invalid Employment Start Date. Please enter a valid calendar date (YYYY-MM-DD).');
      return;
    }

    setIsSubmitting(true);
    try {
      // 1. Check duplicate Employee ID
      const isDupId = await checkDuplicateEmployeeId(cleanEmpId, editingEmployee?.id);
      if (isDupId) {
        setFormError(`Duplicate Error: Employee ID '${cleanEmpId}' is already registered to another employee.`);
        setIsSubmitting(false);
        return;
      }

      // 2. Check duplicate Telegram Chat ID
      if (cleanChatId) {
        const isDupChat = await checkDuplicateTelegramChatId(cleanChatId, editingEmployee?.id);
        if (isDupChat) {
          setFormError(`Duplicate Error: Telegram Chat ID '${cleanChatId}' is already assigned to another employee.`);
          setIsSubmitting(false);
          return;
        }
      }

      if (editingEmployee && editingEmployee.id) {
        const clearFields: OptionalEmployeeStringField[] = [];
        if (!cleanStartDate && editingEmployee.employmentStartDate) clearFields.push('employmentStartDate');
        if (!cleanGroup && editingEmployee.employeeGroup) clearFields.push('employeeGroup');

        const updatePayload: Partial<Employee> = {
          employeeId: cleanEmpId,
          employeeName: cleanName,
          idNumber: idNumber.trim(),
          department: department.trim(),
          position: position.trim(),
          telegramUsername: telegramUsername.trim(),
          telegramChatId: cleanChatId,
          abaAccount: abaAccount.trim(),
          abaAccountName: abaAccountName.trim().toUpperCase(),
          status,
        };

        if (cleanStartDate) updatePayload.employmentStartDate = cleanStartDate;
        if (cleanGroup) updatePayload.employeeGroup = cleanGroup;

        await updateEmployee(editingEmployee.id, updatePayload, adminEmail, { clearFields });

        showNotification(`Updated employee ${cleanName} (${cleanEmpId})`);
      } else {
        // Add new employee with strictly clean, undefined-free payload
        const createPayload: Omit<Employee, 'id'> = {
          employeeId: cleanEmpId,
          employeeName: cleanName,
          idNumber: idNumber.trim(),
          department: department.trim(),
          position: position.trim(),
          telegramUsername: telegramUsername.trim(),
          telegramChatId: cleanChatId,
          abaAccount: abaAccount.trim(),
          abaAccountName: abaAccountName.trim().toUpperCase(),
          status,
          createdDate: new Date().toISOString(),
          updatedDate: new Date().toISOString(),
          ...(cleanStartDate ? { employmentStartDate: cleanStartDate } : {}),
          ...(cleanGroup ? { employeeGroup: cleanGroup } : {}),
        };

        await addEmployee(createPayload, adminEmail);

        showNotification(`Added new employee ${cleanName} (${cleanEmpId})`);
      }

      setIsModalOpen(false);
      await onRefresh();
    } catch (err) {
      console.error(err);
      setFormError(extractUserFriendlyFirestoreError(err, 'Failed to save employee.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingEmployee || !deletingEmployee.id) return;
    setIsSubmitting(true);
    try {
      await deleteEmployee(deletingEmployee.id, deletingEmployee.employeeName, adminEmail);
      showNotification(`Deleted employee ${deletingEmployee.employeeName}`);
      setDeletingEmployee(null);
      await onRefresh();
    } catch (err) {
      console.error(err);
      showErrorToast(extractUserFriendlyFirestoreError(err, 'Failed to delete employee.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleToggleStatus = async (emp: Employee) => {
    if (!emp.id || togglingStatusId === emp.id) return;
    const nextStatus: 'active' | 'inactive' = emp.status === 'active' ? 'inactive' : 'active';
    setTogglingStatusId(emp.id);
    try {
      await updateEmployee(emp.id, { status: nextStatus }, adminEmail);
      await onRefresh();
      showNotification(
        language === 'zh'
          ? `已将 ${emp.employeeName} (${emp.employeeId}) 状态切换为${nextStatus === 'active' ? '在职 (Active)' : '离职 (Inactive)'}。`
          : `Updated ${emp.employeeName} (${emp.employeeId}) status to ${nextStatus === 'active' ? 'Active' : 'Inactive'}.`
      );
    } catch (err) {
      console.error(err);
      showErrorToast(
        extractUserFriendlyFirestoreError(
          err,
          language === 'zh' ? '切换员工状态失败，请重试。' : 'Failed to update employee status.'
        )
      );
    } finally {
      setTogglingStatusId(null);
    }
  };

  const handleExportExcel = () => {
    try {
      const fileName = exportEmployeesToExcel(employees);
      setIsExportMenuOpen(false);
      showNotification(
        employees.length > 0
          ? language === 'zh'
            ? `已导出 ${employees.length} 名员工名单：${fileName}`
            : `Exported ${employees.length} employees to ${fileName}`
          : language === 'zh'
            ? `已下载空白员工导入模板：${fileName}`
            : `Downloaded blank employee template: ${fileName}`
      );
    } catch (err) {
      console.error(err);
      showErrorToast(
        language === 'zh' ? '导出 Excel 员工名单失败。' : 'Failed to export employee list to Excel.'
      );
    }
  };

  const handleExportCSV = () => {
    try {
      const fileName = exportEmployeesToCSV(employees);
      setIsExportMenuOpen(false);
      showNotification(
        employees.length > 0
          ? language === 'zh'
            ? `已导出 ${employees.length} 名员工 CSV：${fileName}`
            : `Exported ${employees.length} employees to ${fileName}`
          : language === 'zh'
            ? `已下载空白 CSV 员工模板：${fileName}`
            : `Downloaded blank CSV template: ${fileName}`
      );
    } catch (err) {
      console.error(err);
      showErrorToast(
        language === 'zh' ? '导出 CSV 员工名单失败。' : 'Failed to export employee list to CSV.'
      );
    }
  };

  const handleImportStaffFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsImporting(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setIsImporting(false);
      showErrorToast(
        language === 'zh' ? '无法读取所选文件，请重试。' : 'Could not read the selected file. Please try again.'
      );
    };
    reader.onload = async (event) => {
      try {
        const buffer = event.target?.result as ArrayBuffer;
        const rawRows = parseEmployeeSpreadsheetBuffer(buffer, file.name);
        const existingIds = employees.map((emp) => emp.employeeId);
        const parsed = parseEmployeeImportRows(rawRows, existingIds);

        let importedCount = 0;
        let duplicateCount = parsed.skippedDuplicates.length;

        for (const empPayload of parsed.validEmployees) {
          const isDup = await checkDuplicateEmployeeId(empPayload.employeeId);
          if (isDup) {
            duplicateCount++;
            continue;
          }
          await addEmployee(empPayload, adminEmail);
          importedCount++;
        }

        if (importedCount > 0) {
          const details: string[] = [];
          if (duplicateCount > 0) {
            details.push(language === 'zh' ? `跳过 ${duplicateCount} 条重复工号` : `${duplicateCount} duplicate skipped`);
          }
          if (parsed.invalidRowCount > 0) {
            details.push(language === 'zh' ? `忽略 ${parsed.invalidRowCount} 条无效行` : `${parsed.invalidRowCount} invalid skipped`);
          }
          const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
          showNotification(
            language === 'zh'
              ? `成功导入 ${importedCount} 名员工${suffix}`
              : `Imported ${importedCount} ${importedCount === 1 ? 'employee' : 'employees'} from file${suffix}.`
          );
          await onRefresh();
        } else if (duplicateCount > 0) {
          showNotification(
            language === 'zh'
              ? `未新增员工：文件中的 ${duplicateCount} 条工号已存在。`
              : `No new employees added (${duplicateCount} Employee IDs already exist).`
          );
        } else {
          showErrorToast(
            language === 'zh'
              ? '未识别到有效员工记录，请确认包含 Employee ID / Employee Name（或 工号 / 姓名）列。'
              : 'No valid employee rows found. Ensure your file has Employee ID and Employee Name columns.'
          );
        }
      } catch (err) {
        console.error(err);
        showErrorToast(
          extractUserFriendlyFirestoreError(
            err,
            language === 'zh'
              ? '解析员工 CSV / Excel 文件失败，请检查文件格式。'
              : 'Failed to parse CSV / Excel employee file.'
          )
        );
      } finally {
        setIsImporting(false);
      }
    };
    reader.readAsArrayBuffer(file);
    e.target.value = '';
  };

  // Filter employees
  const filtered = employees.filter((emp) => {
    const matchSearch =
      emp.employeeId.toLowerCase().includes(searchTerm.toLowerCase()) ||
      emp.employeeName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      (emp.position && emp.position.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (emp.department && emp.department.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (emp.telegramUsername && emp.telegramUsername.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (emp.telegramChatId && emp.telegramChatId.includes(searchTerm));

    const matchStatus =
      statusFilter === 'all' ||
      (statusFilter === 'active' && emp.status === 'active') ||
      (statusFilter === 'inactive' && emp.status === 'inactive');

    return matchSearch && matchStatus;
  });

  const activeCount = employees.filter((e) => e.status === 'active').length;
  const inactiveCount = employees.length - activeCount;

  return (
    <div className="space-y-6">
      {/* Toast Notifications */}
      {successToast && (
        <div
          data-testid="employee-success-toast"
          className="fixed bottom-6 right-6 z-50 bg-emerald-900 border border-emerald-600 text-white px-4 py-3 rounded-xl shadow-xl flex items-center gap-3 animate-fade-in"
        >
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span className="text-sm font-medium">{successToast}</span>
        </div>
      )}
      {errorToast && (
        <div
          data-testid="employee-error-toast"
          className="fixed bottom-6 right-6 z-50 bg-red-900 border border-red-600 text-white px-4 py-3 rounded-xl shadow-xl flex items-center gap-3 animate-fade-in"
        >
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span className="text-sm font-medium">{errorToast}</span>
        </div>
      )}

      {/* Header bar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-sm">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <h2 className="text-xl font-bold text-slate-900 tracking-tight">
              {t.employeesTitle}
            </h2>
            <span className="bg-slate-100 text-slate-700 text-xs font-semibold px-2.5 py-1 rounded-full border border-slate-200 shrink-0">
              {employees.length} Staff
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {t.employeesSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
          {canEditEmployees && (
            /* Import CSV / Excel Button */
            <label
              data-testid="import-employees-btn"
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold whitespace-nowrap shadow-2xs cursor-pointer transition ${
                isImporting ? 'opacity-60 pointer-events-none' : ''
              }`}
            >
              <Upload className="w-4 h-4 text-slate-500 shrink-0" />
              <span>{isImporting ? t.loading : t.importEmployeesExcel}</span>
              <input
                data-testid="import-employees-input"
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={handleImportStaffFile}
                disabled={isImporting}
                className="hidden"
              />
            </label>
          )}

          {/* Export Employee List Button (Excel & CSV) */}
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              data-testid="export-employees-btn"
              onClick={() => setIsExportMenuOpen((prev) => !prev)}
              aria-expanded={isExportMenuOpen}
              aria-haspopup="menu"
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold whitespace-nowrap shadow-2xs transition"
            >
              <Download className="w-4 h-4 text-slate-500 shrink-0" />
              <span>{t.exportEmployeeList}</span>
            </button>

            {isExportMenuOpen && (
              <div
                role="menu"
                data-testid="export-employees-menu"
                className="absolute right-0 mt-2 w-56 bg-white rounded-xl border border-slate-200 shadow-lg py-1.5 z-30"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-testid="export-employees-xlsx-option"
                  onClick={handleExportExcel}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition"
                >
                  <FileSpreadsheet className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>{t.exportEmployeesExcel}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="export-employees-csv-option"
                  onClick={handleExportCSV}
                  className="w-full px-3.5 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-2.5 transition"
                >
                  <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                  <span>{t.exportEmployeesCSV}</span>
                </button>
              </div>
            )}
          </div>

          {canEditEmployees && (
            /* Add Employee Button */
            <button
              type="button"
              data-testid="add-employee-btn"
              onClick={openAddModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold whitespace-nowrap shadow-sm transition"
            >
              <UserPlus className="w-4 h-4 shrink-0" />
              <span>{t.addEmployee}</span>
            </button>
          )}
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-center gap-4">
        {/* Search Input */}
        <div className="relative flex-1 w-full">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={t.searchEmployees}
            className="w-full pl-10 pr-4 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-transparent bg-slate-50 text-slate-800"
          />
        </div>

        {/* Status Filter */}
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Filter className="w-4 h-4 text-slate-400" />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
            className="text-xs py-2 px-3 rounded-lg border border-slate-200 bg-slate-50 text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="all">{t.filterAll} ({employees.length})</option>
            <option value="active">{t.filterActive} ({activeCount})</option>
            <option value="inactive">{t.filterInactive} ({inactiveCount})</option>
          </select>
        </div>
      </div>

      {/* Employees Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                <th className="py-3 px-4">{t.employeeId}</th>
                <th className="py-3 px-4">{t.employeeName}</th>
                <th className="py-3 px-4">{t.position}</th>
                <th className="py-3 px-4">{t.employmentStartDate}</th>
                <th className="py-3 px-4">{t.telegramChatId}</th>
                <th className="py-3 px-4">{t.abaAccount}</th>
                <th className="py-3 px-4">{t.status}</th>
                <th className="py-3 px-4 text-right">{t.actions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-400">
                    <Users className="w-10 h-10 mx-auto mb-2 text-slate-300" />
                    <p>{t.noEmployees}</p>
                    {employees.length === 0 && canEditEmployees && (
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          onClick={handleExportExcel}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-semibold shadow-2xs transition"
                        >
                          <Download className="w-4 h-4 text-slate-500" />
                          <span>{t.exportEmployeeList}</span>
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ) : (
                filtered.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50/60 transition group">
                    {/* Employee ID */}
                    <td className="py-3.5 px-4 font-mono font-bold text-blue-900">
                      {emp.employeeId}
                      {emp.isDemo && (
                        <span className="ml-1.5 text-[10px] bg-amber-100 text-amber-800 font-semibold px-1.5 py-0.5 rounded border border-amber-200">
                          {t.demoBadge}
                        </span>
                      )}
                    </td>

                    {/* Employee Name (supports Khmer / Chinese) */}
                    <td className="py-3.5 px-4 font-semibold text-slate-800">
                      <div className="text-sm">{emp.employeeName}</div>
                      {emp.idNumber && (
                        <div className="text-[11px] text-slate-500 font-mono font-normal">
                          ID: {emp.idNumber}
                        </div>
                      )}
                      {emp.telegramUsername && (
                        <div className="text-[11px] text-slate-400 font-normal">
                          {emp.telegramUsername}
                        </div>
                      )}
                    </td>

                    {/* Position */}
                    <td className="py-3.5 px-4 text-slate-700 font-medium">
                      {emp.position || emp.department || '-'}
                    </td>

                    {/* Employment Start Date */}
                    <td className="py-3.5 px-4">
                      {emp.employmentStartDate ? (
                        <span
                          data-testid={`employee-start-date-${emp.employeeId}`}
                          className="font-mono text-[11px] font-semibold text-slate-800"
                        >
                          {emp.employmentStartDate}
                        </span>
                      ) : (
                        <span className="text-slate-400 italic text-[11px]">—</span>
                      )}
                    </td>

                    {/* Telegram Chat ID (Manually entered by HR) */}
                    <td className="py-3.5 px-4">
                      {emp.telegramChatId ? (
                        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-50 border border-blue-200 text-blue-900 font-mono text-[11px]">
                          <Send className="w-3 h-3 text-blue-500" />
                          <span>{emp.telegramChatId}</span>
                        </div>
                      ) : (
                        <span className="text-slate-400 italic text-[11px]">Not entered</span>
                      )}
                    </td>

                    {/* ABA Account */}
                    <td className="py-3.5 px-4">
                      {emp.abaAccount ? (
                        <div>
                          <div className="font-mono text-slate-800 font-medium flex items-center gap-1 text-[11px]">
                            <CreditCard className="w-3.5 h-3.5 text-slate-400" />
                            {emp.abaAccount}
                          </div>
                          {emp.abaAccountName && (
                            <div className="text-[10px] text-slate-400 uppercase">
                              {emp.abaAccountName}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-400 italic text-[11px]">-</span>
                      )}
                    </td>

                    {/* Status */}
                    <td className="py-3.5 px-4">
                      <span
                        data-testid={`employee-status-${emp.employeeId}`}
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          emp.status === 'active'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-slate-100 text-slate-600 border border-slate-200'
                        }`}
                      >
                        {emp.status === 'active' ? t.statusActive : t.statusInactive}
                      </span>
                    </td>

                    {/* Actions */}
                    <td className="py-3.5 px-4 text-right">
                      <div className="flex items-center justify-end gap-1">
                        {canEditEmployees && (
                          <>
                            <button
                              type="button"
                              data-testid={`toggle-status-btn-${emp.employeeId}`}
                              onClick={() => handleToggleStatus(emp)}
                              disabled={togglingStatusId === emp.id}
                              aria-label={
                                emp.status === 'active'
                                  ? `Set ${emp.employeeName} to Inactive`
                                  : `Set ${emp.employeeName} to Active`
                              }
                              title={
                                language === 'zh'
                                  ? emp.status === 'active'
                                    ? '点击切换为离职 (Inactive)'
                                    : '点击切换为在职 (Active)'
                                  : emp.status === 'active'
                                    ? 'Switch to Inactive'
                                    : 'Switch to Active'
                              }
                              className={`p-1.5 rounded-md transition disabled:opacity-40 ${
                                emp.status === 'active'
                                  ? 'text-slate-600 hover:text-amber-600 hover:bg-amber-50'
                                  : 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50'
                              }`}
                            >
                              <Power className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              data-testid={`edit-employee-btn-${emp.employeeId}`}
                              onClick={() => openEditModal(emp)}
                              className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-md transition"
                              title={t.editEmployee}
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              data-testid={`delete-employee-btn-${emp.employeeId}`}
                              onClick={() => setDeletingEmployee(emp)}
                              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition"
                              title={t.deleteEmployee}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Employee Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div
            data-testid="employee-modal"
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden"
          >
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <h3 className="font-bold text-base">
                {editingEmployee ? t.editEmployee : t.addEmployee}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="text-slate-400 hover:text-white transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEmployee} className="p-6 space-y-4 overflow-y-auto flex-1">
              {formError && (
                <div
                  data-testid="employee-form-error"
                  className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-xl text-xs flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4">
                {/* Employee ID */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.employeeId} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={employeeId}
                    onChange={(e) => setEmployeeId(e.target.value)}
                    placeholder="e.g. EMP001"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono uppercase"
                  />
                </div>

                {/* Status */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.status}
                  </label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as 'active' | 'inactive')}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="active">{t.statusActive}</option>
                    <option value="inactive">{t.statusInactive}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Employee Name (supports Khmer, Chinese, English) */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.employeeName} <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={employeeName}
                    onChange={(e) => setEmployeeName(e.target.value)}
                    placeholder="e.g. Sokha Meng (សុខា) / Li Wei (李伟)"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* ID / Passport Number (Col C: 证件号) */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.idNumber}
                  </label>
                  <input
                    type="text"
                    value={idNumber}
                    onChange={(e) => setIdNumber(e.target.value)}
                    placeholder="e.g. 23424 / KHM-001928"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                  />
                </div>
              </div>

              {/* Position */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {t.position} <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={position}
                  onChange={(e) => {
                    setPosition(e.target.value);
                    setDepartment(e.target.value);
                  }}
                  placeholder="e.g. Senior Software Engineer / Operations Specialist"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                {/* Telegram Username */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.telegramUsername}
                  </label>
                  <input
                    type="text"
                    value={telegramUsername}
                    onChange={(e) => setTelegramUsername(e.target.value)}
                    placeholder="@username"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Telegram Chat ID (manual entry) */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.telegramChatId} <span className="text-slate-400 font-normal">(HR Manual)</span>
                  </label>
                  <input
                    type="text"
                    value={telegramChatId}
                    onChange={(e) => setTelegramChatId(e.target.value)}
                    placeholder="e.g. 542109876"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                {/* ABA Account */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.abaAccount}
                  </label>
                  <input
                    type="text"
                    value={abaAccount}
                    onChange={(e) => setAbaAccount(e.target.value)}
                    placeholder="e.g. 001 234 567"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono"
                  />
                </div>

                {/* ABA Account Name */}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.abaAccountName}
                  </label>
                  <input
                    type="text"
                    value={abaAccountName}
                    onChange={(e) => setAbaAccountName(e.target.value)}
                    placeholder="e.g. SOKHA MENG"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 uppercase"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {t.employmentStartDate}
                  </label>
                  <input
                    type="date"
                    data-testid="employee-start-date-input"
                    value={employmentStartDate}
                    onChange={(e) => setEmploymentStartDate(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 font-mono"
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Employee&apos;s official hire / joining date.
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Employee Group (Optional)
                  </label>
                  <input
                    type="text"
                    value={employeeGroup}
                    onChange={(e) => setEmployeeGroup(e.target.value)}
                    placeholder="e.g. Operations, Head Office"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  data-testid="save-employee-btn"
                  disabled={isSubmitting}
                  className="px-5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg shadow transition disabled:opacity-50"
                >
                  {isSubmitting ? t.saving : t.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Employee Confirmation Dialog */}
      {deletingEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 text-center">
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto mb-4">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900">
              {t.deleteEmployee}
            </h3>
            <p className="text-xs text-slate-600 mt-2 leading-relaxed">
              {t.deleteEmployeeConfirm}
            </p>
            <div className="mt-3 p-3 bg-slate-50 rounded-lg border border-slate-200 text-xs text-slate-800 font-semibold">
              {deletingEmployee.employeeName} ({deletingEmployee.employeeId})
            </div>

            <div className="mt-6 flex justify-center gap-3">
              <button
                onClick={() => setDeletingEmployee(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition"
              >
                {t.cancel}
              </button>
              <button
                onClick={handleDeleteConfirm}
                disabled={isSubmitting}
                className="px-5 py-2 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-lg shadow transition disabled:opacity-50"
              >
                {t.deleteEmployee}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
