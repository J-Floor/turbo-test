//! An ES module of a package that is imported and required: one instance, and what an import of a
//! CommonJS module gives whose `module.exports` it is.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
import whole, { kind } from 'wrapper';
import * as all from 'wrapper';
import whole2, * as withDefault from 'wrapper/default.js';
import named from 'wrapper/named.js';
import * as own from 'own';
import { own as own2, whole as whole3, late } from 'user';
const require = createRequire(import.meta.url);
it('has a default', () => {
  expect([Object.keys(whole), kind, typeof all.default]).toEqual([['kind', 'state'], 'own', 'object']);
  expect([whole2, withDefault.kind]).toEqual([{ d: 1 }, 'default']);
});
it('is one', async () => {
  const states = [own2, whole, whole3, named.own, require('own'), await late(), await import('own')].map((one) => one.state);
  expect(states.every((state) => state === own.state)).toBe(true);
  expect(globalThis.loads).toBe(1);
});
it('cannot be required with a top-level await', async () => {
  for (const name of ['own/awaits', 'own/maybe', 'own/through']) {
    const load = () => require(name);
    expect(load).toThrow(expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE' }));
    expect((await import(name)).value).toBe(4);
    expect(load).toThrow('Required module: ');
  }
});
it('is required as in Node', () => {
  expect(require('own/instead')).toBe('instead');
  expect(['__esModule' in require('own'), require('other').__esModule]).toEqual([false, true]);
});
it('keeps its names from a module that exports it', async () => {
  expect(Object.keys(await import('wrapper'))).toEqual(['default', 'module.exports']);
});
";
const FILES: [(&str, &str); 15] = [
    ("node_modules/own/awaits.js", "export const value = await 4;"),
    ("node_modules/own/maybe.js", "if (false) await 0; export const value = 4;"),
    ("node_modules/own/through.js", "export { value } from './awaits.js';"),
    ("node_modules/own/instead.js", "const it = 'instead'; export { it as 'module.exports' };"),

    ("a.test.js", TEST),
    ("node_modules/own/package.json", r#"{"name":"own","type":"module","exports":{".":"./own.js","./*":"./*.js"}}"#),
    ("node_modules/own/own.js", "globalThis.loads = (globalThis.loads ?? 0) + 1; export const kind = 'own'; export const state = {};"),
    ("node_modules/other/package.json", r#"{"name":"other","type":"module","exports":"./other.js"}"#),
    ("node_modules/other/other.js", "export const kind = 'default'; export default { d: 1 };"),
    ("node_modules/wrapper/package.json", r#"{"name":"wrapper"}"#),
    ("node_modules/wrapper/index.js", "module.exports = require('own');"),
    ("node_modules/wrapper/default.js", "module.exports = require('other');"),
    ("node_modules/wrapper/named.js", "exports.own = require('own');"),
    ("node_modules/user/package.json", r#"{"name":"user","type":"module","exports":"./user.js"}"#),
    ("node_modules/user/user.js", "import * as own from 'own'; import whole from 'wrapper'; export { own, whole }; export const late = () => import('own');"),
];

#[test]
fn an_es_module_is_one_for_import_and_require() {
    // (the other modes lower an import to a require(), which does not know its file)
    let project = modes::project("es-instances", &FILES);
    modes::passes_in(&project, modes::MODES[2], 5);
}
