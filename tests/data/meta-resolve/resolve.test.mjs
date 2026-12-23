import { expect, it } from 'vitest';
import { resolveHere } from './folder/module.js';
const here = new URL('.', import.meta.url).href;
it('resolves from the module, as Node does', () => {
  expect(import.meta.resolve('./folder/module.js')).toBe(`${here}folder/module.js`);
  expect(import.meta.resolve('./not-there.js')).toBe(`${here}not-there.js`);
  expect(resolveHere('./near.js')).toBe(`${here}folder/near.js`);
  expect(import.meta.resolve('fs')).toBe('node:fs');
  expect(import.meta.resolve('vitest')).toMatch(/^file:/);
  expect(import.meta.resolve('dual-build')).toBe(`${here}node_modules/dual-build/i.mjs`);
  for (const parent of ['file:///other/a.js', new URL('file:///other/a.js')]) {
    expect(import.meta.resolve('./x.js', parent)).toBe('file:///other/x.js');
  }
});
it('a package that is not there', () => {
  expect(() => import.meta.resolve('not-installed')).toThrow(expect.objectContaining({ code: 'ERR_MODULE_NOT_FOUND' }));
});
it('is a function of the module', () => {
  const { resolve } = import.meta;
  expect(resolve('./a.js')).toBe(`${here}a.js`);
});
