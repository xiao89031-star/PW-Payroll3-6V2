import React, { useEffect, useMemo, useState } from 'react';
import {
  AnnualLeavePolicy,
  Employee,
  EmployeeLeaveBalance,
  Language,
  LeaveAccrualFrequency,
  LeaveAccrualMethod,
  LeaveBalanceTransaction,
  LeaveEligibilityStartRule,
  LeaveExpirationRun,
  LeavePolicyChangeLog,
  LeaveProrationRule,
  LeaveRequest,
  LeaveRoundingRule,
  LeaveTenureRule,
  LeaveType,
} from '../types';
import { translations } from '../i18n/translations';
import { useAuth } from '../context/AuthContext';
import {
  adjustLeaveBalanceAction,
  applyLeaveMigrationAction,
  confirmYearEndExpirationAction,
  reviewLeaveRequestAction,
  saveLeavePolicyAction,
  submitLeaveRequestAction,
} from '../services/db';
import {
  buildLeaveExpirationPreview,
  buildLeaveMigrationPreview,
  calculateAnnualLeaveEntitlement,
  daysBetweenInclusive,
  evaluateLeaveRequestBalance,
  roundToTwoDecimals,
} from '../utils/leaveCalculator';
import { extractUserFriendlyFirestoreError } from '../utils/employeePayload';
import {
  CalendarCheck,
  CalendarPlus,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  SlidersHorizontal,
  History,
  X,
  Plus,
  Edit2,
  Ban,
  Check,
  Trash2,
  Sparkles,
  FileWarning,
  Users,
  Search,
} from 'lucide-react';

interface LeaveManagementProps {
  employees: Employee[];
  policies: AnnualLeavePolicy[];
  balances: EmployeeLeaveBalance[];
  policyChangeLogs: LeavePolicyChangeLog[];
  requests: LeaveRequest[];
  transactions: LeaveBalanceTransaction[];
  expirationRuns: LeaveExpirationRun[];
  language: Language;
  initialSubTab?: LeaveSubTab;
  onRefresh: () => Promise<void>;
}

type LeaveSubTab = 'requests' | 'balances' | 'settings';

