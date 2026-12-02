import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterEmployeesByQuery,
  formatEmployeeSearchOption,
  getAddedEmployeeIdsForMonth,
  getAlreadyAddedTooltipText,
  isEmployeeAddedInMonth,
  removeSelectedEmployeeId,
  toggleSelectedEmployeeId,
  validateNewPayrollRecordBatch,
} from './employeeSearch';
import {
  resolveCmsAccessUrl,
  isPrivateAiStudioDevOrAuthBridgeHost,
  buildAdminLoginUrl,
  deriveSharedAiStudioUrl,
  validatePublicCmsUrlInput,
  isAdminLoginPath,
  classifyCmsUrlProbeResult,
} from './cmsUrl';
import { getApiUrl } from './apiClient';
import { Employee, PayrollRecord } from '../types';
import { processPayrollRecordCreate, PayrollRecordCreateDeps } from '../../server';

const SAMPLE_EMPLOYEES: Employee[] = [
  {
    employeeId: 'EMP001',
    employeeName: 'Sokha Meng (សុខា)',
    position: 'Senior Software Engineer',
    department: 'Engineering',
    telegramUsername: '@sokha_dev',
    telegramChatId: '542109876',
    abaAccount: '001234567',
    abaAccountName: 'SOKHA MENG',
    status: 'active',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  },
  {
    employeeId: 'EMP002',
    employeeName: 'Li Wei (李伟)',
    position: 'Product Designer',
    department: 'Product & Design',
    telegramUsername: '@liwei_design',
    telegramChatId: '681245789',
    abaAccount: '002987654',
    abaAccountName: 'LI WEI',
    status: 'active',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  },
  {
    employeeId: 'EMP015',
    employeeName: 'Channary Touch (ចាន់ណារី)',
    position: 'Senior Accountant',
    department: 'Finance',
    telegramUsername: '@channary_fin',
    telegramChatId: '772391045',
    abaAccount: '003456789',
    abaAccountName: 'CHANNARY TOUCH',
    status: 'active',
    createdDate: '2026-11-01T00:00:00.000Z',
    updatedDate: '2026-11-01T00:00:00.000Z',
  },
];

test('filterEmployeesByQuery matches English, Khmer, Chinese names, partial IDs, and positions', () => {
  assert.strictEqual(filterEmployeesByQuery(SAMPLE_EMPLOYEES, '').length, 3);

  // Case-insensitive English name
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, 'sokha').map((e) => e.employeeId),
    ['EMP001']
  );

  // Partial Employee ID (case-insensitive)
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, '015').map((e) => e.employeeId),
    ['EMP015']
  );
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, 'emp00').map((e) => e.employeeId),
    ['EMP001', 'EMP002']
  );

  // Position search
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, 'designer').map((e) => e.employeeId),
    ['EMP002']
  );
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, 'senior').map((e) => e.employeeId),
    ['EMP001', 'EMP015']
  );

  // Chinese & Khmer Unicode search
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, '李伟').map((e) => e.employeeId),
    ['EMP002']
  );
  assert.deepStrictEqual(
    filterEmployeesByQuery(SAMPLE_EMPLOYEES, 'សុខា').map((e) => e.employeeId),
    ['EMP001']
  );

  // Non-matching query returns empty array
  assert.deepStrictEqual(filterEmployeesByQuery(SAMPLE_EMPLOYEES, 'NON_EXISTENT_XYZ'), []);
});

test('formatEmployeeSearchOption produces exact required display format', () => {
  assert.strictEqual(
    formatEmployeeSearchOption(SAMPLE_EMPLOYEES[0]),
    'EMP001 - Sokha Meng (សុខា) (Senior Software Engineer)'
  );
});

