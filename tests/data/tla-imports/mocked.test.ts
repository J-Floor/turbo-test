import { expect, test, vi } from 'vitest';
import { token } from './shared';

const { make } = vi.hoisted(() => ({ make: vi.fn() }));
vi.mock('./source', () => ({ make }));

test('a mocked dependency is the mock, and a failing one fails the import', async () => {
  make.mockRejectedValueOnce(new Error('no value'));
  await expect(import('./waits')).rejects.toThrow('no value');
  vi.resetModules();
  make.mockResolvedValue('mocked');
  const above = await import('./above');
  expect(above.gotAbove).toBe('mocked');
  expect((await import('./waits')).got).toBe('mocked');
  expect((await import('./shared')).token).toBe(above.seen);
  expect(above.seen).not.toBe(token);
});

test('the test goes on while a module waits', async () => {
  vi.resetModules();
  make.mockClear();
  let give: (value: string) => void = () => {};
  make.mockReturnValue(new Promise((resolve) => { give = resolve; }));
  const waiting = import('./above');
  await vi.waitFor(() => expect(make).toHaveBeenCalledTimes(1));
  give('given');
  expect((await waiting).gotAbove).toBe('given');
});
