import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import {
  getPayrollRecordFromFirestore,
  getPayrollRecordsByMonthFromFirestore,
  getAllPayrollRecordsFromFirestore,
  getEmployeesFromFirestore,
  savePayrollRecordToFirestore,
  saveEmployeeToFirestore,
} from './serverFirestore';
import { getPayrollRecordByExactId } from '../../server';
import { Employee, PayrollRecord } from '../types';

const DATA_DIR = path.join(process.cwd(), '.data');
const RECORDS_CACHE_FILE = path.join(DATA_DIR, 'payroll_records_cache.json');
const EMPLOYEES_CACHE_FILE = path.join(DATA_DIR, 'employees_cache.json');

function snapshotFile(filePath: string): string | null {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : null;
}

function restoreFile(filePath: string, content: string | null): void {
  if (content === null) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } else {
    fs.writeFileSync(filePath, content, 'utf-8');
  }
}

test('unauthenticated serverFirestore reads never issue HTTP requests to protected collections', async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;

  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('Unexpected unauthenticated Firestore REST call');
  }) as typeof fetch;

  try {
    const rec = await getPayrollRecordFromFirestore('2027-01_444');
    const byExact = await getPayrollRecordByExactId('2027-01_444');
    const monthRecs = await getPayrollRecordsByMonthFromFirestore('2027-01');
    const allRecs = await getAllPayrollRecordsFromFirestore();
    const emps = await getEmployeesFromFirestore();

    assert.equal(fetchCalls, 0, 'Expected zero Firestore REST calls without an idToken');
    assert.ok(rec === null || rec.payrollRecordId === '2027-01_444');
    assert.ok(byExact === null || byExact.payrollRecordId === '2027-01_444');
    assert.ok(Array.isArray(monthRecs));
    assert.ok(Array.isArray(allRecs));
    assert.ok(Array.isArray(emps));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unauthenticated serverFirestore writes update local cache without triggering HTTP 403', async () => {
  const originalFetch = globalThis.fetch;
  const origRecords = snapshotFile(RECORDS_CACHE_FILE);
  const origEmployees = snapshotFile(EMPLOYEES_CACHE_FILE);
  let fetchCalls = 0;

  globalThis.fetch = (async () => {
    fetchCalls++;
    throw new Error('Unexpected unauthenticated Firestore REST write');
  }) as typeof fetch;

  try {
    const testRecord: PayrollRecord = {
      id: '2027-01_444',
      payrollRecordId: '2027-01_444',
      employeeId: '444',
      payrollMonth: '2027-01',
      employeeName: 'Test Staff',
      position: 'Driver',
      department: 'Driver',
      telegramChatId: '999888777',
      netSalary: 450,
      salaryFields: { 基本薪资: 450 },
      messageStatus: 'not_sent',
      confirmationStatus: 'pending',
      createdDate: '2027-01-25T00:00:00.000Z',
      updatedDate: '2027-01-25T00:00:00.000Z',
    };
    const testEmp: Employee = {
      id: 'emp_444',
      employeeId: '444',
      employeeName: 'Test Staff',
      position: 'Driver',
      department: 'Driver',
      telegramUsername: '@test_staff',
      telegramChatId: '999888777',
      abaAccount: '000123456',
      abaAccountName: 'Test Staff',
      status: 'active',
      createdDate: '2027-01-01T00:00:00.000Z',
      updatedDate: '2027-01-01T00:00:00.000Z',
    };

    const savedRec = await savePayrollRecordToFirestore(testRecord);
    const savedEmp = await saveEmployeeToFirestore(testEmp);
    assert.equal(savedRec, false);
    assert.equal(savedEmp, false);
    assert.equal(fetchCalls, 0);

    const fetched = await getPayrollRecordByExactId('2027-01_444');
    assert.equal(fetched?.payrollRecordId, '2027-01_444');
    assert.equal(fetched?.netSalary, 450);
  } finally {
    globalThis.fetch = originalFetch;
    restoreFile(RECORDS_CACHE_FILE, origRecords);
    restoreFile(EMPLOYEES_CACHE_FILE, origEmployees);
  }
});