test('resolveCmsAccessUrl rejects AI Studio dev/auth-bridge URLs and returns independent public URL or unavailable state', () => {
  // 1. Explicit Firebase Hosting / custom domain PUBLIC_CMS_URL wins over dev host
  const fromPublicEnv = resolveCmsAccessUrl({
    publicCmsUrlEnv: 'https://gen-lang-client-0948879103.web.app/',
    sharedAppUrlEnv: 'https://ais-pre-example.asia-northeast1.run.app',
    appUrlEnv: 'https://ais-dev-duk336bzdqebhx4lxtv5wq-159522277263.asia-northeast1.run.app',
    requestProtocol: 'https',
    requestHost: 'ais-dev-duk336bzdqebhx4lxtv5wq-159522277263.asia-northeast1.run.app',
  });
  assert.strictEqual(fromPublicEnv.available, true);
  assert.strictEqual(fromPublicEnv.url, 'https://gen-lang-client-0948879103.web.app');
  assert.strictEqual(fromPublicEnv.source, 'public_env');

  // 2. Live public request host (Firebase Hosting or non-dev Cloud Run)
  const fromLiveHost = resolveCmsAccessUrl({
    sharedAppUrlEnv: undefined,
    appUrlEnv: 'https://ais-dev-example.asia-northeast1.run.app',
    requestProtocol: 'https',
    requestHost: 'ais-pre-custom.asia-northeast1.run.app',
  });
  assert.strictEqual(fromLiveHost.available, true);
  assert.strictEqual(fromLiveHost.url, 'https://ais-pre-custom.asia-northeast1.run.app');
  assert.strictEqual(fromLiveHost.source, 'request_host');

  // 3. Rejects ais-dev-*.run.app and aistudio.google.com because external admins hit Google 403
  const devPreviewOnly = resolveCmsAccessUrl({
    publicCmsUrlEnv: undefined,
    sharedAppUrlEnv: undefined,
    appUrlEnv: 'https://ais-dev-duk336bzdqebhx4lxtv5wq-159522277263.asia-northeast1.run.app',
    requestProtocol: 'https',
    requestHost: 'ais-dev-duk336bzdqebhx4lxtv5wq-159522277263.asia-northeast1.run.app',
  });
  assert.strictEqual(devPreviewOnly.available, false);
  assert.strictEqual(devPreviewOnly.url, null);
  assert.strictEqual(devPreviewOnly.source, 'unavailable');
  assert.ok(devPreviewOnly.message?.includes('403'));

  // 4. Localhost-only returns unavailable
  const localOnly = resolveCmsAccessUrl({
    sharedAppUrlEnv: undefined,
    appUrlEnv: 'MY_APP_URL',
    requestProtocol: 'http',
    requestHost: 'localhost:3000',
  });
  assert.strictEqual(localOnly.available, false);
  assert.strictEqual(localOnly.url, null);
  assert.ok(localOnly.message && localOnly.message.length > 0);

  // 5. Helper sanity checks
  assert.strictEqual(isPrivateAiStudioDevOrAuthBridgeHost('aistudio.google.com'), true);
  assert.strictEqual(isPrivateAiStudioDevOrAuthBridgeHost('ais-dev-duk336bzdqebhx4lxtv5wq-159522277263.asia-northeast1.run.app'), true);
  assert.strictEqual(isPrivateAiStudioDevOrAuthBridgeHost('gen-lang-client-0948879103.web.app'), false);
  assert.strictEqual(getApiUrl('/api/system/access-url'), '/api/system/access-url');
});

