import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_EMPLOYEE_FIRESTORE_FIELDS,
  buildCleanEmployeeCreatePayload,
  buildCleanEmployeeUpdatePayload,
  extractUserFriendlyFirestoreError,
  isValidIsoCalendarDate,
  sanitizeLeavePolicyForFirestore,
} from './employeePayload';
import { AnnualLeavePolicy } from '../types';

test('1. Employee update payload strips undefined values, authInfo, and Firebase Auth User objects', () => {
  const maliciousInput = {
    employeeId: ' emp001 ',
    employeeName: ' Sokha Meng ',
    idNumber: 'KHM-9988',
    position: 'Driver Lead',
    department: 'Operations',
    telegramUsername: '@sokha',
    telegramChatId: '542109876',
    abaAccount: '001 234 567',
    abaAccountName: 'sokha meng',
    status: 'active',
    employmentStartDate: undefined,
    employeeGroup: undefined,
    annualLeavePolicyId: undefined,
    annualLeavePolicyName: undefined,
    leavePolicyEffectiveDate: undefined,
    // Simulated accidental auth/User properties that MUST NEVER enter Firestore updateDoc()
    authInfo: { userId: 'uid_123', email: 'admin@primeway.com' },
    currentUser: { uid: 'uid_123', getIdToken: () => 'secret' },
    stsTokenManager: { accessToken: 'secret-jwt' },
    extraJunk: { nested: undefined },
  };

  const { firestorePayload, localMergePayload } = buildCleanEmployeeUpdatePayload(
    maliciousInput,
    '2026-11-17T00:00:00.000Z',
    { adminEmail: 'admin@primeway.com' }
  );

  // Verify zero undefined values anywhere in firestorePayload
  for (const [key, val] of Object.entries(firestorePayload)) {
    assert.notEqual(val, undefined, `Field "${key}" must not be undefined`);
    assert.ok(
      (ALLOWED_EMPLOYEE_FIRESTORE_FIELDS as readonly string[]).includes(key),
      `Unexpected non-allowlisted field "${key}" leaked into Firestore payload`
    );
  }

  assert.equal('authInfo' in firestorePayload, false);
  assert.equal('currentUser' in firestorePayload, false);
  assert.equal('stsTokenManager' in firestorePayload, false);
  assert.equal('extraJunk' in firestorePayload, false);
  assert.equal('employmentStartDate' in firestorePayload, false);
  assert.equal('annualLeavePolicyId' in firestorePayload, false);

  assert.equal(firestorePayload.employeeId, 'EMP001');
  assert.equal(firestorePayload.employeeName, 'Sokha Meng');
  assert.equal(firestorePayload.abaAccountName, 'SOKHA MENG');
  assert.equal(firestorePayload.updatedBy, 'admin@primeway.com');
  assert.equal(localMergePayload.employeeId, 'EMP001');
});

test('2. Employee create payload omits undefined optional fields and preserves clean primitives', () => {
  const created = buildCleanEmployeeCreatePayload(
    {
      employeeId: 'emp099',
      employeeName: 'LY Mi',
      position: 'Logistics',
      telegramUsername: '@lymi',
      telegramChatId: '633957537',
      abaAccount: '43435',
      abaAccountName: 'ly mi',
      status: 'active',
      employmentStartDate: undefined,
      employeeGroup: undefined,
      annualLeavePolicyId: undefined,
      authInfo: { userId: 'leak' },
      updatedBy: 'xiao89031@gmail.com',
    },
    '2026-11-17T01:00:00.000Z',
    'emp_EMP099'
  );

  for (const [k, v] of Object.entries(created)) {
    assert.notEqual(v, undefined, `Created field "${k}" must never be undefined`);
  }
  assert.equal('authInfo' in (created as unknown as Record<string, unknown>), false);
  assert.equal(created.id, 'emp_EMP099');
  assert.equal(created.employeeId, 'EMP099');
  assert.equal(created.abaAccountName, 'LY MI');
  assert.equal(created.updatedBy, 'xiao89031@gmail.com');
});

test('3. Clearing optional fields uses deleteField sentinel only in firestorePayload, never undefined', () => {
  const sentinel = { __type: 'deleteField' };
  const { firestorePayload, localMergePayload, clearedFields } = buildCleanEmployeeUpdatePayload(
    {
      employeeId: 'EMP001',
      employeeName: 'Sokha Meng',
      status: 'active',
    },
    '2026-11-17T02:00:00.000Z',
    {
      adminEmail: 'hr@primeway.com',
      clearFields: ['annualLeavePolicyId', 'annualLeavePolicyName', 'leavePolicyEffectiveDate'],
      deleteFieldMarker: () => sentinel,
    }
  );

  assert.deepEqual(clearedFields, [
    'annualLeavePolicyId',
    'annualLeavePolicyName',
    'leavePolicyEffectiveDate',
  ]);
  assert.equal(firestorePayload.annualLeavePolicyId, sentinel);
  assert.equal(firestorePayload.annualLeavePolicyName, sentinel);
  assert.equal(firestorePayload.leavePolicyEffectiveDate, sentinel);
  assert.equal('annualLeavePolicyId' in localMergePayload, false);
});

