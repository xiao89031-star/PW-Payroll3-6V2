import React, { useState } from 'react';
import * as XLSX from 'xlsx';
import {
  Employee,
  Language,
  ParsedSalaryRow,
  PayrollMonth,
  PayrollRecord,
  PayrollTaxSettings,
} from '../types';
import { translations } from '../i18n/translations';
import {
  detectHeaderRow,
  detectPayrollFileFormat,
  parseCSVToRows,
  validateAndParsePayrollSheet,
  getTelegramBindingStatus,
} from '../utils/excelParser';
import {
  BilingualImportPreviewResult,
  buildPayrollRecordFromParsedRow,
  extractBestPayrollSheetFromWorkbook,
  parseAndValidateBilingualPayrollSheet,
} from '../utils/bilingualPayrollTemplate';
import { downloadProfessionalPayrollTemplate } from '../utils/professionalPayrollExcel';
import { formatAttendanceDays } from '../utils/payrollCalculator';
import { batchSavePayrollRecords } from '../services/db';
import { useAuth } from '../context/AuthContext';
import {
  UploadCloud,
  FileSpreadsheet,
  AlertTriangle,
  CheckCircle2,
  X,
  Download,
  ShieldAlert,
  Lock,
  Globe,
} from 'lucide-react';

interface ExcelUploadModalProps {
  currentMonth: PayrollMonth | null;
  employees: Employee[];
  existingRecords?: PayrollRecord[];
  payrollTaxSettings?: PayrollTaxSettings;
  language: Language;
  onClose: () => void;
  onImportComplete: () => Promise<void>;
}