test('buildAdminLoginUrl, isAdminLoginPath, deriveSharedAiStudioUrl, and validatePublicCmsUrlInput behave accurately', () => {
  // Standard domains get the clean /pwpayroll login path
  assert.strictEqual(buildAdminLoginUrl('https://hr.company.com/'), 'https://hr.company.com/pwpayroll');
  assert.strictEqual(buildAdminLoginUrl('https://hr.company.com/login'), 'https://hr.company.com/pwpayroll');
  assert.strictEqual(
    buildAdminLoginUrl('https://gen-lang-client-0948879103.web.app'),
    'https://gen-lang-client-0948879103.web.app/pwpayroll'
  );
  assert.strictEqual(buildAdminLoginUrl(''), '');

  // Domains that already include pwpayroll stay shortest possible (no redundant /pwpayroll suffix)
  assert.strictEqual(buildAdminLoginUrl('https://pwpayroll.web.app'), 'https://pwpayroll.web.app');
  assert.strictEqual(buildAdminLoginUrl('https://pwpayroll.web.app/pwpayroll'), 'https://pwpayroll.web.app');
  assert.strictEqual(buildAdminLoginUrl('https://pwpayroll.com/login'), 'https://pwpayroll.com');

  // Custom short links preserve their exact alias path
  assert.strictEqual(buildAdminLoginUrl('https://tinyurl.com/pwpayroll'), 'https://tinyurl.com/pwpayroll');
  assert.strictEqual(buildAdminLoginUrl('https://bit.ly/pwpayroll/'), 'https://bit.ly/pwpayroll');

  // Recognized login paths (/pwpayroll and backward-compatible /login)
  assert.strictEqual(isAdminLoginPath('/pwpayroll'), true);
  assert.strictEqual(isAdminLoginPath('/pwpayroll/'), true);
  assert.strictEqual(isAdminLoginPath('/PWPAYROLL'), true);
  assert.strictEqual(isAdminLoginPath('/login'), true);
  assert.strictEqual(isAdminLoginPath('/login/'), true);
  assert.strictEqual(isAdminLoginPath('/'), false);
  assert.strictEqual(isAdminLoginPath('/employees'), false);

  // resolveCmsAccessUrl preserves saved custom short links
  const fromShortLink = resolveCmsAccessUrl({
    publicCmsUrlEnv: 'https://tinyurl.com/pwpayroll',
    requestProtocol: 'http',
    requestHost: 'localhost:3000',
  });
  assert.strictEqual(fromShortLink.available, true);
  assert.strictEqual(fromShortLink.url, 'https://tinyurl.com/pwpayroll');
  assert.strictEqual(buildAdminLoginUrl(fromShortLink.url || ''), 'https://tinyurl.com/pwpayroll');

  assert.strictEqual(
    deriveSharedAiStudioUrl('https://ais-dev-xib7ivffybsetpjldlnkzx-381483624148.asia-east1.run.app'),
    'https://ais-pre-xib7ivffybsetpjldlnkzx-381483624148.asia-east1.run.app'
  );
  assert.strictEqual(deriveSharedAiStudioUrl('https://hr.company.com'), null);

  assert.deepStrictEqual(validatePublicCmsUrlInput('hr.company.com/login'), {
    valid: true,
    normalizedOrigin: 'https://hr.company.com',
    normalizedUrl: 'https://hr.company.com',
  });
  assert.deepStrictEqual(validatePublicCmsUrlInput('pwpayroll.web.app'), {
    valid: true,
    normalizedOrigin: 'https://pwpayroll.web.app',
    normalizedUrl: 'https://pwpayroll.web.app',
  });
  assert.deepStrictEqual(validatePublicCmsUrlInput('tinyurl.com/pwpayroll'), {
    valid: true,
    normalizedOrigin: 'https://tinyurl.com',
    normalizedUrl: 'https://tinyurl.com/pwpayroll',
  });
  assert.strictEqual(validatePublicCmsUrlInput('https://localhost:3000').valid, false);
  assert.strictEqual(
    validatePublicCmsUrlInput('https://ais-dev-xib7ivffybsetpjldlnkzx-381483624148.asia-east1.run.app').valid,
    false
  );
  assert.strictEqual(
    validatePublicCmsUrlInput('https://ais-pre-xib7ivffybsetpjldlnkzx-381483624148.asia-east1.run.app').valid,
    true
  );
});