test('4. Date validation strictly validates ISO YYYY-MM-DD calendar dates', () => {
  assert.equal(isValidIsoCalendarDate('2026-03-01'), true);
  assert.equal(isValidIsoCalendarDate('2026-04-01'), true);
  assert.equal(isValidIsoCalendarDate('2026-02-30'), false);
  assert.equal(isValidIsoCalendarDate('01/04/2026'), false);
  assert.equal(isValidIsoCalendarDate('not-a-date'), false);
  assert.equal(isValidIsoCalendarDate(''), false);
});

test('5. extractUserFriendlyFirestoreError strips JSON authInfo and gives clean HR messages', () => {
  const rawFirestoreWrapper = new Error(
    JSON.stringify({
      error: 'Function updateDoc() called with invalid data. Unsupported field value: undefined (found in field employmentStartDate)',
      authInfo: {
        userId: 'secret_uid',
        email: 'admin@primeway.com',
        providerInfo: [{ providerId: 'google.com', email: 'admin@primeway.com' }],
      },
      operationType: 'update',
      path: 'employees/emp_EMP001',
    })
  );

  const friendly = extractUserFriendlyFirestoreError(rawFirestoreWrapper);
  assert.equal(friendly.includes('authInfo'), false);
  assert.equal(friendly.includes('secret_uid'), false);
  assert.match(friendly, /unsupported or invalid values/i);

  const permError = new Error(
    JSON.stringify({
      error: 'FirebaseError: Missing or insufficient permissions.',
      authInfo: { userId: 'uid_2' },
    })
  );
  const friendlyPerm = extractUserFriendlyFirestoreError(permError);
  assert.equal(friendlyPerm.includes('authInfo'), false);
  assert.match(friendlyPerm, /permission/i);
});

test('6. sanitizeLeavePolicyForFirestore removes undefined optional fields cleanly', () => {
  const pol: AnnualLeavePolicy = {
    id: 'pol_1',
    policyId: 'pol_1',
    policyName: 'Standard Ops Policy',
    description: undefined,
    annualEntitlementDays: 15,
    accrualMethod: 'monthly_accrual',
    accrualFrequency: 'monthly',
    eligibilityStartRule: 'after_waiting_period',
    waitingPeriodDays: 0,
    waitingPeriodMonths: 0,
    tenureRules: [],
    leaveYearStartMonth: 1,
    leaveYearStartDay: 1,
    prorationRule: 'calendar_days',
    roundingRule: 'nearest_half',
    maxAvailableBalance: undefined,
    customSchedule: undefined,
    allowCarryForward: false,
    effectiveDate: '2026-01-01',
    applicableGroups: ['Operations'],
    status: 'active',
    createdAt: '2026-01-01T00:00:00.000Z',
    createdBy: 'admin@test.com',
    updatedAt: '2026-01-01T00:00:00.000Z',
    updatedBy: 'admin@test.com',
  };

  const sanitized = sanitizeLeavePolicyForFirestore(pol);
  for (const [k, v] of Object.entries(sanitized)) {
    assert.notEqual(v, undefined, `Policy field "${k}" must not be undefined`);
  }
  assert.equal('description' in sanitized, false);
  assert.equal('maxAvailableBalance' in sanitized, false);
  assert.equal('customSchedule' in sanitized, false);
  assert.equal(sanitized.allowCarryForward, false);
});

test('7. Creating & editing employee works without annual leave policy while persisting Employment Start Date and preserving historical leave fields', () => {
  const created = buildCleanEmployeeCreatePayload(
    {
      employeeId: 'EMP099',
      employeeName: 'Vibol Chan',
      position: 'Coordinator',
      employmentStartDate: '2026-05-10',
      status: 'active',
    },
    '2026-11-17T03:00:00.000Z',
    'emp_EMP099'
  );
  assert.equal(created.employmentStartDate, '2026-05-10');
  assert.equal('annualLeavePolicyId' in created, false);
  assert.equal('leavePolicyEffectiveDate' in created, false);

  // Editing an employee that has historical annualLeavePolicyId/leavePolicyEffectiveDate in Firestore
  // without passing them in updatePayload or clearFields does NOT delete or overwrite those historical fields.
  const { firestorePayload, localMergePayload, clearedFields } = buildCleanEmployeeUpdatePayload(
    {
      employeeId: 'EMP001',
      employeeName: 'LY Mi',
      position: 'Operations Lead',
      employmentStartDate: '2024-02-01',
      status: 'active',
    },
    '2026-11-17T03:05:00.000Z',
    { adminEmail: 'hr@primeway.com' }
  );

  assert.equal(clearedFields.length, 0);
  assert.equal(firestorePayload.employmentStartDate, '2024-02-01');
  assert.equal(localMergePayload.employmentStartDate, '2024-02-01');
  assert.equal('annualLeavePolicyId' in firestorePayload, false);
  assert.equal('annualLeavePolicyName' in firestorePayload, false);
  assert.equal('leavePolicyEffectiveDate' in firestorePayload, false);
});

