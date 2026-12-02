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