export const LeaveManagement: React.FC<LeaveManagementProps> = ({
  employees,
  policies,
  balances,
  policyChangeLogs,
  requests,
  transactions,
  expirationRuns,
  language,
  initialSubTab,
  onRefresh,
}) => {
  const { user, isSuperAdmin, isViewer, hasPermission } = useAuth();
  const t = translations[language];
  const adminEmail = user?.email || 'hr_admin';

  const canCreateRequest =
    !isViewer && (isSuperAdmin || hasPermission('leave_requests') || hasPermission('leave_approve'));
  const canApproveRequest = !isViewer && (isSuperAdmin || hasPermission('leave_approve'));
  const canAdjustBalance = !isViewer && (isSuperAdmin || hasPermission('leave_adjust'));
  const canManagePolicies = !isViewer && (isSuperAdmin || hasPermission('leave_policies'));
  const canExpireYear = !isViewer && (isSuperAdmin || hasPermission('leave_expire'));
  const canRunMigration = !isViewer && isSuperAdmin;

  const [subTab, setSubTab] = useState<LeaveSubTab>(initialSubTab || 'requests');
  useEffect(() => {
    if (initialSubTab) {
      setSubTab(initialSubTab);
    }
  }, [initialSubTab]);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  // Filters: Requests
  const [reqSearch, setReqSearch] = useState('');
  const [reqStatusFilter, setReqStatusFilter] = useState<string>('all');
  const [reqTypeFilter, setReqTypeFilter] = useState<string>('all');

  // Filters: Balances & Ledger
  const availableYears = useMemo(() => {
    const set = new Set<string>();
    const currentYear = String(new Date().getUTCFullYear());
    set.add(currentYear);
    for (const b of balances) set.add(b.leaveYear);
    for (const r of requests) if (r.leaveYear) set.add(r.leaveYear);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [balances, requests]);

  const [selectedLeaveYear, setSelectedLeaveYear] = useState<string>(() => {
    const years = balances.map((b) => b.leaveYear);
    if (years.includes('2026')) return '2026';
    return years[0] || String(new Date().getUTCFullYear());
  });
  const [ledgerEmpFilter, setLedgerEmpFilter] = useState<string>('all');

  // Modals: New Leave Request
  const [isRequestModalOpen, setIsRequestModalOpen] = useState(false);
  const [reqEmployeeId, setReqEmployeeId] = useState('');
  const [reqLeaveType, setReqLeaveType] = useState<LeaveType>('annual');
  const [reqStartDate, setReqStartDate] = useState('2026-11-18');
  const [reqEndDate, setReqEndDate] = useState('2026-11-19');
  const [reqTotalDays, setReqTotalDays] = useState('2');
  const [reqReason, setReqReason] = useState('');
  const [reqFormError, setReqFormError] = useState<string | null>(null);

  // Modals: Split / Shortage Approval
  const [splitApprovalModal, setSplitApprovalModal] = useState<{
    request: LeaveRequest;
    availableBalance: number;
    shortageDays: number;
    paidAnnualDays: string;
    unpaidDays: string;
    reviewNotes: string;
    error?: string;
  } | null>(null);

  // Modals: Reject / Cancel reason
  const [reviewActionModal, setReviewActionModal] = useState<{
    request: LeaveRequest;
    action: 'reject' | 'cancel';
    notes: string;
  } | null>(null);

  // Modals: Manual Balance Adjustment
  const [adjustModal, setAdjustModal] = useState<{
    balance: EmployeeLeaveBalance;
    days: string;
    reason: string;
    error?: string;
  } | null>(null);

  // Modals: Policy Editor
  const [policyModal, setPolicyModal] = useState<{
    editingPolicyId?: string;
    policyName: string;
    description: string;
    annualEntitlementDays: string;
    accrualMethod: LeaveAccrualMethod;
    accrualFrequency: LeaveAccrualFrequency;
    eligibilityStartRule: LeaveEligibilityStartRule;
    waitingPeriodDays: string;
    waitingPeriodMonths: string;
    tenureRules: LeaveTenureRule[];
    leaveYearStartMonth: string;
    leaveYearStartDay: string;
    prorationRule: LeaveProrationRule;
    roundingRule: LeaveRoundingRule;
    maxAvailableBalance: string;
    effectiveDate: string;
    applicableGroupsText: string;
    status: 'active' | 'inactive';
    error?: string;
  } | null>(null);

  // Modals: Migration Preview
  const [isMigrationOpen, setIsMigrationOpen] = useState(false);
  const [migrationAsOfDate, setMigrationAsOfDate] = useState('2026-11-10');
  const [migrationTargetPolicyId, setMigrationTargetPolicyId] = useState('');

  // Modals: Year-End Expiration Preview
  const [isExpirationOpen, setIsExpirationOpen] = useState(false);
  const [expirationTargetYear, setExpirationTargetYear] = useState<string>('2025');

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 5000);
  };

  // Active employees missing start date or leave policy warning
  const missingSetupEmployees = useMemo(() => {
    return employees.filter(
      (e) => e.status === 'active' && (!e.employmentStartDate || !e.annualLeavePolicyId)
    );
  }, [employees]);

  const policyMap = useMemo(() => new Map(policies.map((p) => [p.policyId, p])), [policies]);

  // Helper to resolve current remaining balance for an employee in the active leave year
  const getEmployeeBalanceSummary = (empId: string, leaveYear?: string) => {
    const yr = leaveYear || selectedLeaveYear || '2026';
    const stored = balances.find((b) => b.employeeId === empId && b.leaveYear === yr);
    if (stored) return stored;
    const emp = employees.find((e) => e.employeeId === empId);
    const pol = emp?.annualLeavePolicyId ? policyMap.get(emp.annualLeavePolicyId) : undefined;
    if (!emp || !emp.employmentStartDate || !pol) return null;
    const calc = calculateAnnualLeaveEntitlement({
      employee: emp,
      policy: pol,
      asOfDate: `${yr}-12-31`,
      policyChangeLogs,
      allPolicies: policies,
    });
    return {
      id: `${emp.employeeId}_${calc.leaveYear}`,
      balanceId: `${emp.employeeId}_${calc.leaveYear}`,
      employeeId: emp.employeeId,
      employeeName: emp.employeeName,
      policyId: pol.policyId,
      policyName: pol.policyName,
      leaveYear: calc.leaveYear,
      leaveYearStart: calc.leaveYearStart,
      leaveYearEnd: calc.leaveYearEnd,
      openingBalance: calc.openingBalance,
      earnedLeave: calc.earnedLeave,
      usedLeave: calc.usedLeave,
      approvedAdjustments: calc.approvedAdjustments,
      expiredLeave: calc.expiredLeave,
      remainingBalance: calc.remainingBalance,
      isExpiredClosed: false,
      lastCalculatedAt: '',
      updatedAt: '',
    } as EmployeeLeaveBalance;
  };

  // Filtered Leave Requests
  const filteredRequests = useMemo(() => {
    const q = reqSearch.trim().toLowerCase();
    return requests.filter((r) => {
      if (reqStatusFilter !== 'all' && r.status !== reqStatusFilter) return false;
      if (reqTypeFilter !== 'all' && r.leaveType !== reqTypeFilter) return false;
      if (!q) return true;
      return (
        r.employeeId.toLowerCase().includes(q) ||
        r.employeeName.toLowerCase().includes(q) ||
        (r.reason && r.reason.toLowerCase().includes(q))
      );
    });
  }, [requests, reqSearch, reqStatusFilter, reqTypeFilter]);

  // Live Request Shortage Evaluation in Submit Modal
  const reqFormEvaluation = useMemo(() => {
    if (!reqEmployeeId) return null;
    const emp = employees.find((e) => e.employeeId === reqEmployeeId);
    const yr = reqStartDate.slice(0, 4) || selectedLeaveYear || '2026';
    const bal = getEmployeeBalanceSummary(reqEmployeeId, yr);
    const days = Number(reqTotalDays) || 0;
    const isConfigured =
      reqLeaveType !== 'annual' ||
      Boolean(emp?.employmentStartDate && emp?.annualLeavePolicyId && bal);
    return {
      emp,
      bal,
      evalRes: evaluateLeaveRequestBalance({
        leaveType: reqLeaveType,
        totalDays: days,
        availableBalance: bal?.remainingBalance ?? 0,
        isConfiguredPolicy: isConfigured,
      }),
    };
  }, [reqEmployeeId, reqLeaveType, reqStartDate, reqTotalDays, employees, balances, policies]);

  // Filtered Balances for selected year
  const yearBalances = useMemo(() => {
    return balances.filter((b) => b.leaveYear === selectedLeaveYear);
  }, [balances, selectedLeaveYear]);

  // Filtered Ledger Transactions
  const filteredTransactions = useMemo(() => {
    return transactions.filter((tx) => {
      if (ledgerEmpFilter !== 'all' && tx.employeeId !== ledgerEmpFilter) return false;
      return true;
    });
  }, [transactions, ledgerEmpFilter]);

  // Migration Preview rows
  const migrationPreviewRows = useMemo(() => {
    if (!isMigrationOpen) return [];
    return buildLeaveMigrationPreview({
      employees,
      policies,
      existingBalances: balances,
      asOfDate: migrationAsOfDate || '2026-11-10',
      targetPolicyId: migrationTargetPolicyId || undefined,
    });
  }, [isMigrationOpen, employees, policies, balances, migrationAsOfDate, migrationTargetPolicyId]);

  // Year-End Expiration Preview rows
  const expirationPreviewRows = useMemo(() => {
    if (!isExpirationOpen) return [];
    return buildLeaveExpirationPreview({
      employees,
      policies,
      balances,
      expirationRuns,
      previousLeaveYear: expirationTargetYear,
    });
  }, [isExpirationOpen, employees, policies, balances, expirationRuns, expirationTargetYear]);

  const handleOpenNewRequest = () => {
    const defaultEmp = employees.find((e) => e.status === 'active') || employees[0];
    setReqEmployeeId(defaultEmp?.employeeId || '');
    setReqLeaveType('annual');
    setReqStartDate('2026-11-18');
    setReqEndDate('2026-11-19');
    setReqTotalDays('2');
    setReqReason('');
    setReqFormError(null);
    setIsRequestModalOpen(true);
  };

  const handleDateRangeChange = (start: string, end: string) => {
    setReqStartDate(start);
    setReqEndDate(end);
    try {
      if (start && end && end >= start) {
        setReqTotalDays(String(daysBetweenInclusive(start, end)));
      }
    } catch {
      // Ignore partial date input
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setReqFormError(null);
    const totalDaysNum = Number(reqTotalDays);
    if (!reqEmployeeId) {
      setReqFormError('Please select an employee.');
      return;
    }
    if (!reqStartDate || !reqEndDate || reqEndDate < reqStartDate) {
      setReqFormError('Please provide a valid date range.');
      return;
    }
    if (!Number.isFinite(totalDaysNum) || totalDaysNum <= 0) {
      setReqFormError('Total leave days must be greater than 0.');
      return;
    }

    setIsBusy(true);
    try {
      await submitLeaveRequestAction(
        {
          employeeId: reqEmployeeId,
          leaveType: reqLeaveType,
          startDate: reqStartDate,
          endDate: reqEndDate,
          totalDays: totalDaysNum,
          reason: reqReason,
        },
        adminEmail
      );
      setIsRequestModalOpen(false);
      showToast('Leave request submitted as Pending (balance unaffected until approved).');
      await onRefresh();
    } catch (err) {
      setReqFormError(err instanceof Error ? err.message : 'Failed to submit leave request.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleClickApprove = async (req: LeaveRequest) => {
    if (!canApproveRequest) return;
    const emp = employees.find((e) => e.employeeId === req.employeeId);
    const bal = getEmployeeBalanceSummary(req.employeeId, req.leaveYear);
    const isConfigured =
      req.leaveType !== 'annual' ||
      Boolean(emp?.employmentStartDate && (bal || emp?.annualLeavePolicyId));

    const evalRes = evaluateLeaveRequestBalance({
      leaveType: req.leaveType,
      totalDays: req.totalDays,
      availableBalance: bal?.remainingBalance ?? 0,
      isConfiguredPolicy: isConfigured,
    });

    if (!evalRes.canApprove) {
      if (evalRes.requiresSplitDecision) {
        setSplitApprovalModal({
          request: req,
          availableBalance: evalRes.availableBalance,
          shortageDays: evalRes.shortageDays,
          paidAnnualDays: String(evalRes.suggestedPaidAnnualDays),
          unpaidDays: String(evalRes.suggestedUnpaidDays),
          reviewNotes: '',
        });
        return;
      }
      showToast(evalRes.error || 'Cannot approve leave request.', 'error');
      return;
    }

    setIsBusy(true);
    try {
      const res = await reviewLeaveRequestAction(
        {
          requestId: req.requestId,
          action: 'approve',
        },
        adminEmail
      );
      const lockedWarn =
        res.skippedLockedMonths && res.skippedLockedMonths.length > 0
          ? ` Historical confirmed/locked payroll (${res.skippedLockedMonths.join(', ')}) preserved unchanged.`
          : '';
      showToast(`Approved leave for ${req.employeeName}.${lockedWarn}`);
      await onRefresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to approve request.', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmSplitApproval = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!splitApprovalModal) return;
    const paid = roundToTwoDecimals(Number(splitApprovalModal.paidAnnualDays));
    const unpaid = roundToTwoDecimals(Number(splitApprovalModal.unpaidDays));
    const req = splitApprovalModal.request;

    const evalCheck = evaluateLeaveRequestBalance({
      leaveType: req.leaveType,
      totalDays: req.totalDays,
      availableBalance: splitApprovalModal.availableBalance,
      splitPaidAnnualDays: paid,
      splitUnpaidDays: unpaid,
      isConfiguredPolicy: true,
    });
    if (!evalCheck.canApprove) {
      setSplitApprovalModal({
        ...splitApprovalModal,
        error: evalCheck.error || 'Invalid Paid/Unpaid split.',
      });
      return;
    }

    setIsBusy(true);
    try {
      const res = await reviewLeaveRequestAction(
        {
          requestId: req.requestId,
          action: 'approve',
          splitPaidAnnualDays: paid,
          splitUnpaidDays: unpaid,
          reviewNotes: splitApprovalModal.reviewNotes.trim() || undefined,
        },
        adminEmail
      );
      setSplitApprovalModal(null);
      const lockedWarn =
        res.skippedLockedMonths && res.skippedLockedMonths.length > 0
          ? ` Locked payroll (${res.skippedLockedMonths.join(', ')}) left untouched.`
          : '';
      showToast(
        `Approved Split Leave for ${req.employeeName}: ${paid}d Paid Annual + ${unpaid}d Unpaid.${lockedWarn}`
      );
      await onRefresh();
    } catch (err) {
      setSplitApprovalModal({
        ...splitApprovalModal,
        error: err instanceof Error ? err.message : 'Failed to approve split leave.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmRejectOrCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewActionModal) return;
    setIsBusy(true);
    try {
      const res = await reviewLeaveRequestAction(
        {
          requestId: reviewActionModal.request.requestId,
          action: reviewActionModal.action,
          reviewNotes: reviewActionModal.notes.trim() || undefined,
        },
        adminEmail
      );
      setReviewActionModal(null);
      const lockedWarn =
        res.skippedLockedMonths && res.skippedLockedMonths.length > 0
          ? ` Locked historical payroll (${res.skippedLockedMonths.join(', ')}) preserved.`
          : '';
      showToast(
        `${reviewActionModal.action === 'reject' ? 'Rejected' : 'Cancelled & reversed'} leave request.${lockedWarn}`
      );
      await onRefresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Action failed.', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustModal) return;
    const days = Number(adjustModal.days);
    if (!Number.isFinite(days) || days === 0) {
      setAdjustModal({ ...adjustModal, error: 'Enter a non-zero adjustment value (e.g. 2 or -1).' });
      return;
    }
    if (!adjustModal.reason.trim()) {
      setAdjustModal({ ...adjustModal, error: 'Audit reason is required.' });
      return;
    }
    setIsBusy(true);
    try {
      await adjustLeaveBalanceAction(
        {
          employeeId: adjustModal.balance.employeeId,
          leaveYear: adjustModal.balance.leaveYear,
          days,
          reason: adjustModal.reason.trim(),
        },
        adminEmail
      );
      setAdjustModal(null);
      showToast(`Adjusted leave balance by ${days > 0 ? `+${days}` : days} days.`);
      await onRefresh();
    } catch (err) {
      setAdjustModal({
        ...adjustModal,
        error: err instanceof Error ? err.message : 'Failed to adjust balance.',
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleOpenPolicyEditor = (pol?: AnnualLeavePolicy) => {
    setPolicyModal({
      editingPolicyId: pol?.policyId,
      policyName: pol?.policyName || '',
      description: pol?.description || '',
      annualEntitlementDays: pol ? String(pol.annualEntitlementDays) : '15',
      accrualMethod: pol?.accrualMethod || 'monthly_accrual',
      accrualFrequency: pol?.accrualFrequency || 'monthly',
      eligibilityStartRule: pol?.eligibilityStartRule || 'after_waiting_period',
      waitingPeriodDays: String(pol?.waitingPeriodDays ?? 0),
      waitingPeriodMonths: String(pol?.waitingPeriodMonths ?? 0),
      tenureRules: pol?.tenureRules ? [...pol.tenureRules] : [],
      leaveYearStartMonth: String(pol?.leaveYearStartMonth ?? 1),
      leaveYearStartDay: String(pol?.leaveYearStartDay ?? 1),
      prorationRule: pol?.prorationRule || 'calendar_days',
      roundingRule: pol?.roundingRule || 'nearest_half',
      maxAvailableBalance:
        pol?.maxAvailableBalance !== undefined && pol?.maxAvailableBalance !== null
          ? String(pol.maxAvailableBalance)
          : '',
      effectiveDate: pol?.effectiveDate || new Date().toISOString().slice(0, 10),
      applicableGroupsText: (pol?.applicableGroups || []).join(', '),
      status: pol?.status || 'active',
    });
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!policyModal) return;
    const ent = Number(policyModal.annualEntitlementDays);
    if (!policyModal.policyName.trim()) {
      setPolicyModal({ ...policyModal, error: 'Policy Name is required.' });
      return;
    }
    if (!Number.isFinite(ent) || ent < 0) {
      setPolicyModal({ ...policyModal, error: 'Annual Entitlement Days must be 0 or greater.' });
      return;
    }

    setIsBusy(true);
    try {
      await saveLeavePolicyAction(
        {
          policyId: policyModal.editingPolicyId,
          policyName: policyModal.policyName.trim(),
          description: policyModal.description.trim() || undefined,
          annualEntitlementDays: ent,
          accrualMethod: policyModal.accrualMethod,
          accrualFrequency: policyModal.accrualFrequency,
          eligibilityStartRule: policyModal.eligibilityStartRule,
          waitingPeriodDays: Math.max(0, Number(policyModal.waitingPeriodDays) || 0),
          waitingPeriodMonths: Math.max(0, Number(policyModal.waitingPeriodMonths) || 0),
          tenureRules: policyModal.tenureRules,
          leaveYearStartMonth: Math.min(12, Math.max(1, Number(policyModal.leaveYearStartMonth) || 1)),
          leaveYearStartDay: Math.min(31, Math.max(1, Number(policyModal.leaveYearStartDay) || 1)),
          prorationRule: policyModal.prorationRule,
          roundingRule: policyModal.roundingRule,
          maxAvailableBalance: policyModal.maxAvailableBalance.trim()
            ? Math.max(0, Number(policyModal.maxAvailableBalance))
            : undefined,
          allowCarryForward: false,
          effectiveDate: policyModal.effectiveDate,
          applicableGroups: policyModal.applicableGroupsText
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          status: policyModal.status,
        },
        adminEmail
      );
      setPolicyModal(null);
      showToast('Annual Leave Policy saved (Carry-Forward strictly disabled).');
      await onRefresh();
    } catch (err) {
      setPolicyModal({
        ...policyModal,
        error: extractUserFriendlyFirestoreError(err, 'Failed to save policy.'),
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleApplyMigration = async () => {
    setIsBusy(true);
    try {
      const res = await applyLeaveMigrationAction(
        {
          asOfDate: migrationAsOfDate,
          targetPolicyId: migrationTargetPolicyId || undefined,
        },
        adminEmail
      );
      setIsMigrationOpen(false);
      showToast(
        `Migration complete: initialized ${res.initializedCount} employees (${res.skippedCount} skipped).`
      );
      await onRefresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Migration failed.', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  const handleConfirmExpiration = async () => {
    setIsBusy(true);
    try {
      const res = await confirmYearEndExpirationAction(
        { previousLeaveYear: expirationTargetYear },
        adminEmail
      );
      setIsExpirationOpen(false);
      showToast(
        `Year ${expirationTargetYear} expired & closed (${res.expiredCount} employees, ${res.totalExpiredDays} unused days forfeited; new opening balance = 0).`
      );
      await onRefresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Expiration failed.', 'error');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="leave-management-root">
      {/* Toast Notification */}
      {toast && (
        <div
          data-testid="leave-toast"
          className={`fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-xl flex items-center gap-3 border max-w-md ${
            toast.type === 'error'
              ? 'bg-red-900 border-red-600 text-white'
              : 'bg-emerald-900 border-emerald-600 text-white'
          }`}
        >
          {toast.type === 'error' ? (
            <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
          ) : (
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          )}
          <span className="text-xs font-medium">{toast.text}</span>
        </div>
      )}

      {/* Header */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-xl font-bold text-slate-900 tracking-tight whitespace-nowrap">{t.leaveTitle}</h2>
            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 whitespace-nowrap">
              No Carry-Forward Policy
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1 max-w-2xl">{t.leaveSubtitle}</p>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex flex-wrap xl:flex-nowrap items-center gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200 shrink-0">
          <button
            type="button"
            data-testid="leave-subtab-requests"
            onClick={() => setSubTab('requests')}
            className={`px-3 py-2 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap ${
              subTab === 'requests'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <CalendarCheck className="w-3.5 h-3.5 shrink-0" />
            <span>{t.leaveTabRequests}</span>
            <span className="font-mono text-[10px] opacity-80">({requests.length})</span>
          </button>

          <button
            type="button"
            data-testid="leave-subtab-balances"
            onClick={() => setSubTab('balances')}
            className={`px-3 py-2 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap ${
              subTab === 'balances'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="w-3.5 h-3.5 shrink-0" />
            <span>{t.leaveTabBalances}</span>
          </button>

          <button
            type="button"
            data-testid="leave-subtab-settings"
            onClick={() => setSubTab('settings')}
            className={`px-3 py-2 rounded-lg text-xs font-bold transition flex items-center gap-1.5 whitespace-nowrap ${
              subTab === 'settings'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>{t.leaveTabSettings}</span>
          </button>
        </div>
      </div>

      {/* Warning banner for employees missing Employment Start Date or Policy */}
      {missingSetupEmployees.length > 0 && (
        <div
          data-testid="missing-leave-setup-banner"
          className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5"
        >
          <FileWarning className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">
              {missingSetupEmployees.length} active employee(s) missing Employment Start Date or Annual Leave Policy
            </p>
            <p className="text-[11px] text-amber-800 mt-0.5">
              Annual leave cannot accrue automatically until both fields are configured on Employee Directory or via Existing Staff Migration:{' '}
              <span className="font-mono font-semibold">
                {missingSetupEmployees.map((e) => `${e.employeeName} (${e.employeeId})`).join(', ')}
              </span>
            </p>
          </div>
        </div>
      )}

      {/* ==================== SUBTAB 1: LEAVE REQUESTS ==================== */}
      {subTab === 'requests' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col lg:flex-row items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 w-full lg:w-auto flex-1">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={reqSearch}
                  onChange={(e) => setReqSearch(e.target.value)}
                  placeholder="Search leave requests by employee or reason..."
                  className="w-full pl-9 pr-3 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>

              <select
                value={reqStatusFilter}
                onChange={(e) => setReqStatusFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 text-slate-700 font-medium"
              >
                <option value="all">Status: All</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>

              <select
                value={reqTypeFilter}
                onChange={(e) => setReqTypeFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-slate-50 text-slate-700 font-medium"
              >
                <option value="all">Type: All</option>
                <option value="annual">Annual Leave (Paid)</option>
                <option value="unpaid">Unpaid Leave</option>
                <option value="sick">Sick Leave</option>
                <option value="other">Other Leave</option>
              </select>
            </div>

            {canCreateRequest && (
              <button
                type="button"
                data-testid="submit-leave-request-btn"
                onClick={handleOpenNewRequest}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shadow-sm transition shrink-0"
              >
                <CalendarPlus className="w-4 h-4" />
                <span>Submit Leave Request</span>
              </button>
            )}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Employee</th>
                    <th className="py-3 px-4">Leave Type</th>
                    <th className="py-3 px-4">Dates</th>
                    <th className="py-3 px-4 text-right">Days</th>
                    <th className="py-3 px-4">Pay & Split Treatment</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredRequests.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        No leave requests found.
                      </td>
                    </tr>
                  ) : (
                    filteredRequests.map((req) => {
                      const bal = getEmployeeBalanceSummary(req.employeeId, req.leaveYear);
                      const hasShortage =
                        req.leaveType === 'annual' &&
                        req.status === 'pending' &&
                        req.totalDays > (bal?.remainingBalance ?? 0);

                      return (
                        <tr key={req.requestId} data-testid={`leave-request-row-${req.requestId}`} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{req.employeeName}</div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {req.employeeId} · Year {req.leaveYear}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <span className="font-semibold capitalize text-slate-800">
                              {req.leaveType}
                            </span>
                            {req.reason && (
                              <p className="text-[11px] text-slate-500 max-w-xs truncate" title={req.reason}>
                                {req.reason}
                              </p>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-700">
                            {req.startDate} → {req.endDate}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-slate-900">
                            {req.totalDays}d
                          </td>
                          <td className="py-3 px-4 text-[11px]">
                            {req.status === 'approved' ? (
                              req.leaveType === 'annual' ? (
                                (req.approvedUnpaidDays ?? 0) > 0 ? (
                                  <span className="font-semibold text-amber-800">
                                    Split: {req.approvedPaidAnnualDays}d Paid + {req.approvedUnpaidDays}d Unpaid
                                  </span>
                                ) : (
                                  <span className="font-semibold text-emerald-700">
                                    Paid Annual Leave (Salary Unreduced)
                                  </span>
                                )
                              ) : req.isPaidLeave ? (
                                <span className="text-emerald-700 font-medium">Paid Leave</span>
                              ) : (
                                <span className="text-rose-700 font-semibold">Unpaid Leave (Reduces Paid Days)</span>
                              )
                            ) : hasShortage ? (
                              <span className="text-amber-700 font-semibold">
                                Shortage: {(req.totalDays - (bal?.remainingBalance ?? 0)).toFixed(2)}d over balance ({bal?.remainingBalance ?? 0}d avail)
                              </span>
                            ) : req.leaveType === 'unpaid' ? (
                              <span className="text-rose-700">Unpaid</span>
                            ) : (
                              <span className="text-slate-500">
                                {bal ? `${bal.remainingBalance}d avail` : 'No balance'}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                                req.status === 'approved'
                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                  : req.status === 'rejected'
                                  ? 'bg-rose-50 text-rose-800 border border-rose-200'
                                  : req.status === 'cancelled'
                                  ? 'bg-slate-100 text-slate-600 border border-slate-300'
                                  : 'bg-amber-50 text-amber-800 border border-amber-200'
                              }`}
                            >
                              {req.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {canApproveRequest && req.status === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    data-testid={`approve-req-${req.requestId}`}
                                    onClick={() => handleClickApprove(req)}
                                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    <Check className="w-3 h-3" />
                                    <span>Approve</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    data-testid={`reject-req-${req.requestId}`}
                                    onClick={() =>
                                      setReviewActionModal({ request: req, action: 'reject', notes: '' })
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-semibold"
                                  >
                                    Reject
                                  </button>
                                </>
                              )}
                              {canApproveRequest &&
                                (req.status === 'pending' || req.status === 'approved') && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    data-testid={`cancel-req-${req.requestId}`}
                                    onClick={() =>
                                      setReviewActionModal({ request: req, action: 'cancel', notes: '' })
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    <Ban className="w-3 h-3" />
                                    <span>Cancel</span>
                                  </button>
                                )}
                              {isViewer && (
                                <span className="text-[11px] text-slate-400">Read-Only</span>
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

      {/* ==================== SUBTAB 2: BALANCES & YEAR-END EXPIRATION ==================== */}
      {subTab === 'balances' && (
        <div className="space-y-6">
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <label className="text-xs font-semibold text-slate-700">Leave Year:</label>
              <select
                data-testid="leave-year-selector"
                value={selectedLeaveYear}
                onChange={(e) => setSelectedLeaveYear(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 text-xs font-mono font-bold text-slate-900"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canRunMigration && (
                <button
                  type="button"
                  data-testid="open-migration-preview-btn"
                  onClick={() => setIsMigrationOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-xs font-semibold transition"
                >
                  <Users className="w-4 h-4 text-blue-600" />
                  <span>Existing Staff Migration</span>
                </button>
              )}

              {canExpireYear && (
                <button
                  type="button"
                  data-testid="open-expiration-preview-btn"
                  onClick={() => {
                    const prevY = balances.some((b) => b.leaveYear === '2025' && !b.isExpiredClosed)
                      ? '2025'
                      : selectedLeaveYear;
                    setExpirationTargetYear(prevY);
                    setIsExpirationOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-sm transition"
                >
                  <ShieldAlert className="w-4 h-4" />
                  <span>Year-End Expiration Preview</span>
                </button>
              )}
            </div>
          </div>

          {/* Employee Leave Balances Table */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Employee Leave Balances ({selectedLeaveYear})
              </h3>
              <span className="text-[11px] text-slate-500">
                Opening Balance strictly 0 (No Carry-Forward)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Employee</th>
                    <th className="py-3 px-4">Policy</th>
                    <th className="py-3 px-4 text-right">Opening</th>
                    <th className="py-3 px-4 text-right">Earned</th>
                    <th className="py-3 px-4 text-right">Used</th>
                    <th className="py-3 px-4 text-right">Adjustments</th>
                    <th className="py-3 px-4 text-right">Expired</th>
                    <th className="py-3 px-4 text-right">Remaining</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {yearBalances.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-slate-400">
                        No initialized leave balances for {selectedLeaveYear}. Use Existing Staff Migration or assign policies to employees.
                      </td>
                    </tr>
                  ) : (
                    yearBalances.map((bal) => {
                      const emp = employees.find((e) => e.employeeId === bal.employeeId);
                      return (
                        <tr key={bal.balanceId} data-testid={`balance-row-${bal.employeeId}-${bal.leaveYear}`} className="hover:bg-slate-50/60">
                          <td className="py-3 px-4">
                            <div className="font-semibold text-slate-900">{bal.employeeName}</div>
                            <div className="text-[11px] font-mono text-slate-500">
                              {bal.employeeId}
                              {emp?.employmentStartDate ? ` · Start ${emp.employmentStartDate}` : ''}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-700 font-medium">{bal.policyName}</td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-500">
                            {bal.openingBalance}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-blue-800">
                            {bal.earnedLeave}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-rose-700">
                            {bal.usedLeave}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                            {bal.approvedAdjustments > 0 ? `+${bal.approvedAdjustments}` : bal.approvedAdjustments}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">
                            {bal.expiredLeave}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-extrabold text-emerald-800">
                            {bal.remainingBalance}
                          </td>
                          <td className="py-3 px-4">
                            {bal.isExpiredClosed ? (
                              <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[11px] font-semibold">
                                Expired & Closed
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11px] font-semibold">
                                Active
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {canAdjustBalance && !bal.isExpiredClosed ? (
                              <button
                                type="button"
                                data-testid={`adjust-balance-${bal.employeeId}`}
                                onClick={() => setAdjustModal({ balance: bal, days: '', reason: '' })}
                                className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-semibold"
                              >
                                Adjust
                              </button>
                            ) : (
                              <span className="text-[11px] text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Immutable Balance Transaction Ledger */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Leave Balance Transaction Ledger (Immutable Audit History)
              </h3>
              <select
                value={ledgerEmpFilter}
                onChange={(e) => setLedgerEmpFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg border border-slate-300 bg-white text-xs text-slate-700"
              >
                <option value="all">All Employees</option>
                {employees.map((e) => (
                  <option key={e.employeeId} value={e.employeeId}>
                    {e.employeeName} ({e.employeeId})
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-x-auto max-h-96 overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[11px]">
                    <th className="py-2.5 px-4">Date</th>
                    <th className="py-2.5 px-4">Employee</th>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4 text-right">Delta</th>
                    <th className="py-2.5 px-4 text-right">Before → After</th>
                    <th className="py-2.5 px-4">Reason</th>
                    <th className="py-2.5 px-4">By</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredTransactions.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        No balance transactions recorded yet.
                      </td>
                    </tr>
                  ) : (
                    filteredTransactions.map((tx) => (
                      <tr key={tx.transactionId} className="hover:bg-slate-50/60">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {tx.createdAt ? new Date(tx.createdAt).toLocaleDateString() : '—'}
                        </td>
                        <td className="py-2.5 px-4 font-medium text-slate-900">
                          {tx.employeeName} ({tx.employeeId}) · {tx.leaveYear}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] font-semibold text-blue-800">
                          {tx.transactionType}
                        </td>
                        <td
                          className={`py-2.5 px-4 text-right font-mono tabular-nums font-bold ${
                            tx.daysDelta >= 0 ? 'text-emerald-700' : 'text-rose-700'
                          }`}
                        >
                          {tx.daysDelta > 0 ? `+${tx.daysDelta}` : tx.daysDelta}d
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                          {tx.balanceBefore} → {tx.balanceAfter}
                        </td>
                        <td className="py-2.5 px-4 text-slate-700 max-w-xs truncate" title={tx.reason}>
                          {tx.reason}
                        </td>
                        <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                          {tx.createdBy}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== SUBTAB 3: ANNUAL LEAVE POLICY SETTINGS ==================== */}
      {subTab === 'settings' && (
        <div className="space-y-4">
          <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 text-xs text-blue-950 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-blue-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Confirmed Prime Way Annual Leave Policy</p>
              <p className="text-[11px] text-blue-900 mt-0.5">{t.noCarryForwardNotice}</p>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Configured Annual Leave Policies</h3>
                <p className="text-xs text-slate-500">
                  Entitlement rules are fully HR-configurable. No hardcoded 18-day default is ever applied.
                </p>
              </div>
              {canManagePolicies && (
                <button
                  type="button"
                  data-testid="create-leave-policy-btn"
                  onClick={() => handleOpenPolicyEditor()}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-semibold shadow-sm transition"
                >
                  <Plus className="w-4 h-4" />
                  <span>New Annual Leave Policy</span>
                </button>
              )}
            </div>

            <div className="divide-y divide-slate-100">
              {policies.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  No annual leave policies configured yet. Click "New Annual Leave Policy" to define one.
                </div>
              ) : (
                policies.map((pol) => (
                  <div
                    key={pol.policyId}
                    data-testid={`policy-card-${pol.policyId}`}
                    className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-slate-50/60"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-2.5">
                        <h4 className="text-sm font-bold text-slate-900">{pol.policyName}</h4>
                        <span
                          className={`text-[11px] font-semibold px-2 py-0.5 rounded ${
                            pol.status === 'active'
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-slate-100 text-slate-600 border border-slate-200'
                          }`}
                        >
                          {pol.status}
                        </span>
                        <span className="text-[11px] font-mono font-bold text-blue-900 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded">
                          {pol.annualEntitlementDays} days / yr
                        </span>
                      </div>
                      {pol.description && (
                        <p className="text-xs text-slate-600">{pol.description}</p>
                      )}
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
                        <span>Accrual: <strong className="text-slate-700">{pol.accrualMethod}</strong> ({pol.accrualFrequency})</span>
                        <span>Eligibility: <strong className="text-slate-700">{pol.eligibilityStartRule}</strong> ({pol.waitingPeriodMonths || 0}m {pol.waitingPeriodDays || 0}d)</span>
                        <span>Proration: <strong className="text-slate-700">{pol.prorationRule}</strong></span>
                        <span>Rounding: <strong className="text-slate-700">{pol.roundingRule}</strong></span>
                        <span>Carry-Forward: <strong className="text-rose-700">Disabled (0 days)</strong></span>
                        <span>Leave Year Start: <strong className="font-mono text-slate-700">{String(pol.leaveYearStartMonth).padStart(2, '0')}-{String(pol.leaveYearStartDay).padStart(2, '0')}</strong></span>
                      </div>
                    </div>

                    {canManagePolicies && (
                      <button
                        type="button"
                        data-testid={`edit-policy-${pol.policyId}`}
                        onClick={() => handleOpenPolicyEditor(pol)}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                        <span>Edit Policy</span>
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SUBMIT LEAVE REQUEST ==================== */}
      {isRequestModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-lg w-full overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
              <h3 className="font-bold text-sm">Submit Leave Request</h3>
              <button
                type="button"
                onClick={() => setIsRequestModalOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitRequest} className="p-6 space-y-4 text-xs">
              {reqFormError && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg">
                  {reqFormError}
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Employee</label>
                <select
                  data-testid="req-employee-select"
                  value={reqEmployeeId}
                  onChange={(e) => setReqEmployeeId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  required
                >
                  <option value="">-- Select Employee --</option>
                  {employees.map((emp) => (
                    <option key={emp.employeeId} value={emp.employeeId}>
                      {emp.employeeName} ({emp.employeeId})
                    </option>
                  ))}
                </select>
              </div>

              {reqFormEvaluation?.emp && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-slate-800">
                      Policy: {reqFormEvaluation.emp.annualLeavePolicyName || 'Not Assigned'}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Start Date: {reqFormEvaluation.emp.employmentStartDate || 'Missing'}
                    </div>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] uppercase text-slate-500 block">Available Balance</span>
                    <span className="text-sm font-mono font-extrabold text-emerald-700">
                      {reqFormEvaluation.bal ? `${reqFormEvaluation.bal.remainingBalance} days` : '0 days'}
                    </span>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Leave Type</label>
                  <select
                    data-testid="req-type-select"
                    value={reqLeaveType}
                    onChange={(e) => setReqLeaveType(e.target.value as LeaveType)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="annual">Annual Leave (Paid)</option>
                    <option value="unpaid">Unpaid Leave</option>
                    <option value="sick">Sick Leave (Paid)</option>
                    <option value="other">Other Approved Paid Leave</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Total Days</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    data-testid="req-total-days-input"
                    value={reqTotalDays}
                    onChange={(e) => setReqTotalDays(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Start Date</label>
                  <input
                    type="date"
                    data-testid="req-start-date-input"
                    value={reqStartDate}
                    onChange={(e) => handleDateRangeChange(e.target.value, reqEndDate)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">End Date</label>
                  <input
                    type="date"
                    data-testid="req-end-date-input"
                    value={reqEndDate}
                    onChange={(e) => handleDateRangeChange(reqStartDate, e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    required
                  />
                </div>
              </div>

              {reqFormEvaluation?.evalRes && !reqFormEvaluation.evalRes.canApprove && (
                <div
                  data-testid="req-shortage-warning"
                  className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-amber-950 space-y-1"
                >
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>Insufficient Annual Leave Balance Warning</span>
                  </div>
                  <p className="text-[11px]">
                    Available: <strong>{reqFormEvaluation.evalRes.availableBalance}d</strong> ·
                    Requested: <strong>{reqFormEvaluation.evalRes.requestedDays}d</strong> ·
                    Shortage: <strong>{reqFormEvaluation.evalRes.shortageDays}d</strong>.
                    Upon approval, HR will be prompted to split Paid Annual + Unpaid Leave.
                  </p>
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Reason / Notes</label>
                <input
                  type="text"
                  value={reqReason}
                  onChange={(e) => setReqReason(e.target.value)}
                  placeholder="Optional leave notes..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsRequestModalOpen(false)}
                  className="px-4 py-2 text-slate-600 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isBusy}
                  data-testid="confirm-submit-leave-btn"
                  className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-semibold disabled:opacity-50"
                >
                  {isBusy ? 'Submitting...' : 'Submit as Pending'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SHORTAGE SPLIT APPROVAL ==================== */}
      {splitApprovalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full overflow-hidden">
            <div className="px-6 py-4 bg-amber-800 text-white flex items-center justify-between">
              <h3 className="font-bold text-sm">Insufficient Balance · Split Leave Approval</h3>
              <button
                type="button"
                onClick={() => setSplitApprovalModal(null)}
                className="text-amber-200 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmSplitApproval} className="p-6 space-y-4 text-xs">
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-1 text-amber-950">
                <div className="font-bold">
                  {splitApprovalModal.request.employeeName} ({splitApprovalModal.request.employeeId})
                </div>
                <div className="font-mono text-[11px]">
                  Available: <strong>{splitApprovalModal.availableBalance}d</strong> ·
                  Requested: <strong>{splitApprovalModal.request.totalDays}d</strong> ·
                  Shortage: <strong className="text-rose-700">{splitApprovalModal.shortageDays}d</strong>
                </div>
              </div>

              {splitApprovalModal.error && (
                <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 rounded-lg">
                  {splitApprovalModal.error}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Paid Annual Leave Days
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    max={splitApprovalModal.availableBalance}
                    data-testid="split-paid-days-input"
                    value={splitApprovalModal.paidAnnualDays}
                    onChange={(e) => {
                      const paid = Number(e.target.value) || 0;
                      const rem = Math.max(0, roundToTwoDecimals(splitApprovalModal.request.totalDays - paid));
                      setSplitApprovalModal({
                        ...splitApprovalModal,
                        paidAnnualDays: e.target.value,
                        unpaidDays: String(rem),
                        error: undefined,
                      });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    required
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Unpaid Leave Days
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    data-testid="split-unpaid-days-input"
                    value={splitApprovalModal.unpaidDays}
                    onChange={(e) =>
                      setSplitApprovalModal({
                        ...splitApprovalModal,
                        unpaidDays: e.target.value,
                        error: undefined,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">HR Review Note</label>
                <input
                  type="text"
                  value={splitApprovalModal.reviewNotes}
                  onChange={(e) =>
                    setSplitApprovalModal({ ...splitApprovalModal, reviewNotes: e.target.value })
                  }
                  placeholder="Optional split approval explanation..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setSplitApprovalModal(null)}
                  className="px-4 py-2 text-slate-600 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isBusy}
                  data-testid="confirm-split-approval-btn"
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg font-semibold disabled:opacity-50"
                >
                  {isBusy ? 'Approving...' : 'Approve Split Leave'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: REJECT / CANCEL REQUEST ==================== */}
      {reviewActionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 text-xs">
            <h3 className="font-bold text-sm text-slate-900">
              {reviewActionModal.action === 'reject'
                ? 'Reject Leave Request'
                : 'Cancel Leave Request'}
            </h3>
            <p className="text-slate-600">
              {reviewActionModal.request.status === 'approved' && reviewActionModal.action === 'cancel'
                ? 'Cancelling an approved request will reverse deducted leave balance and recalculate unlocked monthly payrolls.'
                : `Confirm ${reviewActionModal.action} for ${reviewActionModal.request.employeeName} (${reviewActionModal.request.totalDays}d).`}
            </p>
            <form onSubmit={handleConfirmRejectOrCancel} className="space-y-3">
              <input
                type="text"
                value={reviewActionModal.notes}
                onChange={(e) =>
                  setReviewActionModal({ ...reviewActionModal, notes: e.target.value })
                }
                placeholder="Reason / Notes..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setReviewActionModal(null)}
                  className="px-4 py-2 text-slate-600 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isBusy}
                  data-testid="confirm-review-action-btn"
                  className="px-4 py-2 bg-slate-900 text-white rounded-lg font-semibold"
                >
                  Confirm
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: ADJUST BALANCE ==================== */}
      {adjustModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 text-xs">
            <h3 className="font-bold text-sm text-slate-900">
              Adjust Leave Balance · {adjustModal.balance.employeeName} ({adjustModal.balance.leaveYear})
            </h3>
            {adjustModal.error && (
              <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 rounded-lg">
                {adjustModal.error}
              </div>
            )}
            <form onSubmit={handleConfirmAdjust} className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Days Delta (+ to credit, - to deduct)
                </label>
                <input
                  type="number"
                  step="0.5"
                  data-testid="adjust-days-input"
                  value={adjustModal.days}
                  onChange={(e) => setAdjustModal({ ...adjustModal, days: e.target.value })}
                  placeholder="e.g. 2 or -1"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  required
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Audit Reason</label>
                <input
                  type="text"
                  data-testid="adjust-reason-input"
                  value={adjustModal.reason}
                  onChange={(e) => setAdjustModal({ ...adjustModal, reason: e.target.value })}
                  placeholder="Mandatory audit reason..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAdjustModal(null)}
                  className="px-4 py-2 text-slate-600 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isBusy}
                  data-testid="confirm-adjust-balance-btn"
                  className="px-4 py-2 bg-blue-700 text-white rounded-lg font-semibold"
                >
                  Save Adjustment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: EXISTING STAFF MIGRATION PREVIEW ==================== */}
      {isMigrationOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <h3 className="font-bold text-sm">Existing Employee Leave Migration Preview</h3>
              <button
                type="button"
                onClick={() => setIsMigrationOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 border-b border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs shrink-0">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Calculation As-Of Date</label>
                <input
                  type="date"
                  value={migrationAsOfDate}
                  onChange={(e) => setMigrationAsOfDate(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Optional Policy For Unassigned Employees
                </label>
                <select
                  value={migrationTargetPolicyId}
                  onChange={(e) => setMigrationTargetPolicyId(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">-- Require Existing Policy Assignment --</option>
                  {policies
                    .filter((p) => p.status === 'active')
                    .map((p) => (
                      <option key={p.policyId} value={p.policyId}>
                        {p.policyName} ({p.annualEntitlementDays}d/yr)
                      </option>
                    ))}
                </select>
              </div>
            </div>
            <div className="overflow-y-auto flex-1 p-5">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                    <th className="py-2 px-3">Employee</th>
                    <th className="py-2 px-3">Start Date</th>
                    <th className="py-2 px-3">Policy</th>
                    <th className="py-2 px-3 text-right">Earned</th>
                    <th className="py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {migrationPreviewRows.map((row) => (
                    <tr key={row.employeeId}>
                      <td className="py-2.5 px-3 font-semibold">
                        {row.employeeName} ({row.employeeId})
                      </td>
                      <td className="py-2.5 px-3 font-mono">{row.employmentStartDate || 'Missing'}</td>
                      <td className="py-2.5 px-3">{row.assignedPolicyName}</td>
                      <td className="py-2.5 px-3 text-right font-mono font-bold">{row.earnedLeave}d</td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                            row.status === 'ready'
                              ? 'bg-emerald-50 text-emerald-700'
                              : row.status === 'already_initialized'
                              ? 'bg-slate-100 text-slate-600'
                              : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="px-6 py-4 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsMigrationOpen(false)}
                className="px-4 py-2 text-xs text-slate-600 font-semibold"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={isBusy || !migrationPreviewRows.some((r) => r.status === 'ready')}
                data-testid="confirm-migration-btn"
                onClick={handleApplyMigration}
                className="px-4 py-2 text-xs bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-semibold disabled:opacity-50"
              >
                Apply Migration
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: YEAR-END EXPIRATION PREVIEW & CONFIRM ==================== */}
      {isExpirationOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 bg-amber-900 text-white flex items-center justify-between shrink-0">
              <div>
                <h3 className="font-bold text-sm">Year-End Unused Leave Expiration Preview</h3>
                <p className="text-[11px] text-amber-200">
                  Unused annual leave cannot carry forward. Next leave year opening balance is strictly 0.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsExpirationOpen(false)}
                className="text-amber-200 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 border-b border-slate-200 bg-slate-50 flex items-center gap-3 text-xs shrink-0">
              <label className="font-semibold text-slate-700">Previous Leave Year to Expire:</label>
              <select
                data-testid="expiration-year-select"
                value={expirationTargetYear}
                onChange={(e) => setExpirationTargetYear(e.target.value)}
                className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white font-mono font-bold"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    {yr}
                  </option>
                ))}
              </select>
            </div>
            <div className="overflow-y-auto flex-1 p-5">
              <table className="w-full text-left text-xs border-collapse" data-testid="expiration-preview-table">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600 uppercase text-[11px]">
                    <th className="py-2 px-3">Employee</th>
                    <th className="py-2 px-3">Previous Leave Year</th>
                    <th className="py-2 px-3 text-right">Remaining Balance</th>
                    <th className="py-2 px-3 text-right">Days to Expire</th>
                    <th className="py-2 px-3">New Leave Year</th>
                    <th className="py-2 px-3 text-right">New Opening Balance (0)</th>
                    <th className="py-2 px-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expirationPreviewRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400">
                        No leave balances found for {expirationTargetYear}.
                      </td>
                    </tr>
                  ) : (
                    expirationPreviewRows.map((row) => (
                      <tr key={row.employeeId} data-testid={`expiration-preview-row-${row.employeeId}`}>
                        <td className="py-2.5 px-3 font-semibold">
                          {row.employeeName} ({row.employeeId})
                        </td>
                        <td className="py-2.5 px-3 font-mono">{row.previousLeaveYear}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {row.remainingBalance}d
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-rose-700">
                          {row.daysToExpire}d
                        </td>
                        <td className="py-2.5 px-3 font-mono">{row.newLeaveYear}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-slate-900">
                          {row.newOpeningBalance}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-block whitespace-nowrap px-2 py-0.5 rounded text-[11px] font-semibold ${
                              row.alreadyExpired
                                ? 'bg-slate-200 text-slate-700'
                                : 'bg-amber-50 text-amber-800 border border-amber-200'
                            }`}
                          >
                            {row.alreadyExpired ? 'Already Expired' : 'Ready to Expire'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="px-6 py-4 border-t border-slate-200 flex items-center justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsExpirationOpen(false)}
                className="px-4 py-2 text-xs text-slate-600 font-semibold"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={isBusy || !expirationPreviewRows.some((r) => !r.alreadyExpired)}
                data-testid="confirm-expiration-btn"
                onClick={handleConfirmExpiration}
                className="px-5 py-2 text-xs bg-amber-700 hover:bg-amber-800 text-white rounded-lg font-semibold disabled:opacity-50"
              >
                {isBusy ? 'Processing...' : 'Confirm Year-End Expiration'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: CREATE / EDIT ANNUAL LEAVE POLICY ==================== */}
      {policyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between shrink-0">
              <h3 className="font-bold text-sm">
                {policyModal.editingPolicyId ? 'Edit Annual Leave Policy' : 'Create Annual Leave Policy'}
              </h3>
              <button
                type="button"
                onClick={() => setPolicyModal(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSavePolicy} className="p-6 space-y-4 text-xs overflow-y-auto flex-1">
              {policyModal.error && (
                <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-lg">
                  {policyModal.error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Policy Name *</label>
                  <input
                    type="text"
                    required
                    data-testid="policy-name-input"
                    value={policyModal.policyName}
                    onChange={(e) => setPolicyModal({ ...policyModal, policyName: e.target.value })}
                    placeholder="e.g. Standard Operations Policy"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Annual Entitlement Days *
                  </label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    required
                    data-testid="policy-entitlement-input"
                    value={policyModal.annualEntitlementDays}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, annualEntitlementDays: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description</label>
                <input
                  type="text"
                  value={policyModal.description}
                  onChange={(e) => setPolicyModal({ ...policyModal, description: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Accrual Method</label>
                  <select
                    value={policyModal.accrualMethod}
                    onChange={(e) =>
                      setPolicyModal({
                        ...policyModal,
                        accrualMethod: e.target.value as LeaveAccrualMethod,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="monthly_accrual">Monthly Accrual</option>
                    <option value="annual_allocation">Annual Allocation</option>
                    <option value="custom_schedule">Custom Schedule</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Accrual Frequency</label>
                  <select
                    value={policyModal.accrualFrequency}
                    onChange={(e) =>
                      setPolicyModal({
                        ...policyModal,
                        accrualFrequency: e.target.value as LeaveAccrualFrequency,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="monthly">Monthly</option>
                    <option value="yearly">Yearly</option>
                    <option value="quarterly">Quarterly</option>
                    <option value="custom">Custom / Milestone</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Eligibility Rule</label>
                  <select
                    value={policyModal.eligibilityStartRule}
                    onChange={(e) =>
                      setPolicyModal({
                        ...policyModal,
                        eligibilityStartRule: e.target.value as LeaveEligibilityStartRule,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="after_waiting_period">After Waiting Period</option>
                    <option value="hire_date">From Hire Date</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Wait Months</label>
                  <input
                    type="number"
                    min="0"
                    value={policyModal.waitingPeriodMonths}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, waitingPeriodMonths: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Wait Days</label>
                  <input
                    type="number"
                    min="0"
                    value={policyModal.waitingPeriodDays}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, waitingPeriodDays: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Proration</label>
                  <select
                    value={policyModal.prorationRule}
                    onChange={(e) =>
                      setPolicyModal({
                        ...policyModal,
                        prorationRule: e.target.value as LeaveProrationRule,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="calendar_days">Calendar Days</option>
                    <option value="monthly_prorate">Monthly Prorate</option>
                    <option value="none">None</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Rounding</label>
                  <select
                    value={policyModal.roundingRule}
                    onChange={(e) =>
                      setPolicyModal({
                        ...policyModal,
                        roundingRule: e.target.value as LeaveRoundingRule,
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="nearest_half">Nearest 0.5 Day</option>
                    <option value="floor_half">Floor 0.5 Day</option>
                    <option value="ceil_half">Ceil 0.5 Day</option>
                    <option value="nearest_whole">Nearest Whole</option>
                    <option value="floor_whole">Floor Whole</option>
                    <option value="none">Exact (2 decimals)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Year Start Month</label>
                  <input
                    type="number"
                    min="1"
                    max="12"
                    value={policyModal.leaveYearStartMonth}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, leaveYearStartMonth: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Year Start Day</label>
                  <input
                    type="number"
                    min="1"
                    max="31"
                    value={policyModal.leaveYearStartDay}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, leaveYearStartDay: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Effective Date</label>
                  <input
                    type="date"
                    value={policyModal.effectiveDate}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, effectiveDate: e.target.value })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={policyModal.status}
                    onChange={(e) =>
                      setPolicyModal({
                        ...policyModal,
                        status: e.target.value as 'active' | 'inactive',
                      })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Applicable Groups (comma separated)
                  </label>
                  <input
                    type="text"
                    value={policyModal.applicableGroupsText}
                    onChange={(e) =>
                      setPolicyModal({ ...policyModal, applicableGroupsText: e.target.value })
                    }
                    placeholder="e.g. Operations, Head Office"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Carry-Forward Setting
                  </label>
                  <input
                    type="text"
                    readOnly
                    value="Disabled (Unused Annual Leave Expires at Year-End)"
                    className="w-full px-3 py-2 border border-slate-200 bg-slate-100 text-rose-800 font-semibold rounded-lg"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setPolicyModal(null)}
                  className="px-4 py-2 text-slate-600 font-semibold"
                >
                  {t.cancel}
                </button>
                <button
                  type="submit"
                  disabled={isBusy}
                  data-testid="save-leave-policy-btn"
                  className="px-5 py-2 bg-blue-700 hover:bg-blue-800 text-white rounded-lg font-semibold disabled:opacity-50"
                >
                  {isBusy ? 'Saving...' : 'Save Policy'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
