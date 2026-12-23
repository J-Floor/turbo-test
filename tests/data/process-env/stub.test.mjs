import { expect, it, vi } from 'vitest';

it('vi.stubEnv makes strings, and undefined deletes', () => {
  process.env.KEPT = 'kept';
  vi.stubEnv('KEPT', undefined);
  vi.stubEnv('NEW', 5);
  vi.stubEnv('DEV', false);
  expect(['KEPT' in process.env, process.env.NEW, process.env.DEV, import.meta.env.DEV]).toEqual([false, '5', '', false]);
  vi.stubEnv('DEV', undefined);
  expect(['DEV' in process.env, import.meta.env.DEV]).toEqual([false, false]);
  vi.unstubAllEnvs();
  expect([process.env.KEPT, 'NEW' in process.env, process.env.DEV, import.meta.env.DEV]).toEqual(['kept', false, '1', true]);
});

it('import.meta.env writes the same strings', () => {
  import.meta.env.VITE_COUNT = 5;
  import.meta.env.PROD = 'yes';
  expect([process.env.VITE_COUNT, import.meta.env.VITE_COUNT, process.env.PROD, import.meta.env.PROD]).toEqual(['5', '5', '1', true]);
  import.meta.env.PROD = false;
  expect(process.env.PROD).toBe('');
});