test('classifyCmsUrlProbeResult catches Firebase Site Not Found, AI Studio auth redirects, and verifies live URLs', () => {
  const firebaseNotFound = classifyCmsUrlProbeResult({
    httpStatus: 404,
    bodySnippet: '<!doctype html><title>Site Not Found</title>You haven\'t deployed an app yet.',
  });
  assert.strictEqual(firebaseNotFound.reachable, false);
  assert.strictEqual(firebaseNotFound.status, 'site_not_found');

  const cloudRun404 = classifyCmsUrlProbeResult({
    httpStatus: 404,
    bodySnippet: '<html><title>404 Page not found</title></html>',
  });
  assert.strictEqual(cloudRun404.reachable, false);
  assert.strictEqual(cloudRun404.status, 'site_not_found');

  const devCookieRedirect = classifyCmsUrlProbeResult({
    httpStatus: 302,
    location: '/__cookie_check.html?return_url=https://ais-dev-example.run.app/',
  });
  assert.strictEqual(devCookieRedirect.reachable, false);
  assert.strictEqual(devCookieRedirect.status, 'auth_redirect');

  const shortToDevRedirect = classifyCmsUrlProbeResult({
    httpStatus: 301,
    location: 'https://ais-dev-abc123.asia-northeast1.run.app/pwpayroll',
  });
  assert.strictEqual(shortToDevRedirect.reachable, false);
  assert.strictEqual(shortToDevRedirect.status, 'auth_redirect');

  const publicShortRedirect = classifyCmsUrlProbeResult({
    httpStatus: 301,
    location: 'https://pwpayroll.web.app',
  });
  assert.strictEqual(publicShortRedirect.reachable, true);
  assert.strictEqual(publicShortRedirect.status, 'live_redirect');

  const liveSpa = classifyCmsUrlProbeResult({
    httpStatus: 200,
    bodySnippet: '<!doctype html><html><head><title>HR Salary CMS</title></head><body><div id="root"></div></body></html>',
  });
  assert.strictEqual(liveSpa.reachable, true);
  assert.strictEqual(liveSpa.status, 'live');

  const aiStudioShareRedirect = classifyCmsUrlProbeResult({
    httpStatus: 301,
    location: 'https://aistudio.google.com/apps/d17faee9-4b61-42b8-8157-b7c232750657',
  });
  assert.strictEqual(aiStudioShareRedirect.reachable, true);
  assert.strictEqual(aiStudioShareRedirect.status, 'live_redirect');

  assert.strictEqual(
    buildAdminLoginUrl('https://ai.studio/apps/d17faee9-4b61-42b8-8157-b7c232750657'),
    'https://ai.studio/apps/d17faee9-4b61-42b8-8157-b7c232750657'
  );
  assert.strictEqual(
    validatePublicCmsUrlInput('https://ai.studio/apps/d17faee9-4b61-42b8-8157-b7c232750657').valid,
    true
  );

  const netErr = classifyCmsUrlProbeResult({
    networkError: 'ENOTFOUND',
  });
  assert.strictEqual(netErr.reachable, false);
  assert.strictEqual(netErr.status, 'unreachable');
});

function buildSamplePayrollRecord(
  employeeId: string,
  payrollMonth: string,
  netSalary = 1200
): PayrollRecord {
  const id = `${payrollMonth}_${employeeId}`;
  return {
    id,
    payrollRecordId: id,
    employeeId,
    payrollMonth,
    employeeName: `Employee ${employeeId}`,
    position: 'Staff',
    department: 'Operations',
    telegramChatId: '',
    telegramBindingStatus: 'not_registered',
    netSalary,
    salaryFields: { 'Basic Salary': netSalary, 'Net Salary': netSalary },
    messageStatus: 'not_sent',
    confirmationStatus: 'pending',
    createdDate: '2027-01-01T00:00:00.000Z',
    updatedDate: '2027-01-01T00:00:00.000Z',
  };
}

