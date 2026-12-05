import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { auth } from './firebase';
import { Navbar } from './components/Navbar';
import { LoginPage } from './components/LoginPage';
import { DashboardView } from './components/DashboardView';
import { EmployeeManagement } from './components/EmployeeManagement';
import { PayrollManagement } from './components/PayrollManagement';
import { AdminAllowlistModal } from './components/AdminAllowlistModal';
import { HelpManualModal } from './components/HelpManualModal';
import { ExcelUploadModal } from './components/ExcelUploadModal';
import { TelegramSettingsModal } from './components/TelegramSettingsModal';
import { PayrollTaxSettingsView } from './components/PayrollTaxSettingsView';
import {
  Employee,
  PayrollMonth,
  PayrollRecord,
  PayrollTaxSettings,
  AuditLog,
  Language,
} from './types';
import { translations } from './i18n/translations';
import { buildAdminAuthHeaders, getApiUrl } from './utils/apiClient';
import { isAdminLoginPath } from './utils/cmsUrl';
import { normalizeViteBasePath, stripBasePath } from './utils/basePath';
import { calculatePayrollBreakdown, PAYROLL_KEYS } from './utils/payrollCalculator';
import { DEFAULT_PAYROLL_TAX_SETTINGS } from './utils/payrollTaxEngine';
import {
  getEmployees,
  getPayrollMonths,
  getPayrollRecords,
  getAllPayrollRecords,
  getPayrollTaxSettings,
  savePayrollTaxSettings,
  getAuditLogs,
  subscribeEmployees,
  subscribePayrollMonths,
  subscribePayrollRecords,
  subscribeAuditLogs,
  createPayrollMonth,
  updatePayrollRecord,
  syncServerConfirmationToFirestore,
} from './services/db';
import {
  LayoutDashboard,
  Users,
  FileSpreadsheet,
  History,
  Building2,
  AlertTriangle,
  Eye,
  Landmark,
} from 'lucide-react';

