//! `vi.mock(name, { spy: true })` of a CommonJS package: every function is there and calls through.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { expect, it, vi } from 'vitest';
import * as all from 'made-up';
import whole, { one } from 'made-up';
vi.mock('made-up', { spy: true });
it('spies on every function', () => {
  expect(Object.keys(all)).toEqual(['default', 'module.exports', 'one', 'part', 'two']);
  expect([one(), all.two(), all.part.three()]).toEqual([1, 2, 3]);
  expect([one, all.two, all.part.three, whole.one].map((f) => vi.isMockFunction(f))).toEqual([true, true, true, true]);
  expect(whole.one).toBe(all.one);
  expect(one).toHaveBeenCalledTimes(1);
});
";

#[test]
fn it_keeps_the_functions_of_a_common_js_package() {
    let files = [
        ("a.test.js", TEST),
        ("node_modules/made-up/package.json", r#"{"name":"made-up"}"#),
        (
            "node_modules/made-up/index.js",
            "exports.one = () => 1; exports.two = () => 2; exports.part = { three() { return 3; } };",
        ),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("mock-spy-package", &files), mode, 1);
    }
}