test('Add Salary Record selection state: disabled per month, multi-select, and localized hover tooltip', () => {
  const existingRecords = [
    buildSamplePayrollRecord('EMP001', '2027-01', 1500),
    buildSamplePayrollRecord('EMP015', '2027-02', 1800),
  ];

  // Scenario 1, 2 & 6: Month scoping — EMP001 is disabled in 2027-01, NOT in 2027-02; EMP015 is available in 2027-01
  const addedJan = getAddedEmployeeIdsForMonth(existingRecords, '2027-01');
  assert.strictEqual(isEmployeeAddedInMonth('EMP001', addedJan), true);
  assert.strictEqual(isEmployeeAddedInMonth('emp001', addedJan), true);
  assert.strictEqual(isEmployeeAddedInMonth('EMP002', addedJan), false);
  assert.strictEqual(isEmployeeAddedInMonth('EMP015', addedJan), false);

  const addedFeb = getAddedEmployeeIdsForMonth(existingRecords, '2027-02');
  assert.strictEqual(isEmployeeAddedInMonth('EMP001', addedFeb), false);
  assert.strictEqual(isEmployeeAddedInMonth('EMP015', addedFeb), true);

  // Scenario 3: Hover tooltip text matches exact EN & ZH requirements
  assert.strictEqual(
    getAlreadyAddedTooltipText('en'),
    "Already added to this month's payroll."
  );
  assert.strictEqual(
    getAlreadyAddedTooltipText('zh'),
    '该员工已添加到本月工资列表。'
  );

  // Scenario 4 & 5: Clicking disabled employee is ignored; multiple available employees can be selected & removed
  let selected: string[] = [];
  selected = toggleSelectedEmployeeId(selected, 'EMP001', addedJan);
  assert.deepStrictEqual(selected, []); // disabled employee ignored

  selected = toggleSelectedEmployeeId(selected, 'EMP002', addedJan);
  selected = toggleSelectedEmployeeId(selected, 'EMP015', addedJan);
  assert.deepStrictEqual(selected, ['EMP002', 'EMP015']);

  // Still ignores disabled employee while preserving existing multi-selection
  selected = toggleSelectedEmployeeId(selected, 'EMP001', addedJan);
  assert.deepStrictEqual(selected, ['EMP002', 'EMP015']);

  // Removing one selected employee keeps the other
  selected = removeSelectedEmployeeId(selected, 'EMP002');
  assert.deepStrictEqual(selected, ['EMP015']);

  // Re-adding EMP002 works; toggling EMP015 off removes it
  selected = toggleSelectedEmployeeId(selected, 'EMP002', addedJan);
  selected = toggleSelectedEmployeeId(selected, 'EMP015', addedJan);
  assert.deepStrictEqual(selected, ['EMP002']);

  // Scenario 7: Frontend batch duplicate validation blocks duplicate (Employee ID + Payroll Month)
  const blockedDup = validateNewPayrollRecordBatch(['EMP001', 'EMP002'], '2027-01', existingRecords, 'en');
  assert.strictEqual(blockedDup.valid, false);
  assert.deepStrictEqual(blockedDup.duplicateEmployeeIds, ['EMP001']);
  assert.ok(blockedDup.error?.includes('EMP001'));

  const validJanBatch = validateNewPayrollRecordBatch(['EMP002', 'EMP015'], '2027-01', existingRecords, 'en');
  assert.strictEqual(validJanBatch.valid, true);
  assert.deepStrictEqual(validJanBatch.uniqueEmployeeIds, ['EMP002', 'EMP015']);

  // Same employee EMP001 IS valid in 2027-02
  const validFebForEmp1 = validateNewPayrollRecordBatch(['EMP001'], '2027-02', existingRecords, 'en');
  assert.strictEqual(validFebForEmp1.valid, true);
});

