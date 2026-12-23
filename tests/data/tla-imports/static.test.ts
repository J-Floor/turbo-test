import { expect, test } from 'vitest';
import * as above from './above';
import { runs, token } from './shared';

test('an import() gives the instance that the test file imports', async () => {
  expect(above.seen).toBe(token);
  expect(await import('./above')).toBe(above);
  expect((await import('./waits')).seen).toBe(token);
  expect(runs).toMatchObject({ shared: 1, waits: 1 });
});