function CMSMain() {
  const { user, loading, isAuthorized, isSuperAdmin, isViewer, isAdminChecking, hasPermission } = useAuth();
  const canAccessTaxSettings = isSuperAdmin || (!isViewer && hasPermission('tax_settings'));

  const [language, setLanguage] = useState<Language>('en');
  const [activeTab, setActiveTab] = useState<'dashboard' | 'employees' | 'payroll' | 'tax_settings' | 'audit'>('dashboard');

  const [employees, setEmployees] = useState<Employee[]>([]);
  const employeesRef = useRef<Employee[]>([]);
  const [payrollMonths, setPayrollMonths] = useState<PayrollMonth[]>([]);
  const [selectedMonth, setSelectedMonth] = useState<PayrollMonth | null>(null);
  const selectedMonthRef = useRef<PayrollMonth | null>(null);
  const [records, setRecords] = useState<PayrollRecord[]>([]);
  const [payrollTaxSettings, setPayrollTaxSettings] = useState<PayrollTaxSettings>(DEFAULT_PAYROLL_TAX_SETTINGS);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const bootstrappedMonthRef = useRef(false);
  const demoInitializedRef = useRef(false);
  const serverAllMonthsWarmedRef = useRef(false);

  // Modals
  const [isAdminModalOpen, setIsAdminModalOpen] = useState(false);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);
  const [isUploadExcelOpen, setIsUploadExcelOpen] = useState(false);
  const [isCreateMonthOpen, setIsCreateMonthOpen] = useState(false);
  const [isTelegramModalOpen, setIsTelegramModalOpen] = useState(false);

  // New month form
  const [newMonthTitle, setNewMonthTitle] = useState('November 2026');
  const [newMonthId, setNewMonthId] = useState('2026-11');

  const t = translations[language];

  useEffect(() => {
    selectedMonthRef.current = selectedMonth;
  }, [selectedMonth]);

  useEffect(() => {
    employeesRef.current = employees;
  }, [employees]);

  useEffect(() => {
    if (typeof window === 'undefined' || !user || !isAuthorized) return;
    const basePath = normalizeViteBasePath(import.meta.env.BASE_URL);
    const relativePathname = stripBasePath(window.location.pathname, basePath);
    if (isAdminLoginPath(relativePathname)) {
      const targetRoot = basePath === './' ? './' : basePath;
      window.history.replaceState({}, '', targetRoot + window.location.search);
    }
  }, [user, isAuthorized]);

  useEffect(() => {
    if (activeTab === 'tax_settings' && !canAccessTaxSettings) {
      setActiveTab('dashboard');
    }
  }, [activeTab, canAccessTaxSettings]);

  const mergeAndPersistServerConfirmations = useCallback(
    async (monthId: string, recList: PayrollRecord[]): Promise<boolean> => {
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) return false;
        const confRes = await fetch(getApiUrl(`/api/payroll/confirmations?monthId=${encodeURIComponent(monthId)}`), {
          headers: buildAdminAuthHeaders(idToken),
        });
        if (!confRes.ok) return false;
        const confData = await confRes.json();
        let changed = false;
        if (confData.confirmations && Array.isArray(confData.confirmations)) {
          const confMap = new Map(confData.confirmations.map((c: any) => [c.payrollRecordId, c]));
          for (const r of recList) {
            const c = (confMap.get(r.payrollRecordId) || confMap.get(r.id)) as any;
            if (!c) continue;
            if (c.confirmationStatus === 'confirmed' && r.confirmationStatus !== 'confirmed') {
              changed = true;
              r.confirmationStatus = 'confirmed';
              r.confirmedAt = c.confirmedAt;
              r.confirmedByChatId = c.confirmedByChatId;
              syncServerConfirmationToFirestore({
                recordId: r.payrollRecordId,
                monthId,
                employeeId: r.employeeId,
                chatId: c.confirmedByChatId,
                confirmedAt: c.confirmedAt,
                adminEmail: user?.email || 'telegram_sync',
              }).catch(() => {});
            } else if (c.confirmationStatus === 'disputed' && r.confirmationStatus !== 'disputed') {
              changed = true;
              r.confirmationStatus = 'disputed';
              r.disputeRemark = c.disputeRemark;
              r.disputedAt = c.disputedAt;
              updatePayrollRecord(
                r.payrollRecordId,
                {
                  payrollMonth: monthId,
                  confirmationStatus: 'disputed',
                  disputeRemark: c.disputeRemark,
                  disputedAt: c.disputedAt,
                },
                user?.email || 'telegram_sync'
              ).catch(() => {});
            }
          }
        }
        return changed;
      } catch (confErr) {
        console.warn('Could not fetch server confirmations:', confErr);
        return false;
      }
    },
    [user?.email]
  );

  const warmServerCache = useCallback(async (monthId: string, recList: PayrollRecord[], empList: Employee[]) => {
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken || isViewer) return;

      let recordsToSync = recList;
      let warmedAll = false;
      if (!serverAllMonthsWarmedRef.current) {
        const allRecords = await getAllPayrollRecords();
        if (allRecords.length > 0) {
          recordsToSync = allRecords;
        }
        warmedAll = true;
      }

      if (recordsToSync.length === 0 && empList.length === 0) return;

      const res = await fetch(getApiUrl('/api/payroll/sync'), {
        method: 'POST',
        headers: buildAdminAuthHeaders(idToken, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          monthId,
          records: recordsToSync,
          employees: empList,
          cacheOnly: true,
        }),
      });
      if (res.ok && warmedAll) {
        serverAllMonthsWarmedRef.current = true;
      }
    } catch {
      // Non-blocking background cache warmup
    }
  }, [isViewer]);

  // Fetch all CMS data from Firestore
  const loadData = useCallback(async () => {
    if (!user || !isAuthorized) return;

    // In ?demo_admin=1 automated preview mode (without a Firebase user session),
    // populate safe local sample records so UI flows can be inspected without touching Firestore.
    if (typeof window !== 'undefined' && window.location.search.includes('demo_admin=1') && !auth.currentUser) {
      const nowIso = '2026-11-10T09:00:00.000Z';

      const loadedTaxSettings = await getPayrollTaxSettings();
      setPayrollTaxSettings(loadedTaxSettings);

      if (demoInitializedRef.current) {
        try {
          const cachedEmployees = JSON.parse(localStorage.getItem('hr_cms_employees_cache') || '[]') as Employee[];
          const cachedRecordsMap = JSON.parse(localStorage.getItem('hr_cms_records_cache') || '{}') as Record<string, PayrollRecord[]>;
          const cachedAudits = JSON.parse(localStorage.getItem('hr_cms_audit_cache') || '[]') as AuditLog[];
          const monthId = selectedMonthRef.current?.monthId || '2026-11';
          const cachedRecords = cachedRecordsMap[monthId] || [];
          const totalAmount = Math.round(cachedRecords.reduce((acc, r) => acc + (r.netSalary || 0), 0) * 100) / 100;
          const updatedDemoMonth: PayrollMonth = {
            monthId,
            title: monthId === '2026-11' ? 'November 2026' : monthId,
            year: 2026,
            month: 11,
            status: 'imported',
            totalEmployees: cachedRecords.length,
            totalAmount,
            createdDate: nowIso,
            updatedDate: new Date().toISOString(),
          };
          setEmployees(cachedEmployees);
          setPayrollMonths([updatedDemoMonth]);
          selectedMonthRef.current = updatedDemoMonth;
          setSelectedMonth(updatedDemoMonth);
          setRecords(cachedRecords);
          setAuditLogs(cachedAudits);
          return;
        } catch {
          // Fall through to reinitialize demo dataset if storage cannot be parsed
        }
      }

      const demoEmployees: Employee[] = [
        {
          id: 'emp_EMP001',
          employeeId: 'EMP001',
          employeeName: 'LY Mi',
          idNumber: '23424',
          position: '司机管理',
          department: '司机管理',
          telegramUsername: '@ly_mi',
          telegramChatId: '542109876',
          abaAccount: '43435',
          abaAccountName: 'Ly Mi',
          employmentStartDate: '2024-01-15',
          employeeGroup: 'Operations',
          annualLeavePolicyId: 'pol_std_ops_15',
          annualLeavePolicyName: 'Standard Operations Policy',
          leavePolicyEffectiveDate: '2026-01-01',
          leaveBalanceInitialized: true,
          status: 'active',
          createdDate: nowIso,
          updatedDate: nowIso,
          isDemo: true,
        },
        {
          id: 'emp_EMP002',
          employeeId: 'EMP002',
          employeeName: 'Dara Chan',
          idNumber: '43434',
          position: 'HR Specialist',
          department: 'HR',
          telegramUsername: '@dara_c',
          telegramChatId: '654321987',
          abaAccount: '002345678',
          abaAccountName: 'DARA CHAN',
          employmentStartDate: '2024-06-01',
          employeeGroup: 'HR',
          annualLeavePolicyId: 'pol_std_ops_15',
          annualLeavePolicyName: 'Standard Operations Policy',
          leavePolicyEffectiveDate: '2026-01-01',
          leaveBalanceInitialized: true,
          status: 'active',
          createdDate: nowIso,
          updatedDate: nowIso,
          isDemo: true,
        },
        {
          id: 'emp_EMP003',
          employeeId: 'EMP003',
          employeeName: 'Vanna Lim',
          idNumber: '51029',
          position: 'Operations Lead',
          department: 'Operations',
          telegramUsername: '@vanna_l',
          telegramChatId: '765432198',
          abaAccount: '003456789',
          abaAccountName: 'VANNA LIM',
          employmentStartDate: '2026-07-01',
          employeeGroup: 'Operations',
          annualLeavePolicyId: 'pol_first_year_12',
          annualLeavePolicyName: 'First-Year Onboarding Policy',
          leavePolicyEffectiveDate: '2026-07-01',
          leaveBalanceInitialized: true,
          status: 'active',
          createdDate: nowIso,
          updatedDate: nowIso,
          isDemo: true,
        },
        {
          id: 'emp_EMP004',
          employeeId: 'EMP004',
          employeeName: 'Nita Keo',
          idNumber: '62018',
          position: 'Coordinator',
          department: 'Admin',
          telegramUsername: '',
          telegramChatId: '876543210',
          abaAccount: '004567890',
          abaAccountName: 'NITA KEO',
          status: 'active',
          createdDate: nowIso,
          updatedDate: nowIso,
          isDemo: true,
        },
      ];

      const emp1Calc = calculatePayrollBreakdown(
        {
          [PAYROLL_KEYS.LEAVE_RULES]: '月休4',
          [PAYROLL_KEYS.BASIC_SALARY]: 700,
          [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 23,
          [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 23,
          [PAYROLL_KEYS.OVERTIME_DAYS]: 4,
          [PAYROLL_KEYS.DAILY_WAGE]: 30.43,
          [PAYROLL_KEYS.OVERTIME_PAY]: 121.74,
          [PAYROLL_KEYS.BUSINESS_DEDUCTION]: 26,
          [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 6,
          [PAYROLL_KEYS.SALARY_TAX]: 35.8,
        },
        { employee: demoEmployees[0], forceCalculateTotals: true }
      );

      const emp2CustomAllowances = [
        {
          id: 'allow_demo_1',
          label: 'ប្រាក់ឧបត្ថម្ភអាហារ / Meal Allowance',
          description: 'Monthly lunch & transport support',
          amount: 50,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];
      const emp2CustomDeductions = [
        {
          id: 'deduct_demo_1',
          label: 'Parking Fee',
          description: 'Monthly motorbike parking pass',
          amount: 10,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];

      const emp2Calc = calculatePayrollBreakdown(
        {
          [PAYROLL_KEYS.LEAVE_RULES]: '月休4',
          [PAYROLL_KEYS.BASIC_SALARY]: 1200,
          [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
          [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
          [PAYROLL_KEYS.OVERTIME_DAYS]: 2,
          [PAYROLL_KEYS.DAILY_WAGE]: 46.15,
          [PAYROLL_KEYS.OVERTIME_PAY]: 92.31,
          [PAYROLL_KEYS.PERFORMANCE_BONUS]: 150,
          [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 0,
          [PAYROLL_KEYS.SALARY_TAX]: 42.31,
        },
        {
          employee: demoEmployees[1],
          customAllowances: emp2CustomAllowances,
          customDeductions: emp2CustomDeductions,
          forceCalculateTotals: true,
        }
      );

      const emp3Calc = calculatePayrollBreakdown(
        {
          [PAYROLL_KEYS.LEAVE_RULES]: '月休4',
          [PAYROLL_KEYS.BASIC_SALARY]: 1500,
          [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
          [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 26,
          [PAYROLL_KEYS.PERFORMANCE_BONUS]: 200,
          [PAYROLL_KEYS.SOCIAL_SECURITY_DEDUCTION]: 20,
          [PAYROLL_KEYS.SALARY_TAX]: 80,
        },
        { employee: demoEmployees[2], forceCalculateTotals: true }
      );

      const emp4Calc = calculatePayrollBreakdown(
        {
          [PAYROLL_KEYS.LEAVE_RULES]: '月休4',
          [PAYROLL_KEYS.BASIC_SALARY]: 950,
          [PAYROLL_KEYS.EXPECTED_ATTENDANCE]: 26,
          [PAYROLL_KEYS.ACTUAL_ATTENDANCE]: 25,
          [PAYROLL_KEYS.OTHER_ALLOWANCES]: 80,
          [PAYROLL_KEYS.ATTENDANCE_DEDUCTION]: 30,
          [PAYROLL_KEYS.SALARY_TAX]: 0,
        },
        { employee: demoEmployees[3], forceCalculateTotals: true }
      );

      const demoRecords: PayrollRecord[] = [
        {
          id: '2026-11_EMP001',
          payrollRecordId: '2026-11_EMP001',
          employeeId: 'EMP001',
          payrollMonth: '2026-11',
          employeeName: demoEmployees[0].employeeName,
          position: demoEmployees[0].position,
          department: demoEmployees[0].department,
          telegramUsername: demoEmployees[0].telegramUsername,
          telegramChatId: demoEmployees[0].telegramChatId,
          telegramBindingStatus: 'registered',
          netSalary: emp1Calc.netSalary,
          salaryFields: emp1Calc.salaryFields,
          messageStatus: 'sent',
          telegramMessageId: 1001,
          messageSentAt: nowIso,
          confirmationStatus: 'confirmed',
          createdDate: nowIso,
          updatedDate: nowIso,
        },
        {
          id: '2026-11_EMP002',
          payrollRecordId: '2026-11_EMP002',
          employeeId: 'EMP002',
          payrollMonth: '2026-11',
          employeeName: demoEmployees[1].employeeName,
          position: demoEmployees[1].position,
          department: demoEmployees[1].department,
          telegramUsername: demoEmployees[1].telegramUsername,
          telegramChatId: demoEmployees[1].telegramChatId,
          telegramBindingStatus: 'registered',
          netSalary: emp2Calc.netSalary,
          salaryFields: emp2Calc.salaryFields,
          customAllowances: emp2CustomAllowances,
          customDeductions: emp2CustomDeductions,
          messageStatus: 'failed',
          messageError: '400 Bad Request: chat not found',
          confirmationStatus: 'pending',
          createdDate: nowIso,
          updatedDate: nowIso,
        },
        {
          id: '2026-11_EMP003',
          payrollRecordId: '2026-11_EMP003',
          employeeId: 'EMP003',
          payrollMonth: '2026-11',
          employeeName: demoEmployees[2].employeeName,
          position: demoEmployees[2].position,
          department: demoEmployees[2].department,
          telegramUsername: demoEmployees[2].telegramUsername,
          telegramChatId: demoEmployees[2].telegramChatId,
          telegramBindingStatus: 'registered',
          netSalary: emp3Calc.netSalary,
          salaryFields: emp3Calc.salaryFields,
          // Incomplete 'sent' without telegramMessageId -> normalized to NOT SENT
          messageStatus: 'sent',
          confirmationStatus: 'pending',
          createdDate: nowIso,
          updatedDate: nowIso,
        },
        {
          id: '2026-11_EMP004',
          payrollRecordId: '2026-11_EMP004',
          employeeId: 'EMP004',
          payrollMonth: '2026-11',
          employeeName: demoEmployees[3].employeeName,
          position: demoEmployees[3].position,
          department: demoEmployees[3].department,
          telegramUsername: demoEmployees[3].telegramUsername,
          telegramChatId: demoEmployees[3].telegramChatId,
          telegramBindingStatus: 'registered',
          netSalary: emp4Calc.netSalary,
          salaryFields: emp4Calc.salaryFields,
          messageStatus: 'not_sent',
          confirmationStatus: 'pending',
          createdDate: nowIso,
          updatedDate: nowIso,
        },
      ];

      const demoTotalAmount = Math.round(demoRecords.reduce((acc, r) => acc + r.netSalary, 0) * 100) / 100;
      const demoMonth: PayrollMonth = {
        monthId: '2026-11',
        title: 'November 2026',
        year: 2026,
        month: 11,
        status: 'imported',
        totalEmployees: demoRecords.length,
        totalAmount: demoTotalAmount,
        createdDate: nowIso,
        updatedDate: nowIso,
      };

      try {
        localStorage.setItem('hr_cms_employees_cache', JSON.stringify(demoEmployees));
        localStorage.setItem('hr_cms_records_cache', JSON.stringify({ '2026-11': demoRecords }));
        localStorage.setItem('hr_cms_months_cache', JSON.stringify([demoMonth]));
        localStorage.setItem('hr_cms_audit_cache', JSON.stringify([]));
      } catch {
        // Ignore storage quota errors in restricted environments
      }
      demoInitializedRef.current = true;

      setEmployees(demoEmployees);
      setPayrollMonths([demoMonth]);
      selectedMonthRef.current = demoMonth;
      setSelectedMonth(demoMonth);
      setRecords(demoRecords);
      setAuditLogs([]);
      return;
    }

    setDataLoading(true);
    setDataError(null);
    try {
      const [
        empList,
        monthsList,
        logsList,
      ] = await Promise.all([
        getEmployees(),
        getPayrollMonths(),
        getAuditLogs(30),
      ]);

      setEmployees(empList);
      setAuditLogs(logsList);

      let currentMonths = monthsList;

      // If no payroll month exists at all (and signed into Firebase), bootstrap November 2026 as initial period
      if (monthsList.length === 0 && auth.currentUser) {
        const initialMonth: Omit<PayrollMonth, 'id'> = {
          monthId: '2026-11',
          title: 'November 2026',
          year: 2026,
          month: 11,
          status: 'draft',
          totalEmployees: 0,
          totalAmount: 0,
          createdDate: new Date().toISOString(),
          updatedDate: new Date().toISOString(),
        };
        await createPayrollMonth(initialMonth, user.email || 'system');
        currentMonths = await getPayrollMonths();
      }

      setPayrollMonths(currentMonths);

      // Determine selected month without causing loadData dependency loops
      let targetMonth = selectedMonthRef.current;
      if (!targetMonth || !currentMonths.find((m) => m.monthId === targetMonth?.monthId)) {
        targetMonth = currentMonths[0] || null;
      }
      selectedMonthRef.current = targetMonth;
      setSelectedMonth(targetMonth);

      if (targetMonth) {
        const recList = await getPayrollRecords(targetMonth.monthId);
        await mergeAndPersistServerConfirmations(targetMonth.monthId, recList);
        warmServerCache(targetMonth.monthId, recList, empList);
        setRecords([...recList]);
      } else {
        setRecords([]);
      }
    } catch (err: any) {
      console.error('Failed to load Firestore data:', err);
      setDataError(err?.message || 'Failed to load data from Firestore. Please verify permissions and connection.');
    } finally {
      setDataLoading(false);
    }
  }, [user, isAuthorized, mergeAndPersistServerConfirmations, warmServerCache]);

  // Real-time Firestore synchronization for employees, payrollMonths, and auditLogs across all admins
  useEffect(() => {
    if (!user || !isAuthorized) return;

    // Preserve demo preview mode when running without Firebase Auth user
    if (typeof window !== 'undefined' && window.location.search.includes('demo_admin=1') && !auth.currentUser) {
      loadData();
      return;
    }

    if (!auth.currentUser) return;

    setDataLoading(true);
    setDataError(null);

    let empReady = false;
    let monthsReady = false;
    const checkInitialReady = () => {
      if (empReady && monthsReady) {
        setDataLoading(false);
      }
    };

    const unsubEmployees = subscribeEmployees(
      (empList) => {
        empReady = true;
        setEmployees(empList);
        checkInitialReady();
      },
      (err: any) => {
        empReady = true;
        checkInitialReady();
        setDataError(err?.message || 'Failed to sync employees from Firestore.');
      }
    );

    const unsubMonths = subscribePayrollMonths(
      async (monthsList) => {
        monthsReady = true;

        // Bootstrap November 2026 only once if no payroll cycle exists yet
        if (monthsList.length === 0 && auth.currentUser && !bootstrappedMonthRef.current) {
          bootstrappedMonthRef.current = true;
          try {
            await createPayrollMonth(
              {
                monthId: '2026-11',
                title: 'November 2026',
                year: 2026,
                month: 11,
                status: 'draft',
                totalEmployees: 0,
                totalAmount: 0,
                createdDate: new Date().toISOString(),
                updatedDate: new Date().toISOString(),
              },
              user.email || 'system'
            );
          } catch (bootErr) {
            console.warn('Could not bootstrap initial month:', bootErr);
          }
          checkInitialReady();
          return;
        }

        setPayrollMonths(monthsList);
        const currentSelectedId = selectedMonthRef.current?.monthId;
        const matched = currentSelectedId ? monthsList.find((m) => m.monthId === currentSelectedId) : null;
        const nextSelected = matched || monthsList[0] || null;
        selectedMonthRef.current = nextSelected;
        setSelectedMonth(nextSelected);
        if (!nextSelected) {
          setRecords([]);
        }
        checkInitialReady();
      },
      (err: any) => {
        monthsReady = true;
        checkInitialReady();
        setDataError(err?.message || 'Failed to sync payroll cycles from Firestore.');
      }
    );

    const unsubAudit = subscribeAuditLogs(30, (logsList) => {
      setAuditLogs(logsList);
    });

    getPayrollTaxSettings()
      .then((cfg) => setPayrollTaxSettings(cfg))
      .catch(() => {});

    return () => {
      unsubEmployees();
      unsubMonths();
      unsubAudit();
    };
  }, [user, isAuthorized, loadData]);

  // Real-time Firestore synchronization for payrollRecords of the selected month
  const selectedMonthId = selectedMonth?.monthId || null;
  useEffect(() => {
    if (!selectedMonthId || !isAuthorized || !auth.currentUser) return;

    const unsubRecords = subscribePayrollRecords(
      selectedMonthId,
      async (recs) => {
        const cloned = recs.map((r) => ({ ...r }));
        await mergeAndPersistServerConfirmations(selectedMonthId, cloned);
        warmServerCache(selectedMonthId, cloned, employeesRef.current);
        setRecords(cloned);
      },
      (err: any) => {
        console.error(err);
        setDataError(err?.message || 'Failed to sync payroll records from Firestore.');
      }
    );

    return () => unsubRecords();
  }, [selectedMonthId, isAuthorized, mergeAndPersistServerConfirmations, warmServerCache]);

  // Periodically sync employee Telegram confirmations while CMS is open
  useEffect(() => {
    if (!selectedMonth || !isAuthorized || !auth.currentUser) return;
    const intervalId = setInterval(async () => {
      if (records.length === 0) return;
      const cloned = records.map(r => ({ ...r }));
      const changed = await mergeAndPersistServerConfirmations(selectedMonth.monthId, cloned);
      if (changed) {
        setRecords(cloned);
      }
    }, 12000);
    return () => clearInterval(intervalId);
  }, [selectedMonth, isAuthorized, records, mergeAndPersistServerConfirmations]);

  const handleCreateMonthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !newMonthId) return;
    setDataError(null);
    try {
      const [yearStr, monthStr] = newMonthId.split('-');
      await createPayrollMonth(
        {
          monthId: newMonthId,
          title: newMonthTitle || newMonthId,
          year: parseInt(yearStr) || 2026,
          month: parseInt(monthStr) || 11,
          status: 'draft',
          totalEmployees: 0,
          totalAmount: 0,
          createdDate: new Date().toISOString(),
          updatedDate: new Date().toISOString(),
        },
        user.email || 'hr_admin'
      );
      setIsCreateMonthOpen(false);
      await loadData();
    } catch (err: any) {
      console.error(err);
      setDataError(err?.message || 'Failed to create month in Firestore.');
    }
  };

  // 1. Initial Auth Loading screen
  if (loading || isAdminChecking) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center text-white space-y-4">
        <div className="w-12 h-12 rounded-xl bg-blue-600 flex items-center justify-center font-bold text-xl shadow-lg shadow-blue-500/20">
          <Building2 className="w-7 h-7" />
        </div>
        <div className="w-8 h-8 border-3 border-blue-500 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-slate-400 font-medium tracking-wide">
          Verifying HR Administrator Credentials...
        </p>
      </div>
    );
  }

  // 2. Unauthenticated or Unauthorized Gate (Stage 1 Requirement)
  if (!user || !isAuthorized) {
    return <LoginPage language={language} onLanguageChange={setLanguage} />;
  }

  // 3. Authorized HR CMS Application
  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans text-slate-900 selection:bg-blue-500 selection:text-white">
      {/* Navbar */}
      <Navbar
        language={language}
        onLanguageChange={setLanguage}
        onOpenAdmins={() => {
          if (isSuperAdmin) setIsAdminModalOpen(true);
        }}
        onOpenHelp={() => setIsHelpModalOpen(true)}
        onOpenTelegram={() => {
          if (isSuperAdmin) setIsTelegramModalOpen(true);
        }}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {isViewer && (
          <div
            data-testid="viewer-readonly-banner"
            className="bg-slate-800 text-slate-100 px-4 py-2.5 rounded-xl text-xs flex items-center gap-2 border border-slate-700"
          >
            <Eye className="w-4 h-4 text-sky-400 shrink-0" />
            <span>
              <strong>Viewer (Read-Only) Mode:</strong> You can inspect employees, payroll breakdowns, and logs, but create/edit/approve/delete actions are disabled.
            </span>
          </div>
        )}
        {dataError && (
          <div className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-xs flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{dataError}</span>
            </div>
            <button onClick={() => setDataError(null)} className="text-red-500 hover:text-red-700 font-bold">
              ×
            </button>
          </div>
        )}
        {/* Navigation Tabs Bar */}
        <div className="flex items-center justify-between border-b border-slate-200 pb-3">
          <div className="flex items-center gap-1.5 bg-slate-200/80 p-1 rounded-xl">
            <button
              onClick={() => setActiveTab('dashboard')}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition ${
                activeTab === 'dashboard'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
              }`}
            >
              <LayoutDashboard className="w-4 h-4" />
              <span>{t.tabDashboard}</span>
            </button>

            {hasPermission('employees') && (
              <button
                onClick={() => setActiveTab('employees')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition ${
                  activeTab === 'employees'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>{t.tabEmployees}</span>
                <span className="ml-1 text-[10px] bg-slate-700 text-slate-200 px-1.5 py-0.2 rounded-full">
                  {employees.length}
                </span>
              </button>
            )}

            {hasPermission('payroll') && (
              <button
                onClick={() => setActiveTab('payroll')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition ${
                  activeTab === 'payroll'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
                }`}
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>{t.tabPayroll}</span>
                {selectedMonth && (
                  <span className="ml-1 text-[10px] bg-blue-800 text-blue-200 px-1.5 py-0.5 rounded font-mono tabular-nums whitespace-nowrap shrink-0">
                    {selectedMonth.monthId}
                  </span>
                )}
              </button>
            )}

            {canAccessTaxSettings && (
              <button
                onClick={() => setActiveTab('tax_settings')}
                data-testid="tab-tax-settings"
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition ${
                  activeTab === 'tax_settings'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
                }`}
              >
                <Landmark className="w-4 h-4" />
                <span>{language === 'zh' ? '税率与汇率设置' : 'Tax & FX Settings'}</span>
              </button>
            )}

            {hasPermission('audit_logs') && (
              <button
                onClick={() => setActiveTab('audit')}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition ${
                  activeTab === 'audit'
                    ? 'bg-slate-900 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-300/50'
                }`}
              >
                <History className="w-4 h-4" />
                <span>{t.tabAuditLogs}</span>
              </button>
            )}
          </div>

          {/* Quick Refresh indicator */}
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-500">
            {dataLoading && (
              <span className="flex items-center gap-1.5 text-blue-600 font-medium">
                <span className="w-2 h-2 rounded-full bg-blue-600 animate-ping" />
                Syncing with Firestore...
              </span>
            )}
          </div>
        </div>

        {/* Tab 1: Dashboard View */}
        {activeTab === 'dashboard' && (
          <DashboardView
            employees={employees}
            payrollMonths={payrollMonths}
            currentMonth={selectedMonth}
            records={records}
            auditLogs={auditLogs}
            language={language}
            onNavigateTab={(tab) => {
              if (tab === 'employees' && !hasPermission('employees')) return;
              if (tab === 'payroll' && !hasPermission('payroll')) return;
              setActiveTab(tab);
            }}
            onOpenUploadExcel={() => {
              if (!isViewer && hasPermission('payroll')) setIsUploadExcelOpen(true);
            }}
            onOpenCreateMonth={() => {
              if (!isViewer && hasPermission('payroll')) setIsCreateMonthOpen(true);
            }}
            onOpenAddEmployee={() => {
              if (hasPermission('employees')) setActiveTab('employees');
            }}
          />
        )}

        {/* Tab 2: Employee Management */}
        {activeTab === 'employees' && hasPermission('employees') && (
          <EmployeeManagement
            employees={employees}
            language={language}
            onRefresh={loadData}
          />
        )}

        {/* Tab 3: Monthly Payroll */}
        {activeTab === 'payroll' && hasPermission('payroll') && (
          <PayrollManagement
            payrollMonths={payrollMonths}
            selectedMonth={selectedMonth}
            records={records}
            employees={employees}
            payrollTaxSettings={payrollTaxSettings}
            language={language}
            onSelectMonth={setSelectedMonth}
            onRefresh={loadData}
          />
        )}

        {/* Tab 3B: Payroll Tax & Exchange Rate Settings */}
        {activeTab === 'tax_settings' && canAccessTaxSettings && (
          <PayrollTaxSettingsView
            settings={payrollTaxSettings}
            language={language}
            canEdit={canAccessTaxSettings}
            adminEmail={user?.email || 'hr_admin'}
            onSave={async (nextSettings) => {
              const saved = await savePayrollTaxSettings(
                nextSettings,
                user?.email || 'hr_admin'
              );
              setPayrollTaxSettings(saved);
              return saved;
            }}
          />
        )}

        {/* Tab 4: Audit Logs Tab */}
        {activeTab === 'audit' && hasPermission('audit_logs') && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-bold text-slate-900">{t.tabAuditLogs}</h2>
                <p className="text-xs text-slate-500">
                  Comprehensive audit trail of employee additions, Excel imports, and salary modifications.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-400">Total {auditLogs.length} events</span>
            </div>

            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase text-[11px]">
                  <tr>
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Admin Email</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Event Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {auditLogs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-400">
                        {t.noActivity}
                      </td>
                    </tr>
                  ) : (
                    auditLogs.map((log) => (
                      <tr key={log.id || log.logId} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {new Date(log.timestamp).toLocaleString()}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-800">
                          {log.adminEmail}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-blue-700 font-semibold">
                          {log.action}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700">
                          {log.details}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* Admin Allowlist Modal - Super Admin Only */}
      {isAdminModalOpen && isSuperAdmin && (
        <AdminAllowlistModal
          language={language}
          onClose={() => setIsAdminModalOpen(false)}
        />
      )}

      {/* Help & HR User Manual Modal */}
      {isHelpModalOpen && (
        <HelpManualModal
          language={language}
          onClose={() => setIsHelpModalOpen(false)}
        />
      )}

      {/* Telegram Bot Settings Modal - Super Admin Only */}
      {isTelegramModalOpen && isSuperAdmin && (
        <TelegramSettingsModal
          language={language}
          adminEmail={user?.email || 'hr_admin'}
          onClose={() => setIsTelegramModalOpen(false)}
        />
      )}

      {/* Upload Excel Modal */}
      {isUploadExcelOpen && (
        <ExcelUploadModal
          currentMonth={selectedMonth}
          employees={employees}
          payrollTaxSettings={payrollTaxSettings}
          language={language}
          onClose={() => setIsUploadExcelOpen(false)}
          onImportComplete={loadData}
        />
      )}

      {/* Create Month Modal */}
      {isCreateMonthOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6">
            <h3 className="font-bold text-base text-slate-900 mb-4">{t.createMonth}</h3>
            <form onSubmit={handleCreateMonthSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Month Identifier (YYYY-MM)
                </label>
                <input
                  type="text"
                  required
                  placeholder="2026-12"
                  value={newMonthId}
                  onChange={(e) => {
                    setNewMonthId(e.target.value);
                    setNewMonthTitle(`Month ${e.target.value}`);
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 font-mono"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Month Title
                </label>
                <input
                  type="text"
                  required
                  value={newMonthTitle}
                  onChange={(e) => setNewMonthTitle(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setIsCreateMonthOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 text-xs font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg shadow"
                >
                  {t.save}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <CMSMain />
    </AuthProvider>
  );
}
