import { expect, it, vi } from 'vitest';
import { registerHooks } from 'node:module';
import { load } from 'kit-esm';
const other = new URL('./node_modules/kit-esm/n2.js', import.meta.url).href;
const redirect = () => registerHooks({
  resolve: (specifier, context, next) => (/\/n[16]\.js$/.test(specifier) ? { url: other, shortCircuit: true } : next(specifier, context)),
});
it('a redirect', async () => {
  let hooks = redirect();
  expect((await import('kit-esm/n1.js')).n).toBe(2);
  hooks.deregister();
  vi.resetModules();
  expect((await import('kit-esm/n1.js')).n).toBe(1);
});
it('a redirect of a static import', async () => {
  const hooks = redirect();
  expect((await import('./uses.js')).n).toBe(2);
  hooks.deregister();
  vi.resetModules();
  expect((await import('./uses.js')).n).toBe(6);
});
it('a source', async () => {
  const hooks = registerHooks({
    load: (url, context, next) => (url.endsWith('/deep.js') ? { format: 'module', source: "export const deep = 'hooked';", shortCircuit: true } : next(url, context)),
  });
  expect((await load('../../deep.js')).deep).toBe('hooked');
  hooks.deregister();
  vi.resetModules();
  expect((await import('./deep.js')).deep).toBe(1);
  expect((await load('../../deep.js')).deep).toBe('hooked');
});
it('an app module runs again', async () => {
  const hooks = registerHooks({ resolve: (specifier, context, next) => next(specifier, context) });
  await load('../../app.js');
  hooks.deregister();
  const first = await import('./app.js');
  vi.resetModules();
  expect(await import('./app.js')).not.toBe(first);
});
it('the original of a mock', async () => {
  const hooks = registerHooks({
    resolve: (specifier, context, next) => next(specifier.replace('/n3.js', '/n4.js'), context),
  });
  expect((await vi.importActual('kit-esm/n3.js')).n).toBe(4);
  vi.doMock('kit-esm/n3.js', async (original) => ({ ...(await original()), mocked: true }));
  const { n, mocked } = await import('kit-esm/n3.js');
  expect([n, mocked]).toEqual([4, true]);
  hooks.deregister();
});
