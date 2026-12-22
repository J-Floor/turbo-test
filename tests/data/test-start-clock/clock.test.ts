import http from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
const server = http.createServer((request, response) => { response.end('ok'); });
const busy = (ms: number) => { const until = Date.now() + ms; while (Date.now() < until); };
beforeAll(async () => { await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); }); });
afterAll(() => { server.close(); });
it('works for a while', async () => { await new Promise((resolve) => setTimeout(resolve, 5)); busy(150); });
it('waits its whole delay', async () => {
  const started = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(Date.now() - started).toBeGreaterThanOrEqual(95);
});
it('waits its whole delay after work of its own', async () => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  busy(150);
  const started = Date.now();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(Date.now() - started).toBeGreaterThanOrEqual(95);
});
