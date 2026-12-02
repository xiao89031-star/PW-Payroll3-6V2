import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeViteBasePath, stripBasePath } from './basePath';

test('normalizeViteBasePath handles empty, root, relative, and GitHub Pages subpaths', () => {
  assert.equal(normalizeViteBasePath(undefined), '/');
  assert.equal(normalizeViteBasePath(''), '/');
  assert.equal(normalizeViteBasePath('/'), '/');
  assert.equal(normalizeViteBasePath('./'), './');
  assert.equal(normalizeViteBasePath('PW-Payroll3-6V2'), '/PW-Payroll3-6V2/');
  assert.equal(normalizeViteBasePath('/PW-Payroll3-6V2'), '/PW-Payroll3-6V2/');
  assert.equal(normalizeViteBasePath('/PW-Payroll3-6V2/'), '/PW-Payroll3-6V2/');
  assert.equal(normalizeViteBasePath('  //PW-Payroll3-6V2// '), '/PW-Payroll3-6V2/');
});

test('stripBasePath removes configured subpath prefix without altering root routes', () => {
  assert.equal(stripBasePath('/pwpayroll', '/'), '/pwpayroll');
  assert.equal(stripBasePath('/PW-Payroll3-6V2', '/PW-Payroll3-6V2/'), '/');
  assert.equal(stripBasePath('/PW-Payroll3-6V2/', '/PW-Payroll3-6V2/'), '/');
  assert.equal(stripBasePath('/PW-Payroll3-6V2/pwpayroll', '/PW-Payroll3-6V2/'), '/pwpayroll');
  assert.equal(stripBasePath('/pw-payroll3-6v2/login', '/PW-Payroll3-6V2/'), '/login');
});
