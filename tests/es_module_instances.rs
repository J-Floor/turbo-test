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

const RELATIVE: &str = "import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const twice = (load) => [1, 2].map(() => { try { return load(); } catch (error) { return [error.name, error.code, error.message.split('\\n')[0]]; } });
it('is one for a relative require', async () => {
  const { relative, up, through } = require('pack');
  const own = await import('pack/own.mjs');
  expect([relative.state, up.state, through.state].every((state) => state === own.state)).toBe(true);
  expect(globalThis.relativeLoads).toBe(1);
  expect('__esModule' in relative).toBe(false);
});
it('is required by a relative path as by its name', () => {
  expect(require('pack/calls.cjs')('./instead.mjs')).toBe('instead');
  expect(require('pack/instead.cjs')).toBe('instead');
  expect(() => require('pack/awaits.cjs')).toThrow(expect.objectContaining({ code: 'ERR_REQUIRE_ASYNC_MODULE', requireStack: expect.any(Array) }));
});
it('fails each time with its own error', async () => {
  const [first, second] = twice(() => require('pack/lacks.mjs'));
  expect(first[1]).toBe('ERR_MODULE_NOT_FOUND');
  expect(first[2]).toMatch(/^Cannot find module '\\/.*pack\\/none.js' imported from \\/.*pack\\/lacks.mjs$/);
  expect(second).toEqual(first);
  await expect(import('pack/lacks.mjs')).rejects.toMatchObject({ code: 'ERR_MODULE_NOT_FOUND' });
  const above = twice(() => require('pack/above.mjs'));
  expect(above.map((error) => error[1])).toEqual(['ERR_MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND']);
  expect(twice(() => require('pack/no-name.mjs'))[0]).toEqual(['SyntaxError', undefined, \"The requested module './own.mjs' does not provide an export named 'none'\"]);
});
it('is in require.cache', () => {
  const path = require.resolve('pack/own.mjs');
  const own = require('pack/own.mjs');
  expect(require.cache[path].exports).toBe(own);
  expect(Object.keys(require.cache)).toContain(path);
  delete require.cache[path];
  expect(require.cache[path]).toBe(undefined);
  expect(require('pack/own.mjs').state).toBe(own.state);
  expect(globalThis.relativeLoads).toBe(1);
});
";
const RELATIVE_FILES: [(&str, &str); 14] = [
    ("a.test.js", RELATIVE),
    ("node_modules/pack/package.json", r#"{"name":"pack","main":"./index.js"}"#),
    ("node_modules/pack/index.js", "exports.relative = require('./own.mjs'); exports.up = require('./sub/up.js'); exports.through = require('./through.mjs');"),
    ("node_modules/pack/sub/up.js", "module.exports = module.require('../own.mjs');"),
    ("node_modules/pack/through.mjs", "export { state } from './own.mjs';"),
    ("node_modules/pack/own.mjs", "globalThis.relativeLoads = (globalThis.relativeLoads ?? 0) + 1; export const state = {};"),
    ("node_modules/pack/calls.cjs", "module.exports = (name) => require(name);"),
    ("node_modules/pack/instead.cjs", "module.exports = require('./instead.mjs');"),
    ("node_modules/pack/instead.mjs", "const it = 'instead'; export { it as 'module.exports' };"),
    ("node_modules/pack/awaits.cjs", "module.exports = require('./awaits.mjs');"),
    ("node_modules/pack/awaits.mjs", "export const value = await 4;"),
    ("node_modules/pack/lacks.mjs", "import './none.js';"),
    ("node_modules/pack/above.mjs", "import './lacks.mjs';"),
    ("node_modules/pack/no-name.mjs", "import { none } from './own.mjs'; export { none };"),
];

/// Packages whose ES module leads back to the CommonJS module that requires it: `ring` at a call,
/// `early` while it runs, `inner` to a module that is not the entry, `lazy` to one the host runs
/// from the bundle, `fails` after a run that threw.
const RINGS: [(&str, &str); 22] = [
    (
        "a.test.js",
        "import { createRequire } from 'node:module';
import { expect, it } from 'vitest';
const require = createRequire(import.meta.url);
it.for(['ring', 'early', 'inner', 'lazy'])('%s runs its module once', (name) => {
  expect([require(name).same(), globalThis[name]]).toEqual([true, 1]);
});
it('runs a module that failed again', () => {
  expect(() => require('fails')).toThrow('first run');
  expect([require('fails').done, require('fails/back.cjs')().done, globalThis.fails]).toEqual([true, true, 2]);
});
it('gives a ring the second run of a module', () => {
  expect(() => require('again')).toThrow('first run');
  const second = require('again');
  expect([second.back.index() === second, globalThis.again]).toEqual([true, 2]);
});
it('takes a package without a manifest as CommonJS', () => {
  expect(require('bare').kind).toBe('object');
});
",
    ),
    ("node_modules/ring/index.js", "globalThis.ring = (globalThis.ring ?? 0) + 1; module.exports = { state: {} }; const own = require('./own.mjs'); exports = module.exports; exports.same = () => own.back.index().state === exports.state;"),
    ("node_modules/ring/own.mjs", "import back from './back.cjs'; export { back };"),
    ("node_modules/ring/back.cjs", "exports.index = () => require('./index.js');"),
    ("node_modules/early/index.js", "globalThis.early = (globalThis.early ?? 0) + 1; exports.state = {}; const own = require('./own.mjs'); exports.same = () => own.back.index.state === exports.state;"),
    ("node_modules/early/own.mjs", "import back from './back.cjs'; export { back };"),
    ("node_modules/early/back.cjs", "exports.index = require('./index.js');"),
    ("node_modules/inner/index.js", "module.exports = require('./part.cjs');"),
    ("node_modules/inner/part.cjs", "globalThis.inner = (globalThis.inner ?? 0) + 1; exports.state = {}; const own = require('./own.mjs'); exports.same = () => own.back.part.state === exports.state;"),
    ("node_modules/inner/own.mjs", "import back from './back.cjs'; export { back };"),
    ("node_modules/inner/back.cjs", "exports.part = require('./part.cjs');"),
    ("node_modules/lazy/index.js", "exports.part = () => require('./part.cjs'); exports.same = () => require('lazy/part.cjs').same();"),
    ("node_modules/lazy/part.cjs", "globalThis.lazy = (globalThis.lazy ?? 0) + 1; exports.state = {}; const own = require('./own.mjs'); exports.same = () => own.back.part.state === exports.state;"),
    ("node_modules/lazy/own.mjs", "import back from './back.cjs'; export { back };"),
    ("node_modules/lazy/back.cjs", "exports.part = require('./part.cjs');"),
    ("node_modules/fails/index.js", "globalThis.fails = (globalThis.fails ?? 0) + 1; require('./back.cjs'); if (globalThis.fails === 1) throw new Error('first run'); exports.done = true;"),
    ("node_modules/fails/back.cjs", "module.exports = () => require('./index.js');"),
    ("node_modules/again/index.js", "globalThis.again = (globalThis.again ?? 0) + 1; exports.back = require('./own.mjs').back; if (globalThis.again === 1) throw new Error('first run');"),
    ("node_modules/again/own.mjs", "import back from './back.cjs'; export { back };"),
    ("node_modules/again/back.cjs", "exports.index = () => require('./index.js');"),
    ("node_modules/bare/index.js", "exports.kind = typeof module;"),
    ("package.json", r#"{"type":"module"}"#),
];

const NAMES: [(&str, &str); 4] = [
    (
        "a.test.js",
        "import { expect, it } from 'vitest';
it('has the names of its default', async () => {
  const all = await import('names');
  expect([all.kind, all.default.kind, 'kind' in all]).toEqual(['own', 'own', true]);
});
",
    ),
    (
        "node_modules/names/package.json",
        r#"{"name":"names","main":"./index.cjs"}"#,
    ),
    (
        "node_modules/names/index.cjs",
        "module.exports = require('./own.mjs');",
    ),
    ("node_modules/names/own.mjs", "export const kind = 'own';"),
];

#[test]
fn an_es_module_is_one_for_import_and_require() {
    // (the other modes lower an import to a require(), which does not know its file)
    let project = modes::project("es-instances", &FILES);
    modes::passes_in(&project, modes::MODES[2], 5);
}

#[test]
fn a_relative_require_gives_the_same_one() {
    let project = modes::project("es-relative", &RELATIVE_FILES);
    modes::passes_in(&project, modes::MODES[2], 4);
}

#[test]
fn a_module_that_an_es_module_leads_back_to_runs_once() {
    let project = modes::project("es-rings", &RINGS);
    modes::passes_in(&project, modes::MODES[2], 7);
}

#[test]
fn an_import_reads_the_names_of_a_reexported_module() {
    for mode in modes::MODES {
        modes::passes_in(&modes::project("es-names", &NAMES), mode, 1);
    }
}
