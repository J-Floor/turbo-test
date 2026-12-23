import { expect, it, vi } from 'vitest';
import { createRequire, registerHooks } from 'node:module';
import { load } from 'kit-esm';
const root = new URL('./', import.meta.url).pathname;
const name = (url) => url.replace('file://', '').replace(root, '').replace(/^.*\/vitest\/dist\//, 'vitest/').replace(/^node_modules\//, '');
async function seen(run) {
  const calls = [];
  const hooks = registerHooks({
    resolve(specifier, context, next) { calls.push([name(specifier), name(context.parentURL)]); return next(specifier, context); },
    load(url, context, next) { calls.push([name(url)]); return next(url, context); },
  });
  try { await run(); } finally { hooks.deregister(); }
  return calls;
}
it('an app module goes through Vite', async () => {
  expect(await seen(() => import('./app.js'))).toEqual([]);
});
it('a package that an app module imports', async () => {
  expect(await seen(() => import('./seen.js'))).toEqual([
    ['kit/late.mjs?static', 'vitest/module-evaluator.js'],
    ['kit/late.mjs?static'],
    ['kit', 'kit/late.mjs?static'],
    ['kit/index.js'],
  ]);
});
it('a built-in module that an app module imports', async () => {
  expect(await seen(() => import('node:readline'))).toEqual([['node:readline', 'vitest/module-evaluator.js'], ['node:readline']]);
  expect(await seen(() => import('readline'))).toEqual([]);
});
it('a mock', async () => {
  vi.doMock('kit/n4.js', () => ({ n: 'mock' }));
  expect(await seen(async () => expect((await import('kit/n4.js')).n).toBe('mock'))).toEqual([]);
});
it('an app module that a package imports', async () => {
  expect(await seen(() => load('../../other.js'))).toEqual([
    ['../../other.js', 'kit-esm/index.js'], ['other.js'], ['./deep.js', 'other.js'], ['deep.js'],
  ]);
});
it('require() of an app module', async () => {
  const calls = await seen(() => createRequire(import.meta.url)('./common.cjs'));
  expect(calls).toEqual([['./common.cjs', 'seen.test.js'], ['common.cjs'], ['./common2.cjs', 'common.cjs'], ['common2.cjs']]);
});
it('one call for one module', async () => {
  expect(await seen(async () => { await load('./n6.js'); await load('./n6.js'); })).toEqual([
    ['./n6.js', 'kit-esm/index.js'], ['kit-esm/n6.js'], ['./n6.js', 'kit-esm/index.js'],
  ]);
});