test('getAllPayrollRecordsFromFirestore uses POST :runQuery with Bearer token and caches all months', async () => {
  const originalFetch = globalThis.fetch;
  const origRecords = snapshotFile(RECORDS_CACHE_FILE);
  const seenRequests: Array<{ url: string; method: string; auth: string }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers || {}) as Record<string, string>;
    seenRequests.push({
      url,
      method: String(init?.method || 'GET').toUpperCase(),
      auth: headers.Authorization || '',
    });

    return new Response(
      JSON.stringify([
        {
          document: {
            name: 'projects/p/databases/d/documents/payrollRecords/2026-12_100',
            fields: {
              payrollRecordId: { stringValue: '2026-12_100' },
              payrollMonth: { stringValue: '2026-12' },
              employeeId: { stringValue: '100' },
              employeeName: { stringValue: 'Alice' },
              netSalary: { doubleValue: 500 },
            },
          },
        },
        {
          document: {
            name: 'projects/p/databases/d/documents/payrollRecords/2027-01_444',
            fields: {
              payrollRecordId: { stringValue: '2027-01_444' },
              payrollMonth: { stringValue: '2027-01' },
              employeeId: { stringValue: '444' },
              employeeName: { stringValue: 'Bob' },
              netSalary: { doubleValue: 620.5 },
            },
          },
        },
      ]),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }) as typeof fetch;

  try {
    const all = await getAllPayrollRecordsFromFirestore('verified-admin-token');
    assert.equal(seenRequests.length, 1);
    assert.equal(seenRequests[0].method, 'POST');
    assert.ok(seenRequests[0].url.endsWith(':runQuery'));
    assert.equal(seenRequests[0].auth, 'Bearer verified-admin-token');
    assert.equal(all.length, 2);
    assert.ok(all.some((r) => r.payrollRecordId === '2027-01_444' && r.netSalary === 620.5));

    // Subsequent unauthenticated Telegram lookup resolves 2027-01_444 from server disk cache
    const cachedHit = await getPayrollRecordByExactId('2027-01_444');
    assert.equal(cachedHit?.payrollRecordId, '2027-01_444');
    assert.equal(cachedHit?.employeeName, 'Bob');
    assert.equal(seenRequests.length, 1, 'Cache hit should not trigger another Firestore REST request');
  } finally {
    globalThis.fetch = originalFetch;
    restoreFile(RECORDS_CACHE_FILE, origRecords);
  }
});

