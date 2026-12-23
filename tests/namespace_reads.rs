//! A read through an import costs the same for a package of two and of thousands of exports.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import { expect, it } from 'vitest';
import large, { name7 } from 'large';
import * as all from 'large';
import small from 'small';
// the shortest of some tries, in ms
const time = (read) => Math.min(...Array.from({ length: 5 }, () => {
  const start = performance.now();
  for (let i = 0; i < 4000; i++) read();
  return performance.now() - start;
}));
it('is what the package exports', () => {
  expect([large.name3, name7, all.name9, all.default === large, 'name10' in all, 'none' in all]).toEqual([3, 7, 9, true, true, false]);
  expect(Object.keys(all).length).toBe(3002);
  expect(Object.getOwnPropertyDescriptor(all, 'name4').value).toBe(4);
  expect(Object.getOwnPropertyDescriptor(all, 'none')).toBe(undefined);
});
it('is as fast as for a small package', () => {
  expect(time(() => large.name5)).toBeLessThan(time(() => small.name5) * 20 + 20);
});
";

#[test]
fn a_large_package_reads_as_fast_as_a_small_one() {
    let exports = |count: usize| {
        let lines = (0..count).map(|at| format!("exports.name{at} = {at};\n"));
        lines.collect::<String>()
    };
    let (large, small) = (exports(3000), exports(10));
    let files = [
        ("a.test.js", TEST),
        ("node_modules/large/package.json", r#"{"name":"large"}"#),
        ("node_modules/large/index.js", &large),
        ("node_modules/small/package.json", r#"{"name":"small"}"#),
        ("node_modules/small/index.js", &small),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("namespace-reads", &files), mode, 2);
    }
}
