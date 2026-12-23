//! An `import()` starts its module after the code that called it, as in Node and Vitest.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import vm from 'node:vm';
import { expect, it, vi } from 'vitest';
it('of the project', async () => {
  globalThis.before = 'not set';
  const loading = import('./late.js');
  globalThis.before = 'set';
  expect((await loading).seen).toBe('set');
});
it('of a package', async () => {
  globalThis.before = 'not set';
  const loading = import('late');
  globalThis.before = 'set';
  expect((await loading).seen).toBe('set');
});
it('whatever the test does to Promise', async () => {
  const spy = vi.spyOn(Promise, 'resolve').mockReturnValue(undefined);
  const loading = import('./late.js?spied');
  spy.mockRestore();
  expect((await loading).seen).toBe('set');
  const { Promise: own } = globalThis;
  globalThis.Promise = class Other {};
  const other = import('./late.js?replaced');
  globalThis.Promise = own;
  expect((await other).seen).toBe('set');
});
it('in a context of its own', async () => {
  const outcome = await vm.runInNewContext(\"import('node:fs')\").then(() => 'done', () => 'done');
  expect(outcome).toBe('done');
});
";
const LATE: &str = "export const seen = globalThis.before;";

#[test]
fn a_module_starts_after_its_import_call() {
    let files = [
        ("a.test.mjs", TEST),
        ("late.js", LATE),
        (
            "node_modules/late/package.json",
            r#"{"name":"late","type":"module","exports":"./late.js"}"#,
        ),
        ("node_modules/late/late.js", LATE),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("import-order", &files), mode, 4);
    }
}
