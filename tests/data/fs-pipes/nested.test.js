import { closeSync, open } from 'node:fs';
import { expect, test, vi } from 'vitest';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
vi.mock('./original.cjs', async () => {
  await sleep(30);
  return { default: 'mock' };
});

// Two opens finish in the same turn. The first callback loads a module that runs the loop until it is there, and
// that loop has the second result.
const loads = {
  'a module with a top-level await': () => require('./slow.mjs').default,
  'a module whose mock is in the making': () => require('./original.cjs').default,
};
for (const [name, load] of Object.entries(loads)) test(`a callback can load ${name}`, async () => {
  const seen = [];
  const opened = ['first', 'second'].map((order) => new Promise((resolve) => {
    open('/dev/null', 'r', (error, fd) => {
      closeSync(fd);
      seen.push(order);
      if (order === seen[0]) seen.push(load());
      resolve();
    });
  }));
  for (const start = Date.now(); Date.now() - start < 30;);
  await Promise.all(opened);
  await sleep(5);
  expect(seen).toHaveLength(3);
  // (Vite's modules do not mock what a require() loads)
  expect(seen.some((one) => ['slow', 'mock', 'original'].includes(one)) && seen.includes('second')).toBe(true);
});
