//! `module.syncBuiltinESMExports()`, as in Node and Vitest.
#![cfg(unix)]
mod common;
mod modes;

const TEST: &str = "import fs, { existsSync } from 'node:fs';
import * as all from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { expect, it } from 'vitest';
import { exists } from 'package';
it('changes nothing that is as it was', async () => {
  const names = ['assert', 'buffer', 'child_process', 'crypto', 'events', 'fs', 'module', 'os', 'path', 'perf_hooks', 'process', 'stream', 'timers', 'url', 'util', 'worker_threads'];
  const modules = await Promise.all(names.map((name) => import(`node:${name}`)));
  const values = () => modules.map((module) => Object.entries(module).filter(([, value]) => typeof value === 'function'));
  const before = values();
  syncBuiltinESMExports();
  values().forEach((entries, at) => expect(entries.map(([name]) => name), names[at]).toEqual(before[at].map(([name]) => name)));
});
it('ends with the error of a getter', () => {
  const real = Object.getOwnPropertyDescriptor(fs, 'accessSync');
  Object.defineProperty(fs, 'accessSync', { configurable: true, enumerable: true, get() { throw new Error('refused'); } });
  try { expect(syncBuiltinESMExports).toThrow('refused'); } finally { Object.defineProperty(fs, 'accessSync', real); }
  syncBuiltinESMExports();
});
it('updates the named imports', () => {
  const real = fs.existsSync;
  fs.existsSync = () => 'replaced';
  try {
    syncBuiltinESMExports();
    expect([existsSync('/'), all.existsSync('/'), exists('/')]).toEqual(['replaced', 'replaced', 'replaced']);
  } finally {
    fs.existsSync = real;
    syncBuiltinESMExports();
  }
  expect([existsSync('/'), all.existsSync('/'), exists('/')]).toEqual([true, true, true]);
});
";

#[test]
fn named_imports_follow() {
    let files = [
        ("a.test.js", TEST),
        (
            "node_modules/package/package.json",
            r#"{"name":"package","type":"module","exports":"./index.js"}"#,
        ),
        (
            "node_modules/package/index.js",
            "import { existsSync } from 'node:fs'; export const exists = (path) => existsSync(path);",
        ),
    ];
    for mode in modes::MODES {
        modes::passes_in(&modes::project("builtin-sync", &files), mode, 3);
    }
}
