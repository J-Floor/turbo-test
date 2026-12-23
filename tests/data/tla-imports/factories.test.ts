import { expect, test, vi } from 'vitest';
vi.mock('./mock-b', async () => ({ v: `mb(${(await import('./uses-c')).used})` }));
vi.mock('./mock-c', async () => ({ v: `mc(${(await import('./uses-b')).used})` }));

test('factories that import each other through modules that wait', async () => {
  const b = await import('./mock-b');
  const c = await import('./mock-c');
  expect([b.v, c.v]).toEqual(['mb(c:mc(b:b))', 'mc(b:b)']);
});