const fmtUsd = (val: number) =>
  `$${(Number.isFinite(val) ? val : 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

export const ExcelUploadModal: React.FC<ExcelUploadModalProps> = ({
  currentMonth,
  employees,
  existingRecords = [],
  payrollTaxSettings,
  language,
  onClose,
  onImportComplete,
}) => {
  const { user } = useAuth();
  const t = translations[language];
  const adminEmail = user?.email || 'hr_admin';

  const [rawSheetRows, setRawSheetRows] = useState<unknown[][] | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [detectedFormat, setDetectedFormat] = useState<'xlsx' | 'xls' | 'csv' | null>(null);
  const [bilingualPreview, setBilingualPreview] = useState<BilingualImportPreviewResult | null>(
    null
  );
  const [headerRowIndex, setHeaderRowIndex] = useState<number>(0);
  const [parsedRows, setParsedRows] = useState<ParsedSalaryRow[]>([]);
  const [fileErrors, setFileErrors] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [errorNotice, setErrorNotice] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const processUploadedRows = (rows: unknown[][]) => {
    setRawSheetRows(rows);

    const bilingualResult = parseAndValidateBilingualPayrollSheet(rows, {
      selectedMonthId: currentMonth?.monthId || '',
      employees,
      existingRecords,
      payrollTaxSettings,
    });

    if (bilingualResult.isBilingualTemplate) {
      setBilingualPreview(bilingualResult);
      setHeaderRowIndex(bilingualResult.headerRowIndex);
      setParsedRows(bilingualResult.rows);
      setFileErrors(bilingualResult.fileErrors);
      return;
    }

    // Legacy B–AE format fallback
    setBilingualPreview(null);
    const detectedIndex = detectHeaderRow(rows);
    setHeaderRowIndex(detectedIndex);
    const validation = validateAndParsePayrollSheet(rows, detectedIndex, employees);
    setParsedRows(validation.rows);
    setFileErrors(validation.fileErrors);
  };

  const processSelectedFile = (file: File) => {
    setErrorNotice(null);
    setFileErrors([]);
    setParsedRows([]);
    setBilingualPreview(null);
    setRawSheetRows(null);
    setFileName(file.name);

    const format = detectPayrollFileFormat(file.name, file.type);
    if (format === 'unsupported') {
      setDetectedFormat(null);
      setErrorNotice(
        language === 'zh'
          ? `不支持的文件格式 (${file.name})。请上传 .xlsx、.xls 或 .csv 薪资文件。`
          : `Unsupported file format (${file.name}). Please upload a valid .xlsx, .xls, or .csv file.`
      );
      return;
    }

    setDetectedFormat(format);

    const reader = new FileReader();
    reader.onerror = () => {
      setErrorNotice(
        language === 'zh'
          ? '读取文件失败，请确认文件未损坏且具有读取权限。'
          : 'Failed to read the selected file. Please check that the file is not corrupted.'
      );
    };

    if (format === 'csv') {
      reader.onload = (event) => {
        try {
          const text = String(event.target?.result ?? '');
          const rows = parseCSVToRows(text);
          if (rows.length === 0) {
            setErrorNotice(
              language === 'zh'
                ? 'CSV 文件内容为空，未包含可导入的数据。'
                : 'The CSV file is empty and contains no payroll data.'
            );
            return;
          }
          processUploadedRows(rows);
        } catch (err) {
          console.error(err);
          setErrorNotice(
            language === 'zh'
              ? '解析 CSV 文件失败，请检查文件编码 (UTF-8) 与逗号分隔格式。'
              : 'Error parsing CSV file. Please ensure it is a valid UTF-8 comma-separated (.csv) file.'
          );
        }
      };
      reader.readAsText(file, 'UTF-8');
      return;
    }

    reader.onload = (event) => {
      try {
        const data = new Uint8Array(event.target?.result as ArrayBuffer);
        const workbook = XLSX.read(data, { type: 'array' });
        const bestSheet = extractBestPayrollSheetFromWorkbook(workbook);
        if (!bestSheet.sheetName) {
          setErrorNotice(
            language === 'zh'
              ? 'Excel 工作簿中未找到有效工作表。'
              : 'No worksheet found inside the uploaded Excel file.'
          );
          return;
        }
        const rows = bestSheet.rows;
        if (!rows || rows.length === 0) {
          setErrorNotice(
            language === 'zh'
              ? 'Excel 工作表为空，未包含可导入的数据。'
              : 'The uploaded Excel sheet is empty and contains no payroll data.'
          );
          return;
        }
        processUploadedRows(rows);
      } catch (err) {
        console.error(err);
        setErrorNotice(
          language === 'zh'
            ? '读取 Excel 文件失败，请确认文件为有效的 .xlsx 或 .xls 格式。'
            : 'Error reading Excel file. Please ensure it is a valid .xlsx or .xls file.'
        );
      }
    };
    reader.readAsArrayBuffer(file);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    processSelectedFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      processSelectedFile(file);
    }
  };

  const handleHeaderRowChange = (newRowIndex: number) => {
    if (!rawSheetRows) return;
    setHeaderRowIndex(newRowIndex);
    const validation = validateAndParsePayrollSheet(rawSheetRows, newRowIndex, employees);
    setParsedRows(validation.rows);
    setFileErrors(validation.fileErrors);
  };

  const handleDownloadApprovedTemplate = async () => {
    try {
      await downloadProfessionalPayrollTemplate({
        monthId: currentMonth?.monthId || null,
        monthTitle: currentMonth?.title || null,
        exchangeRateKhr: payrollTaxSettings?.exchangeRateKhr ?? null,
      });
    } catch (err) {
      console.error(err);
      setErrorNotice(
        err instanceof Error ? err.message : 'Failed to generate Excel template download.'
      );
    }
  };

  const isBilingual = Boolean(bilingualPreview?.isBilingualTemplate);
  const detectedLang = bilingualPreview?.detectedLanguage || null;

  const validCount = parsedRows.filter((r) => r.isValid).length;
  const invalidRows = parsedRows.filter((r) => !r.isValid);
  const invalidCount = invalidRows.length;
  const duplicateCount =
    bilingualPreview?.duplicateCount ??
    parsedRows.filter((r) => r.isDuplicate).length;
  const matchedCount =
    bilingualPreview?.matchedEmployeesCount ??
    parsedRows.filter((r) => Boolean(r.matchedEmployee)).length;
  const lockedProtectedCount =
    bilingualPreview?.lockedProtectedCount ??
    parsedRows.filter((r) => r.isLockedProtected).length;
  const telegramConflictCount =
    bilingualPreview?.telegramConflictCount ??
    parsedRows.filter((r) => Boolean(r.telegramConflictWarning)).length;

  const totalIncomeUSD =
    bilingualPreview?.totalIncome ??
    parsedRows.reduce((acc, r) => acc + (r.totalIncome ?? r.netSalary ?? 0), 0);
  const totalDeductionsUSD =
    bilingualPreview?.totalDeductions ??
    parsedRows.reduce((acc, r) => acc + (r.totalDeductions ?? 0), 0);
  const totalNetUSD =
    bilingualPreview?.estimatedNetSalary ??
    parsedRows.reduce((acc, r) => acc + (r.netSalary || 0), 0);

  const hasValidationBlock = fileErrors.length > 0 || invalidCount > 0 || parsedRows.length === 0;
  const rowsWithWarnings = parsedRows.filter((r) => Boolean(r.telegramConflictWarning));
  const lockedProtectedRows = parsedRows.filter((r) => r.isLockedProtected);
  const writableCount = parsedRows.filter((r) => r.isValid && !r.isLockedProtected).length;

  const handleConfirmImport = async () => {
    if (!currentMonth) return;
    if (hasValidationBlock) {
      setErrorNotice(
        language === 'zh'
          ? '导入已阻止：请先修复所有校验错误后再重新上传，现有薪资记录未被覆盖。'
          : 'Import blocked: Resolve all validation errors before saving. Existing payroll records were not overwritten.'
      );
      return;
    }

    setIsSaving(true);
    setErrorNotice(null);

    try {
      const nowIso = new Date().toISOString();
      const recordsToSave: Omit<PayrollRecord, 'id'>[] = parsedRows.map((row) =>
        buildPayrollRecordFromParsedRow(row, currentMonth.monthId, payrollTaxSettings, nowIso)
      );

      await batchSavePayrollRecords(currentMonth.monthId, recordsToSave, adminEmail);
      await onImportComplete();
      onClose();
    } catch (err) {
      console.error(err);
      setErrorNotice(
        err instanceof Error ? err.message : 'Failed to save salary records to database.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/75 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-6xl w-full max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-600 rounded-lg text-white">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-base">
                {language === 'zh' ? '导入月度工资表 (中/英文模板)' : 'Import Payroll (Chinese / English Template)'}
              </h3>
              <p className="text-xs text-slate-400">
                {currentMonth?.title} ({currentMonth?.monthId}) •{' '}
                {language === 'zh'
                  ? '支持中/英文双语专业模板与标准模板 (.xlsx / .csv) 自动识别、校验与导入预览'
                  : 'Auto-detects Chinese & English approved payroll templates (.xlsx / .csv) with validation & preview'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-md transition"
            aria-label={t.close}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto flex-1 space-y-5">
          {errorNotice && (
            <div
              data-testid="upload-error-notice"
              className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-xs flex items-center gap-2 font-medium"
            >
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{errorNotice}</span>
            </div>
          )}

          {!rawSheetRows ? (
            <div className="space-y-6">
              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`border-2 border-dashed rounded-2xl p-10 text-center transition group ${
                  isDragging
                    ? 'border-blue-600 bg-blue-50/50'
                    : 'border-slate-300 hover:border-blue-500 bg-slate-50/50 hover:bg-blue-50/20'
                }`}
              >
                <input
                  type="file"
                  id="excelFileInput"
                  data-testid="payroll-file-input"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <label
                  htmlFor="excelFileInput"
                  className="cursor-pointer flex flex-col items-center justify-center space-y-3"
                >
                  <div className="w-16 h-16 rounded-2xl bg-blue-100/70 text-blue-700 flex items-center justify-center group-hover:scale-105 transition">
                    <UploadCloud className="w-8 h-8" />
                  </div>
                  <div className="space-y-1">
                    <p className="text-sm font-bold text-slate-800">{t.dragDropExcel}</p>
                    <p className="text-xs text-slate-500">
                      {language === 'zh'
                        ? '支持中文/英文标准工资表模板 (.xlsx / .csv)，系统将自动识别语言并校验字段'
                        : 'Accepts approved Chinese & English payroll templates (.xlsx / .csv) with automatic language detection'}
                    </p>
                  </div>
                  <span className="mt-2 inline-flex items-center px-4 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold rounded-xl shadow-sm transition">
                    {t.chooseExcelFile}
                  </span>
                </label>
              </div>

              {/* Approved Bilingual Templates Download Section */}
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="p-2 bg-emerald-100 rounded-lg text-emerald-700 shrink-0">
                    <FileSpreadsheet className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-xs font-bold text-slate-900">
                      {language === 'zh'
                        ? '官方双语工资表模板 (34 列标准格式 A–AH)'
                        : 'Approved Bilingual Payroll Templates (34 Columns A–AH)'}
                    </h4>
                    <p className="text-[11px] text-slate-500 leading-relaxed mt-0.5 max-w-xl">
                      {language === 'zh'
                        ? '双语专业模板包含 English Template 与 中文模板 两个工作表，字段完全一一对应，内置公式与文本格式 Telegram ID，任意填写英文或中文工作表导入后均可产生一致的薪资结果。'
                        : 'The bilingual Excel workbook includes both English Template and 中文模板 worksheets with identical columns, formulas, and text-safe Telegram ID formatting. Filling either sheet produces identical CMS payroll results.'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    data-testid="modal-download-template-btn"
                    onClick={handleDownloadApprovedTemplate}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 text-xs font-semibold shadow-2xs transition whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-600" />
                    <span>
                      {language === 'zh'
                        ? '下载双语专业模板 (.xlsx)'
                        : 'Download Bilingual Template (.xlsx)'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* File Info & Detected Language Bar */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <FileSpreadsheet className="w-5 h-5 text-emerald-600 shrink-0" />
                  <span className="text-xs font-semibold text-slate-800">{fileName}</span>
                  {detectedFormat && (
                    <span
                      data-testid="detected-format-badge"
                      className="text-[10px] font-mono font-bold uppercase px-1.5 py-0.5 rounded bg-slate-200 text-slate-700"
                    >
                      {detectedFormat}
                    </span>
                  )}
                  {isBilingual && detectedLang && (
                    <span
                      data-testid="detected-template-language-badge"
                      className={`inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-md border ${
                        detectedLang === 'cn'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-blue-50 text-blue-800 border-blue-200'
                      }`}
                    >
                      <Globe className="w-3 h-3" />
                      {detectedLang === 'cn'
                        ? language === 'zh'
                          ? '已识别：中文模板 (CN)'
                          : 'Detected: Chinese Template (CN)'
                        : language === 'zh'
                        ? '已识别：英文模板 (EN)'
                        : 'Detected: English Template (EN)'}
                    </span>
                  )}
                  {!isBilingual && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-200 text-slate-600">
                      Legacy Format (Cols B–AE)
                    </span>
                  )}
                </div>

                {/* Adjust Header Row (Legacy B–AE only) */}
                {!isBilingual && (
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-slate-600 font-medium">{t.headerRowHint}</label>
                    <select
                      value={headerRowIndex}
                      onChange={(e) => handleHeaderRowChange(Number(e.target.value))}
                      className="text-xs py-1 px-2.5 rounded-md border border-slate-300 bg-white font-semibold text-blue-900 focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      {rawSheetRows.slice(0, 15).map((row, idx) => (
                        <option key={idx} value={idx}>
                          Row {idx + 1}: {row.filter(Boolean).slice(0, 3).join(' | ') || '(Empty)'}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Switch File */}
                <label className="text-xs text-blue-600 hover:underline cursor-pointer font-semibold">
                  {language === 'zh' ? '更换文件' : 'Change File'}
                  <input
                    type="file"
                    data-testid="payroll-file-change-input"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleFileChange}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Validation Error Summary (blocks saving when any error exists) */}
              {(fileErrors.length > 0 || invalidCount > 0) && (
                <div
                  data-testid="upload-validation-errors"
                  className="bg-red-50 border border-red-300 rounded-xl p-4 space-y-2 text-xs text-red-900"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div className="space-y-1 flex-1">
                      <p className="font-bold text-red-900">
                        {language === 'zh'
                          ? '校验失败：请先修正以下错误后重新上传（现有薪资记录不会被覆盖）'
                          : 'Validation Failed — Import Blocked (Existing payroll records will NOT be overwritten)'}
                      </p>
                      <ul className="list-disc pl-4 space-y-1 text-red-800 max-h-36 overflow-y-auto">
                        {fileErrors.map((err, idx) => (
                          <li key={`file-err-${idx}`}>{err}</li>
                        ))}
                        {invalidRows.map((row, idx) => (
                          <li key={`row-err-${idx}`}>
                            <span className="font-semibold">
                              Row {row.rowNumber} — {row.employeeName || 'Unknown'}
                              {row.employeeId ? ` (${row.employeeId})` : ''}:
                            </span>{' '}
                            {row.validationErrors.join('; ')}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {/* Telegram ID Conflict Warnings (Non-blocking warning; existing bindings never overwritten) */}
              {rowsWithWarnings.length > 0 && (
                <div
                  data-testid="telegram-conflict-warnings"
                  className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 space-y-1.5 text-xs text-amber-900"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-1 flex-1">
                      <p className="font-bold">
                        {language === 'zh'
                          ? `检测到 ${rowsWithWarnings.length} 条 Telegram ID 冲突/提示（系统不会自动覆盖员工目录中的现有绑定）`
                          : `${rowsWithWarnings.length} Telegram ID Notice(s) — Existing Employee Directory bindings will NOT be overwritten`}
                      </p>
                      <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-amber-800">
                        {rowsWithWarnings.map((row, idx) => (
                          <li key={`tg-warn-${idx}`}>
                            <span className="font-semibold">
                              Row {row.rowNumber} ({row.employeeId}):
                            </span>{' '}
                            {row.telegramConflictWarning}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              )}

              {/* Locked / Confirmed Payroll Protection Notice */}
              {lockedProtectedRows.length > 0 && (
                <div
                  data-testid="locked-records-protection-notice"
                  className="bg-indigo-50 border border-indigo-200 rounded-xl p-3.5 flex items-start gap-2.5 text-xs text-indigo-950"
                >
                  <Lock className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold">
                      {language === 'zh'
                        ? `${lockedProtectedRows.length} 条已确认/已锁定工资记录受保护，导入时将自动跳过且不被覆盖`
                        : `${lockedProtectedRows.length} Confirmed/Locked Record(s) Protected — Will NOT be overwritten during import`}
                    </p>
                    <p className="text-[11px] text-indigo-800">
                      {lockedProtectedRows
                        .map((r) => `${r.employeeId} (${r.existingConfirmationStatus})`)
                        .join(', ')}
                    </p>
                  </div>
                </div>
              )}

              {/* Import Preview Summary Metrics */}
              <div
                data-testid="import-preview-summary"
                className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5"
              >
                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[11px] text-slate-500">
                    {language === 'zh' ? '总行数 / 匹配员工' : 'Excel Rows / Matched'}
                  </div>
                  <div className="text-base font-bold text-slate-900 mt-0.5 font-mono tabular-nums">
                    {parsedRows.length}{' '}
                    <span className="text-xs font-medium text-slate-500">
                      / {matchedCount} {language === 'zh' ? '已匹配' : 'matched'}
                    </span>
                  </div>
                </div>

                <div className="bg-white border border-emerald-200 rounded-xl p-3">
                  <div className="text-[11px] text-emerald-700">
                    {language === 'zh' ? '有效记录' : 'Valid Records'}
                  </div>
                  <div className="text-base font-bold text-emerald-700 mt-0.5 font-mono tabular-nums">
                    {validCount}
                    {lockedProtectedCount > 0 && (
                      <span className="text-[11px] font-medium text-indigo-600 ml-1.5">
                        ({lockedProtectedCount} locked)
                      </span>
                    )}
                  </div>
                </div>

                <div className="bg-white border border-amber-200 rounded-xl p-3">
                  <div className="text-[11px] text-amber-700">
                    {language === 'zh' ? '无效 / 重复记录' : 'Invalid / Duplicates'}
                  </div>
                  <div className="text-base font-bold text-amber-700 mt-0.5 font-mono tabular-nums">
                    {invalidCount}{' '}
                    <span className="text-xs font-medium text-amber-600">
                      / {duplicateCount} dup
                    </span>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-3">
                  <div className="text-[11px] text-slate-500">
                    {language === 'zh' ? '总收入 / 扣款合计' : 'Total Income / Deductions'}
                  </div>
                  <div className="text-xs font-bold text-slate-900 mt-1 font-mono tabular-nums space-y-0.5">
                    <div className="text-emerald-700">+{fmtUsd(totalIncomeUSD)}</div>
                    <div className="text-rose-700">-{fmtUsd(totalDeductionsUSD)}</div>
                  </div>
                </div>

                <div className="bg-blue-50/60 border border-blue-200 rounded-xl p-3">
                  <div className="text-[11px] text-blue-700 font-semibold">
                    {language === 'zh'
                      ? `预计实发 (${currentMonth?.monthId || '-'})`
                      : `Est. Net Salary (${currentMonth?.monthId || '-'})`}
                  </div>
                  <div
                    data-testid="import-preview-net-total"
                    className="text-base font-extrabold text-blue-950 mt-0.5 font-mono tabular-nums"
                  >
                    {fmtUsd(totalNetUSD)}
                  </div>
                </div>
              </div>

              {/* Safety notice: Never auto-send Telegram messages after importing */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 flex items-center gap-2.5">
                <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
                <div className="text-xs text-slate-700 font-medium">{t.confirmImportWarning}</div>
              </div>

              {/* Preview Table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden shadow-xs">
                <div className="max-h-72 overflow-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="bg-slate-100 text-slate-700 font-semibold sticky top-0 border-b border-slate-200 z-10">
                      <tr>
                        <th className="py-2.5 px-3">#</th>
                        <th className="py-2.5 px-3">
                          {language === 'zh' ? '员工编号' : 'Employee ID'}
                        </th>
                        <th className="py-2.5 px-3">{language === 'zh' ? '员工姓名' : 'Name'}</th>
                        {isBilingual && (
                          <th className="py-2.5 px-3">
                            {language === 'zh' ? '出勤 (实/应)' : 'Attendance'}
                          </th>
                        )}
                        <th className="py-2.5 px-3">
                          {language === 'zh' ? 'Telegram 绑定' : 'Telegram Binding'}
                        </th>
                        {isBilingual && (
                          <>
                            <th className="py-2.5 px-3 text-right">
                              {language === 'zh' ? '总收入' : 'Total Income'}
                            </th>
                            <th className="py-2.5 px-3 text-right">
                              {language === 'zh' ? '扣款合计 (含税/社保)' : 'Deductions'}
                            </th>
                          </>
                        )}
                        <th className="py-2.5 px-3 text-right">
                          {language === 'zh' ? '实发工资' : 'Net Salary'}
                        </th>
                        <th className="py-2.5 px-3">
                          {language === 'zh' ? '校验状态' : 'Validation'}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {parsedRows.map((r, i) => {
                        const binding =
                          r.telegramBindingStatus ||
                          getTelegramBindingStatus(r.matchedEmployee?.telegramChatId);
                        return (
                          <tr
                            key={`${r.rowNumber}-${r.employeeId}-${i}`}
                            className={`transition ${
                              !r.isValid
                                ? 'bg-red-50/50 hover:bg-red-50'
                                : r.isLockedProtected
                                ? 'bg-indigo-50/40 hover:bg-indigo-50/60'
                                : 'hover:bg-slate-50/70'
                            }`}
                          >
                            <td className="py-2 px-3 text-slate-400 font-mono text-[11px]">
                              {r.rowNumber}
                            </td>
                            <td className="py-2 px-3 font-mono font-bold text-slate-900">
                              {r.employeeId || <span className="text-red-500 italic">None</span>}
                            </td>
                            <td className="py-2 px-3">
                              <div className="font-medium text-slate-800">{r.employeeName}</div>
                              <div className="text-[10px] text-slate-500">{r.position}</div>
                            </td>
                            {isBilingual && (
                              <td className="py-2 px-3 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                                {r.expectedAttendance !== null &&
                                r.expectedAttendance !== undefined ? (
                                  <div>
                                    <span>
                                      {formatAttendanceDays(
                                        r.actualAttendance ?? r.expectedAttendance
                                      )}{' '}
                                      / {formatAttendanceDays(r.expectedAttendance)}d
                                    </span>
                                    {(r.unpaidLeaveDays ?? 0) > 0 && (
                                      <span className="block text-[10px] text-amber-700">
                                        -{formatAttendanceDays(r.unpaidLeaveDays)}d unpaid
                                      </span>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>
                            )}
                            <td className="py-2 px-3">
                              <div className="flex flex-col text-[11px]">
                                {r.matchedEmployee?.telegramChatId ? (
                                  <span className="font-mono text-slate-800 font-bold">
                                    {r.matchedEmployee.telegramChatId}
                                  </span>
                                ) : (
                                  <span className="text-slate-400 italic">No Chat ID</span>
                                )}
                                <span
                                  className={`text-[10px] font-semibold ${
                                    binding === 'registered'
                                      ? 'text-emerald-700'
                                      : binding === 'invalid_chat_id'
                                      ? 'text-red-700'
                                      : 'text-slate-500'
                                  }`}
                                >
                                  {binding === 'registered'
                                    ? 'Registered'
                                    : binding === 'invalid_chat_id'
                                    ? 'Invalid Chat ID'
                                    : 'Not Registered'}
                                </span>
                                {r.telegramConflictWarning && (
                                  <span
                                    title={r.telegramConflictWarning}
                                    className="text-[10px] font-semibold text-amber-700 mt-0.5"
                                  >
                                    File ID: {r.uploadedTelegramChatId} (kept existing)
                                  </span>
                                )}
                              </div>
                            </td>
                            {isBilingual && (
                              <>
                                <td className="py-2 px-3 font-mono text-right text-slate-800 whitespace-nowrap">
                                  {fmtUsd(r.totalIncome ?? 0)}
                                </td>
                                <td className="py-2 px-3 font-mono text-right text-rose-700 whitespace-nowrap">
                                  <div>-{fmtUsd(r.totalDeductions ?? 0)}</div>
                                  <div className="text-[10px] text-slate-500">
                                    Tax {fmtUsd(r.salaryTaxAmount ?? 0)} • បសស{' '}
                                    {fmtUsd(r.socialSecurityAmount ?? 0)}
                                  </div>
                                </td>
                              </>
                            )}
                            <td className="py-2 px-3 font-mono font-bold text-blue-900 text-right whitespace-nowrap">
                              {fmtUsd(r.netSalary)}
                            </td>
                            <td className="py-2 px-3">
                              {!r.isValid ? (
                                <span
                                  title={r.validationErrors.join('; ')}
                                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-md border border-red-200"
                                >
                                  <AlertTriangle className="w-3 h-3 shrink-0" />
                                  {r.validationErrors[0] || t.statusUnmatched}
                                </span>
                              ) : r.isLockedProtected ? (
                                <span
                                  title="Confirmed or locked record will not be overwritten"
                                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-indigo-800 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-200 whitespace-nowrap"
                                >
                                  <Lock className="w-3 h-3 shrink-0" />
                                  {language === 'zh' ? '已锁定 (跳过)' : 'Protected (Skip)'}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200 whitespace-nowrap">
                                  <CheckCircle2 className="w-3 h-3" />
                                  {t.statusMatched}
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            {parsedRows.length > 0 && !hasValidationBlock && (
              <span>
                {language === 'zh' ? (
                  <>
                    准备导入 <strong className="text-slate-800">{writableCount}</strong> 条记录至{' '}
                    <strong className="text-slate-800">{currentMonth?.title}</strong>
                    {lockedProtectedCount > 0 && (
                      <span className="text-indigo-700 ml-1">
                        （自动跳过 {lockedProtectedCount} 条已确认/锁定记录）
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    Ready to import <strong className="text-slate-800">{writableCount}</strong>{' '}
                    record(s) into <strong className="text-slate-800">{currentMonth?.title}</strong>
                    {lockedProtectedCount > 0 && (
                      <span className="text-indigo-700 ml-1">
                        ({lockedProtectedCount} confirmed/locked protected)
                      </span>
                    )}
                  </>
                )}
              </span>
            )}
            {rawSheetRows && hasValidationBlock && (
              <span className="text-red-700 font-semibold">
                {language === 'zh'
                  ? '存在校验错误，已禁止导入覆盖。'
                  : 'Fix validation errors above to enable import.'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200 rounded-lg transition"
            >
              {t.cancel}
            </button>
            <button
              type="button"
              data-testid="confirm-import-btn"
              disabled={isSaving || hasValidationBlock}
              onClick={handleConfirmImport}
              className="px-5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg shadow transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {isSaving ? t.saving : t.confirmImportButton}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
