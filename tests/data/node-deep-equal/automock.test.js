import { expect, test, vi } from 'vitest';
import * as lib from './lib.js';

vi.mock('./lib.js');

test('an automock keeps the exports that are no function or plain object', () => {
  expect(lib.base).toBeInstanceOf(URL);
  expect(lib.base.href).toBe('http://lib/x');
  expect(lib.since.getTime()).toBe(5);
  expect(lib.names.get('a')).toBe(1);
  expect(vi.isMockFunction(lib.make)).toBe(true);
  expect(lib.make()).toBeUndefined();
  expect(vi.isMockFunction(lib.nested.run)).toBe(true);
  expect(lib.nested.at.href).toBe('http://lib/y');
});

test('vi.mockObject keeps a URL', () => {
  const at = new URL('http://a/');
  const mocked = vi.mockObject({ at, run: () => 1 });
  expect(mocked.at.href).toBe('http://a/');
  expect(mocked.run()).toBeUndefined();
  expect(vi.mockObject({ at }, { spy: true }).at.href).toBe('http://a/');
});