test('Backend processPayrollRecordCreate prevents duplicate records, preserves existing data, and guards concurrent race conditions', async () => {
  const store = new Map<string, PayrollRecord>();
  const existingJan = buildSamplePayrollRecord('EMP001', '2027-01', 2500);
  store.set(existingJan.id!, existingJan);

  let auditLogs: string[] = [];
  let syncedTotals: { monthId: string; count: number; amount: number } | null = null;

  const createDeps = (artificialWriteDelayMs = 0): PayrollRecordCreateDeps => ({
    getExistingRecord: async (recordId) => store.get(recordId) || null,
    createRecordIfNotExists: async (record) => {
      if (artificialWriteDelayMs > 0) {
        await new Promise((r) => setTimeout(r, artificialWriteDelayMs));
      }
      const key = `${record.payrollMonth}_${record.employeeId}`;
      if (store.has(key)) {
        return { ok: false, alreadyExists: true, error: 'ALREADY_EXISTS' };
      }
      store.set(key, record);
      return { ok: true };
    },
    getMonthRecords: async (monthId) =>
      Array.from(store.values()).filter((r) => r.payrollMonth === monthId),
    syncMonthTotals: async (monthId, count, amount) => {
      syncedTotals = { monthId, count, amount };
      return true;
    },
    saveAuditLog: async (_action, details) => {
      auditLogs.push(details);
      return true;
    },
  });

  // Scenario 7: Reject duplicate (EMP001 + 2027-01) cleanly and NEVER overwrite existing $2500 record
  const dupAttempt = await processPayrollRecordCreate(
    {
      monthId: '2027-01',
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      records: [buildSamplePayrollRecord('EMP001', '2027-01', 9999)],
    },
    createDeps()
  );
  assert.strictEqual(dupAttempt.ok, false);
  assert.strictEqual(dupAttempt.status, 409);
  assert.deepStrictEqual(dupAttempt.duplicateEmployeeIds, ['EMP001']);
  assert.strictEqual(store.get('2027-01_EMP001')?.netSalary, 2500);

  // Scenario 4 & 9: Multi-employee create in 2027-01 succeeds for EMP002 & EMP015 and immediately marks them added
  const multiCreate = await processPayrollRecordCreate(
    {
      monthId: '2027-01',
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      records: [
        buildSamplePayrollRecord('EMP002', '2027-01', 1400),
        buildSamplePayrollRecord('EMP015', '2027-01', 1600),
      ],
    },
    createDeps()
  );
  assert.strictEqual(multiCreate.ok, true);
  assert.strictEqual(multiCreate.status, 200);
  assert.strictEqual(multiCreate.records?.length, 2);
  assert.deepStrictEqual(syncedTotals, { monthId: '2027-01', count: 3, amount: 5500 });
  assert.strictEqual(auditLogs.length, 1);

  const janAfterSave = getAddedEmployeeIdsForMonth(Array.from(store.values()), '2027-01');
  assert.strictEqual(isEmployeeAddedInMonth('EMP002', janAfterSave), true);
  assert.strictEqual(isEmployeeAddedInMonth('EMP015', janAfterSave), true);

  // Scenario 6: Same employee EMP001 can be added cleanly to a DIFFERENT month (2027-02)
  const febCreate = await processPayrollRecordCreate(
    {
      monthId: '2027-02',
      adminEmail: 'hr@primeway.com',
      role: 'hr_manager',
      permissions: ['payroll'],
      records: [buildSamplePayrollRecord('EMP001', '2027-02', 2600)],
    },
    createDeps()
  );
  assert.strictEqual(febCreate.ok, true);
  assert.strictEqual(store.get('2027-02_EMP001')?.netSalary, 2600);
  assert.strictEqual(store.get('2027-01_EMP001')?.netSalary, 2500);

  // Scenario 8: Concurrent race condition — two Admins simultaneously adding EMP099 to 2027-01
  const [race1, race2] = await Promise.all([
    processPayrollRecordCreate(
      {
        monthId: '2027-01',
        adminEmail: 'admin1@primeway.com',
        role: 'hr_manager',
        permissions: ['payroll'],
        records: [buildSamplePayrollRecord('EMP099', '2027-01', 1111)],
      },
      createDeps(40)
    ),
    processPayrollRecordCreate(
      {
        monthId: '2027-01',
        adminEmail: 'admin2@primeway.com',
        role: 'hr_manager',
        permissions: ['payroll'],
        records: [buildSamplePayrollRecord('EMP099', '2027-01', 2222)],
      },
      createDeps(40)
    ),
  ]);

  const succeeded = [race1, race2].filter((r) => r.ok);
  const rejected = [race1, race2].filter((r) => !r.ok);
  assert.strictEqual(succeeded.length, 1);
  assert.strictEqual(rejected.length, 1);
  assert.strictEqual(rejected[0].status, 409);
  assert.strictEqual(store.get('2027-01_EMP099')?.netSalary, 1111); // first write preserved, never overwritten
});

