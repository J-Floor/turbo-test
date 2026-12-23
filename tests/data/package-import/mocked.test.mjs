import { expect, it, vi } from 'vitest';
import both from 'both';
vi.mock('two', () => ({ kind: 'mock' }));
vi.mock('called', () => ({ default: 'mock' }));
it('a package that Vitest leaves to Node sees no mock', async () => {
  expect((await import('two')).kind).toBe('mock');
  expect((await both.load()).kind).toBe('import');
  expect((await both.loadAny('called')).default()).toBe('called');
  vi.doMock('three', async () => ({ kind: 'mock' }));
  expect((await both.loadAny('three')).kind).toBe('import');
  expect((await import('three')).kind).toBe('mock');
});