test('hasTaxSettingsPermission & /api/tax-settings handlers enforce RBAC strictly', async () => {
  const { hasTaxSettingsPermission, evaluateVerifiedAdminIdentity } = await import('./serverFirestore');
  const { processTaxSettingsGet, processTaxSettingsSave } = await import('../../server');
  const { DEFAULT_PAYROLL_TAX_SETTINGS } = await import('../utils/payrollTaxEngine');

  assert.equal(hasTaxSettingsPermission({ isAuthorized: false, role: 'superadmin', permissions: ['tax_settings'] }), false);
  assert.equal(hasTaxSettingsPermission({ isAuthorized: true, role: 'superadmin', permissions: [] }), true);
  assert.equal(hasTaxSettingsPermission({ isAuthorized: true, role: 'hr_manager', permissions: ['payroll'] }), false);
  assert.equal(hasTaxSettingsPermission({ isAuthorized: true, role: 'hr_manager', permissions: ['payroll', 'tax_settings'] }), true);
  assert.equal(hasTaxSettingsPermission({ isAuthorized: true, role: 'viewer', permissions: ['tax_settings'] }), false);

  // Unauthenticated -> 401
  const unauthGet = await processTaxSettingsGet({
    isAuthorized: false,
    email: '',
    role: null,
    permissions: [],
  });
  assert.equal(unauthGet.status, 401);

  // Unauthorized hr_manager without tax_settings -> 403 on GET & POST
  const deniedAuth = {
    isAuthorized: true,
    email: 'hr@company.com',
    role: 'hr_manager' as const,
    permissions: ['employees', 'payroll'],
    idToken: 'tok_hr',
  };
  const deniedGet = await processTaxSettingsGet(deniedAuth);
  assert.equal(deniedGet.status, 403);
  const deniedPost = await processTaxSettingsSave(deniedAuth, DEFAULT_PAYROLL_TAX_SETTINGS);
  assert.equal(deniedPost.status, 403);

  // Viewer -> 403 even if tax_settings somehow attached
  const viewerPost = await processTaxSettingsSave(
    {
      isAuthorized: true,
      email: 'viewer@company.com',
      role: 'viewer',
      permissions: ['tax_settings'],
      idToken: 'tok_viewer',
    },
    DEFAULT_PAYROLL_TAX_SETTINGS
  );
  assert.equal(viewerPost.status, 403);

  // Authorized hr_manager WITH tax_settings -> invalid payload 400, valid payload 200
  const grantedAuth = {
    isAuthorized: true,
    email: 'taxmgr@company.com',
    role: 'hr_manager' as const,
    permissions: ['payroll', 'tax_settings'],
    idToken: 'tok_taxmgr',
  };
  const invalidPost = await processTaxSettingsSave(grantedAuth, {
    ...DEFAULT_PAYROLL_TAX_SETTINGS,
    exchangeRateKhr: -5,
  });
  assert.equal(invalidPost.status, 400);

  let auditSaved = false;
  const okPost = await processTaxSettingsSave(
    grantedAuth,
    { ...DEFAULT_PAYROLL_TAX_SETTINGS, exchangeRateKhr: 4100 },
    {
      saveTaxSettings: async (s) => s,
      saveAuditLog: async () => {
        auditSaved = true;
        return true;
      },
    }
  );
  assert.equal(okPost.status, 200);
  assert.equal(okPost.body.settings.exchangeRateKhr, 4100);
  assert.equal(auditSaved, true);

  // Super Admin always retains access
  const superGet = await processTaxSettingsGet(
    {
      isAuthorized: true,
      email: 'tttaaa220011@gmail.com',
      role: 'superadmin',
      permissions: [],
      idToken: 'tok_super',
    },
    { getTaxSettings: async () => DEFAULT_PAYROLL_TAX_SETTINGS }
  );
  assert.equal(superGet.status, 200);

  // evaluateVerifiedAdminIdentity: Super Admin-created password admin succeeds without email_verified
  const provisionedResult = await evaluateVerifiedAdminIdentity({
    uid: 'uid_new_admin',
    email: 'new.admin@company.com',
    emailVerified: false,
    signInProvider: 'password',
    idToken: 'tok_new',
    lookupAdmin: async () => ({
      id: 'new.admin@company.com',
      email: 'new.admin@company.com',
      role: 'hr_manager',
      status: 'active',
      skipEmailVerification: true,
      createdBySuperAdmin: true,
      permissions: ['employees', 'payroll', 'tax_settings'],
    }),
  });
  assert.equal(provisionedResult.isAuthorized, true);
  assert.equal(provisionedResult.role, 'hr_manager');
  assert.ok(provisionedResult.permissions.includes('tax_settings'));

  // Non-provisioned unverified password user is rejected
  await assert.rejects(
    evaluateVerifiedAdminIdentity({
      uid: 'uid_self',
      email: 'self@company.com',
      emailVerified: false,
      signInProvider: 'password',
      idToken: 'tok_self',
      lookupAdmin: async () => ({
        id: 'self@company.com',
        email: 'self@company.com',
        role: 'hr_manager',
        status: 'active',
      }),
    }),
    /verified email/i
  );

  // Unverified Google provider cannot bypass verification even if skipEmailVerification=true
  await assert.rejects(
    evaluateVerifiedAdminIdentity({
      uid: 'uid_google',
      email: 'g@company.com',
      emailVerified: false,
      signInProvider: 'google.com',
      idToken: 'tok_g',
      lookupAdmin: async () => ({
        id: 'g@company.com',
        email: 'g@company.com',
        role: 'hr_manager',
        status: 'active',
        skipEmailVerification: true,
      }),
    }),
    /verified email/i
  );

  // Disabled provisioned admin is rejected immediately
  await assert.rejects(
    evaluateVerifiedAdminIdentity({
      uid: 'uid_disabled',
      email: 'disabled@company.com',
      emailVerified: false,
      signInProvider: 'password',
      idToken: 'tok_disabled',
      lookupAdmin: async () => ({
        id: 'disabled@company.com',
        email: 'disabled@company.com',
        role: 'hr_manager',
        status: 'disabled',
        skipEmailVerification: true,
      }),
    }),
    /disabled/i
  );
});

